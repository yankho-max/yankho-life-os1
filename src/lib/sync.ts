import type { SyncConflict, SyncQueueItem } from '../types/os.ts';

export function createQueueItem(input: {
  table: string;
  entityId: string;
  operation: 'upsert' | 'delete';
  payload: unknown;
  localUpdatedAt: string;
}): SyncQueueItem {
  const now = new Date().toISOString();
  const idempotencyKey = `${input.table}:${input.entityId}:${input.operation}:${input.localUpdatedAt}`;
  return {
    id: crypto.randomUUID(),
    idempotencyKey,
    table: input.table,
    entityId: input.entityId,
    operation: input.operation,
    payload: input.payload,
    attempts: 0,
    status: 'pending',
    lastError: null,
    localUpdatedAt: input.localUpdatedAt,
    createdAt: now,
  };
}

export function enqueueDeduplicated(
  queue: SyncQueueItem[],
  next: SyncQueueItem
): SyncQueueItem[] {
  if (queue.some((item) => item.idempotencyKey === next.idempotencyKey)) {
    return queue;
  }
  // Coalesce multiple pending updates to the same entity while preserving order
  const filtered = queue.filter(
    (item) =>
      !(
        item.status === 'pending' &&
        item.table === next.table &&
        item.entityId === next.entityId &&
        item.operation === next.operation
      )
  );
  return [...filtered, next];
}

export function getRetryDelayMs(attempts: number): number {
  const capped = Math.min(attempts, 6);
  return 1000 * 2 ** capped;
}

export function detectConflict(
  table: string,
  entityId: string,
  localRecord: Record<string, unknown>,
  remoteRecord: Record<string, unknown>
): SyncConflict | null {
  const localTs = String(localRecord.updatedAt ?? localRecord.updated_at ?? '');
  const remoteTs = String(remoteRecord.updatedAt ?? remoteRecord.updated_at ?? '');
  if (!localTs || !remoteTs) return null;
  if (Date.parse(remoteTs) > Date.parse(localTs)) {
    return {
      id: crypto.randomUUID(),
      table,
      entityId,
      localRecord,
      remoteRecord,
      detectedAt: new Date().toISOString(),
      resolved: false,
    };
  }
  return null;
}
