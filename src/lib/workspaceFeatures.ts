import { createEmptyWorkspaceData, DEFAULT_WORKSPACE_ID } from './idb.ts';
import { normalizeEnabledModules } from './modules.ts';
import type {
  Budget,
  CurrencyCode,
  DailyPlan,
  FinanceTransaction,
  WorkspaceData,
} from '../types/os.ts';

export type BudgetStatus = 'on_track' | 'near_limit' | 'over_budget';

export interface BudgetProgressItem {
  budget: Budget;
  spentMinor: number;
  remainingMinor: number;
  percentUsed: number;
  status: BudgetStatus;
}

export function computeBudgetProgress(
  budgets: Budget[],
  transactions: FinanceTransaction[],
  periodMonth: string,
  currencyFilter?: CurrencyCode
): BudgetProgressItem[] {
  const monthBudgets = budgets.filter(
    (b) => b.periodMonth === periodMonth && (!currencyFilter || b.currency === currencyFilter)
  );

  return monthBudgets.map((budget) => {
    const targetCategory = budget.category.trim().toLowerCase();
    const spentMinor = transactions
      .filter(
        (t) =>
          t.txType === 'expense' &&
          t.occurredOn.startsWith(periodMonth) &&
          t.currency === budget.currency &&
          t.category.trim().toLowerCase() === targetCategory
      )
      .reduce((sum, t) => sum + t.amountMinor, 0);

    const remainingMinor = budget.limitMinor - spentMinor;
    const percentUsed =
      budget.limitMinor > 0
        ? Math.round((spentMinor / budget.limitMinor) * 100)
        : spentMinor > 0
          ? 100
          : 0;

    const status: BudgetStatus =
      spentMinor > budget.limitMinor
        ? 'over_budget'
        : percentUsed >= 80
          ? 'near_limit'
          : 'on_track';

    return {
      budget,
      spentMinor,
      remainingMinor,
      percentUsed,
      status,
    };
  });
}

export interface DailyPlanDraft {
  id?: string;
  planDate: string;
  focusTheme: string;
  topPriorities: string[];
  reflection: string;
  schedule: unknown;
  energyLevel: number | null;
}

export function findOrInitDailyPlan(dailyPlans: DailyPlan[], planDate: string): DailyPlanDraft {
  const existing = dailyPlans.find((p) => p.planDate === planDate);
  if (existing) {
    return {
      id: existing.id,
      planDate: existing.planDate,
      focusTheme: existing.focusTheme ?? '',
      topPriorities: Array.isArray(existing.topPriorities) ? [...existing.topPriorities] : [],
      reflection: existing.reflection ?? '',
      schedule: existing.schedule ?? null,
      energyLevel: typeof existing.energyLevel === 'number' ? existing.energyLevel : null,
    };
  }
  return {
    planDate,
    focusTheme: '',
    topPriorities: [],
    reflection: '',
    schedule: null,
    energyLevel: null,
  };
}

export interface WorkspaceBackupEnvelopeV2 {
  format: 'yankho-life-os-backup';
  version: 2;
  exportedAt: string;
  sha256: string;
  data: WorkspaceData;
}

export async function computeSha256Hex(payload: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto subtle.digest is unavailable in this environment.');
  }
  const bytes = new TextEncoder().encode(payload);
  const digest = await subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function createWorkspaceBackupEnvelope(
  data: WorkspaceData,
  exportedAt = new Date().toISOString()
): Promise<WorkspaceBackupEnvelopeV2> {
  const serializedData = JSON.stringify(data);
  const sha256 = await computeSha256Hex(serializedData);
  return {
    format: 'yankho-life-os-backup',
    version: 2,
    exportedAt,
    sha256,
    data,
  };
}

export async function parseAndVerifyBackupEnvelope(rawJson: string): Promise<
  | { ok: true; data: Partial<WorkspaceData>; verifiedChecksum: boolean }
  | { ok: false; error: string }
> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'Could not parse JSON backup file.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Invalid backup format: expected JSON object.' };
  }

  const record = parsed as Record<string, unknown>;
  if (record.format === 'yankho-life-os-backup' && record.version === 2) {
    const inner = record.data;
    const sha256 = typeof record.sha256 === 'string' ? record.sha256.trim().toLowerCase() : '';
    if (!inner || typeof inner !== 'object' || Array.isArray(inner) || !(inner as Partial<WorkspaceData>).settings) {
      return { ok: false, error: 'Invalid v2 backup envelope: missing workspace settings.' };
    }
    if (!/^[0-9a-f]{64}$/.test(sha256)) {
      return { ok: false, error: 'Invalid v2 backup envelope: missing or malformed SHA-256 checksum.' };
    }
    const computed = await computeSha256Hex(JSON.stringify(inner));
    if (computed !== sha256) {
      return {
        ok: false,
        error: 'Backup checksum verification failed. File may be corrupted or modified.',
      };
    }
    return { ok: true, data: inner as Partial<WorkspaceData>, verifiedChecksum: true };
  }

  const legacy = parsed as Partial<WorkspaceData>;
  if (!legacy.settings || typeof legacy.settings !== 'object') {
    return { ok: false, error: 'Invalid backup format: missing settings object.' };
  }
  return { ok: true, data: legacy, verifiedChecksum: false };
}

