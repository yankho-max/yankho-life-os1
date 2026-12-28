import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Edit3 } from 'lucide-react';
import {
  calculateCourseWeightedScore,
  calculateOverallAcademicSummary,
  deriveHabitCompletionRate,
  getLastNDates,
} from '../lib/calculations.ts';
import {
  ACTIVITY_TYPE_META,
  buildActivityHeatmap,
  buildTimeAllocation,
  computeActiveSeconds,
  detectMissingOrInconsistentLogs,
  formatDateTimeInTimezone,
  formatDurationShort,
  SOURCE_CLASS_LABELS,
} from '../lib/activityEngine.ts';
import { getSupabaseClient } from '../lib/supabase.ts';
import { fetchActivityPage } from '../lib/supabaseSync.ts';
import { formatMinor, getMinorFactor } from '../lib/money.ts';
import { useOS } from '../lib/store.tsx';
import type { ActivityRecord, ActivityType } from '../types/os.ts';
import { ActivityCorrectionModal } from '../components/ActivityCorrectionModal.tsx';
import {
  EmptyState,
  MetricStrip,
  PageHeader,
  Panel,
  secondaryBtnClass,
} from '../components/ModulePrimitives.tsx';

const PAGE_SIZE = 15;

export function AnalyticsModule() {
  const { data, user, mergeRemoteActivities } = useOS();
  const currency = data.settings.defaultCurrency;
  const factor = getMinorFactor(currency);
  const tz = data.activityPreferences.timezone;

  const [windowDays, setWindowDays] = useState<7 | 30>(7);
  const [typeFilter, setTypeFilter] = useState<ActivityType | 'all'>('all');
  const [page, setPage] = useState(0);
  const [editingRecord, setEditingRecord] = useState<ActivityRecord | null>(null);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [cloudHasMore, setCloudHasMore] = useState(true);

  const last7 = getLastNDates(7);
  const habitSeries = last7.map((d) => ({
    day: d.slice(5),
    completed: data.habitEntries.filter((e) => e.completedOn === d).length,
  }));

  const expenseByCategory = new Map<string, number>();
  for (const tx of data.transactions) {
    if (tx.txType !== 'expense' || tx.currency !== currency) continue;
    expenseByCategory.set(tx.category, (expenseByCategory.get(tx.category) ?? 0) + tx.amountMinor);
  }
  const financeSeries = Array.from(expenseByCategory.entries()).map(([category, minor]) => ({
    category,
    amount: Number((minor / factor).toFixed(2)),
  }));

  const courseSeries = data.courses.map((c) => ({
    code: c.code,
    score: calculateCourseWeightedScore(c.id, data.assessments) ?? c.currentScore ?? 0,
    target: c.targetGrade,
  }));

  const wellnessSeries = [...data.wellnessCheckins]
    .sort((a, b) => a.loggedOn.localeCompare(b.loggedOn))
    .slice(-14)
    .map((w) => ({
      date: w.loggedOn.slice(5),
      sleep: w.sleepHours,
      energy: w.energy,
    }));

  const tasksDone = data.tasks.filter((t) => t.status === 'done').length;
  const taskCompletionPct = data.tasks.length > 0 ? Math.round((tasksDone / data.tasks.length) * 100) : null;
  const habitRate = deriveHabitCompletionRate(data.habits, data.habitEntries, 7);
  const academic = calculateOverallAcademicSummary(data.courses, data.assessments);
  const totalExpensesMinor = Array.from(expenseByCategory.values()).reduce((s, n) => s + n, 0);

  // Unified Activity Analytics
  const allocation = buildTimeAllocation(data.activities, windowDays);
  const totalTrackedMin = allocation.reduce((s, row) => s + row.minutes, 0);
  const heatmap = buildActivityHeatmap(data.activities, 28, tz);
  const logFlags = detectMissingOrInconsistentLogs(data.activities, tz);

  const filteredActivities = data.activities
    .filter((a) => a.status !== 'discarded' && (typeFilter === 'all' || a.activityType === typeFilter))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const totalPages = Math.max(1, Math.ceil(filteredActivities.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageRows = filteredActivities.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const loadOlderFromCloud = async () => {
    const client = getSupabaseClient();
    if (!client || !user) return;
    setCloudLoading(true);
    setCloudError(null);
    const res = await fetchActivityPage({
      client,
      workspaceId: data.settings.workspaceId,
      userId: user.id,
      activityType: typeFilter === 'all' ? undefined : typeFilter,
      offset: filteredActivities.length,
      limit: PAGE_SIZE,
    });
    setCloudLoading(false);
    if (res.error) {
      setCloudError(res.error);
      return;
    }
    mergeRemoteActivities(res.rows);
    setCloudHasMore(res.hasMore);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Analytics & Activity Ledger"
        description="Every chart and metric below is calculated strictly from records stored in your workspace."
      />

      <MetricStrip
        items={[
          { label: 'Task Completion', value: taskCompletionPct !== null ? `${taskCompletionPct}%` : '—', note: `${tasksDone} of ${data.tasks.length} tasks` },
          { label: '7-Day Habit Rate', value: data.habits.length > 0 ? `${habitRate}%` : '—', note: `${data.habitEntries.length} total entries` },
          { label: `${windowDays}d Tracked Time`, value: totalTrackedMin > 0 ? formatDurationShort(totalTrackedMin * 60) : '—', note: `${data.activities.length} total records` },
          { label: 'Weighted GPA (4.0)', value: academic.gpa4 !== null ? academic.gpa4.toFixed(2) : '—', note: `${formatMinor(totalExpensesMinor, currency)} spent` },
        ]}
      />

      {logFlags.length > 0 && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 p-4 space-y-1 text-xs text-amber-800 dark:text-amber-300">
          <div className="font-semibold">Data Quality & Missing Log Flags</div>
          {logFlags.map((flag, i) => (
            <div key={i}>• {flag}</div>
          ))}
        </div>
      )}

      {/* Activity Allocation & 28-Day Heatmap */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Panel
          title={`Time Allocation (${windowDays} Days)`}
          subtitle="Active duration by activity category"
          action={
            <div className="flex gap-1">
              {([7, 30] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setWindowDays(d)}
                  className={`px-2 py-1 rounded text-xs font-medium cursor-pointer ${
                    windowDays === d
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {d}d
                </button>
              ))}
            </div>
          }
        >
          {allocation.length === 0 ? (
            <EmptyState
              title="No activity logs yet"
              description="Start a timer or log an activity via Quick Capture to see time allocation."
            />
          ) : (
            <div className="h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={allocation}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.25} />
                  <XAxis dataKey="label" tick={{ fontSize: 12 }} stroke="#64748b" />
                  <YAxis tick={{ fontSize: 12 }} stroke="#64748b" unit="m" />
                  <Tooltip />
                  <Bar dataKey="minutes" radius={[4, 4, 0, 0]}>
                    {allocation.map((entry) => (
                      <Cell key={entry.type} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>

        <Panel title="28-Day Activity Heatmap" subtitle={`Local timezone: ${tz}`}>
          <div className="grid grid-cols-7 gap-1.5">
            {heatmap.map((cell) => {
              const cls =
                cell.intensity === 0
                  ? 'bg-slate-100 dark:bg-slate-800/70'
                  : cell.intensity === 1
                  ? 'bg-blue-200 dark:bg-blue-950'
                  : cell.intensity === 2
                  ? 'bg-blue-400 dark:bg-blue-800'
                  : cell.intensity === 3
                  ? 'bg-blue-500 dark:bg-blue-600'
                  : 'bg-blue-700 dark:bg-blue-400';
              return (
                <div
                  key={cell.date}
                  title={`${cell.date}: ${formatDurationShort(cell.minutes * 60)}`}
                  className={`aspect-square rounded-md flex items-center justify-center text-[10px] font-mono tabular-nums ${cls} ${
                    cell.intensity >= 3 ? 'text-white dark:text-slate-950' : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {cell.date.slice(8)}
                </div>
              );
            })}
          </div>
          <div className="mt-3 text-[11px] text-slate-500 dark:text-slate-400">
            Hover or tap any square to inspect total tracked duration for that day.
          </div>
        </Panel>
      </div>

      {/* Existing 4 Domain Charts (Preserved) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Panel title="Spending by Category" subtitle={`Expenses recorded in ${currency}`}>
          {financeSeries.length === 0 ? (
            <EmptyState title="No expense data yet" description="Record expense transactions in Finance to view category breakdowns." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={financeSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.25} />
                  <XAxis dataKey="category" tick={{ fontSize: 12 }} stroke="#64748b" />
                  <YAxis tick={{ fontSize: 12 }} stroke="#64748b" />
                  <Tooltip />
                  <Bar dataKey="amount" fill="#3b82f6" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>

        <Panel title="Habit Check-ins (Last 7 Days)">
          {data.habitEntries.length === 0 ? (
            <EmptyState title="No habit logs yet" description="Complete habits to track daily consistency." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={habitSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.25} />
                  <XAxis dataKey="day" tick={{ fontSize: 12 }} stroke="#64748b" />
                  <YAxis allowDecimals={false} tick={{ fontSize: 12 }} stroke="#64748b" />
                  <Tooltip />
                  <Bar dataKey="completed" fill="#10b981" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>

        <Panel title="Academic Scores vs Target">
          {courseSeries.length === 0 ? (
            <EmptyState title="No courses recorded" description="Add courses and graded assessments in Academics." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={courseSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.25} />
                  <XAxis dataKey="code" tick={{ fontSize: 12 }} stroke="#64748b" />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 12 }} stroke="#64748b" />
                  <Tooltip />
                  <Bar dataKey="score" fill="#3b82f6" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="target" fill="#64748b" radius={[4, 4, 0, 0]} opacity={0.45} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>

        <Panel title="Sleep & Energy Trend">
          {wellnessSeries.length === 0 ? (
            <EmptyState title="No wellness check-ins yet" description="Log daily check-ins in Wellness to chart sleep and energy." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={wellnessSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.25} />
                  <XAxis dataKey="date" tick={{ fontSize: 12 }} stroke="#64748b" />
                  <YAxis tick={{ fontSize: 12 }} stroke="#64748b" />
                  <Tooltip />
                  <Line type="monotone" dataKey="sleep" stroke="#3b82f6" strokeWidth={2} dot={{ r: 3 }} />
                  <Line type="monotone" dataKey="energy" stroke="#10b981" strokeWidth={2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>
      </div>

      {/* Paginated Unified Activity Ledger */}
      <Panel
        title="Unified Activity Ledger"
        subtitle={`Showing ${pageRows.length} of ${filteredActivities.length} record(s) with provenance badges`}
        action={
          <select
            aria-label="Filter activities by type"
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value as ActivityType | 'all');
              setPage(0);
            }}
            className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs"
          >
            <option value="all">All types</option>
            {(Object.keys(ACTIVITY_TYPE_META) as ActivityType[]).map((t) => (
              <option key={t} value={t}>{ACTIVITY_TYPE_META[t].label}</option>
            ))}
          </select>
        }
      >
        {pageRows.length === 0 ? (
          <EmptyState
            title="No matching activity records"
            description="Capture timers, sleep sessions, or manual logs via Quick Capture."
          />
        ) : (
          <div className="space-y-3">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2 text-left font-medium">Activity</th>
                    <th className="py-2 text-left font-medium">Window</th>
                    <th className="py-2 text-right font-medium">Active</th>
                    <th className="py-2 text-right font-medium">Provenance</th>
                    <th className="py-2 text-right font-medium sr-only">Edit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {pageRows.map((rec) => (
                    <tr key={rec.id}>
                      <td className="py-2.5 pr-3">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{rec.title}</div>
                        <div className="text-slate-500 dark:text-slate-400">
                          {ACTIVITY_TYPE_META[rec.activityType].label} · {rec.status}
                          {rec.version > 1 ? ` · v${rec.version}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {formatDateTimeInTimezone(rec.startedAt, tz)}
                        {rec.endedAt ? ` → ${formatDateTimeInTimezone(rec.endedAt, tz)}` : ''}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums font-medium">
                        {formatDurationShort(computeActiveSeconds(rec))}
                      </td>
                      <td className="py-2.5 text-right">
                        <span className="inline-block px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px]">
                          {SOURCE_CLASS_LABELS[rec.sourceClass]}
                        </span>
                      </td>
                      <td className="py-2.5 pl-2 text-right">
                        <button
                          type="button"
                          onClick={() => setEditingRecord(rec)}
                          aria-label="Correct record"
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

            {totalPages > 1 && (
              <div className="flex items-center justify-between pt-2 text-xs">
                <button
                  type="button"
                  disabled={safePage === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className={`${secondaryBtnClass} disabled:opacity-40`}
                >
                  Previous
                </button>
                <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  Page {safePage + 1} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages - 1}
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  className={`${secondaryBtnClass} disabled:opacity-40`}
                >
                  Next
                </button>
              </div>
            )}
            {user && cloudHasMore && (
              <div className="flex items-center justify-end gap-3 pt-1">
                {cloudError && (
                  <span className="text-xs text-red-600 dark:text-red-400">
                    Cloud load failed: {cloudError}
                  </span>
                )}
                <button
                  type="button"
                  disabled={cloudLoading}
                  onClick={loadOlderFromCloud}
                  className={`${secondaryBtnClass} text-xs disabled:opacity-40`}
                >
                  {cloudLoading ? 'Loading…' : 'Load older from cloud'}
                </button>
              </div>
            )}
          </div>
        )}
      </Panel>

      {editingRecord && (
        <ActivityCorrectionModal
          record={editingRecord}
          onClose={() => setEditingRecord(null)}
        />
      )}
    </div>
  );
}
