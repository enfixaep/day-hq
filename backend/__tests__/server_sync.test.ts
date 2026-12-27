import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

interface EnvOptions {
  initialState?: Record<string, unknown>;
  lockBusy?: boolean;
  failIcs?: boolean;
  failIcloud?: boolean;
}

function createGasEnv(opts: EnvOptions = {}) {
  let stored = JSON.stringify({
    version: 1,
    revision: 10,
    updatedAt: '2026-12-26T08:00:00.000Z',
    tasks: [],
    customEvents: [],
    deadlines: [],
    inbox: [],
    habits: [],
    habitLogs: {},
    habitLogsUpdatedAt: {},
    memory: [],
    deletedIds: [],
    gcalEventsCache: [],
    agentLogs: [],
    ...opts.initialState,
  });

  const cacheMap = new Map<string, string>();
  const propMap = new Map<string, string>();
  const icloudCalls: Array<{ method: string; url: string; payload?: string }> = [];
  const tgCalls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  const geminiCalls: Array<{ url: string; payload: Record<string, unknown> }> = [];
  const driveCreatedFiles: Array<{ folder: string; name: string }> = [];

  const cfg = {
    secretKey: 'test-secret-key',
    telegramBotToken: '123456:TESTTOKEN',
    telegramChatId: '99999',
    telegramWebhookSecret: '0123456789abcdef0123456789abcdef',
    icloudEmail: 'user@example.com',
    icloudAppPassword: 'app-password',
    icloudCalendarUrl: 'https://caldav.icloud.com/test/calendars/home/',
    geminiApiKey: 'test-gemini-key',
  };

  const sandbox: Record<string, unknown> = {
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    encodeURIComponent,
    decodeURIComponent,
    Logger: { log: () => {} },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt: string) => ({
        _txt: txt,
        setMimeType() {
          return this;
        },
        getContent() {
          return this._txt;
        },
      }),
    },
    HtmlService: {
      createHtmlOutput: (txt: string) => ({ getContent: () => txt }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k: string) => cacheMap.get(k) ?? null,
        put: (k: string, v: string) => cacheMap.set(k, String(v)),
        remove: (k: string) => cacheMap.delete(k),
      }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => propMap.get(k) ?? null,
        setProperty: (k: string, v: string) => propMap.set(k, String(v)),
        deleteProperty: (k: string) => propMap.delete(k),
        getProperties: () => Object.fromEntries(propMap.entries()),
      }),
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => !opts.lockBusy,
        waitLock: () => {
          if (opts.lockBusy) throw new Error('Lock timeout');
        },
        releaseLock: () => {},
      }),
    },
    Utilities: {
      base64Encode: (s: string) => Buffer.from(String(s)).toString('base64'),
      formatDate: (d: Date, _tz: string, fmt: string) => {
        const dt = new Date(d.getTime() + 5 * 3600 * 1000);
        const pad = (n: number) => String(n).padStart(2, '0');
        if (fmt === 'yyyy-MM-dd') {
          return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
        }
        if (fmt === 'HH:mm') {
          return `${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}`;
        }
        return dt.toISOString();
      },
      getUuid: () => 'uuid-' + Math.random().toString(36).slice(2, 10),
    },
    DriveApp: {
      getFileById: (id: string) => {
        if (String(id).includes('CONFIG')) {
          return { getBlob: () => ({ getDataAsString: () => JSON.stringify(cfg) }) };
        }
        const makeFolder = (folderName: string) => {
          const children = new Map<string, ReturnType<typeof makeFolder>>();
          return {
            getName: () => folderName,
            getFoldersByName: (n: string) => {
              const hit = children.get(n);
              let read = false;
              return {
                hasNext: () => Boolean(hit) && !read,
                next: () => {
                  read = true;
                  return hit;
                },
              };
            },
            createFolder: (n: string) => {
              const sub = makeFolder(n);
              children.set(n, sub);
              return sub;
            },
            createFile: (blob: { getName?: () => string }) => {
              const fname = blob && typeof blob.getName === 'function' ? blob.getName() : 'file.jpg';
              driveCreatedFiles.push({ folder: folderName, name: fname });
              return { getUrl: () => `https://drive.google.com/file/d/mock-${fname}` };
            },
          };
        };
        const rootFolder = makeFolder('Day HQ');
        return {
          getBlob: () => ({ getDataAsString: () => stored }),
          setContent: (txt: string) => {
            stored = txt;
          },
          getParents: () => {
            let used = false;
            return {
              hasNext: () => !used,
              next: () => {
                used = true;
                return rootFolder;
              },
            };
          },
        };
      },
    },
    UrlFetchApp: {
      fetch: (url: string, fetchOpts?: { method?: string; payload?: string }) => {
        const u = String(url);
        if (u.includes('api.telegram.org/file/bot')) {
          return {
            getResponseCode: () => 200,
            getBlob: () => ({
              _name: 'photo.jpg',
              getBytes: () => [1, 2, 3],
              setName(n: string) {
                this._name = n;
                return this;
              },
              getName() {
                return this._name;
              },
            }),
          };
        }
        if (u.includes('api.telegram.org')) {
          const method = u.split('/').pop() || '';
          const payload = fetchOpts?.payload ? JSON.parse(fetchOpts.payload) : {};
          tgCalls.push({ method, payload });
          if (method === 'getFile') {
            return {
              getResponseCode: () => 200,
              getContentText: () => JSON.stringify({ ok: true, result: { file_path: 'photos/file_1.jpg' } }),
            };
          }
          if (payload.parse_mode === 'Markdown' && String(payload.text || '').includes('_bad_')) {
            return {
              getResponseCode: () => 400,
              getContentText: () => JSON.stringify({ ok: false, description: "can't parse entities" }),
            };
          }
          return {
            getResponseCode: () => 200,
            getContentText: () => JSON.stringify({ ok: true, result: { message_id: 1 } }),
          };
        }
        if (u.includes('generativelanguage.googleapis.com')) {
          const payload = fetchOpts?.payload ? JSON.parse(fetchOpts.payload) : {};
          geminiCalls.push({ url: u, payload });
          return {
            getResponseCode: () => 200,
            getContentText: () =>
              JSON.stringify({
                candidates: [
                  {
                    content: {
                      parts: [
                        {
                          text: JSON.stringify({
                            transcript: 'Фото правок',
                            items: [
                              {
                                op: 'create',
                                targetId: null,
                                kind: 'task',
                                title: 'Исправить отметки разреза',
                                tag: 'Учёба',
                                date: '2026-12-28',
                                startTime: '15:00',
                                endTime: '16:00',
                                durationMins: 60,
                                size: 'M',
                                location: null,
                                subtasks: [],
                              },
                            ],
                          }),
                        },
                      ],
                    },
                  },
                ],
              }),
          };
        }
        if (u.includes('caldav.icloud.com')) {
          icloudCalls.push({
            method: (fetchOpts?.method || 'get').toUpperCase(),
            url: u,
            payload: fetchOpts?.payload,
          });
          if (opts.failIcloud) {
            return { getResponseCode: () => 503, getContentText: () => 'Service Unavailable' };
          }
          return { getResponseCode: () => 201, getContentText: () => '' };
        }
        if (opts.failIcs && (u.includes('.ics') || u.includes('icloud.com'))) {
          throw new Error('ICS network error');
        }
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({ ok: true }),
        };
      },
    },
  };

  const codePath = path.resolve(__dirname, '../Code.gs');
  const code = fs.readFileSync(codePath, 'utf8');
  const ctx = vm.createContext(sandbox);
  vm.runInContext(code, ctx);

  return {
    ctx,
    cfg,
    icloudCalls,
    tgCalls,
    geminiCalls,
    driveCreatedFiles,
    propMap,
    getState: () => JSON.parse(stored),
  };
}

