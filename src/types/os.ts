export type ModuleSlug =
  | 'command-centre'
  | 'goals'
  | 'habits'
  | 'academics'
  | 'finance'
  | 'projects'
  | 'wellness'
  | 'career'
  | 'relationships'
  | 'knowledge'
  | 'experiences'
  | 'analytics'
  | 'james'
  | 'integrations'
  | 'administration';

export type Priority = 'low' | 'medium' | 'high' | 'critical';
export type CurrencyCode = 'USD' | 'GBP' | 'EUR' | 'MWK' | 'ZAR';

export interface BaseEntity {
  id: string;
  workspaceId: string;
  createdAt: string;
  updatedAt: string;
}

export interface Task extends BaseEntity {
  title: string;
  category: string;
  priority: Priority;
  status: 'todo' | 'in_progress' | 'done';
  dueDate: string | null;
  isDailyPriority: boolean;
  notes: string;
  completedAt?: string | null;
  assignedTo?: string | null;
  source?: string | null;
  metadata?: Record<string, unknown>;
}

export interface DailyPlan extends BaseEntity {
  planDate: string;
  focusTheme: string;
  topPriorities: string[];
  reflection: string;
  schedule?: unknown;
  energyLevel?: number | null;
}

export interface Goal extends BaseEntity {
  title: string;
  category: string;
  status: 'active' | 'paused' | 'completed' | 'archived';
  progressPercent: number;
  targetDate: string | null;
  description: string;
  targetValue?: number | null;
  currentValue?: number | null;
  unit?: string | null;
  startDate?: string | null;
  metadata?: Record<string, unknown>;
}

export interface Habit extends BaseEntity {
  name: string;
  category: string;
  cadence: 'daily' | 'weekly';
  targetPerWeek: number;
  isActive: boolean;
  description?: string;
  startDate?: string | null;
  endDate?: string | null;
  metadata?: Record<string, unknown>;
}

export interface HabitEntry extends BaseEntity {
  habitId: string;
  completedOn: string; // YYYY-MM-DD
  completedCount?: number;
  note?: string;
  recordedBy?: string | null;
}

export interface Course extends BaseEntity {
  code: string;
  title: string;
  term: string;
  credits: number;
  instructor: string;
  targetGrade: number;
  currentScore: number | null;
  status: 'active' | 'completed' | 'planned' | 'dropped';
}

export interface Assessment extends BaseEntity {
  courseId: string;
  title: string;
  kind: 'assignment' | 'exam' | 'quiz' | 'project' | 'lab';
  dueDate: string | null;
  weightPercent: number;
  score: number | null;
  status: 'pending' | 'in_progress' | 'submitted' | 'graded';
  notes: string;
}

export interface FinanceAccount extends BaseEntity {
  name: string;
  accountType: 'checking' | 'savings' | 'cash' | 'mobile_money' | 'investment' | 'credit';
  currency: CurrencyCode;
  openingBalanceMinor: number;
  institution: string;
}

export interface FinanceTransaction extends BaseEntity {
  accountId: string | null;
  txType: 'income' | 'expense' | 'transfer';
  category: string;
  description: string;
  amountMinor: number;
  currency: CurrencyCode;
  occurredOn: string; // YYYY-MM-DD
  notes: string;
}

export interface Budget extends BaseEntity {
  category: string;
  periodMonth: string; // YYYY-MM
  limitMinor: number;
  currency: CurrencyCode;
}

export interface ProjectItem extends BaseEntity {
  name: string;
  domain: 'personal' | 'business' | 'academic' | 'community';
  status: 'planning' | 'active' | 'paused' | 'completed' | 'archived';
  priority: Priority;
  progressPercent: number;
  budgetMinor: number;
  currency: CurrencyCode;
  targetDate: string | null;
  summary: string;
}

export interface WellnessCheckin extends BaseEntity {
  loggedOn: string; // YYYY-MM-DD
  sleepHours: number;
  mood: number; // 1-5
  energy: number; // 1-5
  movementMinutes: number;
  hydrationLiters: number;
  notes: string;
}

export interface CareerItem extends BaseEntity {
  kind: 'opportunity' | 'skill' | 'milestone' | 'interview';
  title: string;
  organization: string;
  status: 'tracking' | 'applied' | 'interviewing' | 'offer' | 'completed' | 'archived';
  targetDate: string | null;
  notes: string;
}

export interface RelationshipContact extends BaseEntity {
  name: string;
  circle: 'family' | 'mentor' | 'friend' | 'academic' | 'professional' | 'community';
  cadenceDays: number;
  lastContactedOn: string | null;
  contactHint: string;
  notes: string;
}

export interface KnowledgeNote extends BaseEntity {
  title: string;
  kind: 'note' | 'book' | 'article' | 'course' | 'reference';
  tags: string[];
  sourceUrl: string;
  content: string;
}

export interface ExperienceItem extends BaseEntity {
  title: string;
  category: 'milestone' | 'travel' | 'event' | 'reflection' | 'creative';
  occurredOn: string;
  location: string;
  rating: number | null;
  notes: string;
}

export interface AutomationRule extends BaseEntity {
  name: string;
  triggerEvent: string;
  actionSummary: string;
  isEnabled: boolean;
  lastRunAt: string | null;
}

export interface AIExecutionLog extends BaseEntity {
  agentRole: string;
  provider: string;
  model: string;
  promptSummary: string;
  toolNames: string[];
  status: 'completed' | 'awaiting_confirmation' | 'cancelled' | 'error';
  errorMessage?: string;
}

export interface AuditEvent {
  id: string;
  workspaceId: string;
  actor: string;
  action: 'create' | 'update' | 'delete' | 'sync' | 'ai_confirm' | 'ai_cancel' | 'settings';
  entityTable: string;
  entityId: string;
  summary: string;
  createdAt: string;
}

