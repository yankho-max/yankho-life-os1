import crypto from 'node:crypto';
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
    const conn = await this.getConnection(workspaceId, providerId);
    if (!conn || conn.status !== 'connected') {
      throw new Error(`${providerId} is not connected.`);
    }
    const tokens = await this.getDecryptedTokens(conn.id);
    if (!tokens) {
      await this.upsertConnection({ ...conn, status: 'expired', healthStatus: 'error', lastError: 'Missing vault credentials.' });
      throw new Error(`${providerId} credentials are missing or expired. Reconnect the account.`);
    }

    const needsRefresh =
      tokens.expiresAtMs !== null && tokens.expiresAtMs - REFRESH_SKEW_MS <= Date.now();
    if (!needsRefresh) {
      return { token: tokens.accessToken, connection: conn };
    }

    if (!tokens.refreshToken) {
      await this.upsertConnection({ ...conn, status: 'expired', healthStatus: 'error', lastError: 'Access token expired and no refresh token available.' });
      throw new Error(`${providerId} access token expired. Reconnect the account.`);
    }

    if (providerId === 'google_calendar') {
      const refreshed = await refreshGoogleCalendarToken(tokens.refreshToken);
      await this.saveEncryptedTokens(conn.id, workspaceId, refreshed);
      const updated = await this.upsertConnection({
        ...conn,
        healthStatus: 'healthy',
        lastError: null,
      });
      return { token: refreshed.accessToken, connection: updated };
    }

    throw new Error(`Token refresh not yet implemented for ${providerId}.`);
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

let cachedStore: IntegrationsStore | null = null;

export function getIntegrationsStore(): IntegrationsStore {
  if (!cachedStore) {
    cachedStore = new InMemoryIntegrationsStore();
  }
  return cachedStore;
}
