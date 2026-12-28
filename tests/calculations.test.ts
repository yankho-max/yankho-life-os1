import { describe, expect, it } from 'vitest';
import {
  calculateCourseWeightedScore,
  calculateHabitStreak,
  calculateOverallAcademicSummary,
  deriveHabitCompletionRate,
  exportToCSV,
} from '../src/lib/calculations.ts';
import type { Assessment, Course, Habit, HabitEntry } from '../src/types/os.ts';

describe('domain calculations', () => {
  it('computes consecutive habit streaks including yesterday grace window', () => {
    const base = { workspaceId: 'w', habitId: 'h1', createdAt: '', updatedAt: '' };
    const entries: HabitEntry[] = [
      { ...base, id: '1', completedOn: '2026-12-26' },
      { ...base, id: '2', completedOn: '2026-12-25' },
      { ...base, id: '3', completedOn: '2026-12-24' },
      { ...base, id: '4', completedOn: '2026-12-20' },
    ];
    expect(calculateHabitStreak('h1', entries, new Date('2026-12-27T10:00:00'))).toBe(3);
  });

  it('calculates 7-day habit completion rate accurately', () => {
    const habits: Habit[] = [
      { id: 'h1', workspaceId: 'w', name: 'Focus', category: 'Focus', cadence: 'daily', targetPerWeek: 7, isActive: true, createdAt: '', updatedAt: '' },
    ];
    const entries: HabitEntry[] = [
      { id: 'e1', workspaceId: 'w', habitId: 'h1', completedOn: '2026-12-27', createdAt: '', updatedAt: '' },
      { id: 'e2', workspaceId: 'w', habitId: 'h1', completedOn: '2026-12-26', createdAt: '', updatedAt: '' },
      { id: 'e3', workspaceId: 'w', habitId: 'h1', completedOn: '2026-12-25', createdAt: '', updatedAt: '' },
      { id: 'e4', workspaceId: 'w', habitId: 'h1', completedOn: '2026-12-24', createdAt: '', updatedAt: '' },
    ];
    expect(deriveHabitCompletionRate(habits, entries, 7, new Date('2026-12-27T10:00:00'))).toBe(57);
  });

  it('calculates weighted course score and overall credit-weighted GPA', () => {
    const courses: Course[] = [
      { id: 'c1', workspaceId: 'w', code: 'CS301', title: 'Algo', term: 'S2', credits: 4, instructor: '', targetGrade: 85, currentScore: null, status: 'active', createdAt: '', updatedAt: '' },
      { id: 'c2', workspaceId: 'w', code: 'STAT', title: 'Stats', term: 'S2', credits: 2, instructor: '', targetGrade: 80, currentScore: 92, status: 'active', createdAt: '', updatedAt: '' },
    ];
    const assessments: Assessment[] = [
      { id: 'a1', workspaceId: 'w', courseId: 'c1', title: 'Midterm', kind: 'exam', dueDate: null, weightPercent: 40, score: 80, status: 'graded', notes: '', createdAt: '', updatedAt: '' },
      { id: 'a2', workspaceId: 'w', courseId: 'c1', title: 'Project', kind: 'project', dueDate: null, weightPercent: 60, score: 90, status: 'graded', notes: '', createdAt: '', updatedAt: '' },
    ];
    expect(calculateCourseWeightedScore('c1', assessments)).toBe(86);
    const overall = calculateOverallAcademicSummary(courses, assessments);
    expect(overall.totalCredits).toBe(6);
    expect(overall.averageScore).toBe(88);
    expect(overall.gpa4).toBe(3.8);
  });

  it('escapes commas and quotes in CSV export', () => {
    const csv = exportToCSV(['Name', 'Note'], [['Book, "A"', 'ok']]);
    expect(csv).toBe('Name,Note\n"Book, ""A""",ok');
  });
});
