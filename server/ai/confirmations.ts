import crypto from 'node:crypto';
import type { ToolSensitivity } from './types.ts';

const SIGNING_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const TTL_MS = 15 * 60 * 1000;

export interface StoredConfirmation {
  confirmationId: string;
  userId: string;
  workspaceId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  argumentsHash: string;
  sensitivity: ToolSensitivity;
  requiredRoles: string[];
  expiresAtMs: number;
  status: 'pending' | 'approved' | 'rejected';
  signature: string;
}

const pendingStore = new Map<string, StoredConfirmation>();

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
  return crypto.createHmac('sha256', SIGNING_SECRET).update(payload).digest('hex');
}

export function requiredRolesForTool(toolName: string): string[] {
  if (toolName === 'delete_record') {
    return ['owner', 'admin'];
  }
  return ['owner', 'admin', 'member'];
}

export function issueConfirmationToken(input: {
  userId: string;
  workspaceId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  sensitivity: ToolSensitivity;
  nowMs?: number;
}): {
  confirmationId: string;
  signature: string;
  expiresAt: string;
  requiredRoles: string[];
} {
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

  pendingStore.set(confirmationId, {
    confirmationId,
    userId: input.userId,
    workspaceId: input.workspaceId,
    toolName: input.toolName,
    arguments: structuredClone(input.arguments),
    argumentsHash,
    sensitivity: input.sensitivity,
    requiredRoles,
    expiresAtMs,
    status: 'pending',
    signature,
  });

  // Clean up expired entries opportunistically
  for (const [key, entry] of pendingStore.entries()) {
    if (entry.expiresAtMs < now && entry.status === 'pending') {
      pendingStore.delete(key);
    }
  }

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

export function resolveConfirmationToken(input: {
  confirmationId: string;
  signature: string;
  userId: string;
  workspaceId: string;
  role: string;
  decision: 'approve' | 'reject';
  nowMs?: number;
}): ConfirmationResolutionResult {
  const now = input.nowMs ?? Date.now();
  const entry = pendingStore.get(input.confirmationId);
  if (!entry) {
    return { ok: false, statusCode: 404, error: 'Confirmation token not found or expired.' };
  }
  if (entry.status !== 'pending') {
    return { ok: false, statusCode: 409, error: `Confirmation token has already been ${entry.status}.` };
  }
  if (entry.expiresAtMs < now) {
    pendingStore.delete(entry.confirmationId);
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

  entry.status = input.decision === 'approve' ? 'approved' : 'rejected';
  const resolvedAt = new Date(now).toISOString();

  return {
    ok: true,
    status: entry.status,
    confirmationId: entry.confirmationId,
    toolName: entry.toolName,
    arguments: structuredClone(entry.arguments),
    sensitivity: entry.sensitivity,
    resolvedAt,
  };
}
