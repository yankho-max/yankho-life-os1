import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createEmptyWorkspaceData } from '../src/lib/idb.ts';
import {
  ALL_SYNC_COLLECTIONS,
  COLLECTION_MAPPINGS,
  pullAuthenticatedWorkspace,
  pushSyncQueue,
  resolveUserWorkspace,
  TABLE_COLUMN_CONTRACTS,
  type SyncCollectionKey,
} from '../src/lib/supabaseSync.ts';
import { createQueueItem } from '../src/lib/sync.ts';
import type { Goal, SyncQueueItem, Task } from '../src/types/os.ts';

type Row = Record<string, unknown>;

const APPEND_ONLY_TABLES = new Set([
  'core.idempotency_keys',
  'intelligence.execution_logs',
  'audit.events',
  'activity.revisions',
]);

interface MockDB {
  tables: Map<string, Row[]>;
  queriedTables: string[];
  schemaErrors: string[];
  failTableOnce: Set<string>;
  failWriteOnce: Set<string>;
}

/**
 * Strict schema-enforcing mock Supabase client.
 * Rejects any query referencing a column absent from TABLE_COLUMN_CONTRACTS
 * with Postgres error 42703, and rejects UPDATE/UPSERT/DELETE on append-only
 * tables with permission denied (42501).
 */