const ARRAY_COLLECTION_KEYS = [
  'tasks',
  'dailyPlans',
  'goals',
  'habits',
  'habitEntries',
  'courses',
  'assessments',
  'accounts',
  'transactions',
  'budgets',
  'projects',
  'wellnessCheckins',
  'careerItems',
  'relationships',
  'knowledgeNotes',
  'experiences',
  'automationRules',
  'activities',
  'activityRevisions',
  'aiLogs',
  'auditEvents',
] as const;

interface TimestampedRecord {
  id: string;
  workspaceId?: string;
  updatedAt?: string;
  createdAt?: string;
}

function getRecordTimestamp(item: TimestampedRecord): number {
  const raw = item.updatedAt || item.createdAt || '';
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function mergeWorkspaceBackup(
  current: WorkspaceData,
  incoming: Partial<WorkspaceData>,
  mode: 'merge' | 'replace' = 'merge'
): { next: WorkspaceData; stats: { added: number; updated: number } } {
  const empty = createEmptyWorkspaceData();

  if (mode === 'replace') {
    let added = 0;
    const next: WorkspaceData = {
      ...empty,
      ...incoming,
      settings: {
        ...empty.settings,
        ...(incoming.settings ?? {}),
        enabledModules: normalizeEnabledModules(
          incoming.settings?.enabledModules ?? empty.settings.enabledModules
        ),
      },
      activityPreferences: {
        ...empty.activityPreferences,
        ...(incoming.activityPreferences ?? {}),
      },
    };
    for (const key of ARRAY_COLLECTION_KEYS) {
      const list = next[key] as unknown[];
      if (Array.isArray(list)) added += list.length;
    }
    return { next, stats: { added, updated: 0 } };
  }

  let added = 0;
  let updated = 0;

  const targetWorkspaceId =
    current.settings.workspaceId && current.settings.workspaceId !== DEFAULT_WORKSPACE_ID
      ? current.settings.workspaceId
      : incoming.settings?.workspaceId || current.settings.workspaceId || DEFAULT_WORKSPACE_ID;

  const merged: WorkspaceData = {
    ...current,
  };

  for (const key of ARRAY_COLLECTION_KEYS) {
    const currentList = (Array.isArray(current[key]) ? current[key] : []) as unknown as TimestampedRecord[];
    const incomingList = (Array.isArray(incoming[key]) ? incoming[key] : []) as unknown as TimestampedRecord[];

    const byId = new Map<string, TimestampedRecord>();
    for (const item of currentList) {
      if (item && typeof item.id === 'string') {
        byId.set(item.id, item);
      }
    }

    for (const item of incomingList) {
      if (!item || typeof item.id !== 'string') continue;
      const normalizedItem: TimestampedRecord =
        'workspaceId' in item ? { ...item, workspaceId: targetWorkspaceId } : item;
      const existing = byId.get(item.id);
      if (!existing) {
        byId.set(item.id, normalizedItem);
        added += 1;
      } else if (getRecordTimestamp(normalizedItem) > getRecordTimestamp(existing)) {
        byId.set(item.id, normalizedItem);
        updated += 1;
      }
    }

    (merged as unknown as Record<string, unknown>)[key] = Array.from(byId.values());
  }

  if (incoming.settings) {
    const currentSettingsTs = Date.parse(current.settings.updatedAt || '') || 0;
    const incomingSettingsTs = Date.parse(incoming.settings.updatedAt || '') || 0;
    const moduleUnion = normalizeEnabledModules([
      ...current.settings.enabledModules,
      ...(incoming.settings.enabledModules ?? []),
    ]);

    merged.settings =
      incomingSettingsTs > currentSettingsTs
        ? {
            ...current.settings,
            ...incoming.settings,
            workspaceId: targetWorkspaceId,
            enabledModules: moduleUnion,
          }
        : {
            ...current.settings,
            workspaceId: targetWorkspaceId,
            enabledModules: moduleUnion,
          };
  }

  return {
    next: merged,
    stats: { added, updated },
  };
}
