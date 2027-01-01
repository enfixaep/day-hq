import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CloudSettings,
  DeadlineItem,
  DeadlineSize,
  HabitConfig,
  HabitFrequency,
  HQState,
  InboxItem,
  LessonBlock,
  MemoryCategory,
  MemoryFact,
  RoutineRule,
  ScheduledTask,
  SyncStatus,
  TaskTag,
  ThemeMode,
} from '../types';
import {
  addDaysISO,
  findNextSlot,
  findSmartSlotForDay,
  getUnifiedCalendarEvents,
  materializeRoutinesForDates,
  minutesToTime,
  planBatchDeferral,
  timeToMinutes,
  todayISO,
} from '../lib/dates';
import { DEFAULT_ICS_HORIZON_DAYS, parseICSLessons } from '../lib/ics';
import { parseNaturalRussianTask } from '../lib/nlp';
import { QuickCaptureDraftLike, resolveQuickCaptureIntent } from '../lib/viewHelpers';
import {
  computeConnectionId,
  DiagnosticEvent,
  generateOpId,
  LocalDatabaseRecord,
  OpEntry,
  RestoredOpIntent,
  STATE_SCHEMA_VERSION,
  SyncConflict,
} from '../core/contracts';
import { applyPendingOpsToSnapshot, verifyCalendarUrlsPushAck } from '../core/merge';
import {
  AckCommitOptions,
  buildCompactOpForMutation,
  buildDiagnosticEvent,
  compactPendingOpsForStorage,
  createBackupBeforeSwitch,
  hasLocalMirrorDivergence,
  JOURNAL_KEY_V2,
  LEGACY_STATE_KEY,
  mergeLocalRecords,
  META_KEY_V2,
  migrateLegacyLocalStorageSync,
  persistLocalTransaction,
  readLatestLocalRecordSync,
  readRecordFromIDB,
  saveRestoredIdsSync,
} from '../core/localRepo';
import {
  consumeUrlHashAuth,
  extractSecretKey,
  isLocalDirty,
  loadCloudSettings,
  normalizeState,
  pullCloudState,
  pushCloudState,
  recoverFromIndexedDB,
  retryCloudIcloudFailed,
  saveCloudSettings,
  saveLocalState,
  sendTestTelegramReminder,
  smartAddCloudItem,
} from '../lib/storage';

export const LOCAL_PUSH_DEBOUNCE_MS = 180;
export const ACTIVE_POLL_INTERVAL_MS = 8000;
export const IDLE_POLL_INTERVAL_MS = 20000;
export const ACTIVE_INTERACTION_WINDOW_MS = 180000;

export function computeNextPollDelayMs(
  isVisible: boolean,
  msSinceInteraction: number
): number | null {
  if (!isVisible) return null;
  return msSinceInteraction < ACTIVE_INTERACTION_WINDOW_MS
    ? ACTIVE_POLL_INTERVAL_MS
    : IDLE_POLL_INTERVAL_MS;
}

export function shouldMarkSyncedAfterPush(
  allBatchConfirmed: boolean,
  remainingForConn: number,
  seqUnchanged: boolean
): boolean {
  return allBatchConfirmed && remainingForConn === 0 && seqUnchanged;
}

export interface OptimisticQuickEntry {
  reqId: string;
  task?: ScheduledTask;
  inbox?: InboxItem;
}

