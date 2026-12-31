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
  RestoredOpIntent,
  STATE_SCHEMA_VERSION,
  SyncConflict,
} from './contracts';
import { applyPendingOpsToSnapshot, mergeEntityFieldLevel, normalizeStatePure } from './merge';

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
  ackedOpIds?: string[];
  migration?: MigrationMetadata;
}

export interface AckCommitOptions {
  ackedOpIds?: string[];
  ackedRestoredIds?: string[];
  connectionId?: string;
}

export interface AtomicCommitResult {
  ok: boolean;
  committed?: LocalDatabaseRecord;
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
    if (localStorage.getItem(key) === val) return true;
    localStorage.setItem(key, val);
    return true;
  } catch {
    return false;
  }
}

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
        if (!db.objectStoreNames.contains(IDB_LEGACY_STORE)) {
          db.createObjectStore(IDB_LEGACY_STORE);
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

const MAX_ACKED_OP_IDS = 500;

function mergeAckedIds(
  connectionId: string,
  a?: string[],
  b?: string[],
  ackOpts?: AckCommitOptions
): string[] {
  const extra =
    ackOpts && (!ackOpts.connectionId || ackOpts.connectionId === connectionId)
      ? ackOpts.ackedOpIds || []
      : [];
  const merged = Array.from(new Set([...(a || []), ...(b || []), ...extra].filter(Boolean)));
  return merged.slice(-MAX_ACKED_OP_IDS);
}

export function mergeLocalRecords(
  tabRec: LocalDatabaseRecord,
  liveRec: LocalDatabaseRecord,
  ackOpts?: AckCommitOptions
): LocalDatabaseRecord {
  const connId = tabRec.connectionId;
  const sameConn = liveRec.connectionId === connId;
  const mergedAcked = mergeAckedIds(
    connId,
    sameConn ? liveRec.ackedOpIds : [],
    tabRec.ackedOpIds,
    ackOpts
  );
  const ackedSet = new Set(mergedAcked);

  const opMap = new Map<string, OpEntry>();
  for (const op of liveRec.pendingOps) {
    if (op.connectionId === connId && ackedSet.has(op.opId)) continue;
    opMap.set(op.opId, op);
  }
  for (const op of tabRec.pendingOps) {
    if (op.connectionId === connId && ackedSet.has(op.opId)) continue;
    opMap.set(op.opId, op);
  }
  const mergedOps = Array.from(opMap.values()).sort((x, y) => {
    if (x.seq !== y.seq) return x.seq - y.seq;
    return (Date.parse(x.createdAt) || 0) - (Date.parse(y.createdAt) || 0);
  });

  const restoredOpsMap = new Map<string, RestoredOpIntent>();
  for (const ro of [...(liveRec.restoredOps || []), ...(tabRec.restoredOps || [])]) {
    if (!ro || !ro.opId || !ro.entityId) continue;
    if (ackedSet.has(ro.opId)) continue;
    restoredOpsMap.set(`${ro.opId}|${ro.entityId}`, ro);
  }
  const mergedRestoredOps = Array.from(restoredOpsMap.values());

  const activeRestoredFromOps = new Set<string>();
  for (const op of mergedOps) {
    if (op.connectionId !== connId) continue;
    for (const rid of op.restoredIds || []) activeRestoredFromOps.add(rid);
    for (const ro of op.restoredOps || []) {
      if (ro && ro.entityId && !ackedSet.has(ro.opId)) activeRestoredFromOps.add(ro.entityId);
    }
  }
  for (const ro of mergedRestoredOps) activeRestoredFromOps.add(ro.entityId);

  const ackedRestoredSet = new Set(
    ackOpts && (!ackOpts.connectionId || ackOpts.connectionId === connId)
      ? ackOpts.ackedRestoredIds || []
      : []
  );

  // Exclude acked restoredIds unless kept alive by a surviving unacked op
  const liveRestoredFiltered = liveRec.restoredIds.filter(
    (id) => !ackedRestoredSet.has(id) || activeRestoredFromOps.has(id)
  );
  const tabRestoredFiltered = tabRec.restoredIds.filter(
    (id) => !ackedRestoredSet.has(id) || activeRestoredFromOps.has(id)
  );
  // If liveRec is newer (acked) and has zero pending ops for connId, don't let stale tab resurrect restoredIds
  const liveHasNewerAck =
    sameConn &&
    liveRec.localSeq >= tabRec.localSeq &&
    (liveRec.ackedOpIds?.length || 0) > (tabRec.ackedOpIds?.length || 0);
  const mergedRestored = Array.from(
    new Set(
      liveHasNewerAck && activeRestoredFromOps.size === 0
        ? liveRestoredFiltered
        : [...liveRestoredFiltered, ...tabRestoredFiltered]
    )
  );

  const confMap = new Map<string, SyncConflict>();
  for (const c of liveRec.conflicts) confMap.set(c.id, c);
  for (const c of tabRec.conflicts) confMap.set(c.id, c);

  let mergedState = mergeLocalStates(liveRec.state, tabRec.state, mergedRestored);
  // Ensure every unacked entity op for this connection is reflected in mergedState
  // so torn localStorage mirrors or concurrent tab commits can never drop a queued entity.
  const connUnackedOps = mergedOps.filter(
    (op) => op.connectionId === connId && op.entityType !== 'state' && op.action !== 'delete'
  );
  if (connUnackedOps.length > 0) {
    const missingOps: OpEntry[] = [];
    const deletedSet = new Set(mergedState.deletedIds || []);
    for (const op of connUnackedOps) {
      if (deletedSet.has(op.entityId)) continue;
      const colList = (mergedState[op.entityType as EntityCollectionName] as Array<Record<string, unknown>> | undefined) || [];
      const exists = colList.some((item) => String(item?.id || '') === op.entityId);
      if (!exists && op.fields && Object.keys(op.fields).length > 0) {
        missingOps.push(op);
      }
    }
    if (missingOps.length > 0) {
      mergedState = applyPendingOpsToSnapshot(mergedState, missingOps).state;
    }
  }
  return {
    schemaVersion: Math.max(tabRec.schemaVersion, liveRec.schemaVersion),
    connectionId: connId,
    isDemo: tabRec.isDemo && liveRec.isDemo,
    serverRevision: Math.max(tabRec.serverRevision, liveRec.serverRevision),
    localSeq: Math.max(tabRec.localSeq, liveRec.localSeq),
    state: mergedState,
    pendingOps: mergedOps,
    conflicts: Array.from(confMap.values()),
    restoredIds: mergedRestored,
    restoredOps: mergedRestoredOps,
    ackedOpIds: mergedAcked,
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
    const ackedOpIds = (meta.ackedOpIds || []).slice(-MAX_ACKED_OP_IDS);
    const ackedSet = new Set(ackedOpIds);
    const pendingOps = loadPendingOpsSync().filter(
      (op) => !(op.connectionId === (meta.connectionId || connectionId) && ackedSet.has(op.opId))
    );
    return {
      schemaVersion: meta.schemaVersion || STATE_SCHEMA_VERSION,
      connectionId: meta.connectionId || connectionId,
      isDemo: Boolean(meta.isDemo) && Boolean(parsed.isDemo),
      serverRevision: meta.serverRevision || state.revision || 1,
      localSeq: meta.localSeq || 0,
      state,
      pendingOps,
      conflicts: loadConflictsSync(),
      restoredIds: loadRestoredIdsSync(),
      ackedOpIds,
      lastSyncedAt: meta.lastSyncedAt,
      migration: meta.migration,
    };
  } catch {
    return null;
  }
}

export async function commitRecordToIDB(
  record: LocalDatabaseRecord,
  ackOpts?: AckCommitOptions
): Promise<AtomicCommitResult> {
  const connId = record.connectionId;
  const baseAcked = mergeAckedIds(connId, record.ackedOpIds, [], ackOpts);
  const baseAckedSet = new Set(baseAcked);
  const baseCleaned: LocalDatabaseRecord = {
    ...record,
    pendingOps: record.pendingOps.filter(
      (op) => !(op.connectionId === connId && baseAckedSet.has(op.opId))
    ),
    restoredOps: (record.restoredOps || []).filter((ro) => !baseAckedSet.has(ro.opId)),
    ackedOpIds: baseAcked,
  };
  const db = await openIDB();
  if (!db) return { ok: true, committed: baseCleaned };
  return new Promise((resolve) => {
    let committedRecord: LocalDatabaseRecord = baseCleaned;
    try {
      const tx = db.transaction([IDB_V2_STORE, IDB_LEGACY_STORE], 'readwrite');
      const v2Store = tx.objectStore(IDB_V2_STORE);
      const legacyStore = tx.objectStore(IDB_LEGACY_STORE);
      const getReq = v2Store.get('active');
      getReq.onsuccess = () => {
        const existing = getReq.result as LocalDatabaseRecord | undefined;
        let toWrite = baseCleaned;
        if (existing && existing.connectionId === connId) {
          const allAcked = mergeAckedIds(connId, existing.ackedOpIds, baseCleaned.ackedOpIds, ackOpts);
          const allAckedSet = new Set(allAcked);
          const unackedExistingOps = (existing.pendingOps || []).filter(
            (o) => !(o.connectionId === connId && allAckedSet.has(o.opId))
          );
          const recOpIds = new Set(baseCleaned.pendingOps.map((o) => o.opId));
          const hasExtraIdbOps = unackedExistingOps.some((o) => !recOpIds.has(o.opId));
          const ackedRestoredSet = new Set(
            ackOpts && (!ackOpts.connectionId || ackOpts.connectionId === connId)
              ? ackOpts.ackedRestoredIds || []
              : []
          );
          const recRestoredSet = new Set(baseCleaned.restoredIds);
          const hasExtraRestored = (existing.restoredIds || []).some(
            (id) => !ackedRestoredSet.has(id) && !recRestoredSet.has(id)
          );
          if (existing.localSeq > baseCleaned.localSeq || hasExtraIdbOps || hasExtraRestored) {
            toWrite = mergeLocalRecords(baseCleaned, existing, ackOpts);
          } else {
            toWrite = {
              ...baseCleaned,
              ackedOpIds: allAcked,
            };
          }
        }
        committedRecord = toWrite;
        v2Store.put(toWrite, 'active');
        legacyStore.put(toWrite.state, LEGACY_STATE_KEY);
      };
      getReq.onerror = () => {
        committedRecord = baseCleaned;
        v2Store.put(baseCleaned, 'active');
        legacyStore.put(baseCleaned.state, LEGACY_STATE_KEY);
      };
      tx.oncomplete = () => resolve({ ok: true, committed: committedRecord });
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
        ackedOpIds: Array.isArray(parsed.ackedOpIds)
          ? parsed.ackedOpIds.filter((x): x is string => typeof x === 'string').slice(-MAX_ACKED_OP_IDS)
          : [],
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
  const ackedOpIds = (existingMeta.ackedOpIds || []).slice(-MAX_ACKED_OP_IDS);
  const ackedSet = new Set(ackedOpIds);
  const restoredIds = loadRestoredIdsSync();
  const conflicts = loadConflictsSync();

  let pendingOps = existingOps.filter(
    (op) => !(op.connectionId === connectionId && ackedSet.has(op.opId))
  );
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
    ackedOpIds,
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
    ackedOpIds: record.ackedOpIds,
    migration: record.migration,
  });

  return record;
}

function mirrorRecordToLocalStorage(record: LocalDatabaseRecord): boolean {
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
    ackedOpIds: (record.ackedOpIds || []).slice(-MAX_ACKED_OP_IDS),
    migration: record.migration,
  });
  return s1 && s2 && s3 && s4 && s5 && s6;
}

