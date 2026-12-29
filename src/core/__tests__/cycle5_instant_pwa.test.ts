import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LEGACY_STATE_KEY,
  persistLocalTransaction,
} from '../localRepo';
import { LocalDatabaseRecord, STATE_SCHEMA_VERSION } from '../contracts';
import { createInitialState } from '../../defaults';
import * as storageMod from '../../lib/storage';
import { safeVibrate } from '../../hooks/useFocusTimer';
import {
  ACTIVE_POLL_INTERVAL_MS,
  buildOptimisticQuickEntry,
  computeNextPollDelayMs,
  IDLE_POLL_INTERVAL_MS,
  LOCAL_PUSH_DEBOUNCE_MS,
  shouldMarkSyncedAfterPush,
} from '../../hooks/useHQStore';
import type { CloudSettings, ScheduledTask } from '../../types';

function createInstrumentedStorage() {
  const map = new Map<string, string>();
  const setCalls: Array<{ key: string; value: string }> = [];
  return {
    setCalls,
    storage: {
      getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
      setItem: (k: string, v: string) => {
        const s = String(v);
        setCalls.push({ key: k, value: s });
        map.set(k, s);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
      clear: () => {
        map.clear();
        setCalls.length = 0;
      },
      key: (i: number) => Array.from(map.keys())[i] ?? null,
      get length() {
        return map.size;
      },
    },
  };
}

function makeFakeIndexedDB() {
  const stores = new Map<string, Map<string, unknown>>([
    ['kv', new Map()],
    ['hq_v2', new Map()],
  ]);
  let openCalls = 0;
  let lastDb: Record<string, unknown> | null = null;

  const factory = {
    open: (_name: string, _version?: number) => {
      openCalls += 1;
      const db: Record<string, unknown> = {
        onclose: null as (() => void) | null,
        onversionchange: null as (() => void) | null,
        close: () => {
          const fn = db.onclose as (() => void) | null;
          fn?.();
        },
        objectStoreNames: {
          contains: (s: string) => stores.has(s),
        },
        createObjectStore: (s: string) => {
          if (!stores.has(s)) stores.set(s, new Map());
        },
        transaction: (_names: string[], _mode?: string) => {
          const tx: Record<string, unknown> = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore: (storeName: string) => {
              const bucket = stores.get(storeName) || new Map();
              return {
                get: (k: string) => {
                  const req: Record<string, unknown> = {
                    result: bucket.has(k) ? structuredClone(bucket.get(k)) : undefined,
                    onsuccess: null,
                    onerror: null,
                  };
                  queueMicrotask(() => {
                    (req.onsuccess as (() => void) | null)?.();
                    queueMicrotask(() => {
                      (tx.oncomplete as (() => void) | null)?.();
                    });
                  });
                  return req;
                },
                put: (v: unknown, k: string) => {
                  bucket.set(k, structuredClone(v));
                  const req: Record<string, unknown> = { onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    (req.onsuccess as (() => void) | null)?.();
                    queueMicrotask(() => {
                      (tx.oncomplete as (() => void) | null)?.();
                    });
                  });
                  return req;
                },
              };
            },
          };
          return tx;
        },
      };
      lastDb = db;
      const openReq: Record<string, unknown> = {
        result: db,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        (openReq.onsuccess as (() => void) | null)?.();
      });
      return openReq;
    },
  };

  return {
    factory,
    getOpenCalls: () => openCalls,
    triggerClose: () => {
      const fn = lastDb?.onclose as (() => void) | null;
      fn?.();
    },
  };
}

function makeTask(id: string, title: string): ScheduledTask {
  return {
    id,
    title,
    tag: 'Учёба',
    date: '2030-01-02',
    startTime: '10:00',
    endTime: '11:00',
    done: false,
    subtasks: [],
    createdAt: '2030-01-01T10:00:00Z',
    updatedAt: '2030-01-01T10:00:00Z',
  };
}

