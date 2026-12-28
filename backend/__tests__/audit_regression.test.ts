import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGasEnv } from './helpers/gasEnv';
import { normalizeState as normalizeAudit } from '../../src/lib/storage';
import { parseNaturalRussianTask as parseAudit } from '../../src/lib/nlp';

const fixtures = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'shared/fixtures/dayhq-fixtures.json'), 'utf8')
);

describe('Day HQ — проверки после аудита (8 базовых + расширенные сценарии)', () => {
  const send = (env: ReturnType<typeof createGasEnv>, state: object, extra: object = {}) => {
    const contents = JSON.stringify({ action: 'push', key: env.cfg.secretKey, state, ...extra });
    return JSON.parse(env.ctx.doPost({ postData: { contents } }).getContent());
  };

  // --- 8 проверок из аудита ---
  it('1. сохраняет пустой список привычек на клиенте (P2 #6)', () => {
    expect(normalizeAudit({ habits: [] }).habits).toEqual([]);
  });

  it('2. удаляет последнюю привычку на сервере (P2 #6)', () => {
    const e = createGasEnv({ initialState: { habits: [{ id: 'last' }] } });
    const res = send(e, { revision: 11, habits: [], deletedIds: ['last'] });
    expect(res.ok).toBe(true);
    expect(e.getState().habits).toEqual([]);
  });

  for (const success of [true, false]) {
    it('3/4. оставляет правку B после ответа A, успех A = ' + success + ' (P1 #2)', () => {
      const c = createGasEnv().ctx;
      const a = { uid: 'x', op: 'put', title: 'A', opId: 'a' };
      const b = { ...a, title: 'B', opId: 'b' };
      const queue = c.mergeIcloudPending([a], [b]);
      const result = {
        doneUids: success ? { x: 'a' } : {},
        failedByUid: success ? {} : { x: { ...a, attempts: 1 } },
        sentByUid: { x: a },
      };
      expect(c.applyFlushResultToPending(queue, result)).toMatchObject([{ title: 'B' }]);
    });
  }

  it('5. не теряет начало очереди при 101 операции (P1 #2)', () => {
    const c = createGasEnv().ctx;
    const ops = Array.from({ length: 101 }, (_, i) => ({ uid: 'e' + i, op: 'delete' }));
    const merged = c.mergeIcloudPending([], ops);
    expect(merged).toHaveLength(101);
    expect(merged[0].uid).toBe('e0');
    expect(merged[100].uid).toBe('e100');
  });

  it('6. не возвращает давно удалённую задачу со старого клиента (P1 #3)', () => {
    const e = createGasEnv({ initialState: { revision: 10, tasks: [{ id: 'd0' }] } });
    const r1 = send(e, { revision: 11, deletedIds: Array.from({ length: 301 }, (_, i) => 'd' + i) });
    expect(r1.ok).toBe(true);
    expect(e.getState().minSupportedRevision).toBeGreaterThan(10);

    const r2 = send(e, { revision: 3, tasks: [{ id: 'd0', title: 'old' }] });
    expect(r2.ok).toBe(false);
    expect(r2.code).toBe('STALE_REVISION');
    expect(r2.requireResync).toBe(true);
    expect(e.getState().tasks.some((t: { id: string }) => t.id === 'd0')).toBe(false);
  });

  it('7. не переносит задачу поверх события на весь день и снимает старый слот в iCloud (P1 #4)', () => {
    const c = createGasEnv().ctx;
    const date = c.fmtISO(c.addDaysDate(new Date(), 1));
    const e = createGasEnv({
      initialState: {
        customEvents: [{ id: 'cal', date, startTime: '00:00', endTime: '23:59' }],
        tasks: [
          {
            id: 'todo',
            date: '2020-01-01',
            startTime: '11:00',
            endTime: '12:00',
            title: 'test',
            done: false,
          },
        ],
      },
    });
    e.ctx.eveningCloudWrapTrigger();
    const t = e.getState().tasks[0];
    expect(t.date === date && Boolean(t.startTime)).toBe(false);
    expect(e.icloudCalls.some((call) => call.method === 'DELETE')).toBe(true);
  });

  it('8. исключает нулевую длительность в конце дня 23:59 (P2 #8)', () => {
    const t = parseAudit('Читать завтра в 23:59', '2026-12-28T07:00:00Z', 'Учёба');
    expect(Boolean(t.startTime && t.startTime === t.endTime)).toBe(false);
    expect(t.startTime).toBeUndefined();
    expect(t.needsTimeClarification).toBe(true);
  });

  // --- Расширенные обязательные сценарии ---
  it('снятие времени задачи с сохранением ID генерирует DELETE в iCloud (P1 #4)', () => {
    const e = createGasEnv({
      initialState: {
        revision: 10,
        tasks: [
          {
            id: 'tsk-move',
            title: 'Макет',
            date: '2026-12-28',
            startTime: '10:00',
            endTime: '11:00',
            done: false,
            updatedAt: '2026-12-28T08:00:00.000Z',
          },
        ],
      },
    });
    const r1 = send(e, {
      revision: 11,
      tasks: [
        {
          id: 'tsk-move',
          title: 'Макет',
          date: '2026-12-28',
          startTime: '12:00',
          endTime: '13:00',
          done: false,
          updatedAt: '2026-12-28T09:00:00.000Z',
        },
      ],
    });
    expect(r1.ok).toBe(true);
    const putCountAfterFirst = e.icloudCalls.filter((x) => x.method === 'PUT').length;
    expect(putCountAfterFirst).toBe(1);

    // Повтор одинакового состояния не создаёт второй PUT
    send(e, {
      revision: 12,
      tasks: [
        {
          id: 'tsk-move',
          title: 'Макет',
          date: '2026-12-28',
          startTime: '12:00',
          endTime: '13:00',
          done: false,
          updatedAt: '2026-12-28T09:00:00.000Z',
        },
      ],
    });
    expect(e.icloudCalls.filter((x) => x.method === 'PUT').length).toBe(1);

    // Снятие времени удаляет событие в iCloud, задача остаётся
    send(e, {
      revision: 13,
      tasks: [
        {
          id: 'tsk-move',
          title: 'Макет',
          date: '2026-12-28',
          done: false,
          updatedAt: '2026-12-28T10:00:00.000Z',
        },
      ],
    });
    expect(e.icloudCalls.some((x) => x.method === 'DELETE')).toBe(true);
    expect(e.getState().tasks.some((t: { id: string }) => t.id === 'tsk-move')).toBe(true);
  });

  it('smart.add: переживает очистку кэша при повторе requestId и восстанавливает CalDAV из очереди (P1 #5)', () => {
    const e = createGasEnv({ failIcloud: true });
    const reqBody = JSON.stringify({
      action: 'smart.add',
      key: e.cfg.secretKey,
      text: 'Собрать макет сегодня в 15:00',
      requestId: 'req-durable-1',
    });
    const r1 = JSON.parse(e.ctx.doPost({ postData: { contents: reqBody } }).getContent());
    expect(r1.ok).toBe(true);
    expect(r1.usedAi).toBe(true);
    expect(r1.results[0].icloudOk).toBe(false);
    expect(r1.results[0].icloudStatus).toBe('pending_icloud');
    expect(e.getState().icloudPending.length).toBe(1);

    // Очищаем CacheService (эмуляция сброса кэша GAS) и повторяем с тем же requestId
    e.clearCache();
    const r2 = JSON.parse(e.ctx.doPost({ postData: { contents: reqBody } }).getContent());
    expect(r2.ok).toBe(true);
    expect(r2.deduped).toBe(true);
    expect(e.getState().tasks.length).toBe(1);

    // Восстановление iCloud: очередь сама дожимает запись
    e.setFailIcloud(false);
    const flushOut = e.ctx.flushIcloudPendingStandalone();
    expect(flushOut.ok).toBe(true);
    expect(e.getState().icloudPending.length).toBe(0);
  });

  it('независимая очередь iCloud восстанавливается при отключённом Telegram (P2 #13)', () => {
    const e = createGasEnv({
      disableTelegram: true,
      initialState: {
        icloudPending: [
          {
            op: 'put',
            opId: 'op-offline-1',
            uid: 'tsk-1',
            title: '▫️ Задача',
            date: '2026-12-28',
            startTime: '14:00',
            endTime: '15:00',
            attempts: 1,
          },
        ],
      },
    });
    e.ctx.checkUpcomingSlotsTrigger();
    expect(e.icloudCalls.some((x) => x.method === 'PUT')).toBe(true);
    expect(e.getState().icloudPending).toHaveLength(0);
    expect(e.tgCalls).toHaveLength(0);
  });

  it('старая кнопка Telegram после полуночи не меняет сегодняшний журнал привычек (P2 #12)', () => {
    const e = createGasEnv({
      initialState: {
        habits: [{ id: 'h-sleep', title: 'Сон', frequency: 'daily', targetPerWeek: 7, hidden: false }],
        habitLogs: {},
      },
    });
    const todayIso = e.ctx.fmtISO(new Date());
    const yesterdayIso = e.ctx.fmtISO(e.ctx.addDaysDate(new Date(), -1));

    // Клавиатура кодирует дату
    const kb = e.ctx.buildHabitsKeyboard(e.getState(), yesterdayIso);
    expect(kb.inline_keyboard[0][0].callback_data).toBe(`hab:${yesterdayIso}:h-sleep`);

    // Нажатие вчерашней кнопки сегодня НЕ мутирует сегодня
    e.ctx.handleTelegramUpdate(
      {
        callback_query: {
          id: 'cb-1',
          data: `hab:${yesterdayIso}:h-sleep`,
          message: { chat: { id: 99999 }, message_id: 42 },
        },
      },
      e.cfg
    );
    expect(e.getState().habitLogs[todayIso] || []).toEqual([]);
    expect(e.getState().habitLogs[yesterdayIso] || []).toEqual([]);

    // Явное подтверждение вчерашней даты записывает строго в вчера
    e.ctx.handleTelegramUpdate(
      {
        callback_query: {
          id: 'cb-2',
          data: `habc:${yesterdayIso}:h-sleep`,
          message: { chat: { id: 99999 }, message_id: 42 },
        },
      },
      e.cfg
    );
    expect(e.getState().habitLogs[yesterdayIso]).toContain('h-sleep');
    expect(e.getState().habitLogs[todayIso] || []).toEqual([]);
  });

  it('объединяет независимые поля одной задачи с двух устройств (field-level merge)', () => {
    const e = createGasEnv({
      initialState: {
        revision: 10,
        tasks: [
          {
            id: 'tsk-merge',
            title: 'План этажа',
            date: '2026-12-28',
            startTime: '12:00',
            endTime: '13:00',
            done: false,
            updatedAt: '2026-12-28T09:00:00.000Z',
            fieldUpdatedAt: {
              title: '2026-12-28T08:00:00.000Z',
              startTime: '2026-12-28T09:00:00.000Z',
              endTime: '2026-12-28T09:00:00.000Z',
            },
          },
        ],
      },
    });
    const r = send(e, {
      revision: 10,
      tasks: [
        {
          id: 'tsk-merge',
          title: 'План этажа (финал)',
          date: '2026-12-28',
          startTime: '10:00',
          endTime: '11:00',
          done: false,
          updatedAt: '2026-12-28T09:05:00.000Z',
          fieldUpdatedAt: {
            title: '2026-12-28T09:05:00.000Z',
            startTime: '2026-12-28T08:00:00.000Z',
            endTime: '2026-12-28T08:00:00.000Z',
          },
        },
      ],
    });
    expect(r.ok).toBe(true);
    const merged = e.getState().tasks.find((t: { id: string }) => t.id === 'tsk-merge');
    expect(merged.title).toBe('План этажа (финал)');
    expect(merged.startTime).toBe('12:00');
    expect(merged.endTime).toBe('13:00');
  });

  it('action=revision возвращает лёгкий ответ без полного снимка', () => {
    const e = createGasEnv({ initialState: { revision: 42 } });
    const res = JSON.parse(
      e.ctx
        .doPost({
          postData: { contents: JSON.stringify({ action: 'revision', key: e.cfg.secretKey }) },
        })
        .getContent()
    );
    expect(res.ok).toBe(true);
    expect(res.revision).toBe(42);
    expect(res.state).toBeUndefined();
  });

  it('GAS parseIcs16Days совпадает со всеми общими ICS-фикстурами (P2 #7)', () => {
    const c = createGasEnv().ctx;
    for (const tc of fixtures.icsCases) {
      const parsed = c.parseIcs16Days(tc.ics, tc.windowStart, tc.daysAhead);
      if (tc.expectedDates) {
        expect(parsed.map((x: { date: string }) => x.date), tc.name).toEqual(tc.expectedDates);
      }
      if (tc.expectedEvents) {
        expect(
          parsed.map((x: { date: string; startTime: string; endTime: string; title: string }) => ({
            date: x.date,
            startTime: x.startTime,
            endTime: x.endTime,
            title: x.title,
          })),
          tc.name
        ).toEqual(tc.expectedEvents);
      }
    }
  });
});
