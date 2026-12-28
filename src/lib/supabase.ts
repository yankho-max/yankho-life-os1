import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const DEFAULT_SUPABASE_URL = 'https://zkqyiqnhigzpfaozygvj.supabase.co';

export interface BrowserSupabaseEnv {
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  VITE_SUPABASE_ANON_KEY?: string;
}

export interface BrowserSupabaseConfig {
  url: string;
  key: string;
  /** Backward-compatible alias for `key`. */
  anonKey: string;
  urlSource: 'env' | 'default';
  keySource: 'publishable' | 'anon' | 'missing';
  configured: boolean;
  missing: string[];
  diagnostic: string | null;
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function resolveBrowserSupabaseConfig(env: BrowserSupabaseEnv): BrowserSupabaseConfig {
  const rawUrl = (env.VITE_SUPABASE_URL ?? '').trim();
  const urlSource: 'env' | 'default' = rawUrl ? 'env' : 'default';
  const url = rawUrl || DEFAULT_SUPABASE_URL;

  const publishableKey = (env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '').trim();
  const legacyAnonKey = (env.VITE_SUPABASE_ANON_KEY ?? '').trim();
  const key = publishableKey || legacyAnonKey;
  const keySource: BrowserSupabaseConfig['keySource'] = publishableKey
    ? 'publishable'
    : legacyAnonKey
    ? 'anon'
    : 'missing';

  const urlValid = isValidHttpUrl(url);
  const missing: string[] = [];
  if (!urlValid) {
    missing.push('VITE_SUPABASE_URL');
  }
  if (!key) {
    missing.push('VITE_SUPABASE_PUBLISHABLE_KEY (or legacy VITE_SUPABASE_ANON_KEY)');
  }

  const configured = Boolean(urlValid && key);
  let diagnostic: string | null = null;
  if (!urlValid) {
    diagnostic =
      'Invalid Supabase URL in VITE_SUPABASE_URL. Expected a valid https://<project>.supabase.co URL.';
  } else if (!key) {
    diagnostic =
      'Cloud authentication is unavailable because neither VITE_SUPABASE_PUBLISHABLE_KEY nor VITE_SUPABASE_ANON_KEY was included in this frontend build. Workspace data continues saving locally in IndexedDB; after configuring the variable in your host environment, trigger a fresh production build.';
  }

  return {
    url,
    key,
    anonKey: key,
    urlSource,
    keySource,
    configured,
    missing,
    diagnostic,
  };
}

export function getSupabaseConfig(): BrowserSupabaseConfig {
  // Literal property accesses are required so Vite statically injects VITE_* env vars at build time.
  const metaEnv = typeof import.meta !== 'undefined' ? import.meta.env : undefined;
  return resolveBrowserSupabaseConfig({
    VITE_SUPABASE_URL: metaEnv?.VITE_SUPABASE_URL,
    VITE_SUPABASE_PUBLISHABLE_KEY: metaEnv?.VITE_SUPABASE_PUBLISHABLE_KEY,
    VITE_SUPABASE_ANON_KEY: metaEnv?.VITE_SUPABASE_ANON_KEY,
  });
}

let cachedClient: SupabaseClient | null = null;
let cachedSignature: string | null = null;

export function getSupabaseClient(): SupabaseClient | null {
  const { url, key, configured } = getSupabaseConfig();
  if (!configured) return null;
  const signature = `${url}::${key}`;
  if (!cachedClient || cachedSignature !== signature) {
    cachedClient = createClient(url, key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
    cachedSignature = signature;
  }
  return cachedClient;
}

export function resetSupabaseClientForTests(): void {
  cachedClient = null;
  cachedSignature = null;
}
