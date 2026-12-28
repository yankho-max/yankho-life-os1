import React, { useState } from 'react';
import { Edit3, Play, Plus, Trash2 } from 'lucide-react';
import {
  calculateCourseWeightedScore,
  calculateOverallAcademicSummary,
} from '../lib/calculations.ts';
import {
  computeActiveSeconds,
  computePausedSeconds,
  computeStudySummary,
  formatDateTimeInTimezone,
  formatDurationShort,
  STUDY_METHODS,
} from '../lib/activityEngine.ts';
import { useOS, type Assessment } from '../lib/store.tsx';
import type { ActivityRecord } from '../types/os.ts';
import { ActivityCorrectionModal } from '../components/ActivityCorrectionModal.tsx';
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
  const { data, upsertItem, deleteItem, startActivitySession } = useOS();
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

  // Study session launcher state
  const [studyCourseId, setStudyCourseId] = useState('');
  const [studyTopic, setStudyTopic] = useState('');
  const [studyObjective, setStudyObjective] = useState('');
  const [studyMethod, setStudyMethod] = useState<string>(STUDY_METHODS[0]);
  const [studyMaterial, setStudyMaterial] = useState('');
  const [studyPlannedMin, setStudyPlannedMin] = useState('50');
  const [studyMode, setStudyMode] = useState<'stopwatch' | 'focus' | 'pomodoro'>('focus');
  const [studyError, setStudyError] = useState<string | null>(null);
  const [editingStudy, setEditingStudy] = useState<ActivityRecord | null>(null);

  const tz = data.activityPreferences.timezone;
  const studySummary = computeStudySummary(data.activities, data.courses, tz);
  const studySessions = data.activities
    .filter((a) => (a.activityType === 'study' || a.activityType === 'focus') && a.status !== 'discarded')
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));

  const launchCourseTimer = (targetCourseId: string, opts?: { topic?: string; objective?: string; method?: string; material?: string; plannedMinutes?: number; mode?: 'stopwatch' | 'focus' | 'pomodoro' }) => {
    setStudyError(null);
    const course = data.courses.find((c) => c.id === targetCourseId);
    const mode = opts?.mode ?? 'focus';
    const planned = opts?.plannedMinutes ?? 50;
    const res = startActivitySession({
      activityType: 'study',
      title: opts?.topic?.trim()
        ? `${course?.code ?? 'Study'}: ${opts.topic.trim()}`
        : course
        ? `Study ${course.code}`
        : 'Study Session',
      contextModule: 'academics',
      contextRefId: course?.id ?? null,
      captureMethod: mode === 'pomodoro' ? 'pomodoro' : mode === 'focus' ? 'countdown' : 'timer',
      metadata: {
        timerMode: mode,
        targetDurationSeconds:
          mode === 'pomodoro'
            ? data.activityPreferences.pomodoroWorkMinutes * 60
            : mode === 'focus'
            ? Math.max(60, planned * 60)
            : null,
        plannedMinutes: planned,
        courseId: course?.id ?? null,
        courseCode: course?.code ?? null,
        topic: opts?.topic?.trim() || '',
        learningObjective: opts?.objective?.trim() || '',
        studyMethod: opts?.method || studyMethod,
        studyMaterial: opts?.material?.trim() || '',
        pomodoroPhase: mode === 'pomodoro' ? 'work' : undefined,
        pomodoroCycle: mode === 'pomodoro' ? 1 : undefined,
      },
    });
    if (!res.ok) setStudyError(res.error ?? 'Could not start study timer.');
  };

  const handleStartStudyForm = (e: React.FormEvent) => {
    e.preventDefault();
    launchCourseTimer(studyCourseId || data.courses[0]?.id || '', {
      topic: studyTopic,
      objective: studyObjective,
      method: studyMethod,
      material: studyMaterial,
      plannedMinutes: Number(studyPlannedMin) || 50,
      mode: studyMode,
    });
    setStudyTopic('');
    setStudyObjective('');
    setStudyMaterial('');
  };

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
                        <td className="py-3 pl-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => launchCourseTimer(course.id, { mode: 'focus', plannedMinutes: 45 })}
                            title={`Start studying ${course.code}`}
                            aria-label={`Start studying ${course.code}`}
                            className="p-1.5 mr-1 rounded hover:bg-blue-50 dark:hover:bg-blue-950/40 text-blue-600 dark:text-blue-400 cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5" />
                          </button>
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

      {/* Study Session Tracking & Analytics */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mt-6">
        <Panel
          title="Start Study Session"
          subtitle={`Today: ${formatDurationShort(studySummary.todayActiveSeconds)} · Week: ${formatDurationShort(studySummary.weekActiveSeconds)}`}
        >
          <form onSubmit={handleStartStudyForm} className="space-y-3">
            {studyError && (
              <div className="rounded-lg border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                {studyError}
              </div>
            )}
            <div>
              <label className={labelClass} htmlFor="st-course">Course</label>
              <select
                id="st-course"
                value={studyCourseId || data.courses[0]?.id || ''}
                onChange={(e) => setStudyCourseId(e.target.value)}
                className={inputClass}
              >
                <option value="">General Study</option>
                {data.courses.map((c) => (
                  <option key={c.id} value={c.id}>{c.code} — {c.title}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelClass} htmlFor="st-topic">Topic</label>
              <input id="st-topic" value={studyTopic} onChange={(e) => setStudyTopic(e.target.value)} placeholder="e.g. Dijkstra & Bellman-Ford" className={inputClass} />
            </div>
            <div>
              <label className={labelClass} htmlFor="st-obj">Learning objective</label>
              <input id="st-obj" value={studyObjective} onChange={(e) => setStudyObjective(e.target.value)} placeholder="Solve 3 practice proofs" className={inputClass} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="st-method">Method</label>
                <select id="st-method" value={studyMethod} onChange={(e) => setStudyMethod(e.target.value)} className={inputClass}>
                  {STUDY_METHODS.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelClass} htmlFor="st-mode">Timer</label>
                <select id="st-mode" value={studyMode} onChange={(e) => setStudyMode(e.target.value as 'stopwatch' | 'focus' | 'pomodoro')} className={inputClass}>
                  <option value="focus">Focus</option>
                  <option value="pomodoro">Pomodoro</option>
                  <option value="stopwatch">Stopwatch</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="st-plan">Planned (min)</label>
                <input id="st-plan" type="number" min={5} max={480} value={studyPlannedMin} onChange={(e) => setStudyPlannedMin(e.target.value)} className={`${inputClass} font-mono tabular-nums`} />
              </div>
              <div>
                <label className={labelClass} htmlFor="st-mat">Material</label>
                <input id="st-mat" value={studyMaterial} onChange={(e) => setStudyMaterial(e.target.value)} placeholder="Ch. 6 slides" className={inputClass} />
              </div>
            </div>
            <button type="submit" className={`${primaryBtnClass} w-full`}>
              <Play className="w-4 h-4" />
              <span>Start Study Timer</span>
            </button>
          </form>
        </Panel>

        <div className="lg:col-span-2 space-y-6">
          <Panel
            title="Study Metrics & Course Allocation"
            subtitle={`Active ${studySummary.actualMinutesWeek}m vs Planned ${studySummary.plannedMinutesWeek}m · Breaks ${formatDurationShort(studySummary.weekBreakSeconds)} · ${studySummary.weekInterruptions} interruption(s) · ${studySummary.activeDaysLast7}/7 active days`}
          >
            {studySummary.byCourse.length > 0 && (
              <div className="space-y-2 mb-4">
                {studySummary.byCourse.slice(0, 5).map((row) => {
                  const maxMin = Math.max(1, studySummary.byCourse[0].activeMinutes);
                  const pct = Math.round((row.activeMinutes / maxMin) * 100);
                  return (
                    <div key={row.courseId} className="space-y-1 text-xs">
                      <div className="flex justify-between">
                        <span className="font-medium text-slate-800 dark:text-slate-200 truncate">{row.courseLabel}</span>
                        <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {formatDurationShort(row.activeMinutes * 60)} · {row.sessions} session(s)
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                        <div className="h-full bg-blue-600 rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {studySessions.length === 0 ? (
              <EmptyState title="No study sessions yet" description="Click Play beside any course or launch a structured session on the left." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <th className="py-2 text-left font-medium">Session</th>
                      <th className="py-2 text-right font-medium">Active</th>
                      <th className="py-2 text-right font-medium">Breaks</th>
                      <th className="py-2 text-right font-medium">Int.</th>
                      <th className="py-2 text-right font-medium sr-only">Edit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {studySessions.slice(0, 12).map((s) => (
                      <tr key={s.id}>
                        <td className="py-2.5 pr-3">
                          <div className="font-medium text-slate-900 dark:text-slate-100">{s.title}</div>
                          <div className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                            {formatDateTimeInTimezone(s.startedAt, tz)}
                            {s.metadata.studyMethod ? ` · ${s.metadata.studyMethod}` : ''}
                          </div>
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums">{formatDurationShort(computeActiveSeconds(s))}</td>
                        <td className="py-2.5 text-right font-mono tabular-nums text-slate-500">{formatDurationShort(computePausedSeconds(s))}</td>
                        <td className="py-2.5 text-right font-mono tabular-nums text-slate-500">{(s.metadata.interruptions ?? []).length}</td>
                        <td className="py-2.5 pl-2 text-right">
                          <button
                            type="button"
                            onClick={() => setEditingStudy(s)}
                            aria-label="Edit study session"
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
            )}
          </Panel>
        </div>
      </div>

      {editingStudy && (
        <ActivityCorrectionModal
          record={editingStudy}
          onClose={() => setEditingStudy(null)}
        />
      )}
    </div>
  );
}
