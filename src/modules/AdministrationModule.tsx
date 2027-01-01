import React, { useCallback, useEffect, useState } from 'react';
import { Bell, Download, Moon, Play, Plus, RefreshCw, Sun, Trash2, Upload, Users } from 'lucide-react';
import { exportToCSV, todayISO } from '../lib/calculations.ts';
import { SUPPORTED_CURRENCIES } from '../lib/money.ts';
import { isLockedModule, MODULE_REGISTRY } from '../lib/modules.ts';
import { useOS } from '../lib/store.tsx';
import { AIDiagnosticsPanel } from '../components/AIDiagnosticsPanel.tsx';
import { createWorkspaceBackupEnvelope } from '../lib/workspaceFeatures.ts';
import type { CurrencyCode, ModuleSlug } from '../types/os.ts';
import { PWAInstallButton } from '../components/PWAInstallButton.tsx';
import {
  dangerBtnClass,
  inputClass,
  labelClass,
  PageHeader,
  Panel,
  primaryBtnClass,
  secondaryBtnClass,
} from '../components/ModulePrimitives.tsx';

interface WorkspaceMemberView {
  workspaceId: string;
  userId: string;
  role: string;
  email: string | null;
}

interface PushConfigView {
  configured: boolean;
  publicKey: string | null;
  deliveryMode: string;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

export function AdministrationModule({
  onOpenAuth,
  onNavigate,
}: {
  onOpenAuth: () => void;
  onNavigate?: (slug: ModuleSlug) => void;
}) {
  const {
    data,
    user,
    supabaseConfigured,
    supabaseKeySource,
    supabaseDiagnostic,
    syncStatus,
    syncReport,
    capabilities,
    updateSettings,
    toggleModule,
    upsertItem,
    deleteItem,
    loadSampleData,
    clearAllData,
    importWorkspaceBackup,
    resolveConflict,
    retrySyncQueue,
    pullCloudWorkspace,
    getAccessToken,
    signOut,
  } = useOS();

  const [ruleName, setRuleName] = useState('');
  const [ruleTrigger, setRuleTrigger] = useState('');
  const [ruleAction, setRuleAction] = useState('');
  const [ruleRunStatus, setRuleRunStatus] = useState<string | null>(null);
  const [runningRules, setRunningRules] = useState(false);

  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const [members, setMembers] = useState<WorkspaceMemberView[]>([]);
  const [membersPersistence, setMembersPersistence] = useState<string | null>(null);
  const [memberEmail, setMemberEmail] = useState('');
  const [memberRole, setMemberRole] = useState<'member' | 'admin' | 'viewer'>('member');
  const [memberNotice, setMemberNotice] = useState<string | null>(null);
  const [memberError, setMemberError] = useState<string | null>(null);

  const [pushConfig, setPushConfig] = useState<PushConfigView | null>(null);
  const [pushNotice, setPushNotice] = useState<string | null>(null);
  const [notificationPermission, setNotificationPermission] = useState<string>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );
  const [swReady, setSwReady] = useState<boolean>(false);

  const pendingQueue = data.syncQueue.filter((q) => q.status === 'pending' || q.status === 'failed');
  const openConflicts = data.conflicts.filter((c) => !c.resolved);
  const workspaceId = data.settings.workspaceId;
  const isOwnerOrAdmin = syncReport.workspaceRole === 'owner' || syncReport.workspaceRole === 'admin';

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

  const loadWorkspaceMembers = useCallback(async () => {
    if (!user || !getAccessToken()) return;
    setMemberError(null);
    try {
      const res = await authedFetch(`/api/workspace/members?workspaceId=${encodeURIComponent(workspaceId)}`);
      setMembers((res.members as WorkspaceMemberView[]) ?? []);
      setMembersPersistence(String(res.persistenceMode ?? 'memory'));
    } catch (err) {
      setMemberError(err instanceof Error ? err.message : 'Failed to load workspace members.');
    }
  }, [authedFetch, getAccessToken, user, workspaceId]);

  useEffect(() => {
    void loadWorkspaceMembers();
  }, [loadWorkspaceMembers]);

