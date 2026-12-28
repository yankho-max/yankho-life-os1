import type { IntegrationProviderId, ProviderDefinition } from './types.ts';

export const PROVIDER_REGISTRY: ProviderDefinition[] = [
  {
    id: 'google_calendar',
    displayName: 'Google Calendar',
    vendor: 'Google',
    category: 'Scheduling',
    description: 'Read upcoming events and deadlines into James context; optionally create events with explicit confirmation.',
    authType: 'oauth2_pkce',
    readScopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
    writeScopes: ['https://www.googleapis.com/auth/calendar.events'],
    readCapability: 'calendar.read',
    writeCapability: 'calendar.write',
    implementationStatus: 'implemented',
    webhookSupported: true,
    clientIdEnvVar: 'GOOGLE_OAUTH_CLIENT_ID',
    clientSecretEnvVar: 'GOOGLE_OAUTH_CLIENT_SECRET',
    docsUrl: 'https://developers.google.com/calendar/api/guides/overview',
  },
  {
    id: 'gmail',
    displayName: 'Gmail',
    vendor: 'Google',
    category: 'Email',
    description: 'Selective read-only triage for relevant threads. Sending email always requires separate write scope and explicit confirmation.',
    authType: 'oauth2_pkce',
    readScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    writeScopes: ['https://www.googleapis.com/auth/gmail.send'],
    readCapability: 'gmail.read',
    writeCapability: 'gmail.send',
    implementationStatus: 'planned',
    webhookSupported: true,
    clientIdEnvVar: 'GOOGLE_OAUTH_CLIENT_ID',
    clientSecretEnvVar: 'GOOGLE_OAUTH_CLIENT_SECRET',
    docsUrl: 'https://developers.google.com/gmail/api/guides',
  },
  {
    id: 'google_drive',
    displayName: 'Google Drive',
    vendor: 'Google',
    category: 'Documents',
    description: 'Search and retrieve metadata for selected study and project documents without copying your entire Drive.',
    authType: 'oauth2_pkce',
    readScopes: ['https://www.googleapis.com/auth/drive.metadata.readonly'],
    writeScopes: ['https://www.googleapis.com/auth/drive.file'],
    readCapability: 'drive.read',
    writeCapability: 'drive.write',
    implementationStatus: 'planned',
    webhookSupported: true,
    clientIdEnvVar: 'GOOGLE_OAUTH_CLIENT_ID',
    clientSecretEnvVar: 'GOOGLE_OAUTH_CLIENT_SECRET',
    docsUrl: 'https://developers.google.com/drive/api/guides/about-sdk',
  },
  {
    id: 'google_contacts',
    displayName: 'Google Contacts',
    vendor: 'Google',
    category: 'People',
    description: 'Sync contact context selectively into Relationships with read-only access separated from editing.',
    authType: 'oauth2_pkce',
    readScopes: ['https://www.googleapis.com/auth/contacts.readonly'],
    writeScopes: ['https://www.googleapis.com/auth/contacts'],
    readCapability: 'contacts.read',
    writeCapability: 'contacts.write',
    implementationStatus: 'planned',
    webhookSupported: false,
    clientIdEnvVar: 'GOOGLE_OAUTH_CLIENT_ID',
    clientSecretEnvVar: 'GOOGLE_OAUTH_CLIENT_SECRET',
    docsUrl: 'https://developers.google.com/people',
  },
  {
    id: 'microsoft_outlook',
    displayName: 'Microsoft Outlook & Calendar',
    vendor: 'Microsoft',
    category: 'Email & Scheduling',
    description: 'Microsoft Graph connector for work/university calendars and messages with separate read and send grants.',
    authType: 'oauth2_pkce',
    readScopes: ['Calendars.Read', 'Mail.Read', 'offline_access'],
    writeScopes: ['Calendars.ReadWrite', 'Mail.Send'],
    readCapability: 'outlook.read',
    writeCapability: 'outlook.write',
    implementationStatus: 'planned',
    webhookSupported: true,
    clientIdEnvVar: 'MICROSOFT_CLIENT_ID',
    clientSecretEnvVar: 'MICROSOFT_CLIENT_SECRET',
    docsUrl: 'https://learn.microsoft.com/en-us/graph/overview',
  },
  {
    id: 'github',
    displayName: 'GitHub',
    vendor: 'GitHub',
    category: 'Engineering',
    description: 'Connect repository milestones, issues, and commit activity for Projects and engineering progress tracking.',
    authType: 'oauth2_code',
    readScopes: ['read:user', 'repo:status'],
    writeScopes: ['repo'],
    readCapability: 'github.read',
    writeCapability: 'github.write',
    implementationStatus: 'planned',
    webhookSupported: true,
    clientIdEnvVar: 'GITHUB_CLIENT_ID',
    clientSecretEnvVar: 'GITHUB_CLIENT_SECRET',
    docsUrl: 'https://docs.github.com/en/apps/oauth-apps',
  },
];

export function getProviderDefinition(id: string): ProviderDefinition | undefined {
  return PROVIDER_REGISTRY.find((p) => p.id === id);
}

export function isProviderConfigured(id: IntegrationProviderId): boolean {
  const def = getProviderDefinition(id);
  if (!def) return false;
  return Boolean(
    (process.env[def.clientIdEnvVar] || '').trim() &&
      (process.env[def.clientSecretEnvVar] || '').trim()
  );
}

export function hasWriteScope(grantedScopes: string[], providerId: IntegrationProviderId): boolean {
  const def = getProviderDefinition(providerId);
  if (!def) return false;
  return def.writeScopes.every((scope) => grantedScopes.includes(scope));
}

export function hasReadScope(grantedScopes: string[], providerId: IntegrationProviderId): boolean {
  const def = getProviderDefinition(providerId);
  if (!def) return false;
  return (
    def.readScopes.some((scope) => grantedScopes.includes(scope)) ||
    hasWriteScope(grantedScopes, providerId)
  );
}
