import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiApp } from '../server.ts';
import { issueConfirmationToken } from '../server/ai/confirmations.ts';
import type { RequestAuthenticator } from '../server/security/auth.ts';

const WS_A = '11111111-1111-4111-8111-111111111111';
const WS_B = '99999999-9999-4999-8999-999999999999';
const OWNER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMBER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const TOKENS: Record<string, { userId: string; email: string; workspaceId: string; role: string }> = {
  'owner-token': { userId: OWNER_ID, email: 'owner@yankho.test', workspaceId: WS_A, role: 'owner' },
  'member-token': { userId: MEMBER_ID, email: 'member@yankho.test', workspaceId: WS_A, role: 'member' },
  'other-ws-token': { userId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', email: 'other@yankho.test', workspaceId: WS_B, role: 'owner' },
};

const fakeAuth: RequestAuthenticator = async ({ authorizationHeader, workspaceId }) => {
  if (!authorizationHeader || !authorizationHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Authentication required.' };
  }
  const token = authorizationHeader.slice('Bearer '.length).trim();
  const entry = TOKENS[token];
  if (!entry) {
    return { ok: false, status: 401, error: 'Invalid token.' };
  }
  if (!/^[0-9a-f-]{36}$/i.test(workspaceId)) {
    return { ok: false, status: 400, error: 'Invalid workspaceId UUID.' };
  }
  if (entry.workspaceId !== workspaceId) {
    return { ok: false, status: 403, error: 'Caller is not a member of the requested workspace.' };
  }
  return { ok: true, principal: entry };
};

let server: http.Server;
let baseUrl = '';

beforeAll(async () => {
  const app = createApiApp({
    authenticate: fakeAuth,
    orchestrate: async (_req, principal) => {
      const issued = await issueConfirmationToken({
        userId: principal.userId,
        workspaceId: principal.workspaceId,
        toolName: 'delete_record',
        arguments: { entityType: 'task', recordId: 'task-123' },
        sensitivity: 'sensitive',
      });
      return {
        provider: 'gemini',
        model: 'test-model',
        agent: 'orchestrator',
        executedAt: new Date().toISOString(),
        text: 'Proposed deletion.',
        toolCalls: [
          {
            id: 'tc-1',
            name: 'delete_record',
            arguments: { entityType: 'task', recordId: 'task-123' },
            sensitivity: 'sensitive',
            requiresConfirmation: true,
            reason: 'Destructive delete requires owner/admin confirmation.',
            confirmationId: issued.confirmationId,
            confirmationSignature: issued.signature,
            confirmationExpiresAt: issued.expiresAt,
            requiredRoles: issued.requiredRoles,
          },
        ],
      };
    },
  });

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

describe('/api/ai/chat & /api/ai/confirm authentication and authorization', () => {
  it('rejects unauthenticated requests to /api/ai/chat with 401', async () => {
    const res = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: WS_A, prompt: 'Hello' }),
    });
    expect(res.status).toBe(401);
  });

  it('rejects cross-workspace caller with 403', async () => {
    const res = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer other-ws-token',
      },
      body: JSON.stringify({ workspaceId: WS_A, prompt: 'Read workspace A' }),
    });
    expect(res.status).toBe(403);
  });

  it('rejects invalid workspaceId UUID with 400', async () => {
    const res = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer owner-token',
      },
      body: JSON.stringify({ workspaceId: 'not-a-uuid', prompt: 'Hello' }),
    });
    expect(res.status).toBe(400);
  });

  it('issues signed confirmation token for authorized caller and enforces signature/role/replay checks', async () => {
    const chatRes = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer owner-token',
      },
      body: JSON.stringify({ workspaceId: WS_A, prompt: 'Delete old task' }),
    });
    expect(chatRes.status).toBe(200);
    const chatBody = (await chatRes.json()) as {
      toolCalls: Array<{ confirmationId: string; confirmationSignature: string; requiredRoles: string[] }>;
    };
    const tc = chatBody.toolCalls[0];
    expect(tc.confirmationId).toBeTruthy();
    expect(tc.confirmationSignature).toMatch(/^[0-9a-f]{64}$/);
    expect(tc.requiredRoles).toEqual(['owner', 'admin']);

    // 1. Tampered signature rejected
    const tampered = await fetch(`${baseUrl}/api/ai/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-token' },
      body: JSON.stringify({
        workspaceId: WS_A,
        confirmationId: tc.confirmationId,
        signature: '0'.repeat(64),
        decision: 'approve',
      }),
    });
    expect(tampered.status).toBe(403);

    // 2. Different user in same workspace (member) rejected
    const wrongUser = await fetch(`${baseUrl}/api/ai/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer member-token' },
      body: JSON.stringify({
        workspaceId: WS_A,
        confirmationId: tc.confirmationId,
        signature: tc.confirmationSignature,
        decision: 'approve',
      }),
    });
    expect(wrongUser.status).toBe(403);

    // 3. Valid owner approval succeeds once with canonical server-stored args
    const approved = await fetch(`${baseUrl}/api/ai/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-token' },
      body: JSON.stringify({
        workspaceId: WS_A,
        confirmationId: tc.confirmationId,
        signature: tc.confirmationSignature,
        decision: 'approve',
      }),
    });
    expect(approved.status).toBe(200);
    const approvedBody = (await approved.json()) as {
      status: string;
      executed: boolean;
      executionStatus: string;
      executionError: string | null;
      toolName: string;
      arguments: { entityType: string; recordId: string };
    };
    expect(approvedBody.status).toBe('approved');
    // Without live SUPABASE_URL/SUPABASE_ANON_KEY in container, server honestly reports execution did not occur
    expect(approvedBody.executed).toBe(false);
    expect(approvedBody.executionStatus).toBe('failed');
    expect(approvedBody.executionError).toBeTruthy();
    expect(approvedBody.toolName).toBe('delete_record');
    expect(approvedBody.arguments).toEqual({ entityType: 'task', recordId: 'task-123' });

    // 4. Replay of same confirmation token returns 409
    const replay = await fetch(`${baseUrl}/api/ai/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-token' },
      body: JSON.stringify({
        workspaceId: WS_A,
        confirmationId: tc.confirmationId,
        signature: tc.confirmationSignature,
        decision: 'approve',
      }),
    });
    expect(replay.status).toBe(409);
  });

  it('forbids member role from approving delete_record even for their own proposal', async () => {
    const memberDelete = await issueConfirmationToken({
      userId: MEMBER_ID,
      workspaceId: WS_A,
      toolName: 'delete_record',
      arguments: { entityType: 'task', recordId: 'task-999' },
      sensitivity: 'sensitive',
    });

    const res = await fetch(`${baseUrl}/api/ai/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer member-token' },
      body: JSON.stringify({
        workspaceId: WS_A,
        confirmationId: memberDelete.confirmationId,
        signature: memberDelete.signature,
        decision: 'approve',
      }),
    });
    expect(res.status).toBe(403);
  });
});
