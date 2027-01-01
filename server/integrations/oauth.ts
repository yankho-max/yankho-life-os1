import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { IntegrationProviderId } from './types.ts';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;

export const STATE_COOKIE_NAME = 'oauth_state_nonce';

export interface PendingOAuthState {
  nonceHash: string;
  codeVerifier: string;
  providerId: IntegrationProviderId;
  workspaceId: string;
  userId: string;
  includeWriteScope: boolean;
  expiresAt: number;
}

export class OAuthStatePersistenceError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 503) {
    super(message);
    this.name = 'OAuthStatePersistenceError';
    this.statusCode = statusCode;
  }
}

export interface OAuthStateStore {
  readonly persistenceMode: 'supabase' | 'memory';
  saveState(state: string, record: PendingOAuthState): Promise<void>;
  /**
   * Atomically removes and returns the state entry so replays and concurrent
   * callbacks can never consume the same OAuth state twice.
   */
  consumeState(state: string): Promise<PendingOAuthState | null>;
}

const g = globalThis as typeof globalThis & {
  __yankhoOAuthStates?: Map<string, PendingOAuthState>;
};
const pendingStates = (g.__yankhoOAuthStates ??= new Map());

function pruneMemoryStates(nowMs: number) {
  for (const [k, v] of pendingStates.entries()) {
    if (v.expiresAt <= nowMs) pendingStates.delete(k);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }
}

export class InMemoryOAuthStateStore implements OAuthStateStore {
  readonly persistenceMode = 'memory' as const;
  private readonly backing: Map<string, PendingOAuthState>;

  constructor(backing: Map<string, PendingOAuthState> = pendingStates) {
    this.backing = backing;
  }

  async saveState(state: string, record: PendingOAuthState): Promise<void> {
    if (this.backing === pendingStates) {
      pruneMemoryStates(Date.now());
    }
    this.backing.set(state, { ...record });
  }

  async consumeState(state: string): Promise<PendingOAuthState | null> {
    const entry = this.backing.get(state);
    if (!entry) return null;
    this.backing.delete(state);
    return entry;
  }
}

export class SupabaseOAuthStateStore implements OAuthStateStore {
  readonly persistenceMode = 'supabase' as const;
  private readonly client: SupabaseClient;

  constructor(client: SupabaseClient) {
    this.client = client;
  }

  async saveState(state: string, record: PendingOAuthState): Promise<void> {
    // Best-effort cleanup of stale expired state tokens so oauth_states stays bounded
    try {
      await this.client
        .schema('integrations')
        .from('oauth_states')
        .delete()
        .lt('expires_at', new Date().toISOString());
    } catch {
      // Non-fatal cleanup; primary insert below enforces persistence
    }
    const { error } = await this.client
      .schema('integrations')
      .from('oauth_states')
      .insert({
        state,
        nonce_hash: record.nonceHash,
        code_verifier: record.codeVerifier,
        provider_id: record.providerId,
        workspace_id: record.workspaceId,
        user_id: record.userId,
        include_write_scope: record.includeWriteScope,
        expires_at: new Date(record.expiresAt).toISOString(),
      });
    if (error) {
      throw new OAuthStatePersistenceError(
        `Failed to persist OAuth state in Supabase: ${error.message}`
      );
    }
  }

  async consumeState(state: string): Promise<PendingOAuthState | null> {
    const { data, error } = await this.client
      .schema('integrations')
      .from('oauth_states')
      .delete()
      .eq('state', state)
      .select('*')
      .limit(1);
    if (error) {
      throw new OAuthStatePersistenceError(
        `Failed to consume OAuth state from Supabase: ${error.message}`
      );
    }
    const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
    if (!row) return null;
    return {
      nonceHash: String(row.nonce_hash),
      codeVerifier: String(row.code_verifier),
      providerId: String(row.provider_id) as IntegrationProviderId,
      workspaceId: String(row.workspace_id),
      userId: String(row.user_id),
      includeWriteScope: Boolean(row.include_write_scope),
      expiresAt: Date.parse(String(row.expires_at)),
    };
  }
}

let cachedOAuthStateStore: OAuthStateStore | null = null;

export function getOAuthStateStore(): OAuthStateStore {
  if (cachedOAuthStateStore) return cachedOAuthStateStore;

  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const isProd = process.env.NODE_ENV === 'production';

  if (url && serviceKey) {
    const client = createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    cachedOAuthStateStore = new SupabaseOAuthStateStore(client);
    return cachedOAuthStateStore;
  }

  if (isProd) {
    throw new OAuthStatePersistenceError(
      'Supabase OAuth state persistence is required in production. Configure SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.'
    );
  }

  cachedOAuthStateStore = new InMemoryOAuthStateStore();
  return cachedOAuthStateStore;
}

export function resetOAuthStateStoreForTests(): void {
  cachedOAuthStateStore = null;
}

function parseValidOrigin(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === 'MY_APP_URL') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getAppUrl(): string {
  const candidates = [
    process.env.APP_URL,
    // Restrict Netlify fallback URLs to explicit Netlify runtime environments
    ...(process.env.NETLIFY === 'true' ? [process.env.URL, process.env.DEPLOY_PRIME_URL] : []),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const trimmed = candidate.trim().replace(/\/+$/, '');
    if (trimmed && trimmed !== 'MY_APP_URL') return trimmed;
  }
  return 'http://localhost:3000';
}

