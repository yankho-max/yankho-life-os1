import type { SupabaseClient } from '@supabase/supabase-js';
import { detectConflict, getRetryDelayMs } from './sync.ts';
import type {
  AIExecutionLog,
  Assessment,
  AutomationRule,
  Budget,
  CareerItem,
  Course,
  CurrencyCode,
  DailyPlan,
  ExperienceItem,
  FinanceAccount,
  FinanceTransaction,
  Goal,
  Habit,
  HabitEntry,
  KnowledgeNote,
  ModuleSlug,
  Priority,
  ProjectItem,
  RelationshipContact,
  SyncConflict,
  SyncQueueItem,
  Task,
  WellnessCheckin,
  WorkspaceData,
  WorkspaceSettings,
} from '../types/os.ts';

export type SyncCollectionKey =
  | 'tasks'
  | 'dailyPlans'
  | 'goals'
  | 'habits'
  | 'habitEntries'
  | 'courses'
  | 'assessments'
  | 'accounts'
  | 'transactions'
  | 'budgets'
  | 'projects'
  | 'wellnessCheckins'
  | 'careerItems'
  | 'relationships'
  | 'knowledgeNotes'
  | 'experiences'
  | 'automationRules'
  | 'aiLogs';

export interface TableMapping<T extends Record<string, unknown> = Record<string, unknown>> {
  schema: string;
  table: string;
  primaryKey: string;
  hasDeletedAt: boolean;
  hasCreatedBy: boolean;
  hasUpdatedAt: boolean;
  toRemote: (local: T, workspaceId: string, userId: string) => Record<string, unknown>;
  fromRemote: (row: Record<string, unknown>) => T;
}

