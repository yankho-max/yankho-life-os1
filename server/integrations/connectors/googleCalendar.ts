import crypto from 'node:crypto';
import { getOAuthRedirectUri } from '../oauth.ts';
import { getProviderDefinition } from '../registry.ts';
import type { ExternalSourceRecord, OAuthTokenSet } from '../types.ts';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const GOOGLE_CALENDAR_API = 'https://www.googleapis.com/calendar/v3';

function getGoogleCredentials() {
  const clientId = (process.env.GOOGLE_OAUTH_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GOOGLE_OAUTH_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET must be set in Settings → Secrets.');
  }
  return { clientId, clientSecret };
}

export function buildGoogleCalendarAuthUrl(params: {
  state: string;
  codeChallenge: string;
  includeWriteScope: boolean;
  redirectUri?: string;
}): string {
  const { clientId } = getGoogleCredentials();
  const def = getProviderDefinition('google_calendar')!;
  // Least privilege: request read-only scope unless user explicitly opted into write access
  const scopes = [
    ...def.readScopes,
    ...(params.includeWriteScope ? def.writeScopes : []),
    'openid',
    'email',
  ];

  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: params.redirectUri || getOAuthRedirectUri(),
    response_type: 'code',
    scope: scopes.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state: params.state,
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
  });
  return `${GOOGLE_AUTH_URL}?${query.toString()}`;
}

