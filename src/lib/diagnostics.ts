export type CapabilitiesStatus = 'checking' | 'connected' | 'unreachable';

export type AIProviderId = 'gemini' | 'openai' | 'anthropic';

export interface AIProviderDiagnosticDetail {
  configured: boolean;
  envVar: string;
  model: string;
  models: string[];
  apiVersion: string;
}

export interface ServerCapabilities {
  status: CapabilitiesStatus;
  statusError: string | null;
  defaultProvider: AIProviderId;
  defaultModel: string;
  gemini: boolean;
  openai: boolean;
  anthropic: boolean;
  aiProviderDetails: Record<AIProviderId, AIProviderDiagnosticDetail>;
  supabaseUrl: string;
  hasAnonKey: boolean;
  hasPublishableKey: boolean;
  serverKeySource: 'publishable' | 'anon' | 'missing';
  hostingHint: string | null;
}

export const DEFAULT_AI_PROVIDER_DETAILS: Record<AIProviderId, AIProviderDiagnosticDetail> = {
  gemini: {
    configured: false,
    envVar: 'GEMINI_API_KEY',
    model: 'gemini-helium',
    models: [
      'gemini-helium',
      'gemini-4-hydrogen',
      'gemini-3.5-flash-lite',
      'gemini-4-neon',
      'gemini-4-carbon',
      'gemini-2.5-flash',
    ],
    apiVersion: 'v1beta',
  },
  openai: {
    configured: false,
    envVar: 'OPENAI_API_KEY',
    model: 'gpt-4o-mini',
    models: ['gpt-4o-mini'],
    apiVersion: 'v1',
  },
  anthropic: {
    configured: false,
    envVar: 'ANTHROPIC_API_KEY',
    model: 'claude-3-5-sonnet-latest',
    models: ['claude-3-5-sonnet-latest'],
    apiVersion: '2023-06-01',
  },
};

export function createInitialCapabilities(
  supabaseUrl: string,
  keySource: 'publishable' | 'anon' | 'missing',
  configured: boolean
): ServerCapabilities {
  return {
    status: 'checking',
    statusError: null,
    defaultProvider: 'gemini',
    defaultModel: 'gemini-helium',
    gemini: false,
    openai: false,
    anthropic: false,
    aiProviderDetails: {
      gemini: { ...DEFAULT_AI_PROVIDER_DETAILS.gemini, models: [...DEFAULT_AI_PROVIDER_DETAILS.gemini.models] },
      openai: { ...DEFAULT_AI_PROVIDER_DETAILS.openai, models: [...DEFAULT_AI_PROVIDER_DETAILS.openai.models] },
      anthropic: { ...DEFAULT_AI_PROVIDER_DETAILS.anthropic, models: [...DEFAULT_AI_PROVIDER_DETAILS.anthropic.models] },
    },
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

function normalizeProviderDetails(
  raw: unknown,
  availability: { gemini: boolean; openai: boolean; anthropic: boolean }
): Record<AIProviderId, AIProviderDiagnosticDetail> {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<
    Record<AIProviderId, Partial<AIProviderDiagnosticDetail>>
  >;
  const build = (id: AIProviderId): AIProviderDiagnosticDetail => {
    const fallback = DEFAULT_AI_PROVIDER_DETAILS[id];
    const entry = input[id];
    const model =
      typeof entry?.model === 'string' && entry.model.trim() ? entry.model.trim() : fallback.model;
    const rawModels = Array.isArray(entry?.models)
      ? entry.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
      : fallback.models;
    const models = rawModels.includes(model) ? rawModels : [model, ...rawModels];
    return {
      configured: typeof entry?.configured === 'boolean' ? entry.configured : availability[id],
      envVar: typeof entry?.envVar === 'string' && entry.envVar ? entry.envVar : fallback.envVar,
      model,
      models,
      apiVersion:
        typeof entry?.apiVersion === 'string' && entry.apiVersion
          ? entry.apiVersion
          : fallback.apiVersion,
    };
  };
  return {
    gemini: build('gemini'),
    openai: build('openai'),
    anthropic: build('anthropic'),
  };
}

export function describeAIErrorCode(errorCode?: string | null): string {
  switch (errorCode) {
    case 'missing_key':
      return 'Missing API key on server';
    case 'invalid_credentials':
      return 'Invalid API credentials';
    case 'quota_exceeded':
      return 'Quota exceeded / rate limited';
    case 'model_not_found':
      return 'Unsupported or unknown model ID';
    case 'network_error':
      return 'Network failure reaching provider';
    case 'backend_unreachable':
      return 'Backend /api/* unreachable';
    case 'unauthenticated':
      return 'Sign-in required for live AI';
    default:
      return 'Provider request failed';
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
        ...createInitialCapabilities(fallbackUrl, 'missing', browserConfigured),
        status: 'unreachable',
        statusError: parsed.error,
        hostingHint:
          'Verify Netlify Functions (/api/* -> /.netlify/functions/api) or the Node Express backend (npm start) is deployed and active.',
      };
    }

    const body = parsed.data as {
      supabaseUrl?: string;
      hasAnonKey?: boolean;
      hasPublishableKey?: boolean;
      serverKeySource?: 'publishable' | 'anon' | 'missing';
      defaultProvider?: AIProviderId;
      defaultModel?: string;
      aiProviders?: { gemini?: boolean; openai?: boolean; anthropic?: boolean };
      aiProviderDetails?: unknown;
      error?: string;
    };

    if (!res.ok) {
      return {
        ...createInitialCapabilities(fallbackUrl, 'missing', browserConfigured),
        status: 'unreachable',
        statusError: body.error ?? `Backend /api/config/public returned HTTP ${res.status}.`,
      };
    }

    const hasPub = Boolean(body.hasPublishableKey);
    const hasLegacy = Boolean(body.hasAnonKey);
    const serverKeySource: 'publishable' | 'anon' | 'missing' =
      body.serverKeySource ?? (hasPub ? 'publishable' : hasLegacy ? 'anon' : 'missing');

    const availability = {
      gemini: Boolean(body.aiProviders?.gemini),
      openai: Boolean(body.aiProviders?.openai),
      anthropic: Boolean(body.aiProviders?.anthropic),
    };
    const aiProviderDetails = normalizeProviderDetails(body.aiProviderDetails, availability);
    const defaultProvider: AIProviderId =
      body.defaultProvider === 'openai' || body.defaultProvider === 'anthropic'
        ? body.defaultProvider
        : 'gemini';
    const defaultModel =
      typeof body.defaultModel === 'string' && body.defaultModel.trim()
        ? body.defaultModel.trim()
        : aiProviderDetails[defaultProvider].model;

    return {
      status: 'connected',
      statusError: null,
      defaultProvider,
      defaultModel,
      gemini: availability.gemini,
      openai: availability.openai,
      anthropic: availability.anthropic,
      aiProviderDetails,
      supabaseUrl: typeof body.supabaseUrl === 'string' && body.supabaseUrl ? body.supabaseUrl : fallbackUrl,
      hasAnonKey: hasLegacy || hasPub,
      hasPublishableKey: hasPub,
      serverKeySource,
      hostingHint: null,
    };
  } catch (err) {
    return {
      ...createInitialCapabilities(fallbackUrl, 'missing', browserConfigured),
      status: 'unreachable',
      statusError: err instanceof Error ? err.message : 'Unable to reach /api/config/public.',
      hostingHint: 'Check network connectivity or backend API server status.',
    };
  }
}
