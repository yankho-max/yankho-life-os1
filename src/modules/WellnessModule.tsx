import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { todayISO } from '../lib/calculations.ts';
import { useOS } from '../lib/store.tsx';
import {
  dangerBtnClass,
  EmptyState,
  inputClass,
  labelClass,
  MetricStrip,
  PageHeader,
  Panel,
  primaryBtnClass,
} from '../components/ModulePrimitives.tsx';

export function WellnessModule() {
  const { data, upsertItem, deleteItem } = useOS();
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

  const count = data.wellnessCheckins.length;
  const avgSleep =
    count > 0
      ? (data.wellnessCheckins.reduce((s, c) => s + c.sleepHours, 0) / count).toFixed(1)
      : null;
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
    <div>
      <PageHeader
        title="Wellness"
        description="Log daily sleep, mood, energy, movement, and hydration to spot real wellbeing trends."
      />

      <MetricStrip
        items={[
          { label: 'Total Check-ins', value: String(count) },
          { label: 'Avg Sleep', value: avgSleep ? `${avgSleep} h` : '—' },
          { label: 'Avg Mood', value: avgMood ? `${avgMood} / 5` : '—' },
          { label: 'Avg Movement', value: avgMovement !== null ? `${avgMovement} min` : '—' },
        ]}
      />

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
    </div>
  );
}
