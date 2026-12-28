import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  addInterruptionToRecord,
  buildActivityHeatmap,
  buildTimeAllocation,
  completeActivityRecord,
  computeActiveSeconds,
  computePausedSeconds,
  computeRemainingSeconds,
  computeSleepSummary,
  computeStudySummary,
  correctActivityRecord,
  createActivityRecord,
  detectMissingOrInconsistentLogs,
  hasActiveDuplicate,
  isCountdownExpired,
  parseNaturalLanguageActivity,
  pauseActivityRecord,
  resetCountdownRecord,
  resumeActivityRecord,
  splitDurationByLocalDay,
} from '../src/lib/activityEngine.ts';
import { fetchActivityPage } from '../src/lib/supabaseSync.ts';
import type { Course, WellnessCheckin } from '../src/types/os.ts';

const WS = '11111111-1111-4111-8111-111111111111';
const UID = '22222222-2222-4222-8222-222222222222';

describe('Universal timestamp-based timer engine', () => {
  it('computes accurate active and paused duration across pause/resume and simulated reload', () => {
    const t0 = '2026-12-28T08:00:00.000Z';
    const tPause = '2026-12-28T08:25:00.000Z'; // 25m active
    const tResume = '2026-12-28T08:35:00.000Z'; // 10m paused
    const tReload = '2026-12-28T09:05:00.000Z'; // +30m active = 55m active total

    let rec = createActivityRecord(
      { workspaceId: WS, userId: UID, activityType: 'focus', title: 'Deep work' },
      t0
    );
    rec = pauseActivityRecord(rec, tPause);
    expect(rec.status).toBe('paused');
    expect(computeActiveSeconds(rec, Date.parse('2026-12-28T08:30:00.000Z'))).toBe(25 * 60);

    rec = resumeActivityRecord(rec, tResume);
    // Simulate reload by JSON round-trip (no timers/intervals preserved in memory)
    const reloaded = JSON.parse(JSON.stringify(rec));
    expect(computeActiveSeconds(reloaded, Date.parse(tReload))).toBe(55 * 60);
    expect(computePausedSeconds(reloaded, Date.parse(tReload))).toBe(10 * 60);

    const finished = completeActivityRecord(reloaded, undefined, tReload);
    expect(finished.status).toBe('completed');
    expect(finished.durationSeconds).toBe(55 * 60);
    expect(finished.endedAt).toBe(tReload);
  });

  it('tracks countdown expiration independent of page staying open and supports reset', () => {
    const t0 = '2026-12-28T10:00:00.000Z';
    const rec = createActivityRecord(
      {
        workspaceId: WS,
        userId: UID,
        activityType: 'study',
        captureMethod: 'countdown',
        metadata: { timerMode: 'countdown', targetDurationSeconds: 25 * 60 },
      },
      t0
    );

    expect(computeRemainingSeconds(rec, Date.parse('2026-12-28T10:15:00.000Z'))).toBe(10 * 60);
    expect(isCountdownExpired(rec, Date.parse('2026-12-28T10:15:00.000Z'))).toBe(false);
    // App reopened after target passed
    expect(computeRemainingSeconds(rec, Date.parse('2026-12-28T10:40:00.000Z'))).toBe(0);
    expect(isCountdownExpired(rec, Date.parse('2026-12-28T10:40:00.000Z'))).toBe(true);

    const reset = resetCountdownRecord(rec, '2026-12-28T10:45:00.000Z');
    expect(reset.startedAt).toBe('2026-12-28T10:45:00.000Z');
    expect(isCountdownExpired(reset, Date.parse('2026-12-28T10:46:00.000Z'))).toBe(false);
  });

  it('prevents duplicate active timers when configured', () => {
    const active = createActivityRecord({
      workspaceId: WS,
      userId: UID,
      activityType: 'focus',
      title: 'Running',
    });
    expect(hasActiveDuplicate([active], true)?.id).toBe(active.id);
    expect(hasActiveDuplicate([active], false)).toBeNull();
  });

  it('splits overnight activity across midnight in user timezone', () => {
    const rec = createActivityRecord({
      workspaceId: WS,
      userId: UID,
      activityType: 'sleep',
      startedAt: '2026-12-27T22:00:00.000Z',
      endedAt: '2026-12-28T06:00:00.000Z',
      status: 'completed',
    });
    const slices = splitDurationByLocalDay(rec, 'UTC');
    expect(slices).toHaveLength(2);
    expect(slices[0].date).toBe('2026-12-27');
    expect(slices[0].seconds).toBe(2 * 3600);
    expect(slices[1].date).toBe('2026-12-28');
    expect(slices[1].seconds).toBe(6 * 3600);
  });

  it('preserves original timestamps and emits append-only revision on manual correction', () => {
    const orig = createActivityRecord({
      workspaceId: WS,
      userId: UID,
      activityType: 'sleep',
      title: 'Overnight Sleep',
      startedAt: '2026-12-27T23:00:00.000Z',
      endedAt: '2026-12-28T11:00:00.000Z', // Forgot to stop for 4h
      status: 'completed',
      captureMethod: 'timer',
    });

    const { updated, revision } = correctActivityRecord(
      orig,
      { endedAt: '2026-12-28T07:00:00.000Z', status: 'corrected' },
      'Stopped timer late',
      UID,
      '2026-12-28T11:05:00.000Z'
    );

    expect(updated.originalStartedAt).toBe('2026-12-27T23:00:00.000Z');
    expect(updated.originalEndedAt).toBe('2026-12-28T11:00:00.000Z');
    expect(updated.endedAt).toBe('2026-12-28T07:00:00.000Z');
    expect(updated.durationSeconds).toBe(8 * 3600);
    expect(updated.sourceClass).toBe('user_corrected');
    expect(updated.version).toBe(2);
    expect(revision.activityId).toBe(orig.id);
    expect(revision.reason).toBe('Stopped timer late');
    expect((revision.previousSnapshot as { durationSeconds: number }).durationSeconds).toBe(12 * 3600);
    expect((revision.nextSnapshot as { durationSeconds: number }).durationSeconds).toBe(8 * 3600);
  });
});

