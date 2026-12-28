import type {
  ActivityCaptureMethod,
  ActivityInterruption,
  ActivityMetadata,
  ActivityPauseSegment,
  ActivityPreferences,
  ActivityRecord,
  ActivityRevision,
  ActivitySourceClass,
  ActivityStatus,
  ActivityTimerMode,
  ActivityType,
  Course,
  ModuleSlug,
  WellnessCheckin,
} from '../types/os.ts';

// ── Labels & Visual Metadata ──────────────────────────────────────────────────

export const ACTIVITY_TYPE_META: Record<
  ActivityType,
  { label: string; color: string; defaultModule: ModuleSlug }
> = {
  sleep: { label: 'Sleep', color: '#6366f1', defaultModule: 'wellness' },
  study: { label: 'Study', color: '#3b82f6', defaultModule: 'academics' },
  focus: { label: 'Focus', color: '#0ea5e9', defaultModule: 'command-centre' },
  break: { label: 'Break', color: '#94a3b8', defaultModule: 'command-centre' },
  exercise: { label: 'Exercise', color: '#10b981', defaultModule: 'wellness' },
  reading: { label: 'Reading', color: '#f59e0b', defaultModule: 'knowledge' },
  personal: { label: 'Personal', color: '#8b5cf6', defaultModule: 'command-centre' },
  custom: { label: 'Custom', color: '#64748b', defaultModule: 'command-centre' },
};

export const SOURCE_CLASS_LABELS: Record<ActivitySourceClass, string> = {
  raw_user: 'User Entry',
  timer_derived: 'Timer',
  imported_external: 'Imported',
  ai_proposed: 'AI Proposed',
  user_corrected: 'Corrected',
};

export const STUDY_METHODS = [
  'Active Recall',
  'Problem Solving',
  'Lecture Review',
  'Reading & Notes',
  'Past Paper',
  'Group Study',
  'Lab / Coding',
  'Revision',
] as const;

// ── Timestamp & Timezone Math (NEVER relies on tick counters) ─────────────────

function safeMs(iso: string | null | undefined, fallbackMs: number): number {
  if (!iso) return fallbackMs;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : fallbackMs;
}

