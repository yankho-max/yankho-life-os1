import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import {
  assertPrivilegedCleanupAvailable,
  cleanupLiveTestRecords,
  createLiveCleanupTracker,
} from './liveCleanupGuard.ts';

interface RecordedCall {
  role: 'client' | 'admin';
  target: string;
  op: 'delete' | 'upsert' | 'signOut';
  filters: Array<{ fn: string; col: string; val: unknown }>;
}

function makeMockClient(
  role: 'client' | 'admin',
  calls: RecordedCall[],
  failOnTarget?: string
): SupabaseClient {
  const buildChain = (target: string, op: 'delete' | 'upsert', filters: Array<{ fn: string; col: string; val: unknown }>) => {
    const chain: Record<string, unknown> = {
      eq: (col: string, val: unknown) => {
        filters.push({ fn: 'eq', col, val });
        return chain;
      },
      in: (col: string, val: unknown) => {
        filters.push({ fn: 'in', col, val });
        return chain;
      },
      then: (resolve: (v: unknown) => unknown) => {
        calls.push({ role, target, op, filters: [...filters] });
        const err = failOnTarget === target ? { message: `simulated failure on ${target}` } : null;
        return Promise.resolve({ error: err }).then(resolve);
      },
    };
    return chain;
  };

  const makeTable = (target: string) => ({
    delete: () => buildChain(target, 'delete', []),
    upsert: () => buildChain(target, 'upsert', []),
  });

  return {
    schema: (schema: string) => ({
      from: (table: string) => makeTable(`${schema}.${table}`),
    }),
    from: (table: string) => makeTable(`public.${table}`),
    auth: {
      signOut: async () => {
        calls.push({ role, target: 'auth.signOut', op: 'signOut', filters: [] });
        return { error: null };
      },
    },
  } as unknown as SupabaseClient;
}

describe('Live test privileged cleanup & missing-service-key regression guard', () => {
  it('fails loudly before creating DB records when TEST_SUPABASE_SERVICE_ROLE_KEY is absent', () => {
    expect(() => assertPrivilegedCleanupAvailable('', 'activity.revisions round-trip')).toThrow(
      /TEST_SUPABASE_SERVICE_ROLE_KEY/
    );
    expect(() => assertPrivilegedCleanupAvailable('   ', 'public.* pushSyncQueue round-trip')).toThrow(
      /TEST_SUPABASE_SERVICE_ROLE_KEY/
    );
    expect(() => assertPrivilegedCleanupAvailable('dummy-service-role-key', 'round-trip')).not.toThrow();
  });

  it('throws instead of leaving append-only activity.revisions or core.idempotency_keys behind when adminClient is missing', async () => {
    const calls: RecordedCall[] = [];
    const client = makeMockClient('client', calls);

    const revTracker = createLiveCleanupTracker('ws-1');
    revTracker.userId = 'user-1';
    revTracker.createdActivityIds.push('act-1');
    revTracker.createdRevisionIds.push('rev-1');

    await expect(cleanupLiveTestRecords({ client, adminClient: null, tracker: revTracker })).rejects.toThrow(
      /activity\.revisions=1/
    );
    // Still cleans up non-append-only owner records despite missing adminClient
    expect(calls.some((c) => c.role === 'client' && c.target === 'activity.records')).toBe(true);

    const idemCalls: RecordedCall[] = [];
    const idemTracker = createLiveCleanupTracker('ws-1');
    idemTracker.userId = 'user-1';
    idemTracker.createdIdempotencyKeys.push('idem-key-1');

    await expect(
      cleanupLiveTestRecords({ client: makeMockClient('client', idemCalls), adminClient: null, tracker: idemTracker })
    ).rejects.toThrow(/core\.idempotency_keys=1/);
  });

  it('cleans append-only activity.revisions and core.idempotency_keys strictly via adminClient and isolates partial failures', async () => {
    const calls: RecordedCall[] = [];
    const client = makeMockClient('client', calls);
    const adminClient = makeMockClient('admin', calls);

    const tracker = createLiveCleanupTracker('ws-1');
    tracker.userId = 'user-1';
    tracker.createdRevisionIds.push('rev-1', 'rev-2');
    tracker.createdActivityIds.push('act-1');
    tracker.createdIdempotencyKeys.push('idem-1', 'idem-2');
    tracker.createdOAuthStates.push('exact-state-1');

    await cleanupLiveTestRecords({ client, adminClient, tracker });

    const revCall = calls.find((c) => c.target === 'activity.revisions');
    expect(revCall?.role).toBe('admin');
    expect(revCall?.filters).toContainEqual({ fn: 'in', col: 'id', val: ['rev-1', 'rev-2'] });

    const idemCall = calls.find((c) => c.target === 'core.idempotency_keys');
    expect(idemCall?.role).toBe('admin');
    expect(idemCall?.filters).toContainEqual({ fn: 'eq', col: 'workspace_id', val: 'ws-1' });
    expect(idemCall?.filters).toContainEqual({ fn: 'in', col: 'key', val: ['idem-1', 'idem-2'] });

    const oauthCall = calls.find((c) => c.target === 'integrations.oauth_states');
    expect(oauthCall?.role).toBe('admin');
    expect(oauthCall?.filters).toContainEqual({ fn: 'in', col: 'state', val: ['exact-state-1'] });

    // Partial failure in one table must NOT abort cleanup of subsequent tables, and must surface an error
    const partialCalls: RecordedCall[] = [];
    const failingAdmin = makeMockClient('admin', partialCalls, 'activity.revisions');
    const partialClient = makeMockClient('client', partialCalls);
    await expect(
      cleanupLiveTestRecords({ client: partialClient, adminClient: failingAdmin, tracker })
    ).rejects.toThrow(/activity\.revisions: simulated failure/);
    expect(partialCalls.some((c) => c.target === 'core.idempotency_keys')).toBe(true);
    expect(partialCalls.some((c) => c.target === 'activity.records')).toBe(true);
  });

  it('gates all tests in supabaseLive.integration.test.ts that write append-only records behind SERVICE_ROLE_LIVE_READY', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'tests/supabaseLive.integration.test.ts'), 'utf8');
    // Every test calling pushSyncQueue or inserting activity.revisions/james/integrations must use it.skipIf(!SERVICE_ROLE_LIVE_READY)
    const testStarts = Array.from(src.matchAll(/^\s*it(?:\.skipIf\(([^)]+)\))?\(\s*['"]([^'"]+)['"]/gm));
    expect(testStarts.length).toBe(4);

    for (const match of testStarts) {
      const condition = match[1] ?? '';
      const title = match[2];
      if (title.includes('loads canonical 15-module catalog')) {
        // Read-only catalog/RLS probe creates zero records
        expect(condition).toBe('');
      } else {
        expect(condition).toBe('!SERVICE_ROLE_LIVE_READY');
      }
    }

    expect(src).toMatch(/assertPrivilegedCleanupAvailable\(serviceRoleKey,/);
    expect(src).toMatch(/cleanupLiveTestRecords\(/);
  });
});
