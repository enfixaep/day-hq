import { createInitialState } from '../defaults';
import { IDB_SCHEMA_VERSION, RestoredOpIntent } from '../core/contracts';
import { normalizeStatePure } from '../core/merge';
import { CloudHealthReport, CloudSettings, HQState, LessonBlock } from '../types';

const STATE_KEY = 'day_hq_state_v1';
const SETTINGS_KEY = 'day_hq_settings_v1';
const DIRTY_KEY = 'day_hq_dirty_v1';
const IDB_NAME = 'day_hq_idb';
const IDB_STORE = 'kv';
const IDB_V2_STORE = 'hq_v2';

const DEFAULT_ENDPOINT_URL =
  'https://script.google.com/macros/s/AKfycbwD7Xri7bpg1z56qt7gVUrAKJhlobIS5yViGVX9J_ElvtjB88SD1x-x-NNrtY5a6oap/exec';

let cachedIdbFactory: IDBFactory | null = null;
let cachedIdbPromise: Promise<IDBDatabase | null> | null = null;

function openIDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (cachedIdbPromise && cachedIdbFactory === indexedDB) {
    return cachedIdbPromise;
  }
  const factory = indexedDB;
  cachedIdbFactory = factory;
  const promise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = factory.open(IDB_NAME, IDB_SCHEMA_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
        if (!db.objectStoreNames.contains(IDB_V2_STORE)) {
          db.createObjectStore(IDB_V2_STORE);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const clearCache = () => {
          if (cachedIdbPromise === promise) {
            cachedIdbPromise = null;
          }
        };
        try {
          db.onclose = clearCache;
          db.onversionchange = () => {
            clearCache();
            try {
              db.close();
            } catch {
              // ignore
            }
          };
        } catch {
          // ignore mocked IDB without event properties
        }
        resolve(db);
      };
      req.onerror = () => {
        if (cachedIdbPromise === promise) cachedIdbPromise = null;
        resolve(null);
      };
    } catch {
      if (cachedIdbPromise === promise) cachedIdbPromise = null;
      resolve(null);
    }
  });
  cachedIdbPromise = promise;
  return promise;
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await openIDB();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openIDB();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Allows the local Windows Desktop App launcher to pass `#auth=<secretKey>`
 * via URL fragment (never sent over HTTP) for instant zero-setup sign-in,
 * immediately stripping the hash from window.location.
 */
export function consumeUrlHashAuth(): string | null {
  if (typeof window === 'undefined' || !window.location.hash) return null;
  try {
    const hash = window.location.hash.slice(1);
    const params = new URLSearchParams(hash);
    const key = params.get('auth')?.trim() || null;
    if (key) {
      window.history.replaceState(
        null,
        '',
        window.location.pathname + window.location.search
      );
      return key;
    }
  } catch {
    // ignore malformed hash
  }
  return null;
}

export function loadLocalStateSync(): HQState {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (raw) {
      return normalizeState(JSON.parse(raw) as HQState);
    }
  } catch {
    // fallback below
  }
  const initial = createInitialState();
  saveLocalState(initial);
  return initial;
}

export async function recoverFromIndexedDB(): Promise<{
  state: HQState | null;
  settings: CloudSettings | null;
}> {
  const [idbState, idbSettings] = await Promise.all([
    idbGet<HQState>(STATE_KEY),
    idbGet<CloudSettings>(SETTINGS_KEY),
  ]);
  return {
    state: idbState ? normalizeState(idbState) : null,
    settings: idbSettings,
  };
}

export function saveLocalState(state: HQState): void {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    // quota fallback
  }
  void idbSet(STATE_KEY, state);
}

export function loadCloudSettings(): CloudSettings {
  const hashKey = consumeUrlHashAuth();
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CloudSettings>;
      const merged: CloudSettings = {
        endpointUrl: parsed.endpointUrl || DEFAULT_ENDPOINT_URL,
        secretKey: hashKey || parsed.secretKey || '',
        theme: parsed.theme || 'system',
      };
      if (hashKey && hashKey !== parsed.secretKey) {
        saveCloudSettings(merged);
      }
      return merged;
    }
  } catch {
    // ignore
  }
  const initial: CloudSettings = {
    endpointUrl: DEFAULT_ENDPOINT_URL,
    secretKey: hashKey || '',
    theme: 'system',
  };
  if (hashKey) {
    saveCloudSettings(initial);
  }
  return initial;
}

