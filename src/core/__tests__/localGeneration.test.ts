import { beforeEach, describe, expect, it } from 'vitest';
import { createInitialState } from '../../defaults';
import { LocalDatabaseRecord, STATE_SCHEMA_VERSION } from '../contracts';
import {
  JOURNAL_KEY_V2,
  LEGACY_STATE_KEY,
  mergeLocalRecords,
  persistLocalTransaction,
  readLatestLocalRecordSync,
} from '../localRepo';

function createMemoryStorage() {
  const map = new Map<string, string>();
  let failWrites = false;
  return {
    setFailWrites(v: boolean) {
      failWrites = v;
    },
    get length() {
      return map.size;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    getItem(k: string) {
      return map.has(k) ? map.get(k)! : null;
    },
    setItem(k: string, v: string) {
      if (failWrites) throw new DOMException('QuotaExceededError', 'QuotaExceededError');
      map.set(k, String(v));
    },
    removeItem(k: string) {
      map.delete(k);
    },
    clear() {
      map.clear();
    },
  };
}

function makeRecord(connId: string, seq: number, taskId: string, title: string, opId: string): LocalDatabaseRecord {
  const base = createInitialState();
  const now = new Date(Date.UTC(2030, 0, 1, 10, seq)).toISOString();
  const task = {
    id: taskId,
    title,
    date: '2030-01-02',
    startTime: '10:00',
    endTime: '11:00',
    done: false,
    tag: 'Учёба' as const,
    size: 'M' as const,
    subtasks: [],
    createdAt: now,
    updatedAt: now,
  };
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    connectionId: connId,
    isDemo: false,
    serverRevision: 10,
    localSeq: seq,
    state: { ...base, revision: 10, isDemo: false, tasks: [task], updatedAt: now },
    pendingOps: [
      {
        opId,
        seq,
        connectionId: connId,
        baseRevision: 10,
        entityType: 'tasks',
        entityId: taskId,
        action: 'upsert',
        fields: task as unknown as Record<string, unknown>,
        createdAt: now,
      },
    ],
    conflicts: [],
    restoredIds: [],
    restoredOps: [],
    ackedOpIds: [],
    lastSyncedAt: null,
  };
}

describe('Local Generation & Failure Matrix (localGeneration.test.ts)', () => {
  let memStorage: ReturnType<typeof createMemoryStorage>;

  beforeEach(() => {
    memStorage = createMemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', { value: memStorage, configurable: true, writable: true });
  });

  it('reconciles torn localStorage mirror where journal has op but state mirror missed the task', () => {
    const recA = makeRecord('conn-A', 1, 't-a', 'Task A', 'op-a');
    const recB = makeRecord('conn-B-same', 2, 't-b', 'Task B', 'op-b');
    recB.connectionId = 'conn-A';
    recB.pendingOps[0].connectionId = 'conn-A';

    // Simulate torn mirror: liveRec has op-a in pendingOps, but t-a missing from liveRec.state.tasks
    const tornLive: LocalDatabaseRecord = {
      ...recA,
      state: { ...recA.state, tasks: [] },
    };
    const merged = mergeLocalRecords(recB, tornLive);
    expect(merged.pendingOps.map((o) => o.opId).sort()).toEqual(['op-a', 'op-b']);
    expect(merged.state.tasks.map((t) => t.id).sort()).toEqual(['t-a', 't-b']);
  });

  it('returns explicit error status on QuotaExceededError without wiping prior data', async () => {
    const rec1 = makeRecord('conn-A', 1, 't-1', 'Safe Task', 'op-1');
    const ok = await persistLocalTransaction(rec1);
    expect(ok.ok).toBe(true);
    expect(memStorage.getItem(LEGACY_STATE_KEY)).toContain('Safe Task');

    memStorage.setFailWrites(true);
    const rec2 = makeRecord('conn-A', 2, 't-2', 'Overflow Task', 'op-2');
    const failed = await persistLocalTransaction(rec2);
    expect(failed.ok).toBe(false);
    expect(failed.error).toBeTruthy();

    // Prior valid mirror remains intact
    memStorage.setFailWrites(false);
    expect(memStorage.getItem(LEGACY_STATE_KEY)).toContain('Safe Task');
    expect(memStorage.getItem(JOURNAL_KEY_V2)).toContain('op-1');
  });

  it('isolates queues across two different connections with identical task IDs', () => {
    const recA = makeRecord('conn-A', 1, 'shared-id', 'From A', 'op-a');
    const recB = makeRecord('conn-B', 1, 'shared-id', 'From B', 'op-b');
    const merged = mergeLocalRecords(recA, recB, { ackedOpIds: ['op-a'], connectionId: 'conn-A' });
    // op-a is acked for conn-A, op-b for conn-B MUST remain intact
    expect(merged.pendingOps.some((o) => o.opId === 'op-a')).toBe(false);
    expect(merged.pendingOps.some((o) => o.opId === 'op-b' && o.connectionId === 'conn-B')).toBe(true);
  });

  it('handles 20 concurrent persistLocalTransaction calls without losing any task or op', async () => {
    const calls = Array.from({ length: 20 }, (_, i) =>
      persistLocalTransaction(makeRecord('conn-A', i + 1, 'par-' + i, 'Parallel ' + i, 'op-par-' + i))
    );
    const results = await Promise.all(calls);
    expect(results.every((r) => r.ok)).toBe(true);
    const latest = readLatestLocalRecordSync({ endpointUrl: '', secretKey: '', theme: 'system' });
    expect(latest).not.toBeNull();
    expect(latest!.pendingOps).toHaveLength(20);
    expect(latest!.state.tasks).toHaveLength(20);
  });
});
