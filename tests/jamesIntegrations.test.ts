import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiApp } from '../server.ts';
import { issueConfirmationToken, resolveConfirmationToken } from '../server/ai/confirmations.ts';
import { decryptTokenSet, encryptTokenSet } from '../server/integrations/crypto.ts';
import { consumeOAuthState, createOAuthState, generatePkcePair } from '../server/integrations/oauth.ts';
import { hasReadScope, hasWriteScope, PROVIDER_REGISTRY } from '../server/integrations/registry.ts';
import { InMemoryIntegrationsStore } from '../server/integrations/vault.ts';
import { isToolAllowedForAgent, routeSpecialist } from '../server/james/agentRegistry.ts';
import { buildUnifiedContext } from '../server/james/contextEngine.ts';
import { executeApprovedToolCall } from '../server/james/executor.ts';
import { InMemoryJamesStore } from '../server/james/store.ts';
import type { RequestAuthenticator } from '../server/security/auth.ts';

const WS = '22222222-2222-4222-8222-222222222222';
const OWNER = '11111111-1111-4111-8111-111111111111';
const MEMBER = '33333333-3333-4333-8333-333333333333';

describe('AES-256-GCM token encryption', () => {
  it('round-trips access and refresh tokens without exposing plaintext', () => {
    const encrypted = encryptTokenSet('ya29.secret-access-token', '1//secret-refresh-token');
    expect(encrypted.accessTokenEnc).not.toContain('secret-access-token');
    expect(encrypted.refreshTokenEnc).not.toContain('secret-refresh-token');
    const refreshParts = (encrypted.refreshTokenEnc ?? '').split('.');
    expect(refreshParts).toHaveLength(3);
    expect(refreshParts[0]).not.toBe(encrypted.iv);

    const decrypted = decryptTokenSet(encrypted);
    expect(decrypted.accessToken).toBe('ya29.secret-access-token');
    expect(decrypted.refreshToken).toBe('1//secret-refresh-token');
  });

  it('rejects tampered ciphertext or authentication tag', () => {
    const encrypted = encryptTokenSet('ya29.token', null);
    const badTag = Buffer.from(encrypted.authTag, 'base64');
    badTag[0] ^= 0xff;
    expect(() =>
      decryptTokenSet({ ...encrypted, authTag: badTag.toString('base64') })
    ).toThrow();
  });
});

describe('OAuth 2.0 + PKCE state & CSRF protections', () => {
  it('generates valid S256 PKCE verifier/challenge pairs', () => {
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const expected = crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
    expect(codeChallenge).toBe(expected);
  });

  it('enforces single-use state, nonce cookie binding, and expiration', () => {
    const now = Date.now();
    const created = createOAuthState({
      providerId: 'google_calendar',
      workspaceId: WS,
      userId: OWNER,
      includeWriteScope: false,
      nowMs: now,
    });

    // Wrong cookie nonce fails and invalidates state (single-use)
    expect(consumeOAuthState(created.state, 'wrong-nonce', now)).toBeNull();
    expect(consumeOAuthState(created.state, created.nonce, now)).toBeNull();

    // Valid consumption works exactly once
    const fresh = createOAuthState({
      providerId: 'google_calendar',
      workspaceId: WS,
      userId: OWNER,
      includeWriteScope: false,
      nowMs: now,
    });
    const consumed = consumeOAuthState(fresh.state, fresh.nonce, now + 1000);
    expect(consumed?.workspaceId).toBe(WS);
    expect(consumed?.includeWriteScope).toBe(false);
    // Replay rejected
    expect(consumeOAuthState(fresh.state, fresh.nonce, now + 2000)).toBeNull();

    // Expired state rejected
    const expired = createOAuthState({
      providerId: 'google_calendar',
      workspaceId: WS,
      userId: OWNER,
      includeWriteScope: false,
      nowMs: now,
    });
    expect(consumeOAuthState(expired.state, expired.nonce, now + 11 * 60 * 1000)).toBeNull();
  });
});

