import { createInitialState } from '../defaults';
import { CloudSettings, HQState, LessonBlock } from '../types';

const STATE_KEY = 'day_hq_state_v1';
const SETTINGS_KEY = 'day_hq_settings_v1';
const DIRTY_KEY = 'day_hq_dirty_v1';
const DISMISSED_INBOX_KEY = 'day_hq_dismissed_inbox_v1';
const IDB_NAME = 'day_hq_idb';
const IDB_STORE = 'kv';

function openIDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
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

const DEFAULT_ENDPOINT_URL =
  'https://script.google.com/macros/s/AKfycbwD7Xri7bpg1z56qt7gVUrAKJhlobIS5yViGVX9J_ElvtjB88SD1x-x-NNrtY5a6oap/exec';

export function loadCloudSettings(): CloudSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CloudSettings>;
      return {
        endpointUrl: parsed.endpointUrl || DEFAULT_ENDPOINT_URL,
        secretKey: parsed.secretKey || '',
        theme: parsed.theme || 'system',
      };
    }
  } catch {
    // ignore
  }
  return { endpointUrl: DEFAULT_ENDPOINT_URL, secretKey: '', theme: 'system' };
}

export function saveCloudSettings(settings: CloudSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore
  }
  void idbSet(SETTINGS_KEY, settings);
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

export function loadDismissedInboxIds(): string[] {
  try {
    const raw = localStorage.getItem(DISMISSED_INBOX_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.slice(-100);
    }
  } catch {
    // ignore
  }
  return [];
}

export function recordDismissedInboxId(id: string): void {
  try {
    const cur = loadDismissedInboxIds();
    if (!cur.includes(id)) {
      cur.push(id);
      localStorage.setItem(DISMISSED_INBOX_KEY, JSON.stringify(cur.slice(-100)));
    }
  } catch {
    // ignore
  }
}

export function normalizeState(s: Partial<HQState>): HQState {
  const fallback = createInitialState();
  return {
    version: s.version ?? 1,
    revision: typeof s.revision === 'number' ? s.revision : 1,
    updatedAt: s.updatedAt || new Date().toISOString(),
    icsUrl: s.icsUrl ?? '',
    extraIcsUrl: s.extraIcsUrl ?? '',
    inbox: Array.isArray(s.inbox) ? s.inbox : [],
    tasks: Array.isArray(s.tasks) ? s.tasks : [],
    deadlines: Array.isArray(s.deadlines) ? s.deadlines : [],
    habits: Array.isArray(s.habits) && s.habits.length > 0 ? s.habits : fallback.habits,
    habitLogs: s.habitLogs && typeof s.habitLogs === 'object' ? s.habitLogs : {},
    lessonsCache: Array.isArray(s.lessonsCache) ? s.lessonsCache : [],
    gcalEventsCache: Array.isArray(s.gcalEventsCache) ? s.gcalEventsCache : [],
    customEvents: Array.isArray(s.customEvents) ? s.customEvents : [],
    lessonsUpdatedAt: s.lessonsUpdatedAt,
    agentLogs: Array.isArray(s.agentLogs) ? s.agentLogs : [],
  };
}

export interface RemoteSyncResponse {
  ok: boolean;
  error?: string;
  state?: HQState;
  inbox?: HQState['inbox'];
  lessons?: LessonBlock[];
  lessonsUpdatedAt?: string;
  mode?: 'instant' | 'inbox';
}

/**
 * Sends raw Russian text to cloud Gemini Flash for instant classification
 * (event -> Calendar + iCloud, task -> free slot + iCloud, deadline -> Deadlines).
 */
export async function smartAddCloudItem(
  settings: CloudSettings,
  text: string,
  forceInbox = false
): Promise<RemoteSyncResponse> {
  const res = await fetch(settings.endpointUrl.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'smart.add',
      key: settings.secretKey.trim(),
      text,
      forceInbox,
    }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as RemoteSyncResponse;
}

/**
 * Background fire-and-forget sync of a single event/task directly into iCloud CalDAV.
 */
export async function syncEventToICloud(
  settings: CloudSettings,
  event: {
    icloudUid: string;
    title: string;
    date: string;
    startTime: string;
    endTime: string;
    location?: string;
    description?: string;
  }
): Promise<void> {
  if (!settings.endpointUrl || !settings.secretKey || !navigator.onLine) return;
  try {
    await fetch(settings.endpointUrl.trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'icloud.syncEvent',
        key: settings.secretKey.trim(),
        event,
      }),
    });
  } catch {
    // non-blocking background iCloud sync
  }
}

/**
 * Background delete of an event/task from iCloud CalDAV.
 */
export async function deleteEventFromICloud(
  settings: CloudSettings,
  icloudUid: string
): Promise<void> {
  if (!settings.endpointUrl || !settings.secretKey || !navigator.onLine || !icloudUid) return;
  try {
    await fetch(settings.endpointUrl.trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'icloud.deleteEvent',
        key: settings.secretKey.trim(),
        icloudUid,
      }),
    });
  } catch {
    // non-blocking background iCloud delete
  }
}

/**
 * Fetches latest cloud state + server-parsed iCloud .ics schedule from Google Apps Script.
 */
export async function pullCloudState(settings: CloudSettings): Promise<RemoteSyncResponse> {
  const url = new URL(settings.endpointUrl.trim());
  url.searchParams.set('action', 'pull');
  url.searchParams.set('key', settings.secretKey.trim());

  const res = await fetch(url.toString(), {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as RemoteSyncResponse;
}

/**
 * Pushes local optimistic state to Google Apps Script (using text/plain to avoid CORS preflight on GAS!).
 */
export async function pushCloudState(
  settings: CloudSettings,
  state: HQState
): Promise<RemoteSyncResponse> {
  const res = await fetch(settings.endpointUrl.trim(), {
    method: 'POST',
    // Google Apps Script Web Apps handle text/plain POST without CORS OPTIONS failure!
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'push',
      key: settings.secretKey.trim(),
      state,
      dismissedInboxIds: loadDismissedInboxIds(),
    }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as RemoteSyncResponse;
}
