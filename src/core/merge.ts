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
    calendarUrlsUpdatedAt: s.calendarUrlsUpdatedAt,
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
    if (op.action === 'state_snapshot' && op.fields && op.fields.snapshot) {
      // Legacy dirty snapshot fallback: merge tasks/events/deadlines/inbox/habits/routines/memory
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
      continue;
    }

    if (op.entityType === 'habitLogs' && op.action === 'habit_log' && op.fields) {
      const dateIso = String(op.fields.date || '');
      const habitId = String(op.fields.habitId || op.entityId || '');
      const done = Boolean(op.fields.done);
      if (dateIso && habitId) {
        const cur = Array.isArray(state.habitLogs[dateIso]) ? [...state.habitLogs[dateIso]] : [];
        const has = cur.includes(habitId);
        if (done && !has) cur.push(habitId);
        if (!done && has) cur.splice(cur.indexOf(habitId), 1);
        state.habitLogs = { ...state.habitLogs, [dateIso]: cur };
        state.habitLogsUpdatedAt = {
          ...(state.habitLogsUpdatedAt || {}),
          [dateIso]: op.createdAt,
          [`${dateIso}|${habitId}`]: op.createdAt,
        };
      }
      continue;
    }

    if (op.entityType === 'settings' && op.action === 'calendar_urls' && op.fields) {
      if (typeof op.fields.icsUrl === 'string') state.icsUrl = op.fields.icsUrl;
      if (typeof op.fields.extraIcsUrl === 'string') state.extraIcsUrl = op.fields.extraIcsUrl;
      state.calendarUrlsUpdatedAt = op.createdAt;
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
      if (deletedSet.has(op.entityId) && !(op.restoredIds || []).includes(op.entityId)) {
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
