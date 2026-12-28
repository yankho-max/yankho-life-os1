import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiApp } from '../server.ts';
import { issueConfirmationToken, resolveConfirmationToken } from '../server/ai/confirmations.ts';
import { decryptTokenSet, encryptTokenSet, isEncryptionKeyConfigured } from '../server/integrations/crypto.ts';
import {
  OAuthStatePersistenceError,
  SupabaseOAuthStateStore,
  consumeOAuthStateRecord,
  createOAuthStateRecord,
  getOAuthStateStore,
  resetOAuthStateStoreForTests,
} from '../server/integrations/oauth.ts';
import {
  IntegrationsPersistenceError,
  SupabaseIntegrationsStore,
  getIntegrationsStore,
  resetIntegrationsStoreForTests,
} from '../server/integrations/vault.ts';
import {
  JamesPersistenceError,
  SupabaseJamesStore,
  getJamesRepository,
  resetJamesRepositoryForTests,
} from '../server/james/store.ts';
import type { RequestAuthenticator } from '../server/security/auth.ts';

const WS = '22222222-2222-4222-8222-222222222222';
const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER_USER = '44444444-4444-4444-4444-444444444444';

interface MockDbState {
  tables: Map<string, Record<string, unknown>[]>;
  failNext: string | null;
}

function createMockDbState(): MockDbState {
  return {
    tables: new Map(),
    failNext: null,
  };
}

function conflictKeys(onConflict: string | undefined, tableKey: string): string[] {
  if (onConflict) return onConflict.split(',').map((k) => k.trim());
  if (tableKey === 'integrations.credential_vault') return ['connection_id'];
  if (tableKey === 'integrations.oauth_states') return ['state'];
  if (tableKey === 'james.identities') return ['workspace_id'];
  return ['id'];
}

