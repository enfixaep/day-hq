import { createInitialState } from '../defaults';
import { HQState } from '../types';
import {
  EntityCollectionName,
  OpEntry,
  STATE_SCHEMA_VERSION,
  SyncConflict,
} from './contracts';

export function normalizeStatePure(s: Partial<HQState> & Record<string, unknown>): HQState {
  const fallback = createInitialState();
  // Preserve unknown fields from newer schemas while ensuring required fields exist
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s)) {
    extra[k] = v;
  }

  return {
    ...extra,
    version: typeof s.version === 'number' ? s.version : STATE_SCHEMA_VERSION,
    revision: typeof s.revision === 'number' ? s.revision : 1,
    updatedAt: typeof s.updatedAt === 'string' && s.updatedAt ? s.updatedAt : new Date().toISOString(),
    icsUrl: typeof s.icsUrl === 'string' ? s.icsUrl : '',
    extraIcsUrl: typeof s.extraIcsUrl === 'string' ? s.extraIcsUrl : '',
    calendarUrlsUpdatedAt:
      typeof s.calendarUrlsUpdatedAt === 'string' && s.calendarUrlsUpdatedAt
        ? s.calendarUrlsUpdatedAt
        : undefined,
    icsUrlUpdatedAt:
      typeof s.icsUrlUpdatedAt === 'string' && s.icsUrlUpdatedAt
        ? s.icsUrlUpdatedAt
        : undefined,
    extraIcsUrlUpdatedAt:
      typeof s.extraIcsUrlUpdatedAt === 'string' && s.extraIcsUrlUpdatedAt
        ? s.extraIcsUrlUpdatedAt
        : undefined,
    inbox: Array.isArray(s.inbox) ? s.inbox : [],
    tasks: Array.isArray(s.tasks) ? s.tasks : [],
    deadlines: Array.isArray(s.deadlines) ? s.deadlines : [],
    // P2 #6: Distinguish explicit empty array [] from missing/undefined field
    habits: Array.isArray(s.habits) ? s.habits : fallback.habits,
    habitLogs: s.habitLogs && typeof s.habitLogs === 'object' ? s.habitLogs : {},
    habitLogsUpdatedAt:
      s.habitLogsUpdatedAt && typeof s.habitLogsUpdatedAt === 'object'
        ? s.habitLogsUpdatedAt
        : {},
    lessonsCache: Array.isArray(s.lessonsCache) ? s.lessonsCache : [],
    gcalEventsCache: Array.isArray(s.gcalEventsCache) ? s.gcalEventsCache : [],
    customEvents: Array.isArray(s.customEvents) ? s.customEvents : [],
    memory: Array.isArray(s.memory) ? s.memory : [],
    routines: Array.isArray(s.routines) ? s.routines : [],
    deletedIds: Array.isArray(s.deletedIds) ? s.deletedIds.slice(-300) : [],
    lessonsUpdatedAt: s.lessonsUpdatedAt,
    agentLogs: Array.isArray(s.agentLogs) ? s.agentLogs : [],
  } as HQState;
}

const META_FIELDS = new Set(['id', 'createdAt', 'updatedAt', 'fieldUpdatedAt']);

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a === b;
  if (typeof a !== typeof b) return false;
  if (typeof a !== 'object') return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Merges two versions of the same entity at field granularity.
 * - Independent field edits on base vs local/remote are combined automatically.
 * - Concurrent edits to the same field preserve both versions in `conflicts` while
 *   keeping the newer timestamp in the merged record.
 */
