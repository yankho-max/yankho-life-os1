import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { decryptTokenSet, encryptTokenSet } from './crypto.ts';
import { refreshGoogleCalendarToken } from './connectors/googleCalendar.ts';
import type {
  ConnectionMetadata,
  EncryptedVaultRecord,
  ExternalSourceRecord,
  IntegrationAuditEvent,
  IntegrationProviderId,
  OAuthTokenSet,
  PermissionGrant,
  SyncCursor,
  SyncHistoryRecord,
} from './types.ts';

export class IntegrationsPersistenceError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 503) {
    super(message);
    this.name = 'IntegrationsPersistenceError';
    this.statusCode = statusCode;
  }
}

export interface IntegrationsStore {
  readonly persistenceMode: 'supabase' | 'memory';
  listConnections(workspaceId: string): Promise<ConnectionMetadata[]>;
  getConnection(workspaceId: string, providerId: IntegrationProviderId): Promise<ConnectionMetadata | null>;
  upsertConnection(conn: ConnectionMetadata): Promise<ConnectionMetadata>;
  saveEncryptedTokens(connectionId: string, workspaceId: string, tokens: OAuthTokenSet): Promise<void>;
  getDecryptedTokens(connectionId: string): Promise<{ accessToken: string; refreshToken: string | null; expiresAtMs: number | null } | null>;
  deleteVaultEntry(connectionId: string): Promise<void>;
  getFreshAccessToken(workspaceId: string, providerId: IntegrationProviderId): Promise<{ token: string; connection: ConnectionMetadata }>;

  listPermissionGrants(connectionId: string): Promise<PermissionGrant[]>;
  upsertPermissionGrant(grant: PermissionGrant): Promise<PermissionGrant>;

  getSyncCursor(connectionId: string, resourceKey: string): Promise<SyncCursor | null>;
  upsertSyncCursor(cursor: SyncCursor): Promise<SyncCursor>;

  recordSyncHistory(entry: Omit<SyncHistoryRecord, 'id'>): Promise<SyncHistoryRecord>;
  listSyncHistory(workspaceId: string, limit?: number): Promise<SyncHistoryRecord[]>;

  upsertExternalRecords(records: ExternalSourceRecord[]): Promise<void>;
  deleteExternalRecords(connectionId: string, externalIds: string[]): Promise<void>;
  listExternalRecords(workspaceId: string, opts?: { providerId?: IntegrationProviderId; limit?: number }): Promise<ExternalSourceRecord[]>;
  clearExternalRecordsForConnection(connectionId: string): Promise<void>;
  updateExternalRecordsRetention(
    connectionId: string,
    retentionDays: number
  ): Promise<{ updatedCount: number; purgedCount: number }>;
  purgeExpiredExternalRecords(workspaceId?: string): Promise<number>;

  logAudit(event: Omit<IntegrationAuditEvent, 'id' | 'createdAt'>): Promise<IntegrationAuditEvent>;
  listAudit(workspaceId: string, limit?: number): Promise<IntegrationAuditEvent[]>;
}

const g = globalThis as typeof globalThis & {
  __intConnections?: Map<string, ConnectionMetadata>;
  __intVault?: Map<string, EncryptedVaultRecord>;
  __intGrants?: Map<string, PermissionGrant>;
  __intCursors?: Map<string, SyncCursor>;
  __intHistory?: SyncHistoryRecord[];
  __intRecords?: Map<string, ExternalSourceRecord>;
  __intAudit?: IntegrationAuditEvent[];
};

const REFRESH_SKEW_MS = 2 * 60 * 1000; // Refresh tokens 2 min before expiry

