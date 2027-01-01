import React, { useEffect, useState } from 'react';
import { Calculator, Check, Send, ShieldAlert, X } from 'lucide-react';
import {
  calculateOverallAcademicSummary,
  currentMonthISO,
  deriveHabitCompletionRate,
  todayISO,
} from '../lib/calculations.ts';
import { computeNetBalanceMinor, formatMinor, summarizeTransactionsByCurrency } from '../lib/money.ts';
import {
  buildTimeAllocation,
  computeSleepSummary,
  computeStudySummary,
  detectMissingOrInconsistentLogs,
  formatDurationShort,
} from '../lib/activityEngine.ts';
import { describeAIErrorCode, readJsonResponseSafely } from '../lib/diagnostics.ts';
import { useOS } from '../lib/store.tsx';
import type { ActivityType, CurrencyCode, Priority } from '../types/os.ts';
import { AIDiagnosticsPanel, type LiveDiagnosticTestState } from './AIDiagnosticsPanel.tsx';
import {
  dangerBtnClass,
  inputClass,
  primaryBtnClass,
  secondaryBtnClass,
} from './ModulePrimitives.tsx';

type AIProvider = 'gemini' | 'openai' | 'anthropic';
type AgentRole = 'orchestrator' | 'planner' | 'academics' | 'finance' | 'goals_habits' | 'projects';

interface ProposedCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  sensitivity: 'read' | 'write' | 'sensitive';
  requiresConfirmation: boolean;
  reason: string;
  confirmationId?: string;
  confirmationSignature?: string;
  confirmationExpiresAt?: string;
  requiredRoles?: string[];
  resolution?: 'executed' | 'approved_failed' | 'cancelled';
  executionStatus?: 'not_executed' | 'succeeded' | 'failed';
  executionResult?: Record<string, unknown> | null;
  resolutionError?: string;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  provider?: string;
  model?: string;
  routedAgent?: string;
  errorCode?: string | null;
  uncertaintyNotes?: string[];
  escalatedToUser?: boolean;
  contextSources?: Array<{
    id: string;
    sourceClass: string;
    provider: string;
    title: string;
  }>;
  toolCalls?: ProposedCall[];
  isError?: boolean;
}

interface LocalWorkspaceSummary {
  generatedAt: string;
  lines: string[];
}