export function mergeEntityFieldLevel<T extends Record<string, unknown>>(
  entityType: EntityCollectionName,
  remote: T,
  local: T,
  base?: T | null,
  nowIso: string = new Date().toISOString()
): { merged: T; conflicts: SyncConflict[] } {
  const conflicts: SyncConflict[] = [];
  const merged: Record<string, unknown> = { ...remote };
  const allKeys = new Set<string>([
    ...Object.keys(remote),
    ...Object.keys(local),
    ...(base ? Object.keys(base) : []),
  ]);

  const remoteTs = Date.parse(String(remote.updatedAt || remote.createdAt || '')) || 0;
  const localTs = Date.parse(String(local.updatedAt || local.createdAt || '')) || 0;
  const remoteFieldTs = (remote.fieldUpdatedAt as Record<string, string> | undefined) || {};
  const localFieldTs = (local.fieldUpdatedAt as Record<string, string> | undefined) || {};
  const mergedFieldTs: Record<string, string> = { ...remoteFieldTs };

  for (const key of allKeys) {
    if (META_FIELDS.has(key)) continue;
    const rVal = remote[key];
    const lVal = local[key];
    if (deepEqual(rVal, lVal)) {
      merged[key] = rVal;
      continue;
    }

    if (base) {
      const bVal = base[key];
      const remoteChanged = !deepEqual(rVal, bVal);
      const localChanged = !deepEqual(lVal, bVal);
      if (localChanged && !remoteChanged) {
        merged[key] = lVal;
        mergedFieldTs[key] = localFieldTs[key] || String(local.updatedAt || nowIso);
        continue;
      }
      if (remoteChanged && !localChanged) {
        merged[key] = rVal;
        mergedFieldTs[key] = remoteFieldTs[key] || String(remote.updatedAt || nowIso);
        continue;
      }
      // Both changed the same field to different values -> conflict!
      const rFts = Date.parse(remoteFieldTs[key] || '') || remoteTs;
      const lFts = Date.parse(localFieldTs[key] || '') || localTs;
      merged[key] = lFts >= rFts ? lVal : rVal;
      mergedFieldTs[key] = new Date(Math.max(rFts, lFts) || Date.now()).toISOString();
      conflicts.push({
        id: `conf-${entityType}-${String(local.id || remote.id)}-${key}`,
        entityType,
        entityId: String(local.id || remote.id || ''),
        entityTitle: String(local.title || remote.title || local.text || remote.text || ''),
        field: key,
        localValue: lVal,
        remoteValue: rVal,
        localUpdatedAt: String(localFieldTs[key] || local.updatedAt || nowIso),
        remoteUpdatedAt: String(remoteFieldTs[key] || remote.updatedAt || nowIso),
        detectedAt: nowIso,
      });
    } else {
      // No common ancestor: use per-field timestamps if available, else item timestamp
      const rFts = Date.parse(remoteFieldTs[key] || '') || remoteTs;
      const lFts = Date.parse(localFieldTs[key] || '') || localTs;
      if (lFts > rFts) {
        merged[key] = lVal;
        mergedFieldTs[key] = new Date(lFts).toISOString();
      } else if (rFts > lFts) {
        merged[key] = rVal;
        mergedFieldTs[key] = new Date(rFts).toISOString();
      } else {
        // Same timestamp, different values
        merged[key] = lVal;
        conflicts.push({
          id: `conf-${entityType}-${String(local.id || remote.id)}-${key}`,
          entityType,
          entityId: String(local.id || remote.id || ''),
          entityTitle: String(local.title || remote.title || local.text || remote.text || ''),
          field: key,
          localValue: lVal,
          remoteValue: rVal,
          localUpdatedAt: String(local.updatedAt || nowIso),
          remoteUpdatedAt: String(remote.updatedAt || nowIso),
          detectedAt: nowIso,
        });
      }
    }
  }

  merged.updatedAt = new Date(Math.max(remoteTs, localTs) || Date.now()).toISOString();
  if (Object.keys(mergedFieldTs).length > 0) {
    merged.fieldUpdatedAt = mergedFieldTs;
  }
  return { merged: merged as T, conflicts };
}

export function mergeHabitLogsStates(
  remote: Pick<HQState, 'habitLogs' | 'habitLogsUpdatedAt'>,
  local: Pick<HQState, 'habitLogs' | 'habitLogsUpdatedAt'>
): { habitLogs: Record<string, string[]>; habitLogsUpdatedAt: Record<string, string> } {
  const remoteLogs = remote.habitLogs || {};
  const localLogs = local.habitLogs || {};
  const remoteTsMap = remote.habitLogsUpdatedAt || {};
  const localTsMap = local.habitLogsUpdatedAt || {};

  const mergedLogs: Record<string, string[]> = {};
  const mergedTs: Record<string, string> = { ...remoteTsMap };

  const allDates = new Set<string>([
    ...Object.keys(remoteLogs),
    ...Object.keys(localLogs),
  ]);
  for (const k of Object.keys(remoteTsMap)) {
    const d = k.split('|')[0];
    if (d) allDates.add(d);
  }
  for (const k of Object.keys(localTsMap)) {
    const d = k.split('|')[0];
    if (d) allDates.add(d);
  }

  for (const d of allDates) {
    const rList = Array.isArray(remoteLogs[d]) ? remoteLogs[d] : [];
    const lList = Array.isArray(localLogs[d]) ? localLogs[d] : [];
    const rSet = new Set<string>(rList);
    const lSet = new Set<string>(lList);

    const perPrefix = `${d}|`;
    const allHabitIds = new Set<string>([...rList, ...lList]);
    let hasRemotePer = false;
    let hasLocalPer = false;
    for (const k of Object.keys(remoteTsMap)) {
      if (k.startsWith(perPrefix)) {
        hasRemotePer = true;
        const hid = k.slice(perPrefix.length);
        if (hid) allHabitIds.add(hid);
      }
    }
    for (const k of Object.keys(localTsMap)) {
      if (k.startsWith(perPrefix)) {
        hasLocalPer = true;
        const hid = k.slice(perPrefix.length);
        if (hid) allHabitIds.add(hid);
      }
    }

    const rDayTs = Date.parse(remoteTsMap[d] || '') || 0;
    const lDayTs = Date.parse(localTsMap[d] || '') || 0;

    const resultIds: string[] = [];
    for (const hid of allHabitIds) {
      const perKey = `${d}|${hid}`;
      const rHas = rSet.has(hid);
      const lHas = lSet.has(hid);
      const rPerTs = Date.parse(remoteTsMap[perKey] || '') || 0;
      const lPerTs = Date.parse(localTsMap[perKey] || '') || 0;

      if (rHas === lHas) {
        if (rHas) resultIds.push(hid);
        if (lPerTs > rPerTs && localTsMap[perKey]) {
          mergedTs[perKey] = localTsMap[perKey];
        }
        continue;
      }

      let useLocal: boolean;
      if (rPerTs > 0 || lPerTs > 0) {
        const rEff = rPerTs > 0 ? rPerTs : hasRemotePer ? 0 : rDayTs;
        const lEff = lPerTs > 0 ? lPerTs : hasLocalPer ? 0 : lDayTs;
        useLocal = lEff >= rEff;
      } else if (rDayTs > 0 || lDayTs > 0) {
        useLocal = lDayTs >= rDayTs;
      } else {
        // Legacy snapshots without timestamps: preserve additions without wiping remote
        useLocal = lHas;
      }

      if (useLocal) {
        if (lHas) resultIds.push(hid);
        const winTs = localTsMap[perKey] || localTsMap[d];
        if (winTs) mergedTs[perKey] = winTs;
      } else {
        if (rHas) resultIds.push(hid);
        if (remoteTsMap[perKey]) mergedTs[perKey] = remoteTsMap[perKey];
      }
    }

    if (resultIds.length > 0 || d in remoteLogs || d in localLogs) {
      mergedLogs[d] = resultIds;
    }
    if (lDayTs >= rDayTs && localTsMap[d]) {
      mergedTs[d] = localTsMap[d];
    } else if (remoteTsMap[d]) {
      mergedTs[d] = remoteTsMap[d];
    }
  }

  return { habitLogs: mergedLogs, habitLogsUpdatedAt: mergedTs };
}

