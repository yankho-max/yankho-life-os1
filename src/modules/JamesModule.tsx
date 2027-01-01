import React, { useCallback, useEffect, useState } from 'react';
import { Check, Edit3, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import { useOS } from '../lib/store.tsx';
import {
  dangerBtnClass,
  inputClass,
  labelClass,
  PageHeader,
  Panel,
  primaryBtnClass,
  secondaryBtnClass,
} from '../components/ModulePrimitives.tsx';

type TabId = 'identity' | 'memories' | 'approvals' | 'runs' | 'context';
type MemoryCategory =
  | 'profile_preference'
  | 'historical_fact'
  | 'goal_commitment'
  | 'decision'
  | 'ongoing_project'
  | 'approved_pattern'
  | 'contextual_observation';
type MemoryStatus = 'proposed' | 'approved' | 'rejected' | 'archived';

interface JamesIdentity {
  workspaceId: string;
  displayName: string;
  roleSummary: string;
  personalityTraits: string[];
  communicationStyle: 'concise_structured' | 'conversational' | 'executive_brief' | 'coaching';
  autonomyLevel: 'advisory' | 'assisted' | 'delegated_safe';
  escalationConfidenceThreshold: number;
  proactiveBriefingEnabled: boolean;
  proactiveBriefingTime: string;
  updatedAt: string;
}

interface JamesMemory {
  id: string;
  category: MemoryCategory;
  title: string;
  content: string;
  provenanceType: string;
  provenanceLabel: string;
  confidence: number;
  approvalStatus: MemoryStatus;
  approvedAt: string | null;
  expiresAt: string | null;
  updatedAt: string;
}

interface ApprovalItem {
  confirmationId: string;
  agentRunId: string | null;
  toolName: string;
  arguments: Record<string, unknown>;
  sensitivity: string;
  status: string;
  executionStatus: string;
  executionResult: Record<string, unknown> | null;
  executionError: string | null;
  createdAt: string;
  resolvedAt: string | null;
  executedAt: string | null;
}

interface AgentRunItem {
  id: string;
  agentRole: string;
  provider: string;
  model: string;
  promptSummary: string;
  proposedToolCount: number;
  uncertaintyNotes: string[];
  escalatedToUser: boolean;
  status: string;
  errorMessage: string | null;
  durationMs: number | null;
  createdAt: string;
}

interface DecisionItem {
  id: string;
  runId: string | null;
  title: string;
  rationale: string;
  confidence: number;
  sourceAttributions: string[];
  status: string;
  createdAt: string;
}

interface ContextBundle {
  generatedAt: string;
  sourceCounts: {
    lifeOsRecords: number;
    approvedMemories: number;
    externalRecords: number;
    derivedMetrics: number;
  };
  items: Array<{
    id: string;
    sourceClass: string;
    provider: string;
    sourceRef: string;
    title: string;
    content: string;
    timestamp: string;
    confidence: number;
  }>;
}

interface RegisteredAgent {
  id: string;
  name: string;
  domain: string;
  allowedTools: string[];
}

const MEMORY_CATEGORIES: Array<{ value: MemoryCategory; label: string }> = [
  { value: 'profile_preference', label: 'Profile & Preferences' },
  { value: 'historical_fact', label: 'Historical Facts' },
  { value: 'goal_commitment', label: 'Goals & Commitments' },
  { value: 'decision', label: 'Decisions' },
  { value: 'ongoing_project', label: 'Ongoing Projects' },
  { value: 'approved_pattern', label: 'Approved Lessons & Patterns' },
  { value: 'contextual_observation', label: 'Temporary Contextual Observation' },
];

export function JamesModule({
  onOpenAI,
  onOpenAuth,
}: {
  onOpenAI: () => void;
  onOpenAuth: () => void;
}) {
  const { data, user, getAccessToken } = useOS();
  const [tab, setTab] = useState<TabId>('identity');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [persistenceMode, setPersistenceMode] = useState<'supabase' | 'memory' | null>(null);

  const [agents, setAgents] = useState<RegisteredAgent[]>([]);
  const [identity, setIdentity] = useState<JamesIdentity | null>(null);
  const [traitsInput, setTraitsInput] = useState('');
  const [memories, setMemories] = useState<JamesMemory[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | MemoryStatus>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | MemoryCategory>('all');
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [runs, setRuns] = useState<AgentRunItem[]>([]);
  const [decisions, setDecisions] = useState<DecisionItem[]>([]);
  const [contextBundle, setContextBundle] = useState<ContextBundle | null>(null);

  const [newMemCat, setNewMemCat] = useState<MemoryCategory>('profile_preference');
  const [newMemTitle, setNewMemTitle] = useState('');
  const [newMemContent, setNewMemContent] = useState('');
  const [newMemApproved, setNewMemApproved] = useState(true);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');

  const workspaceId = data.settings.workspaceId;

  const authedFetch = useCallback(
    async (path: string, init?: RequestInit) => {
      const token = getAccessToken();
      if (!token) throw new Error('Sign in required.');
      const res = await fetch(path, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          ...(init?.headers ?? {}),
        },
      });
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok) throw new Error(String(json.error ?? `Request failed (${res.status})`));
      return json;
    },
    [getAccessToken]
  );

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const agentRes = await fetch('/api/james/agents');
      if (agentRes.ok) {
        const j = (await agentRes.json()) as { agents?: RegisteredAgent[] };
        setAgents(j.agents ?? []);
      }
    } catch {
      // Ignore agent catalog error if offline
    }

    if (!user || !getAccessToken()) return;

    setBusy(true);
    try {
      const qs = `workspaceId=${encodeURIComponent(workspaceId)}`;
      const [idRes, memRes, appRes, runRes, decRes, ctxRes] = await Promise.all([
        authedFetch(`/api/james/identity?${qs}`),
        authedFetch(`/api/james/memories?${qs}`),
        authedFetch(`/api/james/approvals?${qs}`),
        authedFetch(`/api/james/runs?${qs}`),
        authedFetch(`/api/james/decisions?${qs}`),
        authedFetch(`/api/james/context?${qs}`),
      ]);

      const loadedId = idRes.identity as JamesIdentity;
      setIdentity(loadedId);
      setTraitsInput(loadedId.personalityTraits.join(', '));
      setPersistenceMode((idRes.persistenceMode as 'supabase' | 'memory') ?? null);
      setMemories((memRes.memories as JamesMemory[]) ?? []);
      setApprovals((appRes.approvals as ApprovalItem[]) ?? []);
      setRuns((runRes.runs as AgentRunItem[]) ?? []);
      setDecisions((decRes.decisions as DecisionItem[]) ?? []);
      setContextBundle(ctxRes as unknown as ContextBundle);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load James Core data.');
    } finally {
      setBusy(false);
    }
  }, [authedFetch, getAccessToken, user, workspaceId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveIdentity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identity) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await authedFetch('/api/james/identity', {
        method: 'PUT',
        body: JSON.stringify({
          ...identity,
          workspaceId,
          personalityTraits: traitsInput
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
        }),
      });
      setIdentity(res.identity as JamesIdentity);
      setNotice('James identity and autonomy settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save identity.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunBriefingNow = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const openTasks = data.tasks.filter((t) => t.status !== 'done').length;
      const activeGoals = data.goals.filter((g) => g.status === 'active').length;
      const activeProjects = data.projects.filter((p) => p.status === 'active' || p.status === 'planning').length;
      const upcomingAssessments = data.assessments.filter((a) => a.status !== 'graded' && a.status !== 'submitted').length;
      const res = await authedFetch('/api/jobs/briefings/run', {
        method: 'POST',
        body: JSON.stringify({
          workspaceId,
          force: true,
          snapshot: { openTasks, activeGoals, activeProjects, upcomingAssessments },
        }),
      });
      const result = res.result as {
        generated?: boolean;
        aiGenerated?: boolean;
        aiErrorCode?: string | null;
        aiError?: string | null;
        skippedReason?: string;
      } | undefined;
      if (result?.generated && result.aiGenerated) {
        setNotice('Live Gemini daily briefing generated and logged in Runs & Decisions.');
      } else if (result?.generated && !result.aiGenerated) {
        setError(
          `AI briefing unavailable (${result.aiErrorCode ?? 'missing_key'}): ${
            result.aiError ?? 'GEMINI_API_KEY is not set on the server.'
          } Logged workspace record counts only (not AI-generated).`
        );
      } else {
        setNotice(result?.skippedReason || 'Briefing check finished.');
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate daily briefing.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemTitle.trim() || !newMemContent.trim()) return;
    setError(null);
    setNotice(null);
    try {
      await authedFetch('/api/james/memories', {
        method: 'POST',
        body: JSON.stringify({
          workspaceId,
          category: newMemCat,
          title: newMemTitle.trim(),
          content: newMemContent.trim(),
          approvalStatus: newMemApproved ? 'approved' : 'proposed',
        }),
      });
      setNewMemTitle('');
      setNewMemContent('');
      setNotice('Memory saved.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save memory.');
    }
  };

  const handleUpdateMemory = async (id: string, patch: Record<string, unknown>) => {
    setError(null);
    try {
      await authedFetch(`/api/james/memories/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ workspaceId, ...patch }),
      });
      setEditingId(null);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update memory.');
    }
  };

  const handleDeleteMemory = async (id: string) => {
    setError(null);
    try {
      await authedFetch(`/api/james/memories/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspaceId)}`, {
        method: 'DELETE',
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete memory.');
    }
  };

  const filteredMemories = memories.filter((m) => {
    if (statusFilter !== 'all' && m.approvalStatus !== statusFilter) return false;
    if (categoryFilter !== 'all' && m.category !== categoryFilter) return false;
    return true;
  });

  const tabs: Array<{ id: TabId; label: string }> = [
    { id: 'identity', label: 'Identity & Autonomy' },
    { id: 'memories', label: `Memory (${memories.length})` },
    { id: 'approvals', label: `Approvals & Executions (${approvals.length})` },
    { id: 'runs', label: `Runs & Decisions (${runs.length})` },
    { id: 'context', label: 'Context Inspector' },
  ];

  return (
    <div>
      <PageHeader
        title="James Core"
        description="Manage James's identity, autonomy boundaries, approved long-term memory, specialist routing, execution audit trail, and unified context."
        actions={
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => void loadAll()} disabled={busy} className={secondaryBtnClass}>
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            <button type="button" onClick={onOpenAI} className={primaryBtnClass}>
              <Sparkles className="w-3.5 h-3.5" />
              <span>Open James Chat</span>
            </button>
          </div>
        }
      />

      {!user ? (
        <Panel title="Authentication Required" subtitle="James Core endpoints are strictly workspace-authenticated.">
          <p className="text-xs text-slate-600 dark:text-slate-400 mb-4 leading-relaxed">
            Sign in with Supabase Auth to configure James's identity, inspect approved memories, review server-enforced approvals, and audit execution logs.
          </p>
          <button type="button" onClick={onOpenAuth} className={primaryBtnClass}>
            Sign in with Supabase
          </button>
          {agents.length > 0 && (
            <div className="mt-6 pt-5 border-t border-slate-200 dark:border-slate-800">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-3">
                Registered Specialist Agents ({agents.length})
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {agents.map((a) => (
                  <div key={a.id} className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 text-xs">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">{a.name}</div>
                    <div className="text-slate-500 dark:text-slate-400 mt-0.5">{a.domain}</div>
                    <div className="mt-2 font-mono text-[10px] text-slate-500 dark:text-slate-400">
                      Tools: {a.allowedTools.join(', ')}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Panel>
      ) : (
        <>
          {persistenceMode === 'memory' && (
            <div className="mb-4 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/20 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200">
              Server is currently using in-memory dev storage for James Core because <span className="font-mono">SUPABASE_SERVICE_ROLE_KEY</span> is unset or migration <span className="font-mono">0007</span> has not yet been applied.
            </div>
          )}
          {error && (
            <div className="mb-4 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/20 px-4 py-2.5 text-xs text-rose-800 dark:text-rose-200">
              {error}
            </div>
          )}
          {notice && (
            <div className="mb-4 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/20 px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-200">
              {notice}
            </div>
          )}

          <div className="flex flex-wrap gap-2 mb-6 border-b border-slate-200 dark:border-slate-800 pb-3">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                  tab === t.id
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === 'identity' && identity && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <Panel title="Identity & Autonomy Configuration" subtitle={`Updated ${identity.updatedAt.slice(0, 19).replace('T', ' ')} UTC`}>
                <form onSubmit={(e) => void handleSaveIdentity(e)} className="space-y-4">
                  <div>
                    <label className={labelClass} htmlFor="james-name">Companion Name</label>
                    <input
                      id="james-name"
                      value={identity.displayName}
                      onChange={(e) => setIdentity({ ...identity, displayName: e.target.value })}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="james-role">Role Summary</label>
                    <textarea
                      id="james-role"
                      rows={2}
                      value={identity.roleSummary}
                      onChange={(e) => setIdentity({ ...identity, roleSummary: e.target.value })}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="james-traits">Personality Traits (comma-separated)</label>
                    <input
                      id="james-traits"
                      value={traitsInput}
                      onChange={(e) => setTraitsInput(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className={labelClass} htmlFor="james-style">Communication Style</label>
                      <select
                        id="james-style"
                        value={identity.communicationStyle}
                        onChange={(e) =>
                          setIdentity({
                            ...identity,
                            communicationStyle: e.target.value as JamesIdentity['communicationStyle'],
                          })
                        }
                        className={inputClass}
                      >
                        <option value="concise_structured">Concise & Structured</option>
                        <option value="executive_brief">Executive Brief</option>
                        <option value="conversational">Conversational</option>
                        <option value="coaching">Coaching</option>
                      </select>
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="james-autonomy">Autonomy Level</label>
                      <select
                        id="james-autonomy"
                        value={identity.autonomyLevel}
                        onChange={(e) =>
                          setIdentity({
                            ...identity,
                            autonomyLevel: e.target.value as JamesIdentity['autonomyLevel'],
                          })
                        }
                        className={inputClass}
                      >
                        <option value="advisory">Advisory (propose only)</option>
                        <option value="assisted">Assisted (confirmed actions)</option>
                        <option value="delegated_safe">Delegated Safe (still gates sensitive)</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="james-threshold">
                      Uncertainty Escalation Threshold: <span className="font-mono">{identity.escalationConfidenceThreshold.toFixed(2)}</span>
                    </label>
                    <input
                      id="james-threshold"
                      type="range"
                      min={0.2}
                      max={0.95}
                      step={0.05}
                      value={identity.escalationConfidenceThreshold}
                      onChange={(e) =>
                        setIdentity({ ...identity, escalationConfidenceThreshold: Number(e.target.value) })
                      }
                      className="w-full"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={identity.proactiveBriefingEnabled}
                        onChange={(e) =>
                          setIdentity({ ...identity, proactiveBriefingEnabled: e.target.checked })
                        }
                      />
                      <span>Enable proactive daily briefing</span>
                    </label>
                    <input
                      type="time"
                      value={identity.proactiveBriefingTime}
                      onChange={(e) => setIdentity({ ...identity, proactiveBriefingTime: e.target.value })}
                      className={`${inputClass} w-28`}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button type="submit" disabled={busy} className={primaryBtnClass}>
                      Save Identity Settings
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRunBriefingNow()}
                      className={secondaryBtnClass}
                    >
                      Run Briefing Now
                    </button>
                  </div>
                </form>
              </Panel>

              <Panel title="Specialist Agent Registry" subtitle="Tool execution is strictly restricted to each specialist's allowlist.">
                <div className="space-y-3">
                  {agents.map((a) => (
                    <div key={a.id} className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">{a.name}</span>
                        <span className="font-mono text-[10px] text-slate-500">{a.id}</span>
                      </div>
                      <p className="text-slate-500 dark:text-slate-400 mt-1">{a.domain}</p>
                      <p className="mt-2 font-mono text-[10px] text-slate-600 dark:text-slate-400">
                        Allowed tools: {a.allowedTools.join(', ')}
                      </p>
                    </div>
                  ))}
                </div>
              </Panel>
            </div>
          )}

          {tab === 'memories' && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <Panel title="Add Structured Memory" subtitle="Only approved memories enter James's reasoning context.">
                <form onSubmit={(e) => void handleAddMemory(e)} className="space-y-3">
                  <div>
                    <label className={labelClass} htmlFor="mem-cat">Category</label>
                    <select
                      id="mem-cat"
                      value={newMemCat}
                      onChange={(e) => setNewMemCat(e.target.value as MemoryCategory)}
                      className={inputClass}
                    >
                      {MEMORY_CATEGORIES.map((c) => (
                        <option key={c.value} value={c.value}>{c.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="mem-title">Title</label>
                    <input
                      id="mem-title"
                      value={newMemTitle}
                      onChange={(e) => setNewMemTitle(e.target.value)}
                      placeholder="e.g. Study block preference"
                      className={inputClass}
                      required
                    />
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="mem-content">Statement</label>
                    <textarea
                      id="mem-content"
                      rows={3}
                      value={newMemContent}
                      onChange={(e) => setNewMemContent(e.target.value)}
                      placeholder="Concise factual memory..."
                      className={inputClass}
                      required
                    />
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newMemApproved}
                      onChange={(e) => setNewMemApproved(e.target.checked)}
                    />
                    <span>Approve immediately for James context</span>
                  </label>
                  <button type="submit" className={primaryBtnClass}>Save Memory</button>
                </form>
              </Panel>

              <div className="lg:col-span-2">
                <Panel
                  title="Memory Library"
                  subtitle="Provenance, confidence, approval status, correction, and deletion controls."
                  action={
                    <div className="flex gap-2">
                      <select
                        value={statusFilter}
                        onChange={(e) => setStatusFilter(e.target.value as 'all' | MemoryStatus)}
                        className={`${inputClass} text-xs min-h-[32px] py-1`}
                      >
                        <option value="all">All statuses</option>
                        <option value="proposed">Proposed</option>
                        <option value="approved">Approved</option>
                        <option value="rejected">Rejected</option>
                        <option value="archived">Archived</option>
                      </select>
                      <select
                        value={categoryFilter}
                        onChange={(e) => setCategoryFilter(e.target.value as 'all' | MemoryCategory)}
                        className={`${inputClass} text-xs min-h-[32px] py-1`}
                      >
                        <option value="all">All categories</option>
                        {MEMORY_CATEGORIES.map((c) => (
                          <option key={c.value} value={c.value}>{c.label}</option>
                        ))}
                      </select>
                    </div>
                  }
                >
                  {filteredMemories.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">No memories match the current filter.</p>
                  ) : (
                    <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredMemories.map((m) => (
                        <li key={m.id} className="py-3.5 text-xs space-y-2">
                          {editingId === m.id ? (
                            <div className="space-y-2">
                              <input
                                value={editTitle}
                                onChange={(e) => setEditTitle(e.target.value)}
                                className={inputClass}
                              />
                              <textarea
                                rows={2}
                                value={editContent}
                                onChange={(e) => setEditContent(e.target.value)}
                                className={inputClass}
                              />
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleUpdateMemory(m.id, { title: editTitle, content: editContent })
                                  }
                                  className={primaryBtnClass}
                                >
                                  Save
                                </button>
                                <button type="button" onClick={() => setEditingId(null)} className={secondaryBtnClass}>
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div>
                                  <span className="font-semibold text-slate-900 dark:text-slate-100">{m.title}</span>
                                  <span className="ml-2 font-mono text-[10px] text-slate-500">{m.category}</span>
                                </div>
                                <span
                                  className={`px-2 py-0.5 rounded font-mono text-[10px] ${
                                    m.approvalStatus === 'approved'
                                      ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300'
                                      : m.approvalStatus === 'proposed'
                                      ? 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                                      : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                                  }`}
                                >
                                  {m.approvalStatus}
                                </span>
                              </div>
                              <p className="text-slate-700 dark:text-slate-300 leading-relaxed">{m.content}</p>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                                <span>
                                  {m.provenanceType} ({m.provenanceLabel || 'unspecified'}) · conf {m.confidence.toFixed(2)}
                                  {m.expiresAt ? ` · expires ${m.expiresAt.slice(0, 10)}` : ''}
                                </span>
                                <div className="flex items-center gap-1.5">
                                  {m.approvalStatus !== 'approved' && (
                                    <button
                                      type="button"
                                      onClick={() => void handleUpdateMemory(m.id, { approvalStatus: 'approved' })}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 cursor-pointer"
                                    >
                                      <Check className="w-3 h-3" />
                                      <span>Approve</span>
                                    </button>
                                  )}
                                  {m.approvalStatus === 'proposed' && (
                                    <button
                                      type="button"
                                      onClick={() => void handleUpdateMemory(m.id, { approvalStatus: 'rejected' })}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-300 cursor-pointer"
                                    >
                                      <X className="w-3 h-3" />
                                      <span>Reject</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingId(m.id);
                                      setEditTitle(m.title);
                                      setEditContent(m.content);
                                    }}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                                  >
                                    <Edit3 className="w-3 h-3" />
                                    <span>Edit</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteMemory(m.id)}
                                    className={dangerBtnClass}
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                </div>
                              </div>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </Panel>
              </div>
            </div>
          )}

          {tab === 'approvals' && (
            <Panel
              title="Approval & Execution Audit Queue"
              subtitle="Strictly distinguishes Proposed → Approved → Executed (or Failed)."
            >
              {approvals.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">No confirmation records yet.</p>
              ) : (
                <div className="space-y-3">
                  {approvals.map((item) => (
                    <div key={item.confirmationId} className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 text-xs space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">{item.toolName}</span>
                        <div className="flex items-center gap-2 font-mono text-[10px]">
                          <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                            Approval: {item.status}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded ${
                              item.executionStatus === 'succeeded'
                                ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300'
                                : item.executionStatus === 'failed'
                                ? 'bg-rose-100 dark:bg-rose-950/50 text-rose-800 dark:text-rose-300'
                                : 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                            }`}
                          >
                            Execution: {item.executionStatus}
                          </span>
                        </div>
                      </div>
                      <pre className="p-2 rounded bg-slate-100 dark:bg-slate-950 font-mono text-[11px] overflow-x-auto">
                        {JSON.stringify(item.arguments, null, 2)}
                      </pre>
                      {item.executionResult && (
                        <div className="text-[11px] font-mono text-emerald-700 dark:text-emerald-300 break-words">
                          Result: {JSON.stringify(item.executionResult)}
                        </div>
                      )}
                      {item.executionError && (
                        <div className="text-[11px] text-rose-700 dark:text-rose-300">
                          Error: {item.executionError}
                        </div>
                      )}
                      <div className="text-[10px] font-mono text-slate-500">
                        Proposed {item.createdAt.slice(0, 19).replace('T', ' ')}
                        {item.resolvedAt ? ` · Decided ${item.resolvedAt.slice(0, 19).replace('T', ' ')}` : ''}
                        {item.executedAt ? ` · Executed ${item.executedAt.slice(0, 19).replace('T', ' ')}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          )}

          {tab === 'runs' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <Panel title="Agent Run History" subtitle="Every specialist routing and provider invocation.">
                {runs.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">No agent runs recorded yet.</p>
                ) : (
                  <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                    {runs.map((r) => (
                      <li key={r.id} className="py-3 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {r.agentRole} · {r.provider}/{r.model}
                          </span>
                          <span className="font-mono text-[10px] text-slate-500">{r.status}</span>
                        </div>
                        <p className="text-slate-600 dark:text-slate-400">{r.promptSummary}</p>
                        {r.uncertaintyNotes.length > 0 && (
                          <p className="text-[11px] text-amber-700 dark:text-amber-300">
                            Escalated: {r.uncertaintyNotes.join(' ')}
                          </p>
                        )}
                        {r.errorMessage && <p className="text-[11px] text-rose-700 dark:text-rose-300">{r.errorMessage}</p>}
                        <p className="text-[10px] font-mono text-slate-500">
                          {r.createdAt.slice(0, 19).replace('T', ' ')} · {r.proposedToolCount} tool(s)
                          {r.durationMs !== null ? ` · ${r.durationMs}ms` : ''}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>

              <Panel title="Decision History" subtitle="Recorded proposals and escalations with source attributions.">
                {decisions.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">No decisions recorded yet.</p>
                ) : (
                  <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                    {decisions.map((d) => (
                      <li key={d.id} className="py-3 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">{d.title}</span>
                          <span className="font-mono text-[10px] text-slate-500">
                            {d.status} · conf {d.confidence.toFixed(2)}
                          </span>
                        </div>
                        <p className="text-slate-600 dark:text-slate-400">{d.rationale}</p>
                        {d.sourceAttributions.length > 0 && (
                          <p className="text-[10px] font-mono text-slate-500">
                            Sources: {d.sourceAttributions.join(', ')}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            </div>
          )}

          {tab === 'context' && (
            <Panel
              title="Unified Personal Context Inspector"
              subtitle={
                contextBundle
                  ? `Snapshot generated ${contextBundle.generatedAt.slice(0, 19).replace('T', ' ')} UTC`
                  : 'Inspect exactly what James is allowed to see.'
              }
            >
              {contextBundle ? (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 text-xs">
                      <div className="text-slate-500 dark:text-slate-400">Approved Memories</div>
                      <div className="text-lg font-semibold tabular-nums mt-0.5">{contextBundle.sourceCounts.approvedMemories}</div>
                    </div>
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 text-xs">
                      <div className="text-slate-500 dark:text-slate-400">External Records</div>
                      <div className="text-lg font-semibold tabular-nums mt-0.5">{contextBundle.sourceCounts.externalRecords}</div>
                    </div>
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 text-xs">
                      <div className="text-slate-500 dark:text-slate-400">Life OS Records</div>
                      <div className="text-lg font-semibold tabular-nums mt-0.5">{contextBundle.sourceCounts.lifeOsRecords}</div>
                    </div>
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 text-xs">
                      <div className="text-slate-500 dark:text-slate-400">Derived Metrics</div>
                      <div className="text-lg font-semibold tabular-nums mt-0.5">{contextBundle.sourceCounts.derivedMetrics}</div>
                    </div>
                  </div>
                  {contextBundle.items.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      No approved memories or synced external records are currently loaded. Unapproved memory proposals are strictly excluded.
                    </p>
                  ) : (
                    <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                      {contextBundle.items.map((item) => (
                        <li key={item.id} className="py-3 text-xs space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900 dark:text-slate-100">{item.title}</span>
                            <span className="font-mono text-[10px] text-slate-500">
                              {item.sourceClass} · {item.provider}
                            </span>
                          </div>
                          <p className="text-slate-600 dark:text-slate-400 break-words">{item.content}</p>
                          <p className="text-[10px] font-mono text-slate-500">
                            ref: {item.sourceRef} · {item.timestamp.slice(0, 19).replace('T', ' ')} · conf {item.confidence.toFixed(2)}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400">Loading context...</p>
              )}
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
