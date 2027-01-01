import { describe, expect, it } from 'vitest';
import { createEmptyWorkspaceData } from '../src/lib/idb.ts';
import {
  computeBudgetProgress,
  createWorkspaceBackupEnvelope,
  findOrInitDailyPlan,
  mergeWorkspaceBackup,
  parseAndVerifyBackupEnvelope,
} from '../src/lib/workspaceFeatures.ts';
import type { Budget, DailyPlan, FinanceTransaction, Task } from '../src/types/os.ts';

describe('Workspace features: Monthly Budgets, Daily Plans & SHA-256 Verified Backup Merge', () => {
  it('computes monthly budget spend, remaining balance, and status per category and currency', () => {
    const budgets: Budget[] = [
      {
        id: 'b-food',
        workspaceId: 'ws-1',
        category: 'Food',
        periodMonth: '2027-01',
        limitMinor: 10000, // $100.00
        currency: 'USD',
        createdAt: '2027-01-01T00:00:00Z',
        updatedAt: '2027-01-01T00:00:00Z',
      },
      {
        id: 'b-transport',
        workspaceId: 'ws-1',
        category: 'Transport',
        periodMonth: '2027-01',
        limitMinor: 5000,
        currency: 'USD',
        createdAt: '2027-01-01T00:00:00Z',
        updatedAt: '2027-01-01T00:00:00Z',
      },
      {
        id: 'b-books',
        workspaceId: 'ws-1',
        category: 'Books',
        periodMonth: '2027-01',
        limitMinor: 4000,
        currency: 'USD',
        createdAt: '2027-01-01T00:00:00Z',
        updatedAt: '2027-01-01T00:00:00Z',
      },
    ];

    const transactions: FinanceTransaction[] = [
      {
        id: 'tx-1',
        workspaceId: 'ws-1',
        accountId: null,
        txType: 'expense',
        category: 'food', // case-insensitive match
        description: 'Groceries',
        amountMinor: 8500, // 85% -> near_limit
        currency: 'USD',
        occurredOn: '2027-01-10',
        notes: '',
        createdAt: '2027-01-10T00:00:00Z',
        updatedAt: '2027-01-10T00:00:00Z',
      },
      {
        id: 'tx-2',
        workspaceId: 'ws-1',
        accountId: null,
        txType: 'expense',
        category: 'Transport',
        description: 'Shuttle',
        amountMinor: 6200, // > 5000 -> over_budget
        currency: 'USD',
        occurredOn: '2027-01-12',
        notes: '',
        createdAt: '2027-01-12T00:00:00Z',
        updatedAt: '2027-01-12T00:00:00Z',
      },
      {
        id: 'tx-3-wrong-currency',
        workspaceId: 'ws-1',
        accountId: null,
        txType: 'expense',
        category: 'Books',
        description: 'MWK book',
        amountMinor: 50000,
        currency: 'MWK', // must not pollute USD Books budget
        occurredOn: '2027-01-15',
        notes: '',
        createdAt: '2027-01-15T00:00:00Z',
        updatedAt: '2027-01-15T00:00:00Z',
      },
      {
        id: 'tx-4-income',
        workspaceId: 'ws-1',
        accountId: null,
        txType: 'income', // must not count as expense
        category: 'Food',
        description: 'Reimbursement',
        amountMinor: 2000,
        currency: 'USD',
        occurredOn: '2027-01-18',
        notes: '',
        createdAt: '2027-01-18T00:00:00Z',
        updatedAt: '2027-01-18T00:00:00Z',
      },
    ];

    const result = computeBudgetProgress(budgets, transactions, '2027-01');
    expect(result).toHaveLength(3);

    expect(result[0]).toMatchObject({
      spentMinor: 8500,
      remainingMinor: 1500,
      percentUsed: 85,
      status: 'near_limit',
    });
    expect(result[1]).toMatchObject({
      spentMinor: 6200,
      remainingMinor: -1200,
      percentUsed: 124,
      status: 'over_budget',
    });
    expect(result[2]).toMatchObject({
      spentMinor: 0,
      remainingMinor: 4000,
      percentUsed: 0,
      status: 'on_track',
    });
  });

  it('initializes or retrieves Daily Plan draft accurately', () => {
    const existing: DailyPlan[] = [
      {
        id: 'dp-1',
        workspaceId: 'ws-1',
        planDate: '2027-01-20',
        focusTheme: 'Exam prep',
        topPriorities: ['Past paper 1', 'Formula sheet'],
        reflection: 'Solid progress',
        energyLevel: 4,
        createdAt: '2027-01-20T07:00:00Z',
        updatedAt: '2027-01-20T20:00:00Z',
      },
    ];

    expect(findOrInitDailyPlan(existing, '2027-01-20')).toMatchObject({
      id: 'dp-1',
      focusTheme: 'Exam prep',
      topPriorities: ['Past paper 1', 'Formula sheet'],
      energyLevel: 4,
    });

    expect(findOrInitDailyPlan(existing, '2027-01-21')).toEqual({
      planDate: '2027-01-21',
      focusTheme: '',
      topPriorities: [],
      reflection: '',
      schedule: null,
      energyLevel: null,
    });
  });

  it('creates SHA-256 verified v2 backups, rejects tampered JSON, and performs non-destructive timestamp merge', async () => {
    const base = createEmptyWorkspaceData('Yankho');
    const localTaskOld: Task = {
      id: 't-shared',
      workspaceId: base.settings.workspaceId,
      title: 'Local old version',
      category: 'Personal',
      priority: 'medium',
      status: 'todo',
      dueDate: null,
      isDailyPriority: false,
      notes: '',
      createdAt: '2027-01-01T00:00:00Z',
      updatedAt: '2027-01-01T10:00:00Z',
    };
    const localOnlyTask: Task = {
      id: 't-local-only',
      workspaceId: base.settings.workspaceId,
      title: 'Keep me during merge',
      category: 'Personal',
      priority: 'high',
      status: 'todo',
      dueDate: null,
      isDailyPriority: true,
      notes: '',
      createdAt: '2027-01-02T00:00:00Z',
      updatedAt: '2027-01-02T00:00:00Z',
    };
    base.tasks = [localTaskOld, localOnlyTask];

    const incomingSource = createEmptyWorkspaceData('Yankho');
    incomingSource.tasks = [
      {
        ...localTaskOld,
        title: 'Newer cloud backup version',
        updatedAt: '2027-01-03T12:00:00Z',
      },
      {
        id: 't-backup-only',
        workspaceId: incomingSource.settings.workspaceId,
        title: 'Restored from backup',
        category: 'Academics',
        priority: 'medium',
        status: 'todo',
        dueDate: null,
        isDailyPriority: false,
        notes: '',
        createdAt: '2027-01-03T00:00:00Z',
        updatedAt: '2027-01-03T00:00:00Z',
      },
    ];

    const envelope = await createWorkspaceBackupEnvelope(incomingSource, '2027-01-03T13:00:00Z');
    const serialized = JSON.stringify(envelope);

    const parsed = await parseAndVerifyBackupEnvelope(serialized);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.verifiedChecksum).toBe(true);

    // Tamper check must reject modified payload
    const tampered = serialized.replace('Restored from backup', 'Tampered title');
    const tamperRes = await parseAndVerifyBackupEnvelope(tampered);
    expect(tamperRes.ok).toBe(false);

    const { next, stats } = mergeWorkspaceBackup(base, parsed.data, 'merge');
    expect(stats).toEqual({ added: 1, updated: 1 });
    expect(next.tasks.map((t) => t.id).sort()).toEqual(['t-backup-only', 't-local-only', 't-shared']);
    expect(next.tasks.find((t) => t.id === 't-shared')?.title).toBe('Newer cloud backup version');
  });
});