function maxIsoTimestamp(...isos: Array<string | undefined>): string | undefined {
  let bestIso: string | undefined;
  let bestMs = 0;
  for (const iso of isos) {
    if (typeof iso !== 'string' || !iso) continue;
    const ms = Date.parse(iso) || 0;
    if (ms > bestMs) {
      bestMs = ms;
      bestIso = iso;
    }
  }
  return bestIso;
}

function upsertConflictById(conflicts: SyncConflict[], conflict: SyncConflict): void {
  const idx = conflicts.findIndex((c) => c.id === conflict.id);
  if (idx !== -1) {
    conflicts[idx] = conflict;
  } else {
    conflicts.push(conflict);
  }
}

function makeCalendarUrlConflict(
  field: 'icsUrl' | 'extraIcsUrl',
  localVal: string,
  remoteVal: string,
  localUpdatedAt: string,
  remoteUpdatedAt: string,
  detectedAt: string
): SyncConflict {
  return {
    id: `conf-settings-calendar-urls-${field}`,
    entityType: 'settings',
    entityId: 'calendar-urls',
    entityTitle: 'Адреса календарей',
    field,
    localValue: localVal,
    remoteValue: remoteVal,
    localUpdatedAt,
    remoteUpdatedAt,
    detectedAt,
  };
}

export type CalendarUrlsStateSlice = Pick<
  HQState,
  'icsUrl' | 'extraIcsUrl' | 'calendarUrlsUpdatedAt' | 'icsUrlUpdatedAt' | 'extraIcsUrlUpdatedAt'
>;

export interface CalendarUrlsMergeResult {
  icsUrl: string;
  extraIcsUrl: string;
  icsUrlUpdatedAt?: string;
  extraIcsUrlUpdatedAt?: string;
  calendarUrlsUpdatedAt?: string;
  conflicts: SyncConflict[];
}

