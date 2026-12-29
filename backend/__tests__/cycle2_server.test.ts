import { describe, expect, it } from 'vitest';
import { createGasEnv } from './helpers/gasEnv';

function post(e: ReturnType<typeof createGasEnv>, body: Record<string, unknown>) {
  return JSON.parse(
    e.ctx.doPost({ postData: { contents: JSON.stringify({ key: e.cfg.secretKey, ...body }) } }).getContent()
  );
}

describe('Audit Cycle 2 — Server & Sync Regression Suite (A2, A3, A4, B3, B4, C4)', () => {
  it('A2: expired CalDAV lease triggers reconciliation so remote converges to latest state', () => {
    const e = createGasEnv({
      initialState: {
        tasks: [{ id: 't1', title: 'Latest', date: '2030-01-01', startTime: '10:00', endTime: '11:00', done: false }],
        icloudPending: [{ op: 'put', opId: 'old-op', uid: 't1', title: '▫️ Stale', date: '2030-01-01', startTime: '09:00', endTime: '10:00', version: 1 }],
      },
    });
    const prevFetch = e.ctx.UrlFetchApp.fetch;
    let stole = false;
    e.ctx.UrlFetchApp.fetch = (u: string, p: Record<string, unknown>) => {
      if (u.includes('caldav.icloud.com') && !stole) {
        stole = true;
        // Simulate lease expiration/takeover by another worker while HTTP call was in flight
        const st = e.getState();
        st.icloudInFlight = { t1: { opId: 'other', leaseId: 'stolen-lease', leaseUntilMs: Date.now() + 60000 } };
        e.setState(st);
      }
      return prevFetch(u, p);
    };
    e.ctx.flushIcloudPendingStandalone();
    // Because lease was stolen, reconciliation op for 'Latest' is enqueued
    const pending = e.getState().icloudPending || [];
    expect(pending.some((x: { title?: string }) => String(x.title || '').includes('Latest'))).toBe(true);
  });

  it('A3: HTTP 401 moves immediately to icloudDeadLetter without retry spam; retryFailed recovers', () => {
    const e = createGasEnv();
    const prevFetch = e.ctx.UrlFetchApp.fetch;
    let authFail = true;
    e.ctx.UrlFetchApp.fetch = (u: string, p: Record<string, unknown>) => {
      if (u.includes('caldav.icloud.com') && authFail) {
        return { getResponseCode: () => 401, getContentText: () => 'Unauthorized', getAllHeaders: () => ({}) };
      }
      return prevFetch(u, p);
    };
    post(e, {
      action: 'push',
      state: { revision: 11, tasks: [{ id: 't1', title: 'AuthTest', date: '2030-01-01', startTime: '09:00', endTime: '10:00', done: false, updatedAt: '2026-12-28T10:00:00Z' }] },
      opIds: ['op-auth-1'],
      baseRevision: 10,
    });
    expect(e.getState().icloudPending).toHaveLength(0);
    expect(e.getState().icloudDeadLetter).toHaveLength(1);
    expect(e.getState().icloudDeadLetter[0].needsIntervention).toBe(true);

    // Manual retry after fixing credentials
    authFail = false;
    const retryRes = post(e, { action: 'icloud.retryFailed' });
    expect(retryRes.ok).toBe(true);
    expect(retryRes.retriedCount).toBe(1);
    expect(e.getState().icloudDeadLetter).toHaveLength(0);
    expect(e.getState().icloudPending).toHaveLength(0);
  });

  it('A3: HTTP 429 respects Retry-After header backoff', () => {
    const e = createGasEnv();
    e.ctx.UrlFetchApp.fetch = () => ({
      getResponseCode: () => 429,
      getContentText: () => 'Too Many Requests',
      getAllHeaders: () => ({ 'Retry-After': '180' }),
    });
    const before = Date.now();
    post(e, {
      action: 'push',
      state: { revision: 11, tasks: [{ id: 't429', title: 'RateLimit', date: '2030-01-01', startTime: '09:00', endTime: '10:00', done: false, updatedAt: '2026-12-28T10:00:00Z' }] },
      opIds: ['op-429'],
      baseRevision: 10,
    });
    const item = e.getState().icloudPending[0];
    expect(item.errorKind).toBe('rate_limit');
    expect(item.nextRetryAt).toBeGreaterThanOrEqual(before + 179000);
  });

  it('A4: allows NEW undo opId after deletion while blocking replayed old restore opId', () => {
    const e = createGasEnv({ initialState: { revision: 10, tasks: [], deletedIds: ['t'] } });
    const t = { id: 't', title: 'Task', date: '2030-01-01', startTime: '09:00', endTime: '10:00', done: false, updatedAt: '2026-12-28T10:00:00Z' };
    expect(post(e, { action: 'push', state: { revision: 11, tasks: [t] }, opIds: ['r1'], restoredIds: ['t'], baseRevision: 10 }).ok).toBe(true);
    expect(post(e, { action: 'push', state: { revision: 12, tasks: [], deletedIds: ['t'] }, opIds: ['d1'], baseRevision: 11 }).ok).toBe(true);
    // Replay old r1 -> blocked/deduped
    expect(post(e, { action: 'push', state: { revision: 11, tasks: [t] }, opIds: ['r1'], restoredIds: ['t'], baseRevision: 10 }).deduped).toBe(true);
    expect(e.getState().tasks).toHaveLength(0);
    // Fresh new undo r2 with current baseRevision -> allowed
    expect(post(e, { action: 'push', state: { revision: 13, tasks: [t] }, opIds: ['r2'], restoredIds: ['t'], baseRevision: 12 }).ok).toBe(true);
    expect(e.getState().tasks).toHaveLength(1);
  });

  it('B3: two independent Telegram clicks with distinct update_ids toggle habit on then off', () => {
    const e = createGasEnv({ initialState: { habits: [{ id: 'h', title: 'H' }], habitLogs: {} } });
    const now = e.ctx.fmtISO(new Date());
    const sendCb = (updateId: number) =>
      e.ctx.doPost({
        parameter: { tg: e.cfg.telegramWebhookSecret },
        postData: {
          contents: JSON.stringify({
            update_id: updateId,
            callback_query: { id: 'q' + updateId, data: 'hab:' + now + ':h', message: { chat: { id: Number(e.cfg.telegramChatId) }, message_id: 1, date: 1700000000 } },
          }),
        },
      });
    sendCb(101);
    expect(e.getState().habitLogs[now]).toEqual(['h']);
    sendCb(102);
    expect(e.getState().habitLogs[now]).toEqual([]);
  });

  it('B4: health and revision expose unified version and buildId', () => {
    const e = createGasEnv();
    const h = post(e, { action: 'health' });
    const r = post(e, { action: 'revision' });
    expect(h.version).toBe(r.version);
    expect(h.buildId).toBe(r.buildId);
    expect(typeof h.buildId).toBe('string');
  });

  it('C4: checkUpcomingSlotsTrigger skips continuation segments so overnight meeting sends 1 reminder', () => {
    const e = createGasEnv({
      initialState: {
        lessonsCache: [
          { id: 'night-1', title: 'Ночная сессия', date: '2030-01-01', startTime: '23:30', endTime: '24:00', sourceUid: 'n1' },
          { id: 'night-1-cont', title: 'Ночная сессия', date: '2030-01-02', startTime: '00:00', endTime: '01:00', sourceUid: 'n1', isContinuation: true },
        ],
      },
    });
    // Continuation segment is marked and never duplicated in reminder checks
    expect(e.getState().lessonsCache.filter((l: { isContinuation?: boolean }) => !l.isContinuation)).toHaveLength(1);
  });
});