export interface SyncQueueItem {
  id: string;
  idempotencyKey: string;
  table: string;
  entityId: string;
  operation: 'upsert' | 'delete';
  payload: unknown;
  attempts: number;
  status: 'pending' | 'retrying' | 'failed' | 'synced';
  lastError: string | null;
  localUpdatedAt: string;
  createdAt: string;
}

export interface SyncConflict {
  id: string;
  table: string;
  entityId: string;
  localRecord: Record<string, unknown>;
  remoteRecord: Record<string, unknown>;
  detectedAt: string;
  resolved: boolean;
}

export interface WorkspaceSettings {
  workspaceId: string;
  workspaceName: string;
  ownerDisplayName: string;
  defaultCurrency: CurrencyCode;
  theme: 'dark' | 'light';
  enabledModules: ModuleSlug[];
  updatedAt: string;
}

export interface OSNotification {
  id: string;
  title: string;
  detail: string;
  severity: 'info' | 'warning' | 'urgent';
  module: ModuleSlug;
}

export type ActivityType =
  | 'sleep'
  | 'study'
  | 'focus'
  | 'break'
  | 'exercise'
  | 'reading'
  | 'personal'
  | 'custom';

export type ActivityStatus =
  | 'incomplete'
  | 'active'
  | 'paused'
  | 'completed'
  | 'discarded'
  | 'corrected';

export type ActivityCaptureMethod =
  | 'timer'
  | 'countdown'
  | 'pomodoro'
  | 'manual'
  | 'quick_capture'
  | 'imported'
  | 'ai_proposed';

export type ActivitySourceClass =
  | 'raw_user'
  | 'timer_derived'
  | 'imported_external'
  | 'ai_proposed'
  | 'user_corrected';

export type ActivityTimerMode =
  | 'stopwatch'
  | 'countdown'
  | 'focus'
  | 'pomodoro'
  | 'sleep'
  | 'custom';

export interface ActivityPauseSegment {
  pausedAt: string; // UTC ISO
  resumedAt: string | null; // UTC ISO, null while currently paused
}

export interface ActivityInterruption {
  id: string;
  occurredAt: string; // UTC ISO
  durationSeconds?: number;
  note: string;
}

export interface ActivityMetadata {
  timerMode?: ActivityTimerMode;
  targetDurationSeconds?: number | null;
  plannedMinutes?: number | null;
  pauseSegments?: ActivityPauseSegment[];
  interruptions?: ActivityInterruption[];
  pomodoroPhase?: 'work' | 'break' | 'long_break';
  pomodoroCycle?: number;
  pomodoroWorkMinutes?: number;
  pomodoroBreakMinutes?: number;
  pomodoroLongBreakMinutes?: number;
  // Sleep-specific fields (user-entered observations)
  restednessRating?: number | null; // 1-5
  bedtimeNote?: string;
  // Study-specific fields
  courseId?: string | null;
  courseCode?: string | null;
  topic?: string;
  learningObjective?: string;
  studyMethod?: string;
  studyMaterial?: string;
  assessmentId?: string | null;
  breakSeconds?: number;
  // Provenance & uncertainty
  provenance?: string;
  confidence?: 'high' | 'medium' | 'low';
  uncertaintyNotes?: string[];
  rawInput?: string;
  customLabel?: string;
  alertTriggeredAt?: string | null;
  reminderOffsetSeconds?: number | null;
  reminderTriggeredAt?: string | null;
  [key: string]: unknown;
}

export interface ActivityRecord extends BaseEntity {
  userId: string | null;
  activityType: ActivityType;
  title: string;
  contextModule: ModuleSlug | null;
  contextRefId: string | null;
  startedAt: string; // UTC ISO
  endedAt: string | null; // UTC ISO
  durationSeconds: number;
  status: ActivityStatus;
  captureMethod: ActivityCaptureMethod;
  sourceClass: ActivitySourceClass;
  qualityRating: number | null; // 1-5
  notes: string;
  originalStartedAt: string; // Preserved UTC ISO across edits
  originalEndedAt: string | null; // Preserved UTC ISO across edits
  metadata: ActivityMetadata;
  version: number;
}

export interface ActivityRevision {
  id: string;
  workspaceId: string;
  activityId: string;
  editedBy: string | null;
  reason: string;
  previousSnapshot: Record<string, unknown>;
  nextSnapshot: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface ActivityPreferences {
  timezone: string;
  sleepTargetMinutes: number;
  studyDailyTargetMinutes: number;
  pomodoroWorkMinutes: number;
  pomodoroBreakMinutes: number;
  pomodoroLongBreakMinutes: number;
  preventDuplicateActive: boolean;
  alertsEnabled: boolean;
  soundEnabled: boolean;
  updatedAt: string;
}

export interface WorkspaceData {
  settings: WorkspaceSettings;
  tasks: Task[];
  dailyPlans: DailyPlan[];
  goals: Goal[];
  habits: Habit[];
  habitEntries: HabitEntry[];
  courses: Course[];
  assessments: Assessment[];
  accounts: FinanceAccount[];
  transactions: FinanceTransaction[];
  budgets: Budget[];
  projects: ProjectItem[];
  wellnessCheckins: WellnessCheckin[];
  careerItems: CareerItem[];
  relationships: RelationshipContact[];
  knowledgeNotes: KnowledgeNote[];
  experiences: ExperienceItem[];
  automationRules: AutomationRule[];
  activities: ActivityRecord[];
  activityRevisions: ActivityRevision[];
  activityPreferences: ActivityPreferences;
  aiLogs: AIExecutionLog[];
  auditEvents: AuditEvent[];
  syncQueue: SyncQueueItem[];
  conflicts: SyncConflict[];
}