export function getBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function localDateKeyInTimezone(iso: string, timezone: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso.slice(0, 10);
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value ?? '1970';
    const m = parts.find((p) => p.type === 'month')?.value ?? '01';
    const d = parts.find((p) => p.type === 'day')?.value ?? '01';
    return `${y}-${m}-${d}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function formatTimeInTimezone(iso: string | null | undefined, timezone: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: timezone || 'UTC',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return iso.slice(11, 16);
  }
}

export function formatDateTimeInTimezone(iso: string | null | undefined, timezone: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: timezone || 'UTC',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

export function toLocalDateTimeInput(iso: string | null | undefined, timezone?: string): string {
  const date = iso ? new Date(iso) : new Date();
  if (!Number.isFinite(date.getTime())) return '';
  const tz = timezone || getBrowserTimezone();
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
    const hour = get('hour') === '24' ? '00' : get('hour');
    return `${get('year')}-${get('month')}-${get('day')}T${hour}:${get('minute')}`;
  } catch {
    return date.toISOString().slice(0, 16);
  }
}

export function fromLocalDateTimeInput(value: string): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

export function computePausedSeconds(
  record: Pick<ActivityRecord, 'startedAt' | 'endedAt' | 'metadata'>,
  nowMs = Date.now()
): number {
  const startMs = safeMs(record.startedAt, nowMs);
  const endMs = record.endedAt ? safeMs(record.endedAt, nowMs) : nowMs;
  const segments = Array.isArray(record.metadata?.pauseSegments)
    ? record.metadata.pauseSegments
    : [];
  let pausedMs = 0;
  for (const seg of segments) {
    const pStart = Math.max(startMs, safeMs(seg.pausedAt, startMs));
    const pEnd = Math.min(endMs, seg.resumedAt ? safeMs(seg.resumedAt, endMs) : endMs);
    if (pEnd > pStart) pausedMs += pEnd - pStart;
  }
  return Math.max(0, Math.round(pausedMs / 1000));
}

export function computeWallElapsedSeconds(
  record: Pick<ActivityRecord, 'startedAt' | 'endedAt'>,
  nowMs = Date.now()
): number {
  const startMs = safeMs(record.startedAt, nowMs);
  const endMs = record.endedAt ? safeMs(record.endedAt, nowMs) : nowMs;
  return Math.max(0, Math.round((endMs - startMs) / 1000));
}

/**
 * Pure timestamp-based active duration (wall elapsed minus paused segments).
 * Safe across reloads, tab throttling, backgrounding, and midnight transitions.
 */
export function computeActiveSeconds(record: ActivityRecord, nowMs = Date.now()): number {
  if (
    (record.status === 'completed' || record.status === 'corrected') &&
    record.endedAt === null &&
    record.durationSeconds > 0
  ) {
    return record.durationSeconds;
  }
  const wall = computeWallElapsedSeconds(record, nowMs);
  const paused = computePausedSeconds(record, nowMs);
  return Math.max(0, wall - paused);
}

export function computeInterruptedSeconds(record: ActivityRecord): number {
  const list = Array.isArray(record.metadata?.interruptions)
    ? record.metadata.interruptions
    : [];
  return list.reduce((sum, item) => sum + Math.max(0, Number(item.durationSeconds) || 0), 0);
}

export function computeRemainingSeconds(
  record: ActivityRecord,
  nowMs = Date.now()
): number | null {
  const target = record.metadata?.targetDurationSeconds;
  if (typeof target !== 'number' || !Number.isFinite(target) || target <= 0) {
    return null;
  }
  return Math.max(0, Math.round(target - computeActiveSeconds(record, nowMs)));
}

export function isCountdownExpired(record: ActivityRecord, nowMs = Date.now()): boolean {
  if (record.status !== 'active') return false;
  const remaining = computeRemainingSeconds(record, nowMs);
  return remaining !== null && remaining <= 0;
}

/**
 * Splits an activity record across local calendar days in the specified timezone.
 * Correctly handles overnight sleep and late-night study sessions crossing midnight.
 */
export function splitDurationByLocalDay(
  record: ActivityRecord,
  timezone: string,
  nowMs = Date.now()
): Array<{ date: string; seconds: number }> {
  const startMs = safeMs(record.startedAt, nowMs);
  const endMs = record.endedAt
    ? safeMs(record.endedAt, nowMs)
    : record.status === 'active' || record.status === 'paused'
    ? nowMs
    : startMs + record.durationSeconds * 1000;

  if (endMs <= startMs) return [];

  const totalWall = endMs - startMs;
  const activeSeconds = computeActiveSeconds(record, nowMs);
  const activeRatio = totalWall > 0 ? Math.min(1, (activeSeconds * 1000) / totalWall) : 1;

  const byDay = new Map<string, number>();
  // Step cleanly in <= 15-minute slices (exact boundary splitting not costly for personal logs <= 7 days)
  const MAX_SPAN_MS = 7 * 24 * 3600 * 1000;
  const clampedEnd = Math.min(endMs, startMs + MAX_SPAN_MS);
  const stepMs = 15 * 60 * 1000;
  let cursor = startMs;
  while (cursor < clampedEnd) {
    const next = Math.min(clampedEnd, cursor + stepMs);
    const midIso = new Date(cursor + (next - cursor) / 2).toISOString();
    const dayKey = localDateKeyInTimezone(midIso, timezone);
    const sliceSec = ((next - cursor) / 1000) * activeRatio;
    byDay.set(dayKey, (byDay.get(dayKey) ?? 0) + sliceSec);
    cursor = next;
  }

  return Array.from(byDay.entries())
    .map(([date, sec]) => ({ date, seconds: Math.round(sec) }))
    .filter((entry) => entry.seconds > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function formatDurationHMS(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function formatDurationShort(totalSeconds: number): string {
  const sec = Math.max(0, Math.round(totalSeconds));
  if (sec < 60) return `${sec}s`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

// ── Timer State Transitions (Pure & Immutable) ────────────────────────────────

export interface StartActivityOptions {
  workspaceId: string;
  userId: string | null;
  activityType: ActivityType;
  title?: string;
  contextModule?: ModuleSlug | null;
  contextRefId?: string | null;
  startedAt?: string;
  endedAt?: string | null;
  captureMethod?: ActivityCaptureMethod;
  sourceClass?: ActivitySourceClass;
  status?: ActivityStatus;
  qualityRating?: number | null;
  notes?: string;
  metadata?: ActivityMetadata;
}

export function getActiveTimers(activities: ActivityRecord[]): ActivityRecord[] {
  return activities.filter((a) => a.status === 'active' || a.status === 'paused');
}

export function hasActiveDuplicate(
  activities: ActivityRecord[],
  preventDuplicateActive: boolean
): ActivityRecord | null {
  if (!preventDuplicateActive) return null;
  return activities.find((a) => a.status === 'active' || a.status === 'paused') ?? null;
}

export function createActivityRecord(
  opts: StartActivityOptions,
  nowIso = new Date().toISOString()
): ActivityRecord {
  const startedAt = opts.startedAt ?? nowIso;
  const endedAt = opts.endedAt ?? null;
  const status: ActivityStatus = opts.status ?? (endedAt ? 'completed' : 'active');
  const captureMethod: ActivityCaptureMethod = opts.captureMethod ?? 'timer';
  const sourceClass: ActivitySourceClass =
    opts.sourceClass ??
    (captureMethod === 'manual' || captureMethod === 'quick_capture'
      ? 'raw_user'
      : captureMethod === 'imported'
      ? 'imported_external'
      : captureMethod === 'ai_proposed'
      ? 'ai_proposed'
      : 'timer_derived');

  const baseDuration = endedAt
    ? Math.max(0, Math.round((safeMs(endedAt, 0) - safeMs(startedAt, 0)) / 1000))
    : 0;

  return {
    id: crypto.randomUUID(),
    workspaceId: opts.workspaceId,
    userId: opts.userId,
    activityType: opts.activityType,
    title: (opts.title?.trim() || ACTIVITY_TYPE_META[opts.activityType].label).slice(0, 240),
    contextModule: opts.contextModule ?? ACTIVITY_TYPE_META[opts.activityType].defaultModule,
    contextRefId: opts.contextRefId ?? null,
    startedAt,
    endedAt,
    durationSeconds: baseDuration,
    status,
    captureMethod,
    sourceClass,
    qualityRating: opts.qualityRating ?? null,
    notes: opts.notes?.trim() ?? '',
    originalStartedAt: startedAt,
    originalEndedAt: endedAt,
    metadata: {
      pauseSegments: [],
      interruptions: [],
      ...(opts.metadata ?? {}),
    },
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function pauseActivityRecord(
  record: ActivityRecord,
  nowIso = new Date().toISOString()
): ActivityRecord {
  if (record.status !== 'active') return record;
  const pauseSegments: ActivityPauseSegment[] = [
    ...(record.metadata.pauseSegments ?? []),
    { pausedAt: nowIso, resumedAt: null },
  ];
  const updated: ActivityRecord = {
    ...record,
    status: 'paused',
    metadata: { ...record.metadata, pauseSegments },
    updatedAt: nowIso,
  };
  updated.durationSeconds = computeActiveSeconds(updated, Date.parse(nowIso));
  return updated;
}

export function resumeActivityRecord(
  record: ActivityRecord,
  nowIso = new Date().toISOString()
): ActivityRecord {
  if (record.status !== 'paused') return record;
  const pauseSegments = (record.metadata.pauseSegments ?? []).map((seg) =>
    seg.resumedAt === null ? { ...seg, resumedAt: nowIso } : seg
  );
  const updated: ActivityRecord = {
    ...record,
    status: 'active',
    metadata: { ...record.metadata, pauseSegments },
    updatedAt: nowIso,
  };
  updated.durationSeconds = computeActiveSeconds(updated, Date.parse(nowIso));
  return updated;
}

export function completeActivityRecord(
  record: ActivityRecord,
  extra?: {
    endedAt?: string;
    qualityRating?: number | null;
    notes?: string;
    metadataPatch?: Partial<ActivityMetadata>;
  },
  nowIso = new Date().toISOString()
): ActivityRecord {
  const endedAt = extra?.endedAt ?? nowIso;
  const endMs = Math.max(safeMs(record.startedAt, Date.parse(nowIso)), safeMs(endedAt, Date.parse(nowIso)));
  const finalEndedAt = new Date(endMs).toISOString();

  // Close any open pause segment cleanly at finalEndedAt
  const pauseSegments = (record.metadata.pauseSegments ?? []).map((seg) =>
    seg.resumedAt === null ? { ...seg, resumedAt: finalEndedAt } : seg
  );

  const breakSeconds = computePausedSeconds(
    { startedAt: record.startedAt, endedAt: finalEndedAt, metadata: { ...record.metadata, pauseSegments } },
    endMs
  );

  const updated: ActivityRecord = {
    ...record,
    endedAt: finalEndedAt,
    originalEndedAt: record.originalEndedAt ?? finalEndedAt,
    status: 'completed',
    qualityRating: extra?.qualityRating !== undefined ? extra.qualityRating : record.qualityRating,
    notes: extra?.notes !== undefined ? extra.notes : record.notes,
    metadata: {
      ...record.metadata,
      ...(extra?.metadataPatch ?? {}),
      pauseSegments,
      breakSeconds: (record.metadata.breakSeconds ?? 0) > 0 ? record.metadata.breakSeconds : breakSeconds,
    },
    updatedAt: nowIso,
  };
  updated.durationSeconds = computeActiveSeconds(updated, endMs);
  return updated;
}

export function resetCountdownRecord(
  record: ActivityRecord,
  nowIso = new Date().toISOString()
): ActivityRecord {
  return {
    ...record,
    startedAt: nowIso,
    endedAt: null,
    durationSeconds: 0,
    status: 'active',
    metadata: {
      ...record.metadata,
      pauseSegments: [],
      alertTriggeredAt: null,
    },
    updatedAt: nowIso,
  };
}

export function addInterruptionToRecord(
  record: ActivityRecord,
  note: string,
  durationSeconds = 0,
  nowIso = new Date().toISOString()
): ActivityRecord {
  const interruption: ActivityInterruption = {
    id: crypto.randomUUID(),
    occurredAt: nowIso,
    durationSeconds: Math.max(0, Math.round(durationSeconds)),
    note: note.trim() || 'Interruption',
  };
  return {
    ...record,
    metadata: {
      ...record.metadata,
      interruptions: [...(record.metadata.interruptions ?? []), interruption],
    },
    updatedAt: nowIso,
  };
}

/**
 * Manual correction that ALWAYS preserves originalStartedAt/originalEndedAt and emits
 * an append-only ActivityRevision snapshot for full audit provenance.
 */
export function correctActivityRecord(
  record: ActivityRecord,
  patch: {
    title?: string;
    activityType?: ActivityType;
    startedAt?: string;
    endedAt?: string | null;
    qualityRating?: number | null;
    notes?: string;
    status?: ActivityStatus;
    metadataPatch?: Partial<ActivityMetadata>;
  },
  reason: string,
  editedBy: string | null,
  nowIso = new Date().toISOString()
): { updated: ActivityRecord; revision: ActivityRevision } {
  const nextStartedAt = patch.startedAt ?? record.startedAt;
  const nextEndedAt = patch.endedAt !== undefined ? patch.endedAt : record.endedAt;
  const nextMetadata: ActivityMetadata = {
    ...record.metadata,
    ...(patch.metadataPatch ?? {}),
  };

  const nextDuration = nextEndedAt
    ? computeActiveSeconds(
        {
          ...record,
          startedAt: nextStartedAt,
          endedAt: nextEndedAt,
          metadata: nextMetadata,
        },
        safeMs(nextEndedAt, Date.parse(nowIso))
      )
    : record.durationSeconds;

  const updated: ActivityRecord = {
    ...record,
    title: patch.title !== undefined ? patch.title.trim() || record.title : record.title,
    activityType: patch.activityType ?? record.activityType,
    startedAt: nextStartedAt,
    endedAt: nextEndedAt,
    durationSeconds: Math.max(0, nextDuration),
    qualityRating: patch.qualityRating !== undefined ? patch.qualityRating : record.qualityRating,
    notes: patch.notes !== undefined ? patch.notes : record.notes,
    status: patch.status ?? (nextEndedAt ? 'corrected' : record.status),
    sourceClass: 'user_corrected',
    // Originals are NEVER overwritten on manual correction
    originalStartedAt: record.originalStartedAt || record.startedAt,
    originalEndedAt: record.originalEndedAt ?? record.endedAt,
    metadata: nextMetadata,
    version: (record.version || 1) + 1,
    updatedAt: nowIso,
  };

  const snapshot = (r: ActivityRecord): Record<string, unknown> => ({
    title: r.title,
    activityType: r.activityType,
    startedAt: r.startedAt,
    endedAt: r.endedAt,
    durationSeconds: r.durationSeconds,
    status: r.status,
    sourceClass: r.sourceClass,
    qualityRating: r.qualityRating,
    notes: r.notes,
    version: r.version,
  });

  const revision: ActivityRevision = {
    id: crypto.randomUUID(),
    workspaceId: record.workspaceId,
    activityId: record.id,
    editedBy,
    reason: reason.trim() || 'Manual time correction',
    previousSnapshot: snapshot(record),
    nextSnapshot: snapshot(updated),
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  return { updated, revision };
}

// ── Sleep Analytics (strictly observational, never medical claims) ────────────

export interface SleepSummary {
  totalSessions: number;
  incompleteCount: number;
  avgDurationMinutes: number | null;
  lastNightMinutes: number | null;
  targetMinutes: number;
  targetProgressPct: number | null;
  weeklyDebtMinutes: number;
  bedtimeConsistencyMinutes: number | null; // std dev of bedtime clock angle
  wakeConsistencyMinutes: number | null;
  avgQuality: number | null;
  avgRestedness: number | null;
  dailyTrend: Array<{ date: string; hours: number; quality: number | null }>;
  correlations: Array<{ label: string; r: number; sampleSize: number; note: string }>;
}

function circularMeanStdMinutes(isoList: string[], timezone: string): number | null {
  if (isoList.length < 2) return null;
  const angles: number[] = [];
  for (const iso of isoList) {
    const t = formatTimeInTimezone(iso, timezone);
    const [hStr, mStr] = t.split(':');
    const mins = (Number(hStr) || 0) * 60 + (Number(mStr) || 0);
    angles.push((mins / 1440) * 2 * Math.PI);
  }
  const sinSum = angles.reduce((s, a) => s + Math.sin(a), 0);
  const cosSum = angles.reduce((s, a) => s + Math.cos(a), 0);
  const r = Math.hypot(sinSum, cosSum) / angles.length;
  if (r <= 0.0001) return 360;
  // Circular std deviation mapped to minutes
  const stdRad = Math.sqrt(Math.max(0, -2 * Math.log(Math.min(1, r))));
  return Math.round((stdRad / (2 * Math.PI)) * 1440);
}

export function pearsonCorrelation(pairs: Array<[number, number]>): number | null {
  if (pairs.length < 3) return null;
  const n = pairs.length;
  const meanX = pairs.reduce((s, [x]) => s + x, 0) / n;
  const meanY = pairs.reduce((s, [, y]) => s + y, 0) / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (const [x, y] of pairs) {
    const dx = x - meanX;
    const dy = y - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  if (den === 0) return null;
  return Number((num / den).toFixed(2));
}

export function computeSleepSummary(
  activities: ActivityRecord[],
  wellnessCheckins: WellnessCheckin[],
  preferences: Pick<ActivityPreferences, 'timezone' | 'sleepTargetMinutes'>,
  nowMs = Date.now()
): SleepSummary {
  const tz = preferences.timezone || 'UTC';
  const targetMinutes = preferences.sleepTargetMinutes || 480;

  const sleepRecords = activities
    .filter((a) => a.activityType === 'sleep' && a.status !== 'discarded')
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));

  const incompleteCount = sleepRecords.filter(
    (r) =>
      r.status === 'incomplete' ||
      ((r.status === 'active' || r.status === 'paused') &&
        computeWallElapsedSeconds(r, nowMs) > 16 * 3600)
  ).length;

  const completed = sleepRecords.filter(
    (r) => (r.status === 'completed' || r.status === 'corrected') && r.endedAt
  );

  const durationsMin = completed.map((r) => computeActiveSeconds(r, nowMs) / 60);
  const avgDurationMinutes =
    durationsMin.length > 0
      ? Math.round(durationsMin.reduce((s, m) => s + m, 0) / durationsMin.length)
      : null;

  const lastNightMinutes =
    durationsMin.length > 0 ? Math.round(durationsMin[0]) : null;

  const targetProgressPct =
    lastNightMinutes !== null ? Math.round((lastNightMinutes / targetMinutes) * 100) : null;

  // Weekly sleep debt estimate over last 7 completed days
  const sevenDaysAgoMs = nowMs - 7 * 24 * 3600 * 1000;
  const recentCompleted = completed.filter(
    (r) => safeMs(r.endedAt, nowMs) >= sevenDaysAgoMs
  );
  const weeklyDebtMinutes =
    recentCompleted.length > 0
      ? Math.round(
          recentCompleted.reduce((debt, r) => debt + (targetMinutes - computeActiveSeconds(r, nowMs) / 60), 0)
        )
      : 0;

  const recent14 = completed.slice(0, 14);
  const bedtimeConsistencyMinutes = circularMeanStdMinutes(
    recent14.map((r) => r.startedAt),
    tz
  );
  const wakeConsistencyMinutes = circularMeanStdMinutes(
    recent14.map((r) => r.endedAt!).filter(Boolean),
    tz
  );

  const qualities = completed
    .map((r) => r.qualityRating)
    .filter((q): q is number => typeof q === 'number');
  const avgQuality =
    qualities.length > 0
      ? Number((qualities.reduce((s, q) => s + q, 0) / qualities.length).toFixed(1))
      : null;

  const rested = completed
    .map((r) => r.metadata?.restednessRating)
    .filter((q): q is number => typeof q === 'number');
  const avgRestedness =
    rested.length > 0
      ? Number((rested.reduce((s, q) => s + q, 0) / rested.length).toFixed(1))
      : null;

  // Group sleep by wake-up local date
  const sleepByWakeDate = new Map<string, { minutes: number; quality: number | null }>();
  for (const r of completed) {
    const day = localDateKeyInTimezone(r.endedAt!, tz);
    const prev = sleepByWakeDate.get(day);
    const mins = computeActiveSeconds(r, nowMs) / 60;
    sleepByWakeDate.set(day, {
      minutes: (prev?.minutes ?? 0) + mins,
      quality: r.qualityRating ?? prev?.quality ?? null,
    });
  }

  const dailyTrend = Array.from(sleepByWakeDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-14)
    .map(([date, v]) => ({
      date,
      hours: Number((v.minutes / 60).toFixed(1)),
      quality: v.quality,
    }));

  // Correlations (strictly observational, never implied causation)
  const correlations: SleepSummary['correlations'] = [];
  const moodPairs: Array<[number, number]> = [];
  const energyPairs: Array<[number, number]> = [];
  const studyPairs: Array<[number, number]> = [];

  const studyByDay = new Map<string, number>();
  for (const a of activities) {
    if ((a.activityType === 'study' || a.activityType === 'focus') && a.status !== 'discarded' && a.endedAt) {
      for (const slice of splitDurationByLocalDay(a, tz, nowMs)) {
        studyByDay.set(slice.date, (studyByDay.get(slice.date) ?? 0) + slice.seconds / 3600);
      }
    }
  }

  for (const [date, sleep] of sleepByWakeDate.entries()) {
    const hrs = sleep.minutes / 60;
    const checkin = wellnessCheckins.find((c) => c.loggedOn === date);
    if (checkin) {
      moodPairs.push([hrs, checkin.mood]);
      energyPairs.push([hrs, checkin.energy]);
    }
    const studyHrs = studyByDay.get(date);
    if (studyHrs !== undefined) {
      studyPairs.push([hrs, studyHrs]);
    }
  }

  const rMood = pearsonCorrelation(moodPairs);
  if (rMood !== null) {
    correlations.push({
      label: 'Sleep hours vs mood',
      r: rMood,
      sampleSize: moodPairs.length,
      note: 'Observed correlation only (does not prove causation).',
    });
  }
  const rEnergy = pearsonCorrelation(energyPairs);
  if (rEnergy !== null) {
    correlations.push({
      label: 'Sleep hours vs energy',
      r: rEnergy,
      sampleSize: energyPairs.length,
      note: 'Observed correlation only (does not prove causation).',
    });
  }
  const rStudy = pearsonCorrelation(studyPairs);
  if (rStudy !== null) {
    correlations.push({
      label: 'Sleep hours vs study time',
      r: rStudy,
      sampleSize: studyPairs.length,
      note: 'Observed correlation only (does not prove causation).',
    });
  }

  return {
    totalSessions: sleepRecords.length,
    incompleteCount,
    avgDurationMinutes,
    lastNightMinutes,
    targetMinutes,
    targetProgressPct,
    weeklyDebtMinutes,
    bedtimeConsistencyMinutes,
    wakeConsistencyMinutes,
    avgQuality,
    avgRestedness,
    dailyTrend,
    correlations,
  };
}

// ── Study Session Analytics ───────────────────────────────────────────────────

export interface StudySummary {
  todayActiveSeconds: number;
  weekActiveSeconds: number;
  weekBreakSeconds: number;
  weekInterruptions: number;
  plannedMinutesWeek: number;
  actualMinutesWeek: number;
  avgFocusRating: number | null;
  activeDaysLast7: number;
  byCourse: Array<{ courseId: string; courseLabel: string; activeMinutes: number; sessions: number }>;
  byTopic: Array<{ topic: string; activeMinutes: number; sessions: number }>;
}

export function computeStudySummary(
  activities: ActivityRecord[],
  courses: Course[],
  timezone: string,
  nowMs = Date.now()
): StudySummary {
  const todayKey = localDateKeyInTimezone(new Date(nowMs).toISOString(), timezone);
  const weekCutoffMs = nowMs - 7 * 24 * 3600 * 1000;
  const studyRecords = activities.filter(
    (a) => (a.activityType === 'study' || a.activityType === 'focus') && a.status !== 'discarded'
  );

  let todayActiveSeconds = 0;
  let weekActiveSeconds = 0;
  let weekBreakSeconds = 0;
  let weekInterruptions = 0;
  let plannedMinutesWeek = 0;
  const ratings: number[] = [];
  const activeDays = new Set<string>();
  const byCourseMap = new Map<string, { label: string; seconds: number; sessions: number }>();
  const byTopicMap = new Map<string, { seconds: number; sessions: number }>();

  for (const r of studyRecords) {
    const startMs = safeMs(r.startedAt, nowMs);
    const slices = splitDurationByLocalDay(r, timezone, nowMs);
    for (const s of slices) {
      if (s.date === todayKey) todayActiveSeconds += s.seconds;
    }

    if (startMs >= weekCutoffMs) {
      const active = computeActiveSeconds(r, nowMs);
      weekActiveSeconds += active;
      weekBreakSeconds += computePausedSeconds(r, nowMs);
      weekInterruptions += (r.metadata?.interruptions ?? []).length;
      if (typeof r.metadata?.plannedMinutes === 'number') {
        plannedMinutesWeek += Math.max(0, r.metadata.plannedMinutes);
      }
      if (typeof r.qualityRating === 'number') ratings.push(r.qualityRating);
      for (const s of slices) activeDays.add(s.date);
    }

    if (r.metadata?.courseId || r.contextRefId) {
      const cId = r.metadata.courseId || r.contextRefId!;
      const course = courses.find((c) => c.id === cId);
      const label = course ? `${course.code} · ${course.title}` : r.metadata.courseCode || 'Course';
      const prev = byCourseMap.get(cId) ?? { label, seconds: 0, sessions: 0 };
      byCourseMap.set(cId, {
        label,
        seconds: prev.seconds + computeActiveSeconds(r, nowMs),
        sessions: prev.sessions + 1,
      });
    }

    const topic = r.metadata?.topic?.trim();
    if (topic) {
      const prev = byTopicMap.get(topic) ?? { seconds: 0, sessions: 0 };
      byTopicMap.set(topic, {
        seconds: prev.seconds + computeActiveSeconds(r, nowMs),
        sessions: prev.sessions + 1,
      });
    }
  }

  return {
    todayActiveSeconds,
    weekActiveSeconds,
    weekBreakSeconds,
    weekInterruptions,
    plannedMinutesWeek: Math.round(plannedMinutesWeek),
    actualMinutesWeek: Math.round(weekActiveSeconds / 60),
    avgFocusRating:
      ratings.length > 0
        ? Number((ratings.reduce((s, x) => s + x, 0) / ratings.length).toFixed(1))
        : null,
    activeDaysLast7: activeDays.size,
    byCourse: Array.from(byCourseMap.entries())
      .map(([courseId, v]) => ({
        courseId,
        courseLabel: v.label,
        activeMinutes: Math.round(v.seconds / 60),
        sessions: v.sessions,
      }))
      .sort((a, b) => b.activeMinutes - a.activeMinutes),
    byTopic: Array.from(byTopicMap.entries())
      .map(([topic, v]) => ({
        topic,
        activeMinutes: Math.round(v.seconds / 60),
        sessions: v.sessions,
      }))
      .sort((a, b) => b.activeMinutes - a.activeMinutes),
  };
}

// ── Activity Analytics: Heatmap, Timeline, Allocation & Missing Logs ──────────

export function buildTimeAllocation(
  activities: ActivityRecord[],
  daysBack: number,
  nowMs = Date.now()
): Array<{ type: ActivityType; label: string; minutes: number; color: string }> {
  const cutoffMs = nowMs - daysBack * 24 * 3600 * 1000;
  const totals = new Map<ActivityType, number>();
  for (const r of activities) {
    if (r.status === 'discarded') continue;
    if (safeMs(r.startedAt, 0) < cutoffMs) continue;
    totals.set(r.activityType, (totals.get(r.activityType) ?? 0) + computeActiveSeconds(r, nowMs));
  }
  return Array.from(totals.entries())
    .map(([type, sec]) => ({
      type,
      label: ACTIVITY_TYPE_META[type].label,
      minutes: Math.round(sec / 60),
      color: ACTIVITY_TYPE_META[type].color,
    }))
    .sort((a, b) => b.minutes - a.minutes);
}

export function buildActivityHeatmap(
  activities: ActivityRecord[],
  days: number,
  timezone: string,
  nowMs = Date.now()
): Array<{ date: string; minutes: number; intensity: 0 | 1 | 2 | 3 | 4 }> {
  const totals = new Map<string, number>();
  for (const r of activities) {
    if (r.status === 'discarded') continue;
    for (const slice of splitDurationByLocalDay(r, timezone, nowMs)) {
      totals.set(slice.date, (totals.get(slice.date) ?? 0) + slice.seconds / 60);
    }
  }
  const result: Array<{ date: string; minutes: number; intensity: 0 | 1 | 2 | 3 | 4 }> = [];
  for (let i = days - 1; i >= 0; i--) {
    const dayIso = new Date(nowMs - i * 24 * 3600 * 1000).toISOString();
    const date = localDateKeyInTimezone(dayIso, timezone);
    const minutes = Math.round(totals.get(date) ?? 0);
    const intensity: 0 | 1 | 2 | 3 | 4 =
      minutes === 0 ? 0 : minutes < 60 ? 1 : minutes < 180 ? 2 : minutes < 360 ? 3 : 4;
    result.push({ date, minutes, intensity });
  }
  return result;
}

export function detectMissingOrInconsistentLogs(
  activities: ActivityRecord[],
  timezone: string,
  nowMs = Date.now()
): string[] {
  const flags: string[] = [];
  const active = activities.filter((a) => a.status !== 'discarded');

  // Long unclosed timers (> 14h for non-sleep, > 16h for sleep)
  for (const r of active) {
    if (r.status === 'active' || r.status === 'paused') {
      const hours = computeWallElapsedSeconds(r, nowMs) / 3600;
      if (r.activityType === 'sleep' && hours > 16) {
        flags.push(`Unclosed sleep session "${r.title}" started over 16h ago.`);
      } else if (r.activityType !== 'sleep' && hours > 14) {
        flags.push(`Unclosed timer "${r.title}" has been running for ${Math.round(hours)}h.`);
      }
    }
    if (r.status === 'incomplete') {
      flags.push(`Incomplete session "${r.title}" needs start/stop confirmation.`);
    }
  }

  // Zero-duration completed sessions
  const zeroDur = active.filter((r) => r.status === 'completed' && r.durationSeconds === 0).length;
  if (zeroDur > 0) {
    flags.push(`${zeroDur} completed activity record(s) have 0s duration.`);
  }

  // Overlapping non-break intervals (check latest 40 completed records)
  const completed = active
    .filter((r) => (r.status === 'completed' || r.status === 'corrected') && r.endedAt)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    .slice(-40);

  let overlapCount = 0;
  for (let i = 1; i < completed.length; i++) {
    const prevEnd = safeMs(completed[i - 1].endedAt, 0);
    const curStart = safeMs(completed[i].startedAt, 0);
    if (curStart < prevEnd - 60_000) {
      overlapCount += 1;
    }
  }
  if (overlapCount > 0) {
    flags.push(`${overlapCount} overlapping timestamp interval(s) detected in recent logs.`);
  }

  // Missing sleep log yesterday
  const yesterdayKey = localDateKeyInTimezone(new Date(nowMs - 24 * 3600 * 1000).toISOString(), timezone);
  const todayKey = localDateKeyInTimezone(new Date(nowMs).toISOString(), timezone);
  const hasRecentSleep = active.some(
    (r) =>
      r.activityType === 'sleep' &&
      r.endedAt &&
      (localDateKeyInTimezone(r.endedAt, timezone) === todayKey ||
        localDateKeyInTimezone(r.endedAt, timezone) === yesterdayKey)
  );
  if (active.length > 0 && !hasRecentSleep) {
    flags.push(`No completed sleep session logged for ${yesterdayKey}/${todayKey}.`);
  }

  return flags;
}

// ── Natural-Language Quick Capture Parser (NO fabrication — flags uncertainty) ─

export interface ParsedActivityProposal {
  activityType: ActivityType;
  title: string;
  startedAt: string;
  endedAt: string | null;
  durationMinutes: number | null;
  timerMode: ActivityTimerMode;
  courseId: string | null;
  courseCode: string | null;
  qualityRating: number | null;
  confidence: 'high' | 'medium' | 'low';
  uncertaintyNotes: string[];
  clarificationQuestion: string | null;
  rawInput: string;
}

export function parseNaturalLanguageActivity(
  rawInput: string,
  courses: Course[],
  now = new Date()
): ParsedActivityProposal {
  const text = rawInput.trim();
  const lower = text.toLowerCase();
  const uncertaintyNotes: string[] = [];

  // 1. Detect activity type
  let activityType: ActivityType = 'custom';
  if (/\b(slept|sleep|nap|bedtime|woke|wake)\b/.test(lower)) activityType = 'sleep';
  else if (/\b(stud(?:y|ied|ying)|revis(?:e|ed|ing)|exam|lecture|assignment|course|problem set)\b/.test(lower))
    activityType = 'study';
  else if (/\b(focus|deep work|coding|program|build|write|writing)\b/.test(lower)) activityType = 'focus';
  else if (/\b(break|rest|walk break|coffee break)\b/.test(lower)) activityType = 'break';
  else if (/\b(run|ran|gym|workout|exercise|jog|lift|swim|cycle|training|yoga)\b/.test(lower))
    activityType = 'exercise';
  else if (/\b(read|reading|book|chapter|pages)\b/.test(lower)) activityType = 'reading';
  else if (/\b(errand|personal|cook|clean|family|call)\b/.test(lower)) activityType = 'personal';
  else {
    uncertaintyNotes.push('Activity category could not be inferred confidently.');
  }

  // 2. Match duration (e.g., "2h 30m", "90 min", "1.5 hours", "45m")
  let durationMinutes: number | null = null;
  const comboMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\s*(?:and\s*)?(\d+)\s*(?:m|min|mins|minute|minutes)/);
  const hoursMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/);
  const minsMatch = lower.match(/(\d+)\s*(?:m|min|mins|minute|minutes)\b/);
  if (comboMatch) {
    durationMinutes = Math.round(Number(comboMatch[1]) * 60 + Number(comboMatch[2]));
  } else if (hoursMatch) {
    durationMinutes = Math.round(Number(hoursMatch[1]) * 60);
  } else if (minsMatch) {
    durationMinutes = Math.round(Number(minsMatch[1]));
  } else {
    uncertaintyNotes.push('No explicit duration found; verify start/stop times before saving.');
  }

  // 3. Match course code/title
  let courseId: string | null = null;
  let courseCode: string | null = null;
  for (const c of courses) {
    if (
      lower.includes(c.code.toLowerCase()) ||
      (c.title.length >= 4 && lower.includes(c.title.toLowerCase()))
    ) {
      courseId = c.id;
      courseCode = c.code;
      if (activityType === 'custom') activityType = 'study';
      break;
    }
  }

  // 4. Optional quality rating (e.g. "4/5" or "quality 4")
  let qualityRating: number | null = null;
  const qMatch = lower.match(/\b([1-5])\s*\/\s*5\b/) ?? lower.match(/\bquality\s*([1-5])\b/);
  if (qMatch) qualityRating = Number(qMatch[1]);

  // 5. Past tense vs live intent
  const isPast = /\b(did|studied|slept|ran|read|finished|completed|logged|worked|yesterday|ago|earlier)\b/.test(
    lower
  );

  let startedAt = now.toISOString();
  let endedAt: string | null = null;
  let timerMode: ActivityTimerMode = activityType === 'sleep' ? 'sleep' : 'stopwatch';

  if (durationMinutes && isPast) {
    const endMs = now.getTime();
    endedAt = new Date(endMs).toISOString();
    startedAt = new Date(endMs - durationMinutes * 60_000).toISOString();
  } else if (durationMinutes && !isPast) {
    timerMode = 'countdown';
  }

  const confidence: 'high' | 'medium' | 'low' =
    uncertaintyNotes.length === 0 ? 'high' : uncertaintyNotes.length === 1 ? 'medium' : 'low';

  let clarificationQuestion: string | null = null;
  if (durationMinutes === null && isPast) {
    clarificationQuestion = 'How long did this activity take (or what were the start and stop times)?';
  } else if (activityType === 'custom') {
    clarificationQuestion = 'Which category best fits this activity (study, focus, sleep, exercise, reading, personal)?';
  }

  return {
    activityType,
    title: text.slice(0, 120) || ACTIVITY_TYPE_META[activityType].label,
    startedAt,
    endedAt,
    durationMinutes,
    timerMode,
    courseId,
    courseCode,
    qualityRating,
    confidence,
    uncertaintyNotes,
    clarificationQuestion,
    rawInput: text,
  };
}

// ── Optional Browser Timer Alerts (Audio chime, Vibrate, Notification API) ───

export function triggerTimerAlert(
  title: string,
  body: string,
  options: { alertsEnabled: boolean; soundEnabled: boolean }
): void {
  if (!options.alertsEnabled && !options.soundEnabled) return;

  if (options.soundEnabled && typeof window !== 'undefined') {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 660;
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.45);
      }
    } catch {
      // Ignore audio autoplay blocks
    }
  }

  if (options.alertsEnabled && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate([120, 60, 120]);
    } catch {
      // Ignore
    }
  }

  if (
    options.alertsEnabled &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted'
  ) {
    try {
      new Notification(title, { body });
    } catch {
      // Ignore restricted iframe notification contexts
    }
  }
}
