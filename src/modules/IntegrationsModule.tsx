import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, ExternalLink, RefreshCw, ShieldCheck, Unlink } from 'lucide-react';
import { useOS } from '../lib/store.tsx';
import {
  dangerBtnClass,
  inputClass,
  PageHeader,
  Panel,
  primaryBtnClass,
  secondaryBtnClass,
} from '../components/ModulePrimitives.tsx';

interface ProviderEntry {
  id: string;
  displayName: string;
  vendor: string;
  category: string;
  description: string;
  readScopes: string[];
  writeScopes: string[];
  readCapability: string;
  writeCapability: string;
  implementationStatus: 'implemented' | 'planned';
  credentialsConfigured: boolean;
  clientIdEnvVar: string;
  clientSecretEnvVar: string;
  docsUrl: string;
  connection: {
    id: string;
    status: string;
    externalAccountLabel: string | null;
    grantedScopes: string[];
    readEnabled: boolean;
    writeEnabled: boolean;
    syncEnabled: boolean;
    retentionDays: number;
    healthStatus: string;
    lastSyncAt: string | null;
    lastSyncStatus: string | null;
    lastError: string | null;
  } | null;
  syncCursor: {
    resourceKey: string;
    hasCursor: boolean;
    lastSyncedAt: string | null;
    lastStatus: string;
    retryCount: number;
  } | null;
}

interface SyncHistoryItem {
  id: string;
  providerId: string;
  triggerMode: string;
  status: string;
  itemsFetched: number;
  itemsUpserted: number;
  itemsDeleted: number;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
}

interface ExternalRecordItem {
  id: string;
  providerId: string;
  externalId: string;
  title: string;
  snippet: string;
  sourceUrl: string;
  occurredAt: string | null;
  fetchedAt: string;
}

interface AuditItem {
  id: string;
  providerId: string;
  action: string;
  summary: string;
  createdAt: string;
}