export function mergeCalendarUrlsStates(
  remote: CalendarUrlsStateSlice,
  local: CalendarUrlsStateSlice,
  base?: CalendarUrlsStateSlice | null,
  nowIso: string = new Date().toISOString()
): CalendarUrlsMergeResult {
  const conflicts: SyncConflict[] = [];
  const out: {
    icsUrl: string;
    extraIcsUrl: string;
    icsUrlUpdatedAt?: string;
    extraIcsUrlUpdatedAt?: string;
  } = {
    icsUrl: '',
    extraIcsUrl: '',
  };

  const rSharedTs = Date.parse(remote.calendarUrlsUpdatedAt || '') || 0;
  const lSharedTs = Date.parse(local.calendarUrlsUpdatedAt || '') || 0;
  const hasRemotePer = Boolean(remote.icsUrlUpdatedAt || remote.extraIcsUrlUpdatedAt);
  const hasLocalPer = Boolean(local.icsUrlUpdatedAt || local.extraIcsUrlUpdatedAt);

  if (!base) {
    const rIcs = typeof remote.icsUrl === 'string' ? remote.icsUrl : '';
    const lIcs = typeof local.icsUrl === 'string' ? local.icsUrl : '';
    const rExtra = typeof remote.extraIcsUrl === 'string' ? remote.extraIcsUrl : '';
    const lExtra = typeof local.extraIcsUrl === 'string' ? local.extraIcsUrl : '';
    const bothFieldsDiffer = rIcs !== lIcs && rExtra !== lExtra;
    const rIcsTs = Date.parse(remote.icsUrlUpdatedAt || '') || 0;
    const rExtraTs = Date.parse(remote.extraIcsUrlUpdatedAt || '') || 0;
    const lIcsTs = Date.parse(local.icsUrlUpdatedAt || '') || 0;
    const lExtraTs = Date.parse(local.extraIcsUrlUpdatedAt || '') || 0;

    if (bothFieldsDiffer) {
      if (hasRemotePer && !hasLocalPer) {
        if (lSharedTs > 0 && (lSharedTs > rIcsTs || lSharedTs > rExtraTs || lSharedTs === rSharedTs)) {
          upsertConflictById(
            conflicts,
            makeCalendarUrlConflict(
              'icsUrl',
              lIcs,
              rIcs,
              local.calendarUrlsUpdatedAt || nowIso,
              remote.icsUrlUpdatedAt || remote.calendarUrlsUpdatedAt || nowIso,
              nowIso
            )
          );
          upsertConflictById(
            conflicts,
            makeCalendarUrlConflict(
              'extraIcsUrl',
              lExtra,
              rExtra,
              local.calendarUrlsUpdatedAt || nowIso,
              remote.extraIcsUrlUpdatedAt || remote.calendarUrlsUpdatedAt || nowIso,
              nowIso
            )
          );
          return {
            icsUrl: rIcs,
            extraIcsUrl: rExtra,
            icsUrlUpdatedAt: remote.icsUrlUpdatedAt,
            extraIcsUrlUpdatedAt: remote.extraIcsUrlUpdatedAt,
            calendarUrlsUpdatedAt: remote.calendarUrlsUpdatedAt,
            conflicts,
          };
        }
      } else if (!hasRemotePer && hasLocalPer) {
        if (rSharedTs > 0 && (rSharedTs > lIcsTs || rSharedTs > lExtraTs || rSharedTs === lSharedTs)) {
          upsertConflictById(
            conflicts,
            makeCalendarUrlConflict(
              'icsUrl',
              lIcs,
              rIcs,
              local.icsUrlUpdatedAt || local.calendarUrlsUpdatedAt || nowIso,
              remote.calendarUrlsUpdatedAt || nowIso,
              nowIso
            )
          );
          upsertConflictById(
            conflicts,
            makeCalendarUrlConflict(
              'extraIcsUrl',
              lExtra,
              rExtra,
              local.extraIcsUrlUpdatedAt || local.calendarUrlsUpdatedAt || nowIso,
              remote.calendarUrlsUpdatedAt || nowIso,
              nowIso
            )
          );
          const keepLocal = lSharedTs > rSharedTs;
          return {
            icsUrl: keepLocal ? lIcs : rIcs,
            extraIcsUrl: keepLocal ? lExtra : rExtra,
            icsUrlUpdatedAt: keepLocal ? local.icsUrlUpdatedAt : remote.icsUrlUpdatedAt,
            extraIcsUrlUpdatedAt: keepLocal ? local.extraIcsUrlUpdatedAt : remote.extraIcsUrlUpdatedAt,
            calendarUrlsUpdatedAt: keepLocal ? local.calendarUrlsUpdatedAt : remote.calendarUrlsUpdatedAt,
            conflicts,
          };
        }
      } else if (!hasRemotePer && !hasLocalPer && rSharedTs > 0 && lSharedTs > 0) {
        upsertConflictById(
          conflicts,
          makeCalendarUrlConflict(
            'icsUrl',
            lIcs,
            rIcs,
            local.calendarUrlsUpdatedAt || nowIso,
            remote.calendarUrlsUpdatedAt || nowIso,
            nowIso
          )
        );
        upsertConflictById(
          conflicts,
          makeCalendarUrlConflict(
            'extraIcsUrl',
            lExtra,
            rExtra,
            local.calendarUrlsUpdatedAt || nowIso,
            remote.calendarUrlsUpdatedAt || nowIso,
            nowIso
          )
        );
        const keepLocal = lSharedTs >= rSharedTs;
        return {
          icsUrl: keepLocal ? lIcs : rIcs,
          extraIcsUrl: keepLocal ? lExtra : rExtra,
          calendarUrlsUpdatedAt: keepLocal ? local.calendarUrlsUpdatedAt : remote.calendarUrlsUpdatedAt,
          conflicts,
        };
      }
    }
  }

  for (const [field, tsKey] of [
    ['icsUrl', 'icsUrlUpdatedAt'],
    ['extraIcsUrl', 'extraIcsUrlUpdatedAt'],
  ] as const) {
    const rVal = typeof remote[field] === 'string' ? (remote[field] as string) : '';
    const lVal = typeof local[field] === 'string' ? (local[field] as string) : '';
    const rFieldTsStr = remote[tsKey];
    const lFieldTsStr = local[tsKey];
    const rFieldTs = Date.parse(rFieldTsStr || '') || 0;
    const lFieldTs = Date.parse(lFieldTsStr || '') || 0;

    if (rVal === lVal) {
      out[field] = rVal;
      const maxTs = maxIsoTimestamp(rFieldTsStr, lFieldTsStr);
      if (maxTs) out[tsKey] = maxTs;
      continue;
    }

    if (base) {
      const bVal = typeof base[field] === 'string' ? (base[field] as string) : '';
      const remoteChanged = rVal !== bVal;
      const localChanged = lVal !== bVal;
      if (localChanged && !remoteChanged) {
        if (rFieldTs > lFieldTs && lFieldTs > 0) {
          out[field] = rVal;
          if (rFieldTsStr) out[tsKey] = rFieldTsStr;
        } else {
          out[field] = lVal;
          const winTs = lFieldTsStr || local.calendarUrlsUpdatedAt;
          if (winTs) out[tsKey] = winTs;
        }
        continue;
      }
      if (remoteChanged && !localChanged) {
        if (lFieldTs > rFieldTs && rFieldTs > 0) {
          out[field] = lVal;
          if (lFieldTsStr) out[tsKey] = lFieldTsStr;
        } else {
          out[field] = rVal;
          const winTs = rFieldTsStr || remote.calendarUrlsUpdatedAt;
          if (winTs) out[tsKey] = winTs;
        }
        continue;
      }
      // Both changed the same field to different values
      const rEff = rFieldTs > 0 ? rFieldTs : rSharedTs;
      const lEff = lFieldTs > 0 ? lFieldTs : lSharedTs;
      const useLocal = lEff >= rEff;
      out[field] = useLocal ? lVal : rVal;
      const winTs = useLocal
        ? lFieldTsStr || local.calendarUrlsUpdatedAt
        : rFieldTsStr || remote.calendarUrlsUpdatedAt;
      if (winTs) out[tsKey] = winTs;
      upsertConflictById(
        conflicts,
        makeCalendarUrlConflict(
          field,
          lVal,
          rVal,
          lFieldTsStr || local.calendarUrlsUpdatedAt || nowIso,
          rFieldTsStr || remote.calendarUrlsUpdatedAt || nowIso,
          nowIso
        )
      );
      continue;
    }

    // 2-way merge without base
    if (rFieldTs > 0 || lFieldTs > 0) {
      const rEff = rFieldTs > 0 ? rFieldTs : hasRemotePer ? 0 : rSharedTs;
      const lEff = lFieldTs > 0 ? lFieldTs : hasLocalPer ? 0 : lSharedTs;
      if (lEff > rEff) {
        out[field] = lVal;
        const winTs = lFieldTsStr || local.calendarUrlsUpdatedAt;
        if (winTs) out[tsKey] = winTs;
      } else if (rEff > lEff) {
        out[field] = rVal;
        const winTs = rFieldTsStr || remote.calendarUrlsUpdatedAt;
        if (winTs) out[tsKey] = winTs;
        if (lFieldTs > 0 && !hasRemotePer) {
          upsertConflictById(
            conflicts,
            makeCalendarUrlConflict(
              field,
              lVal,
              rVal,
              lFieldTsStr || local.calendarUrlsUpdatedAt || nowIso,
              rFieldTsStr || remote.calendarUrlsUpdatedAt || nowIso,
              nowIso
            )
          );
        }
      } else {
        out[field] = lVal;
        const winTs = lFieldTsStr || local.calendarUrlsUpdatedAt;
        if (winTs) out[tsKey] = winTs;
        upsertConflictById(
          conflicts,
          makeCalendarUrlConflict(
            field,
            lVal,
            rVal,
            lFieldTsStr || local.calendarUrlsUpdatedAt || nowIso,
            rFieldTsStr || remote.calendarUrlsUpdatedAt || nowIso,
            nowIso
          )
        );
      }
    } else if (lSharedTs > rSharedTs) {
      out[field] = lVal;
    } else if (rSharedTs > lSharedTs) {
      out[field] = rVal;
    } else if (lSharedTs === rSharedTs && lSharedTs > 0) {
      out[field] = lVal;
      upsertConflictById(
        conflicts,
        makeCalendarUrlConflict(
          field,
          lVal,
          rVal,
          local.calendarUrlsUpdatedAt || nowIso,
          remote.calendarUrlsUpdatedAt || nowIso,
          nowIso
        )
      );
    } else {
      out[field] = rVal || lVal || '';
    }
  }

  const calendarUrlsUpdatedAt = maxIsoTimestamp(
    remote.calendarUrlsUpdatedAt,
    local.calendarUrlsUpdatedAt,
    out.icsUrlUpdatedAt,
    out.extraIcsUrlUpdatedAt
  );

  return {
    icsUrl: out.icsUrl,
    extraIcsUrl: out.extraIcsUrl,
    icsUrlUpdatedAt: out.icsUrlUpdatedAt,
    extraIcsUrlUpdatedAt: out.extraIcsUrlUpdatedAt,
    calendarUrlsUpdatedAt,
    conflicts,
  };
}

