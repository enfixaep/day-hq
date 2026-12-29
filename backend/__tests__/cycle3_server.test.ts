import { describe, expect, it } from 'vitest';
import { createGasEnv } from './helpers/gasEnv';

function post(e: ReturnType<typeof createGasEnv>, body: Record<string, unknown>) {
  return JSON.parse(
    e.ctx.doPost({ postData: { contents: JSON.stringify({ key: e.cfg.secretKey, ...body }) } }).getContent()
  );
}

const sampleTask = {
  id: 't',
  title: 'Test Task',
  date: '2030-01-01',
  startTime: '11:00',
  endTime: '12:00',
  done: false,
  updatedAt: '2026-12-29T08:00:00Z',
};

describe('Audit Cycle 3 — Server Regression Suite (F2, F3, F4)', () => {
  describe('F2: CLI baseRevision contract & STALE_REVISION protection', () => {
    for (const count of [300, 301]) {
      it(`accepts CLI push with explicit baseRevision=11 after ${count} tombstones`, () => {
        const e = createGasEnv({ initialState: { revision: 10, tasks: [] } });
        expect(
          post(e, {
            action: 'push',
            baseRevision: 10,
            state: { revision: 11, tasks: [], deletedIds: Array.from({ length: count }, (_, i) => 'd' + i) },
          }).ok
        ).toBe(true);

        const res = post(e, {
          action: 'push',
          baseRevision: 11,
          opIds: ['cliop-1'],
          state: {
            revision: 12,
            tasks: [{ id: 'c', title: 'control' }, { id: 'sample', title: 'sample' }],
          },
        });
        expect(res.ok).toBe(true);
        expect(e.getState().tasks.map((t: { id: string }) => t.id)).toEqual(
          expect.arrayContaining(['c', 'sample'])
        );
      });
    }

    it('rejects genuinely stale baseRevision or missing baseRevision after 301 tombstones without resurrecting deleted task', () => {
      const e = createGasEnv({ initialState: { revision: 10, tasks: [{ id: 'd0', title: 'old' }] } });
      expect(
        post(e, {
          action: 'push',
          baseRevision: 10,
          state: { revision: 11, tasks: [], deletedIds: Array.from({ length: 301 }, (_, i) => 'd' + i) },
        }).ok
      ).toBe(true);

      const staleRes = post(e, {
        action: 'push',
        baseRevision: 10,
        state: { revision: 12, tasks: [{ id: 'd0', title: 'old' }] },
      });
      expect(staleRes.ok).toBe(false);
      expect(staleRes.code).toBe('STALE_REVISION');
      expect(e.getState().tasks).toHaveLength(0);

      const legacyRes = post(e, {
        action: 'push',
        state: { revision: 12, tasks: [{ id: 'd0', title: 'old' }] },
      });
      expect(legacyRes.ok).toBe(false);
      expect(legacyRes.code).toBe('STALE_REVISION');
      expect(e.getState().tasks).toHaveLength(0);
    });
  });

  describe('F3: Mixed-batch restore idempotency', () => {
    for (const opOrder of [['r', 'fresh'], ['fresh', 'r']] as const) {
      it(`blocks stale restore in mixed batch [${opOrder.join(', ')}], keeps fresh, and emits zero iCloud PUT for deleted t`, () => {
        const e = createGasEnv({ initialState: { revision: 10, tasks: [], deletedIds: ['t'] } });
        const restorePayload = {
          action: 'push',
          state: { tasks: [sampleTask] },
          opIds: ['r'],
          restoredIds: ['t'],
          baseRevision: 10,
        };
        expect(post(e, restorePayload).ok).toBe(true);
        expect(e.getState().tasks.map((t: { id: string }) => t.id)).toEqual(['t']);

        expect(
          post(e, {
            action: 'push',
            state: { deletedIds: ['t'], tasks: [] },
            opIds: ['d'],
            baseRevision: 11,
          }).ok
        ).toBe(true);
        expect(e.getState().tasks).toHaveLength(0);

        e.clearCache();
        const callsBefore = e.icloudCalls.length;
        const mixedReq = {
          action: 'push',
          baseRevision: e.getState().revision,
          opIds: [...opOrder],
          restoredIds: ['t'],
          state: { tasks: [sampleTask, { id: 'fresh', title: 'fresh', date: '2030-01-02' }] },
        };
        const r = post(e, mixedReq);
        expect(r.ok).toBe(true);
        expect(e.getState().tasks.map((t: { id: string }) => t.id)).toEqual(['fresh']);
        // No iCloud PUT for re-deleted 't'
        const newPutsForT = e.icloudCalls
          .slice(callsBefore)
          .filter((c) => c.method === 'PUT' && c.url.includes('/t.ics'));
        expect(newPutsForT).toHaveLength(0);

        // Re-delivery of the same mixed batch is idempotent
        const r2 = post(e, mixedReq);
        expect(r2.ok).toBe(true);
        expect(r2.deduped).toBe(true);
        expect(e.getState().tasks.map((t: { id: string }) => t.id)).toEqual(['fresh']);

        // A NEW intentional undo with a NEW opId after the latest deletion still works
        const freshUndo = post(e, {
          action: 'push',
          baseRevision: e.getState().revision,
          opIds: ['r-new-undo'],
          restoredIds: ['t'],
          restoredOps: [{ opId: 'r-new-undo', entityId: 't', deletedEpoch: 12 }],
          state: { tasks: [sampleTask, { id: 'fresh', title: 'fresh', date: '2030-01-02' }] },
        });
        expect(freshUndo.ok).toBe(true);
        expect(e.getState().tasks.map((t: { id: string }) => t.id)).toEqual(
          expect.arrayContaining(['t', 'fresh'])
        );
      });
    }

    it('rejects stale restore even after confirmedOpIds rolls over past 500 ops', () => {
      const e = createGasEnv({ initialState: { revision: 10, tasks: [], deletedIds: ['t'] } });
      expect(
        post(e, {
          action: 'push',
          state: { tasks: [sampleTask] },
          opIds: ['r-old'],
          restoredIds: ['t'],
          baseRevision: 10,
        }).ok
      ).toBe(true);
      expect(
        post(e, {
          action: 'push',
          state: { deletedIds: ['t'], tasks: [] },
          opIds: ['d-after'],
          baseRevision: 11,
        }).ok
      ).toBe(true);

      // Simulate confirmedOpIds rolling over 500 regular ops
      const st = e.getState();
      st.confirmedOpIds = Array.from({ length: 500 }, (_, i) => 'pad-' + i);
      e.setState(st);

      const res = post(e, {
        action: 'push',
        baseRevision: e.getState().revision,
        opIds: ['r-old', 'fresh-after-expiry'],
        restoredIds: ['t'],
        state: { tasks: [sampleTask, { id: 'fresh-after-expiry', title: 'fresh' }] },
      });
      expect(res.ok).toBe(true);
      expect(e.getState().tasks.map((t: { id: string }) => t.id)).toEqual(['fresh-after-expiry']);
    });
  });

  describe('F4: Scoped icloud.retryFailed & stale PUT vs newer DELETE', () => {
    it('retries ONLY requested UID, preserves backoff/attempts/lease of other UIDs, and rejects empty/unknown/invalid filters', () => {
      const e = createGasEnv();
      const future = Date.now() + 600000;
      const queued = ['a', 'b'].map((uid) => ({
        ...sampleTask,
        uid,
        opId: uid,
        op: 'put',
        attempts: 2,
        nextRetryAt: future,
      }));
      e.setState({
        ...e.getState(),
        icloudPending: queued,
        icloudInFlight: {
          b: { opId: 'b', leaseId: 'lease-b', leaseUntilMs: Date.now() + 30000 },
        },
      });

      // Empty array -> 0 calls
      const emptyRes = post(e, { action: 'icloud.retryFailed', uids: [] });
      expect(emptyRes.ok).toBe(true);
      expect(emptyRes.retriedCount).toBe(0);
      expect(e.icloudCalls).toHaveLength(0);

      // Unknown UID -> 0 calls
      const noneRes = post(e, { action: 'icloud.retryFailed', uids: ['unknown-uid'] });
      expect(noneRes.ok).toBe(true);
      expect(noneRes.retriedCount).toBe(0);
      expect(e.icloudCalls).toHaveLength(0);

      // Invalid filter -> ok: false, 0 calls
      const badRes = post(e, { action: 'icloud.retryFailed', uids: 'a' });
      expect(badRes.ok).toBe(false);
      expect(e.icloudCalls).toHaveLength(0);

      // Scoped ['a'] -> exactly 1 call to /a.ics, 'b' untouched!
      const scopedRes = post(e, { action: 'icloud.retryFailed', uids: ['a'] });
      expect(scopedRes.ok).toBe(true);
      expect(scopedRes.retriedCount).toBe(1);
      expect(e.icloudCalls).toHaveLength(1);
      expect(e.icloudCalls[0].url).toContain('/a.ics');
      const remainingB = e.getState().icloudPending.find((x: { uid: string }) => x.uid === 'b');
      expect(remainingB).toBeTruthy();
      expect(remainingB.attempts).toBe(2);
      expect(remainingB.nextRetryAt).toBe(future);
      expect(e.getState().icloudInFlight.b.leaseId).toBe('lease-b');
    });

    it('prevents stale dead-letter PUT from cancelling a newer DELETE', () => {
      const e = createGasEnv({
        initialState: {
          tasks: [],
          deletedIds: ['t'],
          icloudPending: [{ uid: 't', op: 'delete', opId: 'del-newer', attempts: 1, nextRetryAt: Date.now() + 60000 }],
          icloudDeadLetter: [{ ...sampleTask, uid: 't', op: 'put', opId: 'put-stale', failedPermanently: true }],
        },
      });
      const res = post(e, { action: 'icloud.retryFailed', uids: ['t'] });
      expect(res.ok).toBe(true);
      expect(e.icloudCalls).toHaveLength(1);
      expect(e.icloudCalls[0].method).toBe('DELETE');
      expect(e.getState().icloudDeadLetter).toHaveLength(0);
    });
  });
});