function createMockSupabaseClient(state: MockDbState): SupabaseClient {
  const getTable = (key: string) => {
    let rows = state.tables.get(key);
    if (!rows) {
      rows = [];
      state.tables.set(key, rows);
    }
    return rows;
  };

  const client = {
    schema(schemaName: string) {
      return {
        from(tableName: string) {
          const tableKey = `${schemaName}.${tableName}`;
          let op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
          let payload: Record<string, unknown> | Record<string, unknown>[] | null = null;
          let onConflict: string | undefined;
          let returnRows = false;
          let limitCount: number | null = null;
          let orderCol: string | null = null;
          let orderAsc = true;
          const filters: Array<(row: Record<string, unknown>) => boolean> = [];

          const execute = async () => {
            if (state.failNext) {
              const message = state.failNext;
              state.failNext = null;
              return { data: null, error: { message } };
            }

            const rows = getTable(tableKey);
            const nowIso = new Date().toISOString();

            if (op === 'select') {
              let out = rows.filter((r) => filters.every((f) => f(r)));
              if (orderCol) {
                const col = orderCol;
                out = [...out].sort((a, b) => {
                  const av = String(a[col] ?? '');
                  const bv = String(b[col] ?? '');
                  return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
                });
              }
              if (limitCount !== null) out = out.slice(0, limitCount);
              return { data: out.map((r) => ({ ...r })), error: null };
            }

            if (op === 'insert') {
              const batch = Array.isArray(payload) ? payload : payload ? [payload] : [];
              const inserted = batch.map((raw) => {
                const row: Record<string, unknown> = {
                  ...raw,
                  id: raw.id ?? crypto.randomUUID(),
                  created_at: raw.created_at ?? nowIso,
                  updated_at: raw.updated_at ?? nowIso,
                };
                rows.push(row);
                return { ...row };
              });
              return { data: returnRows ? inserted : null, error: null };
            }

            if (op === 'upsert') {
              const batch = Array.isArray(payload) ? payload : payload ? [payload] : [];
              const keys = conflictKeys(onConflict, tableKey);
              const saved: Record<string, unknown>[] = [];
              for (const raw of batch) {
                const idx = rows.findIndex((r) => keys.every((k) => r[k] === raw[k]));
                if (idx >= 0) {
                  rows[idx] = {
                    ...rows[idx],
                    ...raw,
                    updated_at: raw.updated_at ?? nowIso,
                  };
                  saved.push({ ...rows[idx] });
                } else {
                  const row: Record<string, unknown> = {
                    ...raw,
                    id: raw.id ?? crypto.randomUUID(),
                    created_at: raw.created_at ?? nowIso,
                    updated_at: raw.updated_at ?? nowIso,
                  };
                  rows.push(row);
                  saved.push({ ...row });
                }
              }
              return { data: returnRows ? saved : null, error: null };
            }

            if (op === 'update') {
              const patch = (payload ?? {}) as Record<string, unknown>;
              const matched: Record<string, unknown>[] = [];
              for (let i = 0; i < rows.length; i += 1) {
                if (filters.every((f) => f(rows[i]))) {
                  rows[i] = { ...rows[i], ...patch, updated_at: nowIso };
                  matched.push({ ...rows[i] });
                }
              }
              const out = limitCount !== null ? matched.slice(0, limitCount) : matched;
              return { data: returnRows ? out : null, error: null };
            }

            // delete
            const kept: Record<string, unknown>[] = [];
            const removed: Record<string, unknown>[] = [];
            for (const r of rows) {
              if (filters.every((f) => f(r)) && (limitCount === null || removed.length < limitCount)) {
                removed.push({ ...r });
              } else {
                kept.push(r);
              }
            }
            state.tables.set(tableKey, kept);
            return { data: returnRows ? removed : null, error: null };
          };

          const builder: Record<string, unknown> = {
            select() {
              if (op === 'select') {
                return builder;
              }
              returnRows = true;
              return builder;
            },
            insert(values: Record<string, unknown> | Record<string, unknown>[]) {
              op = 'insert';
              payload = values;
              return builder;
            },
            upsert(values: Record<string, unknown> | Record<string, unknown>[], opts?: { onConflict?: string }) {
              op = 'upsert';
              payload = values;
              onConflict = opts?.onConflict;
              return builder;
            },
            update(values: Record<string, unknown>) {
              op = 'update';
              payload = values;
              return builder;
            },
            delete() {
              op = 'delete';
              return builder;
            },
            eq(col: string, val: unknown) {
              filters.push((r) => r[col] === val);
              return builder;
            },
            in(col: string, vals: unknown[]) {
              const set = new Set(vals);
              filters.push((r) => set.has(r[col]));
              return builder;
            },
            order(col: string, opts?: { ascending?: boolean }) {
              orderCol = col;
              orderAsc = opts?.ascending !== false;
              return builder;
            },
            limit(n: number) {
              limitCount = n;
              return builder;
            },
            then(onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
              return execute().then(onFulfilled, onRejected);
            },
          };

          return builder;
        },
      };
    },
  };

  return client as unknown as SupabaseClient;
}

