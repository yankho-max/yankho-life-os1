import React, { useState } from 'react';
import { Download, Moon, Plus, RefreshCw, Sun, Trash2, Upload } from 'lucide-react';
import { SUPPORTED_CURRENCIES } from '../lib/money.ts';
import { isLockedModule, MODULE_REGISTRY } from '../lib/modules.ts';
import { useOS } from '../lib/store.tsx';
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
    importWorkspaceJSON,
    resolveConflict,
    retrySyncQueue,
    pullCloudWorkspace,
    signOut,
  } = useOS();

  const [ruleName, setRuleName] = useState('');
  const [ruleTrigger, setRuleTrigger] = useState('');
  const [ruleAction, setRuleAction] = useState('');
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const pendingQueue = data.syncQueue.filter((q) => q.status === 'pending' || q.status === 'failed');
  const openConflicts = data.conflicts.filter((c) => !c.resolved);

  const handleExportBackup = () => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `yankho-life-os-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const res = importWorkspaceJSON(text);
    setImportStatus(res.ok ? 'Backup imported successfully.' : res.error ?? 'Import failed.');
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
                  : `Gemini: ${capabilities.gemini ? 'ready' : 'not set'} · OpenAI: ${capabilities.openai ? 'ready' : 'not set'} · Anthropic: ${capabilities.anthropic ? 'ready' : 'not set'}`}
              </dd>
            </div>
          </dl>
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
          <Panel title="Automations & Reminders">
            <form onSubmit={handleAddRule} className="space-y-2.5 mb-4 pb-4 border-b border-slate-200 dark:border-slate-800">
              <input value={ruleName} onChange={(e) => setRuleName(e.target.value)} placeholder="Rule name" className={inputClass} required />
              <div className="grid grid-cols-2 gap-2">
                <input value={ruleTrigger} onChange={(e) => setRuleTrigger(e.target.value)} placeholder="Trigger (e.g. Sunday 18:00)" className={inputClass} required />
                <input value={ruleAction} onChange={(e) => setRuleAction(e.target.value)} placeholder="Action summary" className={inputClass} required />
              </div>
              <button type="submit" className={secondaryBtnClass}>
                <Plus className="w-3.5 h-3.5" />
                <span>Add Rule</span>
              </button>
            </form>
            {data.automationRules.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">No automation rules defined.</p>
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {data.automationRules.map((rule) => (
                  <li key={rule.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{rule.name}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{rule.triggerEvent} · {rule.actionSummary}</div>
                    </div>
                    <button type="button" onClick={() => deleteItem('automationRules', rule.id, rule.name)} className={dangerBtnClass}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Data Backup & Workspace Reset">
            <div className="flex flex-wrap gap-2.5">
              <button type="button" onClick={handleExportBackup} className={secondaryBtnClass}>
                <Download className="w-3.5 h-3.5" />
                <span>Export JSON</span>
              </button>
              <label className={`${secondaryBtnClass} cursor-pointer`}>
                <Upload className="w-3.5 h-3.5" />
                <span>Import JSON</span>
                <input type="file" accept="application/json" onChange={(e) => void handleImportFile(e)} className="sr-only" />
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
