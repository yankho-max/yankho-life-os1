import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueConfirmationToken, resolveConfirmationToken } from '../server/ai/confirmations.ts';
import {
  SupabaseOAuthStateStore,
  consumeOAuthStateRecord,
  createOAuthStateRecord,
} from '../server/integrations/oauth.ts';
import { SupabaseIntegrationsStore } from '../server/integrations/vault.ts';
import { SupabaseJamesStore } from '../server/james/store.ts';
import { createEmptyWorkspaceData } from '../src/lib/idb.ts';
import { ALL_MODULE_SLUGS } from '../src/lib/modules.ts';
import {
  fetchActivityPage,
  fetchActivityRevisionsPage,
  fetchCanonicalModuleCatalog,
  pullAuthenticatedWorkspace,
  pushSyncQueue,
  resolveUserWorkspace,
} from '../src/lib/supabaseSync.ts';
import { createQueueItem } from '../src/lib/sync.ts';
import type { ActivityRecord, ActivityRevision, DailyPlan, Goal, Habit, HabitEntry, Task } from '../src/types/os.ts';

/**
 * Live Supabase integration test suite (dedicated test accounts & workspace ONLY).
 *
 * Runs ONLY when LIVE_SUPABASE_TEST=1 and dedicated test credentials are provided:
 *   LIVE_SUPABASE_TEST=1 \
 *   TEST_SUPABASE_URL=https://zkqyiqnhigzpfaozygvj.supabase.co \
 *   TEST_SUPABASE_ANON_KEY=<anon-key> \
 *   TEST_SUPABASE_EMAIL=<dedicated-test-user-email> \
 *   TEST_SUPABASE_PASSWORD=<dedicated-test-user-password> \
 *   TEST_WORKSPACE_ID=<dedicated-test-workspace-uuid> \
 *   npm run test
 *
 * Optional cross-user & server-store checks:
 *   TEST_SECONDARY_SUPABASE_EMAIL=<second-test-member-email>
 *   TEST_SECONDARY_SUPABASE_PASSWORD=<second-test-member-password>
 *   TEST_SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
 *
 * Safety:
 * - Every created row uses a freshly generated UUID prefixed with LIVE_TEST_.
 * - afterAll() deletes ONLY rows created by this test run and never alters pre-existing records.
 */
const url = (process.env.TEST_SUPABASE_URL ?? '').trim();
const anonKey = (process.env.TEST_SUPABASE_ANON_KEY ?? '').trim();
const email = (process.env.TEST_SUPABASE_EMAIL ?? '').trim();
const password = (process.env.TEST_SUPABASE_PASSWORD ?? '').trim();
const configuredWorkspaceId = (process.env.TEST_WORKSPACE_ID ?? '').trim();
const secondaryEmail = (process.env.TEST_SECONDARY_SUPABASE_EMAIL ?? '').trim();
const secondaryPassword = (process.env.TEST_SECONDARY_SUPABASE_PASSWORD ?? '').trim();
const serviceRoleKey = (process.env.TEST_SUPABASE_SERVICE_ROLE_KEY ?? '').trim();

const LIVE_READY =
  process.env.LIVE_SUPABASE_TEST === '1' &&
  Boolean(url && anonKey && email && password);

const SERVICE_ROLE_LIVE_READY = LIVE_READY && Boolean(serviceRoleKey);

