import { describe, it, expect, beforeEach } from 'vitest';
import {
  mergeLocalRecords,
  mergeLocalStates,
  persistLocalTransaction,
  readLatestLocalRecordSync,
} from '../localRepo';
import { LocalDatabaseRecord, STATE_SCHEMA_VERSION } from '../contracts';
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

function makeTask(id: string, title: string, updatedAt: string): ScheduledTask {
  return {
    id,
    title,
    tag: 'Учёба',
    date: '2030-01-02',
    startTime: '10:00',
    endTime: '11:00',
    done: false,
    subtasks: [],
    createdAt: updatedAt,
    updatedAt,
  };
}

describe('A1: Multi-tab atomic local storage & cross-tab merge', () => {
  const settings: CloudSettings = {
    endpointUrl: '',
    secretKey: '',
    theme: 'system',
  };

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: makeLocalStorageMock(),
      configurable: true,
      writable: true,
    });
  });

  it('preserves both tasks across 100 concurrent two-tab write pairs', async () => {
    const base = createInitialState();
    base.tasks = [];
    base.isDemo = false;

    for (let i = 0; i < 100; i++) {
      localStorage.clear();
      const tA = new Date(Date.UTC(2030, 0, 1, 10, 0, i)).toISOString();
      const tB = new Date(Date.UTC(2030, 0, 1, 10, 0, i, 500)).toISOString();

      const tabAState = {
        ...base,
        revision: 2,
        updatedAt: tA,
        tasks: [makeTask(`a-${i}`, `Alpha-${i}`, tA)],
      };
      const recA: LocalDatabaseRecord = {
        schemaVersion: STATE_SCHEMA_VERSION,
        connectionId: 'local',
        isDemo: false,
        serverRevision: 1,
        localSeq: 1,
        state: tabAState,
        pendingOps: [
          {
            opId: `op-a-${i}`,
            seq: 1,
            connectionId: 'local',
            baseRevision: 1,
            entityType: 'state',
            entityId: 'local-mutation',
            action: 'state_snapshot',
            fields: { snapshot: tabAState },
            createdAt: tA,
          },
        ],
        conflicts: [],
        restoredIds: [],
        lastSyncedAt: null,
      };
      await persistLocalTransaction(recA);

      // Tab B had stale in-memory state (empty tasks, localSeq 0) and reads live storage before writing Beta
      const live = readLatestLocalRecordSync(settings)!;
      expect(live).not.toBeNull();
      const staleTabB: LocalDatabaseRecord = {
        ...recA,
        localSeq: 0,
        state: { ...base, revision: 1, tasks: [] },
        pendingOps: [],
      };
      const rebased = mergeLocalRecords(staleTabB, live);
      const nextState = {
        ...rebased.state,
        revision: rebased.state.revision + 1,
        updatedAt: tB,
        tasks: [...rebased.state.tasks, makeTask(`b-${i}`, `Beta-${i}`, tB)],
      };
      const recB: LocalDatabaseRecord = {
        ...rebased,
        localSeq: rebased.localSeq + 1,
        state: nextState,
        pendingOps: [
          ...rebased.pendingOps,
          {
            opId: `op-b-${i}`,
            seq: rebased.localSeq + 1,
            connectionId: 'local',
            baseRevision: 1,
            entityType: 'state',
            entityId: 'local-mutation',
            action: 'state_snapshot',
            fields: { snapshot: nextState },
            createdAt: tB,
          },
        ],
      };
      await persistLocalTransaction(recB);

      const finalLive = readLatestLocalRecordSync(settings)!;
      const ids = finalLive.state.tasks.map((t) => t.id);
      expect(ids).toContain(`a-${i}`);
      expect(ids).toContain(`b-${i}`);
      expect(finalLive.localSeq).toBe(2);
    }
  });

  it('merges fresher IDB/remote record without letting stale localStorage overwrite it', () => {
    const base = createInitialState();
    const staleState = { ...base, revision: 2, tasks: [makeTask('t1', 'Stale', '2030-01-01T08:00:00Z')] };
    const freshState = {
      ...base,
      revision: 3,
      tasks: [
        makeTask('t1', 'Fresh', '2030-01-01T09:00:00Z'),
        makeTask('t2', 'OnlyInIDB', '2030-01-01T09:05:00Z'),
      ],
    };
    const merged = mergeLocalStates(staleState, freshState);
    expect(merged.tasks.find((t) => t.id === 't1')?.title).toBe('Fresh');
    expect(merged.tasks.find((t) => t.id === 't2')?.title).toBe('OnlyInIDB');
  });
});