export async function exchangeGoogleCalendarCode(params: {
  code: string;
  codeVerifier: string;
  redirectUri?: string;
}): Promise<{ tokens: OAuthTokenSet; accountId: string | null; accountLabel: string | null }> {
  const { clientId, clientSecret } = getGoogleCredentials();
  const resp = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      client_secret: clientSecret,
      code: params.code,
      code_verifier: params.codeVerifier,
      redirect_uri: params.redirectUri || getOAuthRedirectUri(),
    }),
  });

  const data = (await resp.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    token_type?: string;
    error_description?: string;
    error?: string;
  };
  if (!resp.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'Google token exchange failed.');
  }

  let accountId: string | null = null;
  let accountLabel: string | null = null;
  try {
    const profileResp = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${data.access_token}` },
    });
    if (profileResp.ok) {
      const profile = (await profileResp.json()) as { sub?: string; email?: string };
      accountId = profile.sub ?? null;
      accountLabel = profile.email ?? null;
    }
  } catch {
    // Non-fatal: account label is informational only
  }

  return {
    tokens: {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? null,
      expiresAtMs: typeof data.expires_in === 'number' ? Date.now() + data.expires_in * 1000 : null,
      grantedScopes: (data.scope || '').split(/\s+/).filter(Boolean),
      tokenType: data.token_type || 'Bearer',
    },
    accountId,
    accountLabel,
  };
}

export async function refreshGoogleCalendarToken(refreshToken: string): Promise<OAuthTokenSet> {
  const { clientId, clientSecret } = getGoogleCredentials();
  const resp = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    }),
  });

  const data = (await resp.json()) as {
    access_token?: string;
    expires_in?: number;
    scope?: string;
    token_type?: string;
    error_description?: string;
    error?: string;
  };
  if (!resp.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'Google token refresh failed.');
  }

  return {
    accessToken: data.access_token,
    refreshToken,
    expiresAtMs: typeof data.expires_in === 'number' ? Date.now() + data.expires_in * 1000 : null,
    grantedScopes: (data.scope || '').split(/\s+/).filter(Boolean),
    tokenType: data.token_type || 'Bearer',
  };
}

export async function revokeGoogleToken(token: string): Promise<boolean> {
  try {
    const resp = await fetch(`${GOOGLE_REVOKE_URL}?token=${encodeURIComponent(token)}`, {
      method: 'POST',
    });
    return resp.ok;
  } catch {
    return false;
  }
}

interface GoogleCalendarEventRaw {
  id?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  updated?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
}

export interface CalendarSyncResult {
  upserted: ExternalSourceRecord[];
  deletedExternalIds: string[];
  nextSyncToken: string | null;
  didFullResync: boolean;
}

/**
 * Performs real incremental Google Calendar synchronization using syncToken cursor.
 * Automatically performs a clean full resync if Google returns HTTP 410 (expired syncToken).
 */
export async function syncGoogleCalendarEvents(params: {
  accessToken: string;
  workspaceId: string;
  connectionId: string;
  syncToken: string | null;
  retentionDays: number;
  allowFullResyncRetry?: boolean;
}): Promise<CalendarSyncResult> {
  const query = new URLSearchParams({
    singleEvents: 'true',
    maxResults: '100',
  });

  if (params.syncToken) {
    query.set('syncToken', params.syncToken);
  } else {
    const timeMin = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const timeMax = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
    query.set('timeMin', timeMin);
    query.set('timeMax', timeMax);
    query.set('orderBy', 'startTime');
  }

  const resp = await fetch(`${GOOGLE_CALENDAR_API}/calendars/primary/events?${query.toString()}`, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });

  if (resp.status === 410 && params.syncToken && params.allowFullResyncRetry !== false) {
    const full = await syncGoogleCalendarEvents({
      ...params,
      syncToken: null,
      allowFullResyncRetry: false,
    });
    return { ...full, didFullResync: true };
  }

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Google Calendar sync failed (${resp.status}): ${errText.slice(0, 240)}`);
  }

  const data = (await resp.json()) as {
    items?: GoogleCalendarEventRaw[];
    nextSyncToken?: string;
  };
  const nowIso = new Date().toISOString();
  const retentionExpiresAt = new Date(Date.now() + params.retentionDays * 24 * 60 * 60 * 1000).toISOString();

  const upserted: ExternalSourceRecord[] = [];
  const deletedExternalIds: string[] = [];

  for (const ev of data.items ?? []) {
    if (!ev.id) continue;
    if (ev.status === 'cancelled') {
      deletedExternalIds.push(ev.id);
      continue;
    }
    const occurredAt = ev.start?.dateTime ?? (ev.start?.date ? `${ev.start.date}T00:00:00.000Z` : null);
    const endedAt = ev.end?.dateTime ?? (ev.end?.date ? `${ev.end.date}T23:59:59.000Z` : null);
    const safeUrl =
      typeof ev.htmlLink === 'string' && /^https:\/\//i.test(ev.htmlLink) ? ev.htmlLink : '';

    upserted.push({
      id: crypto.randomUUID(),
      workspaceId: params.workspaceId,
      connectionId: params.connectionId,
      providerId: 'google_calendar',
      externalId: ev.id,
      recordType: 'calendar_event',
      title: ev.summary?.trim() || '(Untitled event)',
      snippet: [ev.location, ev.description].filter(Boolean).join(' · ').slice(0, 400),
      sourceUrl: safeUrl,
      occurredAt,
      endedAt,
      sourceUpdatedAt: ev.updated ?? nowIso,
      metadata: {
        location: ev.location ?? null,
        status: ev.status ?? 'confirmed',
      },
      retentionExpiresAt,
      fetchedAt: nowIso,
    });
  }

  return {
    upserted,
    deletedExternalIds,
    nextSyncToken: data.nextSyncToken ?? params.syncToken,
    didFullResync: false,
  };
}

export async function createGoogleCalendarEvent(params: {
  accessToken: string;
  summary: string;
  description?: string;
  location?: string;
  startIso: string;
  endIso: string;
}): Promise<{ id: string; htmlLink: string | null; summary: string }> {
  const resp = await fetch(`${GOOGLE_CALENDAR_API}/calendars/primary/events`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      summary: params.summary,
      description: params.description ?? '',
      location: params.location ?? '',
      start: { dateTime: params.startIso },
      end: { dateTime: params.endIso },
    }),
  });

  const data = (await resp.json()) as {
    id?: string;
    htmlLink?: string;
    summary?: string;
    error?: { message?: string };
  };
  if (!resp.ok || !data.id) {
    throw new Error(data.error?.message || `Google Calendar event creation failed (${resp.status}).`);
  }

  return {
    id: data.id,
    htmlLink: data.htmlLink ?? null,
    summary: data.summary ?? params.summary,
  };
}