export interface CalendarUrlsAckCheckResult {
  unappliedOpIds: string[];
  conflicts: SyncConflict[];
}

export function verifyCalendarUrlsPushAck(
  batchOps: OpEntry[],
  confirmedOpIds: Set<string>,
  remoteState: HQState,
  opts?: { deduped?: boolean; nowIso?: string }
): CalendarUrlsAckCheckResult {
  const nowIso = opts?.nowIso || new Date().toISOString();
  const urlOps = batchOps
    .filter(
      (op) =>
        op.entityType === 'settings' &&
        op.action === 'calendar_urls' &&
        confirmedOpIds.has(op.opId) &&
        Boolean(op.fields)
    )
    .sort((a, b) => a.seq - b.seq);

  if (urlOps.length === 0) {
    return { unappliedOpIds: [], conflicts: [] };
  }

  const folded: Partial<
    Record<
      'icsUrl' | 'extraIcsUrl',
      { targetVal: string; baseVal?: string; opId: string; opTsStr: string; opTs: number }
    >
  > = {};

  for (const op of urlOps) {
    const fields = op.fields!;
    for (const [field, tsKey, baseKey] of [
      ['icsUrl', 'icsUrlUpdatedAt', 'baseIcsUrl'],
      ['extraIcsUrl', 'extraIcsUrlUpdatedAt', 'baseExtraIcsUrl'],
    ] as const) {
      if (typeof fields[field] !== 'string') continue;
      const opTsStr = String(fields[tsKey] || fields.updatedAt || op.createdAt || nowIso);
      const opTs = Date.parse(opTsStr) || 0;
      const existing = folded[field];
      folded[field] = {
        targetVal: fields[field] as string,
        baseVal:
          existing !== undefined
            ? existing.baseVal
            : typeof fields[baseKey] === 'string'
              ? (fields[baseKey] as string)
              : undefined,
        opId: op.opId,
        opTsStr,
        opTs,
      };
    }
  }

  const unappliedSet = new Set<string>();
  const conflicts: SyncConflict[] = [];

  for (const [field, tsKey] of [
    ['icsUrl', 'icsUrlUpdatedAt'],
    ['extraIcsUrl', 'extraIcsUrlUpdatedAt'],
  ] as const) {
    const entry = folded[field];
    if (!entry) continue;
    const remoteVal = typeof remoteState[field] === 'string' ? (remoteState[field] as string) : '';
    if (remoteVal === entry.targetVal) continue;

    const remoteFieldTsStr = remoteState[tsKey];
    const remoteFieldTs = Date.parse(remoteFieldTsStr || '') || 0;
    const remoteSharedTsStr = remoteState.calendarUrlsUpdatedAt;

    if (remoteFieldTs > entry.opTs) {
      if (!opts?.deduped) {
        upsertConflictById(
          conflicts,
          makeCalendarUrlConflict(
            field,
            entry.targetVal,
            remoteVal,
            entry.opTsStr,
            remoteFieldTsStr!,
            nowIso
          )
        );
      }
      continue;
    }

    unappliedSet.add(entry.opId);
    upsertConflictById(
      conflicts,
      makeCalendarUrlConflict(
        field,
        entry.targetVal,
        remoteVal,
        entry.opTsStr,
        remoteFieldTsStr || remoteSharedTsStr || remoteState.updatedAt || nowIso,
        nowIso
      )
    );
  }

  return {
    unappliedOpIds: Array.from(unappliedSet),
    conflicts,
  };
}

