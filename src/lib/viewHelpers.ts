import { LessonBlock, ScheduledTask, SyncStatus } from '../types';
import { addDaysISO, computeFreeWindowsForDay, formatLocalISO, FreeWindow, timeToMinutes } from './dates';

export interface TimeIntervalResult {
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  durationMins: number;
  wrapsNextDay: boolean;
}

/**
 * Computes exact end time and date for a start time + duration without rounding.
 * Examples:
 * - 2026-12-28, 15:00, 60 -> 2026-12-28 16:00
 * - 2026-12-28, 09:20, 45 -> 2026-12-28 10:05
 * - 2026-12-28, 23:40, 50 -> 2026-12-29 00:30 (wrapsNextDay: true)
 */
export function computeTimeInterval(
  dateIso: string,
  startTime: string,
  durationMins: number
): TimeIntervalResult | null {
  const s = timeToMinutes(startTime);
  if (s === null || s >= 1440) return null;
  if (!Number.isFinite(durationMins) || durationMins <= 0) return null;
  const dur = Math.round(durationMins);
  const rawEnd = s + dur;
  const dayOffset = Math.floor(rawEnd / 1440);
  const endMod = rawEnd % 1440;
  const hh = String(Math.floor(endMod / 60)).padStart(2, '0');
  const mm = String(endMod % 60).padStart(2, '0');
  const sh = String(Math.floor(s / 60)).padStart(2, '0');
  const sm = String(s % 60).padStart(2, '0');
  return {
    startDate: dateIso,
    startTime: `${sh}:${sm}`,
    endDate: dayOffset > 0 ? addDaysISO(dateIso, dayOffset) : dateIso,
    endTime: `${hh}:${mm}`,
    durationMins: dur,
    wrapsNextDay: dayOffset > 0,
  };
}

/**
 * Returns duration in minutes between startTime and endTime.
 * Supports overnight spans like 23:30–00:30 -> 60.
 */
export function computeDurationMinutes(startTime?: string, endTime?: string): number | null {
  const s = timeToMinutes(startTime);
  const e = timeToMinutes(endTime);
  if (s === null || e === null) return null;
  if (e === s) return null;
  return e > s ? e - s : 1440 - s + e;
}

export interface RemainingFreeSummary {
  totalFreeMins: number;
  windows: FreeWindow[];
  periodLabel: string;
  isToday: boolean;
}

/**
 * Summarizes real remaining free time using the project's existing computeFreeWindowsForDay
 * (merging overlapping busy intervals, ignoring past windows for today).
 */
export function computeRemainingFreeSummary(
  dateIso: string,
  calendarEvents: LessonBlock[],
  tasks: ScheduledTask[],
  now: Date = new Date(),
  minWindowMins = 30
): RemainingFreeSummary {
  const todayStr = formatLocalISO(now);
  const isToday = dateIso === todayStr;
  const windows = computeFreeWindowsForDay(dateIso, calendarEvents, tasks, minWindowMins, now);
  const totalFreeMins = windows.reduce((sum, w) => sum + w.durationMins, 0);
  const periodLabel = isToday ? 'до 22:30' : 'за день (08:30–22:30)';
  return { totalFreeMins, windows, periodLabel, isToday };
}

export interface MonthCell {
  iso: string;
  day: number;
  inCurrentMonth: boolean;
}

/**
 * Builds a Monday-first 6x7 (42 cells) month grid, properly handling Dec->Jan and leap years.
 */
export function buildMonthCalendarGrid(year: number, month0: number): MonthCell[] {
  const first = new Date(year, month0, 1);
  const firstDowMon0 = (first.getDay() + 6) % 7; // Mon=0..Sun=6
  const start = new Date(year, month0, 1 - firstDowMon0);
  const cells: MonthCell[] = [];
  for (let i = 0; i < 42; i++) {
    const dt = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    cells.push({
      iso: formatLocalISO(dt),
      day: dt.getDate(),
      inCurrentMonth: dt.getFullYear() === year && dt.getMonth() === month0,
    });
  }
  return cells;
}

export function shiftYearMonth(
  year: number,
  month0: number,
  deltaMonths: number
): { year: number; month0: number } {
  const dt = new Date(year, month0 + deltaMonths, 1);
  return { year: dt.getFullYear(), month0: dt.getMonth() };
}

const RU_MONTHS_NOM = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
];

export function formatMonthTitleRu(year: number, month0: number): string {
  return `${RU_MONTHS_NOM[month0] || ''} ${year}`;
}

/**
 * Returns 7 ISO dates (Mon..Sun) containing `anchorIso`.
 */
export function getWeekDatesStartingMonday(anchorIso: string): string[] {
  const [y, m, d] = anchorIso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  const monOffset = (dt.getDay() + 6) % 7;
  const out: string[] = [];
  for (let i = 0; i < 7; i++) {
    out.push(addDaysISO(anchorIso, i - monOffset));
  }
  return out;
}

export interface TimedItem {
  id: string;
  startMins: number;
  endMins: number;
}

export interface OverlapPlacement {
  colIndex: number;
  colCount: number;
}

/**
 * Assigns side-by-side columns for overlapping calendar blocks inside a day column.
 */
