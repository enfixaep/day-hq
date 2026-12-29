import { beforeEach, describe, expect, it } from 'vitest';
import {
  JOURNAL_KEY_V2,
  mergeLocalRecords,
  persistLocalTransaction,
  readLatestLocalRecordSync,
  RESTORED_KEY_V2,
} from '../localRepo';
import { LocalDatabaseRecord, OpEntry, STATE_SCHEMA_VERSION } from '../contracts';
import { createInitialState } from '../../defaults';
import { CloudSettings, ScheduledTask } from '../../types';

function makeLocalStorageMock() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size;
    },
  };
}

function makeOp(opId: string, seq: number, connId = 'conn-test', restoredIds?: string[]): OpEntry {
  return {
    opId,
    seq,
    connectionId: connId,
    baseRevision: 1,
    entityType: 'state',
    entityId: 'local-mutation',
    action: 'state_snapshot',
    restoredIds,
    createdAt: new Date(Date.UTC(2030, 0, 1, 10, 0, seq)).toISOString(),
  };
}

function makeTask(id: string, title: string): ScheduledTask {
  return {
    id,
    title,
    tag: 'Учёба',
    date: '2030-01-02',
    startTime: '10:00',
    endTime: '11:00',
    done: false,
    subtasks: [],
    createdAt: '2030-01-01T10:00:00Z',
    updatedAt: '2030-01-01T10:00:00Z',
  };
}

describe('Audit Cycle 3 — F1 Client Ack Cleanup & Multi-Tab Consistency', () => {
  const settings: CloudSettings = {
    endpointUrl: 'https://example.invalid/mock',
    secretKey: 'fake',
    theme: 'system',
  };

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: makeLocalStorageMock(),
      configurable: true,
      writable: true,
    });
  });

  it('excludes confirmed opIds atomically and prevents stale tab resurrection', async () => {
    const base = createInitialState();
    base.tasks = [makeTask('t1', 'Extra')];
    base.isDemo = false;

    const op1 = makeOp('op-1', 1, 'conn-a');
    const initial: LocalDatabaseRecord = {
      schemaVersion: STATE_SCHEMA_VERSION,
      connectionId: 'conn-a',
      isDemo: false,
      serverRevision: 8,
      localSeq: 1,
      state: base,
      pendingOps: [op1],
      conflicts: [],
      restoredIds: [],
      lastSyncedAt: null,
    };
    await persistLocalTransaction(initial);
    expect(JSON.parse(localStorage.getItem(JOURNAL_KEY_V2) || '[]')).toHaveLength(1);

    // Ack op-1
    const afterAck: LocalDatabaseRecord = {
      ...initial,
      serverRevision: 9,
      localSeq: 2,
      pendingOps: [],
      ackedOpIds: ['op-1'],
      lastSyncedAt: '2030-01-01T10:01:00Z',
    };
    const res = await persistLocalTransaction(afterAck, {
      ackedOpIds: ['op-1'],
      connectionId: 'conn-a',
    });
    expect(res.ok).toBe(true);
    expect(res.committed?.pendingOps).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem(JOURNAL_KEY_V2) || '[]')).toHaveLength(0);

    // Stale sibling tab still holding op-1 merges with live -> op-1 must NOT resurrect!
    const mergedFromStale = mergeLocalRecords(initial, res.committed!);
    expect(mergedFromStale.pendingOps).toHaveLength(0);
    expect(mergedFromStale.ackedOpIds).toContain('op-1');
  });

  it('preserves concurrent sibling-tab op created during push while removing only confirmed op', async () => {
    const base = createInitialState();
    base.tasks = [makeTask('t1', 'TabA')];
    base.isDemo = false;

    const opA = makeOp('op-a', 1, 'conn-a');
    const opB = makeOp('op-b', 2, 'conn-a');

    // Tab B wrote opB to localStorage while Tab A push for opA was in-flight
    const liveWithB: LocalDatabaseRecord = {
      schemaVersion: STATE_SCHEMA_VERSION,
      connectionId: 'conn-a',
      isDemo: false,
      serverRevision: 8,
      localSeq: 2,
      state: { ...base, tasks: [makeTask('t1', 'TabA'), makeTask('t2', 'TabB')] },
      pendingOps: [opA, opB],
      conflicts: [],
      restoredIds: [],
      lastSyncedAt: null,
    };
    await persistLocalTransaction(liveWithB);

    // Tab A confirms ONLY opA
    const tabAAck: LocalDatabaseRecord = {
      ...liveWithB,
      serverRevision: 9,
      localSeq: 2,
      pendingOps: [],
      ackedOpIds: ['op-a'],
    };
    const res = await persistLocalTransaction(tabAAck, {
      ackedOpIds: ['op-a'],
      connectionId: 'conn-a',
    });
    expect(res.ok).toBe(true);
    expect(res.committed?.pendingOps.map((o) => o.opId)).toEqual(['op-b']);
    expect(JSON.parse(localStorage.getItem(JOURNAL_KEY_V2) || '[]').map((o: OpEntry) => o.opId)).toEqual([
      'op-b',
    ]);
  });

  it('clears confirmed restoredIds without resurrecting them, while allowing a later fresh restore', async () => {
    const base = createInitialState();
    base.tasks = [makeTask('t1', 'Restored')];
    base.isDemo = false;

    const opUndo = makeOp('op-undo-1', 1, 'conn-a', ['t1']);
    const rec: LocalDatabaseRecord = {
      schemaVersion: STATE_SCHEMA_VERSION,
      connectionId: 'conn-a',
      isDemo: false,
      serverRevision: 8,
      localSeq: 1,
      state: base,
      pendingOps: [opUndo],
      conflicts: [],
      restoredIds: ['t1'],
      lastSyncedAt: null,
    };
    await persistLocalTransaction(rec);

    const acked = await persistLocalTransaction(
      { ...rec, localSeq: 2, pendingOps: [], restoredIds: [], ackedOpIds: ['op-undo-1'] },
      { ackedOpIds: ['op-undo-1'], ackedRestoredIds: ['t1'], connectionId: 'conn-a' }
    );
    expect(acked.committed?.restoredIds).toEqual([]);
    expect(JSON.parse(localStorage.getItem(RESTORED_KEY_V2) || '[]')).toEqual([]);

    // Later fresh undo with a new opId still works
    const opUndo2 = makeOp('op-undo-2', 3, 'conn-a', ['t1']);
    const secondUndo = await persistLocalTransaction({
      ...acked.committed!,
      localSeq: 3,
      pendingOps: [opUndo2],
      restoredIds: ['t1'],
    });
    expect(secondUndo.committed?.restoredIds).toEqual(['t1']);
    expect(readLatestLocalRecordSync(settings)?.restoredIds).toEqual(['t1']);
  });
});
