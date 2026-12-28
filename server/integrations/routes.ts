import crypto from 'node:crypto';
import express from 'express';
import {
  buildGoogleCalendarAuthUrl,
  exchangeGoogleCalendarCode,
  revokeGoogleToken,
  syncGoogleCalendarEvents,
} from './connectors/googleCalendar.ts';
import { isEncryptionKeyConfigured } from './crypto.ts';
import {
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  getAppUrl,
  getOAuthRedirectUri,
  parseCookieHeader,
  renderOAuthCallbackHtml,
} from './oauth.ts';
import {
  PROVIDER_REGISTRY,
  getProviderDefinition,
  hasReadScope,
  hasWriteScope,
  isProviderConfigured,
} from './registry.ts';
import type { IntegrationProviderId } from './types.ts';
import { getIntegrationsStore, type IntegrationsStore } from './vault.ts';
import type { RequestAuthenticator } from '../security/auth.ts';

const STATE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/auth/callback',
};

export function createIntegrationsRouter(params: {
  authenticate: RequestAuthenticator;
  store?: IntegrationsStore;
}) {
  const router = express.Router();
  const store = () => params.store ?? getIntegrationsStore();

  const authRequest = async (req: express.Request, res: express.Response) => {
    const workspaceId = String(
      (req.body as { workspaceId?: unknown })?.workspaceId ??
        req.query.workspaceId ??
        ''
    ).trim();
    const auth = await params.authenticate({
      authorizationHeader: req.headers.authorization,
      workspaceId,
    });
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return null;
    }
    return auth.principal;
  };

  // List all 6 providers + real connection metadata (NEVER returns tokens or secrets)
  router.get('/', async (req, res) => {
    const principal = await authRequest(req, res);
    if (!principal) return;
    const connections = await store().listConnections(principal.workspaceId);
    const history = await store().listSyncHistory(principal.workspaceId, 20);

    const providers = await Promise.all(
      PROVIDER_REGISTRY.map(async (def) => {
        const conn = connections.find((c) => c.providerId === def.id) ?? null;
        const grants = conn ? await store().listPermissionGrants(conn.id) : [];
        const cursor = conn ? await store().getSyncCursor(conn.id, 'primary') : null;
        return {
          ...def,
          credentialsConfigured: isProviderConfigured(def.id),
          connection: conn,
          permissionGrants: grants,
          syncCursor: cursor
            ? {
                resourceKey: cursor.resourceKey,
                hasCursor: Boolean(cursor.cursorValue),
                lastSyncedAt: cursor.lastSyncedAt,
                lastStatus: cursor.lastStatus,
                retryCount: cursor.retryCount,
              }
            : null,
        };
      })
    );

    res.json({
      persistenceMode: store().persistenceMode,
      encryptionKeyConfigured: isEncryptionKeyConfigured(),
      appUrl: getAppUrl(),
      callbackUrl: getOAuthRedirectUri(),
      providers,
      syncHistory: history,
    });
  });

  // Start OAuth 2.0 + PKCE flow (returns direct provider URL for popup)
  router.post('/:provider/connect', async (req, res) => {
    const principal = await authRequest(req, res);
    if (!principal) return;
    if (principal.role !== 'owner' && principal.role !== 'admin') {
      res.status(403).json({ error: 'Only workspace owners or admins can connect external providers.' });
      return;
    }

    const providerId = String(req.params.provider) as IntegrationProviderId;
    const def = getProviderDefinition(providerId);
    if (!def) {
      res.status(404).json({ error: `Unknown integration provider "${providerId}".` });
      return;
    }
    if (def.implementationStatus !== 'implemented') {
      res.status(501).json({
        error: `${def.displayName} is registered in the architecture as planned and is not yet enabled.`,
      });
      return;
    }
    if (!isProviderConfigured(providerId)) {
      res.status(503).json({
        error: `${def.displayName} server credentials (${def.clientIdEnvVar}, ${def.clientSecretEnvVar}) are not configured in Settings → Secrets.`,
      });
      return;
    }

    const includeWriteScope = Boolean((req.body as { includeWriteScope?: boolean })?.includeWriteScope);
    const { state, nonce, codeChallenge } = createOAuthState({
      providerId,
      workspaceId: principal.workspaceId,
      userId: principal.userId,
      includeWriteScope,
    });

    res.cookie(STATE_COOKIE_NAME, nonce, {
      ...STATE_COOKIE_OPTIONS,
      maxAge: 10 * 60 * 1000,
    });

    if (providerId === 'google_calendar') {
      const url = buildGoogleCalendarAuthUrl({ state, codeChallenge, includeWriteScope });
      res.json({ url, callbackUrl: getOAuthRedirectUri() });
      return;
    }

    res.status(501).json({ error: `OAuth builder not implemented for ${providerId}.` });
  });

  // Disconnect: revoke token upstream, wipe encrypted vault, purge external records if requested
  router.post('/:provider/disconnect', async (req, res) => {
    const principal = await authRequest(req, res);
    if (!principal) return;
    if (principal.role !== 'owner' && principal.role !== 'admin') {
      res.status(403).json({ error: 'Only workspace owners or admins can disconnect providers.' });
      return;
    }

    const providerId = String(req.params.provider) as IntegrationProviderId;
    const conn = await store().getConnection(principal.workspaceId, providerId);
    if (!conn) {
      res.status(404).json({ error: 'Provider is not connected.' });
      return;
    }

    const tokens = await store().getDecryptedTokens(conn.id);
    if (tokens && providerId === 'google_calendar') {
      await revokeGoogleToken(tokens.refreshToken ?? tokens.accessToken);
    }
    await store().deleteVaultEntry(conn.id);

    const purgeRecords = Boolean((req.body as { purgeRecords?: boolean })?.purgeRecords);
    if (purgeRecords) {
      await store().clearExternalRecordsForConnection(conn.id);
    }

    await store().upsertConnection({
      ...conn,
      status: 'disconnected',
      grantedScopes: [],
      writeEnabled: false,
      healthStatus: 'unknown',
      lastError: null,
    });
    await store().logAudit({
      workspaceId: principal.workspaceId,
      connectionId: conn.id,
      providerId,
      actorUserId: principal.userId,
      action: 'disconnected',
      summary: `Disconnected ${providerId}${purgeRecords ? ' and purged synced records' : ''}.`,
    });
    res.json({ ok: true });
  });

  // Independent read/write/sync/retention permission toggles
  router.patch('/:provider/permissions', async (req, res) => {
    const principal = await authRequest(req, res);
    if (!principal) return;
    if (principal.role !== 'owner' && principal.role !== 'admin') {
      res.status(403).json({ error: 'Only workspace owners or admins can modify integration permissions.' });
      return;
    }
    const providerId = String(req.params.provider) as IntegrationProviderId;
    const def = getProviderDefinition(providerId);
    const conn = await store().getConnection(principal.workspaceId, providerId);
    if (!def || !conn) {
      res.status(404).json({ error: 'Connected provider not found.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    let writeEnabled = conn.writeEnabled;
    if (typeof body.writeEnabled === 'boolean') {
      if (body.writeEnabled && !hasWriteScope(conn.grantedScopes, providerId)) {
        res.status(403).json({
          error: `Write scope (${def.writeScopes.join(', ')}) was not granted during OAuth. Reconnect with write access explicitly enabled.`,
        });
        return;
      }
      writeEnabled = body.writeEnabled;
    }

    const updated = await store().upsertConnection({
      ...conn,
      readEnabled: typeof body.readEnabled === 'boolean' ? body.readEnabled : conn.readEnabled,
      writeEnabled,
      syncEnabled: typeof body.syncEnabled === 'boolean' ? body.syncEnabled : conn.syncEnabled,
      retentionDays:
        typeof body.retentionDays === 'number'
          ? Math.max(7, Math.min(3650, Math.round(body.retentionDays)))
          : conn.retentionDays,
    });

    await store().upsertPermissionGrant({
      connectionId: conn.id,
      workspaceId: principal.workspaceId,
      capability: def.readCapability,
      granted: updated.readEnabled && hasReadScope(updated.grantedScopes, providerId),
      requiresConfirmation: false,
      grantedBy: principal.userId,
      updatedAt: updated.updatedAt,
    });
    await store().upsertPermissionGrant({
      connectionId: conn.id,
      workspaceId: principal.workspaceId,
      capability: def.writeCapability,
      granted: updated.writeEnabled && hasWriteScope(updated.grantedScopes, providerId),
      requiresConfirmation: true,
      grantedBy: principal.userId,
      updatedAt: updated.updatedAt,
    });

    await store().logAudit({
      workspaceId: principal.workspaceId,
      connectionId: conn.id,
      providerId,
      actorUserId: principal.userId,
      action: 'permissions_updated',
      summary: `Updated permissions (read=${updated.readEnabled}, write=${updated.writeEnabled}, sync=${updated.syncEnabled}, retention=${updated.retentionDays}d).`,
    });

    res.json({ connection: updated });
  });

  // Manual incremental sync
  router.post('/:provider/sync', async (req, res) => {
    const principal = await authRequest(req, res);
    if (!principal) return;
    const providerId = String(req.params.provider) as IntegrationProviderId;
    if (providerId !== 'google_calendar') {
      res.status(501).json({ error: `Sync is not yet implemented for "${providerId}".` });
      return;
    }

    const startedAt = new Date().toISOString();
    try {
      const { token, connection } = await store().getFreshAccessToken(principal.workspaceId, providerId);
      if (!connection.readEnabled || !hasReadScope(connection.grantedScopes, providerId)) {
        res.status(403).json({ error: 'Read access is disabled or calendar read scope was not granted.' });
        return;
      }

      const prevCursor = await store().getSyncCursor(connection.id, 'primary');
      const syncRes = await syncGoogleCalendarEvents({
        accessToken: token,
        workspaceId: principal.workspaceId,
        connectionId: connection.id,
        syncToken: prevCursor?.cursorValue ?? null,
        retentionDays: connection.retentionDays,
      });

      if (syncRes.didFullResync) {
        await store().clearExternalRecordsForConnection(connection.id);
      }
      if (syncRes.upserted.length > 0) {
        await store().upsertExternalRecords(syncRes.upserted);
      }
      if (syncRes.deletedExternalIds.length > 0) {
        await store().deleteExternalRecords(connection.id, syncRes.deletedExternalIds);
      }

      const completedAt = new Date().toISOString();
      await store().upsertSyncCursor({
        connectionId: connection.id,
        workspaceId: principal.workspaceId,
        resourceKey: 'primary',
        cursorValue: syncRes.nextSyncToken,
        lastSyncedAt: completedAt,
        lastStatus: 'succeeded',
        retryCount: 0,
        nextRetryAt: null,
      });
      await store().upsertConnection({
        ...connection,
        healthStatus: 'healthy',
        lastSyncAt: completedAt,
        lastSyncStatus: 'succeeded',
        lastError: null,
      });
      const history = await store().recordSyncHistory({
        workspaceId: principal.workspaceId,
        connectionId: connection.id,
        providerId,
        triggerMode: 'manual',
        status: 'succeeded',
        itemsFetched: syncRes.upserted.length + syncRes.deletedExternalIds.length,
        itemsUpserted: syncRes.upserted.length,
        itemsDeleted: syncRes.deletedExternalIds.length,
        conflicts: 0,
        errorMessage: null,
        startedAt,
        completedAt,
      });
      await store().logAudit({
        workspaceId: principal.workspaceId,
        connectionId: connection.id,
        providerId,
        actorUserId: principal.userId,
        action: 'sync_completed',
        summary: `Synced Google Calendar (${syncRes.upserted.length} upserted, ${syncRes.deletedExternalIds.length} removed${syncRes.didFullResync ? ', full resync after 410' : ''}).`,
      });

      res.json({ sync: history, didFullResync: syncRes.didFullResync });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sync failed.';
      const conn = await store().getConnection(principal.workspaceId, providerId);
      if (conn) {
        await store().upsertConnection({ ...conn, healthStatus: 'error', lastSyncStatus: 'failed', lastError: msg });
        await store().recordSyncHistory({
          workspaceId: principal.workspaceId,
          connectionId: conn.id,
          providerId,
          triggerMode: 'manual',
          status: 'failed',
          itemsFetched: 0,
          itemsUpserted: 0,
          itemsDeleted: 0,
          conflicts: 0,
          errorMessage: msg,
          startedAt,
          completedAt: new Date().toISOString(),
        });
      }
      res.status(500).json({ error: msg });
    }
  });

  // External records & audit inspection
  router.get('/context', async (req, res) => {
    const principal = await authRequest(req, res);
    if (!principal) return;
    const providerId = typeof req.query.providerId === 'string'
      ? (req.query.providerId as IntegrationProviderId)
      : undefined;
    const records = await store().listExternalRecords(principal.workspaceId, { providerId, limit: 50 });
    res.json({ records });
  });

  router.get('/audit', async (req, res) => {
    const principal = await authRequest(req, res);
    if (!principal) return;
    const events = await store().listAudit(principal.workspaceId, 50);
    res.json({ events });
  });

  return router;
}

/**
 * Shared OAuth callback handler registered at BOTH /auth/callback and /auth/callback/.
 * Enforces single-use CSRF state + browser-bound HttpOnly nonce cookie before token exchange.
 * Never returns 502/503/504 (intercepted by AI Studio proxy).
 */
export async function handleOAuthCallback(
  req: express.Request,
  res: express.Response,
  intStore: IntegrationsStore = getIntegrationsStore()
) {
  const error = typeof req.query.error === 'string' ? req.query.error : undefined;
  const code = typeof req.query.code === 'string' ? req.query.code : undefined;
  const state = typeof req.query.state === 'string' ? req.query.state : undefined;
  const cookies = parseCookieHeader(req.headers.cookie);
  const cookieNonce = cookies[STATE_COOKIE_NAME];

  res.clearCookie(STATE_COOKIE_NAME, STATE_COOKIE_OPTIONS);

  const pending = consumeOAuthState(state, cookieNonce);
  if (error || !code || !pending) {
    res
      .status(400)
      .type('html')
      .send(renderOAuthCallbackHtml(false, pending?.providerId, error || 'Invalid or expired OAuth state'));
    return;
  }

  try {
    if (pending.providerId !== 'google_calendar') {
      throw new Error(`Callback not implemented for ${pending.providerId}`);
    }

    const { tokens, accountId, accountLabel } = await exchangeGoogleCalendarCode({
      code,
      codeVerifier: pending.codeVerifier,
    });

    const existing = await intStore.getConnection(pending.workspaceId, pending.providerId);
    const nowIso = new Date().toISOString();
    const connectionId = existing?.id ?? crypto.randomUUID();

    const connection = await intStore.upsertConnection({
      id: connectionId,
      workspaceId: pending.workspaceId,
      providerId: pending.providerId,
      status: 'connected',
      externalAccountId: accountId,
      externalAccountLabel: accountLabel,
      grantedScopes: tokens.grantedScopes,
      readEnabled: hasReadScope(tokens.grantedScopes, pending.providerId),
      writeEnabled: pending.includeWriteScope && hasWriteScope(tokens.grantedScopes, pending.providerId),
      syncEnabled: true,
      retentionDays: existing?.retentionDays ?? 90,
      healthStatus: 'healthy',
      lastSyncAt: existing?.lastSyncAt ?? null,
      lastSyncStatus: existing?.lastSyncStatus ?? null,
      lastError: null,
      connectedBy: pending.userId,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    });

    await intStore.saveEncryptedTokens(connection.id, pending.workspaceId, tokens);

    const def = getProviderDefinition(pending.providerId)!;
    await intStore.upsertPermissionGrant({
      connectionId: connection.id,
      workspaceId: pending.workspaceId,
      capability: def.readCapability,
      granted: connection.readEnabled,
      requiresConfirmation: false,
      grantedBy: pending.userId,
      updatedAt: nowIso,
    });
    await intStore.upsertPermissionGrant({
      connectionId: connection.id,
      workspaceId: pending.workspaceId,
      capability: def.writeCapability,
      granted: connection.writeEnabled,
      requiresConfirmation: true,
      grantedBy: pending.userId,
      updatedAt: nowIso,
    });

    await intStore.logAudit({
      workspaceId: pending.workspaceId,
      connectionId: connection.id,
      providerId: pending.providerId,
      actorUserId: pending.userId,
      action: 'connected',
      summary: `Connected ${def.displayName}${accountLabel ? ` (${accountLabel})` : ''} with ${tokens.grantedScopes.length} scope(s).`,
    });

    res.type('html').send(renderOAuthCallbackHtml(true, pending.providerId));
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Token exchange failed';
    res.status(500).type('html').send(renderOAuthCallbackHtml(false, pending.providerId, msg));
  }
}
