export type IntegrationProviderId =
  | 'google_calendar'
  | 'gmail'
  | 'google_drive'
  | 'google_contacts'
  | 'microsoft_outlook'
  | 'github';

export interface ProviderDefinition {
  id: IntegrationProviderId;
  displayName: string;
  vendor: string;
  category: string;
  description: string;
  authType: 'oauth2_pkce' | 'oauth2_code';
  readScopes: string[];
  writeScopes: string[];
  readCapability: string;
  writeCapability: string;
  implementationStatus: 'implemented' | 'planned';
  webhookSupported: boolean;
  clientIdEnvVar: string;
  clientSecretEnvVar: string;
  docsUrl: string;
}

export interface OAuthTokenSet {
  accessToken: string;
  refreshToken: string | null;
  expiresAtMs: number | null;
  grantedScopes: string[];
  tokenType: string;
}

export interface ConnectionMetadata {
  id: string;
  workspaceId: string;
  providerId: IntegrationProviderId;
  status: 'disconnected' | 'connected' | 'error' | 'expired' | 'revoked';
  externalAccountId: string | null;
  externalAccountLabel: string | null;
  grantedScopes: string[];
  readEnabled: boolean;
  writeEnabled: boolean;
  syncEnabled: boolean;
  retentionDays: number;
  healthStatus: 'unknown' | 'healthy' | 'degraded' | 'error';
  lastSyncAt: string | null;
  lastSyncStatus: string | null;
  lastError: string | null;
  connectedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PermissionGrant {
  connectionId: string;
  workspaceId: string;
  capability: string;
  granted: boolean;
  requiresConfirmation: boolean;
  grantedBy: string | null;
  updatedAt: string;
}

export interface SyncCursor {
  connectionId: string;
  workspaceId: string;
  resourceKey: string;
  cursorValue: string | null;
  lastSyncedAt: string | null;
  lastStatus: string | null;
  retryCount: number;
  nextRetryAt: string | null;
}

export interface SyncHistoryRecord {
  id: string;
  workspaceId: string;
  connectionId: string;
  providerId: IntegrationProviderId;
  triggerMode: 'manual' | 'background' | 'webhook';
  status: 'succeeded' | 'partial' | 'failed';
  itemsFetched: number;
  itemsUpserted: number;
  itemsDeleted: number;
  conflicts: number;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string;
}

export interface ExternalSourceRecord {
  id: string;
  workspaceId: string;
  connectionId: string;
  providerId: IntegrationProviderId;
  externalId: string;
  recordType: string;
  title: string;
  snippet: string;
  sourceUrl: string;
  occurredAt: string | null;
  endedAt: string | null;
  sourceUpdatedAt: string | null;
  metadata: Record<string, unknown>;
  retentionExpiresAt: string | null;
  fetchedAt: string;
}

export interface IntegrationAuditEvent {
  id: string;
  workspaceId: string;
  connectionId: string | null;
  providerId: string;
  actorUserId: string | null;
  action: string;
  summary: string;
  createdAt: string;
}

export interface EncryptedVaultRecord {
  connectionId: string;
  workspaceId: string;
  accessTokenEnc: string;
  refreshTokenEnc: string | null;
  iv: string;
  authTag: string;
  keyVersion: number;
  tokenExpiresAtMs: number | null;
  rotatedAt: string;
}