describe('Cycle 5 Track 3 — Instant PWA Sync, Singleton IDB, Optimistic Capture & Guards', () => {
  const origLocalStorage = globalThis.localStorage;
  const origFetch = globalThis.fetch;
  const origIndexedDB = globalThis.indexedDB;
  const origWindow = globalThis.window;
  const origNavigator = globalThis.navigator;

  const settings: CloudSettings = {
    endpointUrl: ['https', '//example.invalid/exec'].join(':'),
    secretKey: 'test-secret-key',
    theme: 'system',
  };

  beforeEach(() => {
    const inst = createInstrumentedStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: inst.storage,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: origLocalStorage,
      configurable: true,
      writable: true,
    });
    globalThis.fetch = origFetch;
    Object.defineProperty(globalThis, 'indexedDB', {
      value: origIndexedDB,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'window', {
      value: origWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'navigator', {
      value: origNavigator,
      configurable: true,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  it('1) pullCloudState sends optional sinceRevision and handles unchanged=true in 1 RTT', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      bodies.push(parsed);
      return new Response(
        JSON.stringify({
          ok: true,
          unchanged: true,
          revision: 42,
          pendingIcloudCount: 1,
          deadLetterIcloudCount: 0,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const res = await storageMod.pullCloudState(settings, { sinceRevision: 42 });
    expect(bodies).toHaveLength(1);
    expect(bodies[0].action).toBe('pull');
    expect(bodies[0].sinceRevision).toBe(42);
    expect(res.ok).toBe(true);
    expect(res.unchanged).toBe(true);
    expect(res.revision).toBe(42);
    expect(res.pendingIcloudCount).toBe(1);
    expect(res.deadLetterIcloudCount).toBe(0);

    // Omitting sinceRevision omits the key for explicit full refresh
    await storageMod.pullCloudState(settings);
    expect(bodies).toHaveLength(2);
    expect('sinceRevision' in bodies[1]).toBe(false);
  });

  it('2) dead code syncEventToICloud / deleteEventFromICloud removed while checkCloudRevision remains exported', () => {
    expect(typeof storageMod.checkCloudRevision).toBe('function');
    expect('syncEventToICloud' in storageMod).toBe(false);
    expect('deleteEventFromICloud' in storageMod).toBe(false);
  });

  it('3) consumeUrlHashAuth extracts #auth key and strips location.hash cleanly', () => {
    const replaceState = vi.fn();
    Object.defineProperty(globalThis, 'window', {
      value: {
        location: {
          hash: '#auth=fresh-key-99',
          pathname: '/day-hq/',
          search: '',
        },
        history: { replaceState },
      },
      configurable: true,
      writable: true,
    });

    const extracted = storageMod.consumeUrlHashAuth();
    expect(extracted).toBe('fresh-key-99');
    expect(replaceState).toHaveBeenCalledWith(null, '', '/day-hq/');
  });

  it('4) adaptive foreground polling returns 8s active, 20s idle, null hidden', () => {
    expect(ACTIVE_POLL_INTERVAL_MS).toBe(8000);
    expect(IDLE_POLL_INTERVAL_MS).toBe(20000);
    expect(computeNextPollDelayMs(false, 0)).toBeNull();
    expect(computeNextPollDelayMs(true, 0)).toBe(8000);
    expect(computeNextPollDelayMs(true, 179_999)).toBe(8000);
    expect(computeNextPollDelayMs(true, 180_000)).toBe(20000);
    expect(computeNextPollDelayMs(true, 600_000)).toBe(20000);
  });

  it('5) optimistic quick capture builder creates immediate local task entry with clean opt- prefix', () => {
    const base = createInitialState();
    base.tasks = [];
    const entry = buildOptimisticQuickEntry(
      'req-abc',
      'Купить ватман завтра в 14:00',
      'Быт',
      base,
      '2030-01-01T10:00:00.000Z'
    );
    expect(entry.reqId).toBe('req-abc');
    expect(entry.task).toBeDefined();
    expect(entry.task!.id).toBe('opt-req-abc');
    expect(entry.task!.startTime).toBe('14:00');
    expect(entry.task!.endTime).toBe('15:00');
    expect(entry.task!.icloudSyncStatus).toBe('pending_icloud');
  });

  it('6) push debounce is 180ms and status avoids false synced flicker when follow-up ops remain', () => {
    expect(LOCAL_PUSH_DEBOUNCE_MS).toBe(180);
    expect(shouldMarkSyncedAfterPush(true, 0, true)).toBe(true);
    expect(shouldMarkSyncedAfterPush(true, 1, true)).toBe(false);
    expect(shouldMarkSyncedAfterPush(true, 0, false)).toBe(false);
    expect(shouldMarkSyncedAfterPush(false, 0, true)).toBe(false);
  });

  it('7) localRepo & storage cache IndexedDB open() singleton across writes and skip redundant 2nd localStorage mirror', async () => {
    const inst = createInstrumentedStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: inst.storage,
      configurable: true,
      writable: true,
    });
    const fakeIdb = makeFakeIndexedDB();
    Object.defineProperty(globalThis, 'indexedDB', {
      value: fakeIdb.factory,
      configurable: true,
      writable: true,
    });

    const base = createInitialState();
    base.tasks = [makeTask('t-1', 'One')];
    base.isDemo = false;

    const rec1: LocalDatabaseRecord = {
      schemaVersion: STATE_SCHEMA_VERSION,
      connectionId: 'conn-1',
      isDemo: false,
      serverRevision: 1,
      localSeq: 1,
      state: base,
      pendingOps: [],
      conflicts: [],
      restoredIds: [],
      lastSyncedAt: null,
    };

    await persistLocalTransaction(rec1);
    const stateWritesAfter1 = inst.setCalls.filter((c) => c.key === LEGACY_STATE_KEY).length;
    expect(stateWritesAfter1).toBe(1);

    const rec2: LocalDatabaseRecord = {
      ...rec1,
      localSeq: 2,
      state: { ...base, tasks: [makeTask('t-1', 'One'), makeTask('t-2', 'Two')] },
    };
    await persistLocalTransaction(rec2);

    // IndexedDB open() must have been called ONLY ONCE across both transactions!
    expect(fakeIdb.getOpenCalls()).toBe(1);
    const stateWritesAfter2 = inst.setCalls.filter((c) => c.key === LEGACY_STATE_KEY).length;
    expect(stateWritesAfter2).toBe(2);

    // After onclose event, cache clears and next write cleanly re-opens IDB
    fakeIdb.triggerClose();
    await persistLocalTransaction({ ...rec2, localSeq: 3 });
    expect(fakeIdb.getOpenCalls()).toBe(2);

    // Also verify storage.ts caches its IDB singleton across multiple recoverFromIndexedDB calls
    const fakeIdb2 = makeFakeIndexedDB();
    Object.defineProperty(globalThis, 'indexedDB', {
      value: fakeIdb2.factory,
      configurable: true,
      writable: true,
    });
    await storageMod.recoverFromIndexedDB();
    await storageMod.recoverFromIndexedDB();
    expect(fakeIdb2.getOpenCalls()).toBe(1);
  });

  it('8) safeVibrate skips navigator.vibrate when userActivation.hasBeenActive is false (reload-expired timer)', () => {
    const vibrateSpy = vi.fn(() => true);
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        vibrate: vibrateSpy,
        userActivation: { hasBeenActive: false },
      },
      configurable: true,
      writable: true,
    });
    expect(safeVibrate([15, 40, 15])).toBe(false);
    expect(vibrateSpy).not.toHaveBeenCalled();

    Object.defineProperty(globalThis, 'navigator', {
      value: {
        vibrate: vibrateSpy,
        userActivation: { hasBeenActive: true },
      },
      configurable: true,
      writable: true,
    });
    expect(safeVibrate([15, 40, 15])).toBe(true);
    expect(vibrateSpy).toHaveBeenCalledWith([15, 40, 15]);

    // When userActivation is absent (older Safari/browsers), falls back to calling vibrate safely
    vibrateSpy.mockClear();
    Object.defineProperty(globalThis, 'navigator', {
      value: { vibrate: vibrateSpy },
      configurable: true,
      writable: true,
    });
    expect(safeVibrate([15])).toBe(true);
    expect(vibrateSpy).toHaveBeenCalledWith([15]);
  });
});