function readLiveRecordForConn(connectionId: string): LocalDatabaseRecord | null {
  const rawState = safeLocalGet(LEGACY_STATE_KEY);
  if (!rawState) return null;
  try {
    const parsed = JSON.parse(rawState) as Partial<HQState>;
    const meta = loadMetaSync(connectionId);
    if (meta.connectionId !== connectionId) return null;
    const state = normalizeStatePure(parsed as Partial<HQState> & Record<string, unknown>);
    return {
      schemaVersion: meta.schemaVersion || STATE_SCHEMA_VERSION,
      connectionId: meta.connectionId,
      isDemo: Boolean(meta.isDemo) && Boolean(parsed.isDemo),
      serverRevision: meta.serverRevision || state.revision || 1,
      localSeq: meta.localSeq || 0,
      state,
      pendingOps: loadPendingOpsSync(),
      conflicts: loadConflictsSync(),
      restoredIds: loadRestoredIdsSync(),
      ackedOpIds: (meta.ackedOpIds || []).slice(-MAX_ACKED_OP_IDS),
      lastSyncedAt: meta.lastSyncedAt,
      migration: meta.migration,
    };
  } catch {
    return null;
  }
}

const inTabTxQueues = new Map<string, Promise<unknown>>();

async function withLocalTxLock<T>(connectionId: string, fn: () => Promise<T>): Promise<T> {
  const lockName = `day_hq_local_tx_${connectionId}`;
  const navLocks =
    typeof navigator !== 'undefined' &&
    navigator.locks &&
    typeof navigator.locks.request === 'function'
      ? navigator.locks
      : null;

  const runInTab = (): Promise<T> => {
    const prev = inTabTxQueues.get(lockName) || Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.then(
      () => undefined,
      () => undefined
    );
    inTabTxQueues.set(lockName, tail);
    return next;
  };

  if (navLocks) {
    return navLocks.request(lockName, () => runInTab());
  }
  return runInTab();
}

