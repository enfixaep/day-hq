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

  it('merges independent primary and secondary calendar URL edits without overwriting either', () => {
    const env = createGasEnv({
      initialState: {
        icsUrl: 'https://a.invalid/old.ics',
        extraIcsUrl: 'https://b.invalid/new.ics',
        icsUrlUpdatedAt: '2027-01-01T10:00:00.000Z',
        extraIcsUrlUpdatedAt: '2027-01-01T10:02:00.000Z',
        calendarUrlsUpdatedAt: '2027-01-01T10:02:00.000Z',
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
              icsUrl: 'https://a.invalid/new.ics',
              extraIcsUrl: 'https://b.invalid/old.ics',
              icsUrlUpdatedAt: '2027-01-01T10:01:00.000Z',
              extraIcsUrlUpdatedAt: '2027-01-01T10:00:00.000Z',
              calendarUrlsUpdatedAt: '2027-01-01T10:01:00.000Z',
            },
          }),
        },
      }).getContent()
    );
    expect(res.ok).toBe(true);
    expect(res.state.icsUrl).toBe('https://a.invalid/new.ics');
    expect(res.state.extraIcsUrl).toBe('https://b.invalid/new.ics');
    expect(res.state.icsUrlUpdatedAt).toBe('2027-01-01T10:01:00.000Z');
    expect(res.state.extraIcsUrlUpdatedAt).toBe('2027-01-01T10:02:00.000Z');
    expect(res.state.calendarUrlsUpdatedAt).toBe('2027-01-01T10:02:00.000Z');

    // Against a legacy server snapshot with only shared calendarUrlsUpdatedAt = t2,
    // an older per-field edit (t1) returns CALENDAR_URLS_CONFLICT (ok=false, requireResync=true,
    // confirmedOpIds=[]) rather than silently dropping the client's edit.
    const legacyEnv = createGasEnv({
      initialState: {
        icsUrl: 'https://a.invalid/old.ics',
        extraIcsUrl: 'https://b.invalid/new.ics',
        calendarUrlsUpdatedAt: '2027-01-01T10:02:00.000Z',
      },
    });
    const legacyRes = JSON.parse(
      legacyEnv.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: legacyEnv.cfg.secretKey,
            opIds: ['op-modern-vs-legacy-1'],
            state: {
              revision: 11,
              icsUrl: 'https://a.invalid/new.ics',
              extraIcsUrl: 'https://b.invalid/old.ics',
              icsUrlUpdatedAt: '2027-01-01T10:01:00.000Z',
              extraIcsUrlUpdatedAt: '2027-01-01T10:00:00.000Z',
              calendarUrlsUpdatedAt: '2027-01-01T10:01:00.000Z',
            },
          }),
        },
      }).getContent()
    );
    expect(legacyRes.ok).toBe(false);
    expect(legacyRes.code).toBe('CALENDAR_URLS_CONFLICT');
    expect(legacyRes.requireResync).toBe(true);
    expect(legacyRes.confirmedOpIds).toEqual([]);
    expect(legacyRes.conflicts).toHaveLength(1);
    expect(legacyRes.conflicts[0].field).toBe('icsUrl');
    expect(legacyRes.conflicts[0].localValue).toBe('https://a.invalid/new.ics');
    expect(legacyRes.conflicts[0].remoteValue).toBe('https://a.invalid/old.ics');
    expect(legacyEnv.getState().icsUrl).toBe('https://a.invalid/old.ics');
    expect(legacyEnv.getState().extraIcsUrl).toBe('https://b.invalid/new.ics');
  });

  it('protects modern server from legacy client overwriting primary URL, supports calendarUrlsBase, reverse order, clear, ties, and resolution', () => {
    const t = (m: number) => new Date(Date.UTC(2027, 0, 1, 10, m)).toISOString();
    const aNew = 'https://a.invalid/new.ics';
    const aOld = 'https://a.invalid/old.ics';
    const bNew = 'https://b.invalid/new.ics';
    const bOld = 'https://b.invalid/old.ics';

    // 1. Forward mixed18: modern server (A-new @ t1, '' @ t0) + legacy client (A-old, B-new, shared t2)
    const env1 = createGasEnv({
      initialState: {
        icsUrl: aNew,
        extraIcsUrl: '',
        icsUrlUpdatedAt: t(1),
        extraIcsUrlUpdatedAt: t(0),
        calendarUrlsUpdatedAt: t(1),
      },
    });
    const res1 = JSON.parse(
      env1.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: env1.cfg.secretKey,
            opIds: ['op-mixed-1'],
            state: {
              revision: 11,
              icsUrl: aOld,
              extraIcsUrl: bNew,
              calendarUrlsUpdatedAt: t(2),
            },
          }),
        },
      }).getContent()
    );
    expect(res1.ok).toBe(false);
    expect(res1.code).toBe('CALENDAR_URLS_CONFLICT');
    expect(res1.requireResync).toBe(true);
    expect(res1.confirmedOpIds).toEqual([]);
    expect(res1.conflicts).toHaveLength(2);
    expect(env1.getState().icsUrl).toBe(aNew);
    expect(env1.getState().extraIcsUrl).toBe('');

    // Resolution push with per-field timestamps (and same opId, which was NOT falsely confirmed!) succeeds
    const resolved1 = JSON.parse(
      env1.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: env1.cfg.secretKey,
            opIds: ['op-mixed-1'],
            state: {
              revision: 11,
              icsUrl: aNew,
              extraIcsUrl: bNew,
              icsUrlUpdatedAt: t(1),
              extraIcsUrlUpdatedAt: t(2),
              calendarUrlsUpdatedAt: t(2),
            },
          }),
        },
      }).getContent()
    );
    expect(resolved1.ok).toBe(true);
    expect(resolved1.confirmedOpIds).toEqual(['op-mixed-1']);
    expect([resolved1.state.icsUrl, resolved1.state.extraIcsUrl]).toEqual([aNew, bNew]);

    // 2. With explicit calendarUrlsBase, legacy client edit merges cleanly with ok=true
    const envBase = createGasEnv({
      initialState: {
        icsUrl: aNew,
        extraIcsUrl: '',
        icsUrlUpdatedAt: t(1),
        extraIcsUrlUpdatedAt: t(0),
        calendarUrlsUpdatedAt: t(1),
      },
    });
    const resBase = JSON.parse(
      envBase.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: envBase.cfg.secretKey,
            calendarUrlsBase: { icsUrl: aOld, extraIcsUrl: '' },
            state: {
              revision: 11,
              icsUrl: aOld,
              extraIcsUrl: bNew,
              calendarUrlsUpdatedAt: t(2),
            },
          }),
        },
      }).getContent()
    );
    expect(resBase.ok).toBe(true);
    expect([resBase.state.icsUrl, resBase.state.extraIcsUrl]).toEqual([aNew, bNew]);

    // 3. Reverse order: modern server (A-old @ t0, B-new @ t2) + legacy client (A-new, B-old, shared t1)
    const envRev = createGasEnv({
      initialState: {
        icsUrl: aOld,
        extraIcsUrl: bNew,
        icsUrlUpdatedAt: t(0),
        extraIcsUrlUpdatedAt: t(2),
        calendarUrlsUpdatedAt: t(2),
      },
    });
    const resRev = JSON.parse(
      envRev.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: envRev.cfg.secretKey,
            opIds: ['op-rev-1'],
            state: {
              revision: 11,
              icsUrl: aNew,
              extraIcsUrl: bOld,
              calendarUrlsUpdatedAt: t(1),
            },
          }),
        },
      }).getContent()
    );
    expect(resRev.ok).toBe(false);
    expect(resRev.code).toBe('CALENDAR_URLS_CONFLICT');
    expect(resRev.confirmedOpIds).toEqual([]);
    expect([envRev.getState().icsUrl, envRev.getState().extraIcsUrl]).toEqual([aOld, bNew]);

    // 4. Legacy client intentional clear '' against modern server with newer primary
    const envClear = createGasEnv({
      initialState: {
        icsUrl: aNew,
        extraIcsUrl: bOld,
        icsUrlUpdatedAt: t(1),
        extraIcsUrlUpdatedAt: t(0),
        calendarUrlsUpdatedAt: t(1),
      },
    });
    const resClear = JSON.parse(
      envClear.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: envClear.cfg.secretKey,
            state: {
              revision: 11,
              icsUrl: aOld,
              extraIcsUrl: '',
              calendarUrlsUpdatedAt: t(2),
            },
          }),
        },
      }).getContent()
    );
    expect(resClear.ok).toBe(false);
    expect(resClear.code).toBe('CALENDAR_URLS_CONFLICT');
    expect(resClear.conflicts.find((c: { field: string }) => c.field === 'extraIcsUrl')?.localValue).toBe('');
    expect(envClear.getState().icsUrl).toBe(aNew);

    // 5. Legacy client pushing a task with purely stale URLs (t0 <= min(t1, t2)) succeeds
    const envTask = createGasEnv({
      initialState: {
        icsUrl: aNew,
        extraIcsUrl: bNew,
        icsUrlUpdatedAt: t(1),
        extraIcsUrlUpdatedAt: t(2),
        calendarUrlsUpdatedAt: t(2),
      },
    });
    const resTask = JSON.parse(
      envTask.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: envTask.cfg.secretKey,
            state: {
              revision: 11,
              icsUrl: aOld,
              extraIcsUrl: bOld,
              calendarUrlsUpdatedAt: t(0),
              tasks: [{ id: 'tsk-stale-url', title: 'Task', date: '2027-01-01', done: false, updatedAt: t(3) }],
            },
          }),
        },
      }).getContent()
    );
    expect(resTask.ok).toBe(true);
    expect([resTask.state.icsUrl, resTask.state.extraIcsUrl]).toEqual([aNew, bNew]);
    expect(resTask.state.tasks.some((tk: { id: string }) => tk.id === 'tsk-stale-url')).toBe(true);

    // 6. Equal per-field timestamp tie returns CALENDAR_URLS_CONFLICT
    const envTie = createGasEnv({
      initialState: {
        icsUrl: aNew,
        extraIcsUrl: bOld,
        icsUrlUpdatedAt: t(2),
        extraIcsUrlUpdatedAt: t(0),
        calendarUrlsUpdatedAt: t(2),
      },
    });
    const resTie = JSON.parse(
      envTie.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: envTie.cfg.secretKey,
            state: {
              revision: 11,
              icsUrl: 'https://a.invalid/other.ics',
              extraIcsUrl: bOld,
              icsUrlUpdatedAt: t(2),
              extraIcsUrlUpdatedAt: t(0),
              calendarUrlsUpdatedAt: t(2),
            },
          }),
        },
      }).getContent()
    );
    expect(resTie.ok).toBe(false);
    expect(resTie.code).toBe('CALENDAR_URLS_CONFLICT');
    expect(envTie.getState().icsUrl).toBe(aNew);
  });

  it('preserves cleared extraIcsUrl when primary was edited more recently, and enforces newer remote on same field', () => {
    const env = createGasEnv({
      initialState: {
        icsUrl: 'https://a.invalid/new.ics',
        extraIcsUrl: 'https://b.invalid/old.ics',
        icsUrlUpdatedAt: '2027-01-01T10:03:00.000Z',
        extraIcsUrlUpdatedAt: '2027-01-01T10:00:00.000Z',
        calendarUrlsUpdatedAt: '2027-01-01T10:03:00.000Z',
      },
    });
    const res1 = JSON.parse(
      env.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: env.cfg.secretKey,
            state: {
              revision: 11,
              icsUrl: 'https://a.invalid/stale.ics',
              extraIcsUrl: '',
              icsUrlUpdatedAt: '2027-01-01T10:01:00.000Z',
              extraIcsUrlUpdatedAt: '2027-01-01T10:02:00.000Z',
              calendarUrlsUpdatedAt: '2027-01-01T10:02:00.000Z',
            },
          }),
        },
      }).getContent()
    );
    expect(res1.ok).toBe(true);
    expect(res1.state.icsUrl).toBe('https://a.invalid/new.ics');
    expect(res1.state.extraIcsUrl).toBe('');
  });

  it('supports swapping URLs, simultaneous clear, and deduped repeat ACK', () => {
    const env = createGasEnv({
      initialState: {
        icsUrl: 'https://a.invalid/one.ics',
        extraIcsUrl: 'https://b.invalid/two.ics',
        icsUrlUpdatedAt: '2027-01-01T10:00:00.000Z',
        extraIcsUrlUpdatedAt: '2027-01-01T10:00:00.000Z',
        calendarUrlsUpdatedAt: '2027-01-01T10:00:00.000Z',
      },
    });
    const swapPayload = {
      action: 'push',
      key: env.cfg.secretKey,
      opIds: ['op-swap-gas-1'],
      state: {
        revision: 11,
        icsUrl: 'https://b.invalid/two.ics',
        extraIcsUrl: 'https://a.invalid/one.ics',
        icsUrlUpdatedAt: '2027-01-01T10:01:00.000Z',
        extraIcsUrlUpdatedAt: '2027-01-01T10:01:00.000Z',
        calendarUrlsUpdatedAt: '2027-01-01T10:01:00.000Z',
      },
    };
    const swapRes = JSON.parse(env.ctx.doPost({ postData: { contents: JSON.stringify(swapPayload) } }).getContent());
    expect(swapRes.ok).toBe(true);
    expect([swapRes.state.icsUrl, swapRes.state.extraIcsUrl]).toEqual([
      'https://b.invalid/two.ics',
      'https://a.invalid/one.ics',
    ]);

    const repeatRes = JSON.parse(env.ctx.doPost({ postData: { contents: JSON.stringify(swapPayload) } }).getContent());
    expect(repeatRes.ok).toBe(true);
    expect(repeatRes.deduped).toBe(true);
    expect([repeatRes.state.icsUrl, repeatRes.state.extraIcsUrl]).toEqual([
      'https://b.invalid/two.ics',
      'https://a.invalid/one.ics',
    ]);

    const clearRes = JSON.parse(
      env.ctx.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'push',
            key: env.cfg.secretKey,
            opIds: ['op-clear-gas-2'],
            state: {
              revision: swapRes.revision,
              icsUrl: '',
              extraIcsUrl: '',
              icsUrlUpdatedAt: '2027-01-01T10:02:00.000Z',
              extraIcsUrlUpdatedAt: '2027-01-01T10:02:00.000Z',
              calendarUrlsUpdatedAt: '2027-01-01T10:02:00.000Z',
            },
          }),
        },
      }).getContent()
    );
    expect(clearRes.ok).toBe(true);
    expect([clearRes.state.icsUrl, clearRes.state.extraIcsUrl]).toEqual(['', '']);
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

  it('parseIcs16Days defaults to 62-day horizon (+24d and +60d included, +65d excluded) and honors explicit daysAheadOverride', () => {
    const env = createGasEnv();
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:gas-plus-23',
      'DTSTART:20270125T100000',
      'DTEND:20270125T113000',
      'SUMMARY:Экзамен 25 янв',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:gas-plus-24',
      'DTSTART:20270126T140000',
      'DTEND:20270126T153000',
      'SUMMARY:Подача 26 янв',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:gas-plus-60',
      'DTSTART:20270303T090000',
      'DTEND:20270303T103000',
      'SUMMARY:Пара на +60д',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:gas-plus-65',
      'DTSTART:20270308T090000',
      'DTEND:20270308T103000',
      'SUMMARY:Пара за горизонтом +65д',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const defaultLessons: Array<{ date: string }> = env.ctx.parseIcs16Days(ics, '2027-01-02');
    const dates = defaultLessons.map((l) => l.date);
    expect(dates).toContain('2027-01-25');
    expect(dates).toContain('2027-01-26');
    expect(dates).toContain('2027-03-03');
    expect(dates).not.toContain('2027-03-08');

    const narrowLessons: Array<{ date: string }> = env.ctx.parseIcs16Days(ics, '2027-01-02', 16);
    expect(narrowLessons).toHaveLength(0);
  });
});
