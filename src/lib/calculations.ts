import type {
  Assessment,
  Course,
  Habit,
  HabitEntry,
  OSNotification,
  WorkspaceData,
} from '../types/os.ts';

export function todayISO(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function currentMonthISO(date: Date = new Date()): string {
  return todayISO(date).slice(0, 7);
}

export function shiftDaysISO(daysOffset: number, baseDate: Date = new Date()): string {
  const copy = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
  copy.setDate(copy.getDate() + daysOffset);
  return todayISO(copy);
}

export function getLastNDates(n: number, baseDate: Date = new Date()): string[] {
  const result: string[] = [];
  for (let i = n - 1; i >= 0; i -= 1) {
    result.push(shiftDaysISO(-i, baseDate));
  }
  return result;
}

export function calculateHabitStreak(
  habitId: string,
  entries: HabitEntry[],
  referenceDate: Date = new Date()
): number {
  const completedDates = new Set(
    entries.filter((e) => e.habitId === habitId).map((e) => e.completedOn)
  );
  if (completedDates.size === 0) return 0;

  let streak = 0;
  let cursor = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate());
  const todayStr = todayISO(cursor);
  // If today is not yet completed, allow streak to count starting from yesterday
  if (!completedDates.has(todayStr)) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (completedDates.has(todayISO(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

export function calculateCourseWeightedScore(
  courseId: string,
  assessments: Assessment[]
): number | null {
  const graded = assessments.filter(
    (a) => a.courseId === courseId && a.score !== null && a.weightPercent > 0
  );
  if (graded.length === 0) return null;
  const totalWeight = graded.reduce((sum, a) => sum + a.weightPercent, 0);
  if (totalWeight <= 0) return null;
  const weightedSum = graded.reduce((sum, a) => sum + (a.score ?? 0) * a.weightPercent, 0);
  return Number((weightedSum / totalWeight).toFixed(1));
}

export function scoreToGPA4(score: number): number {
  if (score >= 90) return 4.0;
  if (score >= 85) return 3.7;
  if (score >= 80) return 3.3;
  if (score >= 75) return 3.0;
  if (score >= 70) return 2.7;
  if (score >= 65) return 2.3;
  if (score >= 60) return 2.0;
  if (score >= 55) return 1.7;
  if (score >= 50) return 1.0;
  return 0.0;
}

export function calculateOverallAcademicSummary(
  courses: Course[],
  assessments: Assessment[]
): {
  activeCourses: number;
  totalCredits: number;
  averageScore: number | null;
  gpa4: number | null;
} {
  const active = courses.filter((c) => c.status === 'active' || c.status === 'completed');
  const totalCredits = active.reduce((sum, c) => sum + c.credits, 0);
  let weightedCredits = 0;
  let scoreTotal = 0;
  let gpaTotal = 0;

  for (const course of active) {
    const derivedScore = calculateCourseWeightedScore(course.id, assessments) ?? course.currentScore;
    if (derivedScore === null) continue;
    const weight = course.credits > 0 ? course.credits : 1;
    weightedCredits += weight;
    scoreTotal += derivedScore * weight;
    gpaTotal += scoreToGPA4(derivedScore) * weight;
  }

  return {
    activeCourses: courses.filter((c) => c.status === 'active').length,
    totalCredits: Number(totalCredits.toFixed(1)),
    averageScore: weightedCredits > 0 ? Number((scoreTotal / weightedCredits).toFixed(1)) : null,
    gpa4: weightedCredits > 0 ? Number((gpaTotal / weightedCredits).toFixed(2)) : null,
  };
}

export function deriveHabitCompletionRate(
  habits: Habit[],
  entries: HabitEntry[],
  days = 7,
  referenceDate: Date = new Date()
): number {
  const active = habits.filter((h) => h.isActive);
  if (active.length === 0) return 0;
  const dateSet = new Set(getLastNDates(days, referenceDate));
  const activeIds = new Set(active.map((h) => h.id));
  const completions = new Set<string>();
  for (const entry of entries) {
    if (activeIds.has(entry.habitId) && dateSet.has(entry.completedOn)) {
      completions.add(`${entry.habitId}:${entry.completedOn}`);
    }
  }
  const possible = active.length * days;
  return Math.round((completions.size / possible) * 100);
}

export function buildDerivedNotifications(
  data: WorkspaceData,
  referenceDate: Date = new Date()
): OSNotification[] {
  const today = todayISO(referenceDate);
  const soon = shiftDaysISO(3, referenceDate);
  const notices: OSNotification[] = [];

  const overdueTasks = data.tasks.filter(
    (t) => t.status !== 'done' && t.dueDate && t.dueDate < today
  );
  if (overdueTasks.length > 0) {
    notices.push({
      id: 'notif-overdue-tasks',
      title: `${overdueTasks.length} overdue task${overdueTasks.length > 1 ? 's' : ''}`,
      detail: overdueTasks.slice(0, 2).map((t) => t.title).join(', '),
      severity: 'urgent',
      module: 'command-centre',
    });
  }

  const upcomingAssessments = data.assessments.filter(
    (a) => a.status !== 'graded' && a.status !== 'submitted' && a.dueDate && a.dueDate >= today && a.dueDate <= soon
  );
  if (upcomingAssessments.length > 0) {
    notices.push({
      id: 'notif-upcoming-assessments',
      title: `${upcomingAssessments.length} assessment${upcomingAssessments.length > 1 ? 's' : ''} due within 3 days`,
      detail: upcomingAssessments.slice(0, 2).map((a) => a.title).join(', '),
      severity: 'warning',
      module: 'academics',
    });
  }

  const dueContacts = data.relationships.filter((r) => {
    if (!r.lastContactedOn) return false;
    const elapsedDays = Math.floor(
      (referenceDate.getTime() - new Date(`${r.lastContactedOn}T00:00:00`).getTime()) / 86400000
    );
    return elapsedDays >= r.cadenceDays;
  });
  if (dueContacts.length > 0) {
    notices.push({
      id: 'notif-relationships',
      title: `${dueContacts.length} relationship check-in${dueContacts.length > 1 ? 's' : ''} due`,
      detail: dueContacts.slice(0, 2).map((c) => c.name).join(', '),
      severity: 'info',
      module: 'relationships',
    });
  }

  if (data.conflicts.some((c) => !c.resolved)) {
    const count = data.conflicts.filter((c) => !c.resolved).length;
    notices.push({
      id: 'notif-sync-conflicts',
      title: `${count} sync conflict${count > 1 ? 's' : ''} to review`,
      detail: 'Open Administration to choose Local or Cloud version.',
      severity: 'warning',
      module: 'administration',
    });
  }

  return notices;
}

export function exportToCSV(headers: string[], rows: Array<Array<string | number>>): string {
  const escape = (val: string | number) => {
    const s = String(val ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  return [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n');
}
