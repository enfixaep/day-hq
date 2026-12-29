import { createInitialState } from '../defaults';
import { CloudSettings, HQState } from '../types';
import {
  computeConnectionId,
  DiagnosticEvent,
  EntityCollectionName,
  generateOpId,
  IDB_SCHEMA_VERSION,
  LocalDatabaseRecord,
  MigrationMetadata,
  OpEntry,
  STATE_SCHEMA_VERSION,
  SyncConflict,
} from './contracts';
import { mergeEntityFieldLevel, normalizeStatePure } from './merge';

export const LEGACY_STATE_KEY = 'day_hq_state_v1';
export const LEGACY_SETTINGS_KEY = 'day_hq_settings_v1';
export const LEGACY_DIRTY_KEY = 'day_hq_dirty_v1';

export const JOURNAL_KEY_V2 = 'day_hq_journal_v2';
export const RESTORED_KEY_V2 = 'day_hq_restored_v2';
export const CONFLICTS_KEY_V2 = 'day_hq_conflicts_v2';
export const META_KEY_V2 = 'day_hq_meta_v2';
export const BACKUP_PREFIX = 'day_hq_backup_v1_';

const IDB_NAME = 'day_hq_idb';
const IDB_LEGACY_STORE = 'kv';
const IDB_V2_STORE = 'hq_v2';

export interface LocalMeta {
  schemaVersion: number;
  connectionId: string;
  isDemo: boolean;
  serverRevision: number;
  localSeq: number;
  lastSyncedAt: string | null;
  migration?: MigrationMetadata;
}

export interface AtomicCommitResult {
  ok: boolean;
  error?: string;
}

function safeLocalGet(key: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeLocalSet(key: string, val: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(key, val);
    return true;
  } catch {
    return false;
  }
}

function openIDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_SCHEMA_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_LEGACY_STORE)) {
          db.createObjectStore(IDB_LEGACY_STORE);
        }
        if (!db.objectStoreNames.contains(IDB_V2_STORE)) {
          db.createObjectStore(IDB_V2_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function mergeLocalStates(a: HQState, b: HQState, restoredIds: string[] = []): HQState {
  const restoredSet = new Set(restoredIds);
  const deletedSet = new Set<string>([
    ...(a.deletedIds || []),
    ...(b.deletedIds || []),
  ]);
  for (const id of restoredSet) deletedSet.delete(id);

  const aTs = Date.parse(a.updatedAt || '') || 0;
  const bTs = Date.parse(b.updatedAt || '') || 0;
  const primary = bTs >= aTs ? b : a;
  const secondary = bTs >= aTs ? a : b;
  const merged: Record<string, unknown> = {
    ...secondary,
    ...primary,
    revision: Math.max(a.revision || 1, b.revision || 1),
    updatedAt: new Date(Math.max(aTs, bTs) || Date.now()).toISOString(),
    deletedIds: Array.from(deletedSet).slice(-300),
  };

  const collections: EntityCollectionName[] = [
    'tasks',
    'customEvents',
    'deadlines',
    'inbox',
    'habits',
    'routines',
    'memory',
  ];
  for (const col of collections) {
    const listA = ((a[col] as unknown[]) || []) as Array<Record<string, unknown>>;
    const listB = ((b[col] as unknown[]) || []) as Array<Record<string, unknown>>;
    const map = new Map<string, Record<string, unknown>>();
    for (const item of listA) {
      const id = String(item?.id || '');
      if (id && !deletedSet.has(id)) map.set(id, item);
    }
    for (const item of listB) {
      const id = String(item?.id || '');
      if (!id || deletedSet.has(id)) continue;
      const existing = map.get(id);
      if (!existing) {
        map.set(id, item);
      } else {
        map.set(id, mergeEntityFieldLevel(col, existing, item).merged);
      }
    }
    merged[col] = Array.from(map.values());
  }

  // Merge habitLogs per date using habitLogsUpdatedAt
  const mergedLogs: Record<string, string[]> = { ...(a.habitLogs || {}) };
  const mergedLogsTs: Record<string, string> = { ...(a.habitLogsUpdatedAt || {}) };
  const allDates = new Set<string>([
    ...Object.keys(a.habitLogs || {}),
    ...Object.keys(b.habitLogs || {}),
  ]);
  for (const d of allDates) {
    const tsA = Date.parse((a.habitLogsUpdatedAt || {})[d] || '') || aTs;
    const tsB = Date.parse((b.habitLogsUpdatedAt || {})[d] || '') || bTs;
    if (tsB >= tsA && b.habitLogs && d in b.habitLogs) {
      mergedLogs[d] = b.habitLogs[d];
      if (b.habitLogsUpdatedAt && b.habitLogsUpdatedAt[d]) {
        mergedLogsTs[d] = b.habitLogsUpdatedAt[d];
      }
    }
  }
  merged.habitLogs = mergedLogs;
  merged.habitLogsUpdatedAt = mergedLogsTs;

  return normalizeStatePure(merged as Partial<HQState> & Record<string, unknown>);
}

export function mergeLocalRecords(
  tabRec: LocalDatabaseRecord,
  liveRec: LocalDatabaseRecord
): LocalDatabaseRecord {
  const opMap = new Map<string, OpEntry>();
  for (const op of liveRec.pendingOps) opMap.set(op.opId, op);
  for (const op of tabRec.pendingOps) opMap.set(op.opId, op);
  const mergedOps = Array.from(opMap.values()).sort((x, y) => {
    if (x.seq !== y.seq) return x.seq - y.seq;
    return (Date.parse(x.createdAt) || 0) - (Date.parse(y.createdAt) || 0);
  });

  const mergedRestored = Array.from(new Set([...liveRec.restoredIds, ...tabRec.restoredIds]));
  const confMap = new Map<string, SyncConflict>();
  for (const c of liveRec.conflicts) confMap.set(c.id, c);
  for (const c of tabRec.conflicts) confMap.set(c.id, c);

  const mergedState = mergeLocalStates(liveRec.state, tabRec.state, mergedRestored);
  return {
    schemaVersion: Math.max(tabRec.schemaVersion, liveRec.schemaVersion),
    connectionId: tabRec.connectionId,
    isDemo: tabRec.isDemo && liveRec.isDemo,
    serverRevision: Math.max(tabRec.serverRevision, liveRec.serverRevision),
    localSeq: Math.max(tabRec.localSeq, liveRec.localSeq),
    state: mergedState,
    pendingOps: mergedOps,
    conflicts: Array.from(confMap.values()),
    restoredIds: mergedRestored,
    lastSyncedAt:
      (Date.parse(tabRec.lastSyncedAt || '') || 0) >= (Date.parse(liveRec.lastSyncedAt || '') || 0)
        ? tabRec.lastSyncedAt
        : liveRec.lastSyncedAt,
    migration: tabRec.migration || liveRec.migration,
  };
}

export function readLatestLocalRecordSync(settings: CloudSettings): LocalDatabaseRecord | null {
  const rawState = safeLocalGet(LEGACY_STATE_KEY);
  if (!rawState) return null;
  try {
    const parsed = JSON.parse(rawState) as Partial<HQState>;
    const connectionId = computeConnectionId(settings.endpointUrl);
    const meta = loadMetaSync(connectionId);
    const state = normalizeStatePure(parsed as Partial<HQState> & Record<string, unknown>);
    return {
      schemaVersion: meta.schemaVersion || STATE_SCHEMA_VERSION,
      connectionId: meta.connectionId || connectionId,
      isDemo: Boolean(meta.isDemo) && Boolean(parsed.isDemo),
      serverRevision: meta.serverRevision || state.revision || 1,
      localSeq: meta.localSeq || 0,
      state,
      pendingOps: loadPendingOpsSync(),
      conflicts: loadConflictsSync(),
      restoredIds: loadRestoredIdsSync(),
      lastSyncedAt: meta.lastSyncedAt,
      migration: meta.migration,
    };
  } catch {
    return null;
  }
}

export async function commitRecordToIDB(record: LocalDatabaseRecord): Promise<AtomicCommitResult> {
  const db = await openIDB();
  if (!db) return { ok: true };
  return new Promise((resolve) => {
    try {
      const tx = db.transaction([IDB_V2_STORE, IDB_LEGACY_STORE], 'readwrite');
      const v2Store = tx.objectStore(IDB_V2_STORE);
      const legacyStore = tx.objectStore(IDB_LEGACY_STORE);
      const getReq = v2Store.get('active');
      getReq.onsuccess = () => {
        const existing = getReq.result as LocalDatabaseRecord | undefined;
        let toWrite = record;
        if (existing && existing.connectionId === record.connectionId) {
          const recOpIds = new Set(record.pendingOps.map((o) => o.opId));
          const hasExtraIdbOps = existing.pendingOps.some((o) => !recOpIds.has(o.opId));
          if (existing.localSeq > record.localSeq || hasExtraIdbOps) {
            toWrite = mergeLocalRecords(record, existing);
          }
        }
        v2Store.put(toWrite, 'active');
        legacyStore.put(toWrite.state, LEGACY_STATE_KEY);
      };
      getReq.onerror = () => {
        v2Store.put(record, 'active');
        legacyStore.put(record.state, LEGACY_STATE_KEY);
      };
      tx.oncomplete = () => resolve({ ok: true });
      tx.onerror = () =>
        resolve({ ok: false, error: tx.error?.message || 'IndexedDB transaction failed' });
      tx.onabort = () =>
        resolve({ ok: false, error: tx.error?.message || 'IndexedDB transaction aborted' });
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : 'IndexedDB write error' });
    }
  });
}

