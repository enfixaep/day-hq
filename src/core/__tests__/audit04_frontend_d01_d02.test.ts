import { describe, expect, it } from 'vitest';
import { applyPendingOpsToSnapshot } from '../merge';
import type { OpEntry } from '../contracts';
import type { HQState } from '../../types';

describe('Audit 04 D02: pending restore op lifts remote tombstone during in-flight delete replay', () => {
  const restoredTask = {
    id: 'local',
    title: 'UNSENT',
    date: '2030-01-02',
    startTime: '10:00',
    endTime: '11:00',
    done: false,
    subtasks: [],
    tag: 'Учёба' as const,
    createdAt: '2030-01-02T05:00:00.000Z',
    updatedAt: '2030-01-02T05:05:00.000Z',
  };

  it('restores task from pending undo snapshot even when remote state contains tombstone for that id', () => {
    const remoteAfterDelete: HQState = {
      version: 1,
      revision: 11,
      lessonsCache: [],
      agentLogs: [],
      updatedAt: '2030-01-02T05:04:00.000Z',
      tasks: [],
      customEvents: [],
      deadlines: [],
      inbox: [],
      habits: [],
      habitLogs: {},
      routines: [],
      memory: [],
      deletedIds: ['local', 'other-deleted'],
      deletedEpochs: { local: 11, 'other-deleted': 9 },
    };

    const pendingUndoOp: OpEntry = {
      opId: 'op-undo-1',
      seq: 2,
      connectionId: 'conn-1',
      baseRevision: 10,
      entityType: 'state',
      entityId: 'local-mutation',
      action: 'state_snapshot',
      fields: {
        snapshot: {
          ...remoteAfterDelete,
          revision: 12,
          tasks: [restoredTask, { ...restoredTask, id: 'other-deleted', title: 'Should stay deleted' }],
          deletedIds: ['other-deleted'],
        },
      },
      restoredIds: ['local'],
      restoredOps: [{ opId: 'op-undo-1', entityId: 'local', deletedEpoch: 11 }],
      createdAt: '2030-01-02T05:05:00.000Z',
    };

    const replayed = applyPendingOpsToSnapshot(remoteAfterDelete, [pendingUndoOp]);
    expect(replayed.state.tasks.map((t) => t.id)).toEqual(['local']);
    expect(replayed.state.deletedIds || []).not.toContain('local');
    expect(replayed.state.deletedIds || []).toContain('other-deleted');
  });
});
