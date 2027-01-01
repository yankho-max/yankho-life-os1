import React, { useEffect, useState } from 'react';
import { Check, Plus, Sparkles, Trash2 } from 'lucide-react';
import {
  buildDerivedNotifications,
  calculateHabitStreak,
  calculateOverallAcademicSummary,
  currentMonthISO,
  deriveHabitCompletionRate,
  todayISO,
} from '../lib/calculations.ts';
import { computeNetBalanceMinor, formatMinor, summarizeTransactionsByCurrency } from '../lib/money.ts';
import { findOrInitDailyPlan } from '../lib/workspaceFeatures.ts';
import { useOS } from '../lib/store.tsx';
import type { ModuleSlug, Priority, Task } from '../types/os.ts';
import {
  dangerBtnClass,
  EmptyState,
  inputClass,
  labelClass,
  MetricStrip,
  Panel,
  primaryBtnClass,
  secondaryBtnClass,
} from '../components/ModulePrimitives.tsx';

export function CommandCentre({
  onNavigate,
  onOpenAI,
}: {
  onNavigate: (slug: ModuleSlug) => void;
  onOpenAI: () => void;
}) {
  const { data, upsertItem, deleteItem, toggleHabitEntry, loadSampleData } = useOS();
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState<Priority>('medium');
  const [newTaskCategory, setNewTaskCategory] = useState('Personal');
  const [newTaskDue, setNewTaskDue] = useState(todayISO());
  const [taskFilter, setTaskFilter] = useState<'all' | 'open' | 'done'>('open');

  const today = todayISO();
  const month = currentMonthISO();
  const currency = data.settings.defaultCurrency;

  const [planDate, setPlanDate] = useState(today);
  const existingPlan = data.dailyPlans.find((p) => p.planDate === planDate);
  const [focusTheme, setFocusTheme] = useState('');
  const [topPrioritiesText, setTopPrioritiesText] = useState('');
  const [reflection, setReflection] = useState('');
  const [energyLevel, setEnergyLevel] = useState<number | null>(null);
  const [planNotice, setPlanNotice] = useState<string | null>(null);

  useEffect(() => {
    const draft = findOrInitDailyPlan(data.dailyPlans, planDate);
    setFocusTheme(draft.focusTheme);
    setTopPrioritiesText(draft.topPriorities.join('\n'));
    setReflection(draft.reflection);
    setEnergyLevel(draft.energyLevel);
  }, [data.dailyPlans, planDate]);

  const hour = new Date().getHours();
  const greeting =
    hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const dateLabel = new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date());

  const openTasks = data.tasks.filter((t) => t.status !== 'done');
  const completedToday = data.tasks.filter((t) => t.status === 'done' && t.updatedAt.startsWith(today)).length;
  const activeGoals = data.goals.filter((g) => g.status === 'active');
  const activeHabits = data.habits.filter((h) => h.isActive);
  const habitRate = deriveHabitCompletionRate(data.habits, data.habitEntries, 7);
  const academic = calculateOverallAcademicSummary(data.courses, data.assessments);
  const netBalance = computeNetBalanceMinor(data.accounts, data.transactions, currency);
  const monthCashflow = summarizeTransactionsByCurrency(data.transactions, currency, month);
  const activeProjects = data.projects.filter((p) => p.status === 'active' || p.status === 'planning');
  const notifications = buildDerivedNotifications(data);
  const upcomingAssessments = data.assessments
    .filter((a) => a.status !== 'graded' && a.status !== 'submitted')
    .sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999'))
    .slice(0, 4);

  const visibleTasks = data.tasks.filter((t) => {
    if (taskFilter === 'open') return t.status !== 'done';
    if (taskFilter === 'done') return t.status === 'done';
    return true;
  });

  const handleAddTask = (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTaskTitle.trim();
    if (!title) return;
    upsertItem('tasks', {
      title,
      priority: newTaskPriority,
      category: newTaskCategory,
      status: 'todo',
      dueDate: newTaskDue || null,
      isDailyPriority: newTaskPriority === 'high' || newTaskPriority === 'critical',
      notes: '',
    });
    setNewTaskTitle('');
  };

  const toggleTaskStatus = (task: Task) => {
    upsertItem('tasks', {
      ...task,
      status: task.status === 'done' ? 'todo' : 'done',
    });
  };

  const handleSaveDailyPlan = (e: React.FormEvent) => {
    e.preventDefault();
    const priorities = topPrioritiesText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    upsertItem('dailyPlans', {
      ...(existingPlan ? { id: existingPlan.id } : {}),
      planDate,
      focusTheme: focusTheme.trim(),
      topPriorities: priorities,
      reflection: reflection.trim(),
      schedule: existingPlan?.schedule ?? null,
      energyLevel,
    });
    setPlanNotice(`Saved daily plan for ${planDate}.`);
  };

  const isEmptyWorkspace =
    data.tasks.length === 0 &&
    data.goals.length === 0 &&
    data.habits.length === 0 &&
    data.courses.length === 0 &&
    data.transactions.length === 0 &&
    data.projects.length === 0;

  return (
    <div>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between border-b border-slate-200 dark:border-slate-800 pb-6 mb-8">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{dateLabel}</p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            {greeting}, {data.settings.ownerDisplayName}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {openTasks.length} open task{openTasks.length === 1 ? '' : 's'}
            {' · '}
            {activeGoals.length} active goal{activeGoals.length === 1 ? '' : 's'}
            {' · '}
            {activeProjects.length} active project{activeProjects.length === 1 ? '' : 's'}
          </p>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          {isEmptyWorkspace && (
            <button type="button" onClick={loadSampleData} className={secondaryBtnClass}>
              Load Sample Data
            </button>
          )}
          <button type="button" onClick={onOpenAI} className={primaryBtnClass}>
            <Sparkles className="w-3.5 h-3.5" />
            <span>Ask Intelligence</span>
          </button>
        </div>
      </div>

      <MetricStrip
        items={[
          {
            label: 'Open Tasks',
            value: String(openTasks.length),
            note: `${completedToday} completed today`,
          },
          {
            label: '7-Day Habit Rate',
            value: activeHabits.length > 0 ? `${habitRate}%` : '—',
            note: activeHabits.length > 0 ? `${activeHabits.length} active habits` : 'No habits logged',
            tone: habitRate >= 70 ? 'positive' : 'default',
          },
          {
            label: `Net Balance (${currency})`,
            value:
              data.accounts.length > 0 || data.transactions.length > 0
                ? formatMinor(netBalance, currency)
                : '—',
            note:
              monthCashflow.count > 0
                ? `${formatMinor(monthCashflow.netMinor, currency)} this month`
                : 'No entries this month',
            tone: monthCashflow.netMinor < 0 ? 'warning' : 'default',
          },
          {
            label: 'Academic Standing',
            value: academic.gpa4 !== null ? academic.gpa4.toFixed(2) : '—',
            note:
              academic.averageScore !== null
                ? `${academic.averageScore}% avg · ${academic.totalCredits} cr`
                : `${academic.activeCourses} active courses`,
          },
        ]}
      />

      {notifications.length > 0 && (
        <div className="mb-8 rounded-xl border border-amber-300/70 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/20 divide-y divide-amber-200 dark:divide-amber-900/50">
          {notifications.map((notice) => (
            <button
              key={notice.id}
              type="button"
              onClick={() => onNavigate(notice.module)}
              className="w-full flex items-center justify-between gap-4 px-5 py-3 text-left hover:bg-amber-100/60 dark:hover:bg-amber-900/20 transition-colors cursor-pointer"
            >
              <div className="min-w-0">
                <span className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                  {notice.title}
                </span>
                <span className="mx-2 text-amber-500">·</span>
                <span className="text-xs text-amber-800 dark:text-amber-300 truncate">
                  {notice.detail}
                </span>
              </div>
              <span className="text-xs font-medium text-amber-900 dark:text-amber-200 shrink-0">
                Open
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left 2 columns: Tasks & Daily Capture */}
        <div className="lg:col-span-2 space-y-6">
          <Panel
            title="Daily Priorities & Tasks"
            subtitle="Capture actions directly into persistent workspace storage."
            action={
              <div className="flex items-center gap-1 text-xs">
                {(['open', 'all', 'done'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setTaskFilter(f)}
                    className={`px-2.5 py-1 rounded-md font-medium capitalize cursor-pointer ${
                      taskFilter === f
                        ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            }
          >
            <form onSubmit={handleAddTask} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 mb-5">
              <input
                type="text"
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="Add a priority task..."
                className={`${inputClass} sm:col-span-5`}
                aria-label="New task title"
              />
              <select
                value={newTaskCategory}
                onChange={(e) => setNewTaskCategory(e.target.value)}
                className={`${inputClass} sm:col-span-2`}
                aria-label="Task category"
              >
                <option value="Personal">Personal</option>
                <option value="Academics">Academics</option>
                <option value="Finance">Finance</option>
                <option value="Projects">Projects</option>
                <option value="Career">Career</option>
                <option value="Wellness">Wellness</option>
              </select>
              <select
                value={newTaskPriority}
                onChange={(e) => setNewTaskPriority(e.target.value as Priority)}
                className={`${inputClass} sm:col-span-2`}
                aria-label="Task priority"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
              <input
                type="date"
                value={newTaskDue}
                onChange={(e) => setNewTaskDue(e.target.value)}
                className={`${inputClass} sm:col-span-2`}
                aria-label="Due date"
              />
              <button type="submit" className={`${primaryBtnClass} sm:col-span-1`}>
                <Plus className="w-4 h-4" />
                <span className="sm:hidden">Add</span>
              </button>
            </form>

            {visibleTasks.length === 0 ? (
              <EmptyState
                title="No tasks in this view"
                description="Add a task above to start organising your day, or load sample starter records if you want to explore the layout."
                secondaryActionLabel={isEmptyWorkspace ? 'Load Sample Data' : undefined}
                onSecondaryAction={isEmptyWorkspace ? loadSampleData : undefined}
              />
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {visibleTasks.map((task) => {
                  const isOverdue = task.status !== 'done' && task.dueDate && task.dueDate < today;
                  return (
                    <li key={task.id} className="py-3 flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => toggleTaskStatus(task)}
                        aria-label={task.status === 'done' ? 'Mark incomplete' : 'Mark complete'}
                        className={`w-6 h-6 rounded-md border flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
                          task.status === 'done'
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'border-slate-300 dark:border-slate-600 hover:border-blue-500'
                        }`}
                      >
                        {task.status === 'done' && <Check className="w-3.5 h-3.5" />}
                      </button>
                      <div className="min-w-0 flex-1">
                        <div
                          className={`text-sm font-medium truncate ${
                            task.status === 'done'
                              ? 'line-through text-slate-400 dark:text-slate-500'
                              : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {task.title}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-1.5 mt-0.5 tabular-nums">
                          <span>{task.category}</span>
                          <span>·</span>
                          <span className="capitalize">{task.priority}</span>
                          {task.dueDate && (
                            <>
                              <span>·</span>
                              <span className={isOverdue ? 'text-rose-600 dark:text-rose-400 font-medium' : ''}>
                                {isOverdue ? `Overdue (${task.dueDate})` : task.dueDate}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => deleteItem('tasks', task.id, task.title)}
                        aria-label={`Delete ${task.title}`}
                        className={dangerBtnClass}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>

          <Panel
            title="Daily Plan & Reflection"
            subtitle="Set daily focus theme, top priorities, energy check-in, and end-of-day reflection."
            action={
              <input
                type="date"
                value={planDate}
                onChange={(e) => {
                  setPlanDate(e.target.value || today);
                  setPlanNotice(null);
                }}
                aria-label="Daily plan date"
                className={`${inputClass} w-40 min-h-[34px] py-1 text-xs font-mono`}
              />
            }
          >
            <form onSubmit={handleSaveDailyPlan} className="space-y-3">
              <div>
                <label className={labelClass} htmlFor="daily-focus-theme">Focus Theme</label>
                <input
                  id="daily-focus-theme"
                  value={focusTheme}
                  onChange={(e) => setFocusTheme(e.target.value)}
                  placeholder="Deep study block & sprint delivery"
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="daily-top-priorities">Top Priorities (one per line)</label>
                <textarea
                  id="daily-top-priorities"
                  rows={3}
                  value={topPrioritiesText}
                  onChange={(e) => setTopPrioritiesText(e.target.value)}
                  placeholder="Finish calculus problem set&#10;Review weekly budget"
                  className={inputClass}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <span className={labelClass}>Energy Level (1–5)</span>
                  <div className="flex items-center gap-1.5">
                    {[1, 2, 3, 4, 5].map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => setEnergyLevel(energyLevel === lvl ? null : lvl)}
                        className={`px-3 py-1.5 rounded-md text-xs font-mono border cursor-pointer transition-colors ${
                          energyLevel === lvl
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {lvl}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className={labelClass} htmlFor="daily-reflection">Reflection</label>
                  <input
                    id="daily-reflection"
                    value={reflection}
                    onChange={(e) => setReflection(e.target.value)}
                    placeholder="Key takeaway or blocker"
                    className={inputClass}
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-2">
                  <button type="submit" className={primaryBtnClass}>
                    <span>{existingPlan ? 'Update Daily Plan' : 'Save Daily Plan'}</span>
                  </button>
                  {existingPlan && (
                    <button
                      type="button"
                      onClick={() => {
                        deleteItem('dailyPlans', existingPlan.id, `Daily plan ${planDate}`);
                        setPlanNotice(`Removed daily plan for ${planDate}.`);
                      }}
                      className={dangerBtnClass}
                      aria-label={`Delete daily plan for ${planDate}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                {planNotice && (
                  <span className="text-xs text-emerald-700 dark:text-emerald-300">{planNotice}</span>
                )}
              </div>
            </form>
          </Panel>

          <Panel
            title="Active Projects"
            subtitle="Execution status and progress across current initiatives."
            action={
              <button
                type="button"
                onClick={() => onNavigate('projects')}
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
              >
                Manage Projects
              </button>
            }
          >
            {activeProjects.length === 0 ? (
              <EmptyState
                title="No active projects"
                description="Track personal, business, academic, or community initiatives in the Projects module."
                actionLabel="Open Projects"
                onAction={() => onNavigate('projects')}
              />
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {activeProjects.slice(0, 4).map((project) => (
                  <li key={project.id} className="py-3">
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {project.name}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400 shrink-0">
                        {project.progressPercent}%
                      </span>
                    </div>
                    <div className="mt-2 h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-blue-600 dark:bg-blue-500 rounded-full"
                        style={{ width: `${project.progressPercent}%` }}
                      />
                    </div>
                    <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 capitalize">
                      {project.domain} · {project.status}
                      {project.targetDate ? ` · Due ${project.targetDate}` : ''}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        {/* Right Column: Habits Today, Upcoming Assessments, Goals */}
        <div className="space-y-6">
          <Panel
            title="Habits Today"
            action={
              <button
                type="button"
                onClick={() => onNavigate('habits')}
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
              >
                All Habits
              </button>
            }
          >
            {activeHabits.length === 0 ? (
              <EmptyState
                title="No habits tracked"
                description="Add daily habits to build consistency and streak tracking."
                actionLabel="Add Habit"
                onAction={() => onNavigate('habits')}
              />
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {activeHabits.map((habit) => {
                  const doneToday = data.habitEntries.some(
                    (e) => e.habitId === habit.id && e.completedOn === today
                  );
                  const streak = calculateHabitStreak(habit.id, data.habitEntries);
                  return (
                    <li key={habit.id} className="py-2.5 flex items-center justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => toggleHabitEntry(habit.id, today)}
                        className="flex items-center gap-3 text-left min-w-0 flex-1 cursor-pointer min-h-[36px]"
                      >
                        <span
                          className={`w-5 h-5 rounded border flex items-center justify-center shrink-0 ${
                            doneToday
                              ? 'bg-emerald-600 border-emerald-600 text-white'
                              : 'border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          {doneToday && <Check className="w-3 h-3" />}
                        </span>
                        <span className="text-sm text-slate-800 dark:text-slate-200 truncate">
                          {habit.name}
                        </span>
                      </button>
                      <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                        {streak}d
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>

          <Panel
            title="Upcoming Assessments"
            action={
              <button
                type="button"
                onClick={() => onNavigate('academics')}
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
              >
                Academics
              </button>
            }
          >
            {upcomingAssessments.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
                No pending exams or assignments scheduled.
              </p>
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {upcomingAssessments.map((item) => {
                  const course = data.courses.find((c) => c.id === item.courseId);
                  return (
                    <li key={item.id} className="py-2.5">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {item.title}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                        {course?.code ?? 'Course'} · {item.kind} · {item.dueDate ?? 'No date'}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>

          <Panel
            title="Active Goals"
            action={
              <button
                type="button"
                onClick={() => onNavigate('goals')}
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
              >
                View Goals
              </button>
            }
          >
            {activeGoals.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
                No active goals yet.
              </p>
            ) : (
              <ul className="space-y-3">
                {activeGoals.slice(0, 4).map((goal) => (
                  <li key={goal.id}>
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                        {goal.title}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                        {goal.progressPercent}%
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-blue-600 dark:bg-blue-500"
                        style={{ width: `${goal.progressPercent}%` }}
                      />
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