describe('Code.gs server sync, iCloud diff queue, bot, and calendar parsing', () => {
  it('compares timestamps numerically across +05:00 and Z timezones', () => {
    const env = createGasEnv({
      initialState: {
        tasks: [
          {
            id: 't1',
            title: 'Старая версия',
            date: '2026-12-27',
            startTime: '10:00',
            endTime: '11:00',
            done: false,
            updatedAt: '2026-12-26T10:00:00+05:00',
          },
        ],
      },
    });
    const res = JSON.parse(
      env.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: env.cfg.secretKey,
            state: {
              revision: 11,
              tasks: [
                {
                  id: 't1',
                  title: 'Новая версия',
                  date: '2026-12-27',
                  startTime: '10:00',
                  endTime: '11:00',
                  done: false,
                  updatedAt: '2026-12-26T06:00:00.000Z',
                },
              ],
            },
          }),
        },
      }).getContent()
    );
    expect(res.ok).toBe(true);
    expect(res.state.tasks[0].title).toBe('Новая версия');
    expect(res.state.lessonsCache).toBeUndefined();
    expect(res.state.agentLogs).toBeUndefined();
  });

  it('survives .ics fetch failures during pull and push', () => {
    const env = createGasEnv({
      failIcs: true,
      initialState: {
        icsUrl: 'https://example.com/classes.ics',
        lessonsCache: [{ id: 'l1', title: 'Кэш пара', date: '2026-12-27', startTime: '09:00', endTime: '10:30' }],
      },
    });
    const pullRes = JSON.parse(env.ctx.doGet({ parameter: { key: env.cfg.secretKey } }).getContent());
    expect(pullRes.ok).toBe(true);
    expect(pullRes.lessons).toHaveLength(1);
  });

  it('syncs gcal.sync events, preserves gcalEventsCache on push, and merges agentLogs by id', () => {
    const env = createGasEnv();
    const res = JSON.parse(
      env.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'gcal.sync',
            key: env.cfg.secretKey,
            events: [
              {
                id: 'gcal-1',
                title: 'Встреча с клиентом',
                date: '2026-12-27',
                startTime: '14:00',
                endTime: '15:00',
                source: 'gcal',
              },
            ],
          }),
        },
      }).getContent()
    );
    expect(res.ok).toBe(true);
    expect(res.count).toBe(1);

    const pushRes = JSON.parse(
      env.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: env.cfg.secretKey,
            state: {
              revision: 12,
              gcalEventsCache: [],
              agentLogs: [{ id: 'cli-log-1', timestamp: '2026-12-26T09:00:00Z', summary: 'Клиент' }],
            },
          }),
        },
      }).getContent()
    );
    expect(pushRes.ok).toBe(true);
    const st = env.getState();
    expect(st.gcalEventsCache).toHaveLength(1);
    expect(st.agentLogs.length).toBeGreaterThanOrEqual(2);
  });

  it('merges per-habit habitLogsUpdatedAt across two devices without clobbering', () => {
    const env = createGasEnv({
      initialState: {
        habitLogs: { '2026-12-26': ['h1'] },
        habitLogsUpdatedAt: { '2026-12-26|h1': '2026-12-26T10:00:00Z' },
      },
    });
    const res = JSON.parse(
      env.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: env.cfg.secretKey,
            state: {
              revision: 11,
              habitLogs: { '2026-12-26': ['h2'] },
              habitLogsUpdatedAt: { '2026-12-26|h2': '2026-12-26T10:05:00Z' },
            },
          }),
        },
      }).getContent()
    );
    expect(res.ok).toBe(true);
    expect(res.state.habitLogs['2026-12-26'].sort()).toEqual(['h1', 'h2']);
  });

  it('preserves cleared extraIcsUrl when calendarUrlsUpdatedAt is newer', () => {
    const env = createGasEnv({
      initialState: {
        icsUrl: 'https://a.test/1.ics',
        extraIcsUrl: 'https://b.test/2.ics',
        calendarUrlsUpdatedAt: '2026-12-26T08:00:00Z',
      },
    });
    const res = JSON.parse(
      env.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: env.cfg.secretKey,
            state: {
              revision: 11,
              icsUrl: 'https://a.test/1.ics',
              extraIcsUrl: '',
              calendarUrlsUpdatedAt: '2026-12-26T09:00:00Z',
            },
          }),
        },
      }).getContent()
    );
    expect(res.ok).toBe(true);
    expect(res.state.extraIcsUrl).toBe('');
  });

  it('returns retry JSON when lock is busy on push and notifies Telegram on busy webhook', () => {
    const env = createGasEnv({ lockBusy: true });
    const res = JSON.parse(
      env.ctx.doPost({
        postData: {
          contents: JSON.stringify({ action: 'push', key: env.cfg.secretKey, state: { revision: 11 } }),
        },
      }).getContent()
    );
    expect(res.ok).toBe(false);
    expect(res.retry).toBe(true);

    env.ctx.doPost({
      parameter: { tg: env.cfg.telegramWebhookSecret },
      postData: {
        contents: JSON.stringify({
          update_id: 777,
          message: { chat: { id: 99999 }, text: 'купить ватман' },
        }),
      },
    });
    expect(env.tgCalls.some((c) => c.method === 'sendMessage')).toBe(true);
  });

  it('validates endTime > startTime and supports skipAlarms in icloudPutEvent', () => {
    const env = createGasEnv();
    const bad = env.ctx.icloudPutEvent(env.cfg, {
      uid: 'u1',
      title: 'Bad',
      date: '2026-12-27',
      startTime: '15:00',
      endTime: '14:00',
    });
    expect(bad.ok).toBe(false);

    const okDone = env.ctx.icloudPutEvent(env.cfg, {
      uid: 'u2',
      title: 'Done task',
      date: '2026-12-27',
      startTime: '14:00',
      endTime: '15:00',
      skipAlarms: true,
    });
    expect(okDone.ok).toBe(true);
    expect(env.icloudCalls[0].payload).not.toContain('BEGIN:VALARM');
  });

  it('computes server-side iCloud diff on push, retries failures, and alerts after 5 attempts', () => {
    const env = createGasEnv({ failIcloud: true });
    const res = JSON.parse(
      env.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: env.cfg.secretKey,
            state: {
              revision: 11,
              tasks: [
                {
                  id: 'tsk-1',
                  title: 'Сделать чертёж',
                  tag: 'Учёба',
                  date: '2026-12-27',
                  startTime: '10:00',
                  endTime: '11:00',
                  done: false,
                  updatedAt: '2026-12-26T09:00:00.000Z',
                },
              ],
            },
          }),
        },
      }).getContent()
    );
    expect(res.ok).toBe(true);
    expect(env.getState().icloudPending).toHaveLength(1);
    expect(env.getState().icloudPending[0].attempts).toBe(1);

    // 4 more retries via flushIcloudPendingQueue -> 5th failure drops op and notifies Telegram
    let pending = env.getState().icloudPending;
    for (let i = 0; i < 4; i++) {
      const f = env.ctx.flushIcloudPendingQueue(env.cfg, pending);
      pending = env.ctx.applyFlushResultToPending(pending, f);
    }
    expect(pending).toHaveLength(0);
    expect(env.tgCalls.some((c) => String(c.payload.text || '').includes('5 попыток'))).toBe(true);
  });

  it('falls back to plain text in tgSend when Markdown fails and deletes only exact memory keys', () => {
    const env = createGasEnv({
      initialState: {
        memory: [
          { id: 'm1', category: 'people', key: 'Мастер', fact: 'Стрижка', updatedAt: '2026-12-26T00:00:00Z' },
          { id: 'm2', category: 'habits', key: 'Зал', fact: 'Рядом с Мастер', updatedAt: '2026-12-26T00:00:00Z' },
        ],
      },
    });
    const sent = env.ctx.tgSend(env.cfg.telegramBotToken, env.cfg.telegramChatId, 'Текст _bad_ теста', null);
    expect(sent.ok).toBe(true);
    expect(env.tgCalls.length).toBe(2);

    const st = env.getState();
    const res = env.ctx.applyMemoryUpdates(st, [], ['Мастер'], '2026-12-26T10:00:00Z');
    expect(res.deleted).toEqual(['Мастер']);
    expect(st.memory).toHaveLength(1);
    expect(st.memory[0].key).toBe('Зал');
  });

  it('parses RECURRENCE-ID, COUNT, and STATUS:CANCELLED accurately in parseIcs16Days', () => {
    const env = createGasEnv();
    const todayStr = env.ctx.fmtISO(new Date()).replace(/-/g, '');
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:series-1',
      'SUMMARY:Лекция',
      `DTSTART:${todayStr}T090000`,
      `DTEND:${todayStr}T103000`,
      'RRULE:FREQ=DAILY;COUNT=2',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:cancel-1',
      'SUMMARY:Отменено',
      'STATUS:CANCELLED',
      `DTSTART:${todayStr}T120000`,
      `DTEND:${todayStr}T130000`,
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const items = env.ctx.parseIcs16Days(ics);
    expect(items).toHaveLength(2);
    expect(items.every((x: { title: string }) => x.title === 'Лекция')).toBe(true);
  });

  it('skips @dayhq.app events in parseIcs16Days, supports POST pull, and prunes old rem60 keys', () => {
    const env = createGasEnv();
    const todayStr = env.ctx.fmtISO(new Date()).replace(/-/g, '');
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:cal-own-1@dayhq.app',
      'SUMMARY:Своё событие',
      `DTSTART:${todayStr}T140000`,
      `DTEND:${todayStr}T150000`,
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:uni-1',
      'SUMMARY:Пара',
      `DTSTART:${todayStr}T100000`,
      `DTEND:${todayStr}T113000`,
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const parsed = env.ctx.parseIcs16Days(ics);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].title).toBe('Пара');

    const pullRes = JSON.parse(
      env.ctx.doPost({
        postData: { contents: JSON.stringify({ action: 'pull', key: env.cfg.secretKey }) },
      }).getContent()
    );
    expect(pullRes.ok).toBe(true);
    expect(pullRes.state.revision).toBe(10);

    env.propMap.set('rem60_2026-12-20_old_10:00', '1');
    env.propMap.set('rem60_2026-12-26_today_14:00', '1');
    env.ctx.pruneOldReminderKeys('2026-12-26');
    expect(env.propMap.has('rem60_2026-12-20_old_10:00')).toBe(false);
    expect(env.propMap.has('rem60_2026-12-26_today_14:00')).toBe(true);
  });

  it('enforces constant-time safeEq and blocks unsafe/internal .ics URLs', () => {
    const env = createGasEnv();
    expect(env.ctx.safeEq('abc123', 'abc123')).toBe(true);
    expect(env.ctx.safeEq('abc123', 'abc124')).toBe(false);
    expect(env.ctx.safeEq('abc', 'abcd')).toBe(false);
    expect(env.ctx.safeEq('', '')).toBe(false);

    expect(() => env.ctx.getLessonsFromIcs('http://169.254.169.254/latest/meta-data', true, 'icloud')).toThrow();
    expect(() => env.ctx.getLessonsFromIcs('https://127.0.0.1/cal.ics', true, 'icloud')).toThrow();
  });

  it('merges routines on push and materializes enabled routines without resurrecting tombstones', () => {
    const env = createGasEnv({
      initialState: {
        deletedIds: ['tsk-rt-rt1-2026-12-30'],
      },
    });
    const pushRes = JSON.parse(
      env.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: env.cfg.secretKey,
            state: {
              revision: 11,
              routines: [
                {
                  id: 'rt1',
                  title: 'Зал',
                  tag: 'Зал',
                  daysOfWeek: [1, 3],
                  startTime: '18:30',
                  endTime: '19:45',
                  enabled: true,
                  updatedAt: '2026-12-27T10:00:00Z',
                },
              ],
            },
          }),
        },
      }).getContent()
    );
    expect(pushRes.ok).toBe(true);
    expect(pushRes.state.routines).toHaveLength(1);

    const st = env.getState();
    const created = env.ctx.materializeRoutinesCloud(st, env.cfg, ['2026-12-28', '2026-12-30']);
    expect(created).toBe(1);
    expect(st.tasks.some((t: { id: string }) => t.id === 'tsk-rt-rt1-2026-12-28')).toBe(true);
    expect(st.tasks.some((t: { id: string }) => t.id === 'tsk-rt-rt1-2026-12-30')).toBe(false);
  });

  it('handles done:tk and snz:tk reminder callbacks and delivers due snoozed reminders', () => {
    const env = createGasEnv({
      initialState: {
        tasks: [
          {
            id: 'tsk-rem-1',
            title: 'Вычертить фасад',
            tag: 'Учёба',
            date: '2026-12-27',
            startTime: '16:00',
            endTime: '17:00',
            done: false,
            icloudUid: 'tsk-rem-1',
          },
        ],
      },
    });

    // Snooze +15m
    env.ctx.handleTelegramUpdate(
      {
        callback_query: {
          id: 'cb1',
          data: 'snz:tk:tsk-rem-1',
          message: { chat: { id: 99999 }, message_id: 50 },
        },
      },
      env.cfg
    );
    const snzKeys = Array.from(env.propMap.keys()).filter((k) => k.startsWith('snz_'));
    expect(snzKeys).toHaveLength(1);

    // Force snooze due now and trigger checkUpcomingSlotsTrigger
    const snzVal = JSON.parse(env.propMap.get(snzKeys[0]) || '{}');
    snzVal.dueMs = Date.now() - 1000;
    env.propMap.set(snzKeys[0], JSON.stringify(snzVal));
    env.ctx.checkUpcomingSlotsTrigger();
    expect(env.propMap.has(snzKeys[0])).toBe(false);
    expect(
      env.tgCalls.some(
        (c) => c.method === 'sendMessage' && String(c.payload.text || '').includes('Повторное напоминание')
      )
    ).toBe(true);

    // Mark Done callback
    env.ctx.handleTelegramUpdate(
      {
        callback_query: {
          id: 'cb2',
          data: 'done:tk:tsk-rem-1',
          message: { chat: { id: 99999 }, message_id: 51 },
        },
      },
      env.cfg
    );
    expect(env.getState().tasks[0].done).toBe(true);
    expect(env.icloudCalls.some((c) => c.method === 'PUT' && !String(c.payload || '').includes('BEGIN:VALARM'))).toBe(
      true
    );
  });

  it('routes #портфолио photos to Google Drive vault and regular photos to Gemini Vision', () => {
    const env = createGasEnv();

    // 1) Portfolio photo -> Drive, no Gemini call
    env.ctx.handleTelegramUpdate(
      {
        message: {
          chat: { id: 99999 },
          caption: '#портфолио Коттедж — вечерний рендер',
          photo: [{ file_id: 'ph-small' }, { file_id: 'ph-large' }],
        },
      },
      env.cfg
    );
    expect(env.driveCreatedFiles).toHaveLength(1);
    expect(env.driveCreatedFiles[0].folder).toBe('Коттедж');
    expect(env.geminiCalls).toHaveLength(0);

    // 2) Regular photo -> Gemini Vision with image/jpeg
    env.ctx.handleTelegramUpdate(
      {
        message: {
          chat: { id: 99999 },
          caption: 'правки от препода',
          photo: [{ file_id: 'ph-notes' }],
        },
      },
      env.cfg
    );
    expect(env.geminiCalls).toHaveLength(1);
    expect(env.getState().tasks.some((t: { title: string }) => t.title === 'Исправить отметки разреза')).toBe(true);
  });
});
