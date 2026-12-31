import { describe, expect, it } from 'vitest';
import { createGasEnv } from './helpers/gasEnv';

function postPush(env: ReturnType<typeof createGasEnv>, body: Record<string, unknown>) {
  const contents = JSON.stringify({ key: env.cfg.secretKey, action: 'push', ...body });
  return JSON.parse(env.ctx.doPost({ postData: { contents } }).getContent());
}

describe('Audit 04 regression suite (D03, D08, D09, D10-GAS, D11, D12)', () => {
  describe('D03: deletedEpochs preserved on re-echoed deletedIds, bumped on real re-delete', () => {
    const task = { id: 't', title: 'restore', date: '2030-01-02', done: false };

    for (const scenario of ['immediate', 'other-edit', 'echo', 'real-delete'] as const) {
      it(`handles restore scenario: ${scenario}`, () => {
        const e = createGasEnv({ initialState: { revision: 10, tasks: [task] } });
        const del = () =>
          postPush(e, {
            opIds: ['d' + e.getState().revision],
            baseRevision: e.getState().revision,
            state: { tasks: [], deletedIds: ['t'] },
          });

        expect(del().ok).toBe(true);
        const epoch = e.getState().revision;

        if (scenario === 'echo' || scenario === 'other-edit') {
          const snapshot = { ...e.getState() };
          if (scenario === 'other-edit') delete snapshot.deletedIds;
          const upd = postPush(e, {
            opIds: ['update-other'],
            baseRevision: epoch,
            state: { ...snapshot, tasks: [{ id: 'u', title: 'other task', date: '2030-01-02', done: false }] },
          });
          expect(upd.ok).toBe(true);
          expect(e.getState().deletedEpochs?.t).toBe(epoch);
        }

        if (scenario === 'real-delete') {
          expect(
            postPush(e, {
              baseRevision: epoch,
              opIds: ['prior-restore'],
              restoredOps: [{ entityId: 't', opId: 'prior-restore', deletedEpoch: epoch }],
              restoredIds: ['t'],
              state: { tasks: [task] },
            }).ok
          ).toBe(true);
          expect(del().ok).toBe(true);
          expect(e.getState().deletedEpochs?.t).toBeGreaterThan(epoch);
        }

        const res = postPush(e, {
          baseRevision: epoch,
          opIds: ['undo-op'],
          restoredOps: [{ entityId: 't', opId: 'undo-op', deletedEpoch: epoch }],
          restoredIds: ['t'],
          state: { tasks: [task] },
        });
        expect(res.ok).toBe(true);
        expect(e.getState().tasks.some((x: { id: string }) => x.id === 't')).toBe(
          scenario !== 'real-delete'
        );
        if (scenario === 'real-delete') {
          expect(res.ignoredRestoredIds).toContain('t');
        }
      });
    }
  });

  describe('D08 & D09: snoozed Telegram reminders verify live state, prevent overlap duplicates, and recover after crash', () => {
    function setupSnooze() {
      const e = createGasEnv({
        initialState: {
          tasks: [
            {
              id: 't1',
              title: 'Old title',
              date: '2030-04-20',
              startTime: '16:00',
              endTime: '17:00',
              done: false,
            },
          ],
        },
      });
      const cb = (action: string) =>
        e.ctx.handleTelegramUpdate(
          {
            callback_query: {
              id: action,
              data: `${action}:tk:t1`,
              message: { chat: { id: Number(e.cfg.telegramChatId) }, message_id: 50 },
            },
          },
          e.cfg
        );
      cb('snz');
      const props = e.ctx.PropertiesService.getScriptProperties();
      const key = Object.keys(props.getProperties()).find((k) => k.startsWith('snz_'))!;
      expect(key).toBeTruthy();
      props.setProperty(key, JSON.stringify({ ...JSON.parse(props.getProperty(key)!), dueMs: Date.now() - 1000 }));
      const sent = () =>
        e.tgCalls
          .filter((c) => c.method === 'sendMessage' && String(c.payload.text).includes('Повторное напоминание'))
          .map((c) => String(c.payload.text));
      return { e, cb, props, key, sent };
    }

    it('D08: skips snooze if task is done', () => {
      const { e, cb, sent } = setupSnooze();
      cb('done');
      e.ctx.checkUpcomingSlotsTrigger();
      expect(sent().length).toBe(0);
    });

    it('D08: skips snooze if task is deleted', () => {
      const { e, sent } = setupSnooze();
      e.setState({ ...e.getState(), tasks: [], deletedIds: ['t1'] });
      e.ctx.checkUpcomingSlotsTrigger();
      expect(sent().length).toBe(0);
    });

    it('D08: sends updated title if task was renamed', () => {
      const { e, sent } = setupSnooze();
      e.setState({ ...e.getState(), tasks: [{ ...e.getState().tasks[0], title: 'New title' }] });
      e.ctx.checkUpcomingSlotsTrigger();
      expect(sent().length).toBe(1);
      expect(sent()[0]).toContain('New title');
      expect(sent()[0]).not.toContain('Old title');
    });

    it('D09: overlapping trigger runs send snoozed reminder only once', () => {
      const { e, sent } = setupSnooze();
      const origFetch = e.ctx.UrlFetchApp.fetch;
      let reentered = false;
      e.ctx.UrlFetchApp.fetch = (url: string, opts: unknown) => {
        if (url.includes('/sendMessage') && !reentered) {
          reentered = true;
          e.ctx.checkUpcomingSlotsTrigger();
        }
        return origFetch(url, opts);
      };
      e.ctx.checkUpcomingSlotsTrigger();
      expect(sent().length).toBe(1);
    });

    it('D09: preserves retry on transient 503 failure', () => {
      const { e, props, key, sent } = setupSnooze();
      const origFetch = e.ctx.UrlFetchApp.fetch;
      e.ctx.UrlFetchApp.fetch = (url: string, opts: unknown) => {
        if (url.includes('/sendMessage')) {
          return { getResponseCode: () => 503, getContentText: () => JSON.stringify({ ok: false }) };
        }
        return origFetch(url, opts);
      };
      e.ctx.checkUpcomingSlotsTrigger();
      expect(props.getProperty(key)).toBeTruthy();
      expect(sent().length).toBe(0);

      e.ctx.UrlFetchApp.fetch = origFetch;
      e.ctx.checkUpcomingSlotsTrigger();
      expect(sent().length).toBe(1);
      expect(props.getProperty(key)).toBeNull();
    });

    it('D09: recovers after handler crash/interruption once claim lease expires', () => {
      const { e, props, key, sent } = setupSnooze();
      const origFetch = e.ctx.UrlFetchApp.fetch;
      // Simulate abrupt crash during sendMessage (no cleanup runs)
      e.ctx.UrlFetchApp.fetch = (url: string, opts: unknown) => {
        if (url.includes('/sendMessage')) {
          throw new Error('Simulated GAS execution timeout');
        }
        return origFetch(url, opts);
      };
      expect(() => e.ctx.checkUpcomingSlotsTrigger()).toThrow('Simulated GAS execution timeout');

      // While lease is active, another overlapping tick must NOT duplicate
      e.ctx.UrlFetchApp.fetch = origFetch;
      e.ctx.checkUpcomingSlotsTrigger();
      expect(sent().length).toBe(0);

      // Once lease expires after an uncertain HTTP throw, auto-tick must NOT blindly duplicate;
      // explicit manual reconciliation via retryUncertainSnooze delivers once and clears the property.
      const raw = JSON.parse(props.getProperty(key)!);
      expect(raw.deliveryState).toBe('uncertain');
      props.setProperty(key, JSON.stringify({ ...raw, claimExpiresAt: Date.now() - 1000 }));
      e.ctx.checkUpcomingSlotsTrigger();
      expect(sent().length).toBe(0);

      expect(e.ctx.retryUncertainSnooze(key).ok).toBe(true);
      e.ctx.checkUpcomingSlotsTrigger();
      expect(sent().length).toBe(1);
      expect(props.getProperty(key)).toBeNull();
    });
  });

  describe('D10-GAS: multi-day recurring events without COUNT cross into window start', () => {
    it('expands INTERVAL=10 and WEEKLY;INTERVAL=2 spanning into 2030-01-01 without duplicates', () => {
      const e = createGasEnv();
      const icsDaily = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:prev-2d',
        'SUMMARY:Long Daily',
        'DTSTART:20291230T230000',
        'DTEND:20300101T010000',
        'RRULE:FREQ=DAILY;INTERVAL=10',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');
      const resDaily = e.ctx.parseIcs16Days(icsDaily, '2030-01-01', 5);
      expect(resDaily.map((x: { date: string; startTime: string; endTime: string }) => [x.date, x.startTime, x.endTime])).toEqual([
        ['2030-01-01', '00:00', '01:00'],
      ]);

      const icsWeekly = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:prev-wk',
        'SUMMARY:Long Weekly',
        'DTSTART:20291230T230000',
        'DTEND:20300101T010000',
        'RRULE:FREQ=WEEKLY;INTERVAL=2',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');
      const resWeekly = e.ctx.parseIcs16Days(icsWeekly, '2030-01-01', 5);
      expect(resWeekly.map((x: { date: string; startTime: string; endTime: string }) => [x.date, x.startTime, x.endTime])).toEqual([
        ['2030-01-01', '00:00', '01:00'],
      ]);
    });
  });

  describe('D11: restoredOps requires bound opId in batch and non-future deletedEpoch', () => {
    const t1 = { id: 't1', title: 'Task 1', date: '2030-01-02', done: false };
    const t2 = { id: 't2', title: 'Task 2', date: '2030-01-02', done: false };
    const t3 = { id: 't3', title: 'Task 3', date: '2030-01-02', done: false };

    it('rejects unbound opId and future deletedEpoch, accepts valid restore', () => {
      for (const scenario of ['unbound', 'future', 'valid'] as const) {
        const e = createGasEnv({
          initialState: { revision: 10, deletedIds: ['t1'], deletedEpochs: { t1: 10 }, tasks: [] },
        });
        const res = postPush(e, {
          baseRevision: 10,
          opIds: ['op-valid'],
          restoredOps: [
            {
              entityId: 't1',
              opId: scenario === 'unbound' ? 'op-other' : 'op-valid',
              deletedEpoch: scenario === 'future' ? 11 : 10,
            },
          ],
          state: { tasks: [t1] },
        });
        expect(res.ok).toBe(true);
        expect(e.getState().tasks.length).toBe(scenario === 'valid' ? 1 : 0);
        if (scenario !== 'valid') {
          expect(res.ignoredRestoredIds).toContain('t1');
        }
      }
    });

    it('handles mixed batch: valid restore succeeds while unbound and future intents are ignored', () => {
      const e = createGasEnv({
        initialState: {
          revision: 10,
          deletedIds: ['t1', 't2', 't3'],
          deletedEpochs: { t1: 10, t2: 10, t3: 10 },
          tasks: [],
        },
      });
      const res = postPush(e, {
        baseRevision: 10,
        opIds: ['op-ok', 'op-future'],
        restoredOps: [
          { entityId: 't1', opId: 'op-ok', deletedEpoch: 10 },
          { entityId: 't2', opId: 'op-unbound', deletedEpoch: 10 },
          { entityId: 't3', opId: 'op-future', deletedEpoch: 15 },
        ],
        state: { tasks: [t1, t2, t3] },
      });
      expect(res.ok).toBe(true);
      expect(e.getState().tasks.map((x: { id: string }) => x.id)).toEqual(['t1']);
      expect(res.ignoredRestoredIds).toEqual(expect.arrayContaining(['t2', 't3']));
      expect(res.ignoredRestoredIds).not.toContain('t1');
    });
  });

  describe('D12: icloud.retryFailed strict uids filter validation', () => {
    function setupPending() {
      const e = createGasEnv();
      e.setState({
        ...e.getState(),
        icloudPending: ['a', 'b'].map((uid) => ({
          uid,
          op: 'put',
          opId: uid,
          attempts: 2,
          nextRetryAt: Date.now() + 500000,
          title: 'test',
          date: '2030-01-02',
          startTime: '11:00',
          endTime: '12:00',
        })),
      });
      return e;
    }

    it('omitted uids retries all', () => {
      const e = setupPending();
      const res = postPush(e, { action: 'icloud.retryFailed' });
      expect(res.ok).toBe(true);
      expect(e.icloudCalls.length).toBe(2);
    });

    it('explicit null, empty array, or blank element triggers 0 sends', () => {
      for (const uids of [null, [], ['b', ' '], ['no-match']]) {
        const e = setupPending();
        const res = postPush(e, { action: 'icloud.retryFailed', uids });
        expect(e.icloudCalls.length).toBe(0);
        if (uids === null || (Array.isArray(uids) && uids.includes(' '))) {
          expect(res.ok).toBe(false);
        }
      }
    });

    it('deduplicates repeated uids ["b", "b"] into a single send', () => {
      const e = setupPending();
      const res = postPush(e, { action: 'icloud.retryFailed', uids: ['b', 'b'] });
      expect(res.ok).toBe(true);
      expect(e.icloudCalls.length).toBe(1);
    });
  });
});