async function resolveFreshAccessToken(
  store: IntegrationsStore,
  workspaceId: string,
  providerId: IntegrationProviderId
): Promise<{ token: string; connection: ConnectionMetadata }> {
  const conn = await store.getConnection(workspaceId, providerId);
  if (!conn || conn.status !== 'connected') {
    throw new Error(`${providerId} is not connected.`);
  }
  const tokens = await store.getDecryptedTokens(conn.id);
  if (!tokens) {
    await store.upsertConnection({
      ...conn,
      status: 'expired',
      healthStatus: 'error',
      lastError: 'Missing vault credentials.',
    });
    throw new Error(`${providerId} credentials are missing or expired. Reconnect the account.`);
  }

  const needsRefresh =
    tokens.expiresAtMs !== null && tokens.expiresAtMs - REFRESH_SKEW_MS <= Date.now();
  if (!needsRefresh) {
    return { token: tokens.accessToken, connection: conn };
  }

  if (!tokens.refreshToken) {
    await store.upsertConnection({
      ...conn,
      status: 'expired',
      healthStatus: 'error',
      lastError: 'Access token expired and no refresh token available.',
    });
    throw new Error(`${providerId} access token expired. Reconnect the account.`);
  }

  if (providerId === 'google_calendar') {
    const refreshed = await refreshGoogleCalendarToken(tokens.refreshToken);
    // Preserve existing refresh token if upstream omits it on rotation
    const nextTokens: OAuthTokenSet = {
      ...refreshed,
      refreshToken: refreshed.refreshToken ?? tokens.refreshToken,
    };
    await store.saveEncryptedTokens(conn.id, workspaceId, nextTokens);
    const updated = await store.upsertConnection({
      ...conn,
      healthStatus: 'healthy',
      lastError: null,
    });
    return { token: nextTokens.accessToken, connection: updated };
  }

  throw new Error(`Token refresh not yet implemented for ${providerId}.`);
}

export class InMemoryIntegrationsStore implements IntegrationsStore {
  readonly persistenceMode = 'memory' as const;
  private connections = (g.__intConnections ??= new Map());
  private vault = (g.__intVault ??= new Map());
  private grants = (g.__intGrants ??= new Map());
  private cursors = (g.__intCursors ??= new Map());
  private history = (g.__intHistory ??= []);
  private records = (g.__intRecords ??= new Map());
  private audit = (g.__intAudit ??= []);

  private connKey(ws: string, provider: string) {
    return `${ws}:${provider}`;
  }

  async listConnections(workspaceId: string): Promise<ConnectionMetadata[]> {
    return Array.from(this.connections.values()).filter((c) => c.workspaceId === workspaceId);
  }

  async getConnection(workspaceId: string, providerId: IntegrationProviderId): Promise<ConnectionMetadata | null> {
    return this.connections.get(this.connKey(workspaceId, providerId)) ?? null;
  }

  async upsertConnection(conn: ConnectionMetadata): Promise<ConnectionMetadata> {
    const next = { ...conn, updatedAt: new Date().toISOString() };
    this.connections.set(this.connKey(conn.workspaceId, conn.providerId), next);
    return next;
  }

  async saveEncryptedTokens(connectionId: string, workspaceId: string, tokens: OAuthTokenSet): Promise<void> {
    const encrypted = encryptTokenSet(tokens.accessToken, tokens.refreshToken);
    this.vault.set(connectionId, {
      connectionId,
      workspaceId,
      accessTokenEnc: encrypted.accessTokenEnc,
      refreshTokenEnc: encrypted.refreshTokenEnc,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      keyVersion: encrypted.keyVersion,
      tokenExpiresAtMs: tokens.expiresAtMs,
      rotatedAt: new Date().toISOString(),
    });
  }

  async getDecryptedTokens(connectionId: string) {
    const entry = this.vault.get(connectionId);
    if (!entry) return null;
    const { accessToken, refreshToken } = decryptTokenSet({
      accessTokenEnc: entry.accessTokenEnc,
      refreshTokenEnc: entry.refreshTokenEnc,
      iv: entry.iv,
      authTag: entry.authTag,
      keyVersion: entry.keyVersion,
    });
    return { accessToken, refreshToken, expiresAtMs: entry.tokenExpiresAtMs };
  }

  async deleteVaultEntry(connectionId: string): Promise<void> {
    this.vault.delete(connectionId);
  }

  async getFreshAccessToken(workspaceId: string, providerId: IntegrationProviderId) {
    return resolveFreshAccessToken(this, workspaceId, providerId);
  }

