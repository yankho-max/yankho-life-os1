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
} from '../src/lib/supabaseSync.ts';
import { createQueueItem } from '../src/lib/sync.ts';
import type { ActivityRecord, ActivityRevision, DailyPlan, Goal, Habit, HabitEntry, Task } from '../src/types/os.ts';

/**
 * Live Supabase integration test suite (dedicated test accounts & designated test workspace ONLY).
 *
 * Safety requirements enforced by this suite:
 * - Requires BOTH LIVE_SUPABASE_TEST=1 AND an explicit TEST_WORKSPACE_ID UUID
 *   (never auto-resolves a user's personal/production workspace).
 * - Requires explicit TEST_SUPABASE_WORKSPACE_CONFIRMED=1 (or workspace_name containing
 *   'test'/'sandbox'/'staging') to refuse execution against production workspaces.
 * - Uses an explicit per-execution testRunId on all synthetic records.
 * - Tracks the EXACT UUID / key of every record created (including exact OAuth state tokens,
 *   activity records, revisions, preferences snapshot, James memories/runs/confirmations,
 *   integration connections, and credential vault rows) and deletes ONLY those exact IDs in afterAll().
 * - Never deletes all records for a user or workspace, and never uses real user data or credentials.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  Boolean(url && anonKey && email && password) &&
  UUID_RE.test(configuredWorkspaceId);

const SERVICE_ROLE_LIVE_READY = LIVE_READY && Boolean(serviceRoleKey);

describe.skipIf(!LIVE_READY)('LIVE Supabase authenticated round-trip integration', () => {
  const testRunId = crypto.randomUUID().slice(0, 8);
  let client: SupabaseClient;
  let secondaryClient: SupabaseClient | null = null;
  let secondaryUserId = '';
  let userId = '';
  const workspaceId = configuredWorkspaceId;

  // Exact tracked identifiers created during this test run (never blanket-delete user/workspace rows)
  const createdTaskIds: string[] = [];
  const createdPlanIds: string[] = [];
  const createdGoalIds: string[] = [];
  const createdHabitIds: string[] = [];
  const createdHabitEntryIds: string[] = [];
  const createdActivityIds: string[] = [];
  const createdRevisionIds: string[] = [];
  const createdMemoryIds: string[] = [];
  const createdConnectionIds: string[] = [];
  const createdVaultConnectionIds: string[] = [];
  const createdOAuthStates: string[] = [];
  const createdConfirmationIds: string[] = [];
  const createdAgentRunIds: string[] = [];
  const createdDecisionIds: string[] = [];
  const createdIdempotencyKeys: string[] = [];

  let priorActivityPreferences: Record<string, unknown> | null = null;
  let activityPrefsTouched = false;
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

    // Verify primary test account is an explicit member of TEST_WORKSPACE_ID
    const memberCheck = await client
      .from('workspace_members')
      .select('workspace_id, role')
      .eq('workspace_id', workspaceId)
      .eq('user_id', userId)
      .limit(1);
    if (memberCheck.error || !Array.isArray(memberCheck.data) || memberCheck.data.length === 0) {
      throw new Error(
        `Designated TEST_WORKSPACE_ID (${workspaceId}) membership check failed for primary test account.`
      );
    }

    // Production safety guardrail: refuse to execute against workspaces not designated as test/sandbox/staging
    const wsMeta = await client
      .schema('core')
      .from('workspace_settings')
      .select('workspace_name')
      .eq('workspace_id', workspaceId)
      .limit(1);
    const wsName = String((wsMeta.data?.[0] as { workspace_name?: string } | undefined)?.workspace_name ?? '');
    const explicitConfirm = process.env.TEST_SUPABASE_WORKSPACE_CONFIRMED === '1';
    if (!explicitConfirm && !/\b(test|sandbox|staging|qa)\b/i.test(wsName)) {
      throw new Error(
        `Refusing to run live tests against workspace "${wsName || workspaceId}": set a test workspace name containing test/sandbox/staging or set TEST_SUPABASE_WORKSPACE_CONFIRMED=1 for a dedicated test workspace.`
      );
    }

    // Snapshot any existing activity.preferences row for this dedicated test user so cleanup restores rather than wipes
    const prefSnap = await client
      .schema('activity')
      .from('preferences')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('user_id', userId)
      .limit(1);
    if (!prefSnap.error && Array.isArray(prefSnap.data) && prefSnap.data.length > 0) {
      priorActivityPreferences = { ...(prefSnap.data[0] as Record<string, unknown>) };
    }

    if (secondaryEmail && secondaryPassword) {
      if (secondaryEmail.toLowerCase() === email.toLowerCase()) {
        throw new Error('TEST_SECONDARY_SUPABASE_EMAIL must be distinct from TEST_SUPABASE_EMAIL.');
      }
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
    const safeRun = async (fn: () => PromiseLike<unknown>) => {
      try {
        await fn();
      } catch {
        // Continue cleanup of all remaining tracked records even after partial failures
      }
    };

    if (serviceRoleKey && url) {
      const admin = createClient(url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      if (createdConfirmationIds.length > 0) {
        await safeRun(() =>
          admin.schema('intelligence').from('pending_confirmations').delete().in('id', createdConfirmationIds)
        );
      }
      if (createdDecisionIds.length > 0) {
        await safeRun(() => admin.schema('james').from('decisions').delete().in('id', createdDecisionIds));
      }
      if (createdAgentRunIds.length > 0) {
        await safeRun(() => admin.schema('james').from('agent_runs').delete().in('id', createdAgentRunIds));
      }
      if (createdOAuthStates.length > 0) {
        await safeRun(() =>
          admin.schema('integrations').from('oauth_states').delete().in('state', createdOAuthStates)
        );
      }
      if (createdVaultConnectionIds.length > 0) {
        await safeRun(() =>
          admin
            .schema('integrations')
            .from('credential_vault')
            .delete()
            .in('connection_id', createdVaultConnectionIds)
        );
      }
      if (createdConnectionIds.length > 0) {
        await safeRun(() =>
          admin.schema('integrations').from('permission_grants').delete().in('connection_id', createdConnectionIds)
        );
        await safeRun(() =>
          admin.schema('integrations').from('sync_cursors').delete().in('connection_id', createdConnectionIds)
        );
        await safeRun(() =>
          admin.schema('integrations').from('sync_history').delete().in('connection_id', createdConnectionIds)
        );
        await safeRun(() =>
          admin.schema('integrations').from('external_records').delete().in('connection_id', createdConnectionIds)
        );
        await safeRun(() =>
          admin.schema('integrations').from('audit_events').delete().in('connection_id', createdConnectionIds)
        );
        await safeRun(() =>
          admin.schema('integrations').from('connections').delete().in('id', createdConnectionIds)
        );
      }
      if (createdMemoryIds.length > 0) {
        await safeRun(() => admin.schema('james').from('memories').delete().in('id', createdMemoryIds));
      }
      if (createdRevisionIds.length > 0) {
        await safeRun(() => admin.schema('activity').from('revisions').delete().in('id', createdRevisionIds));
      }
    }

    if (client && workspaceId) {
      if (createdMemoryIds.length > 0) {
        await safeRun(() =>
          client
            .schema('james')
            .from('memories')
            .delete()
            .in('id', createdMemoryIds)
            .eq('workspace_id', workspaceId)
            .eq('created_by', userId)
        );
      }
      if (createdActivityIds.length > 0) {
        await safeRun(() =>
          client
            .schema('activity')
            .from('records')
            .delete()
            .in('id', createdActivityIds)
            .eq('workspace_id', workspaceId)
            .eq('user_id', userId)
        );
      }
      if (activityPrefsTouched) {
        if (priorActivityPreferences) {
          await safeRun(() =>
            client.schema('activity').from('preferences').upsert(priorActivityPreferences!, {
              onConflict: 'workspace_id,user_id',
            })
          );
        } else {
          await safeRun(() =>
            client
              .schema('activity')
              .from('preferences')
              .delete()
              .eq('workspace_id', workspaceId)
              .eq('user_id', userId)
          );
        }
      }
      if (createdHabitEntryIds.length > 0) {
        await safeRun(() =>
          client.from('habit_entries').delete().in('id', createdHabitEntryIds).eq('workspace_id', workspaceId)
        );
      }
      if (createdHabitIds.length > 0) {
        await safeRun(() =>
          client.from('habits').delete().in('id', createdHabitIds).eq('workspace_id', workspaceId)
        );
      }
      if (createdGoalIds.length > 0) {
        await safeRun(() =>
          client.from('goals').delete().in('id', createdGoalIds).eq('workspace_id', workspaceId)
        );
      }
      if (createdPlanIds.length > 0) {
        await safeRun(() =>
          client.from('daily_plans').delete().in('id', createdPlanIds).eq('workspace_id', workspaceId)
        );
      }
      if (createdTaskIds.length > 0) {
        await safeRun(() =>
          client.from('tasks').delete().in('id', createdTaskIds).eq('workspace_id', workspaceId)
        );
      }
      if (serviceRoleKey && url && createdIdempotencyKeys.length > 0) {
        const admin = createClient(url, serviceRoleKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        await safeRun(() =>
          admin
            .schema('core')
            .from('idempotency_keys')
            .delete()
            .eq('workspace_id', workspaceId)
            .in('key', createdIdempotencyKeys)
        );
      }
      await safeRun(() => client.auth.signOut());
    }

    if (secondaryClient) {
      await safeRun(() => secondaryClient!.auth.signOut());
    }
  });

  it('pushes, pulls, updates, detects conflicts, retries idempotently, and deletes live public.* records', async () => {
    const now = new Date().toISOString();
    const taskId = crypto.randomUUID();
    const planId = crypto.randomUUID();
    const goalId = crypto.randomUUID();
    const habitId = crypto.randomUUID();
    const habitEntryId = crypto.randomUUID();
    createdTaskIds.push(taskId);
    createdPlanIds.push(planId);
    createdGoalIds.push(goalId);
    createdHabitIds.push(habitId);
    createdHabitEntryIds.push(habitEntryId);

    const task: Task = {
      id: taskId,
      workspaceId,
      title: `LIVE_TEST_${testRunId}_TASK`,
      category: 'Test',
      priority: 'high',
      status: 'todo',
      dueDate: testDate,
      isDailyPriority: true,
      notes: `Synthetic run ${testRunId}`,
      createdAt: now,
      updatedAt: now,
    };
    const plan: DailyPlan = {
      id: planId,
      workspaceId,
      planDate: testDate,
      focusTheme: `LIVE_TEST_${testRunId}_PLAN`,
      topPriorities: ['Verify theme column'],
      reflection: `Run ${testRunId}`,
      createdAt: now,
      updatedAt: now,
    };
    const goal: Goal = {
      id: goalId,
      workspaceId,
      title: `LIVE_TEST_${testRunId}_GOAL`,
      category: 'Test',
      status: 'active',
      progressPercent: 40,
      targetDate: testDate,
      description: `Synthetic run ${testRunId}`,
      createdAt: now,
      updatedAt: now,
    };
    const habit: Habit = {
      id: habitId,
      workspaceId,
      name: `LIVE_TEST_${testRunId}_HABIT`,
      category: 'Test',
      cadence: 'daily',
      targetPerWeek: 5,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };
    const entry: HabitEntry = {
      id: habitEntryId,
      workspaceId,
      habitId,
      completedOn: testDate,
      completedCount: 1,
      note: `Run ${testRunId}`,
      createdAt: now,
      updatedAt: now,
    };

    const pushQueue = [
      createQueueItem({ table: 'tasks', entityId: taskId, operation: 'upsert', payload: task, localUpdatedAt: now }),
      createQueueItem({ table: 'dailyPlans', entityId: planId, operation: 'upsert', payload: plan, localUpdatedAt: now }),
      createQueueItem({ table: 'goals', entityId: goalId, operation: 'upsert', payload: goal, localUpdatedAt: now }),
      createQueueItem({ table: 'habits', entityId: habitId, operation: 'upsert', payload: habit, localUpdatedAt: now }),
      createQueueItem({ table: 'habitEntries', entityId: habitEntryId, operation: 'upsert', payload: entry, localUpdatedAt: now }),
    ];
    createdIdempotencyKeys.push(...pushQueue.map((q) => q.idempotencyKey));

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
    expect(pullRes.merged.tasks.find((t) => t.id === taskId)?.title).toBe(task.title);
    expect(pullRes.merged.dailyPlans.find((p) => p.id === planId)?.focusTheme).toBe(plan.focusTheme);
    expect(pullRes.merged.goals.find((g) => g.id === goalId)?.progressPercent).toBe(40);
    expect(pullRes.merged.habits.find((h) => h.id === habitId)?.targetPerWeek).toBe(5);
    expect(pullRes.merged.habitEntries.find((e) => e.id === habitEntryId)?.completedOn).toBe(testDate);

    // Retry with same idempotencyKey must remain deduplicated without duplicate failure
    const idempotentRetry = await pushSyncQueue({ client, workspaceId, userId, queue: [pushQueue[0]] });
    expect(idempotentRetry.failedCount).toBe(0);
    expect(idempotentRetry.syncedCount).toBe(1);

    const newerTs = new Date(Date.now() + 5_000).toISOString();
    const updateItem = createQueueItem({
      table: 'tasks',
      entityId: taskId,
      operation: 'upsert',
      payload: { ...task, title: `LIVE_TEST_${testRunId}_TASK_UPDATED`, status: 'done', updatedAt: newerTs },
      localUpdatedAt: newerTs,
    });
    createdIdempotencyKeys.push(updateItem.idempotencyKey);
    const updateRes = await pushSyncQueue({ client, workspaceId, userId, queue: [updateItem] });
    expect(updateRes.syncedCount).toBe(1);

    const staleTs = new Date(Date.now() - 60_000).toISOString();
    const staleItem = createQueueItem({
      table: 'tasks',
      entityId: taskId,
      operation: 'upsert',
      payload: { ...task, title: 'STALE_EDIT', updatedAt: staleTs },
      localUpdatedAt: staleTs,
    });
    const conflictRes = await pushSyncQueue({ client, workspaceId, userId, queue: [staleItem] });
    expect(conflictRes.conflictCount).toBe(1);

    const delQueue = [
      createQueueItem({ table: 'habitEntries', entityId: habitEntryId, operation: 'delete', payload: { id: habitEntryId }, localUpdatedAt: newerTs }),
      createQueueItem({ table: 'habits', entityId: habitId, operation: 'delete', payload: { id: habitId }, localUpdatedAt: newerTs }),
      createQueueItem({ table: 'goals', entityId: goalId, operation: 'delete', payload: { id: goalId }, localUpdatedAt: newerTs }),
      createQueueItem({ table: 'dailyPlans', entityId: planId, operation: 'delete', payload: { id: planId }, localUpdatedAt: newerTs }),
      createQueueItem({ table: 'tasks', entityId: taskId, operation: 'delete', payload: { id: taskId }, localUpdatedAt: newerTs }),
    ];
    createdIdempotencyKeys.push(...delQueue.map((q) => q.idempotencyKey));
    const delRes = await pushSyncQueue({ client, workspaceId, userId, queue: delQueue });
    expect(delRes.failedCount).toBe(0);
  });

  it('loads canonical 15-module catalog and workspace_settings while blocking authenticated & anon vault/oauth access', async () => {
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

    // Unauthenticated anon client MUST NOT read core.module_catalog, vault, or oauth_states
    const anonClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const anonCatalog = await anonClient.schema('core').from('module_catalog').select('slug').limit(1);
    expect(anonCatalog.error || (anonCatalog.data ?? []).length === 0).toBeTruthy();

    const anonVault = await anonClient.schema('integrations').from('credential_vault').select('connection_id').limit(1);
    expect(anonVault.error).not.toBeNull();

    const anonOauth = await anonClient.schema('integrations').from('oauth_states').select('state').limit(1);
    expect(anonOauth.error).not.toBeNull();
  });

  it('pushes, paginates, enforces ownership RLS, and keeps activity.revisions append-only on live Supabase', async () => {
    const startIso = '2099-12-27T22:00:00.000Z';
    const endIso = '2099-12-28T06:00:00.000Z';
    const now = new Date().toISOString();
    const activityId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const memoryId = crypto.randomUUID();
    createdActivityIds.push(activityId);
    createdRevisionIds.push(revisionId);
    createdMemoryIds.push(memoryId);
    activityPrefsTouched = true;

    const rec: ActivityRecord = {
      id: activityId,
      workspaceId,
      userId,
      activityType: 'sleep',
      title: `LIVE_TEST_${testRunId}_SLEEP`,
      contextModule: 'wellness',
      contextRefId: null,
      startedAt: startIso,
      endedAt: endIso,
      durationSeconds: 8 * 3600,
      status: 'corrected',
      captureMethod: 'manual',
      sourceClass: 'user_corrected',
      qualityRating: 4,
      notes: `Dedicated live test record ${testRunId}`,
      originalStartedAt: startIso,
      originalEndedAt: '2099-12-28T07:00:00.000Z',
      metadata: { timerMode: 'sleep', testRunId },
      version: 2,
      createdAt: now,
      updatedAt: now,
    };

    const rev: ActivityRevision = {
      id: revisionId,
      workspaceId,
      activityId,
      editedBy: userId,
      reason: `LIVE_TEST_${testRunId}_CORRECTION`,
      previousSnapshot: { durationSeconds: 9 * 3600 },
      nextSnapshot: { durationSeconds: 8 * 3600 },
      createdAt: now,
      updatedAt: now,
    };

    const activityQueue = [
      createQueueItem({ table: 'activities', entityId: activityId, operation: 'upsert', payload: rec, localUpdatedAt: now }),
      createQueueItem({ table: 'activityRevisions', entityId: revisionId, operation: 'upsert', payload: rev, localUpdatedAt: now }),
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
    ];
    createdIdempotencyKeys.push(...activityQueue.map((q) => q.idempotencyKey));

    const pushRes = await pushSyncQueue({
      client,
      workspaceId,
      userId,
      queue: activityQueue,
    });
    expect(pushRes.failedCount).toBe(0);
    expect(pushRes.errors).toEqual([]);

    const actPage = await fetchActivityPage({ client, workspaceId, userId, limit: 20, offset: 0 });
    expect(actPage.error).toBeNull();
    expect(actPage.rows.some((r) => r.id === activityId)).toBe(true);

    const revPage = await fetchActivityRevisionsPage({ client, workspaceId, userId, activityId });
    expect(revPage.error).toBeNull();
    expect(revPage.rows.some((r) => r.id === revisionId)).toBe(true);

    const revUpdate = await client
      .schema('activity')
      .from('revisions')
      .update({ reason: 'SHOULD_FAIL' })
      .eq('id', revisionId);
    expect(revUpdate.error).not.toBeNull();

    // James memory RLS ownership check
    const memInsert = await client.schema('james').from('memories').insert({
      id: memoryId,
      workspace_id: workspaceId,
      category: 'contextual_observation',
      title: `LIVE_TEST_${testRunId}_MEMORY`,
      content: `Synthetic live integration memory check (${testRunId}).`,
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
      const leakAct = await secondaryClient.schema('activity').from('records').select('id').eq('id', activityId);
      expect(leakAct.data ?? []).toHaveLength(0);

      const leakRev = await secondaryClient.schema('activity').from('revisions').select('id').eq('id', revisionId);
      expect(leakRev.data ?? []).toHaveLength(0);

      const leakMem = await secondaryClient.schema('james').from('memories').select('id').eq('id', memoryId);
      expect(leakMem.data ?? []).toHaveLength(0);
    }
  });

  it.skipIf(!SERVICE_ROLE_LIVE_READY)(
    'verifies server-side James persistence, OAuth-state expiry/replay, encrypted vault, and confirmations',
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

        // 1. OAuth state persistence across fresh store instances, expiry & replay rejection (exact state tracked)
        const oauthRec = await createOAuthStateRecord(
          {
            providerId: 'google_calendar',
            workspaceId,
            userId,
            includeWriteScope: false,
          },
          oauthStore
        );
        createdOAuthStates.push(oauthRec.state);

        const freshOauthStore = new SupabaseOAuthStateStore(serviceClient);
        const consumed = await consumeOAuthStateRecord(oauthRec.state, oauthRec.nonce, freshOauthStore);
        expect(consumed?.workspaceId).toBe(workspaceId);
        expect(await consumeOAuthStateRecord(oauthRec.state, oauthRec.nonce, freshOauthStore)).toBeNull();

        // Expired OAuth state rejection (exact state tracked)
        const expiredRec = await createOAuthStateRecord(
          {
            providerId: 'google_calendar',
            workspaceId,
            userId,
            includeWriteScope: false,
            nowMs: Date.now() - 20 * 60 * 1000,
          },
          oauthStore
        );
        createdOAuthStates.push(expiredRec.state);
        expect(await consumeOAuthStateRecord(expiredRec.state, expiredRec.nonce, freshOauthStore)).toBeNull();

        // 2. Integration connection + AES-256-GCM vault round-trip (synthetic dummy tokens only)
        const connId = crypto.randomUUID();
        const existingConn = await intStore.getConnection(workspaceId, 'google_calendar');
        if (existingConn) {
          throw new Error(
            'Refusing to run connection vault write test: workspace already has a google_calendar connection. Use a dedicated clean TEST_WORKSPACE_ID.'
          );
        }
        createdConnectionIds.push(connId);
        createdVaultConnectionIds.push(connId);

        const nowIso = new Date().toISOString();
        await intStore.upsertConnection({
          id: connId,
          workspaceId,
          providerId: 'google_calendar',
          status: 'connected',
          externalAccountId: `live-test-acct-${testRunId}`,
          externalAccountLabel: `live-test-${testRunId}@example.invalid`,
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
        await intStore.saveEncryptedTokens(connId, workspaceId, {
          accessToken: `dummy-test-access-${testRunId}`,
          refreshToken: `dummy-test-refresh-${testRunId}`,
          expiresAtMs: Date.now() + 600_000,
          grantedScopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
          tokenType: 'Bearer',
        });
        const decrypted = await intStore.getDecryptedTokens(connId);
        expect(decrypted?.accessToken).toBe(`dummy-test-access-${testRunId}`);
        expect(decrypted?.refreshToken).toBe(`dummy-test-refresh-${testRunId}`);

        // 3. Persistent James run/decision/confirmation + replay rejection across fresh store instance
        const run = await jamesStore.recordAgentRun({
          workspaceId,
          userId,
          agentRole: 'planner',
          provider: 'gemini',
          model: 'test-model',
          promptSummary: `LIVE_TEST_${testRunId}_RUN`,
          contextSources: [],
          proposedToolCount: 1,
          uncertaintyNotes: [],
          escalatedToUser: false,
          status: 'awaiting_confirmation',
          errorMessage: null,
          durationMs: 10,
          completedAt: nowIso,
        });
        createdAgentRunIds.push(run.id);

        const decision = await jamesStore.recordDecision({
          workspaceId,
          runId: run.id,
          title: `LIVE_TEST_${testRunId}_DECISION`,
          rationale: 'Synthetic live integration verification',
          confidence: 0.9,
          sourceAttributions: [],
          status: 'recorded',
          createdBy: userId,
        });
        createdDecisionIds.push(decision.id);

        const issued = await issueConfirmationToken(
          {
            userId,
            workspaceId,
            toolName: 'create_task',
            arguments: { title: `LIVE_TEST_${testRunId}_CONFIRMATION` },
            sensitivity: 'write',
            agentRunId: run.id,
          },
          jamesStore
        );
        createdConfirmationIds.push(issued.confirmationId);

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
      } finally {
        if (prevEncKey === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY;
        else process.env.CREDENTIAL_ENCRYPTION_KEY = prevEncKey;
        if (prevSessionSecret === undefined) delete process.env.SESSION_SECRET;
        else process.env.SESSION_SECRET = prevSessionSecret;
      }
    }
  );
});