const originalEnv = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnv };
  resetJamesRepositoryForTests();
  resetIntegrationsStoreForTests();
  resetOAuthStateStoreForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Phase 2 mock/contract — James Supabase persistence & restart recovery', () => {
  it('persists identity, memories (with provenance/superseding), runs, decisions, and recovers confirmations across restarts', async () => {
    process.env.SESSION_SECRET = 'phase2-test-session-secret-0123456789';
    const db = createMockDbState();
    const repoBeforeRestart = new SupabaseJamesStore(createMockSupabaseClient(db));

    const identity = await repoBeforeRestart.upsertIdentity(
      {
        workspaceId: WS,
        displayName: 'James',
        roleSummary: 'Executive companion',
        personalityTraits: ['calm', 'direct'],
        communicationStyle: 'concise_structured',
        autonomyLevel: 'delegated_safe',
        escalationConfidenceThreshold: 0.75,
        proactiveBriefingEnabled: true,
        proactiveBriefingTime: '06:45',
        updatedAt: new Date().toISOString(),
      },
      OWNER
    );
    expect(identity.autonomyLevel).toBe('delegated_safe');

    const mem1 = await repoBeforeRestart.createMemory({
      workspaceId: WS,
      category: 'profile_preference',
      title: 'Morning focus block',
      content: 'Prefers 08:00–10:30 deep work.',
      provenanceType: 'user_stated',
      provenanceRef: 'settings',
      provenanceLabel: 'Explicitly entered',
      confidence: 0.95,
      approvalStatus: 'approved',
      approvedBy: OWNER,
      approvedAt: new Date().toISOString(),
      supersededBy: null,
      expiresAt: null,
      createdBy: OWNER,
    });

    const mem2 = await repoBeforeRestart.createMemory({
      workspaceId: WS,
      category: 'profile_preference',
      title: 'Updated focus block',
      content: 'Prefers 07:30–10:00 deep work.',
      provenanceType: 'user_stated',
      provenanceRef: 'correction',
      provenanceLabel: 'User correction',
      confidence: 1,
      approvalStatus: 'approved',
      approvedBy: OWNER,
      approvedAt: new Date().toISOString(),
      supersededBy: null,
      expiresAt: null,
      createdBy: OWNER,
    });

    await repoBeforeRestart.updateMemory(WS, mem1.id, { supersededBy: mem2.id }, OWNER);
    await repoBeforeRestart.recordAgentRun({
      workspaceId: WS,
      userId: OWNER,
      agentRole: 'planner',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      promptSummary: 'Plan my week',
      contextSources: [{ sourceClass: 'approved_memory', provider: 'james', title: 'Focus block', timestamp: new Date().toISOString() }],
      proposedToolCount: 1,
      uncertaintyNotes: [],
      escalatedToUser: false,
      status: 'completed',
      errorMessage: null,
      durationMs: 240,
      completedAt: new Date().toISOString(),
    });
    await repoBeforeRestart.recordDecision({
      workspaceId: WS,
      runId: null,
      title: 'Protect morning deep work',
      rationale: 'User explicitly corrected schedule.',
      confidence: 0.95,
      sourceAttributions: ['approved_memory'],
      status: 'recorded',
      createdBy: OWNER,
    });

    const issued = await issueConfirmationToken(
      {
        userId: OWNER,
        workspaceId: WS,
        toolName: 'create_task',
        arguments: { title: 'Draft thesis outline' },
        sensitivity: 'write',
      },
      repoBeforeRestart
    );

    // Simulate server restart: completely fresh SupabaseJamesStore instance pointing at same DB
    const repoAfterRestart = new SupabaseJamesStore(createMockSupabaseClient(db));

    const loadedIdentity = await repoAfterRestart.getIdentity(WS);
    expect(loadedIdentity.displayName).toBe('James');
    expect(loadedIdentity.autonomyLevel).toBe('delegated_safe');

    const ownerMems = await repoAfterRestart.listMemories(WS, { userId: OWNER });
    expect(ownerMems).toHaveLength(2);
    expect(ownerMems.find((m) => m.id === mem1.id)?.supersededBy).toBe(mem2.id);

    // Cross-user isolation: another user cannot read/update/delete owner's memories
    expect(await repoAfterRestart.listMemories(WS, { userId: OTHER_USER })).toHaveLength(0);
    expect(await repoAfterRestart.updateMemory(WS, mem2.id, { title: 'Hijacked' }, OTHER_USER)).toBeNull();
    expect(await repoAfterRestart.deleteMemory(WS, mem2.id, OTHER_USER)).toBe(false);

    expect(await repoAfterRestart.listAgentRuns(WS, 10, OWNER)).toHaveLength(1);
    expect(await repoAfterRestart.listAgentRuns(WS, 10, OTHER_USER)).toHaveLength(0);
    expect(await repoAfterRestart.listDecisions(WS, 10, OWNER)).toHaveLength(1);
    expect(await repoAfterRestart.listDecisions(WS, 10, OTHER_USER)).toHaveLength(0);

    // Pending confirmation resolves cleanly after restart
    const resolved = await resolveConfirmationToken(
      {
        confirmationId: issued.confirmationId,
        signature: issued.signature,
        userId: OWNER,
        workspaceId: WS,
        role: 'owner',
        decision: 'approve',
      },
      repoAfterRestart
    );
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.record.status).toBe('approved');
      expect(resolved.record.executionStatus).toBe('not_executed');
    }
  });

  it('throws JamesPersistenceError (503) on Supabase failure with zero silent fallback to memory', async () => {
    const db = createMockDbState();
    const repo = new SupabaseJamesStore(createMockSupabaseClient(db));
    db.failNext = 'connection refused';

    await expect(repo.listMemories(WS, { userId: OWNER })).rejects.toBeInstanceOf(JamesPersistenceError);

    db.failNext = 'write timeout';
    await expect(
      repo.saveConfirmation({
        confirmationId: crypto.randomUUID(),
        workspaceId: WS,
        userId: OWNER,
        agentRunId: null,
        toolName: 'create_task',
        arguments: { title: 'Test' },
        argumentsHash: 'abc',
        sensitivity: 'write',
        requiredRoles: ['owner'],
        signature: 'sig',
        status: 'pending',
        executionStatus: 'not_executed',
        executionResult: null,
        executionError: null,
        expiresAtMs: Date.now() + 60_000,
        resolvedAt: null,
        executedAt: null,
        createdAt: new Date().toISOString(),
      })
    ).rejects.toThrow(/write timeout/i);
  });
});