  async listPermissionGrants(connectionId: string): Promise<PermissionGrant[]> {
    return Array.from(this.grants.values()).filter((gItem) => gItem.connectionId === connectionId);
  }

  async upsertPermissionGrant(grant: PermissionGrant): Promise<PermissionGrant> {
    const next = { ...grant, updatedAt: new Date().toISOString() };
    this.grants.set(`${grant.connectionId}:${grant.capability}`, next);
    return next;
  }

  async getSyncCursor(connectionId: string, resourceKey: string): Promise<SyncCursor | null> {
    return this.cursors.get(`${connectionId}:${resourceKey}`) ?? null;
  }

  async upsertSyncCursor(cursor: SyncCursor): Promise<SyncCursor> {
    this.cursors.set(`${cursor.connectionId}:${cursor.resourceKey}`, { ...cursor });
    return cursor;
  }

  async recordSyncHistory(entry: Omit<SyncHistoryRecord, 'id'>): Promise<SyncHistoryRecord> {
    const rec: SyncHistoryRecord = { ...entry, id: crypto.randomUUID() };
    this.history.unshift(rec);
    if (this.history.length > 200) this.history.length = 200;
    return rec;
  }

  async listSyncHistory(workspaceId: string, limit = 30): Promise<SyncHistoryRecord[]> {
    return this.history.filter((h) => h.workspaceId === workspaceId).slice(0, limit);
  }

  async upsertExternalRecords(records: ExternalSourceRecord[]): Promise<void> {
    for (const rec of records) {
      this.records.set(`${rec.connectionId}:${rec.externalId}`, rec);
    }
  }

  async deleteExternalRecords(connectionId: string, externalIds: string[]): Promise<void> {
    for (const extId of externalIds) {
      this.records.delete(`${connectionId}:${extId}`);
    }
  }

  async listExternalRecords(
    workspaceId: string,
    opts?: { providerId?: IntegrationProviderId; limit?: number }
  ): Promise<ExternalSourceRecord[]> {
    const nowMs = Date.now();
    return Array.from(this.records.values())
      .filter((r) => r.workspaceId === workspaceId)
      .filter((r) => !opts?.providerId || r.providerId === opts.providerId)
      .filter((r) => !r.retentionExpiresAt || Date.parse(r.retentionExpiresAt) > nowMs)
      .sort((a, b) => (b.occurredAt ?? b.fetchedAt).localeCompare(a.occurredAt ?? a.fetchedAt))
      .slice(0, opts?.limit ?? 50);
  }

  async clearExternalRecordsForConnection(connectionId: string): Promise<void> {
    for (const [k, rec] of this.records.entries()) {
      if (rec.connectionId === connectionId) this.records.delete(k);
    }
  }

  async updateExternalRecordsRetention(
    connectionId: string,
    retentionDays: number
  ): Promise<{ updatedCount: number; purgedCount: number }> {
    const nowMs = Date.now();
    const daysMs = Math.max(1, retentionDays) * 24 * 60 * 60 * 1000;
    let updatedCount = 0;
    let purgedCount = 0;

    for (const [k, rec] of this.records.entries()) {
      if (rec.connectionId !== connectionId) continue;
      const baseMs = Date.parse(rec.fetchedAt) || nowMs;
      const nextExpiresMs = baseMs + daysMs;
      if (nextExpiresMs <= nowMs) {
        this.records.delete(k);
        purgedCount += 1;
      } else {
        this.records.set(k, {
          ...rec,
          retentionExpiresAt: new Date(nextExpiresMs).toISOString(),
        });
        updatedCount += 1;
      }
    }
    return { updatedCount, purgedCount };
  }

  async purgeExpiredExternalRecords(workspaceId?: string): Promise<number> {
    const nowMs = Date.now();
    let purged = 0;
    for (const [k, rec] of this.records.entries()) {
      if (workspaceId && rec.workspaceId !== workspaceId) continue;
      if (rec.retentionExpiresAt && Date.parse(rec.retentionExpiresAt) <= nowMs) {
        this.records.delete(k);
        purged += 1;
      }
    }
    return purged;
  }