export function getExpectedOrigin(): string {
  return parseValidOrigin(getAppUrl()) ?? 'http://localhost:3000';
}

export function getAllowedOrigins(): string[] {
  const set = new Set<string>([getExpectedOrigin()]);
  const extraRaw = (process.env.ALLOWED_APP_ORIGINS || '').trim();
  if (extraRaw) {
    for (const part of extraRaw.split(',')) {
      const origin = parseValidOrigin(part);
      if (origin) set.add(origin);
    }
  }
  return Array.from(set);
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  const normalized = parseValidOrigin(originHeader);
  if (!normalized) return false;
  return getAllowedOrigins().includes(normalized);
}

export function resolveRequestOrigin(params: {
  originHeader?: string;
  protocol?: string;
  host?: string;
}): string {
  if (params.originHeader && isAllowedRequestOrigin(params.originHeader)) {
    return parseValidOrigin(params.originHeader) ?? getExpectedOrigin();
  }
  if (params.host) {
    const proto = params.protocol === 'https' || params.protocol === 'http' ? params.protocol : 'https';
    const candidate = `${proto}://${params.host}`;
    if (isAllowedRequestOrigin(candidate)) {
      return parseValidOrigin(candidate) ?? getExpectedOrigin();
    }
  }
  return getExpectedOrigin();
}

export function getOAuthRedirectUri(originOverride?: string): string {
  const base =
    originOverride && isAllowedRequestOrigin(originOverride)
      ? parseValidOrigin(originOverride) ?? getExpectedOrigin()
      : getExpectedOrigin();
  return `${base}/auth/callback`;
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
  return { codeVerifier, codeChallenge };
}

function buildOAuthStateRecord(input: {
  providerId: IntegrationProviderId;
  workspaceId: string;
  userId: string;
  includeWriteScope: boolean;
  nowMs?: number;
}) {
  const now = input.nowMs ?? Date.now();
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const { codeVerifier, codeChallenge } = generatePkcePair();
  const record: PendingOAuthState = {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    providerId: input.providerId,
    workspaceId: input.workspaceId,
    userId: input.userId,
    includeWriteScope: input.includeWriteScope,
    expiresAt: now + STATE_TTL_MS,
  };
  return { state, nonce, codeVerifier, codeChallenge, record, now };
}

function verifyConsumedOAuthState(
  entry: PendingOAuthState | null,
  cookieNonce: string,
  nowMs: number
): PendingOAuthState | null {
  if (!entry) return null;
  if (!Number.isFinite(entry.expiresAt) || entry.expiresAt <= nowMs) return null;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return null;
  }
  return entry;
}

/**
 * Persistent async OAuth state creation (uses Supabase in production).
 */
export async function createOAuthStateRecord(
  input: {
    providerId: IntegrationProviderId;
    workspaceId: string;
    userId: string;
    includeWriteScope: boolean;
    nowMs?: number;
  },
  store: OAuthStateStore = getOAuthStateStore()
): Promise<{ state: string; nonce: string; codeVerifier: string; codeChallenge: string }> {
  const { state, nonce, codeVerifier, codeChallenge, record } = buildOAuthStateRecord(input);
  await store.saveState(state, record);
  return { state, nonce, codeVerifier, codeChallenge };
}

/**
 * Persistent async single-use state consumption bound to the browser's HttpOnly nonce cookie.
 * Uses constant-time digest comparison to resist Login CSRF (RFC 6749 §10.12).
 */
export async function consumeOAuthStateRecord(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
  store: OAuthStateStore = getOAuthStateStore(),
  nowMs = Date.now()
): Promise<PendingOAuthState | null> {
  if (!incomingState || !cookieNonce) return null;
  const entry = await store.consumeState(incomingState);
  return verifyConsumedOAuthState(entry, cookieNonce, nowMs);
}

/**
 * Synchronous in-memory helper retained strictly for unit tests / non-production tooling.
 */
export function createOAuthState(input: {
  providerId: IntegrationProviderId;
  workspaceId: string;
  userId: string;
  includeWriteScope: boolean;
  nowMs?: number;
}): { state: string; nonce: string; codeVerifier: string; codeChallenge: string } {
  const { state, nonce, codeVerifier, codeChallenge, record, now } = buildOAuthStateRecord(input);
  pruneMemoryStates(now);
  pendingStates.set(state, record);
  return { state, nonce, codeVerifier, codeChallenge };
}

/**
 * Synchronous in-memory single-use helper retained strictly for unit tests / non-production tooling.
 */
export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
  nowMs = Date.now()
): PendingOAuthState | null {
  if (!incomingState || !cookieNonce) return null;
  const entry = pendingStates.get(incomingState) ?? null;
  if (!entry) return null;
  pendingStates.delete(incomingState);
  return verifyConsumedOAuthState(entry, cookieNonce, nowMs);
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function renderOAuthCallbackHtml(
  success: boolean,
  providerId?: string,
  errorMessage?: string
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', provider: providerId }
    : { type: 'OAUTH_AUTH_ERROR', provider: providerId, error: errorMessage || 'Authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Connection successful. You can close this window.'
    : 'Connection failed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Yankho Life OS — OAuth Callback</title></head>
  <body style="font-family:system-ui,sans-serif;padding:24px;color:#0f172a">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