export function IntegrationsModule({ onOpenAuth }: { onOpenAuth: () => void }) {
  const { data, user, getAccessToken } = useOS();
  const [providers, setProviders] = useState<ProviderEntry[]>([]);
  const [syncHistory, setSyncHistory] = useState<SyncHistoryItem[]>([]);
  const [records, setRecords] = useState<ExternalRecordItem[]>([]);
  const [auditEvents, setAuditEvents] = useState<AuditItem[]>([]);
  const [persistenceMode, setPersistenceMode] = useState<string | null>(null);
  const [encryptionConfigured, setEncryptionConfigured] = useState<boolean>(false);
  const [callbackUrl, setCallbackUrl] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [requestWriteScope, setRequestWriteScope] = useState(false);
  const [purgeOnDisconnect, setPurgeOnDisconnect] = useState(false);

  const popupRef = useRef<Window | null>(null);
  const pollRef = useRef<number | null>(null);

  const workspaceId = data.settings.workspaceId;
  const originCallbackUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : '';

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
    if (!user || !getAccessToken()) return;
    setBusy(true);
    setError(null);
    try {
      const qs = `workspaceId=${encodeURIComponent(workspaceId)}`;
      const [intRes, recRes, audRes] = await Promise.all([
        authedFetch(`/api/integrations?${qs}`),
        authedFetch(`/api/integrations/context?${qs}`),
        authedFetch(`/api/integrations/audit?${qs}`),
      ]);
      setProviders((intRes.providers as ProviderEntry[]) ?? []);
      setSyncHistory((intRes.syncHistory as SyncHistoryItem[]) ?? []);
      setPersistenceMode(String(intRes.persistenceMode ?? 'memory'));
      setEncryptionConfigured(Boolean(intRes.encryptionKeyConfigured));
      setCallbackUrl(String(intRes.callbackUrl ?? originCallbackUrl));
      setRecords((recRes.records as ExternalRecordItem[]) ?? []);
      setAuditEvents((audRes.events as AuditItem[]) ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load integrations.');
    } finally {
      setBusy(false);
    }
  }, [authedFetch, getAccessToken, originCallbackUrl, user, workspaceId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      const payload = event.data as { type?: string; provider?: string; error?: string } | null;
      if (!payload || typeof payload !== 'object') return;
      if (payload.type === 'OAUTH_AUTH_SUCCESS') {
        setConnecting(null);
        setNotice(`Connected ${payload.provider ?? 'provider'} successfully.`);
        void loadAll();
      } else if (payload.type === 'OAUTH_AUTH_ERROR') {
        setConnecting(null);
        setError(payload.error || 'OAuth authorization failed.');
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      if (pollRef.current !== null) window.clearInterval(pollRef.current);
    };
  }, [loadAll]);

  const handleConnect = async (providerId: string, forceWriteScope?: boolean) => {
    setError(null);
    setNotice(null);
    setConnecting(providerId);
    const includeWrite = typeof forceWriteScope === 'boolean' ? forceWriteScope : requestWriteScope;

    // Open blank popup synchronously inside the click gesture to prevent popup blocking
    const popup = window.open('about:blank', 'yankho_oauth_popup', 'width=540,height=680');
    popupRef.current = popup;
    if (!popup) {
      setConnecting(null);
      setError('Popup was blocked by your browser. Allow popups for this site and try again.');
      return;
    }

    try {
      const res = await authedFetch(`/api/integrations/${encodeURIComponent(providerId)}/connect`, {
        method: 'POST',
        body: JSON.stringify({ workspaceId, includeWriteScope: includeWrite }),
      });
      const authUrl = String(res.url ?? '');
      if (!authUrl) throw new Error('Server did not return an authorization URL.');
      popup.location.href = authUrl;

      if (pollRef.current !== null) window.clearInterval(pollRef.current);
      pollRef.current = window.setInterval(() => {
        if (!popupRef.current || popupRef.current.closed) {
          if (pollRef.current !== null) window.clearInterval(pollRef.current);
          pollRef.current = null;
          setConnecting(null);
        }
      }, 600);
    } catch (err) {
      popup.close();
      popupRef.current = null;
      setConnecting(null);
      setError(err instanceof Error ? err.message : 'Could not initiate OAuth connection.');
    }
  };

  const handleDisconnect = async (providerId: string) => {
    setError(null);
    setNotice(null);
    try {
      await authedFetch(`/api/integrations/${encodeURIComponent(providerId)}/disconnect`, {
        method: 'POST',
        body: JSON.stringify({ workspaceId, purgeRecords: purgeOnDisconnect }),
      });
      setNotice(`Disconnected ${providerId}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect provider.');
    }
  };

  const handleTogglePermission = async (
    providerId: string,
    patch: { readEnabled?: boolean; writeEnabled?: boolean; syncEnabled?: boolean; retentionDays?: number }
  ) => {
    setError(null);
    try {
      await authedFetch(`/api/integrations/${encodeURIComponent(providerId)}/permissions`, {
        method: 'PATCH',
        body: JSON.stringify({ workspaceId, ...patch }),
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Permission update denied.');
    }
  };

  const handleSyncNow = async (providerId: string) => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await authedFetch(`/api/integrations/${encodeURIComponent(providerId)}/sync`, {
        method: 'POST',
        body: JSON.stringify({ workspaceId }),
      });
      const sync = res.sync as SyncHistoryItem | undefined;
      setNotice(
        `Sync complete: ${sync?.itemsUpserted ?? 0} upserted, ${sync?.itemsDeleted ?? 0} removed${res.didFullResync ? ' (full resync)' : ''}.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sync failed.');
    } finally {
      setBusy(false);
    }
  };

  const handlePurgeRetention = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await authedFetch('/api/integrations/retention/purge', {
        method: 'POST',
        body: JSON.stringify({ workspaceId }),
      });
      setNotice(`Retention purge complete: ${Number(res.purgedRecords ?? 0)} expired external record(s) removed.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retention purge failed.');
    } finally {
      setBusy(false);
    }
  };

  const copyCallback = (value: string) => {
    void navigator.clipboard?.writeText(value);
    setNotice('Callback URL copied.');
  };

  return (
    <div>
      <PageHeader
        title="Integrations Centre"
        description="Connect external accounts with OAuth 2.0 + PKCE, separate read/write permissions, encrypted server-only credentials, and full audit history."
        actions={
          <button type="button" onClick={() => void loadAll()} disabled={busy || !user} className={secondaryBtnClass}>
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        }
      />

      {!user ? (
        <Panel title="Authentication Required" subtitle="External account connections are strictly workspace-authenticated.">
          <p className="text-xs text-slate-600 dark:text-slate-400 mb-4 leading-relaxed">
            Sign in with Supabase Auth to connect Google Calendar, manage read vs. write permissions, trigger syncs, and review audit logs. No external connections are mocked.
          </p>
          <button type="button" onClick={onOpenAuth} className={primaryBtnClass}>
            Sign in with Supabase
          </button>
        </Panel>
      ) : (
        <div className="space-y-6">
          <Panel title="OAuth Security & Callback Configuration">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="space-y-1.5">
                <div className="text-slate-500 dark:text-slate-400">Authorized Redirect URI (register in OAuth console)</div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 truncate rounded bg-slate-100 dark:bg-slate-900 px-2.5 py-1.5 font-mono text-[11px]">
                    {callbackUrl || originCallbackUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyCallback(callbackUrl || originCallbackUrl)}
                    className={secondaryBtnClass}
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="text-slate-500 dark:text-slate-400">Credential Vault Status</div>
                <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] pt-1">
                  <span className="inline-flex items-center gap-1 text-slate-800 dark:text-slate-200">
                    <ShieldCheck className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                    AES-256-GCM: {encryptionConfigured ? 'configured key' : 'ephemeral dev key'}
                  </span>
                  <span className="text-slate-500">Store: {persistenceMode ?? 'memory'}</span>
                </div>
              </div>
            </div>
            {persistenceMode === 'memory' && (
              <p className="mt-3 text-[11px] text-amber-800 dark:text-amber-200">
                Integration metadata and encrypted vault currently run in server memory (dev mode). Apply migrations <span className="font-mono">0008</span> and wire service-role vault persistence before production use.
              </p>
            )}
          </Panel>

          {error && (
            <div className="rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/20 px-4 py-2.5 text-xs text-rose-800 dark:text-rose-200">
              {error}
            </div>
          )}
          {notice && (
            <div className="rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/20 px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-200">
              {notice}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {providers.map((p) => {
              const isConnected = p.connection?.status === 'connected';
              const hasWrite = p.connection
                ? p.writeScopes.every((s) => p.connection!.grantedScopes.includes(s))
                : false;

              return (
                <Panel
                  key={p.id}
                  title={p.displayName}
                  subtitle={`${p.vendor} · ${p.category}`}
                  action={
                    <span
                      className={`px-2 py-0.5 rounded font-mono text-[10px] ${
                        p.implementationStatus === 'implemented'
                          ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {p.implementationStatus === 'implemented' ? 'Implemented' : 'Planned'}
                    </span>
                  }
                >
                  <div className="space-y-3 text-xs">
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed">{p.description}</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono text-slate-500">
                      <div>Read: {p.readCapability}</div>
                      <div>Write: {p.writeCapability} (separate)</div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                      <span
                        className={`px-2 py-0.5 rounded ${
                          p.credentialsConfigured
                            ? 'bg-blue-100 dark:bg-blue-950/50 text-blue-800 dark:text-blue-300'
                            : 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                        }`}
                      >
                        {p.credentialsConfigured ? 'Credentials configured' : `Missing ${p.clientIdEnvVar}`}
                      </span>
                      {p.connection && (
                        <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          {p.connection.status} · health: {p.connection.healthStatus}
                        </span>
                      )}
                    </div>

                    {p.implementationStatus === 'implemented' && !isConnected && (
                      <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={requestWriteScope}
                            onChange={(e) => setRequestWriteScope(e.target.checked)}
                          />
                          <span>Also request write scope (defaults to read-only)</span>
                        </label>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={!p.credentialsConfigured || connecting === p.id}
                            onClick={() => void handleConnect(p.id)}
                            className={`${primaryBtnClass} disabled:opacity-50`}
                          >
                            {connecting === p.id ? 'Waiting for OAuth...' : `Connect ${p.displayName}`}
                          </button>
                          <a
                            href={p.docsUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline"
                          >
                            <span>API Docs</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        </div>
                      </div>
                    )}

                    {isConnected && p.connection && (
                      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
                        <div className="text-[11px] font-mono text-slate-500">
                          Account: {p.connection.externalAccountLabel ?? 'Connected'} · Scopes:{' '}
                          {p.connection.grantedScopes.length}
                          {p.connection.lastSyncAt
                            ? ` · Last sync ${p.connection.lastSyncAt.slice(0, 19).replace('T', ' ')}`
                            : ''}
                          {p.syncCursor?.hasCursor ? ' · Incremental cursor active' : ''}
                        </div>
                        {p.connection.lastError && (
                          <p className="text-[11px] text-rose-700 dark:text-rose-300">{p.connection.lastError}</p>
                        )}
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={p.connection.readEnabled}
                              onChange={(e) =>
                                void handleTogglePermission(p.id, { readEnabled: e.target.checked })
                              }
                            />
                            <span>Read enabled</span>
                          </label>
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={!hasWrite}
                              checked={p.connection.writeEnabled}
                              onChange={(e) =>
                                void handleTogglePermission(p.id, { writeEnabled: e.target.checked })
                              }
                            />
                            <span className={!hasWrite ? 'opacity-50' : ''}>
                              Write {!hasWrite ? '(scope missing)' : ''}
                            </span>
                          </label>
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={p.connection.syncEnabled}
                              onChange={(e) =>
                                void handleTogglePermission(p.id, { syncEnabled: e.target.checked })
                              }
                            />
                            <span>Sync enabled</span>
                          </label>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-slate-500">Retention (days):</span>
                            <input
                              type="number"
                              min={7}
                              max={3650}
                              defaultValue={p.connection.retentionDays}
                              onBlur={(e) =>
                                void handleTogglePermission(p.id, { retentionDays: Number(e.target.value) })
                              }
                              className={`${inputClass} w-24 min-h-[32px] py-1`}
                            />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handlePurgeRetention()}
                              className={secondaryBtnClass}
                            >
                              Purge Expired
                            </button>
                          </div>
                          {!hasWrite && p.writeScopes.length > 0 && (
                            <button
                              type="button"
                              disabled={!p.credentialsConfigured || connecting === p.id}
                              onClick={() => void handleConnect(p.id, true)}
                              className={secondaryBtnClass}
                            >
                              {connecting === p.id ? 'Reconnecting...' : 'Grant Write Access'}
                            </button>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleSyncNow(p.id)}
                            className={primaryBtnClass}
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                            <span>Sync Now</span>
                          </button>
                          <div className="flex items-center gap-3">
                            <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={purgeOnDisconnect}
                                onChange={(e) => setPurgeOnDisconnect(e.target.checked)}
                              />
                              <span>Purge records</span>
                            </label>
                            <button
                              type="button"
                              onClick={() => void handleDisconnect(p.id)}
                              className={dangerBtnClass}
                            >
                              <Unlink className="w-3.5 h-3.5" />
                              <span>Disconnect</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </Panel>
              );
            })}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Panel title="Synced External Records" subtitle="Real records retrieved from connected providers only.">
              {records.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No external records synced yet. Connect Google Calendar and click Sync Now.
                </p>
              ) : (
                <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                  {records.map((r) => (
                    <li key={r.id} className="py-2.5 text-xs space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-900 dark:text-slate-100">{r.title}</span>
                        <span className="font-mono text-[10px] text-slate-500">{r.providerId}</span>
                      </div>
                      <p className="text-slate-500 dark:text-slate-400">{r.snippet}</p>
                      <p className="text-[10px] font-mono text-slate-500">
                        {r.occurredAt ? r.occurredAt.slice(0, 16).replace('T', ' ') : 'no timestamp'}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            <Panel title="Sync History & Provider Health">
              {syncHistory.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">No sync runs recorded yet.</p>
              ) : (
                <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                  {syncHistory.map((h) => (
                    <li key={h.id} className="py-2.5 text-xs space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-900 dark:text-slate-100">
                          {h.providerId} ({h.triggerMode})
                        </span>
                        <span className="font-mono text-[10px] text-slate-500">{h.status}</span>
                      </div>
                      <p className="text-[11px] font-mono text-slate-500">
                        {h.itemsUpserted} upserted · {h.itemsDeleted} deleted · {h.startedAt.slice(0, 19).replace('T', ' ')}
                      </p>
                      {h.errorMessage && <p className="text-[11px] text-rose-700 dark:text-rose-300">{h.errorMessage}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>

          <Panel title="Integration Audit Log">
            {auditEvents.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">No integration audit events recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <th className="py-2 text-left font-medium">Timestamp</th>
                      <th className="py-2 text-left font-medium">Provider</th>
                      <th className="py-2 text-left font-medium">Action</th>
                      <th className="py-2 text-left font-medium">Summary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {auditEvents.map((ev) => (
                      <tr key={ev.id}>
                        <td className="py-2 pr-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {ev.createdAt.slice(0, 19).replace('T', ' ')}
                        </td>
                        <td className="py-2 pr-4 font-mono text-slate-700 dark:text-slate-300">{ev.providerId}</td>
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
      )}
    </div>
  );
}
