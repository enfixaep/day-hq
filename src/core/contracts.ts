import { HQState } from '../types';

export const STATE_SCHEMA_VERSION = 2;
export const PROTOCOL_VERSION = 2;
export const IDB_SCHEMA_VERSION = 2;
export const PLANNER_TIMEZONE = 'Asia/Qyzylorda';
export const PLANNER_TZ_OFFSET_MINS = 300; // UTC+5, no DST

export type EntityCollectionName =
  | 'tasks'
  | 'customEvents'
  | 'deadlines'
  | 'inbox'
  | 'habits'
  | 'routines'
  | 'memory';

export type OpActionType =
  | 'upsert'
  | 'delete'
  | 'restore'
  | 'habit_log'
  | 'calendar_urls'
  | 'state_snapshot';

export interface RestoredOpIntent {
  opId: string;
  entityId: string;
  deletedEpoch?: number;
}

export interface OpEntry {
  opId: string;
  seq: number;
  connectionId: string;
  baseRevision: number;
  entityType: EntityCollectionName | 'habitLogs' | 'settings' | 'state';
  entityId: string;
  action: OpActionType;
  /** Changed fields or payload snapshot for deterministic replay */
  fields?: Record<string, unknown>;
  /** Explicit restored IDs for delete-override semantics */
  restoredIds?: string[];
  /** Structured restore intents bound to opId + deletion epoch (F3) */
  restoredOps?: RestoredOpIntent[];
  createdAt: string;
}

export interface SyncConflict {
  id: string;
  entityType: EntityCollectionName | 'settings';
  entityId: string;
  entityTitle?: string;
  field: string;
  localValue: unknown;
  remoteValue: unknown;
  localUpdatedAt: string;
  remoteUpdatedAt: string;
  detectedAt: string;
}

export type IcloudSyncState =
  | 'saved_local'
  | 'saved_hq'
  | 'pending_icloud'
  | 'in_calendar'
  | 'failed_icloud';

export interface DiagnosticEvent {
  opId: string;
  code: string;
  durationMs: number;
  queueLen: number;
  oldestAgeMs: number;
  timestamp: string;
}

export interface MigrationMetadata {
  fromVersion: number;
  toVersion: number;
  phase: 'init' | 'copied' | 'verified' | 'switched' | 'rolled_back';
  updatedAt: string;
  checksum?: string;
}

export interface LocalDatabaseRecord {
  schemaVersion: number;
  connectionId: string;
  isDemo: boolean;
  serverRevision: number;
  localSeq: number;
  state: HQState;
  pendingOps: OpEntry[];
  conflicts: SyncConflict[];
  restoredIds: string[];
  restoredOps?: RestoredOpIntent[];
  ackedOpIds?: string[];
  lastSyncedAt: string | null;
  migration?: MigrationMetadata;
}

/**
 * Deterministic, secret-free connection identifier derived solely from endpoint URL.
 * Never includes secretKey or query parameters.
 */
export function computeConnectionId(endpointUrl: string): string {
  const raw = (endpointUrl || '').trim();
  if (!raw) return 'local';
  let normalized = raw;
  try {
    const u = new URL(raw);
    normalized = `${u.origin}${u.pathname}`.toLowerCase().replace(/\/+$/, '');
  } catch {
    normalized = raw.split('?')[0].split('#')[0].toLowerCase().replace(/\/+$/, '');
  }
  let h = 2166136261;
  for (let i = 0; i < normalized.length; i++) {
    h ^= normalized.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `conn-${(h >>> 0).toString(16).padStart(8, '0')}`;
}

export function generateOpId(prefix = 'op'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function isValidHHMM(hhmm?: string | null): boolean {
  if (!hhmm || typeof hhmm !== 'string') return false;
  const m = hhmm.match(/^(\d{2}):(\d{2})$/);
  if (!m) return false;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h >= 0 && h <= 23 && min >= 0 && min <= 59;
}

export function isValidISODate(iso?: string | null): boolean {
  if (!iso || typeof iso !== 'string') return false;
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}
