import { describe, expect, it } from 'vitest';
import {
  createQueueItem,
  detectConflict,
  enqueueDeduplicated,
  getRetryDelayMs,
} from '../src/lib/sync.ts';

describe('offline sync queue & conflict detection', () => {
  it('deduplicates identical idempotency keys and coalesces pending entity upserts', () => {
    const first = createQueueItem({
      table: 'tasks',
      entityId: 't1',
      operation: 'upsert',
      payload: { title: 'v1' },
      localUpdatedAt: '2026-12-27T10:00:00.000Z',
    });
    const dup = enqueueDeduplicated([first], first);
    expect(dup).toHaveLength(1);

    const updated = createQueueItem({
      table: 'tasks',
      entityId: 't1',
      operation: 'upsert',
      payload: { title: 'v2' },
      localUpdatedAt: '2026-12-27T10:01:00.000Z',
    });
    const coalesced = enqueueDeduplicated(dup, updated);
    expect(coalesced).toHaveLength(1);
    expect((coalesced[0].payload as { title: string }).title).toBe('v2');
  });

  it('caps exponential retry backoff safely', () => {
    expect(getRetryDelayMs(0)).toBe(1000);
    expect(getRetryDelayMs(3)).toBe(8000);
    expect(getRetryDelayMs(10)).toBe(64000);
  });

  it('detects remote conflicts when remote updatedAt is newer than local', () => {
    const conflict = detectConflict(
      'goals',
      'g1',
      { updatedAt: '2026-12-27T10:00:00.000Z', title: 'Local' },
      { updatedAt: '2026-12-27T10:05:00.000Z', title: 'Remote' }
    );
    expect(conflict).not.toBeNull();
    expect(conflict?.resolved).toBe(false);

    const noConflict = detectConflict(
      'goals',
      'g1',
      { updatedAt: '2026-12-27T10:10:00.000Z' },
      { updatedAt: '2026-12-27T10:05:00.000Z' }
    );
    expect(noConflict).toBeNull();
  });
});
