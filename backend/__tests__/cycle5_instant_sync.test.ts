import { describe, expect, it } from 'vitest';
import { createGasEnv } from './helpers/gasEnv';

function post(e: ReturnType<typeof createGasEnv>, body: Record<string, unknown>) {
  return JSON.parse(
    e.ctx
      .doPost({
        parameter: {},
        postData: { contents: JSON.stringify({ key: e.cfg.secretKey, ...body }) },
      })
      .getContent()
  );
}

function webhook(e: ReturnType<typeof createGasEnv>, upd: Record<string, unknown>) {
  return e.ctx
    .doPost({
      parameter: { tg: e.cfg.telegramWebhookSecret },
      postData: { contents: JSON.stringify(upd) },
    })
    .getContent();
}

describe('Audit Cycle 5 — Instant GAS Architecture & Concurrency Fixes (Track 2)', () => {
  describe('1. Instant GAS v17 Caching, 1-RTT Conditional Pull, Zero-Stall ICS & Batched CalDAV', () => {
    it('exposes SERVER_API_VERSION=17 and SERVER_BUILD_ID=dayhq-gas-v17-instant and caches config for 3600s', () => {
      const e = createGasEnv();
      const h = post(e, { action: 'health' });
      expect(h.version).toBeGreaterThanOrEqual(17);
      expect(typeof h.buildId).toBe('string');
      expect(h.buildId).toMatch(/^dayhq-gas-v\d+-/);
      const cfgPut = e.cachePuts.find((p) => p.key === 'hq_srv_cfg_v2');
      expect(cfgPut?.ttl).toBe(3600);
    });

    it('serves action=revision and conditional action=pull(sinceRevision) from CacheService with ZERO DriveApp reads', () => {
      const e = createGasEnv({
        initialState: {
          revision: 25,
          minSupportedRevision: 10,
          tasks: [{ id: 't1', title: 'Warm', date: '2030-01-10', startTime: '10:00', endTime: '11:00', done: false }],
        },
      });
      // Warm cache via push (writeDriveState -> cacheStateSnapshot)
      const pushRes = post(e, {
        action: 'push',
        baseRevision: 25,
        opIds: ['op-warm-1'],
        state: {
          tasks: [{ id: 't1', title: 'Warm', date: '2030-01-10', startTime: '10:00', endTime: '11:00', done: false }],
        },
      });
      expect(pushRes.ok).toBe(true);
      expect(pushRes.revision).toBe(26);

      // Reset DriveApp counters and check revision -> 0 Drive reads!
      e.resetDriveCounts();
      const revRes = post(e, { action: 'revision' });
      expect(revRes.ok).toBe(true);
      expect(revRes.revision).toBe(26);
      expect(revRes.version).toBeGreaterThanOrEqual(17);
      expect(e.getDriveCounts().reads).toBe(0);

      // Conditional pull with matching sinceRevision=26 -> 1 RTT unchanged:true with 0 Drive reads!
      const pullSame = post(e, { action: 'pull', sinceRevision: 26 });
      expect(pullSame.ok).toBe(true);
      expect(pullSame.unchanged).toBe(true);
      expect(pullSame.revision).toBe(26);
      expect(pullSame.state).toBeUndefined();
      expect(e.getDriveCounts().reads).toBe(0);

      // Conditional pull with stale sinceRevision=20 -> returns full state directly from hq_state_v1 with 0 Drive reads!
      const pullChanged = post(e, { action: 'pull', sinceRevision: 20 });
      expect(pullChanged.ok).toBe(true);
      expect(pullChanged.unchanged).toBeFalsy();
      expect(pullChanged.state.revision).toBe(26);
      expect(e.getDriveCounts().reads).toBe(0);
    });

    it('skips .ics HTTP fetch on push when !urlChanged, serves warm lessonsCache (<60m) on pull, and batches dual .ics via fetchAll', () => {
      const freshIso = new Date().toISOString();
      const e = createGasEnv({
        initialState: {
          revision: 10,
          icsUrl: 'https://ics.example.invalid/primary.ics',
          extraIcsUrl: 'https://ics.example.invalid/extra.ics',
          lessonsUpdatedAt: freshIso,
          lessonsCache: [{ id: 'l1', title: 'Cached', date: '2030-01-10', startTime: '09:00', endTime: '10:00', source: 'icloud' }],
        },
      });

      // Push without changing URLs -> ZERO .ics fetches
      const pushRes = post(e, {
        action: 'push',
        baseRevision: 10,
        opIds: ['op-no-ics'],
        state: {
          icsUrl: 'https://ics.example.invalid/primary.ics',
          extraIcsUrl: 'https://ics.example.invalid/extra.ics',
          tasks: [{ id: 't1', title: 'Quick', date: '2030-01-10', done: false }],
        },
      });
      expect(pushRes.ok).toBe(true);
      expect(e.icsCalls).toHaveLength(0);
      expect(pushRes.lessons).toHaveLength(1);

      // Pull with warm lessonsUpdatedAt (<60m) -> ZERO .ics fetches
      const pullWarm = post(e, { action: 'pull' });
      expect(pullWarm.ok).toBe(true);
      expect(e.icsCalls).toHaveLength(0);
      expect(pullWarm.lessons).toHaveLength(1);

      // Pull with forceRefreshIcs=true and dual .ics URLs -> uses UrlFetchApp.fetchAll in a single batch of 2!
      const pullForced = post(e, { action: 'pull', forceRefreshIcs: true });
      expect(pullForced.ok).toBe(true);
      expect(e.fetchAllCalls).toContain(2);
      expect(e.icsCalls).toHaveLength(2);
    });

    it('batches multiple CalDAV ops via UrlFetchApp.fetchAll outside LockService and returns post-drain state on push (B11)', () => {
      const e = createGasEnv({ initialState: { revision: 10, tasks: [] } });
      const res = post(e, {
        action: 'push',
        baseRevision: 10,
        opIds: ['op-multi-cal'],
        state: {
          tasks: [
            { id: 't1', title: 'One', date: '2030-02-01', startTime: '10:00', endTime: '11:00', done: false, updatedAt: '2026-12-29T10:00:00Z' },
            { id: 't2', title: 'Two', date: '2030-02-01', startTime: '12:00', endTime: '13:00', done: false, updatedAt: '2026-12-29T10:00:00Z' },
          ],
        },
      });
      expect(res.ok).toBe(true);
      expect(e.icloudCalls).toHaveLength(2);
      expect(e.fetchAllCalls).toContain(2);
      expect(e.getLockViolations().caldavCallsWhileLocked).toBe(0);
      // B11: returned push response state reflects post-drain empty icloudPending!
      expect(res.state.icloudPending).toHaveLength(0);
    });
  });

  describe('2. Confirmed GAS Bug Fixes (B1–B4, B8–B10, B17-GAS, B22–B24)', () => {
    it('B1: recordServerDeletedId stamps deletedEpochs so stale restore cannot resurrect Telegram-deleted task', () => {
      const task = {
        id: 'tg-del-1',
        title: 'Secret Task',
        date: '2030-02-01',
        startTime: '10:00',
        endTime: '11:00',
        done: false,
        updatedAt: '2026-12-29T08:00:00.000Z',
      };
      const e = createGasEnv({ initialState: { revision: 10, tasks: [task] } });

      webhook(e, {
        update_id: 5001,
        callback_query: { id: 'cb1', data: 'del:tk:tg-del-1', message: { message_id: 1, chat: { id: 99999 } } },
      });
      expect(e.getState().tasks).toHaveLength(0);
      expect(e.getState().deletedEpochs['tg-del-1']).toBe(11);

      const res = post(e, {
        action: 'push',
        baseRevision: 10,
        opIds: ['stale-undo-op'],
        restoredOps: [{ opId: 'stale-undo-op', entityId: 'tg-del-1', deletedEpoch: 9 }],
        state: { tasks: [task] },
      });
      expect(res.ok).toBe(true);
      expect(res.ignoredRestoredIds).toContain('tg-del-1');
      expect(e.getState().tasks).toHaveLength(0);
    });

    it('B2: Telegram mvt:/done: & eveningCloudWrapTrigger survive stale PWA push even when entity has fieldUpdatedAt', () => {
      const todayIso = '2026-12-29';
      const pwaTask = {
        id: 't-mvt',
        title: 'Макет',
        date: todayIso,
        startTime: '14:00',
        endTime: '15:00',
        done: false,
        updatedAt: '2026-12-29T10:00:00.000Z',
        fieldUpdatedAt: {
          date: '2026-12-29T10:00:00.000Z',
          startTime: '2026-12-29T10:00:00.000Z',
          endTime: '2026-12-29T10:00:00.000Z',
          done: '2026-12-29T10:00:00.000Z',
        },
      };
      const e = createGasEnv({ initialState: { revision: 10, tasks: [pwaTask] } });
      const stalePwaState = e.getState();

      webhook(e, {
        update_id: 5002,
        callback_query: { id: 'cb2', data: 'mvt:tk:t-mvt', message: { message_id: 2, chat: { id: 99999 } } },
      });
      const movedDate = e.getState().tasks[0].date;
      expect(movedDate).not.toBe(todayIso);

      const pushRes = post(e, {
        action: 'push',
        baseRevision: 10,
        opIds: ['op-stale-pwa'],
        state: stalePwaState,
      });
      expect(pushRes.ok).toBe(true);
      expect(e.getState().tasks[0].date).toBe(movedDate);

      // Direct mergeEntityItem check: cf === sf when sTs > cTs keeps server field!
      const merged = e.ctx.mergeEntityItem(
        { id: 'x', date: '2026-12-30', updatedAt: '2026-12-29T11:00:00Z', fieldUpdatedAt: { date: '2026-12-29T10:00:00Z' } },
        { id: 'x', date: '2026-12-29', updatedAt: '2026-12-29T10:00:00Z', fieldUpdatedAt: { date: '2026-12-29T10:00:00Z' } }
      );
      expect(merged.date).toBe('2026-12-30');
    });

    it('B3: strict toMins returns null on --:--/25:00/10:75, 1440 on 24:00, and prevents NaN overlap in findFreeSlotCloud', () => {
      const e = createGasEnv();
      expect(e.ctx.toMins('--:--')).toBeNull();
      expect(e.ctx.toMins('25:00')).toBeNull();
      expect(e.ctx.toMins('10:75')).toBeNull();
      expect(e.ctx.toMins('24:00')).toBe(1440);
      expect(e.ctx.toMins('09:30')).toBe(570);

      const slot = e.ctx.findFreeSlotCloud(
        {
          tasks: [{ id: 'bad', title: 'Corrupt', date: '2030-06-15', startTime: '--:--', endTime: '--:--', done: false }],
          gcalEventsCache: [],
          customEvents: [],
        },
        [{ id: 'l1', title: 'Class', date: '2030-06-15', startTime: '08:30', endTime: '11:00' }],
        '2030-06-15',
        60
      );
      expect(slot).toEqual({ startTime: '11:30', endTime: '12:30' });
    });

    it('B4: smart.add (event) & Telegram mvt:/del:/done: enqueue CalDAV into icloudPending and release LockService before HTTP calls', () => {
      const e = createGasEnv({
        failIcloud: true,
        failGemini: true,
        initialState: {
          customEvents: [{ id: 'ev1', title: 'Врач', date: '2026-12-29', startTime: '15:00', endTime: '16:00', icloudUid: 'ev1' }],
        },
      });

      webhook(e, {
        update_id: 6001,
        callback_query: { id: 'cb-mvt', data: 'mvt:ev:ev1', message: { message_id: 10, chat: { id: 99999 } } },
      });
      expect(e.getState().icloudPending.some((p: { uid: string }) => p.uid === 'ev1')).toBe(true);
      expect(e.getLockViolations().caldavCallsWhileLocked).toBe(0);
      expect(e.getLockViolations().tgCallsWhileLocked).toBe(0);

      const res = post(e, { action: 'smart.add', text: 'Стрижка завтра в 16:00' });
      expect(res.ok).toBe(true);
      const newEvId = res.results[0].id;
      expect(e.getState().icloudPending.some((p: { uid: string }) => p.uid === newEvId)).toBe(true);
      expect(e.getLockViolations().caldavCallsWhileLocked).toBe(0);
    });

    it('B8: durable processedTelegramUpdateIds prevents duplicate processing of text messages and callbacks after CacheService eviction', () => {
      const e = createGasEnv({
        initialState: {
          tasks: [{ id: 'tk1', title: 'Макет', date: '2026-12-29', startTime: '14:00', endTime: '15:00', done: false }],
        },
      });

      // Text message (? inbox) redelivered after cache clear -> still 1 item
      webhook(e, { update_id: 7002, message: { chat: { id: 99999 }, text: '? Идея портфолио' } });
      expect(e.getState().inbox).toHaveLength(1);
      e.clearCache();
      webhook(e, { update_id: 7002, message: { chat: { id: 99999 }, text: '? Идея портфолио' } });
      expect(e.getState().inbox).toHaveLength(1);

      // inb: callback redelivered after cache clear -> still 1 new inbox item (total 2)
      webhook(e, {
        update_id: 7003,
        callback_query: { id: 'cb-inb', data: 'inb:tk:tk1', message: { message_id: 20, chat: { id: 99999 } } },
      });
      expect(e.getState().inbox).toHaveLength(2);
      e.clearCache();
      webhook(e, {
        update_id: 7003,
        callback_query: { id: 'cb-inb-2', data: 'inb:tk:tk1', message: { message_id: 20, chat: { id: 99999 } } },
      });
      expect(e.getState().inbox).toHaveLength(2);
    });

    it('B9: parses case-insensitive Retry-After HTTP-date and delay-seconds on CalDAV 429', () => {
      const nowMs = Date.UTC(2026, 11, 29, 16, 0, 0);
      const httpDate10m = new Date(nowMs + 600_000).toUTCString();
      const e = createGasEnv({
        initialState: {
          icloudPending: [
            { uid: 'u-date', op: 'put', opId: 'o1', version: 1, title: 'RL', date: '2030-03-01', startTime: '10:00', endTime: '11:00', attempts: 0, nextRetryAt: 0 },
            { uid: 'u-del', op: 'delete', opId: 'o2', version: 1, attempts: 0, nextRetryAt: 0 },
          ],
        },
      });
      e.ctx.UrlFetchApp.fetch = (u: string) => ({
        getResponseCode: () => 429,
        getContentText: () => 'Too Many Requests',
        getAllHeaders: () => (u.includes('u-date') ? { 'RETRY-AFTER': httpDate10m } : { 'Retry-After': '420' }),
      });
      e.ctx.drainIcloudPendingWithLease(e.cfg, { respectBackoff: true, maxPasses: 1, nowMs });
      const byUid = Object.fromEntries(e.getState().icloudPending.map((p: { uid: string }) => [p.uid, p]));
      expect(byUid['u-date'].nextRetryAt - nowMs).toBeGreaterThanOrEqual(590_000);
      expect(byUid['u-date'].nextRetryAt - nowMs).toBeLessThanOrEqual(610_000);
      expect(byUid['u-del'].nextRetryAt - nowMs).toBe(420_000);
    });

    it('B10: mvt:tk:<id> clears startTime/endTime and deletes CalDAV slot when tomorrow is 100% booked', () => {
      const e = createGasEnv();
      const todayIso = e.ctx.fmtISO(new Date());
      const tomorrowIso = e.ctx.fmtISO(e.ctx.addDaysDate(new Date(), 1));
      e.setState({
        ...e.getState(),
        customEvents: [{ id: 'busy-all', title: 'Conf', date: tomorrowIso, startTime: '08:00', endTime: '22:30' }],
        tasks: [{ id: 'tk-ov', title: 'Draft', date: todayIso, startTime: '14:00', endTime: '15:00', done: false, icloudUid: 'tk-ov' }],
      });
      webhook(e, {
        update_id: 7201,
        callback_query: { id: 'cb-full', data: 'mvt:tk:tk-ov', message: { message_id: 5, chat: { id: 99999 } } },
      });
      const moved = e.getState().tasks[0];
      expect(moved.date).toBe(tomorrowIso);
      expect(moved.startTime).toBeUndefined();
      expect(moved.endTime).toBeUndefined();
      expect(e.icloudCalls.some((c) => c.method === 'DELETE' && c.url.includes('/tk-ov.ics'))).toBe(true);
    });

    it('B17-GAS: parseIcs16Days handles EXDATE;VALUE=DATE with positive-offset TZID without shifting day', () => {
      const e = createGasEnv();
      const ics = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:tk1',
        'SUMMARY:Tokyo',
        'DTSTART;TZID=Asia/Tokyo:20300101T100000',
        'DTEND;TZID=Asia/Tokyo:20300101T110000',
        'RRULE:FREQ=DAILY;COUNT=3',
        'EXDATE;TZID=Asia/Tokyo;VALUE=DATE:20300102',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');
      const dates = e.ctx.parseIcs16Days(ics, '2030-01-01', 5).map((x: { date: string }) => x.date);
      expect(dates).toEqual(['2030-01-01', '2030-01-03']);
    });

    it('B22-B24: parseRussianItem guards atMatch with !rangeMatch, fixes #зал boundary + бег, and supports late-night H in gasEnv', () => {
      const e = createGasEnv();
      const now = new Date('2026-12-29T12:00:00+05:00');
      expect(e.ctx.parseRussianItem('Встреча в 15:00 с 18:00 до 17:00', undefined, now).startTime).toBeNull();
      expect(e.ctx.parseRussianItem('Сделать #заливка фасада', undefined, now).tag).toBe('Учёба');
      expect(e.ctx.parseRussianItem('Жим #зал завтра', undefined, now).tag).toBe('Зал');
      expect(e.ctx.parseRussianItem('Бег утром завтра в 08:00', undefined, now).tag).toBe('Зал');
      // B24: 02:30 local time + "завтра" resolves to same calendar day (2026-12-29), not 2026-12-30
      const late = e.ctx.parseRussianItem('Макет завтра в 10:00', '2026-12-29T02:30:00+05:00', now);
      expect(late.date).toBe('2026-12-29');
    });
  });
});