export function extractSecretKey(raw: string): string {
  let cleaned = (raw || '').trim().replace(/^[`"'«»]+|[`"'«»]+$/g, '').trim();
  if (!cleaned) return '';

  const hashIdx = cleaned.indexOf('#');
  const queryIdx = cleaned.indexOf('?');
  if (cleaned.includes('#auth=') || cleaned.includes('?auth=') || (hashIdx !== -1 && cleaned.includes('auth='))) {
    try {
      const part =
        hashIdx !== -1
          ? cleaned.slice(hashIdx + 1)
          : queryIdx !== -1
          ? cleaned.slice(queryIdx + 1)
          : cleaned;
      const params = new URLSearchParams(part);
      const fromUrl = params.get('auth')?.trim();
      if (fromUrl) {
        return fromUrl.replace(/^[`"'«»]+|[`"'«»]+$/g, '').trim();
      }
    } catch {
      // fall through
    }
  }

  cleaned = cleaned.replace(/^(?:секретный\s+ключ|ключ|secretkey|key)\s*[:=]\s*/i, '').trim();
  cleaned = cleaned.replace(/^[`"'«»]+|[`"'«»]+$/g, '').trim();
  return cleaned;
}

export function requestPersistentStorage(): void {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
      void navigator.storage.persist().catch(() => {});
    }
  } catch {
    // ignore unsupported environments
  }
}

export function saveCloudSettings(settings: CloudSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore
  }
  void idbSet(SETTINGS_KEY, settings);
  if (settings.secretKey && settings.secretKey.trim()) {
    requestPersistentStorage();
  }
}

export function isLocalDirty(): boolean {
  return localStorage.getItem(DIRTY_KEY) === '1';
}

export function setLocalDirty(dirty: boolean): void {
  try {
    localStorage.setItem(DIRTY_KEY, dirty ? '1' : '0');
  } catch {
    // ignore
  }
}

export function normalizeState(s: Partial<HQState>): HQState {
  return normalizeStatePure(s as Partial<HQState> & Record<string, unknown>);
}

export interface RemoteSyncResponse {
  ok: boolean;
  unchanged?: boolean;
  retry?: boolean;
  code?: string;
  requireResync?: boolean;
  minSupportedRevision?: number;
  serverRevision?: number;
  version?: number;
  revision?: number;
  confirmedOpIds?: string[];
  ignoredRestoredIds?: string[];
  pendingIcloudCount?: number;
  deadLetterIcloudCount?: number;
  usedAi?: boolean;
  deduped?: boolean;
  error?: string;
  state?: HQState;
  inbox?: HQState['inbox'];
  lessons?: LessonBlock[];
  lessonsUpdatedAt?: string;
  mode?: 'instant' | 'inbox';
  results?: Array<{
    op?: string;
    kind?: string;
    title?: string;
    matches?: number;
    icloudOk?: boolean;
    icloudStatus?: 'saved_local' | 'saved_hq' | 'pending' | 'pending_icloud' | 'in_calendar' | 'failed_icloud';
  }>;
}

export async function checkCloudRevision(
  settings: CloudSettings
): Promise<{ ok: boolean; revision?: number; minSupportedRevision?: number; pendingIcloudCount?: number; unsupported?: boolean; error?: string }> {
  const res = await fetch(settings.endpointUrl.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'revision',
      key: settings.secretKey.trim(),
    }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    ok: boolean;
    revision?: number;
    minSupportedRevision?: number;
    pendingIcloudCount?: number;
    error?: string;
  };
  if (!data.ok && data.error === 'Неизвестное действие') {
    return { ok: false, unsupported: true };
  }
  return data;
}

export async function retryCloudIcloudFailed(
  settings: CloudSettings,
  uids?: string[]
): Promise<{ ok: boolean; retriedCount?: number; pendingCount?: number; deadLetterCount?: number; error?: string }> {
  const res = await fetch(settings.endpointUrl.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'icloud.retryFailed',
      key: settings.secretKey.trim(),
      uids,
    }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as {
    ok: boolean;
    retriedCount?: number;
    pendingCount?: number;
    deadLetterCount?: number;
    error?: string;
  };
}

export async function pullCloudState(
  settings: CloudSettings,
  opts?: { sinceRevision?: number; forceRefreshIcs?: boolean }
): Promise<RemoteSyncResponse> {
  const payload: Record<string, unknown> = {
    action: 'pull',
    key: settings.secretKey.trim(),
  };
  if (typeof opts?.sinceRevision === 'number' && opts.sinceRevision > 0) {
    payload.sinceRevision = opts.sinceRevision;
  }
  if (opts?.forceRefreshIcs) {
    payload.forceRefreshIcs = true;
  }
  const res = await fetch(settings.endpointUrl.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as RemoteSyncResponse;
}

export async function pushCloudState(
  settings: CloudSettings,
  state: HQState,
  restoredIds: string[] = [],
  opts?: { baseRevision?: number; opIds?: string[]; restoredOps?: RestoredOpIntent[] }
): Promise<RemoteSyncResponse> {
  const payload: Record<string, unknown> = {
    action: 'push',
    key: settings.secretKey.trim(),
    state,
    restoredIds,
    baseRevision: opts?.baseRevision,
    opIds: opts?.opIds,
  };
  if (opts?.restoredOps && opts.restoredOps.length > 0) {
    payload.restoredOps = opts.restoredOps;
  }
  const res = await fetch(settings.endpointUrl.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as RemoteSyncResponse;
}

export async function smartAddCloudItem(
  settings: CloudSettings,
  text: string,
  forceInbox = false,
  requestId?: string
): Promise<RemoteSyncResponse> {
  const res = await fetch(settings.endpointUrl.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'smart.add',
      key: settings.secretKey.trim(),
      text,
      forceInbox,
      requestId,
    }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as RemoteSyncResponse;
}

export async function fetchCloudHealth(
  settings: CloudSettings
): Promise<CloudHealthReport> {
  const res = await fetch(settings.endpointUrl.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'health',
      key: settings.secretKey.trim(),
    }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as CloudHealthReport & { error?: string };
}

export async function sendTestTelegramReminder(
  settings: CloudSettings
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(settings.endpointUrl.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'test.reminder',
      key: settings.secretKey.trim(),
    }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as { ok: boolean; error?: string };
}
