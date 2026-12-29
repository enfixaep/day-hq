import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDiagnosticEvent,
  createBackupBeforeSwitch,
  loadRestoredIdsSync,
  migrateLegacyLocalStorageSync,
  saveRestoredIdsSync,
} from '../localRepo';
import { computeConnectionId, STATE_SCHEMA_VERSION } from '../contracts';
import { fetchCloudHealth, pullCloudState } from '../../lib/storage';
import type { CloudSettings, HQState } from '../../types';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size;
    },
  };
}

describe('localRepo v1 -> v2 migration, persistence & privacy', () => {
  const origLocalStorage = globalThis.localStorage;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    const store = createMemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: store,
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
    vi.restoreAllMocks();
  });

  const testSettings: CloudSettings = {
    endpointUrl: ['https', '//example.invalid/exec'].join(':'),
    secretKey: 'super-secret-token-123',
    theme: 'light',
  };

  it('P1 #1: migrates legacy v1 dirty=1 state at revision=2 into pendingOps without dropping edits', () => {
    const legacyState = {
      version: 1,
      revision: 2,
      updatedAt: '2026-04-20T08:00:00.000Z',
      tasks: [
        {
          id: 'tsk-offline-1',
          title: 'Офлайн правка на ревизии 2',
          tag: 'Учёба',
          date: '2026-04-20',
          done: false,
          subtasks: [],
          createdAt: '2026-04-20T08:00:00.000Z',
          updatedAt: '2026-04-20T08:00:00.000Z',
        },
      ],
      inbox: [],
      deadlines: [],
      habits: [],
      habitLogs: {},
      lessonsCache: [],
      deletedIds: ['tsk-old-deleted'],
    };
    localStorage.setItem('day_hq_state_v1', JSON.stringify(legacyState));
    localStorage.setItem('day_hq_dirty_v1', '1');

    const migrated = migrateLegacyLocalStorageSync(testSettings);

    expect(migrated.schemaVersion).toBe(STATE_SCHEMA_VERSION);
    expect(migrated.isDemo).toBe(false);
    expect(migrated.state.tasks.some((t) => t.id === 'tsk-offline-1')).toBe(true);
    // P2 #6: explicit empty habits array preserved on migration
    expect(migrated.state.habits).toEqual([]);
    expect(migrated.state.deletedIds).toContain('tsk-old-deleted');
    // Pending op must be synthesized so syncNow pushes instead of wiping!
    expect(migrated.pendingOps.length).toBeGreaterThanOrEqual(1);
    expect(migrated.pendingOps[0].connectionId).toBe(computeConnectionId(testSettings.endpointUrl));
  });

  it('P2 #14: persists restoredIds synchronously across reloads', () => {
    saveRestoredIdsSync(['tsk-undo-1', 'tsk-undo-2', 'tsk-undo-1']);
    const loaded = loadRestoredIdsSync();
    expect(loaded).toEqual(['tsk-undo-1', 'tsk-undo-2']);

    // Also loaded by migrateLegacyLocalStorageSync
    const rec = migrateLegacyLocalStorageSync(testSettings);
    expect(rec.restoredIds).toEqual(['tsk-undo-1', 'tsk-undo-2']);
  });

  it('isolates corrupted localStorage JSON gracefully without crashing', () => {
    localStorage.setItem('day_hq_state_v1', '{broken-json!!!');
    localStorage.setItem('day_hq_dirty_v1', '1');

    const rec = migrateLegacyLocalStorageSync(testSettings);
    expect(rec.state).toBeDefined();
    expect(Array.isArray(rec.state.tasks)).toBe(true);
  });

  it('creates a backup before switching cloud connection when unsent ops exist', () => {
    const connA = computeConnectionId(['https', '//a.invalid/exec'].join(':'));
    const state = migrateLegacyLocalStorageSync(testSettings).state as HQState;
    const ops = [
      {
        opId: 'op-1',
        seq: 1,
        connectionId: connA,
        baseRevision: 5,
        entityType: 'state' as const,
        entityId: 'local-mutation',
        action: 'state_snapshot' as const,
        fields: { snapshot: state },
        createdAt: '2026-04-20T09:00:00.000Z',
      },
    ];
    const backupKey = createBackupBeforeSwitch(state, ops);
    const rawBackup = localStorage.getItem(backupKey);
    expect(rawBackup).toBeTruthy();
    const parsed = JSON.parse(rawBackup!);
    expect(parsed.pendingOps).toHaveLength(1);
    expect(parsed.pendingOps[0].connectionId).toBe(connA);
  });

  it('builds privacy-safe diagnostic events with zero secrets or URLs', () => {
    const ev = buildDiagnosticEvent('op-9', 'PUSH_OK', 42, []);
    expect(ev.opId).toBe('op-9');
    expect(ev.code).toBe('PUSH_OK');
    expect(ev.durationMs).toBe(42);
    expect(ev.queueLen).toBe(0);
    expect(JSON.stringify(ev)).not.toContain('super-secret');
  });

  it('sends pullCloudState and fetchCloudHealth exclusively via POST without secret in URL', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      return new Response(JSON.stringify({ ok: true, state: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await pullCloudState(testSettings);
    await fetchCloudHealth(testSettings);

    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.method).toBe('POST');
      expect(c.url).not.toContain('super-secret-token-123');
      expect(c.url).not.toContain('key=');
      expect(c.body).toContain('super-secret-token-123');
    }
  });

  it('opens day_hq_idb with IDB_SCHEMA_VERSION (v2) in storage.ts and creates both kv and hq_v2 stores', async () => {
    const opened: Array<{ name: string; version?: number }> = [];
    const createdStores: string[] = [];
    const origIdb = globalThis.indexedDB;
    try {
      (globalThis as unknown as { indexedDB: unknown }).indexedDB = {
        open: (name: string, version?: number) => {
          opened.push({ name, version });
          const req: Record<string, unknown> = {
            result: {
              objectStoreNames: { contains: () => false },
              createObjectStore: (s: string) => {
                createdStores.push(s);
              },
              transaction: () => ({
                objectStore: () => ({
                  get: () => {
                    const r: Record<string, unknown> = { result: null };
                    queueMicrotask(() => (r.onsuccess as (() => void) | undefined)?.());
                    return r;
                  },
                }),
              }),
            },
          };
          queueMicrotask(() => {
            (req.onupgradeneeded as (() => void) | undefined)?.();
            (req.onsuccess as (() => void) | undefined)?.();
          });
          return req;
        },
      };
      const { recoverFromIndexedDB } = await import('../../lib/storage');
      await recoverFromIndexedDB();
      expect(opened.length).toBeGreaterThan(0);
      expect(opened[0]).toEqual({ name: 'day_hq_idb', version: 2 });
      expect(createdStores).toContain('kv');
      expect(createdStores).toContain('hq_v2');
    } finally {
      (globalThis as unknown as { indexedDB: unknown }).indexedDB = origIdb;
    }
  });
});