describe('Sleep, study, analytics, and natural-language parsing', () => {
  const courses: Course[] = [
    {
      id: 'c1',
      workspaceId: WS,
      code: 'CS301',
      title: 'Algorithms',
      term: 'S2',
      credits: 4,
      instructor: 'Dr. Banda',
      targetGrade: 85,
      currentScore: null,
      status: 'active',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
  ];

  it('computes sleep averages, debt, consistency, and observational correlations', () => {
    const nowMs = Date.parse('2026-12-28T12:00:00.000Z');
    const s1 = createActivityRecord({
      workspaceId: WS, userId: UID, activityType: 'sleep',
      startedAt: '2026-12-25T23:00:00.000Z', endedAt: '2026-12-26T06:00:00.000Z', // 7h
      qualityRating: 3, metadata: { restednessRating: 3 },
    });
    const s2 = createActivityRecord({
      workspaceId: WS, userId: UID, activityType: 'sleep',
      startedAt: '2026-12-26T23:00:00.000Z', endedAt: '2026-12-27T07:00:00.000Z', // 8h
      qualityRating: 4, metadata: { restednessRating: 4 },
    });
    const s3 = createActivityRecord({
      workspaceId: WS, userId: UID, activityType: 'sleep',
      startedAt: '2026-12-27T23:00:00.000Z', endedAt: '2026-12-28T08:00:00.000Z', // 9h
      qualityRating: 5, metadata: { restednessRating: 5 },
    });

    const checkins: WellnessCheckin[] = [
      { id: 'w1', workspaceId: WS, loggedOn: '2026-12-26', sleepHours: 7, mood: 2, energy: 2, movementMinutes: 20, hydrationLiters: 2, notes: '', createdAt: '', updatedAt: '' },
      { id: 'w2', workspaceId: WS, loggedOn: '2026-12-27', sleepHours: 8, mood: 3, energy: 3, movementMinutes: 30, hydrationLiters: 2, notes: '', createdAt: '', updatedAt: '' },
      { id: 'w3', workspaceId: WS, loggedOn: '2026-12-28', sleepHours: 9, mood: 5, energy: 5, movementMinutes: 40, hydrationLiters: 2, notes: '', createdAt: '', updatedAt: '' },
    ];

    const summary = computeSleepSummary(
      [s1, s2, s3],
      checkins,
      { timezone: 'UTC', sleepTargetMinutes: 480 },
      nowMs
    );
    expect(summary.totalSessions).toBe(3);
    expect(summary.avgDurationMinutes).toBe(480);
    expect(summary.weeklyDebtMinutes).toBe(0);
    expect(summary.bedtimeConsistencyMinutes).toBe(0);
    expect(summary.correlations.length).toBeGreaterThanOrEqual(2);
    expect(summary.correlations[0].note.toLowerCase()).toContain('does not prove causation');
  });

  it('tracks active vs break vs interruptions and planned vs actual study', () => {
    const nowMs = Date.parse('2026-12-28T12:00:00.000Z');
    let study = createActivityRecord(
      {
        workspaceId: WS,
        userId: UID,
        activityType: 'study',
        contextRefId: 'c1',
        metadata: { courseId: 'c1', courseCode: 'CS301', topic: 'Graphs', plannedMinutes: 60 },
      },
      '2026-12-28T09:00:00.000Z'
    );
    study = addInterruptionToRecord(study, 'Phone call', 120, '2026-12-28T09:15:00.000Z');
    study = pauseActivityRecord(study, '2026-12-28T09:30:00.000Z');
    study = resumeActivityRecord(study, '2026-12-28T09:40:00.000Z');
    study = completeActivityRecord(study, { qualityRating: 4 }, '2026-12-28T10:00:00.000Z');

    const summary = computeStudySummary([study], courses, 'UTC', nowMs);
    expect(summary.actualMinutesWeek).toBe(50);
    expect(summary.plannedMinutesWeek).toBe(60);
    expect(summary.weekBreakSeconds).toBe(600);
    expect(summary.weekInterruptions).toBe(1);
    expect(summary.byCourse[0].activeMinutes).toBe(50);
    expect(summary.byTopic[0].topic).toBe('Graphs');

    const alloc = buildTimeAllocation([study], 7, nowMs);
    expect(alloc[0].type).toBe('study');
    expect(alloc[0].minutes).toBe(50);

    const heatmap = buildActivityHeatmap([study], 28, 'UTC', nowMs);
    expect(heatmap).toHaveLength(28);
    expect(heatmap[heatmap.length - 1].minutes).toBe(50);
  });

  it('flags uncertainty and asks clarification in natural language parser without fabricating', () => {
    const parsedGood = parseNaturalLanguageActivity(
      'Studied CS301 for 1h 30m quality 4/5',
      courses,
      new Date('2026-12-28T12:00:00.000Z')
    );
    expect(parsedGood.activityType).toBe('study');
    expect(parsedGood.durationMinutes).toBe(90);
    expect(parsedGood.courseCode).toBe('CS301');
    expect(parsedGood.qualityRating).toBe(4);
    expect(parsedGood.confidence).toBe('high');

    const parsedAmbiguous = parseNaturalLanguageActivity(
      'Did some stuff earlier',
      courses,
      new Date('2026-12-28T12:00:00.000Z')
    );
    expect(parsedAmbiguous.durationMinutes).toBeNull();
    expect(parsedAmbiguous.confidence).toBe('low');
    expect(parsedAmbiguous.clarificationQuestion).toBeTruthy();
  });

  it('detects missing sleep and unclosed long timers', () => {
    const longTimer = createActivityRecord(
      { workspaceId: WS, userId: UID, activityType: 'focus', title: 'Forgotten' },
      '2026-12-26T00:00:00.000Z'
    );
    const flags = detectMissingOrInconsistentLogs(
      [longTimer],
      'UTC',
      Date.parse('2026-12-28T12:00:00.000Z')
    );
    expect(flags.some((f) => f.includes('Unclosed timer'))).toBe(true);
    expect(flags.some((f) => f.includes('No completed sleep'))).toBe(true);
  });

  it('paginates activity.records via fetchActivityPage without loading entire history', async () => {
    const capturedRange: Array<[number, number]> = [];
    const mockRows = Array.from({ length: 3 }, (_, idx) => ({
      id: `00000000-0000-4000-8000-00000000000${idx + 1}`,
      workspace_id: WS,
      user_id: UID,
      activity_type: 'study',
      title: `Session ${idx + 1}`,
      started_at: `2026-12-28T0${idx}:00:00.000Z`,
      ended_at: `2026-12-28T0${idx}:30:00.000Z`,
      duration_seconds: 1800,
      status: 'completed',
      capture_method: 'timer',
      source_class: 'timer_derived',
      original_started_at: `2026-12-28T0${idx}:00:00.000Z`,
      original_ended_at: `2026-12-28T0${idx}:30:00.000Z`,
      metadata: {},
      version: 1,
      created_at: '2026-12-28T00:00:00.000Z',
      updated_at: '2026-12-28T00:00:00.000Z',
    }));

    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.eq = () => chain;
    chain.is = () => chain;
    chain.gte = () => chain;
    chain.lte = () => chain;
    chain.order = () => chain;
    chain.range = (from: number, to: number) => {
      capturedRange.push([from, to]);
      return Promise.resolve({ data: mockRows, error: null });
    };

    const client = {
      schema: () => ({ from: () => chain }),
    } as unknown as SupabaseClient;

    const page = await fetchActivityPage({ client, workspaceId: WS, limit: 2, offset: 0 });
    expect(capturedRange).toEqual([[0, 2]]); // Fetches limit+1 to detect hasMore
    expect(page.rows).toHaveLength(2);
    expect(page.hasMore).toBe(true);
    expect(page.error).toBeNull();
  });
});