  async logAudit(event: Omit<IntegrationAuditEvent, 'id' | 'createdAt'>): Promise<IntegrationAuditEvent> {
    const rec: IntegrationAuditEvent = {
      ...event,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.audit.unshift(rec);
    if (this.audit.length > 300) this.audit.length = 300;
    return rec;
  }

  async listAudit(workspaceId: string, limit = 50): Promise<IntegrationAuditEvent[]> {
    return this.audit.filter((a) => a.workspaceId === workspaceId).slice(0, limit);
  }
}

export class SupabaseIntegrationsStore implements IntegrationsStore {
  readonly persistenceMode = 'supabase' as const;
  private readonly client: SupabaseClient;

  constructor(client: SupabaseClient) {
    this.client = client;
  }

  private mapConnection(r: Record<string, unknown>): ConnectionMetadata {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      providerId: String(r.provider_id) as IntegrationProviderId,
      status: r.status as ConnectionMetadata['status'],
      externalAccountId: typeof r.external_account_id === 'string' ? r.external_account_id : null,
      externalAccountLabel: typeof r.external_account_label === 'string' ? r.external_account_label : null,
      grantedScopes: Array.isArray(r.granted_scopes) ? (r.granted_scopes as string[]) : [],
      readEnabled: Boolean(r.read_enabled),
      writeEnabled: Boolean(r.write_enabled),
      syncEnabled: Boolean(r.sync_enabled),
      retentionDays: Number(r.retention_days ?? 90),
      healthStatus: (r.health_status as ConnectionMetadata['healthStatus']) ?? 'unknown',
      lastSyncAt: typeof r.last_sync_at === 'string' ? r.last_sync_at : null,
      lastSyncStatus: typeof r.last_sync_status === 'string' ? r.last_sync_status : null,
      lastError: typeof r.last_error === 'string' ? r.last_error : null,
      connectedBy: typeof r.connected_by === 'string' ? r.connected_by : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  async listConnections(workspaceId: string): Promise<ConnectionMetadata[]> {
    const { data, error } = await this.client
      .schema('integrations')
      .from('connections')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: true });
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to list integration connections from Supabase: ${error.message}`);
    }
    return (Array.isArray(data) ? data : []).map((raw) => this.mapConnection(raw as Record<string, unknown>));
  }

  async getConnection(workspaceId: string, providerId: IntegrationProviderId): Promise<ConnectionMetadata | null> {
    const { data, error } = await this.client
      .schema('integrations')
      .from('connections')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('provider_id', providerId)
      .limit(1);
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to load integration connection from Supabase: ${error.message}`);
    }
    const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
    return row ? this.mapConnection(row) : null;
  }

  async upsertConnection(conn: ConnectionMetadata): Promise<ConnectionMetadata> {
    const { data, error } = await this.client
      .schema('integrations')
      .from('connections')
      .upsert(
        {
          id: conn.id,
          workspace_id: conn.workspaceId,
          provider_id: conn.providerId,
          status: conn.status,
          external_account_id: conn.externalAccountId,
          external_account_label: conn.externalAccountLabel,
          granted_scopes: conn.grantedScopes,
          read_enabled: conn.readEnabled,
          write_enabled: conn.writeEnabled,
          sync_enabled: conn.syncEnabled,
          retention_days: conn.retentionDays,
          health_status: conn.healthStatus,
          last_sync_at: conn.lastSyncAt,
          last_sync_status: conn.lastSyncStatus,
          last_error: conn.lastError,
          connected_by: conn.connectedBy,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'workspace_id,provider_id' }
      )
      .select('*')
      .limit(1);
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to upsert integration connection in Supabase: ${error.message}`);
    }
    const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
    if (!row) {
      throw new IntegrationsPersistenceError('Supabase did not return the upserted integration connection.');
    }
    return this.mapConnection(row);
  }

  async saveEncryptedTokens(connectionId: string, workspaceId: string, tokens: OAuthTokenSet): Promise<void> {
    const encrypted = encryptTokenSet(tokens.accessToken, tokens.refreshToken);
    const { error } = await this.client
      .schema('integrations')
      .from('credential_vault')
      .upsert(
        {
          connection_id: connectionId,
          workspace_id: workspaceId,
          access_token_enc: encrypted.accessTokenEnc,
          refresh_token_enc: encrypted.refreshTokenEnc,
          encryption_iv: encrypted.iv,
          encryption_tag: encrypted.authTag,
          key_version: encrypted.keyVersion,
          token_expires_at: tokens.expiresAtMs ? new Date(tokens.expiresAtMs).toISOString() : null,
          rotated_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'connection_id' }
      );
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to persist encrypted credentials in Supabase vault: ${error.message}`);
    }
  }

  async getDecryptedTokens(connectionId: string) {
    const { data, error } = await this.client
      .schema('integrations')
      .from('credential_vault')
      .select('*')
      .eq('connection_id', connectionId)
      .limit(1);
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to read encrypted credentials from Supabase vault: ${error.message}`);
    }
    const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
    if (!row) return null;

    const { accessToken, refreshToken } = decryptTokenSet({
      accessTokenEnc: String(row.access_token_enc),
      refreshTokenEnc: typeof row.refresh_token_enc === 'string' ? row.refresh_token_enc : null,
      iv: String(row.encryption_iv),
      authTag: String(row.encryption_tag),
      keyVersion: Number(row.key_version ?? 1),
    });
    const expiresAtMs =
      typeof row.token_expires_at === 'string' ? Date.parse(row.token_expires_at) : null;
    return {
      accessToken,
      refreshToken,
      expiresAtMs: expiresAtMs !== null && Number.isFinite(expiresAtMs) ? expiresAtMs : null,
    };
  }

  async deleteVaultEntry(connectionId: string): Promise<void> {
    const { error } = await this.client
      .schema('integrations')
      .from('credential_vault')
      .delete()
      .eq('connection_id', connectionId);
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to delete vault credentials from Supabase: ${error.message}`);
    }
  }

  async getFreshAccessToken(workspaceId: string, providerId: IntegrationProviderId) {
    return resolveFreshAccessToken(this, workspaceId, providerId);
  }

  async listPermissionGrants(connectionId: string): Promise<PermissionGrant[]> {
    const { data, error } = await this.client
      .schema('integrations')
      .from('permission_grants')
      .select('*')
      .eq('connection_id', connectionId);
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to list permission grants from Supabase: ${error.message}`);
    }
    return (Array.isArray(data) ? data : []).map((raw) => {
      const r = raw as Record<string, unknown>;
      return {
        connectionId: String(r.connection_id),
        workspaceId: String(r.workspace_id),
        capability: String(r.capability),
        granted: Boolean(r.granted),
        requiresConfirmation: Boolean(r.requires_confirmation),
        grantedBy: typeof r.granted_by === 'string' ? r.granted_by : null,
        updatedAt: String(r.updated_at),
      };
    });
  }

  async upsertPermissionGrant(grant: PermissionGrant): Promise<PermissionGrant> {
    const updatedAt = new Date().toISOString();
    const { data, error } = await this.client
      .schema('integrations')
      .from('permission_grants')
      .upsert(
        {
          workspace_id: grant.workspaceId,
          connection_id: grant.connectionId,
          capability: grant.capability,
          granted: grant.granted,
          requires_confirmation: grant.requiresConfirmation,
          granted_by: grant.grantedBy,
          updated_at: updatedAt,
        },
        { onConflict: 'connection_id,capability' }
      )
      .select('*')
      .limit(1);
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to persist permission grant in Supabase: ${error.message}`);
    }
    const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
    return row
      ? {
          connectionId: String(row.connection_id),
          workspaceId: String(row.workspace_id),
          capability: String(row.capability),
          granted: Boolean(row.granted),
          requiresConfirmation: Boolean(row.requires_confirmation),
          grantedBy: typeof row.granted_by === 'string' ? row.granted_by : null,
          updatedAt: String(row.updated_at),
        }
      : { ...grant, updatedAt };
  }

  async getSyncCursor(connectionId: string, resourceKey: string): Promise<SyncCursor | null> {
    const { data, error } = await this.client
      .schema('integrations')
      .from('sync_cursors')
      .select('*')
      .eq('connection_id', connectionId)
      .eq('resource_key', resourceKey)
      .limit(1);
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to load sync cursor from Supabase: ${error.message}`);
    }
    const r = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
    if (!r) return null;
    return {
      connectionId: String(r.connection_id),
      workspaceId: String(r.workspace_id),
      resourceKey: String(r.resource_key),
      cursorValue: typeof r.cursor_value === 'string' ? r.cursor_value : null,
      lastSyncedAt: typeof r.last_synced_at === 'string' ? r.last_synced_at : null,
      lastStatus: typeof r.last_status === 'string' ? r.last_status : null,
      retryCount: Number(r.retry_count ?? 0),
      nextRetryAt: typeof r.next_retry_at === 'string' ? r.next_retry_at : null,
    };
  }

  async upsertSyncCursor(cursor: SyncCursor): Promise<SyncCursor> {
    const { error } = await this.client
      .schema('integrations')
      .from('sync_cursors')
      .upsert(
        {
          workspace_id: cursor.workspaceId,
          connection_id: cursor.connectionId,
          resource_key: cursor.resourceKey,
          cursor_value: cursor.cursorValue,
          last_synced_at: cursor.lastSyncedAt,
          last_status: cursor.lastStatus,
          retry_count: cursor.retryCount,
          next_retry_at: cursor.nextRetryAt,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'connection_id,resource_key' }
      );
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to persist sync cursor in Supabase: ${error.message}`);
    }
    return cursor;
  }

  async recordSyncHistory(entry: Omit<SyncHistoryRecord, 'id'>): Promise<SyncHistoryRecord> {
    const { data, error } = await this.client
      .schema('integrations')
      .from('sync_history')
      .insert({
        workspace_id: entry.workspaceId,
        connection_id: entry.connectionId,
        trigger_mode: entry.triggerMode,
        status: entry.status,
        items_fetched: entry.itemsFetched,
        items_upserted: entry.itemsUpserted,
        items_deleted: entry.itemsDeleted,
        conflicts: entry.conflicts,
        error_message: entry.errorMessage,
        started_at: entry.startedAt,
        completed_at: entry.completedAt,
      })
      .select('*')
      .limit(1);
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to record sync history in Supabase: ${error.message}`);
    }
    const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
    if (!row) {
      throw new IntegrationsPersistenceError('Supabase did not return the inserted sync history record.');
    }
    return {
      ...entry,
      id: String(row.id),
      startedAt: String(row.started_at),
      completedAt: typeof row.completed_at === 'string' ? row.completed_at : entry.completedAt,
    };
  }

  async listSyncHistory(workspaceId: string, limit = 30): Promise<SyncHistoryRecord[]> {
    // integrations.sync_history references connection_id (no provider_id column in 0008),
    // so resolve provider_id from workspace connections.
    const [connections, historyRes] = await Promise.all([
      this.listConnections(workspaceId),
      this.client
        .schema('integrations')
        .from('sync_history')
        .select('*')
        .eq('workspace_id', workspaceId)
        .order('started_at', { ascending: false })
        .limit(limit),
    ]);
    if (historyRes.error) {
      throw new IntegrationsPersistenceError(`Failed to list sync history from Supabase: ${historyRes.error.message}`);
    }
    const providerByConn = new Map<string, IntegrationProviderId>(
      connections.map((c) => [c.id, c.providerId])
    );
    return (Array.isArray(historyRes.data) ? historyRes.data : []).map((raw) => {
      const r = raw as Record<string, unknown>;
      const connectionId = String(r.connection_id);
      return {
        id: String(r.id),
        workspaceId: String(r.workspace_id),
        connectionId,
        providerId: providerByConn.get(connectionId) ?? 'google_calendar',
        triggerMode: r.trigger_mode as SyncHistoryRecord['triggerMode'],
        status: r.status as SyncHistoryRecord['status'],
        itemsFetched: Number(r.items_fetched ?? 0),
        itemsUpserted: Number(r.items_upserted ?? 0),
        itemsDeleted: Number(r.items_deleted ?? 0),
        conflicts: Number(r.conflicts ?? 0),
        errorMessage: typeof r.error_message === 'string' ? r.error_message : null,
        startedAt: String(r.started_at),
        completedAt: typeof r.completed_at === 'string' ? r.completed_at : String(r.started_at),
      };
    });
  }

  async upsertExternalRecords(records: ExternalSourceRecord[]): Promise<void> {
    if (records.length === 0) return;
    const rows = records.map((rec) => ({
      id: rec.id,
      workspace_id: rec.workspaceId,
      connection_id: rec.connectionId,
      provider_id: rec.providerId,
      external_id: rec.externalId,
      record_type: rec.recordType,
      title: rec.title,
      snippet: rec.snippet,
      source_url: rec.sourceUrl,
      occurred_at: rec.occurredAt,
      ended_at: rec.endedAt,
      source_updated_at: rec.sourceUpdatedAt,
      metadata: rec.metadata,
      retention_expires_at: rec.retentionExpiresAt,
      fetched_at: rec.fetchedAt,
    }));
    const { error } = await this.client
      .schema('integrations')
      .from('external_records')
      .upsert(rows, { onConflict: 'connection_id,external_id' });
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to upsert external records in Supabase: ${error.message}`);
    }
  }

  async deleteExternalRecords(connectionId: string, externalIds: string[]): Promise<void> {
    if (externalIds.length === 0) return;
    const { error } = await this.client
      .schema('integrations')
      .from('external_records')
      .delete()
      .eq('connection_id', connectionId)
      .in('external_id', externalIds);
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to delete external records from Supabase: ${error.message}`);
    }
  }

  async listExternalRecords(
    workspaceId: string,
    opts?: { providerId?: IntegrationProviderId; limit?: number }
  ): Promise<ExternalSourceRecord[]> {
    let query = this.client
      .schema('integrations')
      .from('external_records')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('occurred_at', { ascending: false })
      .limit(opts?.limit ?? 50);
    if (opts?.providerId) {
      query = query.eq('provider_id', opts.providerId);
    }
    const { data, error } = await query;
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to list external records from Supabase: ${error.message}`);
    }
    const nowMs = Date.now();
    return (Array.isArray(data) ? data : [])
      .map((raw): ExternalSourceRecord => {
        const r = raw as Record<string, unknown>;
        return {
          id: String(r.id),
          workspaceId: String(r.workspace_id),
          connectionId: String(r.connection_id),
          providerId: String(r.provider_id) as IntegrationProviderId,
          externalId: String(r.external_id),
          recordType: String(r.record_type),
          title: String(r.title),
          snippet: String(r.snippet ?? ''),
          sourceUrl: String(r.source_url ?? ''),
          occurredAt: typeof r.occurred_at === 'string' ? r.occurred_at : null,
          endedAt: typeof r.ended_at === 'string' ? r.ended_at : null,
          sourceUpdatedAt: typeof r.source_updated_at === 'string' ? r.source_updated_at : null,
          metadata: (r.metadata as Record<string, unknown>) ?? {},
          retentionExpiresAt: typeof r.retention_expires_at === 'string' ? r.retention_expires_at : null,
          fetchedAt: String(r.fetched_at),
        };
      })
      .filter((r) => !r.retentionExpiresAt || Date.parse(r.retentionExpiresAt) > nowMs);
  }

  async clearExternalRecordsForConnection(connectionId: string): Promise<void> {
    const { error } = await this.client
      .schema('integrations')
      .from('external_records')
      .delete()
      .eq('connection_id', connectionId);
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to purge external records from Supabase: ${error.message}`);
    }
  }

  async updateExternalRecordsRetention(
    connectionId: string,
    retentionDays: number
  ): Promise<{ updatedCount: number; purgedCount: number }> {
    const { data, error } = await this.client
      .schema('integrations')
      .from('external_records')
      .select('id, fetched_at')
      .eq('connection_id', connectionId);
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to inspect external records for retention update: ${error.message}`);
    }
    const rows = Array.isArray(data) ? (data as Array<{ id: string; fetched_at: string }>) : [];
    if (rows.length === 0) return { updatedCount: 0, purgedCount: 0 };

    const nowMs = Date.now();
    const daysMs = Math.max(1, retentionDays) * 24 * 60 * 60 * 1000;
    const expiredIds: string[] = [];
    const updates: Array<{ id: string; retentionExpiresAt: string }> = [];

    for (const row of rows) {
      const baseMs = Date.parse(row.fetched_at) || nowMs;
      const nextExpiresMs = baseMs + daysMs;
      if (nextExpiresMs <= nowMs) {
        expiredIds.push(row.id);
      } else {
        updates.push({ id: row.id, retentionExpiresAt: new Date(nextExpiresMs).toISOString() });
      }
    }

    if (expiredIds.length > 0) {
      const { error: delErr } = await this.client
        .schema('integrations')
        .from('external_records')
        .delete()
        .eq('connection_id', connectionId)
        .in('id', expiredIds);
      if (delErr) {
        throw new IntegrationsPersistenceError(`Failed to delete expired external records: ${delErr.message}`);
      }
    }

    for (const item of updates) {
      const { error: updErr } = await this.client
        .schema('integrations')
        .from('external_records')
        .update({ retention_expires_at: item.retentionExpiresAt })
        .eq('id', item.id)
        .eq('connection_id', connectionId);
      if (updErr) {
        throw new IntegrationsPersistenceError(`Failed to update record retention window: ${updErr.message}`);
      }
    }

    return { updatedCount: updates.length, purgedCount: expiredIds.length };
  }

  async purgeExpiredExternalRecords(workspaceId?: string): Promise<number> {
    const nowIso = new Date().toISOString();
    let query = this.client
      .schema('integrations')
      .from('external_records')
      .delete()
      .lte('retention_expires_at', nowIso);
    if (workspaceId) {
      query = query.eq('workspace_id', workspaceId);
    }
    const { data, error } = await query.select('id');
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to purge expired external records: ${error.message}`);
    }
    return Array.isArray(data) ? data.length : 0;
  }

  async logAudit(event: Omit<IntegrationAuditEvent, 'id' | 'createdAt'>): Promise<IntegrationAuditEvent> {
    const { data, error } = await this.client
      .schema('integrations')
      .from('audit_events')
      .insert({
        workspace_id: event.workspaceId,
        connection_id: event.connectionId,
        provider_id: event.providerId,
        actor_user_id: event.actorUserId,
        action: event.action,
        summary: event.summary,
      })
      .select('*')
      .limit(1);
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to persist integration audit event in Supabase: ${error.message}`);
    }
    const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
    if (!row) {
      throw new IntegrationsPersistenceError('Supabase did not return the inserted integration audit event.');
    }
    return {
      ...event,
      id: String(row.id),
      createdAt: String(row.created_at),
    };
  }

  async listAudit(workspaceId: string, limit = 50): Promise<IntegrationAuditEvent[]> {
    const { data, error } = await this.client
      .schema('integrations')
      .from('audit_events')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) {
      throw new IntegrationsPersistenceError(`Failed to list integration audit events from Supabase: ${error.message}`);
    }
    return (Array.isArray(data) ? data : []).map((raw) => {
      const r = raw as Record<string, unknown>;
      return {
        id: String(r.id),
        workspaceId: String(r.workspace_id),
        connectionId: typeof r.connection_id === 'string' ? r.connection_id : null,
        providerId: String(r.provider_id),
        actorUserId: typeof r.actor_user_id === 'string' ? r.actor_user_id : null,
        action: String(r.action),
        summary: String(r.summary),
        createdAt: String(r.created_at),
      };
    });
  }
}

let cachedStore: IntegrationsStore | null = null;

export function getIntegrationsStore(): IntegrationsStore {
  if (cachedStore) return cachedStore;

  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const isProd = process.env.NODE_ENV === 'production';

  if (url && serviceKey) {
    const client = createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    cachedStore = new SupabaseIntegrationsStore(client);
    return cachedStore;
  }

  if (isProd) {
    throw new IntegrationsPersistenceError(
      'Supabase integrations persistence is required in production. Configure SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.'
    );
  }

  cachedStore = new InMemoryIntegrationsStore();
  return cachedStore;
}

export function resetIntegrationsStoreForTests(): void {
  cachedStore = null;
}