describe('Phase 2 mock/contract — Integrations vault, OAuth state persistence & rotation', () => {
  it('persists connections, encrypted vault rows, grants, cursors, history, external records, and audit events', async () => {
    process.env.CREDENTIAL_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const db = createMockDbState();
    const store = new SupabaseIntegrationsStore(createMockSupabaseClient(db));
    const connId = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    await store.upsertConnection({
      id: connId,
      workspaceId: WS,
      providerId: 'google_calendar',
      status: 'connected',
      externalAccountId: 'acct-1',
      externalAccountLabel: 'yankho@example.com',
      grantedScopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
      readEnabled: true,
      writeEnabled: false,
      syncEnabled: true,
      retentionDays: 90,
      healthStatus: 'healthy',
      lastSyncAt: null,
      lastSyncStatus: null,
      lastError: null,
      connectedBy: OWNER,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    await store.saveEncryptedTokens(connId, WS, {
      accessToken: 'ya29.super-secret-access',
      refreshToken: '1//super-secret-refresh',
      expiresAtMs: Date.now() + 3600_000,
      grantedScopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
      tokenType: 'Bearer',
    });

    // Verify raw DB vault row stores ciphertext only (zero plaintext leakage)
    const rawVaultRows = db.tables.get('integrations.credential_vault') ?? [];
    expect(rawVaultRows).toHaveLength(1);
    const rawJson = JSON.stringify(rawVaultRows[0]);
    expect(rawJson).not.toContain('super-secret-access');
    expect(rawJson).not.toContain('super-secret-refresh');

    const decrypted = await store.getDecryptedTokens(connId);
    expect(decrypted?.accessToken).toBe('ya29.super-secret-access');
    expect(decrypted?.refreshToken).toBe('1//super-secret-refresh');

    await store.upsertPermissionGrant({
      connectionId: connId,
      workspaceId: WS,
      capability: 'calendar.read',
      granted: true,
      requiresConfirmation: false,
      grantedBy: OWNER,
      updatedAt: nowIso,
    });
    await store.upsertSyncCursor({
      connectionId: connId,
      workspaceId: WS,
      resourceKey: 'primary',
      cursorValue: 'sync-token-1',
      lastSyncedAt: nowIso,
      lastStatus: 'succeeded',
      retryCount: 0,
      nextRetryAt: null,
    });
    await store.recordSyncHistory({
      workspaceId: WS,
      connectionId: connId,
      providerId: 'google_calendar',
      triggerMode: 'manual',
      status: 'succeeded',
      itemsFetched: 2,
      itemsUpserted: 2,
      itemsDeleted: 0,
      conflicts: 0,
      errorMessage: null,
      startedAt: nowIso,
      completedAt: nowIso,
    });
    await store.upsertExternalRecords([
      {
        id: crypto.randomUUID(),
        workspaceId: WS,
        connectionId: connId,
        providerId: 'google_calendar',
        externalId: 'evt-1',
        recordType: 'calendar_event',
        title: 'Study Session',
        snippet: 'Algorithms review',
        sourceUrl: 'https://calendar.google.com/event/1',
        occurredAt: nowIso,
        endedAt: null,
        sourceUpdatedAt: nowIso,
        metadata: {},
        retentionExpiresAt: null,
        fetchedAt: nowIso,
      },
    ]);
    await store.logAudit({
      workspaceId: WS,
      connectionId: connId,
      providerId: 'google_calendar',
      actorUserId: OWNER,
      action: 'connected',
      summary: 'Connected Google Calendar',
    });

    // Fresh restarted store reads all persisted data cleanly
    const restarted = new SupabaseIntegrationsStore(createMockSupabaseClient(db));
    expect(await restarted.listConnections(WS)).toHaveLength(1);
    expect(await restarted.listPermissionGrants(connId)).toHaveLength(1);
    expect((await restarted.getSyncCursor(connId, 'primary'))?.cursorValue).toBe('sync-token-1');
    const hist = await restarted.listSyncHistory(WS, 10);
    expect(hist).toHaveLength(1);
    expect(hist[0].providerId).toBe('google_calendar');
    expect(await restarted.listExternalRecords(WS)).toHaveLength(1);
    expect(await restarted.listAudit(WS)).toHaveLength(1);

    // Delete vault entry clears credentials
    await restarted.deleteVaultEntry(connId);
    expect(await restarted.getDecryptedTokens(connId)).toBeNull();

    // DB failure throws IntegrationsPersistenceError (no silent fallback)
    db.failNext = 'db offline';
    await expect(restarted.listConnections(WS)).rejects.toBeInstanceOf(IntegrationsPersistenceError);
  });

  it('refreshes expiring Google Calendar tokens, re-encrypts with a fresh IV, and persists rotation', async () => {
    process.env.CREDENTIAL_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.GOOGLE_OAUTH_CLIENT_ID = 'test-client-id';
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-client-secret';

    const db = createMockDbState();
    const store = new SupabaseIntegrationsStore(createMockSupabaseClient(db));
    const connId = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    await store.upsertConnection({
      id: connId,
      workspaceId: WS,
      providerId: 'google_calendar',
      status: 'connected',
      externalAccountId: 'acct-1',
      externalAccountLabel: 'yankho@example.com',
      grantedScopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
      readEnabled: true,
      writeEnabled: false,
      syncEnabled: true,
      retentionDays: 90,
      healthStatus: 'healthy',
      lastSyncAt: null,
      lastSyncStatus: null,
      lastError: null,
      connectedBy: OWNER,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    await store.saveEncryptedTokens(connId, WS, {
      accessToken: 'ya29.old-token',
      refreshToken: '1//stable-refresh',
      expiresAtMs: Date.now() - 10_000, // Already expired
      grantedScopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
      tokenType: 'Bearer',
    });
    const oldIv = String(db.tables.get('integrations.credential_vault')![0].encryption_iv);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'ya29.rotated-token',
          expires_in: 3600,
          scope: 'https://www.googleapis.com/auth/calendar.events.readonly',
          token_type: 'Bearer',
        }),
      }))
    );

    const { token } = await store.getFreshAccessToken(WS, 'google_calendar');
    expect(token).toBe('ya29.rotated-token');

    const vaultRow = db.tables.get('integrations.credential_vault')![0];
    expect(String(vaultRow.encryption_iv)).not.toBe(oldIv);
    const reloaded = await store.getDecryptedTokens(connId);
    expect(reloaded?.accessToken).toBe('ya29.rotated-token');
    expect(reloaded?.refreshToken).toBe('1//stable-refresh');
  });

  it('persists OAuth state across server restarts and rejects replay, wrong nonce, expiry, and DB failure', async () => {
    const db = createMockDbState();
    const storeA = new SupabaseOAuthStateStore(createMockSupabaseClient(db));
    const storeB = new SupabaseOAuthStateStore(createMockSupabaseClient(db)); // Simulated restart
    const now = Date.now();

    const created = await createOAuthStateRecord(
      {
        providerId: 'google_calendar',
        workspaceId: WS,
        userId: OWNER,
        includeWriteScope: false,
        nowMs: now,
      },
      storeA
    );

    // Consumed from a different instance (survives restart)
    const consumed = await consumeOAuthStateRecord(created.state, created.nonce, storeB, now + 5_000);
    expect(consumed?.workspaceId).toBe(WS);
    expect(consumed?.userId).toBe(OWNER);

    // Replay rejected
    expect(await consumeOAuthStateRecord(created.state, created.nonce, storeB, now + 6_000)).toBeNull();

    // Expired state rejected
    const expired = await createOAuthStateRecord(
      {
        providerId: 'google_calendar',
        workspaceId: WS,
        userId: OWNER,
        includeWriteScope: false,
        nowMs: now,
      },
      storeA
    );
    expect(await consumeOAuthStateRecord(expired.state, expired.nonce, storeB, now + 11 * 60 * 1000)).toBeNull();

    // Wrong nonce rejected and consumes state
    const csrf = await createOAuthStateRecord(
      {
        providerId: 'google_calendar',
        workspaceId: WS,
        userId: OWNER,
        includeWriteScope: false,
        nowMs: now,
      },
      storeA
    );
    expect(await consumeOAuthStateRecord(csrf.state, 'wrong-nonce', storeB, now + 1_000)).toBeNull();
    expect(await consumeOAuthStateRecord(csrf.state, csrf.nonce, storeB, now + 2_000)).toBeNull();

    // DB failure throws OAuthStatePersistenceError
    db.failNext = 'oauth state table down';
    await expect(consumeOAuthStateRecord('any', 'nonce', storeB, now)).rejects.toBeInstanceOf(
      OAuthStatePersistenceError
    );
  });
});