describe('Integration permissions & least privilege', () => {
  it('registers all 6 providers with Google Calendar implemented and others honestly marked planned', () => {
    const ids = PROVIDER_REGISTRY.map((p) => p.id);
    expect(ids).toEqual([
      'google_calendar',
      'gmail',
      'google_drive',
      'google_contacts',
      'microsoft_outlook',
      'github',
    ]);
    const gcal = PROVIDER_REGISTRY.find((p) => p.id === 'google_calendar')!;
    expect(gcal.implementationStatus).toBe('implemented');
    for (const p of PROVIDER_REGISTRY.filter((x) => x.id !== 'google_calendar')) {
      expect(p.implementationStatus).toBe('planned');
    }
  });

  it('never treats read-only scope as write permission', () => {
    const readOnly = ['https://www.googleapis.com/auth/calendar.events.readonly'];
    expect(hasReadScope(readOnly, 'google_calendar')).toBe(true);
    expect(hasWriteScope(readOnly, 'google_calendar')).toBe(false);

    const writeGranted = ['https://www.googleapis.com/auth/calendar.events'];
    expect(hasWriteScope(writeGranted, 'google_calendar')).toBe(true);
  });

  it('blocks create_calendar_event when write scope or write toggle is absent', async () => {
    const jamesRepo = new InMemoryJamesStore();
    const intStore = new InMemoryIntegrationsStore();

    await intStore.upsertConnection({
      id: crypto.randomUUID(),
      workspaceId: WS,
      providerId: 'google_calendar',
      status: 'connected',
      externalAccountId: 'cal-1',
      externalAccountLabel: 'primary@example.com',
      grantedScopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
      readEnabled: true,
      writeEnabled: false,
      syncEnabled: true,
      retentionDays: 90,
      healthStatus: 'healthy',
      lastSyncAt: null,
      lastSyncStatus: null,
      lastError: null,
      connectedBy: OWNER,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const issued = await issueConfirmationToken(
      {
        userId: OWNER,
        workspaceId: WS,
        toolName: 'create_calendar_event',
        arguments: {
          summary: 'Team Sync',
          startIso: '2026-12-30T10:00:00Z',
          endIso: '2026-12-30T10:30:00Z',
        },
        sensitivity: 'sensitive',
      },
      jamesRepo
    );
    const resolved = await resolveConfirmationToken(
      {
        confirmationId: issued.confirmationId,
        signature: issued.signature,
        userId: OWNER,
        workspaceId: WS,
        role: 'owner',
        decision: 'approve',
      },
      jamesRepo
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    const outcome = await executeApprovedToolCall({
      record: resolved.record,
      jamesRepo,
      integrationsStore: intStore,
    });
    expect(outcome.executed).toBe(false);
    expect(outcome.executionStatus).toBe('failed');
    expect(outcome.error).toMatch(/Write permission/i);
  });
});

describe('James Core memory controls, routing & unified context', () => {
  it('excludes unapproved memories from unified context until approved, edited, or deleted', async () => {
    const jamesRepo = new InMemoryJamesStore();
    const intStore = new InMemoryIntegrationsStore();

    const proposed = await jamesRepo.createMemory({
      workspaceId: WS,
      category: 'contextual_observation',
      title: 'Uncertain assumption',
      content: 'Might prefer late-night study',
      provenanceType: 'agent_observation',
      provenanceRef: null,
      provenanceLabel: 'Observed once',
      confidence: 0.4,
      approvalStatus: 'proposed',
      approvedBy: null,
      approvedAt: null,
      supersededBy: null,
      expiresAt: null,
      createdBy: OWNER,
    });

    const ctxBefore = await buildUnifiedContext({ workspaceId: WS, jamesRepo, integrationsStore: intStore });
    expect(ctxBefore.sourceCounts.approvedMemories).toBe(0);
    expect(ctxBefore.items.some((i) => i.title.includes('Uncertain assumption'))).toBe(false);

    // Approve & edit
    await jamesRepo.updateMemory(WS, proposed.id, {
      approvalStatus: 'approved',
      title: 'Verified study preference',
      approvedBy: OWNER,
      approvedAt: new Date().toISOString(),
    });
    const ctxAfter = await buildUnifiedContext({ workspaceId: WS, jamesRepo, integrationsStore: intStore });
    expect(ctxAfter.sourceCounts.approvedMemories).toBe(1);
    expect(ctxAfter.items[0].sourceClass).toBe('approved_memory');
    expect(ctxAfter.items[0].title).toContain('Verified study preference');

    // Delete
    await jamesRepo.deleteMemory(WS, proposed.id);
    const ctxDeleted = await buildUnifiedContext({ workspaceId: WS, jamesRepo, integrationsStore: intStore });
    expect(ctxDeleted.sourceCounts.approvedMemories).toBe(0);
  });

  it('routes specialist agents and enforces per-agent tool allowlists', () => {
    expect(routeSpecialist('Check my exam schedule and GPA', 'orchestrator')).toBe('academics');
    expect(routeSpecialist('Review my monthly budget and savings', 'orchestrator')).toBe('finance');
    expect(routeSpecialist('Check my calendar meeting tomorrow', 'orchestrator')).toBe('planner');
    expect(routeSpecialist('Anything', 'projects')).toBe('projects');

    expect(isToolAllowedForAgent('academics', 'propose_memory')).toBe(true);
    expect(isToolAllowedForAgent('academics', 'record_transaction')).toBe(false);
    expect(isToolAllowedForAgent('finance', 'delete_record')).toBe(false);
    expect(isToolAllowedForAgent('planner', 'create_calendar_event')).toBe(true);
  });

  it('executes approved propose_memory end-to-end and tracks Proposed -> Approved -> Executed', async () => {
    const jamesRepo = new InMemoryJamesStore();
    const intStore = new InMemoryIntegrationsStore();

    const issued = await issueConfirmationToken(
      {
        userId: OWNER,
        workspaceId: WS,
        toolName: 'propose_memory',
        arguments: {
          category: 'profile_preference',
          title: 'Briefing format',
          content: 'Prefers concise bulleted morning briefings.',
          confidence: 0.9,
        },
        sensitivity: 'write',
      },
      jamesRepo
    );
    const before = await jamesRepo.getConfirmation(issued.confirmationId);
    expect(before?.status).toBe('pending');
    expect(before?.executionStatus).toBe('not_executed');

    const resolved = await resolveConfirmationToken(
      {
        confirmationId: issued.confirmationId,
        signature: issued.signature,
        userId: OWNER,
        workspaceId: WS,
        role: 'owner',
        decision: 'approve',
      },
      jamesRepo
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    const outcome = await executeApprovedToolCall({
      record: resolved.record,
      jamesRepo,
      integrationsStore: intStore,
    });
    expect(outcome.executed).toBe(true);
    expect(outcome.executionStatus).toBe('succeeded');

    const after = await jamesRepo.getConfirmation(issued.confirmationId);
    expect(after?.status).toBe('approved');
    expect(after?.executionStatus).toBe('succeeded');
    expect(after?.executedAt).toBeTruthy();
  });
});

describe('/api/james, /api/integrations, and /auth/callback route guards', () => {
  let server: http.Server;
  let baseUrl = '';
  const jamesRepo = new InMemoryJamesStore();
  const intStore = new InMemoryIntegrationsStore();

  const auth: RequestAuthenticator = async ({ authorizationHeader, workspaceId }) => {
    if (authorizationHeader === 'Bearer owner') {
      if (workspaceId !== WS) return { ok: false, status: 403, error: 'Wrong workspace' };
      return { ok: true, principal: { userId: OWNER, email: 'owner@test', workspaceId: WS, role: 'owner' } };
    }
    if (authorizationHeader === 'Bearer member') {
      if (workspaceId !== WS) return { ok: false, status: 403, error: 'Wrong workspace' };
      return { ok: true, principal: { userId: MEMBER, email: 'member@test', workspaceId: WS, role: 'member' } };
    }
    return { ok: false, status: 401, error: 'Unauthorized' };
  };

  beforeAll(async () => {
    const app = createApiApp({ authenticate: auth, jamesRepo, integrationsStore: intStore });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('rejects unauthenticated access to James and Integrations routes', async () => {
    expect((await fetch(`${baseUrl}/api/james/identity?workspaceId=${WS}`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/integrations?workspaceId=${WS}`)).status).toBe(401);
    expect(
      (await fetch(`${baseUrl}/api/integrations/google_calendar/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId: WS }),
      })).status
    ).toBe(401);
  });

  it('forbids member role from mutating James identity or connecting providers', async () => {
    const idRes = await fetch(`${baseUrl}/api/james/identity`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer member' },
      body: JSON.stringify({ workspaceId: WS, autonomyLevel: 'delegated_safe' }),
    });
    expect(idRes.status).toBe(403);

    const connRes = await fetch(`${baseUrl}/api/integrations/google_calendar/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer member' },
      body: JSON.stringify({ workspaceId: WS }),
    });
    expect(connRes.status).toBe(403);
  });

  it('returns 400 HTML error on /auth/callback with missing/invalid CSRF state', async () => {
    const res = await fetch(`${baseUrl}/auth/callback?state=invalid&code=fake`);
    expect(res.status).toBe(400);
    const body = await res.text();
    expect(body).toContain('OAUTH_AUTH_ERROR');
    expect(body).toContain('window.location.origin');
  });
});
