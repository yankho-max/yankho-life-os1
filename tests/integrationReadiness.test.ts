import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { createEmptyWorkspaceData } from '../src/lib/idb.ts';
import {
  ALL_MODULE_SLUGS,
  isLockedModule,
  LOCKED_MODULE_SLUGS,
  MODULE_REGISTRY,
  normalizeEnabledModules,
} from '../src/lib/modules.ts';
import {
  fetchCanonicalModuleCatalog,
  pullAuthenticatedWorkspace,
  TABLE_COLUMN_CONTRACTS,
} from '../src/lib/supabaseSync.ts';
import { InMemoryIntegrationsStore } from '../server/integrations/vault.ts';
import { buildUnifiedContext } from '../server/james/contextEngine.ts';
import { InMemoryJamesStore } from '../server/james/store.ts';
import { issueConfirmationToken, resolveConfirmationToken } from '../server/ai/confirmations.ts';

const WS = '22222222-2222-4222-8222-222222222222';
const OWNER = '11111111-1111-4111-8111-111111111111';
const MEMBER = '33333333-3333-4333-8333-333333333333';

describe('Module registry reconciliation (15 canonical modules)', () => {
  it('matches migration 0006 core.module_catalog and migration 0003 default enabled_modules 1:1', () => {
    expect(MODULE_REGISTRY).toHaveLength(15);
    expect(ALL_MODULE_SLUGS).toContain('james');
    expect(ALL_MODULE_SLUGS).toContain('integrations');

    const sql0006 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/0006_module_registry_seed.sql'),
      'utf8'
    );
    const matches = Array.from(
      sql0006.matchAll(/\(\s*'([a-z-]+)'\s*,\s*'([^']+)'\s*,\s*'[^']*'\s*,\s*'([^']+)'\s*,\s*(\d+)\s*,\s*(true|false)\s*\)/g)
    );
    const catalogSlugs = matches.map((m) => m[1]);
    expect(catalogSlugs).toEqual(ALL_MODULE_SLUGS);

    const sql0003 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/0003_domain_schemas_and_tables.sql'),
      'utf8'
    );
    const defaultMatch = sql0003.match(/enabled_modules\s+text\[\]\s+not null default array\[([\s\S]*?)\]/i);
    expect(defaultMatch).toBeTruthy();
    const defaultSlugs = Array.from(defaultMatch![1].matchAll(/'([a-z-]+)'/g)).map((m) => m[1]);
    expect(defaultSlugs).toEqual(ALL_MODULE_SLUGS);
  });

  it('locks required system modules and restores james/integrations onto legacy 13-module arrays', () => {
    for (const slug of LOCKED_MODULE_SLUGS) {
      expect(isLockedModule(slug)).toBe(true);
    }
    expect(isLockedModule('goals')).toBe(false);
    expect(isLockedModule('wellness')).toBe(false);

    const legacy13 = ALL_MODULE_SLUGS.filter((s) => s !== 'james' && s !== 'integrations');
    expect(legacy13).toHaveLength(13);

    const normalized = normalizeEnabledModules([...legacy13, 'nonexistent-legacy-slug']);
    expect(normalized).toHaveLength(15);
    expect(normalized).toContain('james');
    expect(normalized).toContain('integrations');
    expect(normalized).not.toContain('nonexistent-legacy-slug' as never);

    // Optional module preference (e.g. disabling wellness) stays preserved while locked modules remain active
    const subset = normalizeEnabledModules(['goals', 'finance']);
    expect(subset).toEqual([
      'command-centre',
      'goals',
      'finance',
      'james',
      'integrations',
      'administration',
    ]);
  });

  it('normalizes legacy 13-module workspace_settings rows during pull and reads core.module_catalog cleanly', async () => {
    expect(TABLE_COLUMN_CONTRACTS['core.module_catalog']).toEqual([
      'slug',
      'name',
      'description',
      'category',
      'sort_order',
      'is_core',
    ]);

    const legacy13 = ALL_MODULE_SLUGS.filter((s) => s !== 'james' && s !== 'integrations');
    const catalogRows = MODULE_REGISTRY.map((m, idx) => ({
      slug: m.slug,
      name: m.name,
      description: m.description,
      category: m.group,
      sort_order: idx + 1,
      is_core: m.isCore,
    }));

    const client = {
      from: () => makeQuery([]),
      schema: (schema: string) => ({
        from: (table: string) => makeQuery(resolveRows(`${schema}.${table}`)),
      }),
    } as unknown as SupabaseClient;

    function resolveRows(key: string): Record<string, unknown>[] {
      if (key === 'core.workspace_settings') {
        return [
          {
            workspace_id: WS,
            workspace_name: 'Legacy Workspace',
            default_currency: 'USD',
            theme_preference: 'dark',
            owner_display_name: 'Owner',
            enabled_modules: legacy13,
            updated_at: new Date().toISOString(),
          },
        ];
      }
      if (key === 'core.module_catalog') return catalogRows;
      return [];
    }

    function makeQuery(rows: Record<string, unknown>[]) {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        is: () => builder,
        order: () => builder,
        range: () => builder,
        limit: () => builder,
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(resolve),
      };
      return builder;
    }

    const catalog = await fetchCanonicalModuleCatalog(client);
    expect(catalog.source).toBe('supabase');
    expect(catalog.modules.map((m) => m.slug)).toEqual(ALL_MODULE_SLUGS);

    const pulled = await pullAuthenticatedWorkspace({
      client,
      workspaceId: WS,
      userId: OWNER,
      localData: createEmptyWorkspaceData('Local'),
      pendingQueue: [],
    });
    expect(pulled.merged.settings.enabledModules).toEqual(ALL_MODULE_SLUGS);
  });
});

