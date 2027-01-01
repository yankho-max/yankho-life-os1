import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiApp, type CreateAppOptions } from '../server/app.ts';
import { InMemoryJamesStore } from '../server/james/store.ts';
import { InMemoryIntegrationsStore } from '../server/integrations/vault.ts';
import { InMemoryWorkspaceMembersStore } from '../server/workspace/routes.ts';
import {
  isBriefingDueNow,
  isRuleDueNow,
  runAutomationSweep,
  runProactiveBriefingSweep,
  runRetentionSweep,
} from '../server/jobs/engine.ts';

async function startServer(options: CreateAppOptions = {}) {
  const app = createApiApp(options);
  let server!: http.Server;
  const baseUrl = await new Promise<string>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
  return {
    baseUrl,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

const OWNER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMBER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const WS_ID = '11111111-1111-4111-8111-111111111111';

describe('Jobs Engine, Workspace RBAC, Retention Purge & Push Readiness', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('evaluates automation schedule & idempotency cooldown accurately', () => {
    const sunday1900Utc = new Date('2027-01-03T19:00:00Z'); // Sunday
    expect(isRuleDueNow('Sunday 18:00', null, sunday1900Utc)).toBe(true);
    expect(isRuleDueNow('Sunday 20:00', null, sunday1900Utc)).toBe(false);
    expect(isRuleDueNow('Monday 09:00', null, sunday1900Utc)).toBe(false);
    expect(isRuleDueNow('Daily 08:00', '2027-01-03T14:00:00Z', sunday1900Utc)).toBe(false);
    expect(isRuleDueNow('Daily 08:00', '2027-01-02T06:00:00Z', sunday1900Utc)).toBe(true);
    expect(isRuleDueNow('Manual trigger', null, sunday1900Utc, false)).toBe(false);
    expect(isRuleDueNow('Manual trigger', null, sunday1900Utc, true)).toBe(true);

    expect(isBriefingDueNow('07:30', false, sunday1900Utc)).toBe(true);
    expect(isBriefingDueNow('07:30', true, sunday1900Utc)).toBe(false);
    expect(isBriefingDueNow('07:30', true, sunday1900Utc, true)).toBe(true);
  });

  it('runs proactive daily briefing deterministically without mocked AI when GEMINI_API_KEY is unset', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;

    const jamesRepo = new InMemoryJamesStore();
    const integrationsStore = new InMemoryIntegrationsStore();

    const first = await runProactiveBriefingSweep({
      workspaceId: WS_ID,
      actorUserId: OWNER_ID,
      force: true,
      jamesRepo,
      integrationsStore,
      now: new Date('2027-01-05T08:00:00Z'),
    });

    expect(first.generated).toBe(true);
    expect(first.aiGenerated).toBe(false);
    expect(first.aiErrorCode).toBe('missing_key');
    expect(first.usedAiProvider).toBe('workspace_calculation_no_ai');
    expect(first.title).toBe('[Workspace Summary 2027-01-05 · Not AI]');
    expect(first.summary).toContain('GEMINI_API_KEY not configured');
    expect(first.summary).toContain('NOT AI-generated');

    const duplicate = await runProactiveBriefingSweep({
      workspaceId: WS_ID,
      actorUserId: OWNER_ID,
      force: false,
      jamesRepo,
      integrationsStore,
      now: new Date('2027-01-05T09:00:00Z'),
    });

    expect(duplicate.generated).toBe(false);
    expect(duplicate.skippedReason).toContain('already generated');
  });

  it('updates and purges expired external records via IntegrationsStore and retention sweep', async () => {
    const store = new InMemoryIntegrationsStore();
    const connId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

    await store.upsertExternalRecords([
      {
        id: 'ext-1',
        connectionId: connId,
        workspaceId: WS_ID,
        providerId: 'google_calendar',
        externalId: 'cal-evt-old',
        recordType: 'calendar_event',
        title: 'Old Synced Event',
        snippet: 'Fetched 40 days ago',
        sourceUrl: '',
        occurredAt: '2026-11-01T10:00:00Z',
        endedAt: null,
        sourceUpdatedAt: null,
        fetchedAt: '2026-11-01T10:00:00Z',
        retentionExpiresAt: '2027-02-01T00:00:00Z',
        metadata: {},
      },
      {
        id: 'ext-2',
        connectionId: connId,
        workspaceId: WS_ID,
        providerId: 'google_calendar',
        externalId: 'cal-evt-fresh',
        recordType: 'calendar_event',
        title: 'Fresh Synced Event',
        snippet: 'Fetched just now',
        sourceUrl: '',
        occurredAt: new Date().toISOString(),
        endedAt: null,
        sourceUpdatedAt: null,
        fetchedAt: new Date().toISOString(),
        retentionExpiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        metadata: {},
      },
    ]);

    const updated = await store.updateExternalRecordsRetention(connId, 7);
    expect(updated.purgedCount).toBe(1);

    const sweep = await runRetentionSweep({ workspaceId: WS_ID, integrationsStore: store, supabaseClient: null });
    expect(sweep.purgedExternalRecords).toBe(0);

    const remaining = await store.listExternalRecords(WS_ID);
    expect(remaining.map((r) => r.externalId)).toEqual(['cal-evt-fresh']);
  });

  it('authorizes /api/jobs/* via JOB_SCHEDULER_SECRET or owner role and rejects non-admin member with 403', async () => {
    process.env.JOB_SCHEDULER_SECRET = 'scheduler-secret-token-xyz-123';
    let currentRole: 'owner' | 'member' = 'member';

    const srv = await startServer({
      authenticate: async () => ({
        ok: true,
        principal: {
          userId: currentRole === 'owner' ? OWNER_ID : MEMBER_ID,
          email: `${currentRole}@test.local`,
          workspaceId: WS_ID,
          role: currentRole,
        },
      }),
      jamesRepo: new InMemoryJamesStore(),
      integrationsStore: new InMemoryIntegrationsStore(),
    });

    try {
      const denied = await fetch(`${srv.baseUrl}/api/jobs/automations/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer user-jwt' },
        body: JSON.stringify({ workspaceId: WS_ID }),
      });
      expect(denied.status).toBe(403);

      currentRole = 'owner';
      const ownerRes = await fetch(`${srv.baseUrl}/api/jobs/automations/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer user-jwt' },
        body: JSON.stringify({
          workspaceId: WS_ID,
          force: true,
          rules: [
            {
              id: 'rule-1',
              workspaceId: WS_ID,
              name: 'Weekly Review',
              triggerEvent: 'Sunday 18:00',
              actionSummary: 'Create weekly review checklist',
              isEnabled: true,
              lastRunAt: null,
            },
          ],
        }),
      });
      expect(ownerRes.status).toBe(200);
      const ownerJson = (await ownerRes.json()) as {
        ok: boolean;
        results: Array<{ executedRuleIds: string[] }>;
      };
      expect(ownerJson.ok).toBe(true);
      expect(ownerJson.results[0]?.executedRuleIds).toEqual(['rule-1']);

      const schedRes = await fetch(`${srv.baseUrl}/api/jobs/run`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer scheduler-secret-token-xyz-123',
        },
        body: JSON.stringify({ workspaceId: WS_ID }),
      });
      expect(schedRes.status).toBe(200);
    } finally {
      await srv.close();
    }
  });

  it('enforces Workspace RBAC & prevents demoting or removing the last owner (409)', async () => {
    const membersStore = new InMemoryWorkspaceMembersStore();
    membersStore.seed({ workspaceId: WS_ID, userId: OWNER_ID, role: 'owner', email: 'owner@test.local' });
    membersStore.seed({ workspaceId: WS_ID, userId: MEMBER_ID, role: 'member', email: 'member@test.local' });

    let callerId = OWNER_ID;
    let callerRole = 'owner';

    const srv = await startServer({
      authenticate: async () => ({
        ok: true,
        principal: { userId: callerId, email: `${callerRole}@test.local`, workspaceId: WS_ID, role: callerRole },
      }),
      workspaceMembersStore: membersStore,
    });

    try {
      // Cannot demote sole owner
      const demoteRes = await fetch(`${srv.baseUrl}/api/workspace/members/${OWNER_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok' },
        body: JSON.stringify({ workspaceId: WS_ID, role: 'member' }),
      });
      expect(demoteRes.status).toBe(409);

      // Cannot remove sole owner
      const delOwnerRes = await fetch(`${srv.baseUrl}/api/workspace/members/${OWNER_ID}?workspaceId=${WS_ID}`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer tok' },
      });
      expect(delOwnerRes.status).toBe(409);

      // Member role cannot mutate members
      callerId = MEMBER_ID;
      callerRole = 'member';
      const forbiddenRes = await fetch(`${srv.baseUrl}/api/workspace/members/${MEMBER_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok' },
        body: JSON.stringify({ workspaceId: WS_ID, role: 'admin' }),
      });
      expect(forbiddenRes.status).toBe(403);
    } finally {
      await srv.close();
    }
  });

  it('reports Web Push unconfigured honestly and gates /api/push/subscribe with 503 when VAPID is unset', async () => {
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;

    const srv = await startServer({
      authenticate: async () => ({
        ok: true,
        principal: { userId: OWNER_ID, email: 'owner@test.local', workspaceId: WS_ID, role: 'owner' },
      }),
    });

    try {
      const cfgRes = await fetch(`${srv.baseUrl}/api/push/config`);
      expect(cfgRes.status).toBe(200);
      expect(await cfgRes.json()).toMatchObject({ configured: false, deliveryMode: 'not_configured' });

      const subRes = await fetch(`${srv.baseUrl}/api/push/subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok' },
        body: JSON.stringify({
          workspaceId: WS_ID,
          subscription: { endpoint: 'https://push.example/sub', keys: { p256dh: 'k1', auth: 'k2' } },
        }),
      });
      expect(subRes.status).toBe(503);
    } finally {
      await srv.close();
    }
  });

  it('evaluates runAutomationSweep directly without duplicate execution in memory mode', async () => {
    const jamesRepo = new InMemoryJamesStore();
    const res = await runAutomationSweep({
      workspaceId: WS_ID,
      actorUserId: OWNER_ID,
      force: true,
      jamesRepo,
      supabaseClient: null,
      rules: [
        {
          id: 'r-enabled',
          workspaceId: WS_ID,
          name: 'Morning Check',
          triggerEvent: 'Daily 08:00',
          actionSummary: 'Plan top 3 priorities',
          isEnabled: true,
          lastRunAt: null,
        },
        {
          id: 'r-disabled',
          workspaceId: WS_ID,
          name: 'Paused Rule',
          triggerEvent: 'Daily 08:00',
          actionSummary: 'Should not run',
          isEnabled: false,
          lastRunAt: null,
        },
      ],
    });
    expect(res.evaluatedCount).toBe(1);
    expect(res.executedCount).toBe(1);
    expect(res.executedRuleIds).toEqual(['r-enabled']);
  });
});
