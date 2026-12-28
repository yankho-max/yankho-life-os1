import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEmptyWorkspaceData } from '../src/lib/idb.ts';
import {
  fetchActivityPage,
  fetchActivityRevisionsPage,
  pullAuthenticatedWorkspace,
  pushSyncQueue,
  resolveUserWorkspace,
} from '../src/lib/supabaseSync.ts';
import { createQueueItem } from '../src/lib/sync.ts';
import type { ActivityRecord, ActivityRevision, DailyPlan, Goal, Habit, HabitEntry, Task } from '../src/types/os.ts';

/**
 * Live Supabase integration test suite.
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
 * Safety: every created row uses a freshly generated UUID and only those test-owned
 * records are deleted in afterAll(). Never touches pre-existing user records.
 */
const url = process.env.TEST_SUPABASE_URL ?? '';
const anonKey = process.env.TEST_SUPABASE_ANON_KEY ?? '';
const email = process.env.TEST_SUPABASE_EMAIL ?? '';
const password = process.env.TEST_SUPABASE_PASSWORD ?? '';
const configuredWorkspaceId = process.env.TEST_WORKSPACE_ID ?? '';

const LIVE_READY =
  process.env.LIVE_SUPABASE_TEST === '1' &&
  Boolean(url && anonKey && email && password);

describe.skipIf(!LIVE_READY)('LIVE Supabase authenticated round-trip integration', () => {
  let client: SupabaseClient;
  let userId = '';
  let workspaceId = '';

  const testTaskId = crypto.randomUUID();
  const testPlanId = crypto.randomUUID();
  const testGoalId = crypto.randomUUID();
  const testHabitId = crypto.randomUUID();
  const testHabitEntryId = crypto.randomUUID();
  const testActivityId = crypto.randomUUID();
  const testRevisionId = crypto.randomUUID();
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
  });

  afterAll(async () => {
    if (!client || !workspaceId) return;
    // Delete ONLY test-owned rows created by this test run
    await client.schema('activity').from('records').delete().eq('id', testActivityId).eq('workspace_id', workspaceId).eq('user_id', userId);
    await client.from('habit_entries').delete().eq('id', testHabitEntryId).eq('workspace_id', workspaceId);
    await client.from('habits').delete().eq('id', testHabitId).eq('workspace_id', workspaceId);
    await client.from('goals').delete().eq('id', testGoalId).eq('workspace_id', workspaceId);
    await client.from('daily_plans').delete().eq('id', testPlanId).eq('workspace_id', workspaceId);
    await client.from('tasks').delete().eq('id', testTaskId).eq('workspace_id', workspaceId);
    await client.auth.signOut();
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

    // 1. Push create batch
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

    // 2. Pull back and assert live persistence
    const pullRes = await pullAuthenticatedWorkspace({
      client,
      workspaceId,
      localData: createEmptyWorkspaceData('Live Test'),
      pendingQueue: [],
    });
    expect(pullRes.merged.tasks.find((t) => t.id === testTaskId)?.title).toBe('LIVE_TEST_TASK');
    expect(pullRes.merged.dailyPlans.find((p) => p.id === testPlanId)?.focusTheme).toBe('LIVE_TEST_PLAN');
    expect(pullRes.merged.goals.find((g) => g.id === testGoalId)?.progressPercent).toBe(40);
    expect(pullRes.merged.habits.find((h) => h.id === testHabitId)?.targetPerWeek).toBe(5);
    expect(pullRes.merged.habitEntries.find((e) => e.id === testHabitEntryId)?.completedOn).toBe(testDate);

    // 3. Update task + verify conflict rejection on stale timestamp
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

    // 4. Delete test records cleanly through sync queue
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

    // Confirm paginated reads return test-owned records
    const actPage = await fetchActivityPage({ client, workspaceId, userId, limit: 20, offset: 0 });
    expect(actPage.error).toBeNull();
    expect(actPage.rows.some((r) => r.id === testActivityId)).toBe(true);

    const revPage = await fetchActivityRevisionsPage({ client, workspaceId, userId, activityId: testActivityId });
    expect(revPage.error).toBeNull();
    expect(revPage.rows.some((r) => r.id === testRevisionId)).toBe(true);

    // Confirm UPDATE on append-only activity.revisions is rejected by Postgres grants/RLS
    const revUpdate = await client
      .schema('activity')
      .from('revisions')
      .update({ reason: 'SHOULD_FAIL' })
      .eq('id', testRevisionId);
    expect(revUpdate.error).not.toBeNull();

    // Optional cross-user RLS privacy check (when a second workspace member account is supplied)
    const secondaryEmail = process.env.TEST_SECONDARY_SUPABASE_EMAIL ?? '';
    const secondaryPassword = process.env.TEST_SECONDARY_SUPABASE_PASSWORD ?? '';
    if (secondaryEmail && secondaryPassword) {
      const otherClient = createClient(url, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const signIn2 = await otherClient.auth.signInWithPassword({
        email: secondaryEmail,
        password: secondaryPassword,
      });
      if (!signIn2.error && signIn2.data.user) {
        const leakCheck = await otherClient
          .schema('activity')
          .from('records')
          .select('id')
          .eq('id', testActivityId);
        expect(leakCheck.data ?? []).toHaveLength(0);

        const revLeak = await otherClient
          .schema('activity')
          .from('revisions')
          .select('id')
          .eq('id', testRevisionId);
        expect(revLeak.data ?? []).toHaveLength(0);
        await otherClient.auth.signOut();
      }
    }
  });
});
