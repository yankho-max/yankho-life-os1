import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  calculateCourseWeightedScore,
  calculateOverallAcademicSummary,
} from '../lib/calculations.ts';
import { useOS, type Assessment } from '../lib/store.tsx';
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

export function AcademicsModule() {
  const { data, upsertItem, deleteItem } = useOS();
  const [code, setCode] = useState('');
  const [courseTitle, setCourseTitle] = useState('');
  const [credits, setCredits] = useState('3');
  const [term, setTerm] = useState('Semester 2');
  const [targetGrade, setTargetGrade] = useState('85');

  const [courseId, setCourseId] = useState('');
  const [aTitle, setATitle] = useState('');
  const [aKind, setAKind] = useState<Assessment['kind']>('assignment');
  const [aDue, setADue] = useState('');
  const [aWeight, setAWeight] = useState('20');
  const [aScore, setAScore] = useState('');

  const summary = calculateOverallAcademicSummary(data.courses, data.assessments);
  const pendingAssessments = data.assessments.filter(
    (a) => a.status !== 'graded' && a.status !== 'submitted'
  ).length;

  const handleAddCourse = (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim() || !courseTitle.trim()) return;
    const created = upsertItem('courses', {
      code: code.trim().toUpperCase(),
      title: courseTitle.trim(),
      credits: Number(credits) || 3,
      term: term.trim() || 'Current Term',
      instructor: '',
      targetGrade: Number(targetGrade) || 85,
      currentScore: null,
      status: 'active',
    });
    if (!courseId) setCourseId(created.id);
    setCode('');
    setCourseTitle('');
  };

  const handleAddAssessment = (e: React.FormEvent) => {
    e.preventDefault();
    const targetCourse = courseId || data.courses[0]?.id;
    if (!targetCourse || !aTitle.trim()) return;
    const numericScore = aScore.trim() === '' ? null : Number(aScore);
    upsertItem('assessments', {
      courseId: targetCourse,
      title: aTitle.trim(),
      kind: aKind,
      dueDate: aDue || null,
      weightPercent: Number(aWeight) || 0,
      score: numericScore !== null && Number.isFinite(numericScore) ? numericScore : null,
      status: numericScore !== null ? 'graded' : 'pending',
      notes: '',
    });
    setATitle('');
    setAScore('');
    setADue('');
  };

  return (
    <div>
      <PageHeader
        title="Academics"
        description="Track university courses, credit loads, weighted assessments, and real GPA calculations."
      />

      <MetricStrip
        items={[
          { label: 'Active Courses', value: String(summary.activeCourses) },
          { label: 'Total Credits', value: String(summary.totalCredits) },
          { label: 'Weighted Average', value: summary.averageScore !== null ? `${summary.averageScore}%` : '—' },
          { label: 'Estimated GPA (4.0)', value: summary.gpa4 !== null ? summary.gpa4.toFixed(2) : '—', note: `${pendingAssessments} pending items` },
        ]}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-6">
        <Panel title="Add Course">
          <form onSubmit={handleAddCourse} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="course-code">Course code</label>
                <input
                  id="course-code"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="CS301"
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="course-credits">Credits</label>
                <input
                  id="course-credits"
                  type="number"
                  step="0.5"
                  min={0}
                  max={30}
                  value={credits}
                  onChange={(e) => setCredits(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
            <div>
              <label className={labelClass} htmlFor="course-title">Course title</label>
              <input
                id="course-title"
                required
                value={courseTitle}
                onChange={(e) => setCourseTitle(e.target.value)}
                placeholder="Algorithms & Data Structures"
                className={inputClass}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="course-term">Term</label>
                <input
                  id="course-term"
                  value={term}
                  onChange={(e) => setTerm(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="course-target">Target %</label>
                <input
                  id="course-target"
                  type="number"
                  min={0}
                  max={100}
                  value={targetGrade}
                  onChange={(e) => setTargetGrade(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
            <button type="submit" className={`${primaryBtnClass} w-full`}>
              <Plus className="w-4 h-4" />
              <span>Save Course</span>
            </button>
          </form>
        </Panel>

        <Panel title="Log Assessment" className="lg:col-span-2">
          <form onSubmit={handleAddAssessment} className="grid grid-cols-1 sm:grid-cols-6 gap-3">
            <div className="sm:col-span-2">
              <label className={labelClass} htmlFor="ass-course">Course</label>
              <select
                id="ass-course"
                value={courseId || data.courses[0]?.id || ''}
                onChange={(e) => setCourseId(e.target.value)}
                className={inputClass}
              >
                {data.courses.length === 0 ? (
                  <option value="">Add a course first</option>
                ) : (
                  data.courses.map((c) => (
                    <option key={c.id} value={c.id}>{c.code} — {c.title}</option>
                  ))
                )}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className={labelClass} htmlFor="ass-title">Title</label>
              <input
                id="ass-title"
                required
                value={aTitle}
                onChange={(e) => setATitle(e.target.value)}
                placeholder="Midterm Exam"
                className={inputClass}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelClass} htmlFor="ass-kind">Type</label>
              <select
                id="ass-kind"
                value={aKind}
                onChange={(e) => setAKind(e.target.value as Assessment['kind'])}
                className={inputClass}
              >
                <option value="assignment">Assignment</option>
                <option value="exam">Exam</option>
                <option value="quiz">Quiz</option>
                <option value="project">Project</option>
                <option value="lab">Lab</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className={labelClass} htmlFor="ass-due">Due date</label>
              <input
                id="ass-due"
                type="date"
                value={aDue}
                onChange={(e) => setADue(e.target.value)}
                className={inputClass}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelClass} htmlFor="ass-weight">Weight %</label>
              <input
                id="ass-weight"
                type="number"
                min={0}
                max={100}
                value={aWeight}
                onChange={(e) => setAWeight(e.target.value)}
                className={inputClass}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelClass} htmlFor="ass-score">Score % (optional)</label>
              <input
                id="ass-score"
                type="number"
                min={0}
                max={100}
                value={aScore}
                onChange={(e) => setAScore(e.target.value)}
                placeholder="Leave blank if pending"
                className={inputClass}
              />
            </div>
            <div className="sm:col-span-6 flex justify-end pt-1">
              <button
                type="submit"
                disabled={data.courses.length === 0}
                className={`${primaryBtnClass} disabled:opacity-50`}
              >
                <Plus className="w-4 h-4" />
                <span>Add Assessment</span>
              </button>
            </div>
          </form>
        </Panel>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Panel title="Courses">
          {data.courses.length === 0 ? (
            <EmptyState title="No courses added" description="Register your semester courses to calculate credit load and GPA." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                    <th className="py-2 text-left font-medium">Course</th>
                    <th className="py-2 text-right font-medium">Cr</th>
                    <th className="py-2 text-right font-medium">Score</th>
                    <th className="py-2 text-right font-medium sr-only">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {data.courses.map((course) => {
                    const weighted = calculateCourseWeightedScore(course.id, data.assessments) ?? course.currentScore;
                    return (
                      <tr key={course.id}>
                        <td className="py-3 pr-3">
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {course.code} · {course.title}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400">
                            {course.term} · Target {course.targetGrade}%
                          </div>
                        </td>
                        <td className="py-3 text-right font-mono tabular-nums text-xs text-slate-600 dark:text-slate-300">
                          {course.credits}
                        </td>
                        <td className="py-3 text-right font-mono tabular-nums text-xs font-medium text-slate-900 dark:text-slate-100">
                          {weighted !== null ? `${weighted}%` : '—'}
                        </td>
                        <td className="py-3 pl-3 text-right">
                          <button
                            type="button"
                            onClick={() => deleteItem('courses', course.id, course.code)}
                            className={dangerBtnClass}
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

        <Panel title="Assessments">
          {data.assessments.length === 0 ? (
            <EmptyState title="No assessments logged" description="Add exams, assignments, labs, or projects above." />
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.assessments.map((item) => {
                const course = data.courses.find((c) => c.id === item.courseId);
                return (
                  <li key={item.id} className="py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {item.title}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {course?.code ?? 'Course'} · {item.kind} · {item.weightPercent}% weight
                        {item.dueDate ? ` · Due ${item.dueDate}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs font-mono tabular-nums font-medium text-slate-800 dark:text-slate-200">
                        {item.score !== null ? `${item.score}%` : item.status}
                      </span>
                      <button
                        type="button"
                        onClick={() => deleteItem('assessments', item.id, item.title)}
                        className={dangerBtnClass}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
