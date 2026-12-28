import crypto from 'node:crypto';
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

const g = globalThis as typeof globalThis & {
  __yankhoOAuthStates?: Map<string, PendingOAuthState>;
};
const pendingStates = (g.__yankhoOAuthStates ??= new Map());

export function getAppUrl(): string {
  const raw = (process.env.APP_URL || 'http://localhost:3000').trim();
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  try {
    return new URL(getAppUrl()).origin;
  } catch {
    return 'http://localhost:3000';
  }
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  return Boolean(originHeader && originHeader === getExpectedOrigin());
}

export function getOAuthRedirectUri(): string {
  return `${getAppUrl()}/auth/callback`;
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function createOAuthState(input: {
  providerId: IntegrationProviderId;
  workspaceId: string;
  userId: string;
  includeWriteScope: boolean;
  nowMs?: number;
}): { state: string; nonce: string; codeVerifier: string; codeChallenge: string } {
  const now = input.nowMs ?? Date.now();
  for (const [k, v] of pendingStates.entries()) {
    if (v.expiresAt <= now) pendingStates.delete(k);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }

  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const { codeVerifier, codeChallenge } = generatePkcePair();

  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    providerId: input.providerId,
    workspaceId: input.workspaceId,
    userId: input.userId,
    includeWriteScope: input.includeWriteScope,
    expiresAt: now + STATE_TTL_MS,
  });

  return { state, nonce, codeVerifier, codeChallenge };
}

/**
 * Single-use state consumption bound to the browser's HttpOnly nonce cookie.
 * Uses constant-time digest comparison to resist Login CSRF (RFC 6749 §10.12).
 */
export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
  nowMs = Date.now()
): PendingOAuthState | null {
  if (!incomingState || !cookieNonce) return null;
  const entry = pendingStates.get(incomingState);
  if (!entry) return null;
  pendingStates.delete(incomingState); // Single-use strictly enforced
  if (entry.expiresAt <= nowMs) return null;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return null;
  }
  return entry;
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
