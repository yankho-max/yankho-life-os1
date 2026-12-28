import React, { useState } from 'react';
import { Edit3, Moon, Plus, Sun, Trash2 } from 'lucide-react';
import { todayISO } from '../lib/calculations.ts';
import {
  computeActiveSeconds,
  computeSleepSummary,
  formatDateTimeInTimezone,
  formatDurationShort,
  fromLocalDateTimeInput,
  SOURCE_CLASS_LABELS,
  toLocalDateTimeInput,
} from '../lib/activityEngine.ts';
import { useOS } from '../lib/store.tsx';
import type { ActivityRecord } from '../types/os.ts';
import { ActivityCorrectionModal } from '../components/ActivityCorrectionModal.tsx';
import {
  dangerBtnClass,
  EmptyState,
  inputClass,
  labelClass,
  MetricStrip,
  PageHeader,
  Panel,
  primaryBtnClass,
  secondaryBtnClass,
} from '../components/ModulePrimitives.tsx';

export function WellnessModule() {
  const {
    data,
    upsertItem,
    deleteItem,
    startActivitySession,
    completeActivitySession,
    updateActivityPreferences,
  } = useOS();

  const tz = data.activityPreferences.timezone;
  const sleepSummary = computeSleepSummary(
    data.activities,
    data.wellnessCheckins,
    data.activityPreferences
  );

  // Active overnight sleep timer
  const activeSleep = data.activities.find(
    (a) => a.activityType === 'sleep' && (a.status === 'active' || a.status === 'paused')
  );

  // Manual sleep entry state
  const [bedtimeInput, setBedtimeInput] = useState(() =>
    toLocalDateTimeInput(new Date(Date.now() - 8 * 3600_000).toISOString(), tz)
  );
  const [wakeInput, setWakeInput] = useState(() =>
    toLocalDateTimeInput(new Date().toISOString(), tz)
  );
  const [sleepQuality, setSleepQuality] = useState('4');
  const [restedness, setRestedness] = useState('4');
  const [sleepNote, setSleepNote] = useState('');
  const [sleepError, setSleepError] = useState<string | null>(null);
  const [editingSleep, setEditingSleep] = useState<ActivityRecord | null>(null);

  // Daily check-in state (preserved)
  const [loggedOn, setLoggedOn] = useState(todayISO());
  const [sleepHours, setSleepHours] = useState('7.5');
  const [mood, setMood] = useState('4');
  const [energy, setEnergy] = useState('4');
  const [movementMinutes, setMovementMinutes] = useState('30');
  const [hydrationLiters, setHydrationLiters] = useState('2.0');
  const [notes, setNotes] = useState('');

  const handleLog = (e: React.FormEvent) => {
    e.preventDefault();
    upsertItem('wellnessCheckins', {
      loggedOn,
      sleepHours: Number(sleepHours) || 0,
      mood: Math.min(5, Math.max(1, Number(mood) || 3)),
      energy: Math.min(5, Math.max(1, Number(energy) || 3)),
      movementMinutes: Number(movementMinutes) || 0,
      hydrationLiters: Number(hydrationLiters) || 0,
      notes: notes.trim(),
    });
    setNotes('');
  };

  const handleStartSleep = () => {
    setSleepError(null);
    const res = startActivitySession({
      activityType: 'sleep',
      title: 'Overnight Sleep',
      captureMethod: 'timer',
      metadata: { timerMode: 'sleep' },
    });
    if (!res.ok) setSleepError(res.error ?? 'Could not start sleep timer.');
  };

  const handleStopSleep = () => {
    if (!activeSleep) return;
    completeActivitySession(activeSleep.id, {
      qualityRating: Number(sleepQuality) || null,
      notes: sleepNote.trim(),
      metadataPatch: { restednessRating: Number(restedness) || null },
    });
    setSleepNote('');
  };

  const handleManualSleep = (e: React.FormEvent) => {
    e.preventDefault();
    setSleepError(null);
    const startIso = fromLocalDateTimeInput(bedtimeInput, tz);
    const endIso = fromLocalDateTimeInput(wakeInput, tz);
    if (!startIso || !endIso || Date.parse(endIso) <= Date.parse(startIso)) {
      setSleepError('Wake-up time must be after bedtime.');
      return;
    }
    startActivitySession({
      activityType: 'sleep',
      title: 'Sleep Session',
      startedAt: startIso,
      endedAt: endIso,
      status: 'completed',
      captureMethod: 'manual',
      sourceClass: 'raw_user',
      qualityRating: sleepQuality ? Math.min(5, Math.max(1, Number(sleepQuality))) : null,
      notes: sleepNote.trim(),
      allowDuplicate: true,
      metadata: {
        restednessRating: restedness ? Math.min(5, Math.max(1, Number(restedness))) : null,
      },
    });
    setSleepNote('');
  };

  const sleepSessions = data.activities
    .filter((a) => a.activityType === 'sleep' && a.status !== 'discarded')
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));

  const count = data.wellnessCheckins.length;
  const avgMood =
    count > 0
      ? (data.wellnessCheckins.reduce((s, c) => s + c.mood, 0) / count).toFixed(1)
      : null;
  const avgMovement =
    count > 0
      ? Math.round(data.wellnessCheckins.reduce((s, c) => s + c.movementMinutes, 0) / count)
      : null;

  const sorted = [...data.wellnessCheckins].sort((a, b) => b.loggedOn.localeCompare(a.loggedOn));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Wellness & Sleep"
        description="Track overnight sleep sessions, daily check-ins, mood, energy, movement, and observational correlations."
      />

      <MetricStrip
        items={[
          {
            label: 'Last Sleep',
            value: sleepSummary.lastNightMinutes !== null ? formatDurationShort(sleepSummary.lastNightMinutes * 60) : '—',
            note: sleepSummary.targetProgressPct !== null ? `${sleepSummary.targetProgressPct}% of target` : undefined,
          },
          {
            label: 'Avg Sleep',
            value: sleepSummary.avgDurationMinutes !== null ? formatDurationShort(sleepSummary.avgDurationMinutes * 60) : '—',
            note: `Target ${formatDurationShort(sleepSummary.targetMinutes * 60)}`,
          },
          {
            label: '7-Day Sleep Debt',
            value:
              sleepSummary.totalSessions > 0
                ? `${sleepSummary.weeklyDebtMinutes > 0 ? '+' : ''}${formatDurationShort(Math.abs(sleepSummary.weeklyDebtMinutes) * 60)}`
                : '—',
            note: sleepSummary.weeklyDebtMinutes > 0 ? 'Below target' : sleepSummary.weeklyDebtMinutes < 0 ? 'Surplus' : undefined,
          },
          {
            label: 'Avg Mood / Move',
            value: avgMood ? `${avgMood}/5` : '—',
            note: avgMovement !== null ? `${avgMovement} min/day` : undefined,
          },
        ]}
      />

      {/* Sleep Tracking Engine */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Panel
          title="Sleep Tracker"
          subtitle={`Self-reported logs · ${tz}`}
        >
          <div className="space-y-4">
            {sleepError && (
              <div className="rounded-lg border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                {sleepError}
              </div>
            )}

            {activeSleep ? (
              <div className="rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50 dark:bg-indigo-950/30 p-3 space-y-3">
                <div className="text-xs font-semibold text-indigo-900 dark:text-indigo-200">
                  Overnight session running
                </div>
                <div className="text-xs text-indigo-700 dark:text-indigo-300 font-mono tabular-nums">
                  Bedtime: {formatDateTimeInTimezone(activeSleep.startedAt, tz)}
                </div>
                <button type="button" onClick={handleStopSleep} className={`${primaryBtnClass} w-full`}>
                  <Sun className="w-4 h-4" />
                  <span>Stop Sleep & Wake Up</span>
                </button>
              </div>
            ) : (
              <button type="button" onClick={handleStartSleep} className={`${primaryBtnClass} w-full`}>
                <Moon className="w-4 h-4" />
                <span>Start Sleep Now</span>
              </button>
            )}

            <form onSubmit={handleManualSleep} className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="text-xs font-medium text-slate-600 dark:text-slate-300">
                Manual Sleep Log
              </div>
              <div>
                <label className={labelClass} htmlFor="sl-bed">Bedtime</label>
                <input id="sl-bed" type="datetime-local" value={bedtimeInput} onChange={(e) => setBedtimeInput(e.target.value)} className={inputClass} />
              </div>
              <div>
                <label className={labelClass} htmlFor="sl-wake">Wake-up</label>
                <input id="sl-wake" type="datetime-local" value={wakeInput} onChange={(e) => setWakeInput(e.target.value)} className={inputClass} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass} htmlFor="sl-q">Quality (1–5)</label>
                  <input id="sl-q" type="number" min={1} max={5} value={sleepQuality} onChange={(e) => setSleepQuality(e.target.value)} className={inputClass} />
                </div>
                <div>
                  <label className={labelClass} htmlFor="sl-r">Rested (1–5)</label>
                  <input id="sl-r" type="number" min={1} max={5} value={restedness} onChange={(e) => setRestedness(e.target.value)} className={inputClass} />
                </div>
              </div>
              <div>
                <label className={labelClass} htmlFor="sl-note">Notes</label>
                <input id="sl-note" value={sleepNote} onChange={(e) => setSleepNote(e.target.value)} placeholder="Interruptions, dreams, late caffeine" className={inputClass} />
              </div>
              <button type="submit" className={`${secondaryBtnClass} w-full`}>
                <Plus className="w-4 h-4" />
                <span>Log Sleep Session</span>
              </button>
            </form>

            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
              <label htmlFor="sl-target" className="text-slate-600 dark:text-slate-400">
                Daily target (min)
              </label>
              <input
                id="sl-target"
                type="number"
                min={180}
                max={780}
                step={15}
                value={data.activityPreferences.sleepTargetMinutes}
                onChange={(e) =>
                  updateActivityPreferences({
                    sleepTargetMinutes: Math.max(180, Math.min(780, Number(e.target.value) || 480)),
                  })
                }
                className="w-24 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-right font-mono tabular-nums"
              />
            </div>
          </div>
        </Panel>

        <div className="lg:col-span-2 space-y-6">
          <Panel
            title="Sleep Sessions & Consistency"
            subtitle={
              sleepSummary.bedtimeConsistencyMinutes !== null
                ? `Bedtime spread ±${sleepSummary.bedtimeConsistencyMinutes}m · Wake spread ±${sleepSummary.wakeConsistencyMinutes ?? '—'}m`
                : 'Log at least 2 sessions to compute bedtime/wake consistency'
            }
          >
            {sleepSummary.incompleteCount > 0 && (
              <div className="mb-3 rounded-lg border border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                {sleepSummary.incompleteCount} incomplete or unusually long sleep session(s) need review or correction.
              </div>
            )}

            {sleepSessions.length === 0 ? (
              <EmptyState
                title="No sleep sessions recorded"
                description="Use Start Sleep Now at bedtime or enter a past session manually."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                      <th className="py-2 text-left font-medium">Window</th>
                      <th className="py-2 text-right font-medium">Duration</th>
                      <th className="py-2 text-right font-medium">Quality</th>
                      <th className="py-2 text-right font-medium">Source</th>
                      <th className="py-2 text-right font-medium sr-only">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {sleepSessions.slice(0, 14).map((s) => (
                      <tr key={s.id}>
                        <td className="py-2.5 pr-3 text-xs">
                          <div className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            {formatDateTimeInTimezone(s.startedAt, tz)} →{' '}
                            {s.endedAt ? formatDateTimeInTimezone(s.endedAt, tz) : 'Active'}
                          </div>
                          {s.notes && (
                            <div className="text-slate-500 dark:text-slate-400 mt-0.5">{s.notes}</div>
                          )}
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums text-xs">
                          {formatDurationShort(computeActiveSeconds(s))}
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums text-xs">
                          {s.qualityRating ? `${s.qualityRating}/5` : '—'}
                          {s.metadata.restednessRating ? ` · R${s.metadata.restednessRating}` : ''}
                        </td>
                        <td className="py-2.5 text-right text-[11px] text-slate-500 dark:text-slate-400">
                          {SOURCE_CLASS_LABELS[s.sourceClass]}
                        </td>
                        <td className="py-2.5 pl-3 text-right">
                          <button
                            type="button"
                            onClick={() => setEditingSleep(s)}
                            aria-label="Correct sleep session"
                            className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {sleepSummary.correlations.length > 0 && (
              <div className="mt-4 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Observed Correlations (Not Medical Measurements or Causation)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {sleepSummary.correlations.map((c) => (
                    <div
                      key={c.label}
                      className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/40 p-2.5 text-xs"
                    >
                      <div className="text-slate-500 dark:text-slate-400">{c.label}</div>
                      <div className="font-mono tabular-nums text-sm font-semibold text-slate-900 dark:text-slate-100">
                        r = {c.r > 0 ? `+${c.r}` : c.r} (n={c.sampleSize})
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <p className="mt-3 text-[11px] text-slate-500 dark:text-slate-400">
              Sleep metrics are computed from user-logged bedtime/wake timestamps and are observational records, not clinical or medical measurements.
            </p>
          </Panel>
        </div>
      </div>

      {/* Preserved Daily Wellness Check-ins */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Panel title="Daily Check-in">
          <form onSubmit={handleLog} className="space-y-3">
            <div>
              <label className={labelClass} htmlFor="w-date">Date</label>
              <input id="w-date" type="date" value={loggedOn} onChange={(e) => setLoggedOn(e.target.value)} className={inputClass} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="w-sleep">Sleep (hours)</label>
                <input id="w-sleep" type="number" step="0.1" min={0} max={24} value={sleepHours} onChange={(e) => setSleepHours(e.target.value)} className={`${inputClass} font-mono tabular-nums`} />
              </div>
              <div>
                <label className={labelClass} htmlFor="w-water">Hydration (L)</label>
                <input id="w-water" type="number" step="0.1" min={0} max={20} value={hydrationLiters} onChange={(e) => setHydrationLiters(e.target.value)} className={`${inputClass} font-mono tabular-nums`} />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className={labelClass} htmlFor="w-mood">Mood (1–5)</label>
                <input id="w-mood" type="number" min={1} max={5} value={mood} onChange={(e) => setMood(e.target.value)} className={`${inputClass} font-mono tabular-nums`} />
              </div>
              <div>
                <label className={labelClass} htmlFor="w-energy">Energy (1–5)</label>
                <input id="w-energy" type="number" min={1} max={5} value={energy} onChange={(e) => setEnergy(e.target.value)} className={`${inputClass} font-mono tabular-nums`} />
              </div>
              <div>
                <label className={labelClass} htmlFor="w-move">Move (m)</label>
                <input id="w-move" type="number" min={0} max={1440} value={movementMinutes} onChange={(e) => setMovementMinutes(e.target.value)} className={`${inputClass} font-mono tabular-nums`} />
              </div>
            </div>
            <div>
              <label className={labelClass} htmlFor="w-notes">Notes</label>
              <textarea id="w-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className={inputClass} placeholder="Recovery, workout, or reflection" />
            </div>
            <button type="submit" className={`${primaryBtnClass} w-full`}>
              <Plus className="w-4 h-4" />
              <span>Log Check-in</span>
            </button>
          </form>
        </Panel>

        <div className="lg:col-span-2">
          <Panel title="Check-in History">
            {sorted.length === 0 ? (
              <EmptyState title="No wellness check-ins logged" description="Record your first daily check-in to monitor sleep, mood, and movement." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                      <th className="py-2 text-left font-medium">Date</th>
                      <th className="py-2 text-right font-medium">Sleep</th>
                      <th className="py-2 text-right font-medium">Mood</th>
                      <th className="py-2 text-right font-medium">Energy</th>
                      <th className="py-2 text-right font-medium">Move</th>
                      <th className="py-2 text-right font-medium sr-only">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {sorted.map((entry) => (
                      <tr key={entry.id}>
                        <td className="py-3 pr-3 font-mono tabular-nums text-xs text-slate-900 dark:text-slate-100">
                          <div>{entry.loggedOn}</div>
                          {entry.notes && <div className="font-sans text-slate-500 dark:text-slate-400 mt-0.5">{entry.notes}</div>}
                        </td>
                        <td className="py-3 text-right font-mono tabular-nums text-xs">{entry.sleepHours}h</td>
                        <td className="py-3 text-right font-mono tabular-nums text-xs">{entry.mood}/5</td>
                        <td className="py-3 text-right font-mono tabular-nums text-xs">{entry.energy}/5</td>
                        <td className="py-3 text-right font-mono tabular-nums text-xs">{entry.movementMinutes}m</td>
                        <td className="py-3 pl-3 text-right">
                          <button type="button" onClick={() => deleteItem('wellnessCheckins', entry.id, entry.loggedOn)} className={dangerBtnClass}>
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      </div>

      {editingSleep && (
        <ActivityCorrectionModal
          record={editingSleep}
          onClose={() => setEditingSleep(null)}
        />
      )}
    </div>
  );
}