  useEffect(() => {
    let active = true;
    fetch('/api/push/config')
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (active && json) setPushConfig(json as PushConfigView);
      })
      .catch(() => {
        // Ignore offline probe error
      });
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (active) setSwReady(Boolean(reg));
        })
        .catch(() => {
          // ignore
        });
    }
    return () => {
      active = false;
    };
  }, []);

  const handleExportBackup = async () => {
    const envelope = await createWorkspaceBackupEnvelope(data);
    const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `yankho-life-os-backup-${todayISO()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setImportStatus(`Exported SHA-256 verified v2 backup (${envelope.sha256.slice(0, 12)}...).`);
  };

  const handleExportTasksCSV = () => {
    const csv = exportToCSV(
      ['Title', 'Category', 'Priority', 'Status', 'Due Date', 'Updated At'],
      data.tasks.map((t) => [t.title, t.category, t.priority, t.status, t.dueDate ?? '', t.updatedAt])
    );
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `yankho-tasks-${todayISO()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>, mode: 'merge' | 'replace') => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const res = await importWorkspaceBackup(text, mode);
    if (res.ok) {
      const statsLabel = res.stats
        ? ` (+${res.stats.added} added, ${res.stats.updated} updated)`
        : '';
      const verifyLabel = res.verifiedChecksum ? ' · SHA-256 verified' : ' · legacy JSON format';
      setImportStatus(`Backup imported (${mode})${statsLabel}${verifyLabel}.`);
    } else {
      setImportStatus(res.error ?? 'Import failed.');
    }
    e.target.value = '';
  };

  const handleAddRule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleName.trim() || !ruleTrigger.trim() || !ruleAction.trim()) return;
    upsertItem('automationRules', {
      name: ruleName.trim(),
      triggerEvent: ruleTrigger.trim(),
      actionSummary: ruleAction.trim(),
      isEnabled: true,
      lastRunAt: null,
    });
    setRuleName('');
    setRuleTrigger('');
    setRuleAction('');
  };

  const handleRunAutomationsNow = async () => {
    setRuleRunStatus(null);
    setRunningRules(true);
    try {
      const res = await authedFetch('/api/jobs/automations/run', {
        method: 'POST',
        body: JSON.stringify({
          workspaceId,
          force: true,
          rules: data.automationRules.map((r) => ({
            id: r.id,
            name: r.name,
            triggerEvent: r.triggerEvent,
            actionSummary: r.actionSummary,
            isEnabled: r.isEnabled,
            lastRunAt: r.lastRunAt,
          })),
        }),
      });
      const first = ((res.results as Array<{ evaluated?: number; executedRuleIds?: string[]; createdTaskTitles?: string[] }>) ?? [])[0];
      const executedIds = new Set(first?.executedRuleIds ?? []);
      const ranAt = new Date().toISOString();
      for (const rule of data.automationRules) {
        if (executedIds.has(rule.id)) {
          upsertItem('automationRules', { ...rule, lastRunAt: ranAt });
        }
      }
      setRuleRunStatus(
        `Evaluated ${first?.evaluated ?? 0} rule(s); executed ${executedIds.size} (${first?.createdTaskTitles?.length ?? 0} task(s) created).`
      );
      await pullCloudWorkspace();
    } catch (err) {
      setRuleRunStatus(err instanceof Error ? err.message : 'Failed to run automations.');
    } finally {
      setRunningRules(false);
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memberEmail.trim()) return;
    setMemberError(null);
    setMemberNotice(null);
    try {
      await authedFetch('/api/workspace/members', {
        method: 'POST',
        body: JSON.stringify({ workspaceId, email: memberEmail.trim(), role: memberRole }),
      });
      setMemberEmail('');
      setMemberNotice('Workspace member added.');
      await loadWorkspaceMembers();
    } catch (err) {
      setMemberError(err instanceof Error ? err.message : 'Could not add member.');
    }
  };

  const handleUpdateMemberRole = async (targetUserId: string, nextRole: string) => {
    setMemberError(null);
    setMemberNotice(null);
    try {
      await authedFetch(`/api/workspace/members/${encodeURIComponent(targetUserId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ workspaceId, role: nextRole }),
      });
      setMemberNotice('Member role updated.');
      await loadWorkspaceMembers();
    } catch (err) {
      setMemberError(err instanceof Error ? err.message : 'Could not update role.');
    }
  };

  const handleRemoveMember = async (targetUserId: string) => {
    setMemberError(null);
    setMemberNotice(null);
    try {
      await authedFetch(
        `/api/workspace/members/${encodeURIComponent(targetUserId)}?workspaceId=${encodeURIComponent(workspaceId)}`,
        { method: 'DELETE' }
      );
      setMemberNotice('Member removed.');
      await loadWorkspaceMembers();
    } catch (err) {
      setMemberError(err instanceof Error ? err.message : 'Could not remove member.');
    }
  };

  const handleEnablePush = async () => {
    setPushNotice(null);
    if (!pushConfig?.configured || !pushConfig.publicKey) {
      setPushNotice('Server VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not configured yet.');
      return;
    }
    if (typeof Notification === 'undefined' || !('serviceWorker' in navigator)) {
      setPushNotice('Web Push is not supported in this browser.');
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      setNotificationPermission(perm);
      if (perm !== 'granted') {
        setPushNotice('Browser notification permission was not granted.');
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const applicationServerKey = urlBase64ToUint8Array(pushConfig.publicKey);
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey.buffer as ArrayBuffer,
      });
      await authedFetch('/api/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({ workspaceId, subscription: sub.toJSON() }),
      });
      setPushNotice('Push subscription registered with server.');
    } catch (err) {
      setPushNotice(err instanceof Error ? err.message : 'Failed to enable push notifications.');
    }
  };

  return (
    <div>
      <PageHeader
        title="Administration"
        description="Manage workspace preferences, module registry, cloud connection, sync queue, backups, and audit logs."
        actions={<PWAInstallButton compact />}
      />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
        <Panel title="Workspace Preferences">
          <div className="space-y-4">
            <div>
              <label className={labelClass} htmlFor="adm-owner">Owner display name</label>
              <input
                id="adm-owner"
                value={data.settings.ownerDisplayName}
                onChange={(e) => updateSettings({ ownerDisplayName: e.target.value })}
                className={inputClass}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="adm-cur">Default currency</label>
                <select
                  id="adm-cur"
                  value={data.settings.defaultCurrency}
                  onChange={(e) => updateSettings({ defaultCurrency: e.target.value as CurrencyCode })}
                  className={inputClass}
                >
                  {SUPPORTED_CURRENCIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
              <div>
                <span className={labelClass}>Appearance</span>
                <button
                  type="button"
                  onClick={() =>
                    updateSettings({ theme: data.settings.theme === 'dark' ? 'light' : 'dark' })
                  }
                  className={`${secondaryBtnClass} w-full`}
                >
                  {data.settings.theme === 'dark' ? (
                    <>
                      <Sun className="w-3.5 h-3.5" />
                      <span>Switch to Light</span>
                    </>
                  ) : (
                    <>
                      <Moon className="w-3.5 h-3.5" />
                      <span>Switch to Dark</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </Panel>

        <Panel title="Cloud & Intelligence Status">
          <dl className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Supabase Project</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100">zkqyiqnhigzpfaozygvj (eu-west-1)</dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Auth / Sync Mode</dt>
              <dd className="font-medium text-slate-900 dark:text-slate-100 capitalize">
                {user ? `Signed in (${user.email})` : `${syncStatus} · Local IndexedDB`}
              </dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Workspace Role</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100">
                {syncReport.workspaceRole ?? 'local (unauthenticated)'}
              </dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Last Cloud Sync</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100">
                {syncReport.lastSyncedAt
                  ? `${syncReport.lastSyncedAt.slice(0, 19).replace('T', ' ')} UTC`
                  : 'Not yet verified'}
              </dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Tables Pulled</dt>
              <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {syncReport.loadedTablesCount}
              </dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Supabase Client Key</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100">
                {supabaseKeySource === 'publishable'
                  ? 'Configured (publishable)'
                  : supabaseKeySource === 'anon'
                  ? 'Configured (legacy anon)'
                  : 'Missing (VITE_SUPABASE_PUBLISHABLE_KEY / VITE_SUPABASE_ANON_KEY)'}
              </dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Backend API</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100">
                {capabilities.status === 'connected'
                  ? 'Connected (/api/*)'
                  : capabilities.status === 'checking'
                  ? 'Checking...'
                  : 'Unreachable / Static-only'}
              </dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Server AI Providers</dt>
              <dd className="font-mono text-slate-800 dark:text-slate-200">
                {capabilities.status === 'unreachable'
                  ? 'Unavailable (backend /api/* unreachable)'
                  : `Gemini (${capabilities.aiProviderDetails.gemini.model}): ${capabilities.gemini ? 'key configured' : 'key missing'} · OpenAI: ${capabilities.openai ? 'ready' : 'key missing'} · Anthropic: ${capabilities.anthropic ? 'ready' : 'key missing'}`}
              </dd>
            </div>
          </dl>
          <div className="mt-4">
            <AIDiagnosticsPanel
              provider={capabilities.defaultProvider}
              model={capabilities.aiProviderDetails[capabilities.defaultProvider].model}
            />
          </div>
          {supabaseDiagnostic && (
            <div className="mt-3 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/20 p-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
              {supabaseDiagnostic}
            </div>
          )}
          {capabilities.status === 'unreachable' && capabilities.statusError && (
            <div className="mt-3 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/20 p-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed space-y-1">
              <p className="font-medium">Backend API diagnostic: {capabilities.statusError}</p>
              {capabilities.hostingHint && <p>{capabilities.hostingHint}</p>}
            </div>
          )}
          {(syncReport.authError || syncReport.lastErrors.length > 0) && (
            <div className="mt-3 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/20 p-3 text-xs text-rose-800 dark:text-rose-200 space-y-1">
              {syncReport.authError && <p className="font-medium">Auth error: {syncReport.authError}</p>}
              {syncReport.lastErrors.slice(0, 4).map((err, i) => (
                <p key={i} className="font-mono text-[11px] break-words">{err}</p>
              ))}
              {syncReport.lastErrors.length > 4 && (
                <p className="text-[11px]">+{syncReport.lastErrors.length - 4} more error(s)</p>
              )}
            </div>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            {user ? (
              <button type="button" onClick={() => void signOut()} className={secondaryBtnClass}>
                Sign out
              </button>
            ) : (
              <button type="button" onClick={onOpenAuth} className={primaryBtnClass}>
                {supabaseConfigured ? 'Sign in with Supabase' : 'View Supabase Setup'}
              </button>
            )}
            <button
              type="button"
              disabled={!user || syncReport.isSyncing}
              onClick={() => void pullCloudWorkspace()}
              className={`${secondaryBtnClass} disabled:opacity-50`}
            >
              <Download className="w-3.5 h-3.5" />
              <span>Pull from Cloud</span>
            </button>
            <button
              type="button"
              disabled={syncReport.isSyncing}
              onClick={() => void retrySyncQueue()}
              className={`${secondaryBtnClass} disabled:opacity-50`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncReport.isSyncing ? 'animate-spin' : ''}`} />
              <span>Retry Sync ({pendingQueue.length})</span>
            </button>
            {onNavigate && (
              <>
                <button type="button" onClick={() => onNavigate('james')} className={secondaryBtnClass}>
                  Open James Core
                </button>
                <button type="button" onClick={() => onNavigate('integrations')} className={secondaryBtnClass}>
                  Open Integrations
                </button>
              </>
            )}
          </div>
        </Panel>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
        <Panel title="Module Registry" subtitle="Toggle visibility for optional modules.">
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {MODULE_REGISTRY.map((mod) => {
              const locked = isLockedModule(mod.slug);
              const enabled = locked || data.settings.enabledModules.includes(mod.slug);
              return (
                <li key={mod.slug} className="py-2.5 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{mod.name}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate">{mod.group} · {mod.description}</div>
                  </div>
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => toggleModule(mod.slug)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium shrink-0 cursor-pointer disabled:opacity-50 ${
                      enabled
                        ? 'bg-blue-600 text-white'
                        : 'border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {locked ? 'Required' : enabled ? 'Enabled' : 'Hidden'}
                  </button>
                </li>
              );
            })}
          </ul>
        </Panel>

        <div className="space-y-6">
          <Panel
            title="Automations & Reminders"
            subtitle="Scheduled runs require Cloud Scheduler invoking /api/jobs/run with JOB_SCHEDULER_SECRET."
            action={
              <button
                type="button"
                disabled={!user || !isOwnerOrAdmin || runningRules || data.automationRules.length === 0}
                onClick={() => void handleRunAutomationsNow()}
                className={`${secondaryBtnClass} disabled:opacity-50`}
              >
                <Play className="w-3.5 h-3.5" />
                <span>{runningRules ? 'Running...' : 'Run Now'}</span>
              </button>
            }
          >
            <form onSubmit={handleAddRule} className="space-y-2.5 mb-4 pb-4 border-b border-slate-200 dark:border-slate-800">
              <input value={ruleName} onChange={(e) => setRuleName(e.target.value)} placeholder="Rule name" className={inputClass} required />
              <div className="grid grid-cols-2 gap-2">
                <input value={ruleTrigger} onChange={(e) => setRuleTrigger(e.target.value)} placeholder="Trigger (e.g. Daily 08:00 or Sunday 18:00)" className={inputClass} required />
                <input value={ruleAction} onChange={(e) => setRuleAction(e.target.value)} placeholder="Action summary (e.g. Create weekly review task)" className={inputClass} required />
              </div>
              <button type="submit" className={secondaryBtnClass}>
                <Plus className="w-3.5 h-3.5" />
                <span>Add Rule</span>
              </button>
            </form>
            {ruleRunStatus && (
              <p className="mb-3 text-xs text-blue-700 dark:text-blue-300">{ruleRunStatus}</p>
            )}
            {data.automationRules.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">No automation rules defined.</p>
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {data.automationRules.map((rule) => (
                  <li key={rule.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{rule.name}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {rule.triggerEvent} · {rule.actionSummary}
                        {rule.lastRunAt ? ` · Last run ${rule.lastRunAt.slice(0, 16).replace('T', ' ')}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          upsertItem('automationRules', { ...rule, isEnabled: !rule.isEnabled })
                        }
                        className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                          rule.isEnabled
                            ? 'bg-emerald-600 text-white'
                            : 'border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {rule.isEnabled ? 'Active' : 'Paused'}
                      </button>
                      <button type="button" onClick={() => deleteItem('automationRules', rule.id, rule.name)} className={dangerBtnClass}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Data Backup & Workspace Reset" subtitle="v2 backups include a SHA-256 integrity checksum verified on import.">
            <div className="flex flex-wrap gap-2.5">
              <button type="button" onClick={() => void handleExportBackup()} className={secondaryBtnClass}>
                <Download className="w-3.5 h-3.5" />
                <span>Export Backup JSON</span>
              </button>
              <button
                type="button"
                disabled={data.tasks.length === 0}
                onClick={handleExportTasksCSV}
                className={`${secondaryBtnClass} disabled:opacity-50`}
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export Tasks CSV</span>
              </button>
              <label className={`${secondaryBtnClass} cursor-pointer`}>
                <Upload className="w-3.5 h-3.5" />
                <span>Import (Safe Merge)</span>
                <input type="file" accept="application/json" onChange={(e) => void handleImportFile(e, 'merge')} className="sr-only" />
              </label>
              <label className={`${secondaryBtnClass} cursor-pointer`}>
                <Upload className="w-3.5 h-3.5" />
                <span>Import (Replace All)</span>
                <input type="file" accept="application/json" onChange={(e) => void handleImportFile(e, 'replace')} className="sr-only" />
              </label>
              <button type="button" onClick={loadSampleData} className={secondaryBtnClass}>
                Load Sample Data
              </button>
              {!confirmClear ? (
                <button type="button" onClick={() => setConfirmClear(true)} className={dangerBtnClass}>
                  Clear All Data
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void clearAllData();
                      setConfirmClear(false);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-medium cursor-pointer"
                  >
                    Confirm Wipe
                  </button>
                  <button type="button" onClick={() => setConfirmClear(false)} className={secondaryBtnClass}>
                    Cancel
                  </button>
                </div>
              )}
            </div>
            {importStatus && <p className="mt-3 text-xs text-slate-600 dark:text-slate-300">{importStatus}</p>}
          </Panel>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
        <Panel
          title="Workspace Members & Roles"
          subtitle="Collaborators with access to this workspace (requires owner or admin role to edit)."
          action={
            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-500">
              <Users className="w-3.5 h-3.5" />
              <span>{members.length}</span>
            </span>
          }
        >
          {!user ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Sign in with Supabase Auth to view and manage workspace members.
            </p>
          ) : (
            <div className="space-y-4">
              {isOwnerOrAdmin && (
                <form onSubmit={(e) => void handleAddMember(e)} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <input
                    type="email"
                    required
                    value={memberEmail}
                    onChange={(e) => setMemberEmail(e.target.value)}
                    placeholder="Existing user email"
                    className={`${inputClass} sm:col-span-6`}
                  />
                  <select
                    value={memberRole}
                    onChange={(e) => setMemberRole(e.target.value as 'member' | 'admin' | 'viewer')}
                    className={`${inputClass} sm:col-span-3`}
                  >
                    <option value="member">Member</option>
                    <option value="viewer">Viewer</option>
                    {syncReport.workspaceRole === 'owner' && <option value="admin">Admin</option>}
                  </select>
                  <button type="submit" className={`${secondaryBtnClass} sm:col-span-3`}>
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add</span>
                  </button>
                </form>
              )}
              {membersPersistence === 'memory' && (
                <p className="text-[11px] text-amber-700 dark:text-amber-300">
                  Adding external members requires SUPABASE_SERVICE_ROLE_KEY on the backend.
                </p>
              )}
              {memberError && <p className="text-xs text-rose-700 dark:text-rose-300">{memberError}</p>}
              {memberNotice && <p className="text-xs text-emerald-700 dark:text-emerald-300">{memberNotice}</p>}
              {members.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">No members listed yet.</p>
              ) : (
                <ul className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  {members.map((m) => (
                    <li key={m.userId} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                          {m.email ?? m.userId}
                        </div>
                        <div className="font-mono text-[10px] text-slate-500">{m.userId}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        {isOwnerOrAdmin ? (
                          <select
                            value={m.role}
                            onChange={(e) => void handleUpdateMemberRole(m.userId, e.target.value)}
                            className={`${inputClass} w-28 min-h-[30px] py-1 text-xs`}
                            aria-label={`Role for ${m.email ?? m.userId}`}
                          >
                            <option value="owner">owner</option>
                            <option value="admin">admin</option>
                            <option value="member">member</option>
                            <option value="viewer">viewer</option>
                          </select>
                        ) : (
                          <span className="font-mono px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                            {m.role}
                          </span>
                        )}
                        {isOwnerOrAdmin && m.userId !== user.id && (
                          <button
                            type="button"
                            onClick={() => void handleRemoveMember(m.userId)}
                            className={dangerBtnClass}
                            aria-label={`Remove ${m.email ?? m.userId}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </Panel>

        <Panel
          title="Push Notifications & Storage Readiness"
          subtitle="Web Push registration requires VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY on Cloud Run."
          action={<Bell className="w-4 h-4 text-slate-500" />}
        >
          <dl className="divide-y divide-slate-200 dark:divide-slate-800 text-xs mb-4">
            <div className="py-2 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Server VAPID Keys</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100">
                {pushConfig?.configured ? 'Configured' : 'Not configured (disabled)'}
              </dd>
            </div>
            <div className="py-2 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Browser Permission</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100 capitalize">{notificationPermission}</dd>
            </div>
            <div className="py-2 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Service Worker</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100">
                {swReady ? 'Registered' : 'Not active (preview/dev)'}
              </dd>
            </div>
            <div className="py-2 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">IndexedDB Offline Cache</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100">Active (local-first)</dd>
            </div>
          </dl>
          <button
            type="button"
            disabled={!user || !pushConfig?.configured}
            onClick={() => void handleEnablePush()}
            className={`${secondaryBtnClass} disabled:opacity-50`}
          >
            <Bell className="w-3.5 h-3.5" />
            <span>Enable Push Notifications</span>
          </button>
          {pushNotice && <p className="mt-2.5 text-xs text-slate-600 dark:text-slate-300">{pushNotice}</p>}
        </Panel>
      </div>

      {openConflicts.length > 0 && (
        <Panel title="Sync Conflicts" className="mb-6">
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {openConflicts.map((c) => (
              <li key={c.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <span>{c.table} · {c.entityId.slice(0, 8)} · detected {c.detectedAt.slice(0, 10)}</span>
                <div className="flex gap-2">
                  <button type="button" onClick={() => resolveConflict(c.id, 'local')} className={secondaryBtnClass}>Keep Local</button>
                  <button type="button" onClick={() => resolveConflict(c.id, 'remote')} className={primaryBtnClass}>Use Cloud</button>
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel title="Audit Trail" subtitle={`Latest ${Math.min(data.auditEvents.length, 25)} recorded workspace events.`}>
        {data.auditEvents.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">No audit events recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2 text-left font-medium">Timestamp</th>
                  <th className="py-2 text-left font-medium">Action</th>
                  <th className="py-2 text-left font-medium">Summary</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {data.auditEvents.slice(0, 25).map((ev) => (
                  <tr key={ev.id}>
                    <td className="py-2 pr-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {ev.createdAt.slice(0, 19).replace('T', ' ')}
                    </td>
                    <td className="py-2 pr-4 font-mono text-slate-700 dark:text-slate-300">{ev.action}</td>
                    <td className="py-2 text-slate-800 dark:text-slate-200">{ev.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
