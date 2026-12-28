import type { SupabaseClient } from '@supabase/supabase-js';
import {
  MODULE_REGISTRY,
  normalizeEnabledModules,
  type ModuleDefinition,
} from './modules.ts';
import { detectConflict, getRetryDelayMs } from './sync.ts';
import type {
  ActivityCaptureMethod,
  ActivityMetadata,
  ActivityPreferences,
  ActivityRecord,
  ActivityRevision,
  ActivitySourceClass,
  ActivityStatus,
  ActivityType,
  AIExecutionLog,
  Assessment,
  CareerItem,
  Course,
  CurrencyCode,
  ExperienceItem,
  FinanceAccount,
  FinanceTransaction,
  Goal,
  Habit,
  KnowledgeNote,
  ModuleSlug,
  Priority,
  ProjectItem,
  RelationshipContact,
  SyncConflict,
  SyncQueueItem,
  Task,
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
  | 'activities'
  | 'activityRevisions'
  | 'aiLogs';

export interface TableMapping<T extends Record<string, unknown> = Record<string, unknown>> {
  schema: string;
  table: string;
  primaryKey: string;
  /** Exact column name storing acting user UUID on insert, or null if absent. */
  actorColumn: string | null;
  /** When set, enforces strict per-user ownership filter (user_id / edited_by) alongside RLS. */
  ownerColumn?: string;
  hasDeletedAt: boolean;
  hasUpdatedAt: boolean;
  /** True for append-only tables (SELECT + INSERT only; no UPDATE/DELETE RLS grant). */
  isAppendOnly: boolean;
  /** Optional composite natural unique key columns (remote snake_case) checked before insert to avoid 23505 conflicts. */
  naturalKey?: readonly string[];
  toRemote: (local: T, workspaceId: string, userId: string) => Record<string, unknown>;
  fromRemote: (row: Record<string, unknown>) => T;
}

/**
 * Authoritative live/migration column inventory used by automated contract tests.
 * - public.* columns match verified live migrations 0001 and 0002.
 * - Custom schema tables match migrations 0003–0005.
 */
export const TABLE_COLUMN_CONTRACTS: Record<string, readonly string[]> = {
  // Verified live tables (0001_life_os_core_foundation / 0002_core_indexes_and_policy_hardening)
  'public.workspace_members': ['workspace_id', 'user_id', 'role'],
  'public.tasks': [
    'id', 'workspace_id', 'title', 'description', 'status', 'priority',
    'due_at', 'completed_at', 'created_by', 'assigned_to', 'source',
    'metadata', 'created_at', 'updated_at',
  ],
  'public.daily_plans': [
    'id', 'workspace_id', 'plan_date', 'theme', 'priorities', 'schedule',
    'reflection', 'energy_level', 'created_by', 'created_at', 'updated_at',
  ],
  'public.goals': [
    'id', 'workspace_id', 'title', 'description', 'status', 'category',
    'target_value', 'current_value', 'unit', 'start_date', 'target_date',
    'created_by', 'metadata', 'created_at', 'updated_at',
  ],
  'public.habits': [
    'id', 'workspace_id', 'name', 'description', 'cadence', 'target_per_period',
    'is_active', 'start_date', 'end_date', 'created_by', 'metadata',
    'created_at', 'updated_at',
  ],
  'public.habit_entries': [
    'id', 'workspace_id', 'habit_id', 'entry_date', 'completed_count',
    'note', 'recorded_by', 'created_at',
  ],
  // Migration 0003–0006 tables
  'core.module_catalog': [
    'slug', 'name', 'description', 'category', 'sort_order', 'is_core',
  ],
  'core.workspace_settings': [
    'workspace_id', 'workspace_name', 'default_currency', 'timezone',
    'theme_preference', 'owner_display_name', 'enabled_modules', 'updated_at',
  ],
  'core.idempotency_keys': [
    'id', 'workspace_id', 'key', 'operation', 'entity_table', 'entity_id',
    'response_status', 'created_by', 'created_at',
  ],
  'academics.courses': [
    'id', 'workspace_id', 'code', 'title', 'term', 'credits', 'instructor',
    'target_grade', 'current_score', 'status', 'created_by', 'created_at',
    'updated_at', 'deleted_at',
  ],
  'academics.assessments': [
    'id', 'workspace_id', 'course_id', 'title', 'kind', 'due_date',
    'weight_percent', 'score', 'status', 'notes', 'created_by', 'created_at',
    'updated_at', 'deleted_at',
  ],
  'finance.accounts': [
    'id', 'workspace_id', 'name', 'account_type', 'currency',
    'opening_balance_minor', 'institution', 'is_archived', 'created_by',
    'created_at', 'updated_at',
  ],
  'finance.transactions': [
    'id', 'workspace_id', 'account_id', 'tx_type', 'category', 'description',
    'amount_minor', 'currency', 'occurred_on', 'notes', 'created_by',
    'created_at', 'updated_at', 'deleted_at',
  ],
  'finance.budgets': [
    'id', 'workspace_id', 'category', 'period_month', 'limit_minor',
    'currency', 'created_by', 'created_at', 'updated_at',
  ],
  'projects.items': [
    'id', 'workspace_id', 'name', 'domain', 'status', 'priority',
    'progress_percent', 'budget_minor', 'currency', 'target_date', 'summary',
    'created_by', 'created_at', 'updated_at', 'deleted_at',
  ],
  'wellness.checkins': [
    'id', 'workspace_id', 'logged_on', 'sleep_hours', 'mood', 'energy',
    'movement_minutes', 'hydration_liters', 'notes', 'created_by',
    'created_at', 'updated_at',
  ],
  'life.career_items': [
    'id', 'workspace_id', 'kind', 'title', 'organization', 'status',
    'target_date', 'notes', 'created_by', 'created_at', 'updated_at',
  ],
  'life.relationships': [
    'id', 'workspace_id', 'name', 'circle', 'cadence_days', 'last_contacted_on',
    'contact_hint', 'notes', 'created_by', 'created_at', 'updated_at',
  ],
  'life.experiences': [
    'id', 'workspace_id', 'title', 'category', 'occurred_on', 'location',
    'rating', 'notes', 'created_by', 'created_at', 'updated_at',
  ],
  'knowledge.notes': [
    'id', 'workspace_id', 'title', 'kind', 'tags', 'source_url', 'content',
    'created_by', 'created_at', 'updated_at', 'deleted_at',
  ],
  'automation.rules': [
    'id', 'workspace_id', 'name', 'trigger_event', 'action_summary',
    'is_enabled', 'last_run_at', 'created_by', 'created_at', 'updated_at',
  ],
  'intelligence.execution_logs': [
    'id', 'workspace_id', 'user_id', 'agent_role', 'provider', 'model',
    'prompt_summary', 'tool_calls', 'status', 'error_message', 'created_at',
  ],
  // Migration 0009 tables (pending live apply)
  'activity.records': [
    'id', 'workspace_id', 'user_id', 'activity_type', 'title',
    'context_module', 'context_ref_id', 'started_at', 'ended_at',
    'duration_seconds', 'status', 'capture_method', 'source_class',
    'quality_rating', 'notes', 'original_started_at', 'original_ended_at',
    'metadata', 'version', 'created_at', 'updated_at', 'deleted_at',
  ],
  'activity.revisions': [
    'id', 'workspace_id', 'activity_id', 'edited_by', 'reason',
    'previous_snapshot', 'next_snapshot', 'created_at',
  ],
  'activity.preferences': [
    'workspace_id', 'user_id', 'timezone', 'sleep_target_minutes',
    'study_daily_target_minutes', 'pomodoro_work_minutes',
    'pomodoro_break_minutes', 'pomodoro_long_break_minutes',
    'prevent_duplicate_active', 'alerts_enabled', 'sound_enabled', 'updated_at',
  ],
};

const asString = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const asNullableString = (v: unknown): string | null =>
  typeof v === 'string' && v.length > 0 ? v : null;
const asNumber = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const asNullableNumber = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function dateToTimestamptz(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T23:59:59.000Z`;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function timestamptzToDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

export const COLLECTION_MAPPINGS: Record<SyncCollectionKey, TableMapping<Record<string, unknown>>> = {
  // ── Verified live tables (0001 / 0002) ─────────────────────────────────────
  tasks: {
    schema: 'public',
    table: 'tasks',
    primaryKey: 'id',
    actorColumn: 'created_by',
    hasDeletedAt: false,
    hasUpdatedAt: true,
    isAppendOnly: false,
    toRemote: (l, ws, uid) => {
      const existingMeta = asRecord(l.metadata);
      const status = asString(l.status, 'todo');
      const localPriority = asString(l.priority, 'medium');
      // Live public.tasks CHECK constraint allows ('low','medium','high','urgent').
      const remotePriority = localPriority === 'critical' ? 'urgent' : localPriority;
      const row: Record<string, unknown> = {
        id: l.id,
        workspace_id: ws,
        title: l.title,
        description: asString(l.notes),
        status,
        priority: remotePriority,
        due_at: dateToTimestamptz(l.dueDate),
        completed_at:
          status === 'done'
            ? asNullableString(l.completedAt) ?? asNullableString(l.updatedAt) ?? new Date().toISOString()
            : null,
        created_by: uid,
        source: asNullableString(l.source) ?? 'app',
        metadata: {
          ...existingMeta,
          category: asString(l.category, 'Personal'),
          isDailyPriority: Boolean(l.isDailyPriority),
        },
        updated_at: l.updatedAt,
      };
      if (l.assignedTo !== undefined) {
        row.assigned_to = asNullableString(l.assignedTo);
      }
      return row;
    },
    fromRemote: (r) => {
      const meta = asRecord(r.metadata);
      const rawPriority = asString(r.priority, 'medium');
      const priority: Priority = rawPriority === 'urgent' ? 'critical' : (rawPriority as Priority);
      return {
        id: asString(r.id),
        workspaceId: asString(r.workspace_id),
        title: asString(r.title),
        category: asString(meta.category, 'Personal'),
        priority,
        status: asString(r.status, 'todo') as Task['status'],
        dueDate: timestamptzToDate(r.due_at),
        isDailyPriority: Boolean(meta.isDailyPriority),
        notes: asString(r.description),
        completedAt: asNullableString(r.completed_at),
        assignedTo: asNullableString(r.assigned_to),
        source: asNullableString(r.source),
        metadata: meta,
        createdAt: asString(r.created_at),
        updatedAt: asString(r.updated_at),
      };
    },
  },
  dailyPlans: {
    schema: 'public',
    table: 'daily_plans',
    primaryKey: 'id',
    actorColumn: 'created_by',
    hasDeletedAt: false,
    hasUpdatedAt: true,
    isAppendOnly: false,
    naturalKey: ['workspace_id', 'plan_date'],
    toRemote: (l, ws, uid) => {
      const row: Record<string, unknown> = {
        id: l.id,
        workspace_id: ws,
        plan_date: l.planDate,
        theme: asString(l.focusTheme),
        priorities: Array.isArray(l.topPriorities) ? l.topPriorities : [],
        reflection: asString(l.reflection),
        created_by: uid,
        updated_at: l.updatedAt,
      };
      if (l.schedule !== undefined) row.schedule = l.schedule;
      if (l.energyLevel !== undefined) row.energy_level = asNullableNumber(l.energyLevel);
      return row;
    },
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      planDate: asString(r.plan_date),
      focusTheme: asString(r.theme),
      topPriorities: Array.isArray(r.priorities) ? (r.priorities as string[]) : [],
      reflection: asString(r.reflection),
      schedule: r.schedule,
      energyLevel: asNullableNumber(r.energy_level),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  goals: {
    schema: 'public',
    table: 'goals',
    primaryKey: 'id',
    actorColumn: 'created_by',
    hasDeletedAt: false,
    hasUpdatedAt: true,
    isAppendOnly: false,
    toRemote: (l, ws, uid) => {
      const existingMeta = asRecord(l.metadata);
      const pct = clampPercent(asNumber(l.progressPercent, 0));
      const existingTarget = asNullableNumber(l.targetValue);
      const targetValue = existingTarget !== null && existingTarget > 0 ? existingTarget : 100;
      const unit = asNullableString(l.unit) ?? 'percent';
      const currentValue =
        targetValue === 100 && unit === 'percent'
          ? pct
          : Number(((pct / 100) * targetValue).toFixed(2));

      // Live public.goals CHECK constraint allows ('draft','active','paused','completed','abandoned').
      const localStatus = asString(l.status, 'active');
      const remoteStatus =
        localStatus === 'archived'
          ? 'abandoned'
          : localStatus === 'paused' && existingMeta.remoteStatus === 'draft'
            ? 'draft'
            : localStatus;

      const row: Record<string, unknown> = {
        id: l.id,
        workspace_id: ws,
        title: l.title,
        description: asString(l.description),
        status: remoteStatus,
        category: asString(l.category, 'Personal'),
        target_value: targetValue,
        current_value: currentValue,
        unit,
        target_date: asNullableString(l.targetDate),
        created_by: uid,
        metadata: {
          ...existingMeta,
          progressPercent: pct,
          remoteStatus,
        },
        updated_at: l.updatedAt,
      };
      if (l.startDate !== undefined) row.start_date = asNullableString(l.startDate);
      return row;
    },
    fromRemote: (r) => {
      const meta = asRecord(r.metadata);
      const targetValue = asNullableNumber(r.target_value);
      const currentValue = asNullableNumber(r.current_value);
      let progressPercent = 0;
      if (targetValue !== null && targetValue > 0 && currentValue !== null) {
        progressPercent = clampPercent((currentValue / targetValue) * 100);
      } else if (Number.isFinite(Number(meta.progressPercent))) {
        progressPercent = clampPercent(Number(meta.progressPercent));
      }
      const rawStatus = asString(r.status, 'active');
      const status: Goal['status'] =
        rawStatus === 'abandoned'
          ? 'archived'
          : rawStatus === 'draft'
            ? 'paused'
            : (rawStatus as Goal['status']);
      return {
        id: asString(r.id),
        workspaceId: asString(r.workspace_id),
        title: asString(r.title),
        category: asString(r.category, 'Personal'),
        status,
        progressPercent,
        targetDate: asNullableString(r.target_date),
        description: asString(r.description),
        targetValue,
        currentValue,
        unit: asNullableString(r.unit),
        startDate: asNullableString(r.start_date),
        metadata: { ...meta, remoteStatus: rawStatus },
        createdAt: asString(r.created_at),
        updatedAt: asString(r.updated_at),
      };
    },
  },
  habits: {
    schema: 'public',
    table: 'habits',
    primaryKey: 'id',
    actorColumn: 'created_by',
    hasDeletedAt: false,
    hasUpdatedAt: true,
    isAppendOnly: false,
    toRemote: (l, ws, uid) => {
      const existingMeta = asRecord(l.metadata);
      const row: Record<string, unknown> = {
        id: l.id,
        workspace_id: ws,
        name: l.name,
        cadence: asString(l.cadence, 'daily'),
        target_per_period: Math.max(1, Math.round(asNumber(l.targetPerWeek, 5))),
        is_active: l.isActive !== false,
        created_by: uid,
        metadata: {
          ...existingMeta,
          category: asString(l.category, 'Focus'),
        },
        updated_at: l.updatedAt,
      };
      if (l.description !== undefined) row.description = asString(l.description);
      if (l.startDate !== undefined) row.start_date = asNullableString(l.startDate);
      if (l.endDate !== undefined) row.end_date = asNullableString(l.endDate);
      return row;
    },
    fromRemote: (r) => {
      const meta = asRecord(r.metadata);
      return {
        id: asString(r.id),
        workspaceId: asString(r.workspace_id),
        name: asString(r.name),
        category: asString(meta.category, 'Focus'),
        cadence: asString(r.cadence, 'daily') as Habit['cadence'],
        targetPerWeek: Math.max(1, Math.round(asNumber(r.target_per_period, 5))),
        isActive: r.is_active !== false,
        description: asString(r.description),
        startDate: asNullableString(r.start_date),
        endDate: asNullableString(r.end_date),
        metadata: meta,
        createdAt: asString(r.created_at),
        updatedAt: asString(r.updated_at),
      };
    },
  },
  habitEntries: {
    schema: 'public',
    table: 'habit_entries',
    primaryKey: 'id',
    actorColumn: 'recorded_by',
    hasDeletedAt: false,
    hasUpdatedAt: false,
    isAppendOnly: false,
    naturalKey: ['habit_id', 'entry_date'],
    toRemote: (l, ws, uid) => {
      const row: Record<string, unknown> = {
        id: l.id,
        workspace_id: ws,
        habit_id: l.habitId,
        entry_date: l.completedOn,
        completed_count: Math.max(1, Math.round(asNumber(l.completedCount, 1))),
        recorded_by: asNullableString(l.recordedBy) ?? uid,
      };
      if (l.note !== undefined) row.note = asString(l.note);
      return row;
    },
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      habitId: asString(r.habit_id),
      completedOn: asString(r.entry_date),
      completedCount: Math.max(1, Math.round(asNumber(r.completed_count, 1))),
      note: asString(r.note),
      recordedBy: asNullableString(r.recorded_by),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.created_at),
    }),
  },

  // ── Migration 0003–0005 domain tables ──────────────────────────────────────
  courses: {
    schema: 'academics',
    table: 'courses',
    primaryKey: 'id',
    actorColumn: 'created_by',
    hasDeletedAt: true,
    hasUpdatedAt: true,
    isAppendOnly: false,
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
    actorColumn: 'created_by',
    hasDeletedAt: true,
    hasUpdatedAt: true,
    isAppendOnly: false,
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
    actorColumn: 'created_by',
    hasDeletedAt: false,
    hasUpdatedAt: true,
    isAppendOnly: false,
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
    actorColumn: 'created_by',
    hasDeletedAt: true,
    hasUpdatedAt: true,
    isAppendOnly: false,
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
    actorColumn: 'created_by',
    hasDeletedAt: false,
    hasUpdatedAt: true,
    isAppendOnly: false,
    naturalKey: ['workspace_id', 'category', 'period_month', 'currency'],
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
    actorColumn: 'created_by',
    hasDeletedAt: true,
    hasUpdatedAt: true,
    isAppendOnly: false,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      name: l.name,
      domain: l.domain ?? 'personal',
      status: l.status ?? 'planning',
      priority: l.priority ?? 'medium',
      progress_percent: clampPercent(asNumber(l.progressPercent, 0)),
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
      progressPercent: clampPercent(asNumber(r.progress_percent, 0)),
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
    actorColumn: 'created_by',
    hasDeletedAt: false,
    hasUpdatedAt: true,
    isAppendOnly: false,
    naturalKey: ['workspace_id', 'logged_on', 'created_by'],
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
    actorColumn: 'created_by',
    hasDeletedAt: false,
    hasUpdatedAt: true,
    isAppendOnly: false,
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
    actorColumn: 'created_by',
    hasDeletedAt: false,
    hasUpdatedAt: true,
    isAppendOnly: false,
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
    actorColumn: 'created_by',
    hasDeletedAt: true,
    hasUpdatedAt: true,
    isAppendOnly: false,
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
    actorColumn: 'created_by',
    hasDeletedAt: false,
    hasUpdatedAt: true,
    isAppendOnly: false,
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
    actorColumn: 'created_by',
    hasDeletedAt: false,
    hasUpdatedAt: true,
    isAppendOnly: false,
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
  activities: {
    schema: 'activity',
    table: 'records',
    primaryKey: 'id',
    actorColumn: 'user_id',
    ownerColumn: 'user_id',
    hasDeletedAt: true,
    hasUpdatedAt: true,
    isAppendOnly: false,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      user_id: asNullableString(l.userId) ?? uid,
      activity_type: asString(l.activityType, 'custom'),
      title: asString(l.title, 'Activity').slice(0, 240),
      context_module: asNullableString(l.contextModule),
      context_ref_id: asNullableString(l.contextRefId),
      started_at: asString(l.startedAt),
      ended_at: asNullableString(l.endedAt),
      duration_seconds: Math.max(0, Math.min(604800, Math.round(asNumber(l.durationSeconds, 0)))),
      status: asString(l.status, 'active'),
      capture_method: asString(l.captureMethod, 'timer'),
      source_class: asString(l.sourceClass, 'timer_derived'),
      quality_rating:
        asNullableNumber(l.qualityRating) !== null
          ? Math.max(1, Math.min(5, Math.round(asNumber(l.qualityRating, 3))))
          : null,
      notes: asString(l.notes),
      original_started_at: asString(l.originalStartedAt) || asString(l.startedAt),
      original_ended_at: asNullableString(l.originalEndedAt),
      metadata: asRecord(l.metadata),
      version: Math.max(1, Math.round(asNumber(l.version, 1))),
      updated_at: asString(l.updatedAt),
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      userId: asNullableString(r.user_id),
      activityType: asString(r.activity_type, 'custom') as ActivityType,
      title: asString(r.title),
      contextModule: asNullableString(r.context_module) as ModuleSlug | null,
      contextRefId: asNullableString(r.context_ref_id),
      startedAt: asString(r.started_at),
      endedAt: asNullableString(r.ended_at),
      durationSeconds: Math.max(0, Math.round(asNumber(r.duration_seconds, 0))),
      status: asString(r.status, 'completed') as ActivityStatus,
      captureMethod: asString(r.capture_method, 'timer') as ActivityCaptureMethod,
      sourceClass: asString(r.source_class, 'timer_derived') as ActivitySourceClass,
      qualityRating: asNullableNumber(r.quality_rating),
      notes: asString(r.notes),
      originalStartedAt: asString(r.original_started_at) || asString(r.started_at),
      originalEndedAt: asNullableString(r.original_ended_at),
      metadata: asRecord(r.metadata) as ActivityMetadata,
      version: Math.max(1, Math.round(asNumber(r.version, 1))),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.updated_at),
    }),
  },
  activityRevisions: {
    schema: 'activity',
    table: 'revisions',
    primaryKey: 'id',
    actorColumn: 'edited_by',
    ownerColumn: 'edited_by',
    hasDeletedAt: false,
    hasUpdatedAt: false,
    isAppendOnly: true,
    toRemote: (l, ws, uid) => ({
      id: l.id,
      workspace_id: ws,
      activity_id: asString(l.activityId),
      edited_by: asNullableString(l.editedBy) ?? uid,
      reason: asString(l.reason).slice(0, 500),
      previous_snapshot: asRecord(l.previousSnapshot),
      next_snapshot: asRecord(l.nextSnapshot),
    }),
    fromRemote: (r) => ({
      id: asString(r.id),
      workspaceId: asString(r.workspace_id),
      activityId: asString(r.activity_id),
      editedBy: asNullableString(r.edited_by),
      reason: asString(r.reason),
      previousSnapshot: asRecord(r.previous_snapshot),
      nextSnapshot: asRecord(r.next_snapshot),
      createdAt: asString(r.created_at),
      updatedAt: asString(r.created_at),
    }),
  },
  aiLogs: {
    schema: 'intelligence',
    table: 'execution_logs',
    primaryKey: 'id',
    actorColumn: 'user_id',
    hasDeletedAt: false,
    hasUpdatedAt: false,
    isAppendOnly: true,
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

function isActivityPreferencesTable(table: string): boolean {
  return table === 'activity_preferences' || table === 'activityPreferences';
}

export function activityPreferencesToRemote(
  prefs: ActivityPreferences,
  workspaceId: string,
  userId: string
): Record<string, unknown> {
  return {
    workspace_id: workspaceId,
    user_id: userId,
    timezone: asString(prefs.timezone, 'UTC'),
    sleep_target_minutes: Math.max(120, Math.min(900, Math.round(asNumber(prefs.sleepTargetMinutes, 480)))),
    study_daily_target_minutes: Math.max(0, Math.min(960, Math.round(asNumber(prefs.studyDailyTargetMinutes, 180)))),
    pomodoro_work_minutes: Math.max(5, Math.min(120, Math.round(asNumber(prefs.pomodoroWorkMinutes, 25)))),
    pomodoro_break_minutes: Math.max(1, Math.min(60, Math.round(asNumber(prefs.pomodoroBreakMinutes, 5)))),
    pomodoro_long_break_minutes: Math.max(5, Math.min(90, Math.round(asNumber(prefs.pomodoroLongBreakMinutes, 15)))),
    prevent_duplicate_active: prefs.preventDuplicateActive !== false,
    alerts_enabled: Boolean(prefs.alertsEnabled),
    sound_enabled: Boolean(prefs.soundEnabled),
    updated_at: asString(prefs.updatedAt) || new Date().toISOString(),
  };
}

export function activityPreferencesFromRemote(
  row: Record<string, unknown>,
  fallback: ActivityPreferences
): ActivityPreferences {
  return {
    timezone: asString(row.timezone, fallback.timezone),
    sleepTargetMinutes: Math.max(120, Math.min(900, Math.round(asNumber(row.sleep_target_minutes, fallback.sleepTargetMinutes)))),
    studyDailyTargetMinutes: Math.max(0, Math.min(960, Math.round(asNumber(row.study_daily_target_minutes, fallback.studyDailyTargetMinutes)))),
    pomodoroWorkMinutes: Math.max(5, Math.min(120, Math.round(asNumber(row.pomodoro_work_minutes, fallback.pomodoroWorkMinutes)))),
    pomodoroBreakMinutes: Math.max(1, Math.min(60, Math.round(asNumber(row.pomodoro_break_minutes, fallback.pomodoroBreakMinutes)))),
    pomodoroLongBreakMinutes: Math.max(5, Math.min(90, Math.round(asNumber(row.pomodoro_long_break_minutes, fallback.pomodoroLongBreakMinutes)))),
    preventDuplicateActive: row.prevent_duplicate_active !== false,
    alertsEnabled: Boolean(row.alerts_enabled),
    soundEnabled: Boolean(row.sound_enabled),
    updatedAt: asString(row.updated_at, fallback.updatedAt),
  };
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
  const failedActivityIds = new Set<string>();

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
          enabled_modules: normalizeEnabledModules(settings.enabledModules),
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

    // Handle per-user activity preferences (keyed by workspace_id, user_id)
    if (isActivityPreferencesTable(item.table)) {
      const prefs = item.payload as ActivityPreferences;
      const remoteRow = activityPreferencesToRemote(
        { ...prefs, updatedAt: item.localUpdatedAt || prefs.updatedAt },
        workspaceId,
        userId
      );
      const { error } = await getTable(client, 'activity', 'preferences').upsert(remoteRow, {
        onConflict: 'workspace_id,user_id',
      });
      if (error) {
        failedCount += 1;
        const attempts = item.attempts + 1;
        errors.push(`activity.preferences: ${error.message}`);
        nextQueue.push({
          ...item,
          attempts,
          status: attempts >= MAX_SYNC_ATTEMPTS ? 'failed' : 'retrying',
          lastError: `${error.message} (next retry in ${Math.round(getRetryDelayMs(attempts) / 1000)}s)`,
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

    // Defer dependent append-only revisions when parent activity failed in this batch
    if (item.table === 'activityRevisions') {
      const revPayload = item.payload as { activityId?: string };
      if (revPayload?.activityId && failedActivityIds.has(revPayload.activityId)) {
        failedCount += 1;
        const attempts = item.attempts + 1;
        const msg = 'Deferred revision until parent activity record syncs.';
        errors.push(`activity.revisions: ${msg}`);
        nextQueue.push({
          ...item,
          attempts,
          status: attempts >= MAX_SYNC_ATTEMPTS ? 'failed' : 'retrying',
          lastError: msg,
        });
        continue;
      }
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

    // 2. Execute delete or insert/upsert with optimistic conflict detection
    if (item.operation === 'delete') {
      if (mapping.isAppendOnly) {
        failedCount += 1;
        const msg = `${mapping.schema}.${mapping.table} is append-only; deletes are not permitted.`;
        errors.push(msg);
        nextQueue.push({ ...item, status: 'failed', lastError: msg, attempts: item.attempts + 1 });
        continue;
      }

      const target = getTable(client, mapping.schema, mapping.table);
      let delQuery = mapping.hasDeletedAt
        ? target
            .update({ deleted_at: new Date(nowMs).toISOString() })
            .eq(mapping.primaryKey, item.entityId)
            .eq('workspace_id', workspaceId)
        : target
            .delete()
            .eq(mapping.primaryKey, item.entityId)
            .eq('workspace_id', workspaceId);
      if (mapping.ownerColumn) {
        delQuery = delQuery.eq(mapping.ownerColumn, userId);
      }
      const { error } = await delQuery;

      if (error) {
        if (item.table === 'activities') failedActivityIds.add(item.entityId);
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
    } else if (mapping.isAppendOnly) {
      // Append-only tables (e.g. activity.revisions, intelligence.execution_logs) have SELECT + INSERT grants only
      const remotePayload = mapping.toRemote(
        item.payload as Record<string, unknown>,
        workspaceId,
        userId
      );
      const { error } = await getTable(client, mapping.schema, mapping.table).insert(remotePayload);
      if (error && error.code !== '23505') {
        failedCount += 1;
        const attempts = item.attempts + 1;
        errors.push(`${mapping.schema}.${mapping.table} insert: ${error.message}`);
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
      let remoteExists = false;
      if (mapping.hasUpdatedAt) {
        let existingQuery = getTable(client, mapping.schema, mapping.table)
          .select('*')
          .eq(mapping.primaryKey, item.entityId)
          .eq('workspace_id', workspaceId);
        if (mapping.ownerColumn) {
          existingQuery = existingQuery.eq(mapping.ownerColumn, userId);
        }
        const existingRes = await existingQuery.limit(1);

        if (!existingRes.error && Array.isArray(existingRes.data) && existingRes.data.length > 0) {
          remoteExists = true;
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
      let targetEntityId = item.entityId;
      let matchedByNaturalKey = false;

      // Check composite natural unique key (e.g. daily_plans, habit_entries, budgets, wellness.checkins)
      // so cross-device inserts with different UUIDs update the existing row instead of throwing 23505.
      if (!remoteExists && mapping.naturalKey && mapping.naturalKey.length > 0) {
        let natQuery = getTable(client, mapping.schema, mapping.table)
          .select(mapping.primaryKey)
          .eq('workspace_id', workspaceId);
        let canQuery = true;
        for (const col of mapping.naturalKey) {
          if (col === 'workspace_id') continue;
          const val = remotePayload[col];
          if (val === undefined || val === null || val === '') {
            canQuery = false;
            break;
          }
          natQuery = natQuery.eq(col, val);
        }
        if (canQuery) {
          const natRes = await natQuery.limit(1);
          if (!natRes.error && Array.isArray(natRes.data) && natRes.data.length > 0) {
            const foundId = (natRes.data[0] as unknown as Record<string, unknown>)[mapping.primaryKey];
            if (typeof foundId === 'string' && foundId.length > 0) {
              remoteExists = true;
              matchedByNaturalKey = true;
              targetEntityId = foundId;
              // Never overwrite existing row primary key when matching by natural key
              delete remotePayload[mapping.primaryKey];
            }
          }
        }
      }

      // Enforce ownership on user-owned tables; preserve original creator on shared tables
      if (mapping.ownerColumn) {
        remotePayload[mapping.ownerColumn] = userId;
      } else if ((remoteExists || matchedByNaturalKey) && mapping.actorColumn && mapping.actorColumn in remotePayload) {
        delete remotePayload[mapping.actorColumn];
      }

      let writeRes;
      if (remoteExists) {
        let updateQuery = getTable(client, mapping.schema, mapping.table)
          .update(remotePayload)
          .eq(mapping.primaryKey, targetEntityId)
          .eq('workspace_id', workspaceId);
        if (mapping.ownerColumn) {
          updateQuery = updateQuery.eq(mapping.ownerColumn, userId);
        }
        writeRes = await updateQuery;
      } else {
        writeRes = await getTable(client, mapping.schema, mapping.table).upsert(remotePayload, {
          onConflict: mapping.primaryKey,
        });
      }

      if (writeRes.error) {
        if (item.table === 'activities') failedActivityIds.add(item.entityId);
        failedCount += 1;
        const attempts = item.attempts + 1;
        errors.push(`${mapping.schema}.${mapping.table} upsert: ${writeRes.error.message}`);
        nextQueue.push({
          ...item,
          attempts,
          status: attempts >= MAX_SYNC_ATTEMPTS ? 'failed' : 'retrying',
          lastError: `${writeRes.error.message} (next retry in ${Math.round(getRetryDelayMs(attempts) / 1000)}s)`,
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
  userId?: string;
  localData: WorkspaceData;
  pendingQueue: SyncQueueItem[];
  activityPageLimit?: number;
}): Promise<PullWorkspaceResult> {
  const { client, workspaceId, userId, localData, pendingQueue } = params;
  const activityLimit = Math.max(1, Math.min(500, Math.floor(params.activityPageLimit ?? 200)));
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
    const row = Array.isArray(settingsRes.data)
      ? (settingsRes.data[0] as Record<string, unknown> | undefined)
      : undefined;
    if (row) {
      next.settings = {
        ...next.settings,
        workspaceId,
        workspaceName: asString(row.workspace_name, next.settings.workspaceName),
        ownerDisplayName: asString(row.owner_display_name, next.settings.ownerDisplayName),
        defaultCurrency: asString(row.default_currency, next.settings.defaultCurrency) as CurrencyCode,
        theme: row.theme_preference === 'light' ? 'light' : 'dark',
        enabledModules: Array.isArray(row.enabled_modules)
          ? normalizeEnabledModules(row.enabled_modules)
          : normalizeEnabledModules(next.settings.enabledModules),
        updatedAt: asString(row.updated_at, next.settings.updatedAt),
      };
    }
  }

  // Load per-user activity preferences (scoped strictly to workspace_id + user_id)
  if (userId) {
    const hasPendingPrefs = pendingQueue.some(
      (q) => isActivityPreferencesTable(q.table) && q.status !== 'synced'
    );
    const prefsRes = await getTable(client, 'activity', 'preferences')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('user_id', userId)
      .limit(1);

    if (prefsRes.error) {
      errors.push(`activity.preferences: ${prefsRes.error.message}`);
    } else {
      loadedTables.push('activity.preferences');
      const row = Array.isArray(prefsRes.data)
        ? (prefsRes.data[0] as Record<string, unknown> | undefined)
        : undefined;
      if (row && !hasPendingPrefs) {
        next.activityPreferences = activityPreferencesFromRemote(row, next.activityPreferences);
      }
    }
  }

  // Pull every mapped collection scoped to workspace_id (+ strict owner filter when ownerColumn is set)
  for (const key of ALL_SYNC_COLLECTIONS) {
    const mapping = COLLECTION_MAPPINGS[key];
    let query = getTable(client, mapping.schema, mapping.table)
      .select('*')
      .eq('workspace_id', workspaceId);

    // Enforce user ownership filter alongside RLS for personal tables
    if (mapping.ownerColumn && userId) {
      query = query.eq(mapping.ownerColumn, userId);
    }

    // Only filter deleted_at on tables verified to carry a deleted_at column
    if (mapping.hasDeletedAt) {
      query = query.is('deleted_at', null);
    }

    // Paginate activity tables so boot/sync never pulls unbounded history
    if (key === 'activities') {
      query = query.order('started_at', { ascending: false }).range(0, activityLimit - 1);
    } else if (key === 'activityRevisions') {
      query = query.order('created_at', { ascending: false }).range(0, activityLimit - 1);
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
        const conflict = detectConflict(
          key,
          id,
          { ...localRec, updatedAt: pendingUpsert.localUpdatedAt },
          remote
        );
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

export interface ActivityPageQuery {
  client: SupabaseClient;
  workspaceId: string;
  userId?: string;
  fromIso?: string;
  toIso?: string;
  activityType?: ActivityType;
  limit?: number;
  offset?: number;
}

export interface ActivityPageResult {
  rows: ActivityRecord[];
  error: string | null;
  limit: number;
  offset: number;
  hasMore: boolean;
}

/**
 * Efficient paginated loader for activity.records so UI views never download
 * the entire historical activity ledger on every screen load.
 */
export async function fetchActivityPage(params: ActivityPageQuery): Promise<ActivityPageResult> {
  const limit = Math.max(1, Math.min(200, Math.floor(params.limit ?? 50)));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const mapping = COLLECTION_MAPPINGS.activities;

  let query = getTable(params.client, mapping.schema, mapping.table)
    .select('*')
    .eq('workspace_id', params.workspaceId)
    .is('deleted_at', null);

  if (params.userId) query = query.eq('user_id', params.userId);
  if (params.fromIso) query = query.gte('started_at', params.fromIso);
  if (params.toIso) query = query.lte('started_at', params.toIso);
  if (params.activityType) query = query.eq('activity_type', params.activityType);

  const res = await query
    .order('started_at', { ascending: false })
    .range(offset, offset + limit);
  if (res.error) {
    return { rows: [], error: res.error.message, limit, offset, hasMore: false };
  }
  const raw = Array.isArray(res.data) ? res.data : [];
  const hasMore = raw.length > limit;
  const pageRows = raw
    .slice(0, limit)
    .map((r) => mapping.fromRemote(r as Record<string, unknown>) as unknown as ActivityRecord);

  return { rows: pageRows, error: null, limit, offset, hasMore };
}

export async function fetchActivityRevisionsPage(params: {
  client: SupabaseClient;
  workspaceId: string;
  userId?: string;
  activityId?: string;
  limit?: number;
  offset?: number;
}): Promise<{ rows: ActivityRevision[]; error: string | null; limit: number; offset: number; hasMore: boolean }> {
  const limit = Math.max(1, Math.min(200, Math.floor(params.limit ?? 50)));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const mapping = COLLECTION_MAPPINGS.activityRevisions;

  let query = getTable(params.client, mapping.schema, mapping.table)
    .select('*')
    .eq('workspace_id', params.workspaceId);

  if (params.userId) query = query.eq('edited_by', params.userId);
  if (params.activityId) query = query.eq('activity_id', params.activityId);

  const res = await query
    .order('created_at', { ascending: false })
    .range(offset, offset + limit);
  if (res.error) {
    return { rows: [], error: res.error.message, limit, offset, hasMore: false };
  }
  const raw = Array.isArray(res.data) ? res.data : [];
  const hasMore = raw.length > limit;
  const pageRows = raw
    .slice(0, limit)
    .map((r) => mapping.fromRemote(r as Record<string, unknown>) as unknown as ActivityRevision);

  return { rows: pageRows, error: null, limit, offset, hasMore };
}

export interface ModuleCatalogResult {
  modules: ModuleDefinition[];
  source: 'supabase' | 'fallback';
  error: string | null;
}

/**
 * Reads the canonical 15-module catalog from core.module_catalog (migration 0006),
 * falling back to the local MODULE_REGISTRY if offline or unauthenticated.
 */
export async function fetchCanonicalModuleCatalog(
  client: SupabaseClient
): Promise<ModuleCatalogResult> {
  const res = await getTable(client, 'core', 'module_catalog')
    .select('slug, name, description, category, sort_order, is_core')
    .order('sort_order', { ascending: true });

  if (res.error || !Array.isArray(res.data) || res.data.length === 0) {
    return {
      modules: [...MODULE_REGISTRY],
      source: 'fallback',
      error: res.error?.message ?? null,
    };
  }

  const localBySlug = new Map(MODULE_REGISTRY.map((m) => [m.slug, m]));
  const parsed: ModuleDefinition[] = [];
  for (const raw of res.data as Array<Record<string, unknown>>) {
    const slug = asString(raw.slug) as ModuleSlug;
    const localDef = localBySlug.get(slug);
    if (!localDef) continue;
    const cat = asString(raw.category);
    const group: ModuleDefinition['group'] =
      cat === 'Core' || cat === 'Life' || cat === 'System' ? cat : localDef.group;
    parsed.push({
      slug,
      name: asString(raw.name, localDef.name),
      shortName: localDef.shortName,
      description: asString(raw.description, localDef.description),
      group,
      isCore: typeof raw.is_core === 'boolean' ? raw.is_core : localDef.isCore,
    });
  }

  // Merge any canonical local modules missing from an older DB row set (e.g. legacy 13-module state)
  const seen = new Set(parsed.map((m) => m.slug));
  for (const def of MODULE_REGISTRY) {
    if (!seen.has(def.slug)) parsed.push(def);
  }

  return {
    modules: parsed,
    source: 'supabase',
    error: null,
  };
}

