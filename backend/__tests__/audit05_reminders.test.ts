import { describe, expect, it } from 'vitest';
import { createGasEnv } from './helpers/gasEnv';

function prepareSnooze() {
  const e = createGasEnv({
    initialState: {
      tasks: [{ id: 't1', title: 'Old title', date: '2030-04-20', startTime: '16:00', endTime: '17:00', done: false }],
    },
  });
  e.ctx.handleTelegramUpdate(
    {
      callback_query: {
        id: 'snz',
        data: 'snz:tk:t1',
        message: { chat: { id: Number(e.cfg.telegramChatId) }, message_id: 50 },
      },
    },
    e.cfg
  );
  const props = e.ctx.PropertiesService.getScriptProperties();
  const k = Object.keys(props.getProperties()).find((x) => x.startsWith('snz_'))!;
  expect(k).toBeTruthy();
  props.setProperty(k, JSON.stringify({ ...JSON.parse(props.getProperty(k)!), dueMs: Date.now() - 1000 }));
  const tick = () => e.ctx.checkUpcomingSlotsTrigger();
  const sent = () =>
    e.tgCalls
      .filter((c) => c.method === 'sendMessage' && String(c.payload.text).includes('Повторное напоминание'))
      .map((c) => String(c.payload.text));
  return { e, props, k, tick, sent };
}

describe('Audit #5 P2: Telegram snooze reminder queue safety', () => {
  it('preserves snooze record on transient setProperty failure and delivers once on next tick', () => {
    const { e, props, k, tick, sent } = prepareSnooze();
    e.ctx.PropertiesService.getScriptProperties = () => props;
    const origSet = props.setProperty.bind(props);
    let fired = false;
    props.setProperty = (name: string, value: string) => {
      if (!fired && name === k) {
        fired = true;
        throw new Error('temporary store failure');
      }
      return origSet(name, value);
    };

    tick();
    expect(fired).toBe(true);
    expect(sent()).toHaveLength(0);
    expect(props.getProperty(k)).toBeTruthy();

    props.setProperty = origSet;
    tick();
    expect(sent()).toHaveLength(1);
    expect(props.getProperty(k)).toBeNull();
  });

  it('does not duplicate send when lease expires while worker is still in-flight', () => {
    const { e, props, k, tick, sent } = prepareSnooze();
    e.ctx.PropertiesService.getScriptProperties = () => props;
    const origSet = props.setProperty.bind(props);
    const origFetch = e.ctx.UrlFetchApp.fetch;
    let fired = false;
    e.ctx.UrlFetchApp.fetch = (url: string, opts: unknown) => {
      if (!fired && url.includes('/sendMessage')) {
        fired = true;
        origSet(k, JSON.stringify({ ...JSON.parse(props.getProperty(k)!), claimExpiresAt: Date.now() - 1 }));
        tick();
      }
      return origFetch(url, opts);
    };

    tick();
    e.ctx.UrlFetchApp.fetch = origFetch;
    tick();
    expect(fired).toBe(true);
    expect(sent()).toHaveLength(1);
    expect(props.getProperty(k)).toBeNull();
  });

  it('retries after confirmed HTTP 503 failure and delivers once on recovery', () => {
    const { e, props, k, tick, sent } = prepareSnooze();
    const origFetch = e.ctx.UrlFetchApp.fetch;
    let failTick = true;
    e.ctx.UrlFetchApp.fetch = (url: string, opts: unknown) => {
      if (failTick && url.includes('/sendMessage')) {
        return { getResponseCode: () => 503, getContentText: () => '{"ok":false,"error_code":503}' };
      }
      return origFetch(url, opts);
    };

    tick();
    expect(sent()).toHaveLength(0);
    expect(props.getProperty(k)).toBeTruthy();
    const after503 = JSON.parse(props.getProperty(k)!);
    expect(after503.deliveryState).toBe('retry');
    expect(after503.claimToken).toBeUndefined();

    failTick = false;
    tick();
    expect(sent()).toHaveLength(1);
    expect(props.getProperty(k)).toBeNull();
  });

  it('quarantines explicitly uncertain record without blind duplicate send', () => {
    const { e, props, k, tick, sent } = prepareSnooze();
    const cur = JSON.parse(props.getProperty(k)!);
    props.setProperty(
      k,
      JSON.stringify({
        ...cur,
        claimToken: 'crashed-worker',
        claimExpiresAt: Date.now() - 5000,
        deliveryState: 'uncertain',
      })
    );

    tick();
    expect(sent()).toHaveLength(0);
  });
});