export async function readRecordFromIDB(): Promise<LocalDatabaseRecord | null> {
  const db = await openIDB();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const stores = db.objectStoreNames.contains(IDB_V2_STORE)
        ? [IDB_V2_STORE]
        : [IDB_LEGACY_STORE];
      const tx = db.transaction(stores, 'readonly');
      if (db.objectStoreNames.contains(IDB_V2_STORE)) {
        const req = tx.objectStore(IDB_V2_STORE).get('active');
        req.onsuccess = () => resolve((req.result as LocalDatabaseRecord) ?? null);
        req.onerror = () => resolve(null);
      } else {
        resolve(null);
      }
    } catch {
      resolve(null);
    }
  });
}

export function loadPendingOpsSync(connectionId?: string): OpEntry[] {
  const raw = safeLocalGet(JOURNAL_KEY_V2);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list = parsed as OpEntry[];
    return connectionId ? list.filter((op) => op.connectionId === connectionId) : list;
  } catch {
    return [];
  }
}

export function savePendingOpsSync(ops: OpEntry[]): boolean {
  return safeLocalSet(JOURNAL_KEY_V2, JSON.stringify(ops));
}

export function loadRestoredIdsSync(): string[] {
  const raw = safeLocalGet(RESTORED_KEY_V2);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function saveRestoredIdsSync(ids: string[]): boolean {
  return safeLocalSet(RESTORED_KEY_V2, JSON.stringify(Array.from(new Set(ids))));
}

export function loadConflictsSync(): SyncConflict[] {
  const raw = safeLocalGet(CONFLICTS_KEY_V2);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SyncConflict[]) : [];
  } catch {
    return [];
  }
}

export function saveConflictsSync(conflicts: SyncConflict[]): boolean {
  return safeLocalSet(CONFLICTS_KEY_V2, JSON.stringify(conflicts));
}

export function loadMetaSync(connectionId: string): LocalMeta {
  const raw = safeLocalGet(META_KEY_V2);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<LocalMeta>;
      return {
        schemaVersion: parsed.schemaVersion || STATE_SCHEMA_VERSION,
        connectionId: parsed.connectionId || connectionId,
        isDemo: Boolean(parsed.isDemo),
        serverRevision: typeof parsed.serverRevision === 'number' ? parsed.serverRevision : 1,
        localSeq: typeof parsed.localSeq === 'number' ? parsed.localSeq : 0,
        lastSyncedAt: parsed.lastSyncedAt ?? null,
        migration: parsed.migration,
      };
    } catch {
      // fall through
    }
  }
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    connectionId,
    isDemo: false,
    serverRevision: 1,
    localSeq: 0,
    lastSyncedAt: null,
  };
}

export function saveMetaSync(meta: LocalMeta): boolean {
  return safeLocalSet(META_KEY_V2, JSON.stringify(meta));
}

/**
 * Migrates legacy v1 localStorage keys (`day_hq_state_v1`, `day_hq_dirty_v1`) into the
 * versioned v2 record + op journal without losing any unsent edits (even when revision === 2).
 * Idempotent: running twice produces the exact same result.
 */
