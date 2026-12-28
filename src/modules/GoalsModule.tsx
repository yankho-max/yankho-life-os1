import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useOS, type Goal } from '../lib/store.tsx';
import {
  dangerBtnClass,
  EmptyState,
  inputClass,
  labelClass,
  MetricStrip,
  PageHeader,
  Panel,
  primaryBtnClass,
  SegmentedFilter,
} from '../components/ModulePrimitives.tsx';

export function GoalsModule() {
  const { data, upsertItem, deleteItem } = useOS();
  const [filter, setFilter] = useState<'all' | 'active' | 'completed' | 'paused'>('active');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('Academics');
  const [targetDate, setTargetDate] = useState('');
  const [description, setDescription] = useState('');

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    upsertItem('goals', {
      title: title.trim(),
      category,
      status: 'active',
      progressPercent: 0,
      targetDate: targetDate || null,
      description: description.trim(),
    });
    setTitle('');
    setDescription('');
    setTargetDate('');
  };

  const updateProgress = (goal: Goal, progressPercent: number) => {
    upsertItem('goals', {
      ...goal,
      progressPercent,
      status: progressPercent >= 100 ? 'completed' : goal.status === 'completed' ? 'active' : goal.status,
    });
  };

  const filtered = data.goals.filter((g) => (filter === 'all' ? true : g.status === filter));
  const activeCount = data.goals.filter((g) => g.status === 'active').length;
  const completedCount = data.goals.filter((g) => g.status === 'completed').length;
  const avgProgress =
    activeCount > 0
      ? Math.round(
          data.goals
            .filter((g) => g.status === 'active')
            .reduce((sum, g) => sum + g.progressPercent, 0) / activeCount
        )
      : 0;

  return (
    <div>
      <PageHeader
        title="Goals"
        description="Define measurable ambitions with target dates and track live completion progress."
      />

      <MetricStrip
        items={[
          { label: 'Total Goals', value: String(data.goals.length) },
          { label: 'Active', value: String(activeCount) },
          { label: 'Completed', value: String(completedCount), tone: completedCount > 0 ? 'positive' : 'default' },
          { label: 'Avg Active Progress', value: activeCount > 0 ? `${avgProgress}%` : '—' },
        ]}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Panel title="New Goal">
          <form onSubmit={handleCreate} className="space-y-4">
            <div>
              <label className={labelClass} htmlFor="goal-title">Goal title</label>
              <input
                id="goal-title"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Graduate with distinction"
                className={inputClass}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="goal-cat">Category</label>
                <select
                  id="goal-cat"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className={inputClass}
                >
                  <option>Academics</option>
                  <option>Finance</option>
                  <option>Projects</option>
                  <option>Career</option>
                  <option>Wellness</option>
                  <option>Personal</option>
                </select>
              </div>
              <div>
                <label className={labelClass} htmlFor="goal-date">Target date</label>
                <input
                  id="goal-date"
                  type="date"
                  value={targetDate}
                  onChange={(e) => setTargetDate(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
            <div>
              <label className={labelClass} htmlFor="goal-desc">Description</label>
              <textarea
                id="goal-desc"
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Key milestones or definition of success"
                className={inputClass}
              />
            </div>
            <button type="submit" className={`${primaryBtnClass} w-full`}>
              <Plus className="w-4 h-4" />
              <span>Create Goal</span>
            </button>
          </form>
        </Panel>

        <div className="lg:col-span-2">
          <Panel
            title="Goal Register"
            action={
              <SegmentedFilter
                value={filter}
                onChange={setFilter}
                options={[
                  { value: 'active', label: 'Active' },
                  { value: 'completed', label: 'Done' },
                  { value: 'paused', label: 'Paused' },
                  { value: 'all', label: 'All' },
                ]}
              />
            }
          >
            {filtered.length === 0 ? (
              <EmptyState
                title="No goals match this filter"
                description="Create a goal in the form on the left to track progress over time."
              />
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {filtered.map((goal) => (
                  <li key={goal.id} className="py-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {goal.title}
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                          {goal.category} · {goal.status}
                          {goal.targetDate ? ` · Target ${goal.targetDate}` : ''}
                        </p>
                        {goal.description && (
                          <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                            {goal.description}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => deleteItem('goals', goal.id, goal.title)}
                        className={dangerBtnClass}
                        aria-label={`Delete ${goal.title}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="mt-3 flex items-center gap-3">
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={goal.progressPercent}
                        onChange={(e) => updateProgress(goal, Number(e.target.value))}
                        className="flex-1 accent-blue-600 cursor-pointer"
                        aria-label={`Progress for ${goal.title}`}
                      />
                      <span className="text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300 w-10 text-right">
                        {goal.progressPercent}%
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