export function IntelligencePanel({ onClose }: { onClose: () => void }) {
  const { data, user, getAccessToken, capabilities, upsertItem, deleteItem, logAIExecution, startActivitySession } = useOS();
  const [provider, setProvider] = useState<AIProvider>(capabilities.defaultProvider ?? 'gemini');
  const [selectedModel, setSelectedModel] = useState<string>(
    capabilities.aiProviderDetails[capabilities.defaultProvider ?? 'gemini']?.model || 'gemini-helium'
  );
  const [agent, setAgent] = useState<AgentRole>('orchestrator');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [localSummary, setLocalSummary] = useState<LocalWorkspaceSummary | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(true);
  const [lastDiagTest, setLastDiagTest] = useState<LiveDiagnosticTestState | null>(null);

  const availableModels = capabilities.aiProviderDetails[provider]?.models ?? ['gemini-helium'];

  useEffect(() => {
    const providerModels = capabilities.aiProviderDetails[provider]?.models ?? [];
    const defaultForProvider = capabilities.aiProviderDetails[provider]?.model || 'gemini-helium';
    if (!selectedModel || (providerModels.length > 0 && !providerModels.includes(selectedModel))) {
      setSelectedModel(defaultForProvider);
    }
  }, [provider, capabilities.aiProviderDetails, selectedModel]);

  const buildSnapshot = () => {
    const currency = data.settings.defaultCurrency;
    const month = currentMonthISO();
    const academic = calculateOverallAcademicSummary(data.courses, data.assessments);
    const cashflow = summarizeTransactionsByCurrency(data.transactions, currency, month);
    return {
      today: todayISO(),
      currency,
      tasksOpen: data.tasks.filter((t) => t.status !== 'done').slice(0, 15).map((t) => ({
        id: t.id,
        title: t.title,
        priority: t.priority,
        category: t.category,
        dueDate: t.dueDate,
      })),
      goalsActive: data.goals.filter((g) => g.status === 'active').slice(0, 10).map((g) => ({
        id: g.id,
        title: g.title,
        progressPercent: g.progressPercent,
        targetDate: g.targetDate,
      })),
      habitRate7Day: deriveHabitCompletionRate(data.habits, data.habitEntries, 7),
      academics: {
        summary: academic,
        courses: data.courses.map((c) => ({ id: c.id, code: c.code, title: c.title, credits: c.credits, currentScore: c.currentScore })),
        upcomingAssessments: data.assessments.filter((a) => a.status !== 'graded').slice(0, 10),
      },
      finance: {
        netBalanceMinor: computeNetBalanceMinor(data.accounts, data.transactions, currency),
        monthlyIncomeMinor: cashflow.incomeMinor,
        monthlyExpenseMinor: cashflow.expenseMinor,
        recentTransactions: data.transactions.slice(0, 10),
      },
      projects: data.projects.slice(0, 10).map((p) => ({
        id: p.id,
        name: p.name,
        status: p.status,
        progressPercent: p.progressPercent,
      })),
      activitySummary: (() => {
        const tz = data.activityPreferences.timezone;
        const sleep = computeSleepSummary(data.activities, data.wellnessCheckins, data.activityPreferences);
        const study = computeStudySummary(data.activities, data.courses, tz);
        return {
          timezone: tz,
          totalRecords: data.activities.length,
          weekAllocation: buildTimeAllocation(data.activities, 7),
          sleep: {
            totalSessions: sleep.totalSessions,
            avgDurationMinutes: sleep.avgDurationMinutes,
            lastNightMinutes: sleep.lastNightMinutes,
            weeklyDebtMinutes: sleep.weeklyDebtMinutes,
            incompleteCount: sleep.incompleteCount,
            correlations: sleep.correlations,
          },
          study: {
            todayMinutes: Math.round(study.todayActiveSeconds / 60),
            weekMinutes: study.actualMinutesWeek,
            plannedMinutesWeek: study.plannedMinutesWeek,
            weekInterruptions: study.weekInterruptions,
            byCourse: study.byCourse.slice(0, 5),
          },
          dataQualityFlags: detectMissingOrInconsistentLogs(data.activities, tz).slice(0, 6),
        };
      })(),
    };
  };

  const calculateLocalWorkspaceSummary = () => {
    const today = todayISO();
    const currency = data.settings.defaultCurrency;
    const openTasks = data.tasks.filter((t) => t.status !== 'done');
    const overdue = openTasks.filter((t) => t.dueDate && t.dueDate < today);
    const high = openTasks.filter((t) => t.priority === 'high' || t.priority === 'critical');
    const academic = calculateOverallAcademicSummary(data.courses, data.assessments);
    const net = computeNetBalanceMinor(data.accounts, data.transactions, currency);
    const habitRate = deriveHabitCompletionRate(data.habits, data.habitEntries, 7);

    const sleep = computeSleepSummary(data.activities, data.wellnessCheckins, data.activityPreferences);
    const study = computeStudySummary(data.activities, data.courses, data.activityPreferences.timezone);
    const flags = detectMissingOrInconsistentLogs(data.activities, data.activityPreferences.timezone);

    const lines = [
      `Date: ${today}`,
      `Tasks: ${openTasks.length} open, ${overdue.length} overdue, ${high.length} high/critical priority.`,
      `Habits: ${data.habits.length > 0 ? `${habitRate}% completion over last 7 days.` : 'No habits logged yet.'}`,
      `Academics: ${academic.activeCourses} active course(s), GPA ${academic.gpa4 !== null ? academic.gpa4.toFixed(2) : 'ungraded'}, ${formatDurationShort(study.weekActiveSeconds)} studied this week.`,
      `Sleep: ${sleep.lastNightMinutes !== null ? `last logged ${formatDurationShort(sleep.lastNightMinutes * 60)}` : 'no sessions logged yet'}${sleep.avgDurationMinutes !== null ? ` (avg ${formatDurationShort(sleep.avgDurationMinutes * 60)})` : ''}.`,
      `Finance: Net balance ${formatMinor(net, currency)} across ${data.accounts.length} account(s) and ${data.transactions.length} ledger entries.`,
      `Projects: ${data.projects.filter((p) => p.status === 'active').length} active project(s).`,
      ...(flags.length > 0 ? [`Activity log checks: ${flags.slice(0, 2).join(' ')}`] : []),
    ];

    setLocalSummary({
      generatedAt: new Date().toISOString(),
      lines,
    });
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed || busy) return;

    const userMsg: ChatMessage = { id: crypto.randomUUID(), role: 'user', text: trimmed };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setPrompt('');
    setBusy(true);

    try {
      const accessToken = getAccessToken();
      if (!accessToken || !user) {
        const msg = 'Live AI unavailable: sign in with Supabase Auth to call /api/ai/chat. Offline workspace records and local calculations remain available below (not AI-generated).';
        setMessages((prev) => [
          ...prev,
          { id: crypto.randomUUID(), role: 'assistant', text: msg, errorCode: 'unauthenticated', isError: true },
        ]);
        return;
      }

      const response = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          workspaceId: data.settings.workspaceId,
          provider,
          model: selectedModel,
          agent,
          prompt: trimmed,
          contextSnapshot: buildSnapshot(),
          history: nextHistory
            .filter((m) => !m.isError)
            .slice(-6)
            .map((m) => ({ role: m.role, text: m.text })),
        }),
      });

      const parsed = await readJsonResponseSafely(response, '/api/ai/chat');
      if (!parsed.ok) {
        logAIExecution({
          agentRole: agent,
          provider,
          model: selectedModel,
          promptSummary: trimmed.slice(0, 120),
          toolNames: [],
          status: 'error',
          errorMessage: parsed.error,
        });
        setLastDiagTest({
          status: 'error',
          provider,
          model: selectedModel,
          errorCode: 'backend_unreachable',
          error: parsed.error,
          checkedAt: new Date().toISOString(),
        });
        setMessages((prev) => [
          ...prev,
          { id: crypto.randomUUID(), role: 'assistant', text: parsed.error, errorCode: 'backend_unreachable', isError: true },
        ]);
        return;
      }

      const body = parsed.data as {
        text?: string;
        model?: string;
        provider?: string;
        routedAgent?: string;
        uncertaintyNotes?: string[];
        escalatedToUser?: boolean;
        contextSources?: Array<{
          id: string;
          sourceClass: string;
          provider: string;
          title: string;
        }>;
        toolCalls?: ProposedCall[];
        error?: string;
        errorCode?: string;
      };

      if (!response.ok) {
        const msg = body.error ?? `Request failed (${response.status}).`;
        const code = body.errorCode ?? (response.status === 503 ? 'missing_key' : response.status === 429 ? 'quota_exceeded' : 'upstream_error');
        logAIExecution({
          agentRole: agent,
          provider,
          model: selectedModel,
          promptSummary: trimmed.slice(0, 120),
          toolNames: [],
          status: 'error',
          errorMessage: msg,
        });
        setLastDiagTest({
          status: 'error',
          provider,
          model: selectedModel,
          errorCode: code,
          error: msg,
          checkedAt: new Date().toISOString(),
        });
        setMessages((prev) => [
          ...prev,
          { id: crypto.randomUUID(), role: 'assistant', text: msg, errorCode: code, isError: true },
        ]);
        return;
      }

      setLastDiagTest({
        status: 'ok',
        provider: (body.provider as AIProvider) ?? provider,
        model: body.model ?? selectedModel,
        errorCode: null,
        error: null,
        checkedAt: new Date().toISOString(),
      });

      const calls = body.toolCalls ?? [];
      logAIExecution({
        agentRole: body.routedAgent ?? agent,
        provider: body.provider ?? provider,
        model: body.model ?? 'unknown',
        promptSummary: trimmed.slice(0, 120),
        toolNames: calls.map((c) => c.name),
        status: calls.length > 0 ? 'awaiting_confirmation' : 'completed',
      });

      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          text: body.text ?? '',
          provider: body.provider ?? provider,
          model: body.model,
          routedAgent: body.routedAgent,
          uncertaintyNotes: body.uncertaintyNotes,
          escalatedToUser: body.escalatedToUser,
          contextSources: body.contextSources,
          toolCalls: calls,
        },
      ]);
    } catch (error) {
      const errText = error instanceof Error ? error.message : 'Network error calling server AI route.';
      setMessages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), role: 'assistant', text: errText, isError: true },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const setCallError = (msgId: string, callId: string, resolutionError: string) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId
          ? {
              ...m,
              toolCalls: m.toolCalls?.map((tc) =>
                tc.id === callId ? { ...tc, resolutionError } : tc
              ),
            }
          : m
      )
    );
  };

  const executeProposedTool = async (msgId: string, call: ProposedCall) => {
    const accessToken = getAccessToken();
    if (!accessToken || !user) {
      setCallError(msgId, call.id, 'Sign in required to confirm and execute this action.');
      return;
    }
    if (!call.confirmationId || !call.confirmationSignature) {
      setCallError(msgId, call.id, 'Missing server confirmation token. Please re-run the prompt.');
      return;
    }

    let approvedToolName = call.name;
    let approvedArgs: Record<string, unknown> = call.arguments;
    let serverExecuted = false;
    let serverExecutionStatus: 'not_executed' | 'succeeded' | 'failed' = 'not_executed';
    let serverExecutionResult: Record<string, unknown> | null = null;
    let serverExecutionError: string | null = null;

    try {
      const confirmRes = await fetch('/api/ai/confirm', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          workspaceId: data.settings.workspaceId,
          confirmationId: call.confirmationId,
          signature: call.confirmationSignature,
          decision: 'approve',
        }),
      });
      const parsedConfirm = await readJsonResponseSafely(confirmRes, '/api/ai/confirm');
      if (!parsedConfirm.ok) {
        setCallError(msgId, call.id, parsedConfirm.error);
        return;
      }
      const confirmBody = parsedConfirm.data as {
        toolName?: string;
        arguments?: Record<string, unknown>;
        executed?: boolean;
        executionStatus?: 'not_executed' | 'succeeded' | 'failed';
        executionResult?: Record<string, unknown> | null;
        executionError?: string | null;
        error?: string;
      };
      if (!confirmRes.ok) {
        setCallError(msgId, call.id, confirmBody.error ?? `Confirmation denied (${confirmRes.status}).`);
        return;
      }
      if (confirmBody.toolName) approvedToolName = confirmBody.toolName;
      if (confirmBody.arguments) approvedArgs = confirmBody.arguments;
      serverExecuted = Boolean(confirmBody.executed);
      serverExecutionStatus = confirmBody.executionStatus ?? (serverExecuted ? 'succeeded' : 'failed');
      serverExecutionResult = confirmBody.executionResult ?? null;
      serverExecutionError = confirmBody.executionError ?? null;
    } catch (err) {
      setCallError(
        msgId,
        call.id,
        err instanceof Error ? err.message : 'Network error verifying confirmation token.'
      );
      return;
    }

    // Never claim or mirror a server mutation unless the server explicitly reported executed: true
    if (!serverExecuted) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? {
                ...m,
                toolCalls: m.toolCalls?.map((tc) =>
                  tc.id === call.id
                    ? {
                        ...tc,
                        resolution: 'approved_failed',
                        executionStatus: serverExecutionStatus,
                        executionResult: serverExecutionResult,
                        resolutionError:
                          serverExecutionError ?? 'Approved on server, but execution did not succeed.',
                      }
                    : tc
                ),
              }
            : m
        )
      );
      return;
    }

    // Mirror successful server-executed Life OS mutations into local state so UI refreshes immediately
    const args = approvedArgs;
    if (approvedToolName === 'create_task') {
      upsertItem('tasks', {
        title: String(args.title ?? 'Untitled task'),
        priority: (args.priority as Priority) || 'medium',
        category: String(args.category ?? 'Personal'),
        status: 'todo',
        dueDate: typeof args.dueDate === 'string' ? args.dueDate : null,
        isDailyPriority: args.priority === 'high' || args.priority === 'critical',
        notes: 'Created via James (server-executed)',
      });
    } else if (approvedToolName === 'create_goal') {
      upsertItem('goals', {
        title: String(args.title ?? 'New goal'),
        category: String(args.category ?? 'Personal'),
        status: 'active',
        progressPercent: 0,
        targetDate: typeof args.targetDate === 'string' ? args.targetDate : null,
        description: 'Created via James (server-executed)',
      });
    } else if (approvedToolName === 'record_transaction') {
      const minor = Math.max(1, Math.round(Number(args.amountMinor ?? 0)));
      upsertItem('transactions', {
        accountId: data.accounts[0]?.id ?? null,
        txType: (args.txType as 'income' | 'expense' | 'transfer') || 'expense',
        category: String(args.category ?? 'General'),
        description: String(args.description ?? 'AI-proposed entry'),
        amountMinor: minor,
        currency: (args.currency as CurrencyCode) || data.settings.defaultCurrency,
        occurredOn: typeof args.occurredOn === 'string' ? args.occurredOn : todayISO(),
        notes: 'Server-executed via James confirmation gate',
      });
    } else if (approvedToolName === 'create_reminder_rule') {
      upsertItem('automationRules', {
        name: String(args.name ?? 'Reminder'),
        triggerEvent: String(args.triggerEvent ?? 'Daily'),
        actionSummary: String(args.actionSummary ?? 'Check priorities'),
        isEnabled: true,
        lastRunAt: null,
      });
    } else if (approvedToolName === 'delete_record') {
      const entityType = String(args.entityType ?? '');
      const recordId = String(args.recordId ?? '');
      const map: Record<string, 'tasks' | 'goals' | 'habits' | 'transactions' | 'courses' | 'projects' | 'knowledgeNotes'> = {
        task: 'tasks',
        goal: 'goals',
        habit: 'habits',
        transaction: 'transactions',
        course: 'courses',
        project: 'projects',
        note: 'knowledgeNotes',
      };
      const col = map[entityType];
      if (col && recordId) {
        deleteItem(col, recordId, `Server-executed James deletion (${entityType})`);
      }
    } else if (approvedToolName === 'propose_activity_record') {
      startActivitySession({
        activityType: (args.activityType as ActivityType) || 'custom',
        title: String(args.title ?? 'Activity'),
        startedAt: typeof args.startedAt === 'string' ? args.startedAt : new Date().toISOString(),
        endedAt: typeof args.endedAt === 'string' ? args.endedAt : new Date().toISOString(),
        status: 'completed',
        captureMethod: 'ai_proposed',
        sourceClass: 'ai_proposed',
        qualityRating:
          args.qualityRating !== undefined && args.qualityRating !== null
            ? Math.max(1, Math.min(5, Math.round(Number(args.qualityRating))))
            : null,
        notes: typeof args.notes === 'string' ? args.notes : 'Server-executed via James confirmation gate',
        allowDuplicate: true,
      });
    }

    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId
          ? {
              ...m,
              toolCalls: m.toolCalls?.map((tc) =>
                tc.id === call.id
                  ? {
                      ...tc,
                      resolution: 'executed',
                      executionStatus: 'succeeded',
                      executionResult: serverExecutionResult,
                      resolutionError: undefined,
                    }
                  : tc
              ),
            }
          : m
      )
    );
  };

  const cancelProposedTool = async (msgId: string, call: ProposedCall) => {
    const accessToken = getAccessToken();
    if (accessToken && user && call.confirmationId && call.confirmationSignature) {
      try {
        await fetch('/api/ai/confirm', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            workspaceId: data.settings.workspaceId,
            confirmationId: call.confirmationId,
            signature: call.confirmationSignature,
            decision: 'reject',
          }),
        });
      } catch {
        // Still cancel locally so UI never stays stuck
      }
    }

    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId
          ? {
              ...m,
              toolCalls: m.toolCalls?.map((tc) =>
                tc.id === call.id ? { ...tc, resolution: 'cancelled', resolutionError: undefined } : tc
              ),
            }
          : m
      )
    );
  };

  const selectedReady = capabilities[provider];

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50">
      <div className="w-full max-w-lg h-full flex flex-col border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1525]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Yankho Intelligence
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Grounded orchestrator · All state changes require confirmation
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Yankho Intelligence"
            className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="grid grid-cols-2 gap-2.5">
            <select
              value={agent}
              onChange={(e) => setAgent(e.target.value as AgentRole)}
              className={`${inputClass} text-xs min-h-[36px]`}
              aria-label="Specialist agent"
            >
              <option value="orchestrator">Orchestrator</option>
              <option value="planner">Daily Planner</option>
              <option value="academics">Academics Specialist</option>
              <option value="finance">Finance Specialist</option>
              <option value="goals_habits">Goals & Habits</option>
              <option value="projects">Projects Specialist</option>
            </select>
            <select
              value={provider}
              onChange={(e) => {
                const next = e.target.value as AIProvider;
                setProvider(next);
                setSelectedModel(capabilities.aiProviderDetails[next]?.model || 'gemini-helium');
              }}
              className={`${inputClass} text-xs min-h-[36px]`}
              aria-label="AI provider"
            >
              <option value="gemini">
                Gemini ({capabilities.status === 'unreachable' ? 'backend unreachable' : capabilities.gemini ? 'ready' : 'key missing'})
              </option>
              <option value="openai">
                OpenAI ({capabilities.status === 'unreachable' ? 'backend unreachable' : capabilities.openai ? 'ready' : 'key missing'})
              </option>
              <option value="anthropic">
                Anthropic ({capabilities.status === 'unreachable' ? 'backend unreachable' : capabilities.anthropic ? 'ready' : 'key missing'})
              </option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className={`${inputClass} text-xs min-h-[34px] font-mono flex-1`}
              aria-label="AI model"
            >
              {availableModels.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setShowDiagnostics((v) => !v)}
              className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap cursor-pointer"
            >
              {showDiagnostics ? 'Hide diagnostics' : 'AI diagnostics'}
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {showDiagnostics && (
            <AIDiagnosticsPanel
              provider={provider}
              model={selectedModel}
              lastTest={lastDiagTest}
              onTestResult={setLastDiagTest}
              compact
            />
          )}

          {capabilities.status === 'unreachable' ? (
            <div className="rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/20 p-3 text-xs text-rose-900 dark:text-rose-200 leading-relaxed space-y-1">
              <p className="font-semibold">
                AI Unavailable — Backend API unreachable (/api/*)
              </p>
              {capabilities.statusError && <p>{capabilities.statusError}</p>}
              <p>
                No AI response will be substituted with simulated text. You can still inspect and calculate offline workspace records below.
              </p>
            </div>
          ) : capabilities.status === 'connected' && !selectedReady ? (
            <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/20 p-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed space-y-1">
              <p className="font-semibold">
                Live AI Unavailable — {capabilities.aiProviderDetails[provider].envVar} is missing
              </p>
              <p>
                The backend is reachable and configured for <span className="font-mono">{provider} / {selectedModel}</span>, but{' '}
                <span className="font-mono">{capabilities.aiProviderDetails[provider].envVar}</span> is not set in the server runtime environment or Secret Manager. Selecting Helium as the build model in AI Studio does not automatically supply a runtime API key.
              </p>
            </div>
          ) : null}

          {messages.length === 0 && (
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Ask live Gemini Intelligence about your stored tasks, courses, GPA, finances, goals, or projects. All state-changing proposals require explicit confirmation.
            </p>
          )}

          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`rounded-xl p-3.5 text-xs leading-relaxed ${
                msg.role === 'user'
                  ? 'bg-blue-600 text-white ml-8'
                  : msg.isError
                  ? 'border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/20 text-rose-800 dark:text-rose-200 mr-4'
                  : 'border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#111827] text-slate-800 dark:text-slate-200 mr-4'
              }`}
            >
              {msg.isError && msg.errorCode && (
                <div className="mb-1 text-[10px] font-mono uppercase tracking-wide text-rose-700 dark:text-rose-300">
                  AI Error · {describeAIErrorCode(msg.errorCode)}
                </div>
              )}
              {(msg.provider || msg.routedAgent) && !msg.isError && (
                <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                  {msg.provider && <span>Live AI · {msg.provider}{msg.model ? ` · ${msg.model}` : ''}</span>}
                  {msg.routedAgent && <span>agent: {msg.routedAgent}</span>}
                  {msg.contextSources && msg.contextSources.length > 0 && (
                    <span>sources: {msg.contextSources.length}</span>
                  )}
                </div>
              )}
              <div className="whitespace-pre-wrap">{msg.text}</div>

              {msg.uncertaintyNotes && msg.uncertaintyNotes.length > 0 && (
                <div className="mt-2.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/20 px-2.5 py-2 text-[11px] text-amber-900 dark:text-amber-200 space-y-1">
                  {msg.uncertaintyNotes.map((note, idx) => (
                    <p key={idx}>{note}</p>
                  ))}
                </div>
              )}

              {msg.toolCalls && msg.toolCalls.length > 0 && (
                <div className="mt-3 space-y-2">
                  {msg.toolCalls.map((call) => (
                    <div
                      key={call.id}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-3"
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                        <ShieldAlert className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                        <span>Proposed tool: {call.name}</span>
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                        {call.reason}
                      </p>
                      <pre className="mt-2 p-2 rounded bg-slate-100 dark:bg-slate-950 text-[11px] font-mono overflow-x-auto text-slate-700 dark:text-slate-300">
                        {JSON.stringify(call.arguments, null, 2)}
                      </pre>
                      {call.resolutionError && (
                        <div className="mt-2 rounded bg-rose-50 dark:bg-rose-950/30 border border-rose-300 dark:border-rose-800 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-200">
                          {call.resolutionError}
                        </div>
                      )}
                      {call.requiredRoles && call.requiredRoles.length > 0 && (
                        <p className="mt-1.5 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                          Required role: {call.requiredRoles.join(' or ')}
                        </p>
                      )}
                      {call.resolution ? (
                        <div className="mt-2 space-y-1">
                          <div
                            className={`flex items-center gap-1.5 text-[11px] font-medium ${
                              call.resolution === 'executed'
                                ? 'text-emerald-700 dark:text-emerald-300'
                                : call.resolution === 'approved_failed'
                                ? 'text-amber-700 dark:text-amber-300'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>
                              {call.resolution === 'executed'
                                ? 'Approved & executed on server.'
                                : call.resolution === 'approved_failed'
                                ? 'Approved — execution failed on server (no silent fallback).'
                                : 'Rejected — no changes made.'}
                            </span>
                          </div>
                          {call.executionResult && (
                            <div className="text-[10px] font-mono text-slate-500 break-words">
                              Result: {JSON.stringify(call.executionResult)}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="mt-2.5 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void executeProposedTool(msg.id, call)}
                            className={primaryBtnClass}
                          >
                            Confirm & Execute
                          </button>
                          <button
                            type="button"
                            onClick={() => void cancelProposedTool(msg.id, call)}
                            className={dangerBtnClass}
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
          {localSummary && (
            <div className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900/70 p-3.5 text-xs space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                  <Calculator className="w-3.5 h-3.5 text-slate-500" />
                  <span>Workspace Summary (Local Calculation · Not AI)</span>
                </div>
                <button
                  type="button"
                  onClick={() => setLocalSummary(null)}
                  className="text-[11px] text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
              <ul className="space-y-1 text-slate-700 dark:text-slate-300 list-disc pl-4">
                {localSummary.lines.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
              <p className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                Computed offline directly from IndexedDB records · {new Date(localSummary.generatedAt).toLocaleTimeString()}
              </p>
            </div>
          )}
        </div>

        <form onSubmit={(e) => void handleSend(e)} className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <div className="flex gap-2">
            <input
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={`Ask ${provider} (${selectedModel})...`}
              className={inputClass}
              aria-label="Prompt for Yankho Intelligence"
            />
            <button type="submit" disabled={busy || !prompt.trim()} className={`${primaryBtnClass} disabled:opacity-50`}>
              <Send className="w-4 h-4" />
            </button>
          </div>
          <button
            type="button"
            onClick={calculateLocalWorkspaceSummary}
            className={`${secondaryBtnClass} w-full text-[11px] min-h-[34px] inline-flex items-center justify-center gap-1.5`}
          >
            <Calculator className="w-3.5 h-3.5" />
            Calculate Local Workspace Summary (Not AI)
          </button>
        </form>
      </div>
    </div>
  );
}