/**
 * Atomically persists state + pendingOps + restoredIds + meta to IndexedDB (authoritative)
 * and mirrors to localStorage under a cross-tab Web Lock, excluding connection-scoped
 * confirmed ops so neither IDB nor stale tabs can resurrect them or tear the mirror.
 */
export async function persistLocalTransaction(
  record: LocalDatabaseRecord,
  ackOpts?: AckCommitOptions
): Promise<AtomicCommitResult> {
  const connId = record.connectionId;
  return withLocalTxLock(connId, async () => {
    const liveBefore = readLiveRecordForConn(connId);
    let preMerged: LocalDatabaseRecord = {
      ...record,
      ackedOpIds: mergeAckedIds(connId, record.ackedOpIds, [], ackOpts),
    };
    if (liveBefore && liveBefore.connectionId === connId) {
      const allAcked = mergeAckedIds(connId, liveBefore.ackedOpIds, preMerged.ackedOpIds, ackOpts);
      const allAckedSet = new Set(allAcked);
      const preIds = new Set(preMerged.pendingOps.map((o) => o.opId));
      const hasExtraLiveOps = liveBefore.pendingOps.some(
        (o) => !(o.connectionId === connId && allAckedSet.has(o.opId)) && !preIds.has(o.opId)
      );
      if (liveBefore.localSeq > preMerged.localSeq || hasExtraLiveOps) {
        preMerged = mergeLocalRecords(preMerged, liveBefore, ackOpts);
      } else {
        preMerged = {
          ...preMerged,
          pendingOps: preMerged.pendingOps.filter(
            (o) => !(o.connectionId === connId && allAckedSet.has(o.opId))
          ),
          ackedOpIds: allAcked,
        };
      }
    }

    const idbRes = await commitRecordToIDB(preMerged, ackOpts);
    let finalRecord = idbRes.committed || preMerged;

    const liveAfter = readLiveRecordForConn(connId);
    if (liveAfter && liveAfter.connectionId === connId) {
      const allAcked = mergeAckedIds(connId, liveAfter.ackedOpIds, finalRecord.ackedOpIds, ackOpts);
      const allAckedSet = new Set(allAcked);
      const finIds = new Set(finalRecord.pendingOps.map((o) => o.opId));
      const hasConcurrentLiveOps = liveAfter.pendingOps.some(
        (o) => !(o.connectionId === connId && allAckedSet.has(o.opId)) && !finIds.has(o.opId)
      );
      if (liveAfter.localSeq > finalRecord.localSeq || hasConcurrentLiveOps) {
        finalRecord = mergeLocalRecords(finalRecord, liveAfter, ackOpts);
      }
    }

    const mirrored = mirrorRecordToLocalStorage(finalRecord);
    if (!mirrored) {
      return { ok: false, committed: finalRecord, error: 'Недостаточно прав или места в локальном хранилище браузера' };
    }
    return { ...idbRes, committed: finalRecord };
  });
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
