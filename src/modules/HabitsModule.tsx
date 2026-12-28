import React, { useState } from 'react';
import { Check, Plus, Trash2 } from 'lucide-react';
import { calculateHabitStreak, deriveHabitCompletionRate, getLastNDates } from '../lib/calculations.ts';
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

export function HabitsModule() {
  const { data, upsertItem, deleteItem, toggleHabitEntry } = useOS();
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Focus');
  const [targetPerWeek, setTargetPerWeek] = useState(5);

  const last7 = getLastNDates(7);
  const activeHabits = data.habits.filter((h) => h.isActive);
  const rate7 = deriveHabitCompletionRate(data.habits, data.habitEntries, 7);
  const bestStreak = activeHabits.reduce(
    (max, h) => Math.max(max, calculateHabitStreak(h.id, data.habitEntries)),
    0
  );

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    upsertItem('habits', {
      name: name.trim(),
      category,
      cadence: 'daily',
      targetPerWeek,
      isActive: true,
    });
    setName('');
  };

  return (
    <div>
      <PageHeader
        title="Habits"
        description="Log daily completions and measure real consistency streaks across the last 7 days."
      />

      <MetricStrip
        items={[
          { label: 'Active Habits', value: String(activeHabits.length) },
          { label: '7-Day Completion', value: activeHabits.length > 0 ? `${rate7}%` : '—' },
          { label: 'Best Active Streak', value: `${bestStreak}d` },
          { label: 'Total Check-ins', value: String(data.habitEntries.length) },
        ]}
      />

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        <Panel title="Add Habit">
          <form onSubmit={handleAdd} className="space-y-4">
            <div>
              <label className={labelClass} htmlFor="habit-name">Habit name</label>
              <input
                id="habit-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Morning walk"
                className={inputClass}
              />
            </div>
            <div>
              <label className={labelClass} htmlFor="habit-cat">Category</label>
              <select
                id="habit-cat"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className={inputClass}
              >
                <option>Focus</option>
                <option>Wellness</option>
                <option>Growth</option>
                <option>Academics</option>
                <option>Finance</option>
              </select>
            </div>
            <div>
              <label className={labelClass} htmlFor="habit-target">Weekly target (days)</label>
              <input
                id="habit-target"
                type="number"
                min={1}
                max={7}
                value={targetPerWeek}
                onChange={(e) => setTargetPerWeek(Number(e.target.value))}
                className={inputClass}
              />
            </div>
            <button type="submit" className={`${primaryBtnClass} w-full`}>
              <Plus className="w-4 h-4" />
              <span>Create Habit</span>
            </button>
          </form>
        </Panel>

        <div className="lg:col-span-3">
          <Panel title="7-Day Consistency Matrix" subtitle="Tap any day cell to toggle completion.">
            {activeHabits.length === 0 ? (
              <EmptyState
                title="No habits registered"
                description="Add a daily habit on the left to start tracking streaks."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 pr-4 text-left font-medium">Habit</th>
                      {last7.map((d) => (
                        <th key={d} className="px-2 py-2.5 text-center font-mono tabular-nums font-medium">
                          {d.slice(8)}
                        </th>
                      ))}
                      <th className="pl-3 py-2.5 text-right font-medium">Streak</th>
                      <th className="pl-2 py-2.5 text-right font-medium sr-only">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {activeHabits.map((habit) => {
                      const streak = calculateHabitStreak(habit.id, data.habitEntries);
                      return (
                        <tr key={habit.id}>
                          <td className="py-3 pr-4">
                            <div className="font-medium text-slate-900 dark:text-slate-100">
                              {habit.name}
                            </div>
                            <div className="text-xs text-slate-500 dark:text-slate-400">
                              {habit.category} · {habit.targetPerWeek}/wk
                            </div>
                          </td>
                          {last7.map((d) => {
                            const done = data.habitEntries.some(
                              (e) => e.habitId === habit.id && e.completedOn === d
                            );
                            return (
                              <td key={d} className="px-1.5 py-2 text-center">
                                <button
                                  type="button"
                                  onClick={() => toggleHabitEntry(habit.id, d)}
                                  aria-label={`Toggle ${habit.name} on ${d}`}
                                  className={`w-9 h-9 mx-auto rounded-lg border flex items-center justify-center transition-colors cursor-pointer ${
                                    done
                                      ? 'bg-emerald-600 border-emerald-600 text-white'
                                      : 'border-slate-300 dark:border-slate-700 hover:border-blue-500'
                                  }`}
                                >
                                  {done && <Check className="w-4 h-4" />}
                                </button>
                              </td>
                            );
                          })}
                          <td className="pl-3 py-3 text-right font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300">
                            {streak}d
                          </td>
                          <td className="pl-2 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => deleteItem('habits', habit.id, habit.name)}
                              className={dangerBtnClass}
                              aria-label={`Delete ${habit.name}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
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