describe('Phase 2 mock/contract — Strict production fail-closed guards', () => {
  it('refuses in-memory fallbacks, missing encryption key, and missing SESSION_SECRET in NODE_ENV=production', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.SUPABASE_URL;
    delete process.env.VITE_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.CREDENTIAL_ENCRYPTION_KEY;
    delete process.env.SESSION_SECRET;

    resetJamesRepositoryForTests();
    resetIntegrationsStoreForTests();
    resetOAuthStateStoreForTests();

    expect(() => getJamesRepository()).toThrow(JamesPersistenceError);
    expect(() => getIntegrationsStore()).toThrow(IntegrationsPersistenceError);
    expect(() => getOAuthStateStore()).toThrow(OAuthStatePersistenceError);

    expect(isEncryptionKeyConfigured()).toBe(false);
    expect(() => encryptTokenSet('ya29.tok', null)).toThrow(/CREDENTIAL_ENCRYPTION_KEY/);

    // Short key is also rejected in production
    process.env.CREDENTIAL_ENCRYPTION_KEY = 'too-short';
    expect(isEncryptionKeyConfigured()).toBe(false);
    expect(() => encryptTokenSet('ya29.tok', null)).toThrow(/CREDENTIAL_ENCRYPTION_KEY/);

    // Valid 64-hex key succeeds
    process.env.CREDENTIAL_ENCRYPTION_KEY = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    expect(isEncryptionKeyConfigured()).toBe(true);
    const enc = encryptTokenSet('ya29.tok', '1//ref');
    expect(decryptTokenSet(enc).accessToken).toBe('ya29.tok');

    // Missing SESSION_SECRET throws 503 in production
    const db = createMockDbState();
    const repo = new SupabaseJamesStore(createMockSupabaseClient(db));
    await expect(
      issueConfirmationToken(
        {
          userId: OWNER,
          workspaceId: WS,
          toolName: 'create_task',
          arguments: { title: 'Test' },
          sensitivity: 'write',
        },
        repo
      )
    ).rejects.toThrow(/SESSION_SECRET/);
  });
});

