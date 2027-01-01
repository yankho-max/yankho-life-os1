import React, { useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import { describeAIErrorCode, readJsonResponseSafely, type AIProviderId } from '../lib/diagnostics.ts';
import { useOS } from '../lib/store.tsx';
import { secondaryBtnClass } from './ModulePrimitives.tsx';

export interface LiveDiagnosticTestState {
  status: 'idle' | 'testing' | 'ok' | 'error';
  provider: AIProviderId;
  model: string;
  apiVersion?: string;
  latencyMs?: number;
  errorCode?: string | null;
  error?: string | null;
  checkedAt?: string | null;
}

export function AIDiagnosticsPanel({
  provider,
  model,
  lastTest,
  onTestResult,
  compact = false,
}: {
  provider: AIProviderId;
  model: string;
  lastTest?: LiveDiagnosticTestState | null;
  onTestResult?: (result: LiveDiagnosticTestState) => void;
  compact?: boolean;
}) {
  const { capabilities, data, user, getAccessToken } = useOS();
  const [localTest, setLocalTest] = useState<LiveDiagnosticTestState | null>(null);

  const testState = lastTest ?? localTest;
  const providerDetail = capabilities.aiProviderDetails[provider];
  const keyConfigured =
    capabilities.status === 'connected' ? Boolean(capabilities[provider]) : false;
  const envVar = providerDetail.envVar;
  const backendReachable = capabilities.status === 'connected';
  const effectiveModel = model || providerDetail.model;

  const setResult = (next: LiveDiagnosticTestState) => {
    setLocalTest(next);
    onTestResult?.(next);
  };

  const handleRunLiveTest = async () => {
    if (!backendReachable) {
      setResult({
        status: 'error',
        provider,
        model: effectiveModel,
        errorCode: 'backend_unreachable',
        error: capabilities.statusError ?? 'Backend /api/* endpoints are unreachable.',
        checkedAt: new Date().toISOString(),
      });
      return;
    }

    const token = getAccessToken();
    if (!token || !user) {
      setResult({
        status: 'error',
        provider,
        model: effectiveModel,
        errorCode: 'unauthenticated',
        error: 'Sign in with Supabase Auth to run an authenticated live model probe.',
        checkedAt: new Date().toISOString(),
      });
      return;
    }

    setResult({
      status: 'testing',
      provider,
      model: effectiveModel,
      checkedAt: null,
    });

    try {
      const res = await fetch('/api/ai/diagnostics/test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          workspaceId: data.settings.workspaceId,
          provider,
          model: effectiveModel,
        }),
      });
      const parsed = await readJsonResponseSafely(res, '/api/ai/diagnostics/test');
      if (!parsed.ok) {
        setResult({
          status: 'error',
          provider,
          model: effectiveModel,
          errorCode: 'backend_unreachable',
          error: parsed.error,
          checkedAt: new Date().toISOString(),
        });
        return;
      }
      const body = parsed.data as {
        ok?: boolean;
        model?: string;
        apiVersion?: string;
        latencyMs?: number;
        errorCode?: string | null;
        error?: string | null;
        checkedAt?: string;
      };
      setResult({
        status: body.ok && res.ok ? 'ok' : 'error',
        provider,
        model: typeof body.model === 'string' && body.model ? body.model : effectiveModel,
        apiVersion: typeof body.apiVersion === 'string' ? body.apiVersion : providerDetail.apiVersion,
        latencyMs: typeof body.latencyMs === 'number' ? body.latencyMs : undefined,
        errorCode: body.errorCode ?? (res.ok ? null : 'upstream_error'),
        error: body.error ?? null,
        checkedAt: body.checkedAt ?? new Date().toISOString(),
      });
    } catch (err) {
      setResult({
        status: 'error',
        provider,
        model: effectiveModel,
        errorCode: 'network_error',
        error: err instanceof Error ? err.message : 'Network error calling /api/ai/diagnostics/test.',
        checkedAt: new Date().toISOString(),
      });
    }
  };

  return (
    <div
      className={`rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 ${
        compact ? 'p-3' : 'p-4'
      } space-y-2.5 text-xs`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
          <Activity className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
          <span>AI Runtime Diagnostics</span>
        </div>
        <button
          type="button"
          onClick={() => void handleRunLiveTest()}
          disabled={testState?.status === 'testing'}
          className={`${secondaryBtnClass} text-[11px] min-h-[30px] px-2.5 py-1 inline-flex items-center gap-1.5 disabled:opacity-50`}
        >
          <RefreshCw className={`w-3 h-3 ${testState?.status === 'testing' ? 'animate-spin' : ''}`} />
          {testState?.status === 'testing' ? 'Testing…' : 'Test Live AI'}
        </button>
      </div>

      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-[11px]">
        <div className="flex justify-between gap-2">
          <dt className="text-slate-500 dark:text-slate-400">Provider selected</dt>
          <dd className="font-mono text-slate-900 dark:text-slate-100">{provider}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt className="text-slate-500 dark:text-slate-400">Model selected</dt>
          <dd className="font-mono text-slate-900 dark:text-slate-100">{effectiveModel}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt className="text-slate-500 dark:text-slate-400">API key ({envVar})</dt>
          <dd
            className={`font-mono ${
              capabilities.status !== 'connected'
                ? 'text-slate-500 dark:text-slate-400'
                : keyConfigured
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-amber-700 dark:text-amber-400'
            }`}
          >
            {capabilities.status !== 'connected'
              ? 'unknown'
              : keyConfigured
              ? 'configured'
              : 'missing'}
          </dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt className="text-slate-500 dark:text-slate-400">Backend API</dt>
          <dd
            className={`font-mono ${
              backendReachable
                ? 'text-emerald-700 dark:text-emerald-400'
                : capabilities.status === 'checking'
                ? 'text-slate-500 dark:text-slate-400'
                : 'text-rose-700 dark:text-rose-400'
            }`}
          >
            {backendReachable
              ? `reachable (${providerDetail.apiVersion})`
              : capabilities.status === 'checking'
              ? 'checking…'
              : 'unavailable'}
          </dd>
        </div>
        <div className="flex justify-between gap-2 sm:col-span-2 pt-1 border-t border-slate-200/80 dark:border-slate-800/80">
          <dt className="text-slate-500 dark:text-slate-400">Live model request</dt>
          <dd className="font-mono inline-flex items-center gap-1 text-right">
            {!testState || testState.status === 'idle' ? (
              <span className="text-slate-500 dark:text-slate-400">not yet verified</span>
            ) : testState.status === 'testing' ? (
              <span className="text-blue-600 dark:text-blue-400">running live probe…</span>
            ) : testState.status === 'ok' ? (
              <span className="text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3" />
                successful{typeof testState.latencyMs === 'number' ? ` (${testState.latencyMs}ms)` : ''}
              </span>
            ) : (
              <span className="text-rose-700 dark:text-rose-400 inline-flex items-center gap-1">
                <XCircle className="w-3 h-3" />
                unsuccessful ({describeAIErrorCode(testState.errorCode)})
              </span>
            )}
          </dd>
        </div>
      </dl>

      {testState?.status === 'error' && testState.error && (
        <div className="rounded border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/20 px-2.5 py-2 text-[11px] text-rose-800 dark:text-rose-200 flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{testState.error}</span>
        </div>
      )}

      {capabilities.status === 'connected' && !keyConfigured && (
        <p className="text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed">
          Runtime key <span className="font-mono">{envVar}</span> is absent from the server environment. Selecting a build model (e.g. Helium) does not automatically inject a runtime API key.
        </p>
      )}
    </div>
  );
}
