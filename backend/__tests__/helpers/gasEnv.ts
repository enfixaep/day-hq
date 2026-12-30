import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export interface GasEnvOptions {
  initialState?: Record<string, unknown>;
  lockBusy?: boolean;
  failIcs?: boolean;
  failIcloud?: boolean;
  disableTelegram?: boolean;
  failGemini?: boolean;
  now?: number;
  onFetch?: (url: string, opts: { method?: string; payload?: string }) => { code: number; body: string } | null;
}

export function createGasEnv(opts: GasEnvOptions = {}) {
  let stored = JSON.stringify({
    version: 2,
    revision: 10,
    minSupportedRevision: 1,
    updatedAt: '2026-12-26T08:00:00.000Z',
    tasks: [],
    customEvents: [],
    deadlines: [],
    inbox: [],
    habits: [],
    habitLogs: {},
    habitLogsUpdatedAt: {},
    memory: [],
    routines: [],
    deletedIds: [],
    gcalEventsCache: [],
    icloudPending: [],
    agentLogs: [],
    ...opts.initialState,
  });

  let failIcloudFlag = Boolean(opts.failIcloud);
  const cacheMap = new Map<string, string>();
  const cachePuts: Array<{ key: string; ttl?: number }> = [];
  const propMap = new Map<string, string>();
  const icloudCalls: Array<{ method: string; url: string; payload?: string }> = [];
  const tgCalls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  const geminiCalls: Array<{ url: string; payload: Record<string, unknown> }> = [];
  const icsCalls: string[] = [];
  const fetchAllCalls: number[] = [];
  let driveReads = 0;
  let driveWrites = 0;
  let lockHeld = false;
  let caldavCallsWhileLocked = 0;
  let tgCallsWhileLocked = 0;

  const cfg: Record<string, string> = {
    secretKey: 'test-secret-key',
    telegramBotToken: opts.disableTelegram ? '' : '123456:TESTTOKEN',
    telegramChatId: opts.disableTelegram ? '' : '99999',
    telegramWebhookSecret: '0123456789abcdef0123456789abcdef',
    icloudEmail: 'user@example.invalid',
    icloudAppPassword: 'app-password',
    icloudCalendarUrl: ['https', '//caldav.icloud.com/test/calendars/home/'].join(':'),
    geminiApiKey: opts.failGemini ? 'bad-key' : 'test-gemini-key',
  };

  const BaseDate = Date;
  const FakeDate = opts.now
    ? class extends BaseDate {
        constructor(...args: unknown[]) {
          if (args.length === 0) super(opts.now as number);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          else super(...(args as [any]));
        }
        static now() {
          return opts.now as number;
        }
      }
    : Date;

  const sandbox: Record<string, unknown> = {
    console,
    Date: FakeDate,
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
        put: (k: string, v: string, ttl?: number) => {
          cacheMap.set(k, String(v));
          cachePuts.push({ key: k, ttl });
        },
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
        tryLock: () => {
          if (opts.lockBusy) return false;
          lockHeld = true;
          return true;
        },
        waitLock: () => {
          if (opts.lockBusy) throw new Error('Lock timeout');
          lockHeld = true;
        },
        releaseLock: () => {
          lockHeld = false;
        },
      }),
    },
    Utilities: {
      base64Encode: (s: string) => Buffer.from(String(s)).toString('base64'),
      base64EncodeWebSafe: (s: string) => Buffer.from(String(s)).toString('base64url'),
      formatDate: (d: Date, tz: string, fmt: string) => {
        const timeZone = tz || 'Asia/Qyzylorda';
        const parts = Object.fromEntries(
          new Intl.DateTimeFormat('en-US', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
          })
            .formatToParts(d)
            .map((p) => [p.type, p.value])
        );
        const hr = parts.hour === '24' ? '00' : parts.hour;
        if (fmt === 'yyyy-MM-dd') {
          return `${parts.year}-${parts.month}-${parts.day}`;
        }
        if (fmt === 'HH:mm') {
          return `${hr}:${parts.minute}`;
        }
        if (fmt === 'H') {
          return String(Number(hr));
        }
        if (fmt === 'm') {
          return String(Number(parts.minute));
        }
        if (fmt === 'yyyy-MM-dd-HH-mm-ss') {
          return `${parts.year}-${parts.month}-${parts.day}-${hr}-${parts.minute}-${parts.second}`;
        }
        return `${parts.year}-${parts.month}-${parts.day}T${hr}:${parts.minute}:${parts.second}`;
      },
      getUuid: () => 'uuid-' + Math.random().toString(36).slice(2, 10),
    },
    ScriptApp: {
      getProjectTriggers: () => [],
      getService: () => ({ getUrl: () => ['https', '//example.invalid/exec'].join(':') }),
      deleteTrigger: () => {},
      newTrigger: () => ({
        timeBased: () => ({
          everyMinutes: () => ({ create: () => {} }),
          everyDays: () => ({ atHour: () => ({ nearMinute: () => ({ create: () => {} }), create: () => {} }) }),
        }),
      }),
    },
    DriveApp: {
      getFileById: (id: string) => {
        if (String(id).includes('CONFIG')) {
          return {
            getBlob: () => ({ getDataAsString: () => JSON.stringify(cfg) }),
            setContent: (txt: string) => {
              Object.assign(cfg, JSON.parse(txt));
            },
          };
        }
        return {
          getBlob: () => ({
            getDataAsString: () => {
              driveReads++;
              return stored;
            },
          }),
          setContent: (txt: string) => {
            driveWrites++;
            stored = txt;
          },
        };
      },
    },
    UrlFetchApp: {
      fetch: (url: string, fetchOpts?: { method?: string; payload?: string }) => {
        const u = String(url);
        if (opts.onFetch) {
          const custom = opts.onFetch(u, fetchOpts || {});
          if (custom) {
            if (u.includes('api.telegram.org')) {
              const method = u.split('/').pop() || '';
              const payload = fetchOpts?.payload ? JSON.parse(fetchOpts.payload) : {};
              tgCalls.push({ method, payload });
            }
            if (u.includes('generativelanguage.googleapis.com')) {
              const payload = fetchOpts?.payload ? JSON.parse(fetchOpts.payload) : {};
              geminiCalls.push({ url: u, payload });
            }
            return {
              getResponseCode: () => custom.code,
              getContentText: () => custom.body,
              getAllHeaders: () => ({}),
            };
          }
        }
        if (u.includes('api.telegram.org')) {
          if (lockHeld) tgCallsWhileLocked++;
          const method = u.split('/').pop() || '';
          const payload = fetchOpts?.payload ? JSON.parse(fetchOpts.payload) : {};
          tgCalls.push({ method, payload });
          return {
            getResponseCode: () => 200,
            getContentText: () => JSON.stringify({ ok: true, result: { message_id: 1 } }),
            getAllHeaders: () => ({}),
          };
        }
        if (u.includes('generativelanguage.googleapis.com')) {
          const payload = fetchOpts?.payload ? JSON.parse(fetchOpts.payload) : {};
          geminiCalls.push({ url: u, payload });
          if (opts.failGemini) {
            return { getResponseCode: () => 500, getContentText: () => 'Gemini unavailable', getAllHeaders: () => ({}) };
          }
          return {
            getResponseCode: () => 200,
            getAllHeaders: () => ({}),
            getContentText: () =>
              JSON.stringify({
                candidates: [
                  {
                    content: {
                      parts: [
                        {
                          text: JSON.stringify({
                            transcript: '',
                            items: [
                              {
                                op: 'create',
                                targetId: null,
                                kind: 'task',
                                title: 'Собрать макет',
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
          if (lockHeld) caldavCallsWhileLocked++;
          icloudCalls.push({
            method: (fetchOpts?.method || 'get').toUpperCase(),
            url: u,
            payload: fetchOpts?.payload,
          });
          if (failIcloudFlag) {
            return { getResponseCode: () => 503, getContentText: () => 'Service Unavailable', getAllHeaders: () => ({}) };
          }
          return { getResponseCode: () => 201, getContentText: () => '', getAllHeaders: () => ({}) };
        }
        icsCalls.push(u);
        if (opts.failIcs) {
          throw new Error('ICS timeout');
        }
        return { getResponseCode: () => 200, getContentText: () => 'BEGIN:VCALENDAR\nEND:VCALENDAR', getAllHeaders: () => ({}) };
      },
      fetchAll: (reqs: Array<string | { url: string; method?: string; payload?: string }>) => {
        fetchAllCalls.push(reqs.length);
        // Delegate dynamically through sandbox.UrlFetchApp.fetch so test overrides still intercept
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const fetchFn = (sandbox.UrlFetchApp as any).fetch;
        return reqs.map((r) => (typeof r === 'string' ? fetchFn(r) : fetchFn(r.url, r)));
      },
    },
  };

  const codePath = path.resolve(process.cwd(), 'backend/Code.gs');
  const code = fs.readFileSync(codePath, 'utf8');
  const context = vm.createContext(sandbox);
  vm.runInContext(code, context, { filename: 'Code.gs' });

  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ctx: context as any,
    cfg,
    icloudCalls,
    tgCalls,
    geminiCalls,
    icsCalls,
    fetchAllCalls,
    cachePuts,
    getDriveCounts: () => ({ reads: driveReads, writes: driveWrites }),
    resetDriveCounts: () => {
      driveReads = 0;
      driveWrites = 0;
    },
    getLockViolations: () => ({
      caldavCallsWhileLocked,
      tgCallsWhileLocked,
    }),
    getState: () => JSON.parse(stored),
    setState: (s: Record<string, unknown>) => {
      stored = JSON.stringify(s);
      cacheMap.delete('hq_state_v1');
      cacheMap.delete('hq_rev_meta_v1');
    },
    clearCache: () => cacheMap.clear(),
    setFailIcloud: (v: boolean) => {
      failIcloudFlag = v;
    },
  };
}