describe('Phase 2 mock/contract — Route isolation, Origin CSRF, safe disconnect & 503 DB outage', () => {
  const startTestApp = async (opts: Parameters<typeof createApiApp>[0]) => {
    const app = createApiApp(opts);
    let server!: http.Server;
    let baseUrl = '';
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        resolve();
      });
    });
    return {
      baseUrl,
      close: () =>
        new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
    };
  };

  const makeAuth = (): RequestAuthenticator => async ({ authorizationHeader, workspaceId }) => {
    if (workspaceId !== WS) return { ok: false, status: 403, error: 'Wrong workspace' };
    if (authorizationHeader === 'Bearer owner') {
      return { ok: true, principal: { userId: OWNER, email: 'owner@test', workspaceId: WS, role: 'owner' } };
    }
    if (authorizationHeader === 'Bearer other') {
      return { ok: true, principal: { userId: OTHER_USER, email: 'other@test', workspaceId: WS, role: 'member' } };
    }
    return { ok: false, status: 401, error: 'Unauthorized' };
  };

  it('denies cross-user James memory read/edit/delete and blocks member from integrations audit & cross-origin connect', async () => {
    process.env.APP_URL = 'https://app.example.test';
    process.env.CREDENTIAL_ENCRYPTION_KEY = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const db = createMockDbState();
    const jamesRepo = new SupabaseJamesStore(createMockSupabaseClient(db));
    const intStore = new SupabaseIntegrationsStore(createMockSupabaseClient(db));
    const oauthStateStore = new SupabaseOAuthStateStore(createMockSupabaseClient(db));

    const ownerMem = await jamesRepo.createMemory({
      workspaceId: WS,
      category: 'profile_preference',
      title: 'Private preference',
      content: 'Owner-only secret preference',
      provenanceType: 'user_stated',
      provenanceRef: null,
      provenanceLabel: 'Owner',
      confidence: 1,
      approvalStatus: 'approved',
      approvedBy: OWNER,
      approvedAt: new Date().toISOString(),
      supersededBy: null,
      expiresAt: null,
      createdBy: OWNER,
    });

    const srv = await startTestApp({
      authenticate: makeAuth(),
      jamesRepo,
      integrationsStore: intStore,
      oauthStateStore,
    });

    try {
      // Other user cannot see, edit, or delete owner's memory
      const listRes = await fetch(`${srv.baseUrl}/api/james/memories?workspaceId=${WS}`, {
        headers: { Authorization: 'Bearer other' },
      });
      expect(listRes.status).toBe(200);
      expect(((await listRes.json()) as { memories: unknown[] }).memories).toHaveLength(0);

      const patchRes = await fetch(`${srv.baseUrl}/api/james/memories/${ownerMem.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer other' },
        body: JSON.stringify({ workspaceId: WS, title: 'Tampered' }),
      });
      expect(patchRes.status).toBe(404);

      const delRes = await fetch(`${srv.baseUrl}/api/james/memories/${ownerMem.id}?workspaceId=${WS}`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer other' },
      });
      expect(delRes.status).toBe(404);

      // Member denied on integration audit log
      const auditRes = await fetch(`${srv.baseUrl}/api/integrations/audit?workspaceId=${WS}`, {
        headers: { Authorization: 'Bearer other' },
      });
      expect(auditRes.status).toBe(403);

      // Cross-origin POST /connect rejected with 403
      const csrfRes = await fetch(`${srv.baseUrl}/api/integrations/google_calendar/connect`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer owner',
          Origin: 'https://evil.attacker.test',
        },
        body: JSON.stringify({ workspaceId: WS }),
      });
      expect(csrfRes.status).toBe(403);

      // Safe disconnect wipes vault and marks disconnected even when upstream revocation fails
      const connId = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      await intStore.upsertConnection({
        id: connId,
        workspaceId: WS,
        providerId: 'google_calendar',
        status: 'connected',
        externalAccountId: 'acct-1',
        externalAccountLabel: 'owner@test',
        grantedScopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
        readEnabled: true,
        writeEnabled: false,
        syncEnabled: true,
        retentionDays: 90,
        healthStatus: 'healthy',
        lastSyncAt: null,
        lastSyncStatus: null,
        lastError: null,
        connectedBy: OWNER,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      await intStore.saveEncryptedTokens(connId, WS, {
        accessToken: 'ya29.tok',
        refreshToken: '1//ref',
        expiresAtMs: Date.now() + 3600_000,
        grantedScopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
        tokenType: 'Bearer',
      });

      const realFetch = globalThis.fetch;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('oauth2.googleapis.com/revoke')) {
            throw new Error('Upstream network failure');
          }
          return realFetch(input, init);
        })
      );

      const discRes = await fetch(`${srv.baseUrl}/api/integrations/google_calendar/disconnect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
        body: JSON.stringify({ workspaceId: WS, purgeRecords: true }),
      });
      expect(discRes.status).toBe(200);
      const discJson = (await discRes.json()) as { ok: boolean; revokedUpstream: boolean };
      expect(discJson.ok).toBe(true);
      expect(discJson.revokedUpstream).toBe(false);
      expect(await intStore.getDecryptedTokens(connId)).toBeNull();
      expect((await intStore.getConnection(WS, 'google_calendar'))?.status).toBe('disconnected');

      // DB outage surfaces as HTTP 503 JSON instead of empty fallback
      db.failNext = 'supabase unavailable';
      const outageRes = await fetch(`${srv.baseUrl}/api/james/memories?workspaceId=${WS}`, {
        headers: { Authorization: 'Bearer owner' },
      });
      expect(outageRes.status).toBe(503);
    } finally {
      await srv.close();
    }
  });
});
