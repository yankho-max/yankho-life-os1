import React, { useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Moon,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import {
  ACTIVITY_TYPE_META,
  fromLocalDateTimeInput,
  parseNaturalLanguageActivity,
  toLocalDateTimeInput,
  type ParsedActivityProposal,
} from '../lib/activityEngine.ts';
import { useOS } from '../lib/store.tsx';
import type { ActivityTimerMode, ActivityType } from '../types/os.ts';
import {
  inputClass,
  labelClass,
  primaryBtnClass,
  secondaryBtnClass,
} from './ModulePrimitives.tsx';

type CaptureTab = 'timer' | 'sleep' | 'manual' | 'natural' | 'interruption';

const ACTIVITY_TYPES: ActivityType[] = [
  'study',
  'focus',
  'sleep',
  'exercise',
  'reading',
  'break',
  'personal',
  'custom',
];

export function QuickCaptureModal({ onClose }: { onClose: () => void }) {
  const {
    data,
    startActivitySession,
    completeActivitySession,
    recordActivityInterruption,
  } = useOS();

  const [tab, setTab] = useState<CaptureTab>('timer');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Timer tab state
  const [timerType, setTimerType] = useState<ActivityType>('focus');
  const [timerMode, setTimerMode] = useState<ActivityTimerMode>('stopwatch');
  const [timerTitle, setTimerTitle] = useState('');
  const [targetMinutes, setTargetMinutes] = useState('45');
  const [selectedCourseId, setSelectedCourseId] = useState('');
  const [allowDuplicate, setAllowDuplicate] = useState(false);

  // Manual entry tab state
  const [manualType, setManualType] = useState<ActivityType>('study');
  const [manualTitle, setManualTitle] = useState('');
  const [manualStart, setManualStart] = useState(() =>
    toLocalDateTimeInput(new Date(Date.now() - 60 * 60_000).toISOString(), data.activityPreferences.timezone)
  );
  const [manualEnd, setManualEnd] = useState(() =>
    toLocalDateTimeInput(new Date().toISOString(), data.activityPreferences.timezone)
  );
  const [manualQuality, setManualQuality] = useState('');
  const [manualNotes, setManualNotes] = useState('');

  // Interruption tab state
  const activeTimers = data.activities.filter((a) => a.status === 'active' || a.status === 'paused');
  const [intTargetId, setIntTargetId] = useState(activeTimers[0]?.id ?? '');
  const [intNote, setIntNote] = useState('');
  const [intMinutes, setIntMinutes] = useState('5');

  // Natural language tab state
  const [nlText, setNlText] = useState('');
  const [proposal, setProposal] = useState<ParsedActivityProposal | null>(null);

  const activeSleep = data.activities.find(
    (a) => a.activityType === 'sleep' && (a.status === 'active' || a.status === 'paused')
  );

  const handleStartTimer = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const course = data.courses.find((c) => c.id === selectedCourseId);
    const isCountdown = timerMode === 'countdown' || timerMode === 'pomodoro' || timerMode === 'focus';
    const targetSec = isCountdown
      ? timerMode === 'pomodoro'
        ? data.activityPreferences.pomodoroWorkMinutes * 60
        : Math.max(60, (Number(targetMinutes) || 25) * 60)
      : null;

    const res = startActivitySession({
      activityType: timerMode === 'sleep' ? 'sleep' : timerType,
      title:
        timerTitle.trim() ||
        (course ? `Study ${course.code}` : ACTIVITY_TYPE_META[timerType].label),
      contextModule: course ? 'academics' : ACTIVITY_TYPE_META[timerType].defaultModule,
      contextRefId: course?.id ?? null,
      captureMethod:
        timerMode === 'pomodoro'
          ? 'pomodoro'
          : timerMode === 'countdown'
          ? 'countdown'
          : 'timer',
      sourceClass: 'timer_derived',
      allowDuplicate,
      metadata: {
        timerMode,
        targetDurationSeconds: targetSec,
        plannedMinutes: targetSec ? Math.round(targetSec / 60) : null,
        pomodoroPhase: timerMode === 'pomodoro' ? 'work' : undefined,
        pomodoroCycle: timerMode === 'pomodoro' ? 1 : undefined,
        pomodoroWorkMinutes: data.activityPreferences.pomodoroWorkMinutes,
        pomodoroBreakMinutes: data.activityPreferences.pomodoroBreakMinutes,
        courseId: course?.id ?? null,
        courseCode: course?.code ?? null,
      },
    });
    if (!res.ok) {
      setErrorMsg(res.error ?? 'Could not start timer.');
      return;
    }
    onClose();
  };

  const handleManualLog = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const startIso = fromLocalDateTimeInput(manualStart, data.activityPreferences.timezone);
    const endIso = fromLocalDateTimeInput(manualEnd, data.activityPreferences.timezone);
    if (!startIso || !endIso || Date.parse(endIso) < Date.parse(startIso)) {
      setErrorMsg('End time must be valid and after start time.');
      return;
    }
    startActivitySession({
      activityType: manualType,
      title: manualTitle.trim() || ACTIVITY_TYPE_META[manualType].label,
      startedAt: startIso,
      endedAt: endIso,
      status: 'completed',
      captureMethod: 'manual',
      sourceClass: 'raw_user',
      qualityRating: manualQuality ? Math.min(5, Math.max(1, Number(manualQuality))) : null,
      notes: manualNotes.trim(),
      allowDuplicate: true,
    });
    onClose();
  };

  const handleParseNL = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!nlText.trim()) return;
    setProposal(parseNaturalLanguageActivity(nlText, data.courses));
  };

  const handleConfirmProposal = () => {
    if (!proposal) return;
    const isCompleted = Boolean(proposal.endedAt);
    const res = startActivitySession({
      activityType: proposal.activityType,
      title: proposal.title,
      contextModule: proposal.courseId ? 'academics' : ACTIVITY_TYPE_META[proposal.activityType].defaultModule,
      contextRefId: proposal.courseId,
      startedAt: proposal.startedAt,
      endedAt: proposal.endedAt,
      status: isCompleted ? 'completed' : 'active',
      captureMethod: 'ai_proposed',
      sourceClass: 'ai_proposed',
      qualityRating: proposal.qualityRating,
      allowDuplicate: isCompleted,
      metadata: {
        timerMode: proposal.timerMode,
        targetDurationSeconds:
          !isCompleted && proposal.durationMinutes ? proposal.durationMinutes * 60 : null,
        plannedMinutes: proposal.durationMinutes,
        courseId: proposal.courseId,
        courseCode: proposal.courseCode,
        provenance: 'natural_language_quick_capture',
        confidence: proposal.confidence,
        uncertaintyNotes: proposal.uncertaintyNotes,
        rawInput: proposal.rawInput,
      },
    });
    if (!res.ok) {
      setErrorMsg(res.error ?? 'Could not save activity proposal.');
      return;
    }
    onClose();
  };

  const handleInterruption = (e: React.FormEvent) => {
    e.preventDefault();
    const target = intTargetId || activeTimers[0]?.id;
    if (!target) {
      setErrorMsg('No active timer found to attach an interruption.');
      return;
    }
    recordActivityInterruption(target, intNote.trim() || 'Interruption', (Number(intMinutes) || 0) * 60);
    setSuccessMsg('Interruption logged on active session.');
    setIntNote('');
    window.setTimeout(onClose, 500);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Quick Capture"
        className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1525] shadow-xl overflow-hidden max-h-[90vh] flex flex-col"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Quick Capture
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Saved locally first and queued for Supabase sync. Timezone: {data.activityPreferences.timezone}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close quick capture"
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex border-b border-slate-200 dark:border-slate-800 px-3 gap-1 overflow-x-auto bg-slate-50 dark:bg-slate-900/40">
          {(
            [
              ['timer', 'Timer', Clock],
              ['sleep', 'Sleep', Moon],
              ['manual', 'Manual', Plus],
              ['natural', 'Describe', Sparkles],
              ['interruption', 'Interrupt', AlertTriangle],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                setErrorMsg(null);
              }}
              className={`flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                tab === id
                  ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {errorMsg && (
            <div className="rounded-lg border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              {errorMsg}
            </div>
          )}
          {successMsg && (
            <div className="rounded-lg border border-emerald-300 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
              {successMsg}
            </div>
          )}

          {tab === 'timer' && (
            <form onSubmit={handleStartTimer} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass} htmlFor="qc-type">Activity</label>
                  <select
                    id="qc-type"
                    value={timerType}
                    onChange={(e) => setTimerType(e.target.value as ActivityType)}
                    className={inputClass}
                  >
                    {ACTIVITY_TYPES.map((t) => (
                      <option key={t} value={t}>{ACTIVITY_TYPE_META[t].label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="qc-mode">Timer mode</label>
                  <select
                    id="qc-mode"
                    value={timerMode}
                    onChange={(e) => setTimerMode(e.target.value as ActivityTimerMode)}
                    className={inputClass}
                  >
                    <option value="stopwatch">Stopwatch</option>
                    <option value="countdown">Countdown</option>
                    <option value="focus">Focus Block</option>
                    <option value="pomodoro">Pomodoro ({data.activityPreferences.pomodoroWorkMinutes}m)</option>
                    <option value="sleep">Sleep Timer</option>
                    <option value="custom">Custom</option>
                  </select>
                </div>
              </div>

              <div>
                <label className={labelClass} htmlFor="qc-title">Title (optional)</label>
                <input
                  id="qc-title"
                  value={timerTitle}
                  onChange={(e) => setTimerTitle(e.target.value)}
                  placeholder="e.g. Dynamic Programming revision"
                  className={inputClass}
                />
              </div>

              {(timerMode === 'countdown' || timerMode === 'focus') && (
                <div>
                  <label className={labelClass} htmlFor="qc-target">Target duration (minutes)</label>
                  <input
                    id="qc-target"
                    type="number"
                    min={1}
                    max={720}
                    value={targetMinutes}
                    onChange={(e) => setTargetMinutes(e.target.value)}
                    className={`${inputClass} font-mono tabular-nums`}
                  />
                </div>
              )}

              {timerType === 'study' && data.courses.length > 0 && (
                <div>
                  <label className={labelClass} htmlFor="qc-course">Link course (optional)</label>
                  <select
                    id="qc-course"
                    value={selectedCourseId}
                    onChange={(e) => setSelectedCourseId(e.target.value)}
                    className={inputClass}
                  >
                    <option value="">No specific course</option>
                    {data.courses.map((c) => (
                      <option key={c.id} value={c.id}>{c.code} — {c.title}</option>
                    ))}
                  </select>
                </div>
              )}

              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                <input
                  type="checkbox"
                  checked={allowDuplicate}
                  onChange={(e) => setAllowDuplicate(e.target.checked)}
                />
                Allow running alongside another active timer
              </label>

              <button type="submit" className={`${primaryBtnClass} w-full`}>
                <Clock className="w-4 h-4" />
                <span>Start Timer</span>
              </button>
            </form>
          )}

          {tab === 'sleep' && (
            <div className="space-y-4">
              {activeSleep ? (
                <div className="rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50 dark:bg-indigo-950/30 p-4 space-y-3">
                  <div className="text-sm font-medium text-indigo-900 dark:text-indigo-200">
                    Sleep timer currently active
                  </div>
                  <p className="text-xs text-indigo-700 dark:text-indigo-300">
                    Started {new Date(activeSleep.startedAt).toLocaleString()}. Stop now to record wake-up.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      completeActivitySession(activeSleep.id);
                      onClose();
                    }}
                    className={`${primaryBtnClass} w-full`}
                  >
                    Stop Sleep & Log Wake-up
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Start an overnight sleep timer now (safe across reloads and midnight) or switch to Manual to log past sleep.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      const res = startActivitySession({
                        activityType: 'sleep',
                        title: 'Overnight Sleep',
                        captureMethod: 'timer',
                        metadata: { timerMode: 'sleep' },
                      });
                      if (!res.ok) {
                        setErrorMsg(res.error ?? 'Could not start sleep timer.');
                        return;
                      }
                      onClose();
                    }}
                    className={`${primaryBtnClass} w-full`}
                  >
                    <Moon className="w-4 h-4" />
                    <span>Start Sleep Now</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {tab === 'manual' && (
            <form onSubmit={handleManualLog} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass} htmlFor="qm-type">Category</label>
                  <select
                    id="qm-type"
                    value={manualType}
                    onChange={(e) => setManualType(e.target.value as ActivityType)}
                    className={inputClass}
                  >
                    {ACTIVITY_TYPES.map((t) => (
                      <option key={t} value={t}>{ACTIVITY_TYPE_META[t].label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="qm-qual">Quality (1–5)</label>
                  <input
                    id="qm-qual"
                    type="number"
                    min={1}
                    max={5}
                    value={manualQuality}
                    onChange={(e) => setManualQuality(e.target.value)}
                    placeholder="Optional"
                    className={inputClass}
                  />
                </div>
              </div>
              <div>
                <label className={labelClass} htmlFor="qm-title">Title</label>
                <input
                  id="qm-title"
                  value={manualTitle}
                  onChange={(e) => setManualTitle(e.target.value)}
                  placeholder="Completed session description"
                  className={inputClass}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={labelClass} htmlFor="qm-start">Started</label>
                  <input
                    id="qm-start"
                    type="datetime-local"
                    required
                    value={manualStart}
                    onChange={(e) => setManualStart(e.target.value)}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="qm-end">Ended</label>
                  <input
                    id="qm-end"
                    type="datetime-local"
                    required
                    value={manualEnd}
                    onChange={(e) => setManualEnd(e.target.value)}
                    className={inputClass}
                  />
                </div>
              </div>
              <div>
                <label className={labelClass} htmlFor="qm-notes">Notes</label>
                <textarea
                  id="qm-notes"
                  rows={2}
                  value={manualNotes}
                  onChange={(e) => setManualNotes(e.target.value)}
                  className={inputClass}
                />
              </div>
              <button type="submit" className={`${primaryBtnClass} w-full`}>
                Save Completed Activity
              </button>
            </form>
          )}

          {tab === 'natural' && (
            <div className="space-y-3">
              <form onSubmit={handleParseNL} className="space-y-3">
                <div>
                  <label className={labelClass} htmlFor="qn-text">Describe naturally</label>
                  <textarea
                    id="qn-text"
                    rows={2}
                    value={nlText}
                    onChange={(e) => setNlText(e.target.value)}
                    placeholder="e.g. Studied CS301 for 90 min quality 4/5"
                    className={inputClass}
                  />
                </div>
                <button type="submit" className={`${secondaryBtnClass} w-full`}>
                  <Sparkles className="w-4 h-4" />
                  <span>Parse Proposed Record</span>
                </button>
              </form>

              {proposal && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      Proposed Record ({ACTIVITY_TYPE_META[proposal.activityType].label})
                    </span>
                    <span className="uppercase tracking-wide text-[10px] font-medium px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                      Confidence: {proposal.confidence}
                    </span>
                  </div>
                  <div className="text-slate-700 dark:text-slate-300">
                    <div>Title: {proposal.title}</div>
                    <div>
                      Duration: {proposal.durationMinutes ? `${proposal.durationMinutes} min` : 'Unspecified'}
                      {proposal.courseCode ? ` · Course: ${proposal.courseCode}` : ''}
                      {proposal.qualityRating ? ` · Quality: ${proposal.qualityRating}/5` : ''}
                    </div>
                    <div>Mode: {proposal.endedAt ? 'Completed log' : `Start ${proposal.timerMode}`}</div>
                  </div>
                  {proposal.uncertaintyNotes.length > 0 && (
                    <div className="text-amber-700 dark:text-amber-300 space-y-0.5 pt-1">
                      {proposal.uncertaintyNotes.map((n, i) => (
                        <div key={i}>• {n}</div>
                      ))}
                    </div>
                  )}
                  {proposal.clarificationQuestion && (
                    <div className="text-blue-700 dark:text-blue-300 font-medium pt-1">
                      Clarification: {proposal.clarificationQuestion}
                    </div>
                  )}
                  <div className="pt-2 flex gap-2">
                    <button
                      type="button"
                      onClick={handleConfirmProposal}
                      className={`${primaryBtnClass} flex-1`}
                    >
                      Confirm & Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setProposal(null)}
                      className={secondaryBtnClass}
                    >
                      Edit
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'interruption' && (
            <form onSubmit={handleInterruption} className="space-y-3">
              {activeTimers.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No active timer running right now. Start a timer first to log interruptions against it.
                </p>
              ) : (
                <>
                  <div>
                    <label className={labelClass} htmlFor="qi-timer">Active session</label>
                    <select
                      id="qi-timer"
                      value={intTargetId || activeTimers[0]?.id || ''}
                      onChange={(e) => setIntTargetId(e.target.value)}
                      className={inputClass}
                    >
                      {activeTimers.map((t) => (
                        <option key={t.id} value={t.id}>
                          {ACTIVITY_TYPE_META[t.activityType].label} — {t.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="qi-note">Reason / note</label>
                    <input
                      id="qi-note"
                      required
                      value={intNote}
                      onChange={(e) => setIntNote(e.target.value)}
                      placeholder="Phone call, message, noise..."
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="qi-min">Approx. minutes lost</label>
                    <input
                      id="qi-min"
                      type="number"
                      min={0}
                      max={240}
                      value={intMinutes}
                      onChange={(e) => setIntMinutes(e.target.value)}
                      className={`${inputClass} font-mono tabular-nums`}
                    />
                  </div>
                  <button type="submit" className={`${primaryBtnClass} w-full`}>
                    Log Interruption
                  </button>
                </>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
