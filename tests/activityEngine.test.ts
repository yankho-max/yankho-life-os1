import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  addInterruptionToRecord,
  advancePomodoroPhase,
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
  fromLocalDateTimeInput,
  getNotificationCapabilities,
  hasActiveDuplicate,
  isCountdownExpired,
  parseNaturalLanguageActivity,
  pauseActivityRecord,
  resetCountdownRecord,
  resumeActivityRecord,
  shouldFireReminder,
  splitDurationByLocalDay,
  toLocalDateTimeInput,
} from '../src/lib/activityEngine.ts';
import { fetchActivityPage, fetchActivityRevisionsPage } from '../src/lib/supabaseSync.ts';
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

  it('recovers elapsed time across simulated device restart using persisted timestamps only', () => {
    const tStart = '2026-12-27T20:00:00.000Z';
    const tPause = '2026-12-27T21:00:00.000Z'; // 1h active
    const tResume = '2026-12-27T21:30:00.000Z'; // 30m paused
    const tAfterRestart = '2026-12-28T06:00:00.000Z'; // +8h30m active = 9h30m active total

    let rec = createActivityRecord(
      { workspaceId: WS, userId: UID, activityType: 'sleep', title: 'Overnight' },
      tStart
    );
    rec = pauseActivityRecord(rec, tPause);
    rec = resumeActivityRecord(rec, tResume);

    // Cold persistence boundary (simulates full device reboot / browser process termination)
    const persisted = JSON.parse(JSON.stringify(rec));
    expect(computeActiveSeconds(persisted, Date.parse(tAfterRestart))).toBe((9 * 60 + 30) * 60);
    expect(computePausedSeconds(persisted, Date.parse(tAfterRestart))).toBe(30 * 60);
  });

  it('transitions Pomodoro phases cleanly: work -> break -> work -> long_break on 4th cycle', () => {
    const prefs = {
      pomodoroWorkMinutes: 25,
      pomodoroBreakMinutes: 5,
      pomodoroLongBreakMinutes: 15,
    };

    let current = createActivityRecord(
      {
        workspaceId: WS,
        userId: UID,
        activityType: 'study',
        title: 'Algorithms',
        captureMethod: 'pomodoro',
        metadata: {
          timerMode: 'pomodoro',
          pomodoroPhase: 'work',
          pomodoroCycle: 1,
          targetDurationSeconds: 25 * 60,
        },
      },
      '2026-12-28T08:00:00.000Z'
    );

    const step1 = advancePomodoroPhase(current, prefs, '2026-12-28T08:25:00.000Z');
    expect(step1.completed.status).toBe('completed');
    expect(step1.completed.durationSeconds).toBe(25 * 60);
    expect(step1.nextPhase).toBe('break');
    expect(step1.next.activityType).toBe('break');
    expect(step1.next.metadata.pomodoroCycle).toBe(1);
    expect(step1.next.metadata.targetDurationSeconds).toBe(5 * 60);

    const step2 = advancePomodoroPhase(step1.next, prefs, '2026-12-28T08:30:00.000Z');
    expect(step2.nextPhase).toBe('work');
    expect(step2.next.metadata.pomodoroCycle).toBe(2);
    expect(step2.next.metadata.targetDurationSeconds).toBe(25 * 60);

    // Cycle 4 work -> long_break
    const cycle4 = createActivityRecord(
      {
        workspaceId: WS,
        userId: UID,
        activityType: 'focus',
        title: 'Deep focus',
        captureMethod: 'pomodoro',
        metadata: {
          timerMode: 'pomodoro',
          pomodoroPhase: 'work',
          pomodoroCycle: 4,
          targetDurationSeconds: 25 * 60,
        },
      },
      '2026-12-28T10:00:00.000Z'
    );
    const step4 = advancePomodoroPhase(cycle4, prefs, '2026-12-28T10:25:00.000Z');
    expect(step4.nextPhase).toBe('long_break');
    expect(step4.next.metadata.targetDurationSeconds).toBe(15 * 60);
  });

  it('splits short midnight-crossing intervals exactly to the second in non-UTC timezones', () => {
    // Africa/Blantyre is UTC+2 (no DST): 2026-12-27T21:55:00Z = 23:55 local, 22:05:00Z = 00:05 next day
    const rec = createActivityRecord({
      workspaceId: WS,
      userId: UID,
      activityType: 'study',
      startedAt: '2026-12-27T21:55:00.000Z',
      endedAt: '2026-12-27T22:05:00.000Z',
      status: 'completed',
    });
    const slices = splitDurationByLocalDay(rec, 'Africa/Blantyre');
    expect(slices).toEqual([
      { date: '2026-12-27', seconds: 300 },
      { date: '2026-12-28', seconds: 300 },
    ]);
  });

  it('round-trips datetime-local values accurately when device timezone differs from user timezone (including DST)', () => {
    // Africa/Blantyre (UTC+2)
    const utcIso = '2026-12-27T21:30:00.000Z';
    const wallBlantyre = toLocalDateTimeInput(utcIso, 'Africa/Blantyre');
    expect(wallBlantyre).toBe('2026-12-27T23:30');
    expect(fromLocalDateTimeInput(wallBlantyre, 'Africa/Blantyre')).toBe(utcIso);

    // America/New_York during EDT (UTC-4) vs EST (UTC-5)
    const edtUtc = '2026-07-15T18:00:00.000Z';
    const wallEdt = toLocalDateTimeInput(edtUtc, 'America/New_York');
    expect(wallEdt).toBe('2026-07-15T14:00');
    expect(fromLocalDateTimeInput(wallEdt, 'America/New_York')).toBe(edtUtc);

    const estUtc = '2026-12-15T18:00:00.000Z';
    const wallEst = toLocalDateTimeInput(estUtc, 'America/New_York');
    expect(wallEst).toBe('2026-12-15T13:00');
    expect(fromLocalDateTimeInput(wallEst, 'America/New_York')).toBe(estUtc);

    // Asia/Tokyo (UTC+9)
    const jstUtc = '2026-12-27T16:15:00.000Z';
    const wallJst = toLocalDateTimeInput(jstUtc, 'Asia/Tokyo');
    expect(wallJst).toBe('2026-12-28T01:15');
    expect(fromLocalDateTimeInput(wallJst, 'Asia/Tokyo')).toBe(jstUtc);
  });

  it('evaluates optional reminders once and reports honest notification capabilities', () => {
    const rec = createActivityRecord(
      {
        workspaceId: WS,
        userId: UID,
        activityType: 'focus',
        captureMethod: 'countdown',
        metadata: { timerMode: 'countdown', targetDurationSeconds: 1800, reminderOffsetSeconds: 300 },
      },
      '2026-12-28T08:00:00.000Z'
    );
    expect(shouldFireReminder(rec, 300, Date.parse('2026-12-28T08:20:00.000Z'))).toBe(false);
    expect(shouldFireReminder(rec, 300, Date.parse('2026-12-28T08:26:00.000Z'))).toBe(true);
    expect(
      shouldFireReminder(
        { ...rec, metadata: { ...rec.metadata, reminderTriggeredAt: '2026-12-28T08:26:00.000Z' } },
        300,
        Date.parse('2026-12-28T08:27:00.000Z')
      )
    ).toBe(false);

    const caps = getNotificationCapabilities();
    expect(caps.backgroundPushSupported).toBe(false);
    expect(caps.summary.length).toBeGreaterThan(20);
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

    const page = await fetchActivityPage({ client, workspaceId: WS, userId: UID, limit: 2, offset: 0 });
    expect(capturedRange).toEqual([[0, 2]]); // Fetches limit+1 to detect hasMore
    expect(page.rows).toHaveLength(2);
    expect(page.hasMore).toBe(true);
    expect(page.error).toBeNull();

    const revRows = [
      {
        id: '00000000-0000-4000-8000-000000000099',
        workspace_id: WS,
        activity_id: '00000000-0000-4000-8000-000000000001',
        edited_by: UID,
        reason: 'Adjusted wake-up',
        previous_snapshot: { durationSeconds: 3600 },
        next_snapshot: { durationSeconds: 1800 },
        created_at: '2026-12-28T01:00:00.000Z',
      },
    ];
    const revChain: Record<string, unknown> = {};
    revChain.select = () => revChain;
    revChain.eq = () => revChain;
    revChain.order = () => revChain;
    revChain.range = () => Promise.resolve({ data: revRows, error: null });
    const revClient = { schema: () => ({ from: () => revChain }) } as unknown as SupabaseClient;
    const revPage = await fetchActivityRevisionsPage({ client: revClient, workspaceId: WS, userId: UID, limit: 10, offset: 0 });
    expect(revPage.error).toBeNull();
    expect(revPage.rows).toHaveLength(1);
    expect(revPage.rows[0].reason).toBe('Adjusted wake-up');
  });
});
