import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  Check,
  Pause,
  Play,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  ACTIVITY_TYPE_META,
  computeActiveSeconds,
  computeRemainingSeconds,
  formatDurationHMS,
  getActiveTimers,
  getNotificationCapabilities,
  isCountdownExpired,
  shouldFireReminder,
  triggerTimerAlert,
} from '../lib/activityEngine.ts';
import { useOS } from '../lib/store.tsx';

export function ActiveTimerBar() {
  const {
    data,
    pauseActivitySession,
    resumeActivitySession,
    completeActivitySession,
    discardActivitySession,
    resetActivityCountdown,
    recordActivityInterruption,
    updateActivityPreferences,
    markActivityAlertTriggered,
    markActivityReminderTriggered,
    advancePomodoroSession,
  } = useOS();

  const activeTimers = getActiveTimers(data.activities);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [interruptOpenFor, setInterruptOpenFor] = useState<string | null>(null);
  const [interruptNote, setInterruptNote] = useState('');

  // Tick strictly updates reference timestamp `nowMs`; duration is NEVER counted by ticks
  useEffect(() => {
    if (activeTimers.length === 0) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activeTimers.length]);

  // Fire optional countdown/Pomodoro completion & reminder alerts once per run (survives page reload)
  useEffect(() => {
    for (const timer of activeTimers) {
      const reminderSec = timer.metadata.reminderOffsetSeconds ?? 0;
      if (reminderSec > 0 && shouldFireReminder(timer, reminderSec, nowMs)) {
        const triggeredIso = new Date(nowMs).toISOString();
        markActivityReminderTriggered(timer.id, triggeredIso);
        triggerTimerAlert(
          'Upcoming timer completion',
          `${timer.title} has about ${Math.ceil(reminderSec / 60)} min remaining.`,
          {
            alertsEnabled: data.activityPreferences.alertsEnabled,
            soundEnabled: data.activityPreferences.soundEnabled,
            tag: `yankho-reminder-${timer.id}`,
          }
        );
      }

      if (isCountdownExpired(timer, nowMs) && !timer.metadata.alertTriggeredAt) {
        const triggeredIso = new Date(nowMs).toISOString();
        markActivityAlertTriggered(timer.id, triggeredIso);
        const isPomodoro = timer.metadata.timerMode === 'pomodoro';
        const phase = timer.metadata.pomodoroPhase ?? 'work';
        triggerTimerAlert(
          isPomodoro
            ? phase === 'work'
              ? 'Pomodoro focus complete'
              : 'Break complete'
            : 'Timer complete',
          `${timer.title} (${ACTIVITY_TYPE_META[timer.activityType].label}) has reached its target.`,
          {
            alertsEnabled: data.activityPreferences.alertsEnabled,
            soundEnabled: data.activityPreferences.soundEnabled,
            tag: `yankho-complete-${timer.id}`,
          }
        );
      }
    }
  }, [
    activeTimers,
    nowMs,
    data.activityPreferences.alertsEnabled,
    data.activityPreferences.soundEnabled,
    markActivityAlertTriggered,
    markActivityReminderTriggered,
  ]);

  if (activeTimers.length === 0) return null;

  const notifCaps = getNotificationCapabilities();

  const toggleAlerts = async () => {
    const next = !data.activityPreferences.alertsEnabled;
    if (next && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      try {
        await Notification.requestPermission();
      } catch {
        // Ignore blocked permission requests inside iframes
      }
    }
    updateActivityPreferences({ alertsEnabled: next, soundEnabled: next });
  };

  return (
    <div
      role="region"
      aria-label="Active timers"
      className="sticky top-14 md:top-16 z-20 border-b border-slate-200 dark:border-slate-800 bg-slate-900 dark:bg-slate-950 text-white px-4 sm:px-6 lg:px-8 py-2"
    >
      <div className="max-w-7xl mx-auto space-y-2">
        {activeTimers.map((timer) => {
          const meta = ACTIVITY_TYPE_META[timer.activityType];
          const elapsed = computeActiveSeconds(timer, nowMs);
          const remaining = computeRemainingSeconds(timer, nowMs);
          const expired = remaining !== null && remaining <= 0;
          const isCountdown = remaining !== null;
          const displayTime = formatDurationHMS(isCountdown ? remaining : elapsed);
          const interruptionsCount = (timer.metadata.interruptions ?? []).length;

          return (
            <div key={timer.id} className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3 min-w-0">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: expired ? '#f59e0b' : timer.status === 'active' ? meta.color : '#64748b' }}
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-slate-300 uppercase tracking-wide">
                      {meta.label}
                      {timer.metadata.timerMode === 'pomodoro' && timer.metadata.pomodoroPhase
                        ? ` · ${timer.metadata.pomodoroPhase.replace('_', ' ')}`
                        : ''}
                    </span>
                    <span className="text-sm font-medium truncate">{timer.title}</span>
                    {interruptionsCount > 0 && (
                      <span className="text-[11px] font-mono text-amber-300 tabular-nums">
                        {interruptionsCount} int.
                      </span>
                    )}
                    {expired && (
                      <span className="text-[11px] font-medium text-amber-300">Target reached</span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  className={`font-mono tabular-nums text-sm font-semibold mr-2 ${
                    expired ? 'text-amber-300' : 'text-white'
                  }`}
                >
                  {isCountdown ? `-${displayTime}` : displayTime}
                </span>

                {timer.status === 'active' ? (
                  <button
                    type="button"
                    onClick={() => pauseActivitySession(timer.id)}
                    aria-label="Pause timer"
                    title="Pause"
                    className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-md bg-slate-800 hover:bg-slate-700 text-slate-100 cursor-pointer"
                  >
                    <Pause className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => resumeActivitySession(timer.id)}
                    aria-label="Resume timer"
                    title="Resume"
                    className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-md bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                  </button>
                )}

                {isCountdown && (
                  <button
                    type="button"
                    onClick={() => resetActivityCountdown(timer.id)}
                    aria-label="Reset countdown"
                    title="Reset countdown"
                    className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() =>
                    setInterruptOpenFor((prev) => (prev === timer.id ? null : timer.id))
                  }
                  aria-label="Record interruption"
                  title="Log interruption"
                  className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-md bg-slate-800 hover:bg-slate-700 text-amber-300 cursor-pointer"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={toggleAlerts}
                  aria-label={data.activityPreferences.alertsEnabled ? 'Mute alerts' : 'Enable alerts'}
                  title={data.activityPreferences.alertsEnabled ? 'Alerts on' : 'Alerts off'}
                  className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                >
                  {data.activityPreferences.alertsEnabled ? (
                    <Bell className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <BellOff className="w-3.5 h-3.5" />
                  )}
                </button>

                {expired && timer.metadata.timerMode === 'pomodoro' && (
                  <button
                    type="button"
                    onClick={() => {
                      const res = advancePomodoroSession(timer.id);
                      if (res) {
                        triggerTimerAlert(
                          res.nextPhase === 'work'
                            ? 'Focus phase started'
                            : res.nextPhase === 'long_break'
                            ? 'Long break started'
                            : 'Short break started',
                          res.next.title,
                          {
                            alertsEnabled: data.activityPreferences.alertsEnabled,
                            soundEnabled: data.activityPreferences.soundEnabled,
                            tag: `yankho-pomo-${res.next.id}`,
                          }
                        );
                      }
                    }}
                    className="px-2.5 min-h-[32px] flex items-center gap-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
                  >
                    <span>
                      {timer.metadata.pomodoroPhase === 'work'
                        ? (timer.metadata.pomodoroCycle ?? 1) % 4 === 0
                          ? 'Long break'
                          : 'Start break'
                        : 'Next focus'}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => completeActivitySession(timer.id)}
                  aria-label="Complete and save timer"
                  title="Complete & save"
                  className="px-2.5 min-h-[32px] flex items-center gap-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Finish</span>
                </button>

                <button
                  type="button"
                  onClick={() => discardActivitySession(timer.id)}
                  aria-label="Discard timer"
                  title="Discard"
                  className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-md bg-slate-800 hover:bg-red-900/70 text-slate-300 hover:text-red-200 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              {interruptOpenFor === timer.id && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    recordActivityInterruption(timer.id, interruptNote || 'Brief interruption');
                    setInterruptNote('');
                    setInterruptOpenFor(null);
                  }}
                  className="w-full flex items-center gap-2 pt-1"
                >
                  <input
                    autoFocus
                    value={interruptNote}
                    onChange={(e) => setInterruptNote(e.target.value)}
                    placeholder="What interrupted this session?"
                    className="flex-1 rounded-md bg-slate-800 border border-slate-700 px-2.5 py-1.5 text-xs text-white placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-amber-400"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-medium cursor-pointer"
                  >
                    Record
                  </button>
                  <button
                    type="button"
                    onClick={() => setInterruptOpenFor(null)}
                    className="px-2 py-1.5 text-xs text-slate-300 hover:text-white cursor-pointer"
                  >
                    Cancel
                  </button>
                </form>
              )}
            </div>
          );
        })}
        {data.activityPreferences.alertsEnabled && (
          <p className="text-[11px] text-slate-400">
            {notifCaps.summary}
          </p>
        )}
      </div>
    </div>
  );
}