function createSchemaStrictMockSupabase(initial: Record<string, Row[]> = {}) {
  const db: MockDB = {
    tables: new Map(
      Object.entries(initial).map(([k, rows]) => [k, rows.map((r) => ({ ...r }))])
    ),
    queriedTables: [],
    schemaErrors: [],
    failTableOnce: new Set(),
    failWriteOnce: new Set(),
  };

  const getRows = (fullKey: string): Row[] => {
    if (!db.tables.has(fullKey)) db.tables.set(fullKey, []);
    return db.tables.get(fullKey)!;
  };

  const validateColumn = (fullKey: string, col: string): string | null => {
    const allowed = TABLE_COLUMN_CONTRACTS[fullKey];
    if (!allowed) {
      const msg = `relation "${fullKey}" does not exist in TABLE_COLUMN_CONTRACTS`;
      db.schemaErrors.push(msg);
      return msg;
    }
    if (!allowed.includes(col)) {
      const msg = `column ${fullKey}.${col} does not exist`;
      db.schemaErrors.push(msg);
      return msg;
    }
    return null;
  };

  const validatePayloadColumns = (fullKey: string, payload: Row | null): string | null => {
    if (!payload) return null;
    for (const col of Object.keys(payload)) {
      const err = validateColumn(fullKey, col);
      if (err) return err;
    }
    return null;
  };

  const makeQuery = (schema: string, table: string) => {
    const fullKey = `${schema}.${table}`;
    db.queriedTables.push(fullKey);

    let mode: 'select' | 'upsert' | 'insert' | 'update' | 'delete' = 'select';
    const filters: Array<(r: Row) => boolean> = [];
    const referencedCols: string[] = [];
    let payload: Row | null = null;
    let onConflict = 'id';
    let orderCol: string | null = null;
    let orderAsc = true;
    let limitCount: number | null = null;
    let rangeBounds: [number, number] | null = null;

    const execute = async () => {
      if (!TABLE_COLUMN_CONTRACTS[fullKey]) {
        const msg = `relation "${fullKey}" does not exist`;
        db.schemaErrors.push(msg);
        return { data: null, error: { code: '42P01', message: msg } };
      }

      for (const col of referencedCols) {
        const colErr = validateColumn(fullKey, col);
        if (colErr) return { data: null, error: { code: '42703', message: colErr } };
      }
      if (orderCol) {
        const colErr = validateColumn(fullKey, orderCol);
        if (colErr) return { data: null, error: { code: '42703', message: colErr } };
      }
      if (mode === 'insert' || mode === 'upsert' || mode === 'update') {
        const payloadErr = validatePayloadColumns(fullKey, payload);
        if (payloadErr) return { data: null, error: { code: '42703', message: payloadErr } };
      }

      if (
        APPEND_ONLY_TABLES.has(fullKey) &&
        (mode === 'upsert' || mode === 'update' || mode === 'delete')
      ) {
        const msg = `permission denied for table ${fullKey} (${mode} disallowed on append-only table)`;
        db.schemaErrors.push(msg);
        return { data: null, error: { code: '42501', message: msg } };
      }

      if (db.failTableOnce.has(fullKey)) {
        db.failTableOnce.delete(fullKey);
        return { data: null, error: { message: `Simulated transient failure on ${fullKey}` } };
      }

      if (mode !== 'select' && db.failWriteOnce.has(fullKey)) {
        db.failWriteOnce.delete(fullKey);
        return { data: null, error: { message: `Simulated write failure on ${fullKey}` } };
      }

      const rows = getRows(fullKey);

      if (mode === 'select') {
        let result = rows.filter((r) => filters.every((fn) => fn(r))).map((r) => ({ ...r }));
        if (orderCol) {
          const col = orderCol;
          result.sort((a, b) => {
            const av = String(a[col] ?? '');
            const bv = String(b[col] ?? '');
            return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        }
        if (rangeBounds) result = result.slice(rangeBounds[0], rangeBounds[1] + 1);
        if (limitCount !== null) result = result.slice(0, limitCount);
        return { data: result, error: null };
      }

      if (mode === 'insert') {
        if (fullKey === 'core.idempotency_keys' && payload) {
          const dup = rows.some(
            (r) => r.workspace_id === payload!.workspace_id && r.key === payload!.key
          );
          if (dup) {
            return { data: null, error: { code: '23505', message: 'duplicate key value' } };
          }
        }
        if (payload) {
          rows.push({
            ...payload,
            created_at: payload.created_at ?? new Date().toISOString(),
          });
        }
        return { data: payload ? [payload] : [], error: null };
      }

      if (mode === 'upsert') {
        if (payload) {
          const conflictCols = onConflict.split(',').map((s) => s.trim()).filter(Boolean);
          const idx = rows.findIndex((r) => conflictCols.every((c) => r[c] === payload![c]));
          if (idx >= 0) {
            rows[idx] = { ...rows[idx], ...payload };
          } else {
            rows.push({
              ...payload,
              created_at: payload.created_at ?? payload.updated_at ?? new Date().toISOString(),
            });
          }
        }
        return { data: payload ? [payload] : [], error: null };
      }

      if (mode === 'update') {
        for (let i = 0; i < rows.length; i += 1) {
          if (filters.every((fn) => fn(rows[i])) && payload) {
            rows[i] = { ...rows[i], ...payload };
          }
        }
        return { data: [], error: null };
      }

      if (mode === 'delete') {
        db.tables.set(
          fullKey,
          rows.filter((r) => !filters.every((fn) => fn(r)))
        );
        return { data: [], error: null };
      }

      return { data: [], error: null };
    };

    const builder: Record<string, unknown> = {
      select: (cols = '*') => {
        mode = 'select';
        if (cols && cols !== '*') {
          cols
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .forEach((c) => referencedCols.push(c));
        }
        return builder;
      },
      upsert: (row: Row, opts?: { onConflict?: string }) => {
        mode = 'upsert';
        payload = row;
        if (opts?.onConflict) onConflict = opts.onConflict;
        return builder;
      },
      insert: (row: Row) => {
        mode = 'insert';
        payload = row;
        return builder;
      },
      update: (patch: Row) => {
        mode = 'update';
        payload = patch;
        return builder;
      },
      delete: () => {
        mode = 'delete';
        return builder;
      },
      eq: (col: string, val: unknown) => {
        referencedCols.push(col);
        filters.push((r) => r[col] === val);
        return builder;
      },
      is: (col: string, val: unknown) => {
        referencedCols.push(col);
        filters.push((r) =>
          val === null ? r[col] === null || r[col] === undefined : r[col] === val
        );
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      limit: (n: number) => {
        limitCount = n;
        return builder;
      },
      range: (from: number, to: number) => {
        rangeBounds = [from, to];
        return builder;
      },
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
        execute().then(resolve, reject),
    };

    return builder;
  };

  const client = {
    from: (table: string) => makeQuery('public', table),
    schema: (schema: string) => ({
      from: (table: string) => makeQuery(schema, table),
    }),
  } as unknown as SupabaseClient;

  return { client, db };
}

const WS_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const COLLABORATOR_ID = '99999999-9999-4999-8999-999999999999';
const ID_1 = '33333333-3333-4333-8333-333333333333';
const ID_2 = '44444444-4444-4444-8444-444444444444';
const COURSE_ID = '55555555-5555-4555-8555-555555555555';
const HABIT_ID = '66666666-6666-4666-8666-666666666666';
const ACCT_ID = '77777777-7777-4777-8777-777777777777';

function buildFixtureMap(): Record<SyncCollectionKey, Record<string, unknown>> {
  const ts = '2026-12-27T10:00:00.000Z';
  return {
    tasks: {
      id: ID_1, workspaceId: WS_ID, title: 'Verify 0001 tasks contract', category: 'Engineering',
      priority: 'high', status: 'in_progress', dueDate: '2026-12-31', isDailyPriority: true,
      notes: 'Mapped to description', source: 'app', metadata: { externalRef: 'gh-12' },
      createdAt: ts, updatedAt: ts,
    },
    dailyPlans: {
      id: ID_1, workspaceId: WS_ID, planDate: '2026-12-28', focusTheme: 'Schema integrity',
      topPriorities: ['Audit mappings', 'Run tests'], reflection: 'Zero mismatches',
      schedule: [{ hour: '09:00', block: 'Audit' }], energyLevel: 4, createdAt: ts, updatedAt: ts,
    },
    goals: {
      id: ID_1, workspaceId: WS_ID, title: 'Read 12 books', category: 'Growth',
      status: 'active', progressPercent: 50, targetDate: '2027-12-31', description: 'Annual reading',
      targetValue: 12, currentValue: 6, unit: 'books', startDate: '2027-01-01',
      metadata: { track: 'reading' }, createdAt: ts, updatedAt: ts,
    },
    habits: {
      id: HABIT_ID, workspaceId: WS_ID, name: 'Deep work', category: 'Focus',
      cadence: 'daily', targetPerWeek: 5, isActive: true, description: '90m block',
      startDate: '2026-01-01', endDate: null, metadata: { icon: 'timer' },
      createdAt: ts, updatedAt: ts,
    },
    habitEntries: {
      id: ID_1, workspaceId: WS_ID, habitId: HABIT_ID, completedOn: '2026-12-28',
      completedCount: 1, note: 'Completed cleanly', recordedBy: USER_ID, createdAt: ts, updatedAt: ts,
    },
    courses: {
      id: COURSE_ID, workspaceId: WS_ID, code: 'CS301', title: 'Databases', term: 'Sem 1',
      credits: 4, instructor: 'Dr. Banda', targetGrade: 85, currentScore: 88, status: 'active',
      createdAt: ts, updatedAt: ts,
    },
    assessments: {
      id: ID_1, workspaceId: WS_ID, courseId: COURSE_ID, title: 'SQL Lab', kind: 'lab',
      dueDate: '2027-01-10', weightPercent: 20, score: 92, status: 'graded', notes: 'RLS lab',
      createdAt: ts, updatedAt: ts,
    },
    accounts: {
      id: ACCT_ID, workspaceId: WS_ID, name: 'Main Bank', accountType: 'checking',
      currency: 'MWK', openingBalanceMinor: 25000000, institution: 'National Bank',
      createdAt: ts, updatedAt: ts,
    },
    transactions: {
      id: ID_1, workspaceId: WS_ID, accountId: ACCT_ID, txType: 'expense', category: 'Books',
      description: 'Database Systems textbook', amountMinor: 450000, currency: 'MWK',
      occurredOn: '2026-12-28', notes: 'Term 1', createdAt: ts, updatedAt: ts,
    },
    budgets: {
      id: ID_1, workspaceId: WS_ID, category: 'Books', periodMonth: '2026-12',
      limitMinor: 1000000, currency: 'MWK', createdAt: ts, updatedAt: ts,
    },
    projects: {
      id: ID_1, workspaceId: WS_ID, name: 'Yankho Life OS', domain: 'personal',
      status: 'active', priority: 'critical', progressPercent: 80, budgetMinor: 0,
      currency: 'USD', targetDate: '2027-03-01', summary: 'Personal OS',
      createdAt: ts, updatedAt: ts,
    },
    wellnessCheckins: {
      id: ID_1, workspaceId: WS_ID, loggedOn: '2026-12-28', sleepHours: 7.5,
      mood: 4, energy: 4, movementMinutes: 45, hydrationLiters: 2.5, notes: 'Steady',
      createdAt: ts, updatedAt: ts,
    },
    careerItems: {
      id: ID_1, workspaceId: WS_ID, kind: 'opportunity', title: 'Backend Intern',
      organization: 'Acme', status: 'applied', targetDate: '2027-02-01', notes: 'Referred',
      createdAt: ts, updatedAt: ts,
    },
    relationships: {
      id: ID_1, workspaceId: WS_ID, name: 'Dr. Banda', circle: 'mentor',
      cadenceDays: 30, lastContactedOn: '2026-12-10', contactHint: 'Email', notes: 'Thesis advisor',
      createdAt: ts, updatedAt: ts,
    },
    knowledgeNotes: {
      id: ID_1, workspaceId: WS_ID, title: 'Postgres RLS notes', kind: 'note',
      tags: ['postgres', 'rls'], sourceUrl: 'https://supabase.com/docs', content: 'Least privilege.',
      createdAt: ts, updatedAt: ts,
    },
    experiences: {
      id: ID_1, workspaceId: WS_ID, title: 'Hackathon win', category: 'milestone',
      occurredOn: '2026-11-15', location: 'Lilongwe', rating: 5, notes: 'First place',
      createdAt: ts, updatedAt: ts,
    },
    automationRules: {
      id: ID_1, workspaceId: WS_ID, name: 'Weekly Review', triggerEvent: 'Sunday 18:00',
      actionSummary: 'Summarize tasks and finances', isEnabled: true, lastRunAt: null,
      createdAt: ts, updatedAt: ts,
    },
    activities: {
      id: ID_1, workspaceId: WS_ID, userId: USER_ID, activityType: 'study',
      title: 'CS301 Algorithms revision', contextModule: 'academics', contextRefId: COURSE_ID,
      startedAt: '2026-12-27T08:00:00.000Z', endedAt: '2026-12-27T09:30:00.000Z',
      durationSeconds: 5400, status: 'completed', captureMethod: 'timer',
      sourceClass: 'timer_derived', qualityRating: 4, notes: 'Graph proofs',
      originalStartedAt: '2026-12-27T08:00:00.000Z', originalEndedAt: '2026-12-27T09:30:00.000Z',
      metadata: { timerMode: 'focus', plannedMinutes: 90 }, version: 1,
      createdAt: ts, updatedAt: ts,
    },
    activityRevisions: {
      id: ID_2, workspaceId: WS_ID, activityId: ID_1, editedBy: USER_ID,
      reason: 'Adjusted wake time', previousSnapshot: { durationSeconds: 5400 },
      nextSnapshot: { durationSeconds: 5400 }, createdAt: ts, updatedAt: ts,
    },
    aiLogs: {
      id: ID_1, workspaceId: WS_ID, agentRole: 'orchestrator', provider: 'gemini',
      model: 'gemini-3-flash', promptSummary: 'Daily summary', toolNames: ['create_task'],
      status: 'completed', createdAt: ts, updatedAt: ts,
    },
  };
}

describe('Strict schema-contract reconciliation (all 20 collections + settings)', () => {
  it('strict mock rejects nonexistent columns (e.g. deleted_at on public.tasks)', async () => {
    const { client } = createSchemaStrictMockSupabase();
    const bad = await client.from('tasks').select('*').is('deleted_at', null);
    expect(bad.error?.code).toBe('42703');
    expect(bad.error?.message).toContain('public.tasks.deleted_at');
  });

  it('every COLLECTION_MAPPINGS toRemote output contains only columns verified in TABLE_COLUMN_CONTRACTS', () => {
    const fixtures = buildFixtureMap();
    for (const key of ALL_SYNC_COLLECTIONS) {
      const mapping = COLLECTION_MAPPINGS[key];
      const fullKey = `${mapping.schema}.${mapping.table}`;
      const allowed = TABLE_COLUMN_CONTRACTS[fullKey];
      expect(allowed, `Missing contract for ${fullKey}`).toBeDefined();

      const remote = mapping.toRemote(fixtures[key], WS_ID, USER_ID);
      for (const col of Object.keys(remote)) {
        expect(allowed, `Collection "${key}" emits nonexistent column "${col}" on ${fullKey}`).toContain(col);
      }
      expect(allowed, `Primary key "${mapping.primaryKey}" missing on ${fullKey}`).toContain(mapping.primaryKey);
      if (mapping.hasDeletedAt) {
        expect(allowed, `${fullKey} marked hasDeletedAt=true without deleted_at column`).toContain('deleted_at');
      } else {
        expect(allowed.includes('deleted_at'), `${fullKey} has deleted_at column but hasDeletedAt=false`).toBe(false);
      }
      if (mapping.hasUpdatedAt) {
        expect(allowed, `${fullKey} marked hasUpdatedAt=true without updated_at column`).toContain('updated_at');
      }
      if (mapping.actorColumn) {
        expect(allowed, `${fullKey} actorColumn "${mapping.actorColumn}" missing`).toContain(mapping.actorColumn);
      }
    }
  });

  it('round-trips ALL 20 collections + workspace_settings cleanly through push, pull, and delete with zero schema errors', async () => {
    const { client, db } = createSchemaStrictMockSupabase();
    const fixtures = buildFixtureMap();
    const ts = '2026-12-27T10:00:00.000Z';

    const pushQueue: SyncQueueItem[] = [
      createQueueItem({
        table: 'workspace_settings',
        entityId: WS_ID,
        operation: 'upsert',
        payload: {
          workspaceId: WS_ID,
          workspaceName: 'Yankho Test WS',
          ownerDisplayName: 'Yankho',
          defaultCurrency: 'MWK',
          theme: 'dark',
          enabledModules: ['command-centre', 'goals', 'habits'],
          updatedAt: ts,
        },
        localUpdatedAt: ts,
      }),
      ...ALL_SYNC_COLLECTIONS.map((key) =>
        createQueueItem({
          table: key,
          entityId: String(fixtures[key].id),
          operation: 'upsert',
          payload: fixtures[key],
          localUpdatedAt: ts,
        })
      ),
    ];

    const pushRes = await pushSyncQueue({ client, workspaceId: WS_ID, userId: USER_ID, queue: pushQueue });
    expect(db.schemaErrors).toEqual([]);
    expect(pushRes.errors).toEqual([]);
    expect(pushRes.failedCount).toBe(0);
    expect(pushRes.syncedCount).toBe(pushQueue.length);

    // Pull back all 19 tables (18 collections + core.workspace_settings)
    const pullRes = await pullAuthenticatedWorkspace({
      client,
      workspaceId: WS_ID,
      localData: createEmptyWorkspaceData('Local'),
      pendingQueue: [],
    });
    expect(db.schemaErrors).toEqual([]);
    expect(pullRes.errors).toEqual([]);
    expect(pullRes.loadedTables).toHaveLength(ALL_SYNC_COLLECTIONS.length + 1);

    // Verify every single public.* field mapping preserved data accurately
    const task = pullRes.merged.tasks[0];
    expect(task.notes).toBe('Mapped to description');
    expect(task.category).toBe('Engineering');
    expect(task.isDailyPriority).toBe(true);
    expect(task.dueDate).toBe('2026-12-31');
    expect(task.metadata?.externalRef).toBe('gh-12');

    const plan = pullRes.merged.dailyPlans[0];
    expect(plan.focusTheme).toBe('Schema integrity');
    expect(plan.topPriorities).toEqual(['Audit mappings', 'Run tests']);
    expect(plan.energyLevel).toBe(4);
    expect(plan.schedule).toEqual([{ hour: '09:00', block: 'Audit' }]);

    const goal = pullRes.merged.goals[0];
    expect(goal.progressPercent).toBe(50);
    expect(goal.targetValue).toBe(12);
    expect(goal.currentValue).toBe(6);
    expect(goal.unit).toBe('books');
    expect(goal.startDate).toBe('2027-01-01');
    expect(goal.metadata?.track).toBe('reading');

    const habit = pullRes.merged.habits[0];
    expect(habit.targetPerWeek).toBe(5);
    expect(habit.category).toBe('Focus');
    expect(habit.description).toBe('90m block');
    expect(habit.metadata?.icon).toBe('timer');

    const entry = pullRes.merged.habitEntries[0];
    expect(entry.completedOn).toBe('2026-12-28');
    expect(entry.completedCount).toBe(1);
    expect(entry.note).toBe('Completed cleanly');
    expect(entry.recordedBy).toBe(USER_ID);

    // Delete: hard-delete on public.* (no deleted_at), soft-delete on 0003 tables with deleted_at
    const delTask = createQueueItem({
      table: 'tasks',
      entityId: ID_1,
      operation: 'delete',
      payload: { id: ID_1 },
      localUpdatedAt: '2026-12-27T11:00:00.000Z',
    });
    const delCourse = createQueueItem({
      table: 'courses',
      entityId: COURSE_ID,
      operation: 'delete',
      payload: { id: COURSE_ID },
      localUpdatedAt: '2026-12-27T11:00:00.000Z',
    });
    const delAiLog = createQueueItem({
      table: 'aiLogs',
      entityId: ID_1,
      operation: 'delete',
      payload: { id: ID_1 },
      localUpdatedAt: '2026-12-27T11:00:00.000Z',
    });

    const delRes = await pushSyncQueue({
      client,
      workspaceId: WS_ID,
      userId: USER_ID,
      queue: [delTask, delCourse, delAiLog],
    });
    expect(db.schemaErrors).toEqual([]);
    expect(delRes.syncedCount).toBe(2);
    expect(delRes.failedCount).toBe(1);
    expect(delRes.errors[0]).toContain('append-only');
    expect(db.tables.get('public.tasks')).toHaveLength(0);
    expect(typeof db.tables.get('academics.courses')?.[0].deleted_at).toBe('string');
  });

  it('preserves original created_by and scales non-percent goal values on update', async () => {
    const { client, db } = createSchemaStrictMockSupabase({
      'public.goals': [
        {
          id: ID_1,
          workspace_id: WS_ID,
          title: 'Read 12 books',
          description: '',
          status: 'active',
          category: 'Growth',
          target_value: 12,
          current_value: 6,
          unit: 'books',
          start_date: '2027-01-01',
          target_date: '2027-12-31',
          created_by: USER_ID,
          metadata: { progressPercent: 50, track: 'reading' },
          created_at: '2026-12-27T08:00:00.000Z',
          updated_at: '2026-12-27T09:00:00.000Z',
        },
      ],
    });

    const updatedGoal: Goal = {
      id: ID_1,
      workspaceId: WS_ID,
      title: 'Read 12 books',
      description: 'Updated',
      status: 'active',
      category: 'Growth',
      progressPercent: 75,
      targetDate: '2027-12-31',
      targetValue: 12,
      currentValue: 6,
      unit: 'books',
      startDate: '2027-01-01',
      metadata: { track: 'reading' },
      createdAt: '2026-12-27T08:00:00.000Z',
      updatedAt: '2026-12-27T10:00:00.000Z',
    };

    const res = await pushSyncQueue({
      client,
      workspaceId: WS_ID,
      userId: COLLABORATOR_ID,
      queue: [
        createQueueItem({
          table: 'goals',
          entityId: ID_1,
          operation: 'upsert',
          payload: updatedGoal,
          localUpdatedAt: updatedGoal.updatedAt,
        }),
      ],
    });

    expect(res.syncedCount).toBe(1);
    const row = db.tables.get('public.goals')?.[0];
    expect(row?.created_by).toBe(USER_ID);
    expect(row?.current_value).toBe(9);
    expect(row?.target_value).toBe(12);
    expect(row?.unit).toBe('books');
  });

  it('resolves workspace strictly from public.workspace_members (never workspace_memberships)', async () => {
    const { client, db } = createSchemaStrictMockSupabase({
      'public.workspace_members': [{ workspace_id: WS_ID, user_id: USER_ID, role: 'owner' }],
    });

    const res = await resolveUserWorkspace(client, USER_ID);
    expect(res.error).toBeNull();
    expect(res.membership).toEqual({ workspaceId: WS_ID, role: 'owner' });
    expect(db.queriedTables).toContain('public.workspace_members');
    expect(db.queriedTables.some((t) => t.includes('workspace_memberships'))).toBe(false);
  });

  it('skips duplicate mutations when idempotency key already exists', async () => {
    const { client, db } = createSchemaStrictMockSupabase({
      'core.idempotency_keys': [
        { workspace_id: WS_ID, key: 'idem-already-applied', operation: 'upsert' },
      ],
    });

    const dupItem: SyncQueueItem = {
      id: 'q1',
      idempotencyKey: 'idem-already-applied',
      table: 'tasks',
      entityId: ID_1,
      operation: 'upsert',
      payload: { id: ID_1, title: 'Should not insert twice', updatedAt: '2026-12-27T10:00:00.000Z' },
      localUpdatedAt: '2026-12-27T10:00:00.000Z',
      attempts: 1,
      status: 'retrying',
      lastError: null,
      createdAt: '2026-12-27T10:00:00.000Z',
    };

    const res = await pushSyncQueue({ client, workspaceId: WS_ID, userId: USER_ID, queue: [dupItem] });
    expect(res.syncedCount).toBe(1);
    expect(res.nextQueue).toHaveLength(0);
    expect(db.tables.get('public.tasks') ?? []).toHaveLength(0);
  });

  it('detects optimistic updated_at conflict and preserves remote row', async () => {
    const { client, db } = createSchemaStrictMockSupabase({
      'public.tasks': [
        {
          id: ID_1,
          workspace_id: WS_ID,
          title: 'Cloud newer title',
          description: '',
          priority: 'medium',
          status: 'done',
          due_at: null,
          completed_at: '2026-12-27T12:00:00.000Z',
          source: 'app',
          metadata: { category: 'Work', isDailyPriority: false },
          created_by: USER_ID,
          created_at: '2026-12-27T08:00:00.000Z',
          updated_at: '2026-12-27T12:00:00.000Z',
        },
      ],
    });

    const staleItem = createQueueItem({
      table: 'tasks',
      entityId: ID_1,
      operation: 'upsert',
      payload: {
        id: ID_1,
        title: 'Stale offline edit',
        updatedAt: '2026-12-27T09:00:00.000Z',
      } as Partial<Task>,
      localUpdatedAt: '2026-12-27T09:00:00.000Z',
    });

    const res = await pushSyncQueue({ client, workspaceId: WS_ID, userId: USER_ID, queue: [staleItem] });
    expect(res.conflictCount).toBe(1);
    expect(res.newConflicts).toHaveLength(1);
    expect(res.nextQueue[0].status).toBe('failed');
    expect(db.tables.get('public.tasks')?.[0].title).toBe('Cloud newer title');
  });

  it('retries transient errors and merges pending offline items on pull while reporting table errors', async () => {
    const { client, db } = createSchemaStrictMockSupabase({
      'public.tasks': [
        {
          id: ID_1,
          workspace_id: WS_ID,
          title: 'Cloud task',
          description: 'From server',
          priority: 'medium',
          status: 'todo',
          due_at: null,
          completed_at: null,
          source: 'app',
          metadata: { category: 'Personal', isDailyPriority: false },
          created_by: USER_ID,
          created_at: '2026-12-27T08:00:00.000Z',
          updated_at: '2026-12-27T10:00:00.000Z',
        },
      ],
    });

    db.failTableOnce.add('public.tasks');
    const delItem = createQueueItem({
      table: 'tasks',
      entityId: ID_1,
      operation: 'delete',
      payload: { id: ID_1 },
      localUpdatedAt: '2026-12-27T10:00:00.000Z',
    });
    const firstTry = await pushSyncQueue({ client, workspaceId: WS_ID, userId: USER_ID, queue: [delItem] });
    expect(firstTry.failedCount).toBe(1);
    expect(firstTry.nextQueue[0].status).toBe('retrying');
    expect(firstTry.nextQueue[0].attempts).toBe(1);

    db.failTableOnce.add('finance.transactions');
    const pullRes = await pullAuthenticatedWorkspace({
      client,
      workspaceId: WS_ID,
      localData: createEmptyWorkspaceData('Local'),
      pendingQueue: [
        createQueueItem({
          table: 'tasks',
          entityId: ID_2,
          operation: 'upsert',
          payload: {
            id: ID_2,
            workspaceId: WS_ID,
            title: 'Offline new task',
            category: 'Personal',
            priority: 'high',
            status: 'todo',
            dueDate: null,
            isDailyPriority: true,
            notes: '',
            createdAt: '2026-12-27T11:00:00.000Z',
            updatedAt: '2026-12-27T11:00:00.000Z',
          },
          localUpdatedAt: '2026-12-27T11:00:00.000Z',
        }),
      ],
    });

    expect(db.schemaErrors).toEqual([]);
    expect(pullRes.merged.tasks.map((t) => t.title).sort()).toEqual(['Cloud task', 'Offline new task']);
    expect(pullRes.errors).toHaveLength(1);
    expect(pullRes.errors[0]).toContain('finance.transactions');
  });

  it('syncs activity.preferences, isolates personal activity/revision records by user, and defers dependent revisions on failure', async () => {
    const OTHER_USER = '99999999-9999-4999-8999-999999999999';
    const OTHER_ACT_ID = '88888888-8888-4888-8888-888888888888';
    const OTHER_REV_ID = '77777777-7777-4777-8777-777777777777';
    const MY_ACT_ID = '66666666-6666-4666-8666-666666666666';
    const MY_REV_ID = '55555555-5555-4555-8555-555555555555';

    const { client, db } = createSchemaStrictMockSupabase({
      'activity.records': [
        {
          id: OTHER_ACT_ID,
          workspace_id: WS_ID,
          user_id: OTHER_USER,
          activity_type: 'sleep',
          title: 'Private sleep of another member',
          started_at: '2026-12-27T22:00:00.000Z',
          ended_at: '2026-12-28T06:00:00.000Z',
          duration_seconds: 28800,
          status: 'completed',
          capture_method: 'timer',
          source_class: 'timer_derived',
          original_started_at: '2026-12-27T22:00:00.000Z',
          original_ended_at: '2026-12-28T06:00:00.000Z',
          metadata: {},
          version: 1,
          created_at: '2026-12-28T06:00:00.000Z',
          updated_at: '2026-12-28T06:00:00.000Z',
        },
      ],
      'activity.revisions': [
        {
          id: OTHER_REV_ID,
          workspace_id: WS_ID,
          activity_id: OTHER_ACT_ID,
          edited_by: OTHER_USER,
          reason: 'Private edit',
          previous_snapshot: {},
          next_snapshot: {},
          created_at: '2026-12-28T06:10:00.000Z',
        },
      ],
    });

    // 1. Push activity.preferences
    const prefPush = await pushSyncQueue({
      client,
      workspaceId: WS_ID,
      userId: USER_ID,
      queue: [
        createQueueItem({
          table: 'activity_preferences',
          entityId: `${WS_ID}:${USER_ID}`,
          operation: 'upsert',
          payload: {
            timezone: 'Africa/Blantyre',
            sleepTargetMinutes: 510,
            studyDailyTargetMinutes: 240,
            pomodoroWorkMinutes: 50,
            pomodoroBreakMinutes: 10,
            pomodoroLongBreakMinutes: 20,
            preventDuplicateActive: true,
            alertsEnabled: true,
            soundEnabled: false,
            updatedAt: '2026-12-28T07:00:00.000Z',
          },
          localUpdatedAt: '2026-12-28T07:00:00.000Z',
        }),
      ],
    });
    expect(prefPush.failedCount).toBe(0);
    expect(db.tables.get('activity.preferences')?.[0]?.timezone).toBe('Africa/Blantyre');

    // 2. When parent activity upsert fails, dependent revision is deferred instead of creating orphan FK write
    db.failWriteOnce.add('activity.records');
    const actQueue = createQueueItem({
      table: 'activities',
      entityId: MY_ACT_ID,
      operation: 'upsert',
      payload: {
        id: MY_ACT_ID,
        workspaceId: WS_ID,
        userId: USER_ID,
        activityType: 'study',
        title: 'My study session',
        contextModule: 'academics',
        contextRefId: null,
        startedAt: '2026-12-28T08:00:00.000Z',
        endedAt: '2026-12-28T09:00:00.000Z',
        durationSeconds: 3600,
        status: 'corrected',
        captureMethod: 'timer',
        sourceClass: 'user_corrected',
        qualityRating: 4,
        notes: '',
        originalStartedAt: '2026-12-28T08:00:00.000Z',
        originalEndedAt: '2026-12-28T09:30:00.000Z',
        metadata: {},
        version: 2,
        createdAt: '2026-12-28T08:00:00.000Z',
        updatedAt: '2026-12-28T09:05:00.000Z',
      },
      localUpdatedAt: '2026-12-28T09:05:00.000Z',
    });
    const revQueue = createQueueItem({
      table: 'activityRevisions',
      entityId: MY_REV_ID,
      operation: 'upsert',
      payload: {
        id: MY_REV_ID,
        workspaceId: WS_ID,
        activityId: MY_ACT_ID,
        editedBy: USER_ID,
        reason: 'Stopped timer late',
        previousSnapshot: { durationSeconds: 5400 },
        nextSnapshot: { durationSeconds: 3600 },
        createdAt: '2026-12-28T09:05:00.000Z',
        updatedAt: '2026-12-28T09:05:00.000Z',
      },
      localUpdatedAt: '2026-12-28T09:05:00.000Z',
    });

    const deferred = await pushSyncQueue({
      client,
      workspaceId: WS_ID,
      userId: USER_ID,
      queue: [actQueue, revQueue],
    });
    expect(deferred.failedCount).toBe(2);
    expect(deferred.errors.some((e) => e.includes('Deferred revision'))).toBe(true);
    expect(db.tables.get('activity.revisions')?.some((r) => r.id === MY_REV_ID)).toBe(false);

    // 3. Retry succeeds idempotently with zero duplicates
    const retried = await pushSyncQueue({
      client,
      workspaceId: WS_ID,
      userId: USER_ID,
      queue: deferred.nextQueue,
    });
    expect(retried.failedCount).toBe(0);
    expect(retried.syncedCount).toBe(2);

    // 4. Pull scoped by userId MUST exclude the other workspace member's private sleep/revision rows
    const pullRes = await pullAuthenticatedWorkspace({
      client,
      workspaceId: WS_ID,
      userId: USER_ID,
      localData: createEmptyWorkspaceData('Owner'),
      pendingQueue: [],
    });
    expect(db.schemaErrors).toEqual([]);
    expect(pullRes.merged.activityPreferences.timezone).toBe('Africa/Blantyre');
    expect(pullRes.merged.activityPreferences.pomodoroWorkMinutes).toBe(50);
    expect(pullRes.merged.activities.map((a) => a.id)).toEqual([MY_ACT_ID]);
    expect(pullRes.merged.activityRevisions.map((r) => r.id)).toEqual([MY_REV_ID]);
  });

  it('maps tasks.priority (critical<->urgent), goals.status (archived<->abandoned), and matches composite natural keys', async () => {
    const WS_ID = '22222222-2222-4222-8222-222222222222';
    const USER_ID = '11111111-1111-4111-8111-111111111111';
    const EXISTING_PLAN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const EXISTING_HABIT_ENTRY_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const HABIT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

    // Enum mappings for live CHECK constraints
    const remoteTask = COLLECTION_MAPPINGS.tasks.toRemote(
      {
        id: 't1',
        workspaceId: WS_ID,
        title: 'Critical exam prep',
        category: 'Academics',
        priority: 'critical',
        status: 'todo',
        dueDate: '2026-12-31',
        isDailyPriority: true,
        notes: 'Focus',
        createdAt: '2026-12-28T00:00:00.000Z',
        updatedAt: '2026-12-28T00:00:00.000Z',
      },
      WS_ID,
      USER_ID
    );
    expect(remoteTask.priority).toBe('urgent');
    expect(COLLECTION_MAPPINGS.tasks.fromRemote(remoteTask).priority).toBe('critical');

    const remoteGoal = COLLECTION_MAPPINGS.goals.toRemote(
      {
        id: 'g1',
        workspaceId: WS_ID,
        title: 'Archived goal',
        category: 'Personal',
        status: 'archived',
        progressPercent: 100,
        targetDate: null,
        description: '',
        createdAt: '2026-12-28T00:00:00.000Z',
        updatedAt: '2026-12-28T00:00:00.000Z',
      },
      WS_ID,
      USER_ID
    );
    expect(remoteGoal.status).toBe('abandoned');
    expect(COLLECTION_MAPPINGS.goals.fromRemote(remoteGoal).status).toBe('archived');
    expect(
      COLLECTION_MAPPINGS.goals.fromRemote({ ...remoteGoal, status: 'draft' }).status
    ).toBe('paused');

    // Composite natural unique keys prevent duplicate-key errors across devices with distinct UUIDs
    const { client, db } = createSchemaStrictMockSupabase({
      'public.daily_plans': [
        {
          id: EXISTING_PLAN_ID,
          workspace_id: WS_ID,
          plan_date: '2026-12-28',
          theme: 'Old theme',
          priorities: ['Old'],
          reflection: '',
          created_by: USER_ID,
          created_at: '2026-12-28T06:00:00.000Z',
          updated_at: '2026-12-28T06:00:00.000Z',
        },
      ],
      'public.habit_entries': [
        {
          id: EXISTING_HABIT_ENTRY_ID,
          workspace_id: WS_ID,
          habit_id: HABIT_ID,
          entry_date: '2026-12-28',
          completed_count: 1,
          note: '',
          recorded_by: USER_ID,
          created_at: '2026-12-28T06:00:00.000Z',
        },
      ],
    });

    const planQ = createQueueItem({
      table: 'dailyPlans',
      entityId: '99999999-9999-4999-8999-999999999991',
      operation: 'upsert',
      payload: {
        id: '99999999-9999-4999-8999-999999999991',
        workspaceId: WS_ID,
        planDate: '2026-12-28',
        focusTheme: 'Updated theme',
        topPriorities: ['Ship safely'],
        reflection: 'Solid progress',
        createdAt: '2026-12-28T07:00:00.000Z',
        updatedAt: '2026-12-28T07:00:00.000Z',
      },
      localUpdatedAt: '2026-12-28T07:00:00.000Z',
    });

    const habitEntryQ = createQueueItem({
      table: 'habitEntries',
      entityId: '99999999-9999-4999-8999-999999999992',
      operation: 'upsert',
      payload: {
        id: '99999999-9999-4999-8999-999999999992',
        workspaceId: WS_ID,
        habitId: HABIT_ID,
        completedOn: '2026-12-28',
        completedCount: 2,
        createdAt: '2026-12-28T07:00:00.000Z',
        updatedAt: '2026-12-28T07:00:00.000Z',
      },
      localUpdatedAt: '2026-12-28T07:00:00.000Z',
    });

    const res = await pushSyncQueue({
      client,
      workspaceId: WS_ID,
      userId: USER_ID,
      queue: [planQ, habitEntryQ],
    });
    expect(res.failedCount).toBe(0);
    expect(res.syncedCount).toBe(2);
    expect(db.schemaErrors).toEqual([]);

    const plans = db.tables.get('public.daily_plans') ?? [];
    expect(plans).toHaveLength(1);
    expect(plans[0].id).toBe(EXISTING_PLAN_ID);
    expect(plans[0].theme).toBe('Updated theme');

    const entries = db.tables.get('public.habit_entries') ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0].id).toBe(EXISTING_HABIT_ENTRY_ID);
    expect(entries[0].completed_count).toBe(2);
  });
});
