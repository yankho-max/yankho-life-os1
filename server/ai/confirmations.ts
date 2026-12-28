import crypto from 'node:crypto';
import { getJamesRepository, type JamesRepository } from '../james/store.ts';
import type { PersistentConfirmationRecord } from '../james/types.ts';
import type { ToolSensitivity } from './types.ts';

let ephemeralDevSecret: string | null = null;

function getSigningSecret(): string {
  const configured = (process.env.SESSION_SECRET || '').trim();
  if (configured.length >= 16) {
    return configured;
  }
  if (process.env.NODE_ENV === 'production') {
    const err = new Error(
      'SESSION_SECRET (minimum 16 characters) is required in production to sign persistent confirmations across restarts.'
    );
    (err as Error & { statusCode?: number }).statusCode = 503;
    throw err;
  }
  if (!ephemeralDevSecret) {
    ephemeralDevSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralDevSecret;
}

const TTL_MS = 15 * 60 * 1000;

function hashCanonical(value: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(value ?? {})).digest('hex');
}

function signConfirmation(input: {
  confirmationId: string;
  userId: string;
  workspaceId: string;
  toolName: string;
  argumentsHash: string;
  expiresAtMs: number;
}): string {
  const payload = [
    input.confirmationId,
    input.userId,
    input.workspaceId,
    input.toolName,
    input.argumentsHash,
    String(input.expiresAtMs),
  ].join('|');
  return crypto.createHmac('sha256', getSigningSecret()).update(payload).digest('hex');
}

export function requiredRolesForTool(toolName: string): string[] {
  if (toolName === 'delete_record') {
    return ['owner', 'admin'];
  }
  return ['owner', 'admin', 'member'];
}

export async function issueConfirmationToken(
  input: {
    userId: string;
    workspaceId: string;
    toolName: string;
    arguments: Record<string, unknown>;
    sensitivity: ToolSensitivity;
    agentRunId?: string | null;
    nowMs?: number;
  },
  repo: JamesRepository = getJamesRepository()
): Promise<{
  confirmationId: string;
  signature: string;
  expiresAt: string;
  requiredRoles: string[];
}> {
  const now = input.nowMs ?? Date.now();
  const confirmationId = crypto.randomUUID();
  const argumentsHash = hashCanonical(input.arguments);
  const expiresAtMs = now + TTL_MS;
  const requiredRoles = requiredRolesForTool(input.toolName);
  const signature = signConfirmation({
    confirmationId,
    userId: input.userId,
    workspaceId: input.workspaceId,
    toolName: input.toolName,
    argumentsHash,
    expiresAtMs,
  });

  const record: PersistentConfirmationRecord = {
    confirmationId,
    workspaceId: input.workspaceId,
    userId: input.userId,
    agentRunId: input.agentRunId ?? null,
    toolName: input.toolName,
    arguments: structuredClone(input.arguments),
    argumentsHash,
    sensitivity: input.sensitivity,
    requiredRoles,
    signature,
    status: 'pending',
    executionStatus: 'not_executed',
    executionResult: null,
    executionError: null,
    expiresAtMs,
    resolvedAt: null,
    executedAt: null,
    createdAt: new Date(now).toISOString(),
  };

  await repo.saveConfirmation(record);

  return {
    confirmationId,
    signature,
    expiresAt: new Date(expiresAtMs).toISOString(),
    requiredRoles,
  };
}

export type ConfirmationResolutionResult =
  | {
      ok: true;
      status: 'approved' | 'rejected';
      record: PersistentConfirmationRecord;
      confirmationId: string;
      toolName: string;
      arguments: Record<string, unknown>;
      sensitivity: ToolSensitivity;
      resolvedAt: string;
    }
  | {
      ok: false;
      statusCode: number;
      error: string;
    };

export async function resolveConfirmationToken(
  input: {
    confirmationId: string;
    signature: string;
    userId: string;
    workspaceId: string;
    role: string;
    decision: 'approve' | 'reject';
    nowMs?: number;
  },
  repo: JamesRepository = getJamesRepository()
): Promise<ConfirmationResolutionResult> {
  const now = input.nowMs ?? Date.now();
  const entry = await repo.getConfirmation(input.confirmationId);
  if (!entry) {
    return { ok: false, statusCode: 404, error: 'Confirmation token not found or expired.' };
  }
  if (entry.status !== 'pending') {
    return { ok: false, statusCode: 409, error: `Confirmation token has already been ${entry.status}.` };
  }
  if (entry.expiresAtMs < now) {
    await repo.updateConfirmation(entry.confirmationId, { status: 'expired' });
    return { ok: false, statusCode: 410, error: 'Confirmation token has expired.' };
  }
  if (entry.userId !== input.userId || entry.workspaceId !== input.workspaceId) {
    return { ok: false, statusCode: 403, error: 'Confirmation token does not match caller or workspace.' };
  }

  const expectedSig = signConfirmation({
    confirmationId: entry.confirmationId,
    userId: entry.userId,
    workspaceId: entry.workspaceId,
    toolName: entry.toolName,
    argumentsHash: entry.argumentsHash,
    expiresAtMs: entry.expiresAtMs,
  });

  const providedBuf = Buffer.from(input.signature ?? '', 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { ok: false, statusCode: 403, error: 'Invalid confirmation token signature.' };
  }

  if (input.decision === 'approve' && !entry.requiredRoles.includes(input.role)) {
    return {
      ok: false,
      statusCode: 403,
      error: `Role "${input.role}" is not permitted to approve "${entry.toolName}". Required: ${entry.requiredRoles.join(', ')}.`,
    };
  }

  const nextStatus = input.decision === 'approve' ? 'approved' : 'rejected';
  const resolvedAt = new Date(now).toISOString();
  const updated = await repo.updateConfirmation(
    entry.confirmationId,
    {
      status: nextStatus,
      resolvedAt,
    },
    { expectedStatus: 'pending' }
  );
  if (!updated) {
    return {
      ok: false,
      statusCode: 409,
      error: 'Confirmation token has already been resolved or superseded.',
    };
  }

  return {
    ok: true,
    status: nextStatus,
    record: updated,
    confirmationId: updated.confirmationId,
    toolName: updated.toolName,
    arguments: structuredClone(updated.arguments),
    sensitivity: updated.sensitivity,
    resolvedAt,
  };
}
