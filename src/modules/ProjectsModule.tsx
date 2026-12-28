import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { formatMinor, parseMajorToMinor } from '../lib/money.ts';
import { useOS, type ProjectItem } from '../lib/store.tsx';
import type { Priority } from '../types/os.ts';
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

export function ProjectsModule() {
  const { data, upsertItem, deleteItem } = useOS();
  const currency = data.settings.defaultCurrency;
  const [filter, setFilter] = useState<'all' | 'active' | 'planning' | 'completed'>('all');
  const [name, setName] = useState('');
  const [domain, setDomain] = useState<ProjectItem['domain']>('personal');
  const [priority, setPriority] = useState<Priority>('medium');
  const [budget, setBudget] = useState('0');
  const [targetDate, setTargetDate] = useState('');
  const [summary, setSummary] = useState('');

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    upsertItem('projects', {
      name: name.trim(),
      domain,
      status: 'active',
      priority,
      progressPercent: 0,
      budgetMinor: Math.max(0, parseMajorToMinor(budget, currency)),
      currency,
      targetDate: targetDate || null,
      summary: summary.trim(),
    });
    setName('');
    setBudget('0');
    setTargetDate('');
    setSummary('');
  };

  const filtered = data.projects.filter((p) => (filter === 'all' ? true : p.status === filter));
  const totalBudget = data.projects
    .filter((p) => p.currency === currency)
    .reduce((sum, p) => sum + p.budgetMinor, 0);

  return (
    <div>
      <PageHeader
        title="Projects"
        description="Manage personal initiatives, businesses, academic projects, and execution budgets."
      />

      <MetricStrip
        items={[
          { label: 'Total Projects', value: String(data.projects.length) },
          { label: 'Active', value: String(data.projects.filter((p) => p.status === 'active').length) },
          { label: 'Completed', value: String(data.projects.filter((p) => p.status === 'completed').length) },
          { label: `Allocated Budget (${currency})`, value: formatMinor(totalBudget, currency) },
        ]}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Panel title="New Project">
          <form onSubmit={handleCreate} className="space-y-3">
            <div>
              <label className={labelClass} htmlFor="proj-name">Project name</label>
              <input
                id="proj-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Venture or project name"
                className={inputClass}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="proj-domain">Domain</label>
                <select
                  id="proj-domain"
                  value={domain}
                  onChange={(e) => setDomain(e.target.value as ProjectItem['domain'])}
                  className={inputClass}
                >
                  <option value="personal">Personal</option>
                  <option value="business">Business</option>
                  <option value="academic">Academic</option>
                  <option value="community">Community</option>
                </select>
              </div>
              <div>
                <label className={labelClass} htmlFor="proj-priority">Priority</label>
                <select
                  id="proj-priority"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as Priority)}
                  className={inputClass}
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="critical">Critical</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="proj-budget">Budget ({currency})</label>
                <input
                  id="proj-budget"
                  type="number"
                  step="0.01"
                  min="0"
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  className={`${inputClass} font-mono tabular-nums`}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="proj-date">Target date</label>
                <input
                  id="proj-date"
                  type="date"
                  value={targetDate}
                  onChange={(e) => setTargetDate(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
            <div>
              <label className={labelClass} htmlFor="proj-summary">Summary</label>
              <textarea
                id="proj-summary"
                rows={3}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="Scope and deliverable outcomes"
                className={inputClass}
              />
            </div>
            <button type="submit" className={`${primaryBtnClass} w-full`}>
              <Plus className="w-4 h-4" />
              <span>Create Project</span>
            </button>
          </form>
        </Panel>

        <div className="lg:col-span-2">
          <Panel
            title="Portfolio"
            action={
              <SegmentedFilter
                value={filter}
                onChange={setFilter}
                options={[
                  { value: 'all', label: 'All' },
                  { value: 'active', label: 'Active' },
                  { value: 'planning', label: 'Planning' },
                  { value: 'completed', label: 'Done' },
                ]}
              />
            }
          >
            {filtered.length === 0 ? (
              <EmptyState title="No projects found" description="Create your first project to track budget and execution progress." />
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {filtered.map((project) => (
                  <li key={project.id} className="py-4">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {project.name}
                        </h3>
                        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 capitalize tabular-nums">
                          {project.domain} · {project.priority} · {formatMinor(project.budgetMinor, project.currency)}
                          {project.targetDate ? ` · Due ${project.targetDate}` : ''}
                        </p>
                        {project.summary && (
                          <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                            {project.summary}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => deleteItem('projects', project.id, project.name)}
                        className={dangerBtnClass}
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
                        value={project.progressPercent}
                        onChange={(e) => {
                          const next = Number(e.target.value);
                          upsertItem('projects', {
                            ...project,
                            progressPercent: next,
                            status: next >= 100 ? 'completed' : 'active',
                          });
                        }}
                        className="flex-1 accent-blue-600 cursor-pointer"
                        aria-label={`Progress for ${project.name}`}
                      />
                      <span className="text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300 w-10 text-right">
                        {project.progressPercent}%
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