export function buildOptimisticQuickEntry(
  reqId: string,
  text: string,
  tag: TaskTag,
  currentState: HQState,
  nowIso: string
): OptimisticQuickEntry {
  const parsed = parseNaturalRussianTask(text, nowIso, tag);
  const targetDate = parsed.date || todayISO();
  const allCal = getUnifiedCalendarEvents(currentState);
  const slot =
    parsed.startTime && parsed.endTime
      ? { date: targetDate, startTime: parsed.startTime, endTime: parsed.endTime }
      : findNextSlot(targetDate, allCal, currentState.tasks, 60);
  const optId = `opt-${reqId}`;
  if (!slot) {
    return {
      reqId,
      inbox: {
        id: optId,
        text,
        tag: parsed.tag,
        createdAt: nowIso,
        updatedAt: nowIso,
        source: 'pwa',
      },
    };
  }
  return {
    reqId,
    task: {
      id: optId,
      title: parsed.title,
      tag: parsed.tag,
      date: slot.date,
      startTime: slot.startTime,
      endTime: slot.endTime,
      done: false,
      subtasks: [],
      icloudSyncStatus: 'pending_icloud',
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  };
}

function uid(prefix: string): string {
  const uuid =
    typeof globalThis !== 'undefined' &&
    globalThis.crypto &&
    typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${uuid}`;
}

function withTombstone(prev: HQState, deletedId: string): string[] {
  const cur = prev.deletedIds || [];
  if (cur.includes(deletedId)) return cur.slice(-300);
  return [...cur, deletedId].slice(-300);
}

function mergeConflictsById(existing: SyncConflict[], incoming: SyncConflict[]): SyncConflict[] {
  if (incoming.length === 0) return existing;
  const map = new Map<string, SyncConflict>();
  for (const c of existing) map.set(c.id, c);
  for (const c of incoming) map.set(c.id, c);
  return Array.from(map.values());
}

function stripCalendarUrlFieldFromOps(
  ops: OpEntry[],
  connectionId: string,
  field: 'icsUrl' | 'extraIcsUrl'
): OpEntry[] {
  const tsKey = field === 'icsUrl' ? 'icsUrlUpdatedAt' : 'extraIcsUrlUpdatedAt';
  const baseKey = field === 'icsUrl' ? 'baseIcsUrl' : 'baseExtraIcsUrl';
  const baseTsKey = field === 'icsUrl' ? 'baseIcsUrlUpdatedAt' : 'baseExtraIcsUrlUpdatedAt';
  const otherField = field === 'icsUrl' ? 'extraIcsUrl' : 'icsUrl';
  const out: OpEntry[] = [];
  for (const op of ops) {
    if (
      op.connectionId === connectionId &&
      op.entityType === 'settings' &&
      op.action === 'calendar_urls' &&
      op.fields &&
      typeof op.fields[field] === 'string'
    ) {
      if (typeof op.fields[otherField] === 'string') {
        const nextFields: Record<string, unknown> = { ...op.fields };
        delete nextFields[field];
        delete nextFields[tsKey];
        delete nextFields[baseKey];
        delete nextFields[baseTsKey];
        out.push({ ...op, fields: nextFields });
      }
      continue;
    }
    out.push(op);
  }
  return out;
}

export function useHQStore() {
  const initialSettingsRef = useRef<CloudSettings | null>(null);
  if (!initialSettingsRef.current) {
    initialSettingsRef.current = loadCloudSettings();
  }
  const initialRecordRef = useRef<LocalDatabaseRecord | null>(null);
  if (!initialRecordRef.current) {
    initialRecordRef.current = migrateLegacyLocalStorageSync(initialSettingsRef.current);
  }

  const [settings, setSettings] = useState<CloudSettings>(() => initialSettingsRef.current!);
  const [state, setState] = useState<HQState>(() => initialRecordRef.current!.state);
  const [pendingOps, setPendingOps] = useState<OpEntry[]>(() => initialRecordRef.current!.pendingOps);
  const [conflicts, setConflicts] = useState<SyncConflict[]>(() => initialRecordRef.current!.conflicts);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticEvent[]>([]);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(
    settings.endpointUrl && settings.secretKey ? 'synced' : 'local'
  );
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(() => initialRecordRef.current!.lastSyncedAt);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [deadLetterIcloudCount, setDeadLetterIcloudCount] = useState<number>(0);
  const [toast, setToast] = useState<{ message: string; canUndo?: boolean } | null>(null);
  const [optimisticItems, setOptimisticItems] = useState<OptimisticQuickEntry[]>([]);

  const stateRef = useRef(state);
  stateRef.current = state;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const pendingOpsRef = useRef<OpEntry[]>(pendingOps);
  pendingOpsRef.current = pendingOps;
  const conflictsRef = useRef<SyncConflict[]>(conflicts);
  conflictsRef.current = conflicts;
  const serverRevisionRef = useRef<number>(initialRecordRef.current!.serverRevision);
  const localSeqRef = useRef<number>(initialRecordRef.current!.localSeq);
  const isDemoRef = useRef<boolean>(initialRecordRef.current!.isDemo);
  const restoredIdsRef = useRef<string[]>(initialRecordRef.current!.restoredIds.slice());
  const restoredOpsRef = useRef<RestoredOpIntent[]>(
    (initialRecordRef.current!.restoredOps || []).slice()
  );
  const ackedOpIdsRef = useRef<string[]>((initialRecordRef.current!.ackedOpIds || []).slice());
  const lastSyncedAtRef = useRef<string | null>(lastSyncedAt);
  lastSyncedAtRef.current = lastSyncedAt;
  const pendingIcloudCountRef = useRef<number>(0);
  const deadLetterIcloudCountRef = useRef<number>(0);
  const broadcastChannelRef = useRef<BroadcastChannel | null>(null);
  const lastInteractionAtRef = useRef<number>(Date.now());
  const pushTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const mutationSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const pullInFlightRef = useRef(false);
  const lastWakeSyncRef = useRef(0);
  const backoffStepRef = useRef(0);
  const staleStreakRef = useRef(0);
  const autoRetryPausedRef = useRef(false);
  const nextAutoPushAtRef = useRef(0);
  const nextPollAllowedAtRef = useRef(0);
  const schedulePushRef = useRef<(s: HQState, delayMs?: number) => void>(() => {});
  const updateCloudSettingsRef = useRef<(patch: Partial<CloudSettings>) => void>(() => {});

  const postTabSyncMessage = useCallback((connectionId: string, localSeq: number) => {
    try {
      broadcastChannelRef.current?.postMessage({
        type: 'hq_tab_sync',
        connectionId,
        localSeq,
      });
    } catch {
      // ignore BroadcastChannel errors in restricted contexts
    }
  }, []);

  const recordDiagnostic = useCallback((opId: string, code: string, durationMs: number) => {
    const ev = buildDiagnosticEvent(opId, code, durationMs, pendingOpsRef.current);
    setDiagnostics((prev) => [ev, ...prev].slice(0, 30));
  }, []);

  const persistCurrent = useCallback(
    async (
      nextState: HQState,
      nextOps: OpEntry[],
      nextRestored: string[],
      nextConflicts: SyncConflict[],
      nextLastSynced: string | null,
      connIdOverride?: string,
      ackOpts?: AckCommitOptions
    ) => {
      const connId = connIdOverride || computeConnectionId(settingsRef.current.endpointUrl);
      const rec: LocalDatabaseRecord = {
        schemaVersion: STATE_SCHEMA_VERSION,
        connectionId: connId,
        isDemo: isDemoRef.current,
        serverRevision: serverRevisionRef.current,
        localSeq: localSeqRef.current,
        state: nextState,
        pendingOps: nextOps,
        conflicts: nextConflicts,
        restoredIds: nextRestored,
        restoredOps: restoredOpsRef.current,
        ackedOpIds: ackedOpIdsRef.current,
        lastSyncedAt: nextLastSynced,
      };
      const res = await persistLocalTransaction(rec, ackOpts);
      if (res.committed?.ackedOpIds) {
        ackedOpIdsRef.current = res.committed.ackedOpIds;
      }
      if (!res.ok) {
        setStorageError(res.error || 'Ошибка локального сохранения');
      } else {
        setStorageError(null);
      }
      return res;
    },
    []
  );

  type UndoRestoreTarget =
    | { list: 'tasks'; item: ScheduledTask }
    | { list: 'customEvents'; item: LessonBlock }
    | { list: 'deadlines'; item: DeadlineItem }
    | { list: 'inbox'; item: InboxItem }
    | { list: 'memory'; item: MemoryFact };

  type UndoAction = {
    restore: UndoRestoreTarget;
    removeInboxId?: string;
  };

  const undoActionRef = useRef<UndoAction | null>(null);

  const showToast = useCallback((message: string, undoPayload?: UndoAction) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    undoActionRef.current = undoPayload ?? null;
    setToast({ message, canUndo: Boolean(undoPayload) });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      undoActionRef.current = null;
    }, 5500);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast(null);
    undoActionRef.current = null;
  }, []);

  const visibleState = useMemo<HQState>(() => {
    if (optimisticItems.length === 0) return state;
    const extraTasks = optimisticItems.map((o) => o.task).filter((t): t is ScheduledTask => Boolean(t));
    const extraInbox = optimisticItems.map((o) => o.inbox).filter((i): i is InboxItem => Boolean(i));
    return {
      ...state,
      tasks: extraTasks.length ? [...state.tasks, ...extraTasks] : state.tasks,
      inbox: extraInbox.length ? [...extraInbox, ...state.inbox] : state.inbox,
    };
  }, [state, optimisticItems]);

  const calendarEvents = useMemo(() => getUnifiedCalendarEvents(visibleState), [visibleState]);

  useEffect(() => {
    const activeConnId = computeConnectionId(settingsRef.current.endpointUrl);
    void Promise.all([readRecordFromIDB(), recoverFromIndexedDB()]).then(
      ([idbV2, { state: idbState, settings: idbSettings }]) => {
        if (idbSettings && !settingsRef.current.secretKey && idbSettings.secretKey) {
          setSettings(idbSettings);
          saveCloudSettings(idbSettings);
        }
        if (idbV2 && idbV2.connectionId === activeConnId) {
          const combinedAcked = Array.from(
            new Set([...ackedOpIdsRef.current, ...(idbV2.ackedOpIds || [])])
          ).slice(-500);
          const combinedAckedSet = new Set(combinedAcked);
          const curOpIds = new Set(pendingOpsRef.current.map((o) => o.opId));
          const unackedIdbOps = (idbV2.pendingOps || []).filter(
            (o) => !(o.connectionId === activeConnId && combinedAckedSet.has(o.opId))
          );
          const hasExtraOps = unackedIdbOps.some((o) => !curOpIds.has(o.opId));
          const liveMirror = readLatestLocalRecordSync(settingsRef.current);
          const mirrorDiverged = hasLocalMirrorDivergence(idbV2, liveMirror);
          if (idbV2.localSeq > localSeqRef.current || hasExtraOps || mirrorDiverged) {
            const currentRec: LocalDatabaseRecord = {
              schemaVersion: STATE_SCHEMA_VERSION,
              connectionId: activeConnId,
              isDemo: isDemoRef.current,
              serverRevision: serverRevisionRef.current,
              localSeq: localSeqRef.current,
              state: stateRef.current,
              pendingOps: pendingOpsRef.current,
              conflicts: conflictsRef.current,
              restoredIds: restoredIdsRef.current,
              restoredOps: restoredOpsRef.current,
              ackedOpIds: combinedAcked,
              lastSyncedAt: lastSyncedAtRef.current,
            };
            const merged = mergeLocalRecords(currentRec, idbV2, {
              ackedOpIds: combinedAcked,
              connectionId: activeConnId,
            });
            localSeqRef.current = merged.localSeq;
            serverRevisionRef.current = merged.serverRevision;
            stateRef.current = merged.state;
            pendingOpsRef.current = merged.pendingOps;
            restoredIdsRef.current = merged.restoredIds;
            restoredOpsRef.current = merged.restoredOps || [];
            ackedOpIdsRef.current = merged.ackedOpIds || combinedAcked;
            conflictsRef.current = merged.conflicts;
            setState(merged.state);
            setPendingOps(merged.pendingOps);
            setConflicts(merged.conflicts);
            saveRestoredIdsSync(merged.restoredIds);
            void persistLocalTransaction(merged, {
              ackedOpIds: ackedOpIdsRef.current,
              connectionId: activeConnId,
            }).then((res) => {
              if (!res.ok) {
                setStorageError(res.error || 'Недостаточно прав или места в локальном хранилище браузера');
              } else {
                setStorageError(null);
              }
            });
            return;
          }
        }
        const hasLocalOps = pendingOpsRef.current.length > 0 || isLocalDirty();
        if (!hasLocalOps && idbState && idbState.revision > stateRef.current.revision) {
          stateRef.current = idbState;
          serverRevisionRef.current = idbState.revision;
          setState(idbState);
          saveLocalState(idbState);
        }
      }
    );
  }, []);

  useEffect(() => {
    const syncFromSiblingTab = () => {
      const live = readLatestLocalRecordSync(settingsRef.current);
      const activeConnId = computeConnectionId(settingsRef.current.endpointUrl);
      if (!live || live.connectionId !== activeConnId) return;
      const liveAckedLen = (live.ackedOpIds || []).length;
      if (
        live.localSeq <= localSeqRef.current &&
        live.pendingOps.length === pendingOpsRef.current.length &&
        liveAckedLen <= ackedOpIdsRef.current.length &&
        live.state.updatedAt === stateRef.current.updatedAt
      ) {
        return;
      }
      const combinedAcked = Array.from(
        new Set([...ackedOpIdsRef.current, ...(live.ackedOpIds || [])])
      ).slice(-500);
      const currentRec: LocalDatabaseRecord = {
        schemaVersion: STATE_SCHEMA_VERSION,
        connectionId: activeConnId,
        isDemo: isDemoRef.current,
        serverRevision: serverRevisionRef.current,
        localSeq: localSeqRef.current,
        state: stateRef.current,
        pendingOps: pendingOpsRef.current,
        conflicts: conflictsRef.current,
        restoredIds: restoredIdsRef.current,
        restoredOps: restoredOpsRef.current,
        ackedOpIds: combinedAcked,
        lastSyncedAt: lastSyncedAtRef.current,
      };
      const merged = mergeLocalRecords(currentRec, live, {
        ackedOpIds: combinedAcked,
        connectionId: activeConnId,
      });
      localSeqRef.current = merged.localSeq;
      serverRevisionRef.current = merged.serverRevision;
      isDemoRef.current = merged.isDemo;
      stateRef.current = merged.state;
      pendingOpsRef.current = merged.pendingOps;
      restoredIdsRef.current = merged.restoredIds;
      restoredOpsRef.current = merged.restoredOps || [];
      ackedOpIdsRef.current = merged.ackedOpIds || combinedAcked;
      conflictsRef.current = merged.conflicts;
      setState(merged.state);
      setPendingOps(merged.pendingOps);
      setConflicts(merged.conflicts);
    };

    const onStorage = (ev: StorageEvent) => {
      if (
        !ev.key ||
        ev.key === LEGACY_STATE_KEY ||
        ev.key === JOURNAL_KEY_V2 ||
        ev.key === META_KEY_V2
      ) {
        syncFromSiblingTab();
      }
    };
    window.addEventListener('storage', onStorage);

    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel('day_hq_tabs_v2');
        bc.onmessage = () => syncFromSiblingTab();
        broadcastChannelRef.current = bc;
      }
    } catch {
      bc = null;
    }

    return () => {
      window.removeEventListener('storage', onStorage);
      if (broadcastChannelRef.current === bc) {
        broadcastChannelRef.current = null;
      }
      try {
        bc?.close();
      } catch {
        // ignore
      }
    };
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const hashKey = consumeUrlHashAuth();
      if (hashKey && hashKey !== settingsRef.current.secretKey) {
        updateCloudSettingsRef.current({ secretKey: hashKey });
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    const applyTheme = () => {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const isDark =
        settings.theme === 'dark' || (settings.theme === 'system' && prefersDark);
      document.documentElement.classList.toggle('dark', isDark);
    };
    applyTheme();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', applyTheme);
    return () => mq.removeEventListener('change', applyTheme);
  }, [settings.theme]);

  const flushPush = useCallback(
    async (_ignoredState: HQState, cfg: CloudSettings): Promise<boolean> => {
      if (!cfg.endpointUrl || !cfg.secretKey) {
        setSyncStatus('local');
        return false;
      }
      if (!navigator.onLine) {
        setSyncStatus('offline');
        return false;
      }
      if (inFlightRef.current) return false;
      inFlightRef.current = true;
      const startedAt = Date.now();
      const activeConnId = computeConnectionId(cfg.endpointUrl);
      const seqAtStart = mutationSeqRef.current;
      const latestState = stateRef.current;
      const batchOps = pendingOpsRef.current.filter((op) => op.connectionId === activeConnId);
      const batchOpIds = batchOps.map((op) => op.opId);
      const restoredBatch = restoredIdsRef.current.slice();
      const restoredOpsBatch = restoredOpsRef.current.slice();
      const batchDeletedSet = new Set<string>(
        (latestState.deletedIds || []).filter((id) => !restoredBatch.includes(id))
      );
      setSyncStatus('syncing');
      setSyncError(null);
      try {
        const resp = await pushCloudState(cfg, latestState, restoredBatch, {
          baseRevision: serverRevisionRef.current,
          opIds: batchOpIds,
          restoredOps: restoredOpsBatch,
        });
        if (computeConnectionId(settingsRef.current.endpointUrl) !== activeConnId) {
          recordDiagnostic(batchOpIds[0] || 'push', 'STALE_CONN_IGNORED', Date.now() - startedAt);
          return false;
        }
        if (!resp.ok) {
          if (resp.code === 'CALENDAR_URLS_CONFLICT') {
            recordDiagnostic(batchOpIds[0] || 'push', 'CALENDAR_URLS_CONFLICT', Date.now() - startedAt);
            const rawRemote = resp.state || (await pullCloudState(cfg)).state;
            if (rawRemote) {
              const remote = normalizeState(rawRemote);
              serverRevisionRef.current = remote.revision;
              const replayed = applyPendingOpsToSnapshot(remote, pendingOpsRef.current);
              const rawRespConflicts = (resp as { conflicts?: SyncConflict[] }).conflicts;
              const respConflicts = Array.isArray(rawRespConflicts) ? rawRespConflicts : [];
              const nextConflicts = mergeConflictsById(
                mergeConflictsById(conflictsRef.current, replayed.conflicts),
                respConflicts
              );
              stateRef.current = replayed.state;
              conflictsRef.current = nextConflicts;
              setState(replayed.state);
              setConflicts(nextConflicts);
              await persistCurrent(
                replayed.state,
                pendingOpsRef.current,
                restoredIdsRef.current,
                nextConflicts,
                lastSyncedAtRef.current,
                activeConnId
              );
            }
            autoRetryPausedRef.current = true;
            nextAutoPushAtRef.current = Date.now() + 60000;
            setSyncStatus('error');
            setSyncError('Конфликт адресов календарей — выберите версию в «Состояние данных»');
            return false;
          }
          if (resp.code === 'STALE_REVISION' || resp.requireResync) {
            recordDiagnostic(batchOpIds[0] || 'push', 'STALE_REVISION', Date.now() - startedAt);
            const pullResp = await pullCloudState(cfg);
            if (pullResp.ok && pullResp.state) {
              const remote = normalizeState(pullResp.state);
              serverRevisionRef.current = remote.revision;
              const replayed = applyPendingOpsToSnapshot(remote, pendingOpsRef.current);
              const nextConflicts = mergeConflictsById(conflictsRef.current, replayed.conflicts);
              stateRef.current = replayed.state;
              conflictsRef.current = nextConflicts;
              setState(replayed.state);
              setConflicts(nextConflicts);
              await persistCurrent(
                replayed.state,
                pendingOpsRef.current,
                restoredIdsRef.current,
                nextConflicts,
                lastSyncedAtRef.current,
                activeConnId
              );
            }
            staleStreakRef.current += 1;
            backoffStepRef.current = Math.min(6, backoffStepRef.current + 1);
            if (staleStreakRef.current >= 2) {
              autoRetryPausedRef.current = true;
              nextAutoPushAtRef.current = Date.now() + 60000;
              setSyncStatus('error');
              setSyncError('Конфликт ревизий с сервером — нажмите «Синхронизировать» для повтора');
            } else {
              const delayMs = Math.min(60000, 1500 * Math.pow(2, backoffStepRef.current - 1));
              nextAutoPushAtRef.current = Date.now() + delayMs;
              setSyncError(resp.error || 'База обновлена с сервера, повтор отправки...');
              schedulePushRef.current(stateRef.current, delayMs);
            }
            return false;
          }
          throw new Error(resp.error || 'Ошибка синхронизации');
        }

        const hasExplicitConfirmed = Array.isArray(resp.confirmedOpIds);
        const sentSet = new Set(batchOpIds);
        let confirmedSet: Set<string>;
        if (hasExplicitConfirmed) {
          confirmedSet = new Set(
            (resp.confirmedOpIds as string[]).filter((id) => typeof id === 'string' && sentSet.has(id))
          );
        } else {
          const isLegacyServer = resp.version === undefined || resp.version < 13;
          confirmedSet = new Set(isLegacyServer ? batchOpIds : []);
        }
        let calendarUrlAckConflicts: SyncConflict[] = [];
        let hasUnappliedCalendarUrlOps = false;
        if (resp.state) {
          const urlAckCheck = verifyCalendarUrlsPushAck(
            batchOps,
            confirmedSet,
            normalizeState(resp.state),
            { deduped: Boolean(resp.deduped) }
          );
          if (urlAckCheck.unappliedOpIds.length > 0) {
            hasUnappliedCalendarUrlOps = true;
            for (const unappliedId of urlAckCheck.unappliedOpIds) {
              confirmedSet.delete(unappliedId);
            }
          }
          if (urlAckCheck.conflicts.length > 0) {
            calendarUrlAckConflicts = urlAckCheck.conflicts;
          }
        }
        let remainingOps = pendingOpsRef.current.filter((op) => !confirmedSet.has(op.opId));
        const allBatchConfirmed = batchOpIds.length === 0 || confirmedSet.size === batchOpIds.length;
        const confirmedRestoredSet = new Set(allBatchConfirmed ? restoredBatch : []);
        const remainingRestored = restoredIdsRef.current.filter((id) => !confirmedRestoredSet.has(id));
        let remainingRestoredOps = restoredOpsRef.current.filter(
          (ro) => !confirmedSet.has(ro.opId)
        );

        // D02: If an Undo was queued while THIS delete push was in-flight,
        // update its deletedEpoch to the actual revision where THIS delete landed.
        if (remainingRestoredOps.length > 0 && batchDeletedSet.size > 0) {
          const remoteEpochs = resp.state?.deletedEpochs || {};
          const landedRev =
            typeof resp.revision === 'number'
              ? resp.revision
              : typeof resp.state?.revision === 'number'
              ? resp.state.revision
              : undefined;
          let epochUpdated = false;
          remainingRestoredOps = remainingRestoredOps.map((ro) => {
            if (!batchDeletedSet.has(ro.entityId)) return ro;
            const actualEpoch =
              typeof remoteEpochs[ro.entityId] === 'number'
                ? remoteEpochs[ro.entityId]
                : landedRev;
            if (typeof actualEpoch === 'number' && actualEpoch > (ro.deletedEpoch ?? 0)) {
              epochUpdated = true;
              return { ...ro, deletedEpoch: actualEpoch };
            }
            return ro;
          });
          if (epochUpdated) {
            const byOpId = new Map<string, RestoredOpIntent[]>();
            for (const ro of remainingRestoredOps) {
              const list = byOpId.get(ro.opId) || [];
              list.push(ro);
              byOpId.set(ro.opId, list);
            }
            remainingOps = remainingOps.map((op) => {
              if (!op.restoredOps || op.restoredOps.length === 0) return op;
              const updatedList = op.restoredOps.map((ro) => {
                const match = remainingRestoredOps.find(
                  (r) => r.opId === ro.opId && r.entityId === ro.entityId
                );
                return match || ro;
              });
              return { ...op, restoredOps: updatedList };
            });
          }
        }

        if (confirmedSet.size > 0) {
          ackedOpIdsRef.current = Array.from(
            new Set([...ackedOpIdsRef.current, ...Array.from(confirmedSet)])
          ).slice(-500);
        }
        if (confirmedSet.size > 0 || confirmedRestoredSet.size > 0) {
          localSeqRef.current += 1;
        }

        pendingOpsRef.current = remainingOps;
        restoredIdsRef.current = remainingRestored;
        restoredOpsRef.current = remainingRestoredOps;
        setPendingOps(remainingOps);

        let nextState = stateRef.current;
        let nextConflicts = conflictsRef.current;
        const sentRestoredIds = new Set<string>([
          ...restoredBatch,
          ...restoredOpsBatch.map((ro) => ro.entityId),
        ]);
        const rejectedRestoredIds = Array.isArray(resp.ignoredRestoredIds)
          ? resp.ignoredRestoredIds.filter(
              (id) => typeof id === 'string' && sentRestoredIds.has(id)
            )
          : [];
        if (rejectedRestoredIds.length > 0) {
          const conflictNow = new Date().toISOString();
          const newRestoreConflicts: SyncConflict[] = rejectedRestoredIds.map((rid) => ({
            id: uid('cfl'),
            entityType: 'tasks',
            entityId: rid,
            field: 'restore',
            localValue: 'restore',
            remoteValue: 'deleted',
            localUpdatedAt: conflictNow,
            remoteUpdatedAt: resp.state?.updatedAt || conflictNow,
            detectedAt: conflictNow,
          }));
          nextConflicts = mergeConflictsById(nextConflicts, newRestoreConflicts);
        }
        if (resp.state) {
          const remote = normalizeState({
            ...resp.state,
            lessonsCache: resp.lessons ?? resp.state.lessonsCache ?? stateRef.current.lessonsCache,
            lessonsUpdatedAt:
              resp.lessonsUpdatedAt ?? resp.state.lessonsUpdatedAt ?? stateRef.current.lessonsUpdatedAt,
            agentLogs: resp.state.agentLogs ?? stateRef.current.agentLogs,
          });
          serverRevisionRef.current = resp.revision || remote.revision;
          const activeRemaining = remainingOps.filter((op) => op.connectionId === activeConnId);
          if (activeRemaining.length > 0) {
            const replayed = applyPendingOpsToSnapshot(remote, activeRemaining);
            nextState = replayed.state;
            nextConflicts = mergeConflictsById(nextConflicts, replayed.conflicts);
          } else {
            nextState = remote;
          }
        } else if (resp.lessons || resp.inbox) {
          if (typeof resp.revision === 'number') serverRevisionRef.current = resp.revision;
          nextState = {
            ...stateRef.current,
            inbox: Array.isArray(resp.inbox) ? resp.inbox : stateRef.current.inbox,
            lessonsCache: resp.lessons ?? stateRef.current.lessonsCache,
            lessonsUpdatedAt: resp.lessonsUpdatedAt || stateRef.current.lessonsUpdatedAt,
          };
        }
        if (calendarUrlAckConflicts.length > 0) {
          nextConflicts = mergeConflictsById(nextConflicts, calendarUrlAckConflicts);
        }

        const syncedNow = new Date().toISOString();
        isDemoRef.current = false;
        stateRef.current = nextState;
        conflictsRef.current = nextConflicts;
        const remainingForConn = remainingOps.filter(
          (op) => op.connectionId === activeConnId
        ).length;
        const markSynced = shouldMarkSyncedAfterPush(
          allBatchConfirmed,
          remainingForConn,
          mutationSeqRef.current === seqAtStart
        );
        if (allBatchConfirmed) {
          lastSyncedAtRef.current = syncedNow;
          setLastSyncedAt(syncedNow);
          if (rejectedRestoredIds.length > 0) {
            setSyncStatus('error');
            setSyncError('Конфликт восстановления: запись удалена в более новой ревизии на сервере');
          } else {
            setSyncStatus(markSynced ? 'synced' : 'syncing');
          }
          backoffStepRef.current = 0;
          staleStreakRef.current = 0;
          autoRetryPausedRef.current = false;
          nextAutoPushAtRef.current = 0;
          nextPollAllowedAtRef.current = 0;
        } else if (hasUnappliedCalendarUrlOps) {
          autoRetryPausedRef.current = true;
          nextAutoPushAtRef.current = Date.now() + 60000;
          setSyncStatus('error');
          setSyncError('Конфликт адресов календарей — выберите версию в «Состояние данных»');
        } else {
          backoffStepRef.current = Math.min(4, backoffStepRef.current + 1);
          nextPollAllowedAtRef.current = Date.now() + 15000 * Math.pow(2, backoffStepRef.current);
          setSyncStatus('error');
          setSyncError('Сервер не подтвердил все операции, изменения сохранены локально');
        }
        setState(nextState);
        setConflicts(nextConflicts);
        const ackOpts: AckCommitOptions = {
          ackedOpIds: Array.from(confirmedSet),
          ackedRestoredIds: Array.from(confirmedRestoredSet),
          connectionId: activeConnId,
        };
        const persistRes = await persistCurrent(
          nextState,
          remainingOps,
          remainingRestored,
          nextConflicts,
          allBatchConfirmed ? syncedNow : lastSyncedAtRef.current,
          activeConnId,
          ackOpts
        );
        if (persistRes.committed) {
          const c = persistRes.committed;
          localSeqRef.current = Math.max(localSeqRef.current, c.localSeq);
          stateRef.current = c.state;
          pendingOpsRef.current = c.pendingOps;
          restoredIdsRef.current = c.restoredIds;
          restoredOpsRef.current = c.restoredOps || remainingRestoredOps;
          conflictsRef.current = c.conflicts;
          ackedOpIdsRef.current = c.ackedOpIds || ackedOpIdsRef.current;
          setState(c.state);
          setPendingOps(c.pendingOps);
          setConflicts(c.conflicts);
        }
        if (confirmedSet.size > 0 || confirmedRestoredSet.size > 0) {
          postTabSyncMessage(activeConnId, localSeqRef.current);
        }
        recordDiagnostic(
          batchOpIds[0] || 'push',
          allBatchConfirmed ? 'PUSH_OK' : 'PUSH_UNCONFIRMED',
          Date.now() - startedAt
        );
        return allBatchConfirmed;
      } catch (err) {
        backoffStepRef.current = Math.min(4, backoffStepRef.current + 1);
        nextPollAllowedAtRef.current = Date.now() + 15000 * Math.pow(2, backoffStepRef.current);
        setSyncStatus(navigator.onLine ? 'error' : 'offline');
        setSyncError(err instanceof Error ? err.message : 'Сбой сети');
        recordDiagnostic(batchOpIds[0] || 'push', 'PUSH_ERR', Date.now() - startedAt);
        return false;
      } finally {
        inFlightRef.current = false;
        if (
          mutationSeqRef.current !== seqAtStart ||
          pendingOpsRef.current.some((op) => op.connectionId === activeConnId)
        ) {
          if (
            navigator.onLine &&
            backoffStepRef.current === 0 &&
            !autoRetryPausedRef.current &&
            Date.now() >= nextAutoPushAtRef.current
          ) {
            schedulePushRef.current(stateRef.current, 0);
          }
        }
      }
    },
    [persistCurrent, postTabSyncMessage, recordDiagnostic]
  );

  const schedulePush = useCallback(
    (nextState: HQState, delayMs?: number) => {
      const cfg = settingsRef.current;
      if (!cfg.endpointUrl || !cfg.secretKey) {
        setSyncStatus('local');
        return;
      }
      if (autoRetryPausedRef.current && delayMs === undefined) {
        return;
      }
      setSyncStatus('syncing');
      if (pushTimerRef.current) {
        window.clearTimeout(pushTimerRef.current);
      }
      const waitMs =
        delayMs !== undefined
          ? Math.max(0, delayMs)
          : Math.max(LOCAL_PUSH_DEBOUNCE_MS, nextAutoPushAtRef.current - Date.now());
      pushTimerRef.current = window.setTimeout(() => {
        void flushPush(nextState, cfg);
      }, waitMs);
    },
    [flushPush]
  );
  schedulePushRef.current = schedulePush;

  // StrictMode-safe mutate: zero IO inside React state updater!
  // Rebase synchronously against live localStorage so concurrent offline tabs never overwrite each other (A1).
  const mutate = useCallback(
    (updater: (prev: HQState) => HQState, meta?: { restoredEntityId?: string }) => {
      lastInteractionAtRef.current = Date.now();
      mutationSeqRef.current += 1;
      staleStreakRef.current = 0;
      autoRetryPausedRef.current = false;
      backoffStepRef.current = 0;
      nextAutoPushAtRef.current = 0;
      const activeConnId = computeConnectionId(settingsRef.current.endpointUrl);
      const live = readLatestLocalRecordSync(settingsRef.current);

      let baseState = stateRef.current;
      let baseOps = pendingOpsRef.current;
      let baseRestored = restoredIdsRef.current;
      let baseConflicts = conflictsRef.current;
      let baseLocalSeq = localSeqRef.current;

      if (live && live.connectionId === activeConnId) {
        const curOpIds = new Set(baseOps.map((o) => o.opId));
        const hasNewLiveOps = live.pendingOps.some((o) => !curOpIds.has(o.opId));
        if (
          live.localSeq > baseLocalSeq ||
          hasNewLiveOps ||
          live.state.updatedAt !== baseState.updatedAt
        ) {
          const currentRec: LocalDatabaseRecord = {
            schemaVersion: STATE_SCHEMA_VERSION,
            connectionId: activeConnId,
            isDemo: isDemoRef.current,
            serverRevision: serverRevisionRef.current,
            localSeq: baseLocalSeq,
            state: baseState,
            pendingOps: baseOps,
            conflicts: baseConflicts,
            restoredIds: baseRestored,
            lastSyncedAt: lastSyncedAtRef.current,
          };
          const merged = mergeLocalRecords(currentRec, live);
          baseState = merged.state;
          baseOps = merged.pendingOps;
          baseRestored = merged.restoredIds;
          baseConflicts = merged.conflicts;
          baseLocalSeq = merged.localSeq;
          serverRevisionRef.current = merged.serverRevision;
        }
      }

      const updated = updater(baseState);
      const nowIso = new Date().toISOString();
      const next: HQState = {
        ...updated,
        isDemo: false,
        revision: baseState.revision + 1,
        updatedAt: nowIso,
      };
      isDemoRef.current = false;
      localSeqRef.current = baseLocalSeq + 1;
      const newOpId = generateOpId('op');
      let nextRestoredOps = restoredOpsRef.current.slice();
      if (meta?.restoredEntityId) {
        nextRestoredOps = [
          ...nextRestoredOps.filter((ro) => ro.entityId !== meta.restoredEntityId),
          {
            opId: newOpId,
            entityId: meta.restoredEntityId,
            deletedEpoch: serverRevisionRef.current,
          },
        ];
      }
      const newOp: OpEntry = buildCompactOpForMutation({
        opId: newOpId,
        seq: localSeqRef.current,
        connectionId: activeConnId,
        baseRevision: serverRevisionRef.current,
        prevState: baseState,
        nextState: next,
        restoredIds: baseRestored,
        restoredOps: nextRestoredOps,
        createdAt: nowIso,
      });
      const nextOps = compactPendingOpsForStorage([...baseOps, newOp]);
      stateRef.current = next;
      pendingOpsRef.current = nextOps;
      restoredIdsRef.current = baseRestored;
      restoredOpsRef.current = nextRestoredOps;
      conflictsRef.current = baseConflicts;
      setState(next);
      setPendingOps(nextOps);
      setConflicts(baseConflicts);
      void persistCurrent(next, nextOps, baseRestored, baseConflicts, lastSyncedAtRef.current, activeConnId);
      postTabSyncMessage(activeConnId, localSeqRef.current);
      schedulePush(next);
    },
    [persistCurrent, postTabSyncMessage, schedulePush]
  );

  const syncNow = useCallback(
    async (
      overrideSettings?: CloudSettings,
      pullOnly = false,
      force = true,
      conditional = false
    ) => {
      const cfg = overrideSettings ?? settingsRef.current;
      if (!cfg.endpointUrl || !cfg.secretKey) {
        setSyncStatus('local');
        return;
      }
      if (!navigator.onLine) {
        setSyncStatus('offline');
        return;
      }
      if (
        !force &&
        (pullInFlightRef.current ||
          inFlightRef.current ||
          autoRetryPausedRef.current ||
          Date.now() < nextAutoPushAtRef.current ||
          Date.now() - lastWakeSyncRef.current < 1500)
      ) {
        return;
      }
      if (force) {
        staleStreakRef.current = 0;
        autoRetryPausedRef.current = false;
        backoffStepRef.current = 0;
        nextAutoPushAtRef.current = 0;
      }
      const activeConnId = computeConnectionId(cfg.endpointUrl);
      const hasPending = () =>
        pendingOpsRef.current.some((op) => op.connectionId === activeConnId) ||
        restoredIdsRef.current.length > 0 ||
        isLocalDirty();

      const useConditionalPull =
        !pullOnly && !hasPending() && !isDemoRef.current && (!force || conditional);

      if (!force && !pullOnly && !hasPending() && Date.now() < nextPollAllowedAtRef.current) {
        return;
      }

      if (force || hasPending()) {
        setSyncStatus('syncing');
      }
      setSyncError(null);
      const startedAt = Date.now();
      try {
        // P1 #1: Never drop unsent edits (even revision === 2)! Push first if pending ops exist.
        if (!pullOnly && hasPending()) {
          const pushed = await flushPush(stateRef.current, cfg);
          lastWakeSyncRef.current = Date.now();
          if (pushed) return;
          // If push failed, keep local pending ops & dirty state intact — do NOT wipe with pull!
          return;
        }
        pullInFlightRef.current = true;
        try {
          const pullOpts =
            useConditionalPull && serverRevisionRef.current > 0
              ? { sinceRevision: serverRevisionRef.current }
              : undefined;
          const resp = await pullCloudState(cfg, pullOpts);
          if (computeConnectionId(settingsRef.current.endpointUrl) !== activeConnId) {
            return;
          }
          if (!resp.ok) {
            throw new Error(resp.error || 'Неверный ключ или URL');
          }
          if (typeof resp.pendingIcloudCount === 'number') {
            pendingIcloudCountRef.current = resp.pendingIcloudCount;
          }
          if (typeof resp.deadLetterIcloudCount === 'number') {
            deadLetterIcloudCountRef.current = resp.deadLetterIcloudCount;
            setDeadLetterIcloudCount(resp.deadLetterIcloudCount);
          }
          if (resp.unchanged === true) {
            if (typeof resp.revision === 'number') {
              serverRevisionRef.current = resp.revision;
            }
            backoffStepRef.current = 0;
            nextPollAllowedAtRef.current = 0;
            setSyncStatus(hasPending() ? 'syncing' : 'synced');
            recordDiagnostic('pull', 'PULL_UNCHANGED', Date.now() - startedAt);
            return;
          }
          if (resp.state) {
            const remote = normalizeState({
              ...resp.state,
              lessonsCache: resp.lessons ?? resp.state.lessonsCache,
              lessonsUpdatedAt: resp.lessonsUpdatedAt ?? resp.state.lessonsUpdatedAt,
            });
            serverRevisionRef.current = remote.revision;
            const activeOps = pendingOpsRef.current.filter((op) => op.connectionId === activeConnId);
            let finalState = remote;
            let nextConflicts = conflictsRef.current;
            if (activeOps.length > 0) {
              const replayed = applyPendingOpsToSnapshot(remote, activeOps);
              finalState = replayed.state;
              nextConflicts = mergeConflictsById(nextConflicts, replayed.conflicts);
            }
            const syncedNow = new Date().toISOString();
            isDemoRef.current = false;
            stateRef.current = finalState;
            conflictsRef.current = nextConflicts;
            lastSyncedAtRef.current = syncedNow;
            setState(finalState);
            setConflicts(nextConflicts);
            setLastSyncedAt(syncedNow);
            await persistCurrent(
              finalState,
              pendingOpsRef.current,
              restoredIdsRef.current,
              nextConflicts,
              syncedNow,
              activeConnId
            );
          }
          backoffStepRef.current = 0;
          nextPollAllowedAtRef.current = 0;
          setSyncStatus(hasPending() ? 'syncing' : 'synced');
          recordDiagnostic('pull', 'PULL_OK', Date.now() - startedAt);
        } finally {
          pullInFlightRef.current = false;
          lastWakeSyncRef.current = Date.now();
        }
      } catch (err) {
        backoffStepRef.current = Math.min(4, backoffStepRef.current + 1);
        nextPollAllowedAtRef.current = Date.now() + 15000 * Math.pow(2, backoffStepRef.current);
        setSyncStatus(navigator.onLine ? 'error' : 'offline');
        setSyncError(err instanceof Error ? err.message : 'Ошибка подключения');
        recordDiagnostic('pull', 'PULL_ERR', Date.now() - startedAt);
      }
    },
    [flushPush, persistCurrent, recordDiagnostic]
  );

  useEffect(() => {
    if (settings.endpointUrl && settings.secretKey) {
      const activeConnId = computeConnectionId(settings.endpointUrl);
      const hasPending =
        pendingOpsRef.current.some((op) => op.connectionId === activeConnId) ||
        restoredIdsRef.current.length > 0 ||
        isLocalDirty();
      // Pull-first ONLY for untouched demo database with zero pending user ops
      const pullFirst = isDemoRef.current && !hasPending;
      void syncNow(undefined, pullFirst, true, !pullFirst);
    }

    let pollTimerId: number | null = null;
    let activeModeWasIdle = false;

    const clearPollTimer = () => {
      if (pollTimerId !== null) {
        window.clearTimeout(pollTimerId);
        pollTimerId = null;
      }
    };

    const scheduleNextPoll = () => {
      clearPollTimer();
      if (!settingsRef.current.endpointUrl || !settingsRef.current.secretKey) return;
      const msSinceInteraction = Date.now() - lastInteractionAtRef.current;
      const delay = computeNextPollDelayMs(
        document.visibilityState !== 'hidden',
        msSinceInteraction
      );
      if (delay === null) return;
      activeModeWasIdle = delay >= IDLE_POLL_INTERVAL_MS;
      pollTimerId = window.setTimeout(() => {
        pollTimerId = null;
        if (
          document.visibilityState !== 'hidden' &&
          navigator.onLine &&
          settingsRef.current.endpointUrl &&
          settingsRef.current.secretKey
        ) {
          void syncNow(undefined, false, false, true).finally(() => {
            scheduleNextPoll();
          });
        } else {
          scheduleNextPoll();
        }
      }, delay);
    };

    const onInteraction = () => {
      lastInteractionAtRef.current = Date.now();
      if (activeModeWasIdle && document.visibilityState !== 'hidden') {
        activeModeWasIdle = false;
        scheduleNextPoll();
      }
    };

    const onOnline = () => {
      backoffStepRef.current = 0;
      nextPollAllowedAtRef.current = 0;
      lastWakeSyncRef.current = 0;
      if (settingsRef.current.endpointUrl && settingsRef.current.secretKey) {
        void syncNow(undefined, false, true, true);
      }
      scheduleNextPoll();
    };
    const onWake = () => {
      if (
        document.visibilityState !== 'hidden' &&
        navigator.onLine &&
        settingsRef.current.endpointUrl &&
        settingsRef.current.secretKey
      ) {
        void syncNow(undefined, false, false, true);
      }
      scheduleNextPoll();
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        lastInteractionAtRef.current = Date.now();
        backoffStepRef.current = 0;
        nextPollAllowedAtRef.current = 0;
        onWake();
      } else {
        clearPollTimer();
      }
    };

    scheduleNextPoll();
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pageshow', onWake);
    window.addEventListener('focus', onWake);
    window.addEventListener('pointerdown', onInteraction, { passive: true });
    window.addEventListener('keydown', onInteraction, { passive: true });
    window.addEventListener('touchstart', onInteraction, { passive: true });
    window.addEventListener('input', onInteraction, { passive: true });
    return () => {
      clearPollTimer();
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pageshow', onWake);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('pointerdown', onInteraction);
      window.removeEventListener('keydown', onInteraction);
      window.removeEventListener('touchstart', onInteraction);
      window.removeEventListener('input', onInteraction);
    };
  }, [settings.endpointUrl, settings.secretKey, syncNow]);

  // --- Task & Schedule Actions ---
  const addQuickItem = useCallback(
    (text: string, autoPlace: boolean, tag: TaskTag = 'Учёба') => {
      const trimmed = text.trim();
      if (!trimmed) return;
      lastInteractionAtRef.current = Date.now();
      const now = new Date().toISOString();
      const today = todayISO();

      if (!autoPlace) {
        mutate((prev) => ({
          ...prev,
          inbox: [
            { id: uid('inb'), text: trimmed, tag, createdAt: now, updatedAt: now, source: 'pwa' },
            ...prev.inbox,
          ],
        }));
        showToast('Сохранено во Входящие');
        return;
      }

      const cfg = settingsRef.current;
      if (cfg.endpointUrl && cfg.secretKey && navigator.onLine) {
        const reqId = uid('req');
        const activeConnId = computeConnectionId(cfg.endpointUrl);
        const optimisticEntry = buildOptimisticQuickEntry(
          reqId,
          trimmed,
          tag,
          stateRef.current,
          now
        );
        setOptimisticItems((prev) => [...prev, optimisticEntry]);
        setSyncStatus('syncing');
        setSyncError(null);
        void (async () => {
          const clearOptimistic = () => {
            setOptimisticItems((prev) => prev.filter((item) => item.reqId !== reqId));
          };
          try {
            const hasPending = pendingOpsRef.current.some((op) => op.connectionId === activeConnId);
            if (hasPending) {
              await flushPush(stateRef.current, cfg);
            }
            const seqBefore = mutationSeqRef.current;
            const resp = await smartAddCloudItem(cfg, trimmed, false, reqId);
            if (!resp.ok || !resp.state) {
              throw new Error(resp.error || 'Не удалось разобрать');
            }
            clearOptimistic();
            const remote = normalizeState(resp.state);
            serverRevisionRef.current = remote.revision;
            if (
              mutationSeqRef.current !== seqBefore ||
              pendingOpsRef.current.some((op) => op.connectionId === activeConnId)
            ) {
              const replayed = applyPendingOpsToSnapshot(remote, pendingOpsRef.current);
              stateRef.current = replayed.state;
              setState(replayed.state);
              schedulePushRef.current(replayed.state, 0);
            } else {
              const syncedNow = new Date().toISOString();
              stateRef.current = remote;
              lastSyncedAtRef.current = syncedNow;
              setState(remote);
              setSyncStatus('synced');
              setLastSyncedAt(syncedNow);
              await persistCurrent(
                remote,
                pendingOpsRef.current,
                restoredIdsRef.current,
                conflictsRef.current,
                syncedNow,
                activeConnId
              );
            }
            const results = resp.results || [];
            const notFound = results.some((r) => r.op === 'not_found');
            const calItems = results.filter((r) => r.kind === 'task' || r.kind === 'event');
            const anyPendingIcloud = calItems.some(
              (r) =>
                r.icloudStatus === 'pending_icloud' ||
                r.icloudStatus === 'pending' ||
                r.icloudOk === false
            );
            const allInCalendar =
              calItems.length > 0 &&
              calItems.every((r) => r.icloudStatus === 'in_calendar' || r.icloudOk === true);
            if (notFound) {
              showToast('Не нашёл запись, ничего не изменено');
            } else if (anyPendingIcloud) {
              showToast('Сохранено в Day HQ · Ожидает iCloud');
            } else if (allInCalendar) {
              showToast(
                resp.usedAi
                  ? 'Разобрано через Gemini · В календаре'
                  : 'Сохранено в Day HQ · В календаре'
              );
            } else {
              showToast(
                resp.usedAi ? 'Разобрано через Gemini · Сохранено в Day HQ' : 'Сохранено в Day HQ'
              );
            }
          } catch {
            clearOptimistic();
            let placed = false;
            mutate((prev) => {
              const parsed = parseNaturalRussianTask(trimmed, now, tag);
              const targetDate = parsed.date || today;
              const allCal = getUnifiedCalendarEvents(prev);
              const slot =
                parsed.startTime && parsed.endTime
                  ? { date: targetDate, startTime: parsed.startTime, endTime: parsed.endTime }
                  : findNextSlot(targetDate, allCal, prev.tasks, 60);
              if (!slot) {
                return {
                  ...prev,
                  inbox: [
                    { id: uid('inb'), text: trimmed, tag: parsed.tag, createdAt: now, updatedAt: now, source: 'pwa' },
                    ...prev.inbox,
                  ],
                };
              }
              placed = true;
              return {
                ...prev,
                tasks: [
                  ...prev.tasks,
                  {
                    id: uid('tsk'),
                    title: parsed.title,
                    tag: parsed.tag,
                    date: slot.date,
                    startTime: slot.startTime,
                    endTime: slot.endTime,
                    done: false,
                    subtasks: [],
                    createdAt: now,
                    updatedAt: now,
                  },
                ],
              };
            });
            if (!placed) {
              showToast('Свободных слотов на 7 дней нет — сохранено во Входящие');
            }
          }
        })();
        return;
      }

      let placedLocal = false;
      mutate((prev) => {
        const parsed = parseNaturalRussianTask(trimmed, now, tag);
        const targetDate = parsed.date || today;
        const allCal = getUnifiedCalendarEvents(prev);
        const slot =
          parsed.startTime && parsed.endTime
            ? { date: targetDate, startTime: parsed.startTime, endTime: parsed.endTime }
            : findNextSlot(targetDate, allCal, prev.tasks, 60);
        if (!slot) {
          return {
            ...prev,
            inbox: [
              { id: uid('inb'), text: trimmed, tag: parsed.tag, createdAt: now, updatedAt: now, source: 'pwa' },
              ...prev.inbox,
            ],
          };
        }
        placedLocal = true;
        const newTask: ScheduledTask = {
          id: uid('tsk'),
          title: parsed.title,
          tag: parsed.tag,
          date: slot.date,
          startTime: slot.startTime,
          endTime: slot.endTime,
          done: false,
          subtasks: [],
          createdAt: now,
          updatedAt: now,
        };
        return {
          ...prev,
          tasks: [...prev.tasks, newTask],
        };
      });
      if (!placedLocal) {
        showToast('Свободных слотов на 7 дней нет — сохранено во Входящие');
      }
    },
    [mutate, showToast]
  );

  const addTaskAtSlot = useCallback(
    (payload: {
      title: string;
      tag: TaskTag;
      date: string;
      startTime: string;
      endTime: string;
    }) => {
      const trimmed = payload.title.trim();
      if (!trimmed) return;
      const now = new Date().toISOString();
      const taskId = uid('tsk');
      mutate((prev) => ({
        ...prev,
        tasks: [
          ...prev.tasks,
          {
            id: taskId,
            title: trimmed,
            tag: payload.tag,
            date: payload.date,
            startTime: payload.startTime,
            endTime: payload.endTime,
            done: false,
            subtasks: [],
            icloudUid: taskId,
            createdAt: now,
            updatedAt: now,
          },
        ],
      }));
    },
    [mutate]
  );

  const submitQuickCapture = useCallback(
    (draft: QuickCaptureDraftLike, defaultDate?: string): { ok: boolean; error?: string } => {
      const nowDate = new Date();
      const intent = resolveQuickCaptureIntent(draft, defaultDate, nowDate);
      if (!intent.trimmedText) {
        return { ok: false, error: 'Введите текст задачи или мысли' };
      }
      if (intent.mode === 'inbox') {
        addQuickItem(intent.trimmedText, false, draft.tag);
        return { ok: true };
      }
      if (intent.needsManualTime) {
        return { ok: false, error: 'Укажите время начала вручную' };
      }

      const cfg = settingsRef.current;
      const hasCloudOnline = Boolean(cfg.endpointUrl && cfg.secretKey && navigator.onLine);
      if (!intent.hasExplicitOverrides && hasCloudOnline) {
        addQuickItem(intent.trimmedText, true, draft.tag);
        return { ok: true };
      }

      if (intent.intervalPreview) {
        addTaskAtSlot({
          title: intent.title,
          tag: intent.tag,
          date: intent.intervalPreview.startDate,
          startTime: intent.intervalPreview.startTime,
          endTime: intent.intervalPreview.endTime,
        });
        return { ok: true };
      }

      if (intent.hasExplicitOverrides || intent.hasExplicitDate) {
        const allCal = getUnifiedCalendarEvents(stateRef.current);
        const slot = findSmartSlotForDay(
          intent.effectiveDate,
          allCal,
          stateRef.current.tasks,
          intent.effectiveDurationMins,
          nowDate
        );
        if (!slot) {
          return {
            ok: false,
            error:
              'На выбранную дату нет свободного окна — укажите время вручную или выберите другой день',
          };
        }
        addTaskAtSlot({
          title: intent.title,
          tag: intent.tag,
          date: intent.effectiveDate,
          startTime: slot.startTime,
          endTime: slot.endTime,
        });
        return { ok: true };
      }

      addQuickItem(intent.trimmedText, true, draft.tag);
      return { ok: true };
    },
    [addQuickItem, addTaskAtSlot]
  );

  const addCustomScheduleEvent = useCallback(
    (payload: {
      title: string;
      location?: string;
      date: string;
      startTime: string;
      endTime: string;
    }) => {
      const trimmed = payload.title.trim();
      if (!trimmed) return;
      const now = new Date().toISOString();
      const evId = uid('cal');
      mutate((prev) => {
        const newEv: LessonBlock = {
          id: evId,
          title: trimmed,
          location: payload.location?.trim() || undefined,
          date: payload.date,
          startTime: payload.startTime,
          endTime: payload.endTime,
          source: 'manual',
          icloudUid: evId,
          updatedAt: now,
        };
        const nextCustom = [...(prev.customEvents || []), newEv];
        const evStart = timeToMinutes(payload.startTime);
        const evEnd = timeToMinutes(payload.endTime);
        if (evStart === null || evEnd === null || evEnd <= evStart) {
          return { ...prev, customEvents: nextCustom };
        }

        const allCal = getUnifiedCalendarEvents({ ...prev, customEvents: nextCustom });
        const colliding: ScheduledTask[] = [];
        const keptTasks: ScheduledTask[] = [];

        for (const t of prev.tasks) {
          if (t.date === payload.date && !t.done && t.startTime && t.endTime) {
            const ts = timeToMinutes(t.startTime);
            const te = timeToMinutes(t.endTime);
            if (ts !== null && te !== null && !(te <= evStart - 5 || ts >= evEnd + 5)) {
              colliding.push(t);
              continue;
            }
          }
          keptTasks.push(t);
        }

        const overflowInbox: InboxItem[] = [];
        for (const ct of colliding) {
          const ts = timeToMinutes(ct.startTime) ?? 960;
          const te = timeToMinutes(ct.endTime) ?? ts + 60;
          const dur = Math.max(30, te - ts);
          const slot = findNextSlot(payload.date, allCal, keptTasks, dur);
          if (!slot) {
            overflowInbox.push({
              id: uid('inb'),
              text: ct.title,
              tag: ct.tag,
              createdAt: now,
              updatedAt: now,
              source: 'pwa',
            });
            continue;
          }
          const updatedCt: ScheduledTask = {
            ...ct,
            date: slot.date,
            startTime: slot.startTime,
            endTime: slot.endTime,
            updatedAt: now,
          };
          keptTasks.push(updatedCt);
        }

        return {
          ...prev,
          customEvents: nextCustom,
          tasks: keptTasks,
          inbox: overflowInbox.length ? [...overflowInbox, ...prev.inbox] : prev.inbox,
        };
      });
    },
    [mutate]
  );

  const updateCustomScheduleEvent = useCallback(
    (
      eventId: string,
      patch: Partial<Pick<LessonBlock, 'title' | 'date' | 'startTime' | 'endTime' | 'location'>>
    ) => {
      const existing = (stateRef.current.customEvents || []).find((e) => e.id === eventId);
      if (!existing) return;
      const now = new Date().toISOString();
      const merged: LessonBlock = {
        ...existing,
        ...patch,
        title: (patch.title ?? existing.title).trim() || existing.title,
        location:
          patch.location !== undefined ? patch.location.trim() || undefined : existing.location,
        icloudUid: existing.icloudUid || existing.id,
        updatedAt: now,
      };
      mutate((prev) => ({
        ...prev,
        customEvents: (prev.customEvents || []).map((e) => (e.id === eventId ? merged : e)),
      }));
      showToast('Событие обновлено и синхронизировано с iCloud');
    },
    [mutate, showToast]
  );

  const deleteCustomScheduleEvent = useCallback(
    (eventId: string) => {
      const prevSnap = stateRef.current;
      const target = (prevSnap.customEvents || []).find((e) => e.id === eventId);
      if (!target) return;
      mutate((prev) => ({
        ...prev,
        customEvents: (prev.customEvents || []).filter((e) => e.id !== eventId),
        deletedIds: withTombstone(prev, eventId),
      }));
      showToast(`Удалено: «${target.title}»`, {
        restore: { list: 'customEvents', item: target },
      });
    },
    [mutate, showToast]
  );

  const toggleTask = useCallback(
    (taskId: string) => {
      const now = new Date().toISOString();
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? { ...t, done: !t.done, doneAt: !t.done ? now : undefined, updatedAt: now }
            : t
        ),
      }));
    },
    [mutate]
  );

  const deferTask = useCallback(
    (taskId: string, target: 'tomorrow' | 'inbox') => {
      const prevSnap = stateRef.current;
      const existing = prevSnap.tasks.find((t) => t.id === taskId);
      if (!existing) return;
      const tomorrow = addDaysISO(todayISO(), 1);
      const now = new Date().toISOString();
      const icUid = existing.icloudUid || existing.id;

      if (target === 'inbox') {
        const createdInboxId = uid('inb');
        mutate((prev) => ({
          ...prev,
          tasks: prev.tasks.filter((t) => t.id !== taskId),
          deletedIds: withTombstone(prev, taskId),
          inbox: [
            {
              id: createdInboxId,
              text: existing.title,
              tag: existing.tag,
              createdAt: now,
              updatedAt: now,
              source: 'pwa',
            },
            ...prev.inbox,
          ],
        }));
        showToast(`Во входящие: «${existing.title}»`, {
          restore: { list: 'tasks', item: existing },
          removeInboxId: createdInboxId,
        });
        return;
      }

      const allCal = getUnifiedCalendarEvents(prevSnap);
      const s0 = timeToMinutes(existing.startTime);
      const e0 = timeToMinutes(existing.endTime);
      const dur = s0 !== null && e0 !== null && e0 > s0 ? e0 - s0 : 60;
      const slot = findNextSlot(tomorrow, allCal, prevSnap.tasks, dur);
      if (!slot) {
        showToast('Нет свободных слотов на ближайшие 7 дней — перенесите во Входящие');
        return;
      }
      const sNew = timeToMinutes(slot.startTime) ?? 540;
      const endNew = minutesToTime(sNew + dur);
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? {
                ...t,
                date: slot.date,
                startTime: slot.startTime,
                endTime: endNew,
                icloudUid: icUid,
                updatedAt: now,
              }
            : t
        ),
      }));
      const dayLabel = slot.date === tomorrow ? 'на завтра' : `на ${slot.date}`;
      showToast(`Перенесено ${dayLabel} (${slot.startTime}–${endNew}): «${existing.title}»`, {
        restore: { list: 'tasks', item: existing },
      });
    },
    [mutate, showToast]
  );

  const deferAllTodayToTomorrow = useCallback(() => {
    const today = todayISO();
    const tomorrow = addDaysISO(today, 1);
    const nowIso = new Date().toISOString();
    let moved = 0;
    mutate((prev) => {
      const openIds = prev.tasks.filter((t) => t.date === today && !t.done).map((t) => t.id);
      if (openIds.length === 0) return prev;
      const allCal = getUnifiedCalendarEvents(prev);
      const res = planBatchDeferral(openIds, tomorrow, allCal, prev.tasks, nowIso);
      moved = res.movedCount;
      return { ...prev, tasks: res.tasks };
    });
    if (moved > 0) {
      showToast(`Перенесено на завтра: ${moved}`);
    }
  }, [mutate, showToast]);

  const deferTaskIdsToTomorrow = useCallback(
    (
      taskIds: string[]
    ): { movedIds: string[]; failedIds: string[]; skippedIds: string[] } => {
      const uniqueIds = Array.from(new Set(taskIds.filter(Boolean)));
      if (!uniqueIds.length) {
        return { movedIds: [], failedIds: [], skippedIds: [] };
      }
      const tomorrow = addDaysISO(todayISO(), 1);
      const nowIso = new Date().toISOString();
      const movedIds: string[] = [];
      const failedIds: string[] = [];
      const skippedIds: string[] = [];
      mutate((prev) => {
        const taskMap = new Map(prev.tasks.map((t) => [t.id, t]));
        const eligibleIds: string[] = [];
        for (const id of uniqueIds) {
          const t = taskMap.get(id);
          if (!t || t.done || t.date >= tomorrow) {
            skippedIds.push(id);
            continue;
          }
          eligibleIds.push(id);
        }
        if (eligibleIds.length === 0) return prev;
        const allCal = getUnifiedCalendarEvents(prev);
        const res = planBatchDeferral(eligibleIds, tomorrow, allCal, prev.tasks, nowIso);
        const nextMap = new Map(res.tasks.map((t) => [t.id, t]));
        for (const id of eligibleIds) {
          const before = taskMap.get(id);
          const after = nextMap.get(id);
          if (before && after && after.date !== before.date) {
            movedIds.push(id);
          } else {
            failedIds.push(id);
          }
        }
        return { ...prev, tasks: res.tasks };
      });
      if (movedIds.length > 0 && failedIds.length === 0) {
        showToast(`Перенесено на завтра: ${movedIds.length}`);
      } else if (movedIds.length > 0 && failedIds.length > 0) {
        showToast(`Перенесено: ${movedIds.length}, не удалось: ${failedIds.length}`);
      } else if (failedIds.length > 0) {
        showToast('Нет свободных слотов на ближайшие 7 дней');
      }
      return { movedIds, failedIds, skippedIds };
    },
    [mutate, showToast]
  );

  const toggleTaskStar = useCallback(
    (taskId: string) => {
      const target = stateRef.current.tasks.find((t) => t.id === taskId);
      if (!target) return;
      if (!target.starred) {
        const starredCount = stateRef.current.tasks.filter(
          (t) => t.date === target.date && !t.done && t.starred
        ).length;
        if (starredCount >= 3) {
          showToast('На день можно выбрать до 3 главных фокусов');
          return;
        }
      }
      const now = new Date().toISOString();
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId ? { ...t, starred: !t.starred, updatedAt: now } : t
        ),
      }));
    },
    [mutate, showToast]
  );

  const moveTaskToToday = useCallback(
    (taskId: string) => {
      const prevSnap = stateRef.current;
      const existing = prevSnap.tasks.find((t) => t.id === taskId);
      if (!existing) return;
      const today = todayISO();
      const now = new Date().toISOString();
      const allCal = getUnifiedCalendarEvents(prevSnap);
      const s0 = timeToMinutes(existing.startTime);
      const e0 = timeToMinutes(existing.endTime);
      const dur = s0 !== null && e0 !== null && e0 > s0 ? e0 - s0 : 60;
      const slot = findNextSlot(today, allCal, prevSnap.tasks, dur);
      if (!slot) {
        showToast('Нет свободных слотов на ближайшие 7 дней');
        return;
      }
      const icUid = existing.icloudUid || existing.id;
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? {
                ...t,
                date: slot.date,
                startTime: slot.startTime,
                endTime: slot.endTime,
                icloudUid: icUid,
                updatedAt: now,
              }
            : t
        ),
      }));
      const label = slot.date === today ? 'на сегодня' : `на ${slot.date}`;
      showToast(`Перенесено ${label} (${slot.startTime}–${slot.endTime}): «${existing.title}»`);
    },
    [mutate, showToast]
  );

  const updateTask = useCallback(
    (taskId: string, patch: Partial<ScheduledTask>) => {
      const now = new Date().toISOString();
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId ? { ...t, ...patch, updatedAt: now } : t
        ),
      }));
    },
    [mutate]
  );

  const deleteTask = useCallback(
    (taskId: string) => {
      const prevSnap = stateRef.current;
      const target = prevSnap.tasks.find((t) => t.id === taskId);
      if (!target) return;
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.filter((t) => t.id !== taskId),
        deletedIds: withTombstone(prev, taskId),
      }));
      showToast(`Удалена задача: «${target.title}»`, {
        restore: { list: 'tasks', item: target },
      });
    },
    [mutate, showToast]
  );

  const undoLast = useCallback(() => {
    const act = undoActionRef.current;
    if (!act) return;
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    const restoreId = act.restore.item.id;
    if (restoreId && !restoredIdsRef.current.includes(restoreId)) {
      restoredIdsRef.current = [...restoredIdsRef.current, restoreId];
      saveRestoredIdsSync(restoredIdsRef.current);
    }
    undoActionRef.current = null;
    setToast(null);
    const freshNow = new Date().toISOString();

    mutate((prev) => {
      let nextDeleted = (prev.deletedIds || []).filter((id) => id !== restoreId);
      let nextInbox = prev.inbox;
      if (act.removeInboxId) {
        nextInbox = nextInbox.filter((i) => i.id !== act.removeInboxId);
        if (!nextDeleted.includes(act.removeInboxId)) {
          nextDeleted = [...nextDeleted, act.removeInboxId].slice(-300);
        }
      }

      const upsertById = <T extends { id: string }>(arr: T[], item: T): T[] => {
        const exists = arr.some((x) => x.id === item.id);
        return exists ? arr.map((x) => (x.id === item.id ? item : x)) : [...arr, item];
      };

      const next: HQState = { ...prev, inbox: nextInbox, deletedIds: nextDeleted };
      if (act.restore.list === 'tasks') {
        next.tasks = upsertById(prev.tasks, { ...act.restore.item, updatedAt: freshNow });
      } else if (act.restore.list === 'customEvents') {
        next.customEvents = upsertById(prev.customEvents || [], {
          ...act.restore.item,
          updatedAt: freshNow,
        });
      } else if (act.restore.list === 'deadlines') {
        next.deadlines = upsertById(prev.deadlines, {
          ...act.restore.item,
          updatedAt: freshNow,
        }).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
      } else if (act.restore.list === 'inbox') {
        next.inbox = upsertById(nextInbox, { ...act.restore.item, updatedAt: freshNow });
      } else if (act.restore.list === 'memory') {
        next.memory = upsertById(prev.memory || [], { ...act.restore.item, updatedAt: freshNow });
      }
      return next;
    }, { restoredEntityId: restoreId });
  }, [mutate]);

  const scheduleDeadlineSubtask = useCallback(
    (deadlineId: string, subtaskId: string) => {
      const dl = stateRef.current.deadlines.find((d) => d.id === deadlineId);
      const sub = dl?.subtasks.find((s) => s.id === subtaskId);
      if (!dl || !sub) return;

      const today = todayISO();
      const tomorrow = addDaysISO(today, 1);
      const allCal = getUnifiedCalendarEvents(stateRef.current);
      const slot = findNextSlot(today, allCal, stateRef.current.tasks, 60);
      if (!slot) {
        showToast('Нет свободных слотов на ближайшие 7 дней');
        return;
      }
      const targetDay = slot.date;

      const now = new Date().toISOString();
      const taskId = uid('tsk');
      const taskTitle = `${sub.title} (${dl.title})`;
      mutate((prev) => ({
        ...prev,
        tasks: [
          ...prev.tasks,
          {
            id: taskId,
            title: taskTitle,
            tag: 'Учёба',
            date: targetDay,
            startTime: slot.startTime,
            endTime: slot.endTime,
            done: false,
            subtasks: [],
            deadlineId: dl.id,
            icloudUid: taskId,
            createdAt: now,
            updatedAt: now,
          },
        ],
      }));
      const dayLabel = targetDay === today ? 'сегодня' : targetDay === tomorrow ? 'завтра' : targetDay;
      showToast(`В слот (${dayLabel} ${slot.startTime}–${slot.endTime}) + iCloud`);
    },
    [mutate, showToast]
  );

  const promoteInboxToToday = useCallback(
    (inboxId: string) => {
      const today = todayISO();
      const now = new Date().toISOString();
      const item = stateRef.current.inbox.find((i) => i.id === inboxId);
      if (!item) return;

      const parsed = parseNaturalRussianTask(item.text, item.createdAt, item.tag || 'Учёба');
      const targetDate = parsed.date || today;
      const allCal = getUnifiedCalendarEvents(stateRef.current);
      const slot =
        parsed.startTime && parsed.endTime
          ? { date: targetDate, startTime: parsed.startTime, endTime: parsed.endTime }
          : findNextSlot(targetDate, allCal, stateRef.current.tasks, 60);
      if (!slot) {
        showToast('Нет свободных слотов на ближайшие 7 дней — задача осталась во Входящих');
        return;
      }
      const taskId = uid('tsk');

      mutate((prev) => ({
        ...prev,
        inbox: prev.inbox.filter((i) => i.id !== inboxId),
        deletedIds: withTombstone(prev, inboxId),
        tasks: [
          ...prev.tasks,
          {
            id: taskId,
            title: parsed.title,
            tag: parsed.tag,
            date: slot.date,
            startTime: slot.startTime,
            endTime: slot.endTime,
            done: false,
            subtasks: [],
            icloudUid: taskId,
            createdAt: now,
            updatedAt: now,
          },
        ],
      }));
      showToast(`В слот (${slot.date} ${slot.startTime}–${slot.endTime}) + iCloud`);
    },
    [mutate, showToast]
  );

  const removeInboxItem = useCallback(
    (inboxId: string) => {
      const prevSnap = stateRef.current;
      const target = prevSnap.inbox.find((i) => i.id === inboxId);
      mutate((prev) => ({
        ...prev,
        inbox: prev.inbox.filter((i) => i.id !== inboxId),
        deletedIds: withTombstone(prev, inboxId),
      }));
      if (target) {
        showToast(`Удалено из входящих: «${target.text}»`, {
          restore: { list: 'inbox', item: target },
        });
      }
    },
    [mutate, showToast]
  );

  // --- Persistent Bot Memory Actions (2-way synced with @enfix_dayhq_bot) ---
  const saveMemoryFact = useCallback(
    (payload: { id?: string; category: MemoryCategory; key: string; fact: string }) => {
      const k = payload.key.trim();
      const f = payload.fact.trim();
      if (!k || !f) return;
      const now = new Date().toISOString();
      mutate((prev) => {
        const list = prev.memory || [];
        if (payload.id) {
          return {
            ...prev,
            memory: list.map((m) =>
              m.id === payload.id
                ? { ...m, category: payload.category, key: k, fact: f, updatedAt: now }
                : m
            ),
          };
        }
        const created: MemoryFact = {
          id: uid('mem'),
          category: payload.category,
          key: k,
          fact: f,
          updatedAt: now,
        };
        return {
          ...prev,
          memory: [...list, created].slice(-250),
        };
      });
      showToast('Память бота обновлена');
    },
    [mutate, showToast]
  );

  const deleteMemoryFact = useCallback(
    (memoryId: string) => {
      const prevSnap = stateRef.current;
      const target = (prevSnap.memory || []).find((m) => m.id === memoryId);
      if (!target) return;
      mutate((prev) => ({
        ...prev,
        memory: (prev.memory || []).filter((m) => m.id !== memoryId),
        deletedIds: withTombstone(prev, memoryId),
      }));
      showToast(`Удалено из памяти: «${target.key}»`, {
        restore: { list: 'memory', item: target },
      });
    },
    [mutate, showToast]
  );

  // --- Habits Actions ---
  const toggleHabitToday = useCallback(
    (habitId: string, dateIso: string = todayISO()) => {
      const now = new Date().toISOString();
      mutate((prev) => {
        const cur = prev.habitLogs[dateIso] || [];
        const exists = cur.includes(habitId);
        const nextList = exists ? cur.filter((id) => id !== habitId) : [...cur, habitId];
        return {
          ...prev,
          habitLogs: {
            ...prev.habitLogs,
            [dateIso]: nextList,
          },
          habitLogsUpdatedAt: {
            ...(prev.habitLogsUpdatedAt || {}),
            [dateIso]: now,
            [`${dateIso}|${habitId}`]: now,
          },
        };
      });
    },
    [mutate]
  );

  const completeFocusSession = useCallback(
    (taskId?: string | null, mins = 25) => {
      const today = todayISO();
      const now = new Date().toISOString();
      const safeMins = Math.max(1, Math.round(mins));
      mutate((prev) => {
        const focusHabits = prev.habits
          .filter((h) => !h.hidden && h.autoOnFocusComplete)
          .map((h) => h.id);
        const cur = new Set(prev.habitLogs[today] || []);
        const perHabitTs: Record<string, string> = {};
        for (const fId of focusHabits) {
          cur.add(fId);
          perHabitTs[`${today}|${fId}`] = now;
        }

        let linkedDeadlineId: string | undefined;
        const nextTasks = taskId
          ? prev.tasks.map((t) => {
              if (t.id !== taskId) return t;
              linkedDeadlineId = t.deadlineId;
              return {
                ...t,
                focusMinutes: (t.focusMinutes || 0) + safeMins,
                updatedAt: now,
              };
            })
          : prev.tasks;

        const nextDeadlines = linkedDeadlineId
          ? prev.deadlines.map((dl) =>
              dl.id === linkedDeadlineId
                ? {
                    ...dl,
                    focusMinutes: (dl.focusMinutes || 0) + safeMins,
                    updatedAt: now,
                  }
                : dl
            )
          : prev.deadlines;

        return {
          ...prev,
          tasks: nextTasks,
          deadlines: nextDeadlines,
          habitLogs:
            focusHabits.length > 0
              ? {
                  ...prev.habitLogs,
                  [today]: Array.from(cur),
                }
              : prev.habitLogs,
          habitLogsUpdatedAt:
            focusHabits.length > 0
              ? {
                  ...(prev.habitLogsUpdatedAt || {}),
                  [today]: now,
                  ...perHabitTs,
                }
              : prev.habitLogsUpdatedAt,
        };
      });
    },
    [mutate]
  );

  const saveHabit = useCallback(
    (habit: Omit<HabitConfig, 'id' | 'order'> & { id?: string }) => {
      const now = new Date().toISOString();
      mutate((prev) => {
        if (habit.id) {
          return {
            ...prev,
            habits: prev.habits.map((h) =>
              h.id === habit.id
                ? {
                    ...h,
                    title: habit.title.trim() || h.title,
                    subtitle: habit.subtitle,
                    frequency: habit.frequency,
                    targetPerWeek:
                      habit.frequency === 'daily'
                        ? 7
                        : Math.max(1, Math.min(7, habit.targetPerWeek)),
                    hidden: habit.hidden,
                    autoOnFocusComplete: habit.autoOnFocusComplete,
                    updatedAt: now,
                  }
                : h
            ),
          };
        }
        const created: HabitConfig = {
          id: uid('hab'),
          title: habit.title.trim(),
          subtitle: habit.subtitle?.trim() || undefined,
          frequency: habit.frequency,
          targetPerWeek:
            habit.frequency === 'daily' ? 7 : Math.max(1, Math.min(7, habit.targetPerWeek)),
          hidden: false,
          autoOnFocusComplete: habit.autoOnFocusComplete,
          order: prev.habits.length,
          updatedAt: now,
        };
        return {
          ...prev,
          habits: [...prev.habits, created],
        };
      });
    },
    [mutate]
  );

  const toggleHabitHidden = useCallback(
    (habitId: string) => {
      const now = new Date().toISOString();
      mutate((prev) => ({
        ...prev,
        habits: prev.habits.map((h) =>
          h.id === habitId ? { ...h, hidden: !h.hidden, updatedAt: now } : h
        ),
      }));
    },
    [mutate]
  );

  const deleteHabit = useCallback(
    (habitId: string) => {
      mutate((prev) => ({
        ...prev,
        habits: prev.habits.filter((h) => h.id !== habitId),
        deletedIds: withTombstone(prev, habitId),
      }));
    },
    [mutate]
  );

  // --- Deadlines Actions ---
  const addDeadline = useCallback(
    (payload: {
      title: string;
      subject?: string;
      dueDate: string;
      size: DeadlineSize;
      subtasksText?: string;
    }) => {
      const now = new Date().toISOString();
      const subs = (payload.subtasksText || '')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((title) => ({ id: uid('dsub'), title, done: false }));
      const item: DeadlineItem = {
        id: uid('ddl'),
        title: payload.title.trim(),
        subject: payload.subject?.trim() || undefined,
        dueDate: payload.dueDate,
        size: payload.size,
        subtasks: subs,
        done: false,
        createdAt: now,
        updatedAt: now,
      };
      mutate((prev) => ({
        ...prev,
        deadlines: [...prev.deadlines, item].sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
      }));
    },
    [mutate]
  );

  const toggleDeadlineSubtask = useCallback(
    (deadlineId: string, subtaskId: string) => {
      const now = new Date().toISOString();
      mutate((prev) => ({
        ...prev,
        deadlines: prev.deadlines.map((dl) =>
          dl.id === deadlineId
            ? {
                ...dl,
                updatedAt: now,
                subtasks: dl.subtasks.map((s) =>
                  s.id === subtaskId ? { ...s, done: !s.done } : s
                ),
              }
            : dl
        ),
      }));
    },
    [mutate]
  );

  const toggleDeadlineDone = useCallback(
    (deadlineId: string) => {
      const now = new Date().toISOString();
      mutate((prev) => ({
        ...prev,
        deadlines: prev.deadlines.map((dl) =>
          dl.id === deadlineId ? { ...dl, done: !dl.done, updatedAt: now } : dl
        ),
      }));
    },
    [mutate]
  );

  const deleteDeadline = useCallback(
    (deadlineId: string) => {
      const prevSnap = stateRef.current;
      const target = prevSnap.deadlines.find((d) => d.id === deadlineId);
      mutate((prev) => ({
        ...prev,
        deadlines: prev.deadlines.filter((dl) => dl.id !== deadlineId),
        deletedIds: withTombstone(prev, deadlineId),
      }));
      if (target) {
        showToast(`Удалён дедлайн: «${target.title}»`, {
          restore: { list: 'deadlines', item: target },
        });
      }
    },
    [mutate, showToast]
  );

  const appendDeadlineSubtasks = useCallback(
    (deadlineId: string, titles: string[]) => {
      const now = new Date().toISOString();
      let addedCount = 0;
      mutate((prev) => ({
        ...prev,
        deadlines: prev.deadlines.map((dl) => {
          if (dl.id !== deadlineId) return dl;
          const existing = new Set(dl.subtasks.map((s) => s.title.trim().toLowerCase()));
          const toAdd = titles
            .map((t) => t.trim())
            .filter((t) => t && !existing.has(t.toLowerCase()))
            .map((title) => ({ id: uid('dsub'), title, done: false }));
          addedCount = toAdd.length;
          if (!toAdd.length) return dl;
          return {
            ...dl,
            subtasks: [...dl.subtasks, ...toAdd],
            updatedAt: now,
          };
        }),
      }));
      if (addedCount > 0) {
        showToast(`Добавлено проверок: ${addedCount}`);
      } else {
        showToast('Все пункты Pre-flight уже есть в списке');
      }
    },
    [mutate, showToast]
  );

  // --- Recurring Routines ---
  const saveRoutine = useCallback(
    (payload: Omit<RoutineRule, 'id'> & { id?: string }) => {
      const now = new Date().toISOString();
      const today = todayISO();
      const tomorrow = addDaysISO(today, 1);
      mutate((prev) => {
        const list = prev.routines || [];
        const nextRoutines = payload.id
          ? list.map((r) =>
              r.id === payload.id
                ? { ...r, ...payload, title: payload.title.trim() || r.title, updatedAt: now }
                : r
            )
          : [
              ...list,
              {
                id: uid('rt'),
                title: payload.title.trim(),
                tag: payload.tag,
                daysOfWeek: payload.daysOfWeek,
                startTime: payload.startTime,
                endTime: payload.endTime,
                enabled: payload.enabled,
                updatedAt: now,
              },
            ];
        const generated = materializeRoutinesForDates(
          nextRoutines,
          prev.tasks,
          prev.deletedIds || [],
          [today, tomorrow],
          now
        );
        return {
          ...prev,
          routines: nextRoutines,
          tasks: generated.length ? [...prev.tasks, ...generated] : prev.tasks,
        };
      });
      showToast('Рутина сохранена');
    },
    [mutate, showToast]
  );

  const toggleRoutineEnabled = useCallback(
    (routineId: string) => {
      const now = new Date().toISOString();
      const today = todayISO();
      const tomorrow = addDaysISO(today, 1);
      mutate((prev) => {
        const nextRoutines = (prev.routines || []).map((r) =>
          r.id === routineId ? { ...r, enabled: !r.enabled, updatedAt: now } : r
        );
        const generated = materializeRoutinesForDates(
          nextRoutines,
          prev.tasks,
          prev.deletedIds || [],
          [today, tomorrow],
          now
        );
        return {
          ...prev,
          routines: nextRoutines,
          tasks: generated.length ? [...prev.tasks, ...generated] : prev.tasks,
        };
      });
    },
    [mutate]
  );

  const deleteRoutine = useCallback(
    (routineId: string) => {
      mutate((prev) => ({
        ...prev,
        routines: (prev.routines || []).filter((r) => r.id !== routineId),
        deletedIds: withTombstone(prev, routineId),
      }));
      showToast('Рутина удалена');
    },
    [mutate, showToast]
  );

  const setCalendarUrls = useCallback(
    (icsUrl: string, extraIcsUrl?: string) => {
      const norm1 = icsUrl.trim().replace(/^webcal:\/\//i, 'https://');
      const norm2 = (extraIcsUrl || '').trim().replace(/^webcal:\/\//i, 'https://');
      const connId = computeConnectionId(settingsRef.current.endpointUrl);
      const live = readLatestLocalRecordSync(settingsRef.current);
      const hasLive = live && live.connectionId === connId;
      const sameAsState =
        (stateRef.current.icsUrl || '') === norm1 &&
        (stateRef.current.extraIcsUrl || '') === norm2;
      const sameAsLive =
        !hasLive ||
        ((live.state.icsUrl || '') === norm1 && (live.state.extraIcsUrl || '') === norm2);
      if (sameAsState && sameAsLive) return;
      mutate((prev) => {
        const prev1 = prev.icsUrl || '';
        const prev2 = prev.extraIcsUrl || '';
        const changed1 = prev1 !== norm1;
        const changed2 = prev2 !== norm2;
        if (!changed1 && !changed2) return prev;
        const nowIso = new Date().toISOString();
        const nextIcsTs = changed1 ? nowIso : (prev.icsUrlUpdatedAt || prev.calendarUrlsUpdatedAt);
        const nextExtraTs = changed2 ? nowIso : (prev.extraIcsUrlUpdatedAt || prev.calendarUrlsUpdatedAt);
        return {
          ...prev,
          icsUrl: norm1,
          extraIcsUrl: norm2,
          icsUrlUpdatedAt: nextIcsTs,
          extraIcsUrlUpdatedAt: nextExtraTs,
          calendarUrlsUpdatedAt: nowIso,
        };
      });
    },
    [mutate]
  );

  const importIcsTextLocally = useCallback(
    (icsText: string) => {
      const lessons = parseICSLessons(icsText, todayISO(), DEFAULT_ICS_HORIZON_DAYS);
      mutate((prev) => ({
        ...prev,
        lessonsCache: lessons,
        lessonsUpdatedAt: new Date().toISOString(),
      }));
      return lessons.length;
    },
    [mutate]
  );

  const updateCloudSettings = useCallback(
    (patch: Partial<CloudSettings>) => {
      const normalizedPatch: Partial<CloudSettings> =
        patch.secretKey !== undefined
          ? { ...patch, secretKey: extractSecretKey(patch.secretKey) }
          : patch;
      const prev = settingsRef.current;
      const next: CloudSettings = { ...prev, ...normalizedPatch };
      settingsRef.current = next;
      setSettings(next);
      saveCloudSettings(next);
      const keyChanged =
        normalizedPatch.secretKey !== undefined &&
        normalizedPatch.secretKey.trim() !== prev.secretKey.trim();
      const urlChanged =
        normalizedPatch.endpointUrl !== undefined &&
        normalizedPatch.endpointUrl.trim() !== prev.endpointUrl.trim();
      if ((keyChanged || urlChanged) && next.endpointUrl && next.secretKey) {
        if (pushTimerRef.current) {
          window.clearTimeout(pushTimerRef.current);
          pushTimerRef.current = null;
        }
        const prevConnId = computeConnectionId(prev.endpointUrl);
        const nextConnId = computeConnectionId(next.endpointUrl);
        const prevUnsent = pendingOpsRef.current.filter((op) => op.connectionId === prevConnId);
        if (prevConnId !== nextConnId && prevUnsent.length > 0) {
          createBackupBeforeSwitch(stateRef.current, prevUnsent);
          const keptOps = pendingOpsRef.current.filter((op) => op.connectionId !== prevConnId);
          pendingOpsRef.current = keptOps;
          setPendingOps(keptOps);
          showToast('Неотправленные правки сохранены в локальную резервную копию');
        }
        const hasPendingForNext =
          pendingOpsRef.current.some((op) => op.connectionId === nextConnId) ||
          restoredIdsRef.current.length > 0;
        const pullOnly = prevConnId !== nextConnId && !hasPendingForNext;
        void syncNow(next, pullOnly, true);
      } else if (!next.endpointUrl || !next.secretKey) {
        setSyncStatus('local');
      }
    },
    [syncNow, showToast]
  );
  updateCloudSettingsRef.current = updateCloudSettings;

  const resolveConflict = useCallback(
    (conflictId: string, choice: 'local' | 'remote') => {
      const target = conflictsRef.current.find((c) => c.id === conflictId);
      if (!target) return;
      const remaining = conflictsRef.current.filter((c) => c.id !== conflictId);
      conflictsRef.current = remaining;
      setConflicts(remaining);
      const activeConnId = computeConnectionId(settingsRef.current.endpointUrl);
      if (
        target.entityType === 'settings' &&
        (target.field === 'icsUrl' || target.field === 'extraIcsUrl')
      ) {
        const urlField = target.field;
        const tsKey = urlField === 'icsUrl' ? 'icsUrlUpdatedAt' : 'extraIcsUrlUpdatedAt';
        const cleanedOps = stripCalendarUrlFieldFromOps(
          pendingOpsRef.current,
          activeConnId,
          urlField
        );
        pendingOpsRef.current = cleanedOps;
        setPendingOps(cleanedOps);
        autoRetryPausedRef.current = false;
        if (choice === 'local' && typeof target.localValue === 'string') {
          const nowIso = new Date().toISOString();
          mutate((prev) => ({
            ...prev,
            [urlField]: target.localValue as string,
            [tsKey]: nowIso,
            calendarUrlsUpdatedAt: nowIso,
          }));
        } else if (choice === 'remote' && typeof target.remoteValue === 'string') {
          const nextState: HQState = {
            ...stateRef.current,
            [urlField]: target.remoteValue,
            [tsKey]: target.remoteUpdatedAt || stateRef.current[tsKey],
          };
          stateRef.current = nextState;
          setState(nextState);
          void persistCurrent(
            nextState,
            cleanedOps,
            restoredIdsRef.current,
            remaining,
            lastSyncedAtRef.current,
            activeConnId
          );
        }
        showToast(choice === 'local' ? 'Оставлена локальная версия' : 'Принята облачная версия');
        return;
      }
      if (choice === 'local' && target.localValue !== undefined) {
        const nowIso = new Date().toISOString();
        mutate((prev) => {
          if (target.entityType === 'tasks' && target.localValue && typeof target.localValue === 'object') {
            const localItem = target.localValue as ScheduledTask;
            const exists = prev.tasks.some((t) => t.id === target.entityId);
            return {
              ...prev,
              tasks: exists
                ? prev.tasks.map((t) => (t.id === target.entityId ? { ...localItem, updatedAt: nowIso } : t))
                : [...prev.tasks, { ...localItem, updatedAt: nowIso }],
            };
          }
          return prev;
        });
      } else {
        void persistCurrent(
          stateRef.current,
          pendingOpsRef.current,
          restoredIdsRef.current,
          remaining,
          lastSyncedAtRef.current,
          activeConnId
        );
      }
      showToast(choice === 'local' ? 'Оставлена локальная версия' : 'Принята облачная версия');
    },
    [mutate, persistCurrent, showToast]
  );

  const retryStorageSave = useCallback(async () => {
    const activeConnId = computeConnectionId(settingsRef.current.endpointUrl);
    const idbV2 = await readRecordFromIDB();
    let targetState = stateRef.current;
    let targetOps = pendingOpsRef.current;
    let targetRestored = restoredIdsRef.current;
    let targetConflicts = conflictsRef.current;
    if (idbV2 && idbV2.connectionId === activeConnId) {
      const currentRec: LocalDatabaseRecord = {
        schemaVersion: STATE_SCHEMA_VERSION,
        connectionId: activeConnId,
        isDemo: isDemoRef.current,
        serverRevision: serverRevisionRef.current,
        localSeq: localSeqRef.current,
        state: targetState,
        pendingOps: targetOps,
        conflicts: targetConflicts,
        restoredIds: targetRestored,
        restoredOps: restoredOpsRef.current,
        ackedOpIds: ackedOpIdsRef.current,
        lastSyncedAt: lastSyncedAtRef.current,
      };
      const merged = mergeLocalRecords(currentRec, idbV2, {
        ackedOpIds: ackedOpIdsRef.current,
        connectionId: activeConnId,
      });
      targetState = merged.state;
      targetOps = merged.pendingOps;
      targetRestored = merged.restoredIds;
      targetConflicts = merged.conflicts;
      localSeqRef.current = merged.localSeq;
      stateRef.current = targetState;
      pendingOpsRef.current = targetOps;
      restoredIdsRef.current = targetRestored;
      restoredOpsRef.current = merged.restoredOps || restoredOpsRef.current;
      conflictsRef.current = targetConflicts;
      setState(targetState);
      setPendingOps(targetOps);
      setConflicts(targetConflicts);
    }
    const res = await persistCurrent(
      targetState,
      targetOps,
      targetRestored,
      targetConflicts,
      lastSyncedAtRef.current,
      activeConnId
    );
    if (res.ok) {
      showToast('Локальное сохранение восстановлено');
    }
    return res.ok;
  }, [persistCurrent, showToast]);

  const exportLocalBackupJson = useCallback(() => {
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        schemaVersion: STATE_SCHEMA_VERSION,
        state: stateRef.current,
        pendingOps: pendingOpsRef.current,
        restoredIds: restoredIdsRef.current,
        conflicts: conflictsRef.current,
      },
      null,
      2
    );
  }, []);

  const setTheme = useCallback(
    (theme: ThemeMode) => {
      updateCloudSettings({ theme });
    },
    [updateCloudSettings]
  );

  const triggerTestReminder = useCallback(async () => {
    const cfg = settingsRef.current;
    if (!cfg.endpointUrl || !cfg.secretKey) {
      showToast('Сначала укажите ключ синхронизации');
      return false;
    }
    const res = await sendTestTelegramReminder(cfg);
    if (res.ok) {
      showToast('Тестовое уведомление отправлено в Telegram');
      return true;
    }
    showToast(res.error || 'Не удалось отправить тест');
    return false;
  }, [showToast]);

  const retryIcloudFailed = useCallback(
    async (uids?: string[]) => {
      const cfg = settingsRef.current;
      if (!cfg.endpointUrl || !cfg.secretKey) {
        showToast('Сначала укажите ключ синхронизации');
        return { ok: false, retriedCount: 0, error: 'Не настроено облако' };
      }
      try {
        const res = await retryCloudIcloudFailed(cfg, uids);
        if (res.ok) {
          const n = res.retriedCount ?? 0;
          if (typeof res.deadLetterCount === 'number') {
            deadLetterIcloudCountRef.current = res.deadLetterCount;
            setDeadLetterIcloudCount(res.deadLetterCount);
          }
          showToast(
            n > 0 ? `Повторено операций iCloud: ${n}` : 'Нет отложенных операций iCloud'
          );
          return res;
        }
        showToast(res.error || 'Не удалось повторить отправку в iCloud');
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Сбой сети';
        showToast(msg);
        return { ok: false, retriedCount: 0, error: msg };
      }
    },
    [showToast]
  );

  const activeConnectionId = computeConnectionId(settings.endpointUrl);
  const pendingOpsCount = pendingOps.filter((op) => op.connectionId === activeConnectionId).length;

  return {
    state: visibleState,
    calendarEvents,
    settings,
    syncStatus,
    lastSyncedAt,
    syncError,
    pendingOpsCount,
    deadLetterIcloudCount,
    conflicts,
    storageError,
    diagnostics,
    toast,
    undoLast,
    dismissToast,
    syncNow,
    resolveConflict,
    retryStorageSave,
    exportLocalBackupJson,
    addQuickItem,
    addTaskAtSlot,
    submitQuickCapture,
    addCustomScheduleEvent,
    updateCustomScheduleEvent,
    deleteCustomScheduleEvent,
    toggleTask,
    toggleTaskStar,
    deferTask,
    deferAllTodayToTomorrow,
    deferTaskIdsToTomorrow,
    moveTaskToToday,
    updateTask,
    deleteTask,
    scheduleDeadlineSubtask,
    promoteInboxToToday,
    removeInboxItem,
    saveMemoryFact,
    deleteMemoryFact,
    toggleHabitToday,
    completeFocusSession,
    saveHabit,
    toggleHabitHidden,
    deleteHabit,
    addDeadline,
    toggleDeadlineSubtask,
    toggleDeadlineDone,
    deleteDeadline,
    appendDeadlineSubtasks,
    saveRoutine,
    toggleRoutineEnabled,
    deleteRoutine,
    setCalendarUrls,
    importIcsTextLocally,
    updateCloudSettings,
    setTheme,
    triggerTestReminder,
    retryIcloudFailed,
  };
}

export type { HabitFrequency };