/**
 * Replays unconfirmed local operations on top of a fresh server snapshot.
 * Guarantees that local edits are never wiped by a higher-revision server pull.
 */
export function applyPendingOpsToSnapshot(
  remoteState: HQState,
  pendingOps: OpEntry[],
  nowIso: string = new Date().toISOString()
): { state: HQState; conflicts: SyncConflict[] } {
  let state: HQState = normalizeStatePure({ ...remoteState });
  const conflicts: SyncConflict[] = [];
  if (!pendingOps.length) return { state, conflicts };

  const ordered = [...pendingOps].sort((a, b) => a.seq - b.seq);
  const deletedSet = new Set<string>(state.deletedIds || []);

  for (const op of ordered) {
    if (op.action === 'state_snapshot') {
      // Legacy dirty snapshot fallback: merge collections + habitLogs + calendar URLs
      const opRestoredSet = new Set<string>([
        ...(op.restoredIds || []),
        ...((op.restoredOps || []).map((ro) => ro.entityId)),
      ]);
      if (opRestoredSet.size > 0) {
        for (const rid of opRestoredSet) deletedSet.delete(rid);
        state = {
          ...state,
          deletedIds: (state.deletedIds || []).filter((id) => !opRestoredSet.has(id)),
        };
      }
      if (!op.fields || !op.fields.snapshot) {
        continue;
      }
      const snap = normalizeStatePure(op.fields.snapshot as Partial<HQState>);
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
        const remoteList = ((state[col] as unknown[]) || []) as Array<Record<string, unknown>>;
        const localList = ((snap[col] as unknown[]) || []) as Array<Record<string, unknown>>;
        const rMap = new Map(remoteList.map((it) => [String(it.id), it]));
        for (const loc of localList) {
          const id = String(loc.id || '');
          if (!id || deletedSet.has(id)) continue;
          const rem = rMap.get(id);
          if (!rem) {
            rMap.set(id, loc);
          } else {
            const res = mergeEntityFieldLevel(col, rem, loc, null, nowIso);
            rMap.set(id, res.merged);
            conflicts.push(...res.conflicts);
          }
        }
        (state as unknown as Record<string, unknown>)[col] = Array.from(rMap.values());
      }
      const mergedHabits = mergeHabitLogsStates(state, snap);
      state.habitLogs = mergedHabits.habitLogs;
      state.habitLogsUpdatedAt = mergedHabits.habitLogsUpdatedAt;

      const baseUrls = (op.fields.baseCalendarUrls as CalendarUrlsStateSlice | undefined) || null;
      const mergedUrls = mergeCalendarUrlsStates(state, snap, baseUrls, nowIso);
      state.icsUrl = mergedUrls.icsUrl;
      state.extraIcsUrl = mergedUrls.extraIcsUrl;
      if (mergedUrls.icsUrlUpdatedAt) {
        state.icsUrlUpdatedAt = mergedUrls.icsUrlUpdatedAt;
      }
      if (mergedUrls.extraIcsUrlUpdatedAt) {
        state.extraIcsUrlUpdatedAt = mergedUrls.extraIcsUrlUpdatedAt;
      }
      if (mergedUrls.calendarUrlsUpdatedAt) {
        state.calendarUrlsUpdatedAt = mergedUrls.calendarUrlsUpdatedAt;
      }
      for (const c of mergedUrls.conflicts) {
        upsertConflictById(conflicts, c);
      }
      continue;
    }

    if (op.entityType === 'habitLogs' && op.action === 'habit_log' && op.fields) {
      const dateIso = String(op.fields.date || '');
      const habitId = String(op.fields.habitId || op.entityId || '');
      const done = Boolean(op.fields.done);
      if (dateIso && habitId) {
        const opTsStr = String(op.fields.updatedAt || op.createdAt || nowIso);
        const opTs = Date.parse(opTsStr) || 0;
        const remoteTsMap = state.habitLogsUpdatedAt || {};
        const perHabitKey = `${dateIso}|${habitId}`;
        const remotePerTs = Date.parse(remoteTsMap[perHabitKey] || '') || 0;
        const hasRemotePerHabitKeysForDay = Object.keys(remoteTsMap).some((k) =>
          k.startsWith(`${dateIso}|`)
        );
        const remoteTs =
          remotePerTs > 0
            ? remotePerTs
            : hasRemotePerHabitKeysForDay
              ? 0
              : Date.parse(remoteTsMap[dateIso] || '') || 0;

        if (opTs >= remoteTs) {
          const cur = Array.isArray(state.habitLogs[dateIso]) ? [...state.habitLogs[dateIso]] : [];
          const has = cur.includes(habitId);
          if (done && !has) cur.push(habitId);
          if (!done && has) cur.splice(cur.indexOf(habitId), 1);
          state.habitLogs = { ...state.habitLogs, [dateIso]: cur };
          const existingDayTs = Date.parse(remoteTsMap[dateIso] || '') || 0;
          state.habitLogsUpdatedAt = {
            ...remoteTsMap,
            [dateIso]: opTs >= existingDayTs ? opTsStr : remoteTsMap[dateIso],
            [perHabitKey]: opTsStr,
          };
        }
      }
      continue;
    }

    if (op.entityType === 'settings' && op.action === 'calendar_urls' && op.fields) {
      const fields = op.fields;
      for (const [field, tsKey, baseKey] of [
        ['icsUrl', 'icsUrlUpdatedAt', 'baseIcsUrl'],
        ['extraIcsUrl', 'extraIcsUrlUpdatedAt', 'baseExtraIcsUrl'],
      ] as const) {
        if (typeof fields[field] !== 'string') continue;
        const localVal = fields[field] as string;
        const hasBase = typeof fields[baseKey] === 'string';
        const baseVal = hasBase ? (fields[baseKey] as string) : undefined;
        const opFieldTsStr = String(fields[tsKey] || fields.updatedAt || op.createdAt || nowIso);
        const opFieldTs = Date.parse(opFieldTsStr) || 0;
        const remoteVal = typeof state[field] === 'string' ? (state[field] as string) : '';
        const remoteFieldTsStr = state[tsKey];
        const remoteFieldTs = Date.parse(remoteFieldTsStr || '') || 0;
        const remoteSharedTsStr = state.calendarUrlsUpdatedAt;
        const remoteSharedTs = Date.parse(remoteSharedTsStr || '') || 0;
        const hasRemotePer = Boolean(state.icsUrlUpdatedAt || state.extraIcsUrlUpdatedAt);

        // Case A: identical value
        if (remoteVal === localVal) {
          const maxField = maxIsoTimestamp(remoteFieldTsStr, opFieldTsStr);
          if (maxField) state[tsKey] = maxField;
          const maxShared = maxIsoTimestamp(remoteSharedTsStr, opFieldTsStr);
          if (maxShared) state.calendarUrlsUpdatedAt = maxShared;
          continue;
        }

        // Case B: 3-way merge using explicit base value for this field
        if (hasBase) {
          if (remoteVal === baseVal) {
            if (remoteFieldTs > opFieldTs) {
              // Remote explicitly updated THIS SAME field more recently (reverted to baseVal)
              upsertConflictById(
                conflicts,
                makeCalendarUrlConflict(
                  field,
                  localVal,
                  remoteVal,
                  opFieldTsStr,
                  remoteFieldTsStr || remoteSharedTsStr || state.updatedAt || nowIso,
                  nowIso
                )
              );
            } else {
              // Remote did NOT touch this field (even if shared calendarUrlsUpdatedAt advanced!)
              state[field] = localVal;
              state[tsKey] = opFieldTsStr;
              const maxShared = maxIsoTimestamp(remoteSharedTsStr, opFieldTsStr);
              if (maxShared) state.calendarUrlsUpdatedAt = maxShared;
            }
          } else {
            // Both sides changed the same field to different values
            const effRemoteTs = remoteFieldTs > 0 ? remoteFieldTs : remoteSharedTs;
            const effRemoteTsStr =
              remoteFieldTs > 0
                ? remoteFieldTsStr!
                : remoteSharedTsStr || state.updatedAt || nowIso;
            if (effRemoteTs > opFieldTs) {
              upsertConflictById(
                conflicts,
                makeCalendarUrlConflict(field, localVal, remoteVal, opFieldTsStr, effRemoteTsStr, nowIso)
              );
            } else {
              state[field] = localVal;
              state[tsKey] = opFieldTsStr;
              const maxShared = maxIsoTimestamp(remoteSharedTsStr, opFieldTsStr);
              if (maxShared) state.calendarUrlsUpdatedAt = maxShared;
              upsertConflictById(
                conflicts,
                makeCalendarUrlConflict(field, localVal, remoteVal, opFieldTsStr, effRemoteTsStr, nowIso)
              );
            }
          }
          continue;
        }

        // Case C: legacy calendar_urls op without base value
        if (hasRemotePer) {
          const effRemoteTs = remoteFieldTs;
          if (opFieldTs > effRemoteTs) {
            state[field] = localVal;
            state[tsKey] = opFieldTsStr;
            const maxShared = maxIsoTimestamp(remoteSharedTsStr, opFieldTsStr);
            if (maxShared) state.calendarUrlsUpdatedAt = maxShared;
          } else if (effRemoteTs === opFieldTs) {
            state[field] = localVal;
            state[tsKey] = opFieldTsStr;
            upsertConflictById(
              conflicts,
              makeCalendarUrlConflict(
                field,
                localVal,
                remoteVal,
                opFieldTsStr,
                remoteFieldTsStr || remoteSharedTsStr || state.updatedAt || nowIso,
                nowIso
              )
            );
          }
        } else {
          if (opFieldTs > remoteSharedTs) {
            state[field] = localVal;
            state[tsKey] = opFieldTsStr;
            state.calendarUrlsUpdatedAt = opFieldTsStr;
          } else if (opFieldTs === remoteSharedTs) {
            state[field] = localVal;
            state[tsKey] = opFieldTsStr;
            upsertConflictById(
              conflicts,
              makeCalendarUrlConflict(
                field,
                localVal,
                remoteVal,
                opFieldTsStr,
                remoteSharedTsStr || state.updatedAt || nowIso,
                nowIso
              )
            );
          } else {
            // Uncertain: legacy op without base + legacy remote with newer shared timestamp
            upsertConflictById(
              conflicts,
              makeCalendarUrlConflict(
                field,
                localVal,
                remoteVal,
                opFieldTsStr,
                remoteSharedTsStr || state.updatedAt || nowIso,
                nowIso
              )
            );
          }
        }
      }
      continue;
    }

    const col = op.entityType as EntityCollectionName;
    if (!['tasks', 'customEvents', 'deadlines', 'inbox', 'habits', 'routines', 'memory'].includes(col)) {
      continue;
    }

    const list = (((state[col] as unknown[]) || []) as Array<Record<string, unknown>>).slice();
    const idx = list.findIndex((it) => String(it.id) === op.entityId);

    if (op.action === 'delete') {
      if (idx !== -1) list.splice(idx, 1);
      deletedSet.add(op.entityId);
      (state as unknown as Record<string, unknown>)[col] = list;
      continue;
    }

    if (op.action === 'restore') {
      deletedSet.delete(op.entityId);
      if (op.fields && op.fields.item) {
        const item = op.fields.item as Record<string, unknown>;
        if (idx === -1) list.push(item);
        else list[idx] = item;
      }
      (state as unknown as Record<string, unknown>)[col] = list;
      continue;
    }

    if (op.action === 'upsert' && op.fields) {
      const isExplicitRestore =
        (op.restoredIds || []).includes(op.entityId) ||
        (op.restoredOps || []).some((ro) => ro.entityId === op.entityId);
      if (isExplicitRestore) {
        deletedSet.delete(op.entityId);
      } else if (deletedSet.has(op.entityId)) {
        // Delete wins over stale upsert unless explicit restore
        continue;
      }
      const nextItem = (op.fields.item as Record<string, unknown> | undefined) || op.fields;
      const baseItem = (op.fields.baseItem as Record<string, unknown> | undefined) || null;
      if (idx === -1) {
        list.push(nextItem);
      } else {
        const res = mergeEntityFieldLevel(col, list[idx], nextItem, baseItem, nowIso);
        list[idx] = res.merged;
        conflicts.push(...res.conflicts);
      }
      (state as unknown as Record<string, unknown>)[col] = list;
    }
  }

  state.deletedIds = Array.from(deletedSet).slice(-300);
  return { state, conflicts };
}