const asString = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const asNullableString = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const asNumber = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const asNullableNumber = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export const COLLECTION_MAPPINGS: Record<SyncCollectionKey, TableMapping<Record<string, unknown>>> = {
  tasks: {
    schema: 'public',
    table: 'tasks',
    primaryKey: 'id',
    hasDeletedAt: true,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      title: l.title,
      category: l.category ?? 'Personal',
      priority: l.priority ?? 'medium',
      status: l.status ?? 'todo',
      due_date: l.dueDate ?? null,
      is_daily_priority: Boolean(l.isDailyPriority),
      notes: l.notes ?? '',
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      title: asString(r.title),
      category: asString(r.category, 'Personal'),
      priority: (asString(r.priority, 'medium') as Priority),
      status: (asString(r.status, 'todo') as Task['status']),
      dueDate: asNullableString(r.due_date),
      isDailyPriority: Boolean(r.is_daily_priority),
      notes: asString(r.notes),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  dailyPlans: {
    schema: 'public',
    table: 'daily_plans',
    primaryKey: 'id',
    hasDeletedAt: false,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      plan_date: l.planDate,
      focus_theme: l.focusTheme ?? '',
      top_priorities: Array.isArray(l.topPriorities) ? l.topPriorities : [],
      reflection: l.reflection ?? '',
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      planDate: asString(r.plan_date),
      focusTheme: asString(r.focus_theme),
      topPriorities: Array.isArray(r.top_priorities) ? (r.top_priorities as string[]) : [],
      reflection: asString(r.reflection),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  goals: {
    schema: 'public',
    table: 'goals',
    primaryKey: 'id',
    hasDeletedAt: true,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      title: l.title,
      category: l.category ?? 'Personal',
      status: l.status ?? 'active',
      progress_percent: asNumber(l.progressPercent, 0),
      target_date: l.targetDate ?? null,
      description: l.description ?? '',
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      title: asString(r.title),
      category: asString(r.category, 'Personal'),
      status: asString(r.status, 'active') as Goal['status'],
      progressPercent: asNumber(r.progress_percent, 0),
      targetDate: asNullableString(r.target_date),
      description: asString(r.description),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  habits: {
    schema: 'public',
    table: 'habits',
    primaryKey: 'id',
    hasDeletedAt: false,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      name: l.name,
      category: l.category ?? 'Focus',
      cadence: l.cadence ?? 'daily',
      target_per_week: asNumber(l.targetPerWeek, 5),
      is_active: l.isActive !== false,
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      name: asString(r.name),
      category: asString(r.category, 'Focus'),
      cadence: (asString(r.cadence, 'daily') as Habit['cadence']),
      targetPerWeek: asNumber(r.target_per_week, 5),
      isActive: r.is_active !== false,
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  habitEntries: {
    schema: 'public',
    table: 'habit_entries',
    primaryKey: 'id',
    hasDeletedAt: false,
    hasCreatedBy: true,
    hasUpdatedAt: false,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      habit_id: l.habitId,
      completed_on: l.completedOn,
      created_by: uid,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      habitId: asString(r.habit_id),
      completedOn: asString(r.completed_on),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at || r.created_at),
    }),
  },
  courses: {
    schema: 'academics',
    table: 'courses',
    primaryKey: 'id',
    hasDeletedAt: true,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      code: l.code,
      title: l.title,
      term: l.term ?? 'Current Term',
      credits: asNumber(l.credits, 3),
      instructor: l.instructor ?? '',
      target_grade: asNumber(l.targetGrade, 85),
      current_score: asNullableNumber(l.currentScore),
      status: l.status ?? 'active',
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      code: asString(r.code),
      title: asString(r.title),
      term: asString(r.term, 'Current Term'),
      credits: asNumber(r.credits, 3),
      instructor: asString(r.instructor),
      targetGrade: asNumber(r.target_grade, 85),
      currentScore: asNullableNumber(r.current_score),
      status: asString(r.status, 'active') as Course['status'],
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  assessments: {
    schema: 'academics',
    table: 'assessments',
    primaryKey: 'id',
    hasDeletedAt: true,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      course_id: l.courseId,
      title: l.title,
      kind: l.kind ?? 'assignment',
      due_date: l.dueDate ?? null,
      weight_percent: asNumber(l.weightPercent, 0),
      score: asNullableNumber(l.score),
      status: l.status ?? 'pending',
      notes: l.notes ?? '',
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      courseId: asString(r.course_id),
      title: asString(r.title),
      kind: asString(r.kind, 'assignment') as Assessment['kind'],
      dueDate: asNullableString(r.due_date),
      weightPercent: asNumber(r.weight_percent, 0),
      score: asNullableNumber(r.score),
      status: asString(r.status, 'pending') as Assessment['status'],
      notes: asString(r.notes),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  accounts: {
    schema: 'finance',
    table: 'accounts',
    primaryKey: 'id',
    hasDeletedAt: false,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      name: l.name,
      account_type: l.accountType ?? 'checking',
      currency: l.currency ?? 'USD',
      opening_balance_minor: Math.round(asNumber(l.openingBalanceMinor, 0)),
      institution: l.institution ?? '',
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      name: asString(r.name),
      accountType: asString(r.account_type, 'checking') as FinanceAccount['accountType'],
      currency: asString(r.currency, 'USD') as CurrencyCode,
      openingBalanceMinor: Math.round(asNumber(r.opening_balance_minor, 0)),
      institution: asString(r.institution),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  transactions: {
    schema: 'finance',
    table: 'transactions',
    primaryKey: 'id',
    hasDeletedAt: true,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      account_id: l.accountId ?? null,
      tx_type: l.txType,
      category: l.category,
      description: l.description,
      amount_minor: Math.round(asNumber(l.amountMinor, 0)),
      currency: l.currency ?? 'USD',
      occurred_on: l.occurredOn,
      notes: l.notes ?? '',
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      accountId: asNullableString(r.account_id),
      txType: asString(r.tx_type, 'expense') as FinanceTransaction['txType'],
      category: asString(r.category),
      description: asString(r.description),
      amountMinor: Math.round(asNumber(r.amount_minor, 0)),
      currency: asString(r.currency, 'USD') as CurrencyCode,
      occurredOn: asString(r.occurred_on),
      notes: asString(r.notes),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  budgets: {
    schema: 'finance',
    table: 'budgets',
    primaryKey: 'id',
    hasDeletedAt: false,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      category: l.category,
      period_month: l.periodMonth,
      limit_minor: Math.round(asNumber(l.limitMinor, 0)),
      currency: l.currency ?? 'USD',
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      category: asString(r.category),
      periodMonth: asString(r.period_month),
      limitMinor: Math.round(asNumber(r.limit_minor, 0)),
      currency: asString(r.currency, 'USD') as CurrencyCode,
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  projects: {
    schema: 'projects',
    table: 'items',
    primaryKey: 'id',
    hasDeletedAt: true,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      name: l.name,
      domain: l.domain ?? 'personal',
      status: l.status ?? 'planning',
      priority: l.priority ?? 'medium',
      progress_percent: Math.round(asNumber(l.progressPercent, 0)),
      budget_minor: Math.round(asNumber(l.budgetMinor, 0)),
      currency: l.currency ?? 'USD',
      target_date: l.targetDate ?? null,
      summary: l.summary ?? '',
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      name: asString(r.name),
      domain: asString(r.domain, 'personal') as ProjectItem['domain'],
      status: asString(r.status, 'planning') as ProjectItem['status'],
      priority: asString(r.priority, 'medium') as Priority,
      progressPercent: Math.round(asNumber(r.progress_percent, 0)),
      budgetMinor: Math.round(asNumber(r.budget_minor, 0)),
      currency: asString(r.currency, 'USD') as CurrencyCode,
      targetDate: asNullableString(r.target_date),
      summary: asString(r.summary),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  wellnessCheckins: {
    schema: 'wellness',
    table: 'checkins',
    primaryKey: 'id',
    hasDeletedAt: false,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      logged_on: l.loggedOn,
      sleep_hours: asNumber(l.sleepHours, 0),
      mood: Math.round(asNumber(l.mood, 3)),
      energy: Math.round(asNumber(l.energy, 3)),
      movement_minutes: Math.round(asNumber(l.movementMinutes, 0)),
      hydration_liters: asNumber(l.hydrationLiters, 0),
      notes: l.notes ?? '',
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      loggedOn: asString(r.logged_on),
      sleepHours: asNumber(r.sleep_hours, 0),
      mood: Math.round(asNumber(r.mood, 3)),
      energy: Math.round(asNumber(r.energy, 3)),
      movementMinutes: Math.round(asNumber(r.movement_minutes, 0)),
      hydrationLiters: asNumber(r.hydration_liters, 0),
      notes: asString(r.notes),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  careerItems: {
    schema: 'life',
    table: 'career_items',
    primaryKey: 'id',
    hasDeletedAt: false,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      kind: l.kind ?? 'opportunity',
      title: l.title,
      organization: l.organization ?? '',
      status: l.status ?? 'tracking',
      target_date: l.targetDate ?? null,
      notes: l.notes ?? '',
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      kind: asString(r.kind, 'opportunity') as CareerItem['kind'],
      title: asString(r.title),
      organization: asString(r.organization),
      status: asString(r.status, 'tracking') as CareerItem['status'],
      targetDate: asNullableString(r.target_date),
      notes: asString(r.notes),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  relationships: {
    schema: 'life',
    table: 'relationships',
    primaryKey: 'id',
    hasDeletedAt: false,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      name: l.name,
      circle: l.circle ?? 'friend',
      cadence_days: Math.round(asNumber(l.cadenceDays, 30)),
      last_contacted_on: l.lastContactedOn ?? null,
      contact_hint: l.contactHint ?? '',
      notes: l.notes ?? '',
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      name: asString(r.name),
      circle: asString(r.circle, 'friend') as RelationshipContact['circle'],
      cadenceDays: Math.round(asNumber(r.cadence_days, 30)),
      lastContactedOn: asNullableString(r.last_contacted_on),
      contactHint: asString(r.contact_hint),
      notes: asString(r.notes),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  knowledgeNotes: {
    schema: 'knowledge',
    table: 'notes',
    primaryKey: 'id',
    hasDeletedAt: true,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      title: l.title,
      kind: l.kind ?? 'note',
      tags: Array.isArray(l.tags) ? l.tags : [],
      source_url: l.sourceUrl ?? '',
      content: l.content ?? '',
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      title: asString(r.title),
      kind: asString(r.kind, 'note') as KnowledgeNote['kind'],
      tags: Array.isArray(r.tags) ? (r.tags as string[]) : [],
      sourceUrl: asString(r.source_url),
      content: asString(r.content),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  experiences: {
    schema: 'life',
    table: 'experiences',
    primaryKey: 'id',
    hasDeletedAt: false,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      title: l.title,
      category: l.category ?? 'milestone',
      occurred_on: l.occurredOn,
      location: l.location ?? '',
      rating: asNullableNumber(l.rating),
      notes: l.notes ?? '',
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      title: asString(r.title),
      category: asString(r.category, 'milestone') as ExperienceItem['category'],
      occurredOn: asString(r.occurred_on),
      location: asString(r.location),
      rating: asNullableNumber(r.rating),
      notes: asString(r.notes),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  automationRules: {
    schema: 'automation',
    table: 'rules',
    primaryKey: 'id',
    hasDeletedAt: false,
    hasCreatedBy: true,
    hasUpdatedAt: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      name: l.name,
      trigger_event: l.triggerEvent,
      action_summary: l.actionSummary,
      is_enabled: l.isEnabled !== false,
      last_run_at: l.lastRunAt ?? null,
      created_by: uid,
      updated_at: l.updatedAt,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      name: asString(r.name),
      triggerEvent: asString(r.trigger_event),
      actionSummary: asString(r.action_summary),
      isEnabled: r.is_enabled !== false,
      lastRunAt: asNullableString(r.last_run_at),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  aiLogs: {
    schema: 'intelligence',
    table: 'execution_logs',
    primaryKey: 'id',
    hasDeletedAt: false,
    hasCreatedBy: false,
    hasUpdatedAt: false,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      user_id: uid,
      agent_role: l.agentRole,
      provider: l.provider,
      model: l.model,
      prompt_summary: l.promptSummary,
      tool_calls: Array.isArray(l.toolNames) ? l.toolNames : [],
      status: l.status,
      error_message: l.errorMessage ?? null,
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      agentRole: asString(r.agent_role),
      provider: asString(r.provider),
      model: asString(r.model),
      promptSummary: asString(r.prompt_summary),
      toolNames: Array.isArray(r.tool_calls) ? (r.tool_calls as string[]) : [],
      status: asString(r.status, 'completed') as AIExecutionLog['status'],
      errorMessage: asNullableString(r.error_message) ?? undefined,
      createdAt: asString(r.created_at),
      updatedAt: asString(r.created_at),
    }),
  },
};

export const ALL_SYNC_COLLECTIONS = Object.keys(COLLECTION_MAPPINGS) as SyncCollectionKey[];

export interface WorkspaceMembership {
  workspaceId: string;
  role: string;
}

/**
 * Resolves the authenticated user's real workspace from public.workspace_members.
 * Never trusts auth.jwt() user_metadata.
 */
export async function resolveUserWorkspace(
  client: SupabaseClient,
  userId: string
): Promise<{ membership: WorkspaceMembership | null; error: string | null }> {
  const { data, error } = await client
    .from('workspace_members')
    .select('workspace_id, role')
    .eq('user_id', userId)
    .order('workspace_id', { ascending: true })
    .limit(1);

  if (error) {
    return { membership: null, error: error.message };
  }
  const row = Array.isArray(data) ? data[0] : null;
  if (!row || typeof row.workspace_id !== 'string') {
    return { membership: null, error: 'No workspace membership found for this user.' };
  }
  return {
    membership: {
      workspaceId: row.workspace_id,
      role: typeof row.role === 'string' ? row.role : 'member',
    },
    error: null,
  };
}

function getTable(client: SupabaseClient, schema: string, table: string) {
  return schema === 'public' ? client.from(table) : client.schema(schema).from(table);
}

export interface PushBatchResult {
  nextQueue: SyncQueueItem[];
  newConflicts: SyncConflict[];
  syncedCount: number;
  failedCount: number;
  conflictCount: number;
  errors: string[];
}

export const MAX_SYNC_ATTEMPTS = 5;

function isSettingsTable(table: string): boolean {
  return table === 'workspace_settings' || table === 'settings';
}

export async function pushSyncQueue(params: {
  client: SupabaseClient;
  workspaceId: string;
  userId: string;
  queue: SyncQueueItem[];
  now?: Date;
}): Promise<PushBatchResult> {
  const { client, workspaceId, userId, queue } = params;
  const nowMs = (params.now ?? new Date()).getTime();

  const nextQueue: SyncQueueItem[] = [];
  const newConflicts: SyncConflict[] = [];
  const errors: string[] = [];
  let syncedCount = 0;
  let failedCount = 0;
  let conflictCount = 0;

  for (const item of queue) {
    if (item.status === 'synced') {
      continue;
    }

    // Handle workspace settings sync separately (keyed by workspace_id)
    if (isSettingsTable(item.table)) {
      const settings = item.payload as WorkspaceSettings;
      const { error } = await getTable(client, 'core', 'workspace_settings').upsert(
        {
          workspace_id: workspaceId,
          workspace_name: settings.workspaceName,
          default_currency: settings.defaultCurrency,
          theme_preference: settings.theme,
          owner_display_name: settings.ownerDisplayName,
          enabled_modules: settings.enabledModules,
          updated_at: item.localUpdatedAt,
        },
        { onConflict: 'workspace_id' }
      );
      if (error) {
        failedCount += 1;
        errors.push(`workspace_settings: ${error.message}`);
        nextQueue.push({
          ...item,
          attempts: item.attempts + 1,
          status: item.attempts + 1 >= MAX_SYNC_ATTEMPTS ? 'failed' : 'retrying',
          lastError: error.message,
        });
      } else {
        syncedCount += 1;
        nextQueue.push({ ...item, status: 'synced', lastError: null });
      }
      continue;
    }

    const mapping = COLLECTION_MAPPINGS[item.table as SyncCollectionKey];
    if (!mapping) {
      failedCount += 1;
      const msg = `No Supabase mapping defined for collection "${item.table}"`;
      errors.push(msg);
      nextQueue.push({ ...item, status: 'failed', lastError: msg, attempts: item.attempts + 1 });
      continue;
    }

    // 1. Check idempotency key so retried mutations do not double-apply
    const idemCheck = await getTable(client, 'core', 'idempotency_keys')
      .select('key')
      .eq('workspace_id', workspaceId)
      .eq('key', item.idempotencyKey)
      .limit(1);

    if (!idemCheck.error && Array.isArray(idemCheck.data) && idemCheck.data.length > 0) {
      syncedCount += 1;
      nextQueue.push({ ...item, status: 'synced', lastError: null });
      continue;
    }

    // 2. Execute delete or upsert with optimistic conflict detection
    if (item.operation === 'delete') {
      const target = getTable(client, mapping.schema, mapping.table);
      const { error } = mapping.hasDeletedAt
        ? await target
            .update({ deleted_at: new Date(nowMs).toISOString() })
            .eq('id', item.entityId)
            .eq('workspace_id', workspaceId)
        : await target.delete().eq('id', item.entityId).eq('workspace_id', workspaceId);

      if (error) {
        failedCount += 1;
        const attempts = item.attempts + 1;
        errors.push(`${mapping.schema}.${mapping.table} delete: ${error.message}`);
        nextQueue.push({
          ...item,
          attempts,
          status: attempts >= MAX_SYNC_ATTEMPTS ? 'failed' : 'retrying',
          lastError: `${error.message} (next retry in ${Math.round(getRetryDelayMs(attempts) / 1000)}s)`,
        });
        continue;
      }
    } else {
      // Optimistic conflict check against remote updated_at
      if (mapping.hasUpdatedAt) {
        const existingRes = await getTable(client, mapping.schema, mapping.table)
          .select('*')
          .eq('id', item.entityId)
          .eq('workspace_id', workspaceId)
          .limit(1);

        if (!existingRes.error && Array.isArray(existingRes.data) && existingRes.data.length > 0) {
          const remoteRow = existingRes.data[0] as Record<string, unknown>;
          const localRec = item.payload as Record<string, unknown>;
          const conflict = detectConflict(
            item.table,
            item.entityId,
            { ...localRec, updatedAt: item.localUpdatedAt },
            mapping.fromRemote(remoteRow)
          );
          if (conflict) {
            conflictCount += 1;
            newConflicts.push(conflict);
            nextQueue.push({
              ...item,
              status: 'failed',
              lastError: 'Conflict detected: remote version is newer than local change.',
            });
            continue;
          }
        }
      }

      const remotePayload = mapping.toRemote(
        item.payload as Record<string, unknown>,
        workspaceId,
        userId
      );
      const { error } = await getTable(client, mapping.schema, mapping.table).upsert(remotePayload, {
        onConflict: mapping.primaryKey,
      });

      if (error) {
        failedCount += 1;
        const attempts = item.attempts + 1;
        errors.push(`${mapping.schema}.${mapping.table} upsert: ${error.message}`);
        nextQueue.push({
          ...item,
          attempts,
          status: attempts >= MAX_SYNC_ATTEMPTS ? 'failed' : 'retrying',
          lastError: `${error.message} (next retry in ${Math.round(getRetryDelayMs(attempts) / 1000)}s)`,
        });
        continue;
      }
    }

    // 3. Record idempotency key (unique violation 23505 means already recorded)
    const idemInsert = await getTable(client, 'core', 'idempotency_keys').insert({
      workspace_id: workspaceId,
      key: item.idempotencyKey,
      operation: item.operation,
      entity_table: `${mapping.schema}.${mapping.table}`,
      entity_id: /^[0-9a-f-]{36}$/i.test(item.entityId) ? item.entityId : null,
      response_status: 200,
      created_by: userId,
    });
    if (idemInsert.error && idemInsert.error.code !== '23505') {
      errors.push(`idempotency_keys warning: ${idemInsert.error.message}`);
    }

    syncedCount += 1;
    nextQueue.push({ ...item, status: 'synced', lastError: null });
  }

  return {
    nextQueue: nextQueue.filter((i) => i.status !== 'synced'),
    newConflicts,
    syncedCount,
    failedCount,
    conflictCount,
    errors,
  };
}

export interface PullWorkspaceResult {
  merged: WorkspaceData;
  conflicts: SyncConflict[];
  errors: string[];
  loadedTables: string[];
}

export async function pullAuthenticatedWorkspace(params: {
  client: SupabaseClient;
  workspaceId: string;
  localData: WorkspaceData;
  pendingQueue: SyncQueueItem[];
}): Promise<PullWorkspaceResult> {
  const { client, workspaceId, localData, pendingQueue } = params;
  const errors: string[] = [];
  const loadedTables: string[] = [];
  const conflicts: SyncConflict[] = [];
  const next: WorkspaceData = {
    ...localData,
    settings: { ...localData.settings, workspaceId },
  };

  // Load workspace settings if available
  const settingsRes = await getTable(client, 'core', 'workspace_settings')
    .select('*')
    .eq('workspace_id', workspaceId)
    .limit(1);

  if (settingsRes.error) {
    errors.push(`core.workspace_settings: ${settingsRes.error.message}`);
  } else {
    loadedTables.push('core.workspace_settings');
    const row = Array.isArray(settingsRes.data) ? (settingsRes.data[0] as Record<string, unknown> | undefined) : undefined;
    if (row) {
      next.settings = {
        ...next.settings,
        workspaceId,
        workspaceName: asString(row.workspace_name, next.settings.workspaceName),
        ownerDisplayName: asString(row.owner_display_name, next.settings.ownerDisplayName),
        defaultCurrency: asString(row.default_currency, next.settings.defaultCurrency) as CurrencyCode,
        theme: row.theme_preference === 'light' ? 'light' : 'dark',
        enabledModules: Array.isArray(row.enabled_modules)
          ? (row.enabled_modules as ModuleSlug[])
          : next.settings.enabledModules,
        updatedAt: asString(row.updated_at, next.settings.updatedAt),
      };
    }
  }

  // Pull every mapped collection scoped to workspace_id
  for (const key of ALL_SYNC_COLLECTIONS) {
    const mapping = COLLECTION_MAPPINGS[key];
    let query = getTable(client, mapping.schema, mapping.table)
      .select('*')
      .eq('workspace_id', workspaceId);

    if (mapping.hasDeletedAt) {
      query = query.is('deleted_at', null);
    }

    const res = await query;
    if (res.error) {
      errors.push(`${mapping.schema}.${mapping.table}: ${res.error.message}`);
      continue;
    }

    loadedTables.push(`${mapping.schema}.${mapping.table}`);
    const remoteRows = (Array.isArray(res.data) ? res.data : []).map((r) =>
      mapping.fromRemote(r as Record<string, unknown>)
    );

    const pendingForCollection = pendingQueue.filter((q) => q.table === key && q.status !== 'synced');
    const pendingDeletes = new Set(
      pendingForCollection.filter((q) => q.operation === 'delete').map((q) => q.entityId)
    );
    const pendingUpserts = new Map(
      pendingForCollection
        .filter((q) => q.operation === 'upsert')
        .map((q) => [q.entityId, q])
    );

    const mergedMap = new Map<string, Record<string, unknown>>();
    for (const remote of remoteRows) {
      const id = asString(remote.id);
      if (pendingDeletes.has(id)) continue;
      const pendingUpsert = pendingUpserts.get(id);
      if (pendingUpsert) {
        const localRec = pendingUpsert.payload as Record<string, unknown>;
        const conflict = detectConflict(key, id, { ...localRec, updatedAt: pendingUpsert.localUpdatedAt }, remote);
        if (conflict) {
          conflicts.push(conflict);
          mergedMap.set(id, localRec);
        } else {
          mergedMap.set(id, localRec);
        }
        pendingUpserts.delete(id);
      } else {
        mergedMap.set(id, remote);
      }
    }

    // Preserve brand-new locally queued rows not yet uploaded
    for (const [id, q] of pendingUpserts.entries()) {
      mergedMap.set(id, q.payload as Record<string, unknown>);
    }

    (next as unknown as Record<string, unknown>)[key] = Array.from(mergedMap.values());
  }

  return {
    merged: next,
    conflicts,
    errors,
    loadedTables,
  };
}