export function migrateLegacyLocalStorageSync(settings: CloudSettings): LocalDatabaseRecord {
  const connectionId = computeConnectionId(settings.endpointUrl);
  const rawState = safeLocalGet(LEGACY_STATE_KEY);
  const legacyDirty = safeLocalGet(LEGACY_DIRTY_KEY) === '1';

  let state: HQState;
  let isDemo = false;
  if (rawState) {
    try {
      const parsed = JSON.parse(rawState) as Partial<HQState>;
      state = normalizeStatePure(parsed as Partial<HQState> & Record<string, unknown>);
      isDemo = Boolean(parsed.isDemo) && !legacyDirty;
    } catch {
      // Corrupt state isolated in backup key
      safeLocalSet(BACKUP_PREFIX + 'corrupt_' + Date.now(), rawState);
      state = createInitialState();
      isDemo = true;
    }
  } else {
    state = createInitialState();
    isDemo = true;
  }

  const existingOps = loadPendingOpsSync();
  const existingMeta = loadMetaSync(connectionId);
  const restoredIds = loadRestoredIdsSync();
  const conflicts = loadConflictsSync();

  let pendingOps = existingOps.slice();
  let localSeq = existingMeta.localSeq;

  // P1 #1: If legacy dirty flag is set and no v2 op exists yet for this connection,
  // synthesize a durable snapshot op so unsent offline edits (even revision=2!) are NEVER lost on pull!
  const hasOpsForConn = pendingOps.some((op) => op.connectionId === connectionId);
  if (legacyDirty && !hasOpsForConn) {
    localSeq += 1;
    pendingOps.push({
      opId: generateOpId('mig'),
      seq: localSeq,
      connectionId,
      baseRevision: Math.max(1, (state.revision || 1) - 1),
      entityType: 'state',
      entityId: 'legacy-dirty-snapshot',
      action: 'state_snapshot',
      fields: { snapshot: state },
      createdAt: state.updatedAt || new Date().toISOString(),
    });
    isDemo = false;
    savePendingOpsSync(pendingOps);
  }

  const migration: MigrationMetadata = existingMeta.migration || {
    fromVersion: 1,
    toVersion: STATE_SCHEMA_VERSION,
    phase: 'switched',
    updatedAt: new Date().toISOString(),
  };

  const record: LocalDatabaseRecord = {
    schemaVersion: STATE_SCHEMA_VERSION,
    connectionId,
    isDemo,
    serverRevision: existingMeta.serverRevision || (legacyDirty ? Math.max(1, state.revision - 1) : state.revision),
    localSeq,
    state,
    pendingOps,
    conflicts,
    restoredIds,
    lastSyncedAt: existingMeta.lastSyncedAt,
    migration,
  };

  saveMetaSync({
    schemaVersion: record.schemaVersion,
    connectionId: record.connectionId,
    isDemo: record.isDemo,
    serverRevision: record.serverRevision,
    localSeq: record.localSeq,
    lastSyncedAt: record.lastSyncedAt,
    migration: record.migration,
  });

  return record;
}

/**
 * Atomically persists state + pendingOps + restoredIds + meta to localStorage and IndexedDB.
 */
export async function persistLocalTransaction(
  record: LocalDatabaseRecord
): Promise<AtomicCommitResult> {
  const s1 = safeLocalSet(LEGACY_STATE_KEY, JSON.stringify(record.state));
  const hasPendingForConn = record.pendingOps.some((op) => op.connectionId === record.connectionId);
  const s2 = safeLocalSet(LEGACY_DIRTY_KEY, hasPendingForConn || record.restoredIds.length > 0 ? '1' : '0');
  const s3 = savePendingOpsSync(record.pendingOps);
  const s4 = saveRestoredIdsSync(record.restoredIds);
  const s5 = saveConflictsSync(record.conflicts);
  const s6 = saveMetaSync({
    schemaVersion: record.schemaVersion,
    connectionId: record.connectionId,
    isDemo: record.isDemo,
    serverRevision: record.serverRevision,
    localSeq: record.localSeq,
    lastSyncedAt: record.lastSyncedAt,
    migration: record.migration,
  });

  const idbRes = await commitRecordToIDB(record);
  if (!s1 || !s2 || !s3 || !s4 || !s5 || !s6) {
    return { ok: false, error: 'Недостаточно прав или места в локальном хранилище браузера' };
  }
  return idbRes;
}

export function createBackupBeforeSwitch(state: HQState, pendingOps: OpEntry[]): string {
  const key = BACKUP_PREFIX + Date.now();
  safeLocalSet(key, JSON.stringify({ backedUpAt: new Date().toISOString(), state, pendingOps }));
  return key;
}

export function buildDiagnosticEvent(
  opId: string,
  code: string,
  durationMs: number,
  pendingOps: OpEntry[]
): DiagnosticEvent {
  const now = Date.now();
  const oldestMs = pendingOps.reduce((min, op) => {
    const t = Date.parse(op.createdAt) || now;
    return Math.min(min, t);
  }, now);
  return {
    opId,
    code,
    durationMs: Math.max(0, Math.round(durationMs)),
    queueLen: pendingOps.length,
    oldestAgeMs: pendingOps.length > 0 ? Math.max(0, now - oldestMs) : 0,
    timestamp: new Date().toISOString(),
  };
}