export function computeOverlapColumns(items: TimedItem[]): Record<string, OverlapPlacement> {
  const sorted = [...items].sort((a, b) =>
    a.startMins !== b.startMins ? a.startMins - b.startMins : b.endMins - a.endMins
  );
  const result: Record<string, OverlapPlacement> = {};
  let group: TimedItem[] = [];
  let groupEnd = -1;

  const flushGroup = () => {
    if (group.length === 0) return;
    const colEnds: number[] = [];
    const assigned: Record<string, number> = {};
    for (const it of group) {
      let col = colEnds.findIndex((end) => end <= it.startMins);
      if (col === -1) {
        col = colEnds.length;
        colEnds.push(it.endMins);
      } else {
        colEnds[col] = it.endMins;
      }
      assigned[it.id] = col;
    }
    const total = Math.max(1, colEnds.length);
    for (const it of group) {
      result[it.id] = { colIndex: assigned[it.id], colCount: total };
    }
    group = [];
    groupEnd = -1;
  };

  for (const it of sorted) {
    if (group.length > 0 && it.startMins >= groupEnd) {
      flushGroup();
    }
    group.push(it);
    groupEnd = Math.max(groupEnd, it.endMins);
  }
  flushGroup();
  return result;
}

export type DataHealthCode =
  | 'storage_error'
  | 'conflict'
  | 'icloud_error'
  | 'pending_sync'
  | 'syncing'
  | 'offline'
  | 'local_only'
  | 'synced';

export interface DataHealthInput {
  hasCloudConfig: boolean;
  syncStatus: SyncStatus;
  pendingOpsCount: number;
  storageError: string | null;
  conflictsCount: number;
  deadLetterCount: number;
}

export interface DataHealthDisplay {
  code: DataHealthCode;
  label: string;
  tone: 'ok' | 'info' | 'warn' | 'err' | 'muted';
  isCritical: boolean;
}

/**
 * Computes honest system status label without ever reporting "Синхронизировано"
 * when unconfirmed local changes, conflicts, iCloud failures, or save errors exist.
 */
export function deriveDataHealthStatus(input: DataHealthInput): DataHealthDisplay {
  if (input.storageError) {
    return { code: 'storage_error', label: 'Ошибка сохранения', tone: 'err', isCritical: true };
  }
  if (input.conflictsCount > 0) {
    return {
      code: 'conflict',
      label: input.conflictsCount === 1 ? 'Конфликт версий' : `Конфликты (${input.conflictsCount})`,
      tone: 'err',
      isCritical: true,
    };
  }
  if (input.deadLetterCount > 0) {
    return {
      code: 'icloud_error',
      label: `Ошибка iCloud (${input.deadLetterCount})`,
      tone: 'err',
      isCritical: true,
    };
  }
  if (!input.hasCloudConfig) {
    return { code: 'local_only', label: 'Сохранено на устройстве', tone: 'muted', isCritical: false };
  }
  if (input.syncStatus === 'syncing') {
    return { code: 'syncing', label: 'Синхронизация…', tone: 'info', isCritical: false };
  }
  if (input.syncStatus === 'offline') {
    return {
      code: 'offline',
      label: input.pendingOpsCount > 0 ? `Офлайн · ждёт ${input.pendingOpsCount}` : 'Нет сети',
      tone: 'warn',
      isCritical: false,
    };
  }
  if (input.syncStatus === 'error') {
    return { code: 'icloud_error', label: 'Ошибка синхронизации', tone: 'err', isCritical: true };
  }
  if (input.pendingOpsCount > 0) {
    return {
      code: 'pending_sync',
      label: `Ожидает отправки (${input.pendingOpsCount})`,
      tone: 'warn',
      isCritical: false,
    };
  }
  return { code: 'synced', label: 'Синхронизировано', tone: 'ok', isCritical: false };
}

export type MappedHotkey =
  | 'command_palette'
  | 'tab_today'
  | 'tab_schedule'
  | 'tab_deadlines'
  | 'tab_inbox'
  | 'sync'
  | 'quick_capture'
  | 'help'
  | null;

/**
 * Layout-independent RU/EN keyboard shortcut mapper respecting IME composition,
 * text editing fields, contentEditable, and native browser shortcuts (Ctrl+Z etc.).
 */
export function mapHotkeyFromEvent(e: {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  target?: EventTarget | null;
}): MappedHotkey {
  if (e.isComposing) return null;
  const k = (e.key || '').toLowerCase();
  const code = e.code || '';

  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    if (k === 'k' || k === 'л' || code === 'KeyK') return 'command_palette';
    return null;
  }

  const target = e.target as HTMLElement | null;
  const tag = target?.tagName?.toLowerCase();
  if (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    target?.isContentEditable
  ) {
    return null;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return null;

  if (e.key === '/') return 'command_palette';
  if (e.key === '?' || (e.shiftKey && (code === 'Slash' || e.key === ','))) return 'help';
  if (e.key === '1') return 'tab_today';
  if (e.key === '2') return 'tab_schedule';
  if (e.key === '3') return 'tab_deadlines';
  if (e.key === '4') return 'tab_inbox';
  if (k === 'r' || k === 'к' || code === 'KeyR') return 'sync';
  if (k === 'n' || k === 'т' || code === 'KeyN') return 'quick_capture';
  return null;
}

export function formatRussianDateLong(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  const wd = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'][dt.getDay()];
  const mg = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'][dt.getMonth()];
  return `${wd}, ${dt.getDate()} ${mg}`;
}

export function formatShortDateRu(iso: string): string {
  const [, m, d] = iso.split('-').map(Number);
  const ms = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'][(m || 1) - 1];
  return `${d} ${ms}`;
}

export function isValidTaskTimePair(start?: string, end?: string): boolean {
  const dur = computeDurationMinutes(start, end);
  return dur !== null && dur >= 5 && dur <= 1439;
}
