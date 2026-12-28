import React, { useState } from 'react';
import { X } from 'lucide-react';
import { useOS } from '../lib/store.tsx';
import { inputClass, labelClass, primaryBtnClass } from './ModulePrimitives.tsx';

export function AuthGateModal({ onClose }: { onClose: () => void }) {
  const {
    signInWithSupabase,
    signUpWithSupabase,
    supabaseConfigured,
    supabaseDiagnostic,
    supabaseUrl,
    capabilities,
  } = useOS();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    if (mode === 'signin') {
      const result = await signInWithSupabase(email.trim(), password);
      setBusy(false);
      if (result.error) {
        setError(result.error);
        return;
      }
      onClose();
      return;
    }

    const result = await signUpWithSupabase(email.trim(), password);
    setBusy(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    if (result.sessionCreated) {
      onClose();
    } else {
      setMessage('Account created. Check your email to confirm sign-in.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6">
        <div className="flex items-start justify-between gap-4 mb-5">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {mode === 'signin' ? 'Sign in to Supabase' : 'Create Workspace Account'}
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Connect to <span className="font-mono">{supabaseUrl}</span> for cloud auth and sync.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {!supabaseConfigured ? (
          <div className="space-y-3">
            <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-4 text-xs text-amber-900 dark:text-amber-200 leading-relaxed space-y-2">
              <p>
                {supabaseDiagnostic ??
                  'Cloud authentication requires VITE_SUPABASE_PUBLISHABLE_KEY (or legacy VITE_SUPABASE_ANON_KEY) to be configured in your build environment before signing in.'}
              </p>
              {capabilities.status === 'connected' && (capabilities.hasPublishableKey || capabilities.hasAnonKey) && (
                <p className="font-medium">
                  Note: The server detected a Supabase public key, so this browser bundle was built before the client variable was present. Trigger a fresh production build/redeploy with build cache cleared.
                </p>
              )}
              <p className="text-amber-800 dark:text-amber-300">
                Your workspace continues saving offline in IndexedDB until cloud auth is enabled.
              </p>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div>
              <label className={labelClass} htmlFor="auth-email">Email</label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={inputClass}
                placeholder="you@example.com"
              />
            </div>
            <div>
              <label className={labelClass} htmlFor="auth-password">Password</label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={inputClass}
                placeholder="Minimum 6 characters"
              />
            </div>
            {error && (
              <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
            )}
            {message && (
              <p className="text-xs text-emerald-600 dark:text-emerald-400">{message}</p>
            )}
            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => {
                  setMode(mode === 'signin' ? 'signup' : 'signin');
                  setError(null);
                  setMessage(null);
                }}
                className="text-xs text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
              >
                {mode === 'signin' ? 'Need an account? Sign up' : 'Already have an account? Sign in'}
              </button>
              <button type="submit" disabled={busy} className={primaryBtnClass}>
                {busy ? 'Working...' : mode === 'signin' ? 'Sign in' : 'Sign up'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
