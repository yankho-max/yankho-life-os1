import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  calculateCourseWeightedScore,
  calculateOverallAcademicSummary,
  deriveHabitCompletionRate,
  getLastNDates,
} from '../lib/calculations.ts';
import { formatMinor, getMinorFactor } from '../lib/money.ts';
import { useOS } from '../lib/store.tsx';
import { EmptyState, MetricStrip, PageHeader, Panel } from '../components/ModulePrimitives.tsx';

export function AnalyticsModule() {
  const { data } = useOS();
  const currency = data.settings.defaultCurrency;
  const factor = getMinorFactor(currency);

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

  return (
    <div>
      <PageHeader
        title="Analytics"
        description="Every chart and metric below is calculated strictly from records stored in your workspace."
      />

      <MetricStrip
        items={[
          { label: 'Task Completion', value: taskCompletionPct !== null ? `${taskCompletionPct}%` : '—', note: `${tasksDone} of ${data.tasks.length} tasks` },
          { label: '7-Day Habit Rate', value: data.habits.length > 0 ? `${habitRate}%` : '—', note: `${data.habitEntries.length} total entries` },
          { label: `Total Expenses (${currency})`, value: financeSeries.length > 0 ? formatMinor(totalExpensesMinor, currency) : '—', note: `${financeSeries.length} categories` },
          { label: 'Weighted GPA (4.0)', value: academic.gpa4 !== null ? academic.gpa4.toFixed(2) : '—', note: `${data.courses.length} courses` },
        ]}
      />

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
    </div>
  );
}
