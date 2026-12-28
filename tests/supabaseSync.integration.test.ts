import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createEmptyWorkspaceData } from '../src/lib/idb.ts';
import {
  pullAuthenticatedWorkspace,
  pushSyncQueue,
  resolveUserWorkspace,
} from '../src/lib/supabaseSync.ts';
import { createQueueItem } from '../src/lib/sync.ts';
import type { SyncQueueItem, Task } from '../src/types/os.ts';

type Row = Record<string, unknown>;

interface MockDB {
  tables: Map<string, Row[]>;
  queriedTables: string[];
  failTableOnce: Set<string>;
}

function createMockSupabase(initial: Record<string, Row[]> = {}) {
  const db: MockDB = {
    tables: new Map(
      Object.entries(initial).map(([k, rows]) => [k, rows.map((r) => ({ ...r }))])
    ),
    queriedTables: [],
    failTableOnce: new Set(),
  };

  const getRows = (fullKey: string): Row[] => {
    if (!db.tables.has(fullKey)) db.tables.set(fullKey, []);
    return db.tables.get(fullKey)!;
  };

  const makeQuery = (schema: string, table: string) => {
    const fullKey = `${schema}.${table}`;
    db.queriedTables.push(fullKey);

    let mode: 'select' | 'upsert' | 'insert' | 'update' | 'delete' = 'select';
    let filters: Array<(r: Row) => boolean> = [];
    let payload: Row | null = null;
    let onConflict = 'id';
    let orderCol: string | null = null;
    let orderAsc = true;
    let limitCount: number | null = null;

    const execute = async () => {
      if (db.failTableOnce.has(fullKey)) {
        db.failTableOnce.delete(fullKey);
        return { data: null, error: { message: `Simulated transient failure on ${fullKey}` } };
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
        if (payload) rows.push({ ...payload, created_at: payload.created_at ?? new Date().toISOString() });
        return { data: payload ? [payload] : [], error: null };
      }

      if (mode === 'upsert') {
        if (payload) {
          const keyVal = payload[onConflict];
          const idx = rows.findIndex((r) => r[onConflict] === keyVal);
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
      select: () => {
        mode = 'select';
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
        filters.push((r) => r[col] === val);
        return builder;
      },
      is: (col: string, val: unknown) => {
        filters.push((r) => (val === null ? r[col] === null || r[col] === undefined : r[col] === val));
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
const TASK_ID = '33333333-3333-4333-8333-333333333333';
const TASK_2_ID = '44444444-4444-4444-8444-444444444444';

describe('Supabase CRUD synchronization & offline recovery', () => {
  it('resolves workspace strictly from public.workspace_members (never workspace_memberships)', async () => {
    const { client, db } = createMockSupabase({
      'public.workspace_members': [{ workspace_id: WS_ID, user_id: USER_ID, role: 'owner' }],
    });

    const res = await resolveUserWorkspace(client, USER_ID);
    expect(res.error).toBeNull();
    expect(res.membership).toEqual({ workspaceId: WS_ID, role: 'owner' });
    expect(db.queriedTables).toContain('public.workspace_members');
    expect(db.queriedTables.some((t) => t.includes('workspace_memberships'))).toBe(false);
  });

  it('pushes task upsert with snake_case field mapping and records idempotency key', async () => {
    const { client, db } = createMockSupabase();
    const task: Task = {
      id: TASK_ID,
      workspaceId: WS_ID,
      title: 'Verify migration 0004',
      category: 'Engineering',
      priority: 'high',
      status: 'todo',
      dueDate: '2026-12-31',
      isDailyPriority: true,
      notes: 'Offline queued',
      createdAt: '2026-12-27T10:00:00.000Z',
      updatedAt: '2026-12-27T10:00:00.000Z',
    };

    const queue: SyncQueueItem[] = [
      createQueueItem({
        table: 'tasks',
        entityId: TASK_ID,
        operation: 'upsert',
        payload: task,
        localUpdatedAt: task.updatedAt,
      }),
    ];

    const result = await pushSyncQueue({ client, workspaceId: WS_ID, userId: USER_ID, queue });
    expect(result.syncedCount).toBe(1);
    expect(result.failedCount).toBe(0);
    expect(result.nextQueue).toHaveLength(0);

    const saved = db.tables.get('public.tasks')?.[0];
    expect(saved).toMatchObject({
      id: TASK_ID,
      workspace_id: WS_ID,
      title: 'Verify migration 0004',
      is_daily_priority: true,
      due_date: '2026-12-31',
      created_by: USER_ID,
    });
    expect(db.tables.get('core.idempotency_keys')).toHaveLength(1);
  });

  it('skips duplicate mutations when idempotency key already exists', async () => {
    const { client, db } = createMockSupabase({
      'core.idempotency_keys': [
        { workspace_id: WS_ID, key: 'idem-already-applied', operation: 'upsert' },
      ],
    });

    const dupItem: SyncQueueItem = {
      id: 'q1',
      idempotencyKey: 'idem-already-applied',
      table: 'tasks',
      entityId: TASK_ID,
      operation: 'upsert',
      payload: { id: TASK_ID, title: 'Should not insert twice', updatedAt: '2026-12-27T10:00:00.000Z' },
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
    const { client, db } = createMockSupabase({
      'public.tasks': [
        {
          id: TASK_ID,
          workspace_id: WS_ID,
          title: 'Cloud newer title',
          category: 'Work',
          priority: 'medium',
          status: 'done',
          due_date: null,
          is_daily_priority: false,
          notes: '',
          created_at: '2026-12-27T08:00:00.000Z',
          updated_at: '2026-12-27T12:00:00.000Z',
        },
      ],
    });

    const staleItem = createQueueItem({
      table: 'tasks',
      entityId: TASK_ID,
      operation: 'upsert',
      payload: {
        id: TASK_ID,
        title: 'Stale offline edit',
        updatedAt: '2026-12-27T09:00:00.000Z',
      },
      localUpdatedAt: '2026-12-27T09:00:00.000Z',
    });

    const res = await pushSyncQueue({ client, workspaceId: WS_ID, userId: USER_ID, queue: [staleItem] });
    expect(res.conflictCount).toBe(1);
    expect(res.newConflicts).toHaveLength(1);
    expect(res.nextQueue[0].status).toBe('failed');
    expect(db.tables.get('public.tasks')?.[0].title).toBe('Cloud newer title');
  });

  it('marks transient failures for retry with backoff and soft-deletes rows on delete', async () => {
    const { client, db } = createMockSupabase({
      'public.tasks': [
        {
          id: TASK_ID,
          workspace_id: WS_ID,
          title: 'Delete me',
          deleted_at: null,
          updated_at: '2026-12-27T09:00:00.000Z',
        },
      ],
    });

    // Fail first attempt on public.tasks
    db.failTableOnce.add('public.tasks');

    const delItem = createQueueItem({
      table: 'tasks',
      entityId: TASK_ID,
      operation: 'delete',
      payload: { id: TASK_ID },
      localUpdatedAt: '2026-12-27T10:00:00.000Z',
    });

    const firstTry = await pushSyncQueue({ client, workspaceId: WS_ID, userId: USER_ID, queue: [delItem] });
    expect(firstTry.failedCount).toBe(1);
    expect(firstTry.nextQueue[0].status).toBe('retrying');
    expect(firstTry.nextQueue[0].attempts).toBe(1);

    // Retry succeeds and performs soft-delete (sets deleted_at instead of wiping row)
    const secondTry = await pushSyncQueue({
      client,
      workspaceId: WS_ID,
      userId: USER_ID,
      queue: firstTry.nextQueue,
    });
    expect(secondTry.syncedCount).toBe(1);
    expect(secondTry.nextQueue).toHaveLength(0);
    expect(typeof db.tables.get('public.tasks')?.[0].deleted_at).toBe('string');
  });

  it('pulls authenticated workspace data, merges pending offline items, and reports table errors', async () => {
    const { client, db } = createMockSupabase({
      'core.workspace_settings': [
        {
          workspace_id: WS_ID,
          workspace_name: 'Yankho Cloud',
          owner_display_name: 'Yankho',
          default_currency: 'MWK',
          theme_preference: 'dark',
          enabled_modules: ['command-centre', 'tasks', 'finance'],
          updated_at: '2026-12-27T10:00:00.000Z',
        },
      ],
      'public.tasks': [
        {
          id: TASK_ID,
          workspace_id: WS_ID,
          title: 'Cloud task',
          category: 'Personal',
          priority: 'medium',
          status: 'todo',
          due_date: null,
          is_daily_priority: false,
          notes: '',
          deleted_at: null,
          created_at: '2026-12-27T08:00:00.000Z',
          updated_at: '2026-12-27T10:00:00.000Z',
        },
      ],
    });
    db.failTableOnce.add('finance.transactions');

    const localData = createEmptyWorkspaceData('Local');
    const pendingQueue: SyncQueueItem[] = [
      createQueueItem({
        table: 'tasks',
        entityId: TASK_2_ID,
        operation: 'upsert',
        payload: {
          id: TASK_2_ID,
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
    ];

    const res = await pullAuthenticatedWorkspace({
      client,
      workspaceId: WS_ID,
      localData,
      pendingQueue,
    });

    expect(res.merged.settings.workspaceName).toBe('Yankho Cloud');
    expect(res.merged.settings.defaultCurrency).toBe('MWK');
    expect(res.merged.tasks.map((t) => t.title).sort()).toEqual(['Cloud task', 'Offline new task']);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toContain('finance.transactions');
    expect(res.loadedTables.length).toBeGreaterThan(10);
  });
});