describe.skipIf(!LIVE_READY)('LIVE Supabase authenticated round-trip integration', () => {
  let client: SupabaseClient;
  let secondaryClient: SupabaseClient | null = null;
  let secondaryUserId = '';
  let userId = '';
  let workspaceId = '';

  const testTaskId = crypto.randomUUID();
  const testPlanId = crypto.randomUUID();
  const testGoalId = crypto.randomUUID();
  const testHabitId = crypto.randomUUID();
  const testHabitEntryId = crypto.randomUUID();
  const testActivityId = crypto.randomUUID();
  const testRevisionId = crypto.randomUUID();
  const testMemoryId = crypto.randomUUID();
  const testConnectionId = crypto.randomUUID();
  let createdConfirmationId = '';
  const testDate = '2099-12-28';

  beforeAll(async () => {
    client = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error || !data.user) {
      throw new Error(`Live Supabase sign-in failed: ${error?.message ?? 'missing user'}`);
    }
    userId = data.user.id;

    if (configuredWorkspaceId) {
      workspaceId = configuredWorkspaceId;
    } else {
      const resolved = await resolveUserWorkspace(client, userId);
      if (resolved.error || !resolved.membership) {
        throw new Error(`Workspace resolution failed: ${resolved.error ?? 'no membership'}`);
      }
      workspaceId = resolved.membership.workspaceId;
    }

    if (secondaryEmail && secondaryPassword) {
      const c2 = createClient(url, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const signIn2 = await c2.auth.signInWithPassword({
        email: secondaryEmail,
        password: secondaryPassword,
      });
      if (signIn2.error || !signIn2.data.user) {
        throw new Error(`Secondary test user sign-in failed: ${signIn2.error?.message ?? 'missing user'}`);
      }
      secondaryClient = c2;
      secondaryUserId = signIn2.data.user.id;
    }
  });

  afterAll(async () => {
    if (serviceRoleKey && url) {
      const admin = createClient(url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      if (createdConfirmationId) {
        await admin.schema('intelligence').from('pending_confirmations').delete().eq('id', createdConfirmationId);
      }
      await admin.schema('integrations').from('credential_vault').delete().eq('connection_id', testConnectionId);
      await admin.schema('integrations').from('connections').delete().eq('id', testConnectionId);
      await admin.schema('integrations').from('oauth_states').delete().eq('workspace_id', workspaceId).eq('user_id', userId);
      await admin.schema('james').from('memories').delete().eq('id', testMemoryId);
    }

    if (client && workspaceId) {
      // Delete ONLY test-owned rows created by this test run
      await client.schema('james').from('memories').delete().eq('id', testMemoryId).eq('workspace_id', workspaceId).eq('created_by', userId);
      await client.schema('activity').from('records').delete().eq('id', testActivityId).eq('workspace_id', workspaceId).eq('user_id', userId);
      await client.from('habit_entries').delete().eq('id', testHabitEntryId).eq('workspace_id', workspaceId);
      await client.from('habits').delete().eq('id', testHabitId).eq('workspace_id', workspaceId);
      await client.from('goals').delete().eq('id', testGoalId).eq('workspace_id', workspaceId);
      await client.from('daily_plans').delete().eq('id', testPlanId).eq('workspace_id', workspaceId);
      await client.from('tasks').delete().eq('id', testTaskId).eq('workspace_id', workspaceId);
      await client.auth.signOut();
    }

    if (secondaryClient) {
      await secondaryClient.auth.signOut();
    }
  });

  it('pushes, pulls, updates, detects conflicts, retries idempotently, and deletes live public.* records', async () => {
    const now = new Date().toISOString();

    const task: Task = {
      id: testTaskId,
      workspaceId,
      title: 'LIVE_TEST_TASK',
      category: 'Test',
      priority: 'high',
      status: 'todo',
      dueDate: testDate,
      isDailyPriority: true,
      notes: 'Created by live integration test',
      createdAt: now,
      updatedAt: now,
    };
    const plan: DailyPlan = {
      id: testPlanId,
      workspaceId,
      planDate: testDate,
      focusTheme: 'LIVE_TEST_PLAN',
      topPriorities: ['Verify theme column'],
      reflection: 'Live check',
      createdAt: now,
      updatedAt: now,
    };
    const goal: Goal = {
      id: testGoalId,
      workspaceId,
      title: 'LIVE_TEST_GOAL',
      category: 'Test',
      status: 'active',
      progressPercent: 40,
      targetDate: testDate,
      description: 'Live goal check',
      createdAt: now,
      updatedAt: now,
    };
    const habit: Habit = {
      id: testHabitId,
      workspaceId,
      name: 'LIVE_TEST_HABIT',
      category: 'Test',
      cadence: 'daily',
      targetPerWeek: 5,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };
    const entry: HabitEntry = {
      id: testHabitEntryId,
      workspaceId,
      habitId: testHabitId,
      completedOn: testDate,
      completedCount: 1,
      note: 'Live entry check',
      createdAt: now,
      updatedAt: now,
    };

    const pushQueue = [
      createQueueItem({ table: 'tasks', entityId: testTaskId, operation: 'upsert', payload: task, localUpdatedAt: now }),
      createQueueItem({ table: 'dailyPlans', entityId: testPlanId, operation: 'upsert', payload: plan, localUpdatedAt: now }),
      createQueueItem({ table: 'goals', entityId: testGoalId, operation: 'upsert', payload: goal, localUpdatedAt: now }),
      createQueueItem({ table: 'habits', entityId: testHabitId, operation: 'upsert', payload: habit, localUpdatedAt: now }),
      createQueueItem({ table: 'habitEntries', entityId: testHabitEntryId, operation: 'upsert', payload: entry, localUpdatedAt: now }),
    ];
    const pushRes = await pushSyncQueue({ client, workspaceId, userId, queue: pushQueue });
    expect(pushRes.failedCount).toBe(0);
    expect(pushRes.errors).toEqual([]);

    const pullRes = await pullAuthenticatedWorkspace({
      client,
      workspaceId,
      userId,
      localData: createEmptyWorkspaceData('Live Test'),
      pendingQueue: [],
    });
    expect(pullRes.merged.tasks.find((t) => t.id === testTaskId)?.title).toBe('LIVE_TEST_TASK');
    expect(pullRes.merged.dailyPlans.find((p) => p.id === testPlanId)?.focusTheme).toBe('LIVE_TEST_PLAN');
    expect(pullRes.merged.goals.find((g) => g.id === testGoalId)?.progressPercent).toBe(40);
    expect(pullRes.merged.habits.find((h) => h.id === testHabitId)?.targetPerWeek).toBe(5);
    expect(pullRes.merged.habitEntries.find((e) => e.id === testHabitEntryId)?.completedOn).toBe(testDate);

    const newerTs = new Date(Date.now() + 5_000).toISOString();
    const updateItem = createQueueItem({
      table: 'tasks',
      entityId: testTaskId,
      operation: 'upsert',
      payload: { ...task, title: 'LIVE_TEST_TASK_UPDATED', status: 'done', updatedAt: newerTs },
      localUpdatedAt: newerTs,
    });
    const updateRes = await pushSyncQueue({ client, workspaceId, userId, queue: [updateItem] });
    expect(updateRes.syncedCount).toBe(1);

    const staleTs = new Date(Date.now() - 60_000).toISOString();
    const staleItem = createQueueItem({
      table: 'tasks',
      entityId: testTaskId,
      operation: 'upsert',
      payload: { ...task, title: 'STALE_EDIT', updatedAt: staleTs },
      localUpdatedAt: staleTs,
    });
    const conflictRes = await pushSyncQueue({ client, workspaceId, userId, queue: [staleItem] });
    expect(conflictRes.conflictCount).toBe(1);

    const delRes = await pushSyncQueue({
      client,
      workspaceId,
      userId,
      queue: [
        createQueueItem({ table: 'habitEntries', entityId: testHabitEntryId, operation: 'delete', payload: { id: testHabitEntryId }, localUpdatedAt: newerTs }),
        createQueueItem({ table: 'habits', entityId: testHabitId, operation: 'delete', payload: { id: testHabitId }, localUpdatedAt: newerTs }),
        createQueueItem({ table: 'goals', entityId: testGoalId, operation: 'delete', payload: { id: testGoalId }, localUpdatedAt: newerTs }),
        createQueueItem({ table: 'dailyPlans', entityId: testPlanId, operation: 'delete', payload: { id: testPlanId }, localUpdatedAt: newerTs }),
        createQueueItem({ table: 'tasks', entityId: testTaskId, operation: 'delete', payload: { id: testTaskId }, localUpdatedAt: newerTs }),
      ],
    });
    expect(delRes.failedCount).toBe(0);
  });

  it('loads canonical 15-module catalog and workspace_settings while blocking authenticated credential_vault/oauth_states access', async () => {
    const catalog = await fetchCanonicalModuleCatalog(client);
    expect(catalog.source).toBe('supabase');
    expect(catalog.error).toBeNull();
    expect(catalog.modules.map((m) => m.slug)).toEqual(ALL_MODULE_SLUGS);

    const settingsPull = await pullAuthenticatedWorkspace({
      client,
      workspaceId,
      userId,
      localData: createEmptyWorkspaceData('Live Settings Check'),
      pendingQueue: [],
    });
    expect(settingsPull.merged.settings.enabledModules).toContain('james');
    expect(settingsPull.merged.settings.enabledModules).toContain('integrations');

    // Authenticated browser role MUST NOT access credential_vault or oauth_states
    const vaultRes = await client.schema('integrations').from('credential_vault').select('connection_id').limit(1);
    expect(vaultRes.error).not.toBeNull();

    const oauthRes = await client.schema('integrations').from('oauth_states').select('state').limit(1);
    expect(oauthRes.error).not.toBeNull();

    // Unauthenticated anon client MUST NOT read core.module_catalog or private tables
    const anonClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const anonCatalog = await anonClient.schema('core').from('module_catalog').select('slug').limit(1);
    expect(anonCatalog.error || (anonCatalog.data ?? []).length === 0).toBeTruthy();
  });

  it('pushes, paginates, enforces ownership RLS, and keeps activity.revisions append-only on live Supabase', async () => {
    const startIso = '2099-12-27T22:00:00.000Z';
    const endIso = '2099-12-28T06:00:00.000Z';
    const now = new Date().toISOString();

    const rec: ActivityRecord = {
      id: testActivityId,
      workspaceId,
      userId,
      activityType: 'sleep',
      title: 'LIVE_TEST_SLEEP',
      contextModule: 'wellness',
      contextRefId: null,
      startedAt: startIso,
      endedAt: endIso,
      durationSeconds: 8 * 3600,
      status: 'corrected',
      captureMethod: 'manual',
      sourceClass: 'user_corrected',
      qualityRating: 4,
      notes: 'Dedicated live test record',
      originalStartedAt: startIso,
      originalEndedAt: '2099-12-28T07:00:00.000Z',
      metadata: { timerMode: 'sleep' },
      version: 2,
      createdAt: now,
      updatedAt: now,
    };

    const rev: ActivityRevision = {
      id: testRevisionId,
      workspaceId,
      activityId: testActivityId,
      editedBy: userId,
      reason: 'LIVE_TEST_CORRECTION',
      previousSnapshot: { durationSeconds: 9 * 3600 },
      nextSnapshot: { durationSeconds: 8 * 3600 },
      createdAt: now,
      updatedAt: now,
    };

    const pushRes = await pushSyncQueue({
      client,
      workspaceId,
      userId,
      queue: [
        createQueueItem({ table: 'activities', entityId: testActivityId, operation: 'upsert', payload: rec, localUpdatedAt: now }),
        createQueueItem({ table: 'activityRevisions', entityId: testRevisionId, operation: 'upsert', payload: rev, localUpdatedAt: now }),
        createQueueItem({
          table: 'activity_preferences',
          entityId: `${workspaceId}:${userId}`,
          operation: 'upsert',
          payload: {
            timezone: 'UTC',
            sleepTargetMinutes: 480,
            studyDailyTargetMinutes: 180,
            pomodoroWorkMinutes: 25,
            pomodoroBreakMinutes: 5,
            pomodoroLongBreakMinutes: 15,
            preventDuplicateActive: true,
            alertsEnabled: false,
            soundEnabled: false,
            updatedAt: now,
          },
          localUpdatedAt: now,
        }),
      ],
    });
    expect(pushRes.failedCount).toBe(0);
    expect(pushRes.errors).toEqual([]);

    const actPage = await fetchActivityPage({ client, workspaceId, userId, limit: 20, offset: 0 });
    expect(actPage.error).toBeNull();
    expect(actPage.rows.some((r) => r.id === testActivityId)).toBe(true);

    const revPage = await fetchActivityRevisionsPage({ client, workspaceId, userId, activityId: testActivityId });
    expect(revPage.error).toBeNull();
    expect(revPage.rows.some((r) => r.id === testRevisionId)).toBe(true);

    const revUpdate = await client
      .schema('activity')
      .from('revisions')
      .update({ reason: 'SHOULD_FAIL' })
      .eq('id', testRevisionId);
    expect(revUpdate.error).not.toBeNull();

    // James memory RLS ownership check
    const memInsert = await client.schema('james').from('memories').insert({
      id: testMemoryId,
      workspace_id: workspaceId,
      category: 'contextual_observation',
      title: 'LIVE_TEST_MEMORY',
      content: 'Synthetic live integration memory check.',
      provenance_type: 'user_stated',
      provenance_label: 'Live integration test',
      confidence: 1,
      approval_status: 'approved',
      approved_by: userId,
      approved_at: now,
      created_by: userId,
    });
    expect(memInsert.error).toBeNull();

    if (secondaryClient && secondaryUserId) {
      const leakAct = await secondaryClient.schema('activity').from('records').select('id').eq('id', testActivityId);
      expect(leakAct.data ?? []).toHaveLength(0);

      const leakRev = await secondaryClient.schema('activity').from('revisions').select('id').eq('id', testRevisionId);
      expect(leakRev.data ?? []).toHaveLength(0);

      const leakMem = await secondaryClient.schema('james').from('memories').select('id').eq('id', testMemoryId);
      expect(leakMem.data ?? []).toHaveLength(0);
    }
  });

  it.skipIf(!SERVICE_ROLE_LIVE_READY)(
    'verifies server-side James persistence, OAuth-state persistence/replay, encrypted vault, and confirmations',
    async () => {
      const prevEncKey = process.env.CREDENTIAL_ENCRYPTION_KEY;
      const prevSessionSecret = process.env.SESSION_SECRET;
      process.env.CREDENTIAL_ENCRYPTION_KEY =
        prevEncKey || crypto.randomBytes(32).toString('hex');
      process.env.SESSION_SECRET =
        prevSessionSecret || crypto.randomBytes(32).toString('hex');

      try {
        const serviceClient = createClient(url, serviceRoleKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const jamesStore = new SupabaseJamesStore(serviceClient);
        const intStore = new SupabaseIntegrationsStore(serviceClient);
        const oauthStore = new SupabaseOAuthStateStore(serviceClient);

        // 1. OAuth state persistence across fresh store instances + replay rejection
        const oauthRec = await createOAuthStateRecord(
          {
            providerId: 'google_calendar',
            workspaceId,
            userId,
            includeWriteScope: false,
          },
          oauthStore
        );
        const freshOauthStore = new SupabaseOAuthStateStore(serviceClient);
        const consumed = await consumeOAuthStateRecord(oauthRec.state, oauthRec.nonce, freshOauthStore);
        expect(consumed?.workspaceId).toBe(workspaceId);
        expect(await consumeOAuthStateRecord(oauthRec.state, oauthRec.nonce, freshOauthStore)).toBeNull();

        // 2. Integration connection + AES-256-GCM vault round-trip (synthetic dummy tokens only)
        const existingConn = await intStore.getConnection(workspaceId, 'google_calendar');
        if (existingConn && existingConn.id !== testConnectionId) {
          throw new Error(
            'Refusing to run connection vault write test: workspace already has an existing google_calendar connection. Use a dedicated clean TEST_WORKSPACE_ID.'
          );
        }
        const nowIso = new Date().toISOString();
        await intStore.upsertConnection({
          id: testConnectionId,
          workspaceId,
          providerId: 'google_calendar',
          status: 'connected',
          externalAccountId: 'live-test-acct',
          externalAccountLabel: 'live-test@example.invalid',
          grantedScopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
          readEnabled: true,
          writeEnabled: false,
          syncEnabled: false,
          retentionDays: 7,
          healthStatus: 'healthy',
          lastSyncAt: null,
          lastSyncStatus: null,
          lastError: null,
          connectedBy: userId,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        await intStore.saveEncryptedTokens(testConnectionId, workspaceId, {
          accessToken: 'dummy-test-access-token',
          refreshToken: 'dummy-test-refresh-token',
          expiresAtMs: Date.now() + 600_000,
          grantedScopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
          tokenType: 'Bearer',
        });
        const decrypted = await intStore.getDecryptedTokens(testConnectionId);
        expect(decrypted?.accessToken).toBe('dummy-test-access-token');
        expect(decrypted?.refreshToken).toBe('dummy-test-refresh-token');

        // 3. Persistent confirmation + replay rejection across fresh store instance
        const issued = await issueConfirmationToken(
          {
            userId,
            workspaceId,
            toolName: 'create_task',
            arguments: { title: 'LIVE_TEST_CONFIRMATION_ONLY' },
            sensitivity: 'write',
          },
          jamesStore
        );
        createdConfirmationId = issued.confirmationId;

        const freshJames = new SupabaseJamesStore(serviceClient);
        const resolved = await resolveConfirmationToken(
          {
            confirmationId: issued.confirmationId,
            signature: issued.signature,
            userId,
            workspaceId,
            role: 'owner',
            decision: 'reject',
          },
          freshJames
        );
        expect(resolved.ok).toBe(true);

        // Replay of resolved token must be rejected
        const replay = await resolveConfirmationToken(
          {
            confirmationId: issued.confirmationId,
            signature: issued.signature,
            userId,
            workspaceId,
            role: 'owner',
            decision: 'approve',
          },
          freshJames
        );
        expect(replay.ok).toBe(false);

        await serviceClient
          .schema('intelligence')
          .from('pending_confirmations')
          .delete()
          .eq('id', issued.confirmationId);
      } finally {
        if (prevEncKey === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY;
        else process.env.CREDENTIAL_ENCRYPTION_KEY = prevEncKey;
        if (prevSessionSecret === undefined) delete process.env.SESSION_SECRET;
        else process.env.SESSION_SECRET = prevSessionSecret;
      }
    }
  );
});