describe('James unified context role & external connection ownership isolation', () => {
  it('excludes another owner external records from a workspace member unified context', async () => {
    const jamesRepo = new InMemoryJamesStore();
    const intStore = new InMemoryIntegrationsStore();
    const ownerConnId = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    await intStore.upsertConnection({
      id: ownerConnId,
      workspaceId: WS,
      providerId: 'google_calendar',
      status: 'connected',
      externalAccountId: 'acct-owner',
      externalAccountLabel: 'owner@example.com',
      grantedScopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
      readEnabled: true,
      writeEnabled: false,
      syncEnabled: true,
      retentionDays: 90,
      healthStatus: 'healthy',
      lastSyncAt: nowIso,
      lastSyncStatus: 'succeeded',
      lastError: null,
      connectedBy: OWNER,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    await intStore.upsertExternalRecords([
      {
        id: crypto.randomUUID(),
        workspaceId: WS,
        connectionId: ownerConnId,
        providerId: 'google_calendar',
        externalId: 'owner-private-evt',
        recordType: 'calendar_event',
        title: 'Owner Private Board Meeting',
        snippet: 'Confidential compensation review',
        sourceUrl: 'https://calendar.google.com/event/owner-private',
        occurredAt: nowIso,
        endedAt: null,
        sourceUpdatedAt: nowIso,
        metadata: {},
        retentionExpiresAt: null,
        fetchedAt: nowIso,
      },
    ]);

    const memberCtx = await buildUnifiedContext({
      workspaceId: WS,
      userId: MEMBER,
      userRole: 'member',
      jamesRepo,
      integrationsStore: intStore,
    });
    expect(memberCtx.sourceCounts.externalRecords).toBe(0);
    expect(memberCtx.items.some((i) => i.title.includes('Owner Private Board Meeting'))).toBe(false);

    const ownerCtx = await buildUnifiedContext({
      workspaceId: WS,
      userId: OWNER,
      userRole: 'owner',
      jamesRepo,
      integrationsStore: intStore,
    });
    expect(ownerCtx.sourceCounts.externalRecords).toBe(1);
    expect(ownerCtx.items.some((i) => i.title.includes('Owner Private Board Meeting'))).toBe(true);
  });
});

describe('Persistent confirmation atomic claim concurrency', () => {
  it('allows only one caller to claim a pending confirmation when two approvals race in parallel', async () => {
    const repo = new InMemoryJamesStore();
    const issued = await issueConfirmationToken(
      {
        userId: OWNER,
        workspaceId: WS,
        toolName: 'delete_record',
        arguments: { table: 'tasks', id: 'task-1' },
        sensitivity: 'sensitive',
      },
      repo
    );

    const [resA, resB] = await Promise.all([
      resolveConfirmationToken(
        {
          confirmationId: issued.confirmationId,
          signature: issued.signature,
          userId: OWNER,
          workspaceId: WS,
          role: 'owner',
          decision: 'approve',
        },
        repo
      ),
      resolveConfirmationToken(
        {
          confirmationId: issued.confirmationId,
          signature: issued.signature,
          userId: OWNER,
          workspaceId: WS,
          role: 'owner',
          decision: 'approve',
        },
        repo
      ),
    ]);

    const outcomes = [resA, resB];
    const winners = outcomes.filter((r) => r.ok);
    const conflicts = outcomes.filter((r) => !r.ok);

    expect(winners).toHaveLength(1);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ ok: false, statusCode: 409 });
  });
});
