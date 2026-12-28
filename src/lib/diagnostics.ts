export type CapabilitiesStatus = 'checking' | 'connected' | 'unreachable';

export interface ServerCapabilities {
  status: CapabilitiesStatus;
  statusError: string | null;
  gemini: boolean;
  openai: boolean;
  anthropic: boolean;
  supabaseUrl: string;
  hasAnonKey: boolean;
  hasPublishableKey: boolean;
  serverKeySource: 'publishable' | 'anon' | 'missing';
  hostingHint: string | null;
}

export function createInitialCapabilities(
  supabaseUrl: string,
  keySource: 'publishable' | 'anon' | 'missing',
  configured: boolean
): ServerCapabilities {
  return {
    status: 'checking',
    statusError: null,
    gemini: false,
    openai: false,
    anthropic: false,
    supabaseUrl,
    hasAnonKey: configured,
    hasPublishableKey: keySource === 'publishable',
    serverKeySource: 'missing',
    hostingHint: null,
  };
}

export async function readJsonResponseSafely(
  res: Response,
  endpointLabel: string
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  const text = await res.text();
  if (!contentType.includes('application/json')) {
    const looksLikeHtml = /^\s*<!doctype|^\s*<html/i.test(text);
    return {
      ok: false,
      error: looksLikeHtml
        ? `${endpointLabel} returned HTML instead of JSON (HTTP ${res.status}). Serverless or Express /api/* routing is not active on this host.`
        : `${endpointLabel} returned unexpected content-type "${contentType || 'unknown'}" (HTTP ${res.status}).`,
    };
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: `${endpointLabel} returned invalid JSON payload.` };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, error: `${endpointLabel} returned malformed JSON (HTTP ${res.status}).` };
  }
}

export async function probeServerCapabilities(
  fetchImpl: typeof fetch,
  fallbackUrl: string,
  browserConfigured: boolean
): Promise<ServerCapabilities> {
  try {
    const res = await fetchImpl('/api/config/public', {
      headers: { Accept: 'application/json' },
    });
    const parsed = await readJsonResponseSafely(res, '/api/config/public');
    if (!parsed.ok) {
      return {
        status: 'unreachable',
        statusError: parsed.error,
        gemini: false,
        openai: false,
        anthropic: false,
        supabaseUrl: fallbackUrl,
        hasAnonKey: browserConfigured,
        hasPublishableKey: false,
        serverKeySource: 'missing',
        hostingHint:
          'Verify Netlify Functions (/api/* -> /.netlify/functions/api) or the Node Express backend (npm start) is deployed and active.',
      };
    }

    const body = parsed.data as {
      supabaseUrl?: string;
      hasAnonKey?: boolean;
      hasPublishableKey?: boolean;
      serverKeySource?: 'publishable' | 'anon' | 'missing';
      aiProviders?: { gemini?: boolean; openai?: boolean; anthropic?: boolean };
      error?: string;
    };

    if (!res.ok) {
      return {
        status: 'unreachable',
        statusError: body.error ?? `Backend /api/config/public returned HTTP ${res.status}.`,
        gemini: false,
        openai: false,
        anthropic: false,
        supabaseUrl: fallbackUrl,
        hasAnonKey: browserConfigured,
        hasPublishableKey: false,
        serverKeySource: 'missing',
        hostingHint: null,
      };
    }

    const hasPub = Boolean(body.hasPublishableKey);
    const hasLegacy = Boolean(body.hasAnonKey);
    const serverKeySource: 'publishable' | 'anon' | 'missing' =
      body.serverKeySource ?? (hasPub ? 'publishable' : hasLegacy ? 'anon' : 'missing');

    return {
      status: 'connected',
      statusError: null,
      gemini: Boolean(body.aiProviders?.gemini),
      openai: Boolean(body.aiProviders?.openai),
      anthropic: Boolean(body.aiProviders?.anthropic),
      supabaseUrl: typeof body.supabaseUrl === 'string' && body.supabaseUrl ? body.supabaseUrl : fallbackUrl,
      hasAnonKey: hasLegacy || hasPub,
      hasPublishableKey: hasPub,
      serverKeySource,
      hostingHint: null,
    };
  } catch (err) {
    return {
      status: 'unreachable',
      statusError: err instanceof Error ? err.message : 'Unable to reach /api/config/public.',
      gemini: false,
      openai: false,
      anthropic: false,
      supabaseUrl: fallbackUrl,
      hasAnonKey: browserConfigured,
      hasPublishableKey: false,
      serverKeySource: 'missing',
      hostingHint: 'Check network connectivity or backend API server status.',
    };
  }
}
