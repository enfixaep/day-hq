import { LessonBlock, ScheduledTask, SyncStatus, TaskTag } from '../types';
import { addDaysISO, computeFreeWindowsForDay, formatLocalISO, FreeWindow, timeToMinutes } from './dates';
import { parseNaturalRussianTask } from './nlp';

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

/**
 * Russian pluralization helper: (1, 'задача', 'задачи', 'задач') -> 'задача'
 */
export function pluralizeRu(count: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.trunc(count));
  const mod100 = abs % 100;
  if (mod100 >= 11 && mod100 <= 14) return many;
  const mod10 = abs % 10;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

export function formatTasksCountRu(count: number): string {
  return `${count} ${pluralizeRu(count, 'задача', 'задачи', 'задач')}`;
}

export interface QuickCaptureDraftLike {
  text: string;
  autoPlace: boolean;
  tag: TaskTag;
  tagOverridden?: boolean;
  overrideDate: string | null;
  overrideStartTime: string | null;
  overrideDurationMins: number | null;
}

export interface ResolvedQuickCaptureIntent {
  trimmedText: string;
  mode: 'plan' | 'inbox';
  hasExplicitOverrides: boolean;
  hasExplicitDate: boolean;
  title: string;
  tag: TaskTag;
  effectiveDate: string;
  effectiveStart: string | null;
  effectiveDurationMins: number;
  intervalPreview: TimeIntervalResult | null;
  needsManualTime: boolean;
}

/**
 * Single source of truth for Quick Capture preview AND submission.
 * Explicit user overrides (including explicitly choosing "Сегодня" or a manual tag) ALWAYS win over NLP tokens.
 */
export function resolveQuickCaptureIntent(
  draft: QuickCaptureDraftLike,
  defaultDate?: string,
  now: Date = new Date()
): ResolvedQuickCaptureIntent {
  const trimmedText = draft.text.trim();
  const mode: 'plan' | 'inbox' = draft.autoPlace ? 'plan' : 'inbox';
  const todayStr = formatLocalISO(now);
  const baseDate = defaultDate || todayStr;

  let parsed: ReturnType<typeof parseNaturalRussianTask> | null = null;
  if (trimmedText) {
    try {
      parsed = parseNaturalRussianTask(trimmedText, now.toISOString(), draft.tag);
    } catch {
      parsed = null;
    }
  }

  const hasExplicitOverrides = Boolean(
    draft.overrideDate !== null ||
      draft.overrideStartTime !== null ||
      draft.overrideDurationMins !== null ||
      draft.tagOverridden
  );
  const hasExplicitDate = draft.overrideDate !== null || Boolean(parsed?.date);

  const effectiveDate = draft.overrideDate ?? parsed?.date ?? baseDate;
  const effectiveStart = draft.overrideStartTime ?? parsed?.startTime ?? null;
  const parsedDur =
    parsed?.startTime && parsed?.endTime
      ? computeDurationMinutes(parsed.startTime, parsed.endTime)
      : null;
  const effectiveDurationMins = draft.overrideDurationMins ?? parsedDur ?? 60;

  const intervalPreview = effectiveStart
    ? computeTimeInterval(effectiveDate, effectiveStart, effectiveDurationMins)
    : null;

  const title =
    mode === 'plan' ? (parsed?.title?.trim() || trimmedText) : trimmedText;
  const tag: TaskTag = draft.tagOverridden ? draft.tag : parsed?.tag || draft.tag;
  const needsManualTime = Boolean(
    mode === 'plan' && parsed?.needsTimeClarification && !draft.overrideStartTime
  );

  return {
    trimmedText,
    mode,
    hasExplicitOverrides,
    hasExplicitDate,
    title,
    tag,
    effectiveDate,
    effectiveStart,
    effectiveDurationMins,
    intervalPreview,
    needsManualTime,
  };
}

export interface ScheduleSlice {
  id: string;
  kind: 'event' | 'task';
  title: string;
  relStartMins: number;
  relEndMins: number;
  displayStartTime: string;
  displayEndTime: string;
  isCarryOver: boolean;
  tag?: TaskTag;
  event?: LessonBlock;
  task?: ScheduledTask;
}

export interface DayScheduleSlices {
  allOpenEventSlices: ScheduleSlice[];
  allOpenTaskSlices: ScheduleSlice[];
  doneTasks: ScheduledTask[];
  unscheduledOpenTasks: ScheduledTask[];
  activeSlice: ScheduleSlice | null;
  activeRemainingMins: number;
  activeElapsedMins: number;
  activeTotalMins: number;
  nextSlice: ScheduleSlice | null;
  earlierOpenTasks: ScheduleSlice[];
  earlierEvents: ScheduleSlice[];
  upcomingSlices: ScheduleSlice[];
  hasAnyOnDay: boolean;
}

/**
 * Returns the actual end ISO date of a task (task.date + 1 day if overnight e < s && e > 0).
 */
export function getActualTaskEndDate(task: ScheduledTask): string {
  const s = timeToMinutes(task.startTime);
  const e = timeToMinutes(task.endTime);
  if (s !== null && e !== null && e < s && e > 0) {
    return addDaysISO(task.date, 1);
  }
  return task.date;
}

/**
 * A task is overdue only if its REAL end date is strictly before today.
 * Tasks starting yesterday and ending today (e.g. 23:40–00:25) stay active until 00:25
 * and then appear in "Ранее" on today — never duplicated in "Просроченные".
 */
export function isTaskOverdue(task: ScheduledTask, todayIso: string): boolean {
  if (task.done) return false;
  return getActualTaskEndDate(task) < todayIso;
}

/**
 * Resolves events and tasks relative to `selectedDate` 00:00, cleanly handling:
 * - Unsplit overnight tasks/events (e.g. 2027-01-01 23:40–00:25) on both start day and next day
 * - Split .ics continuation segments (endTime='24:00' + next day startTime='00:00', isContinuation=true)
 * - Strict half-open active interval [relStartMins, relEndMins)
 * - Separation into active / earlier ("Ранее") / upcoming ("Далее")
 */
export function resolveDayScheduleSlices(
  selectedDate: string,
  calendarEvents: LessonBlock[],
  tasks: ScheduledTask[],
  isToday: boolean,
  nowMins: number
): DayScheduleSlices {
  const prevDate = addDaysISO(selectedDate, -1);
  const nextDate = addDaysISO(selectedDate, 1);

  const eventSlices: ScheduleSlice[] = [];
  const taskSlices: ScheduleSlice[] = [];
  const doneTasks: ScheduledTask[] = [];
  const unscheduledOpenTasks: ScheduledTask[] = [];

  // Events on selectedDate
  for (const ev of calendarEvents) {
    if (ev.date !== selectedDate) continue;
    const s = timeToMinutes(ev.startTime);
    const e = timeToMinutes(ev.endTime);
    if (s === null || e === null) continue;

    if (ev.isContinuation && ev.startTime === '00:00') {
      const parent = calendarEvents.find(
        (p) =>
          p.date === prevDate &&
          !p.isContinuation &&
          p.endTime === '24:00' &&
          p.title === ev.title
      );
      const pStart = parent ? timeToMinutes(parent.startTime) : null;
      const relStart = pStart !== null ? pStart - 1440 : 0;
      const relEnd = e;
      if (relEnd > relStart) {
        eventSlices.push({
          id: ev.id,
          kind: 'event',
          title: ev.title,
          relStartMins: relStart,
          relEndMins: relEnd,
          displayStartTime: parent ? parent.startTime : ev.startTime,
          displayEndTime: ev.endTime,
          isCarryOver: Boolean(parent),
          event: ev,
        });
      }
      continue;
    }

    if (ev.endTime === '24:00') {
      const cont = calendarEvents.find(
        (c) =>
          c.date === nextDate &&
          c.isContinuation &&
          c.startTime === '00:00' &&
          c.title === ev.title
      );
      const contEnd = cont ? timeToMinutes(cont.endTime) : null;
      const relEnd = contEnd !== null ? 1440 + contEnd : 1440;
      if (relEnd > s) {
        eventSlices.push({
          id: ev.id,
          kind: 'event',
          title: ev.title,
          relStartMins: s,
          relEndMins: relEnd,
          displayStartTime: ev.startTime,
          displayEndTime: cont ? cont.endTime : '00:00',
          isCarryOver: false,
          event: ev,
        });
      }
      continue;
    }

    const relEnd = e < s ? 1440 + e : e;
    if (relEnd > s) {
      eventSlices.push({
        id: ev.id,
        kind: 'event',
        title: ev.title,
        relStartMins: s,
        relEndMins: relEnd,
        displayStartTime: ev.startTime,
        displayEndTime: ev.endTime,
        isCarryOver: false,
        event: ev,
      });
    }
  }

  // Carry-over unsplit overnight events from prevDate
  for (const ev of calendarEvents) {
    if (ev.date !== prevDate || ev.isContinuation || ev.endTime === '24:00') continue;
    const s = timeToMinutes(ev.startTime);
    const e = timeToMinutes(ev.endTime);
    if (s !== null && e !== null && e < s && e > 0) {
      eventSlices.push({
        id: ev.id,
        kind: 'event',
        title: ev.title,
        relStartMins: s - 1440,
        relEndMins: e,
        displayStartTime: ev.startTime,
        displayEndTime: ev.endTime,
        isCarryOver: true,
        event: ev,
      });
    }
  }

  // Tasks on selectedDate
  for (const t of tasks) {
    if (t.date !== selectedDate) continue;
    if (t.done) {
      doneTasks.push(t);
      continue;
    }
    if (!t.startTime) {
      unscheduledOpenTasks.push(t);
      continue;
    }
    const s = timeToMinutes(t.startTime);
    if (s === null) {
      unscheduledOpenTasks.push(t);
      continue;
    }
    const e = timeToMinutes(t.endTime);
    const relEnd = e !== null ? (e < s ? 1440 + e : e) : s + 60;
    if (relEnd > s) {
      taskSlices.push({
        id: t.id,
        kind: 'task',
        title: t.title,
        relStartMins: s,
        relEndMins: relEnd,
        displayStartTime: t.startTime,
        displayEndTime: t.endTime || '',
        isCarryOver: false,
        tag: t.tag,
        task: t,
      });
    }
  }

  // Carry-over open overnight tasks from prevDate (e.g. 2027-01-01 23:40–00:25 on 2027-01-02)
  for (const t of tasks) {
    if (t.date !== prevDate || t.done || !t.startTime || !t.endTime) continue;
    const s = timeToMinutes(t.startTime);
    const e = timeToMinutes(t.endTime);
    if (s !== null && e !== null && e < s && e > 0) {
      taskSlices.push({
        id: t.id,
        kind: 'task',
        title: t.title,
        relStartMins: s - 1440,
        relEndMins: e,
        displayStartTime: t.startTime,
        displayEndTime: t.endTime,
        isCarryOver: true,
        tag: t.tag,
        task: t,
      });
    }
  }

  eventSlices.sort((a, b) => a.relStartMins - b.relStartMins);
  taskSlices.sort((a, b) => a.relStartMins - b.relStartMins);
  const combined = [...eventSlices, ...taskSlices].sort((a, b) => a.relStartMins - b.relStartMins);

  let activeSlice: ScheduleSlice | null = null;
  let nextSlice: ScheduleSlice | null = null;
  let earlierOpenTasks: ScheduleSlice[] = [];
  let earlierEvents: ScheduleSlice[] = [];
  let upcomingSlices: ScheduleSlice[] = [];

  if (isToday) {
    activeSlice =
      combined.find((sl) => nowMins >= sl.relStartMins && nowMins < sl.relEndMins) || null;
    nextSlice =
      combined.find((sl) => sl.relStartMins > nowMins && sl.id !== activeSlice?.id) || null;
    earlierOpenTasks = taskSlices.filter((sl) => sl.relEndMins <= nowMins);
    earlierEvents = eventSlices.filter((sl) => sl.relEndMins <= nowMins);
    upcomingSlices = combined.filter(
      (sl) => sl.relStartMins > nowMins && sl.id !== activeSlice?.id
    );
  } else {
    nextSlice = combined[0] || null;
    upcomingSlices = combined;
  }

  const activeRemainingMins = activeSlice ? Math.max(0, activeSlice.relEndMins - nowMins) : 0;
  const activeElapsedMins = activeSlice ? Math.max(0, nowMins - activeSlice.relStartMins) : 0;
  const activeTotalMins = activeSlice
    ? Math.max(1, activeSlice.relEndMins - activeSlice.relStartMins)
    : 1;

  const hasAnyOnDay =
    eventSlices.length > 0 ||
    taskSlices.length > 0 ||
    doneTasks.length > 0 ||
    unscheduledOpenTasks.length > 0;

  return {
    allOpenEventSlices: eventSlices,
    allOpenTaskSlices: taskSlices,
    doneTasks,
    unscheduledOpenTasks,
    activeSlice,
    activeRemainingMins,
    activeElapsedMins,
    activeTotalMins,
    nextSlice,
    earlierOpenTasks,
    earlierEvents,
    upcomingSlices,
    hasAnyOnDay,
  };
}

export interface DayOverloadSummary {
  availableMins: number;
  remainingTaskMins: number;
  overloadMins: number;
  overflowTaskIds: string[];
}

/**
 * Overnight-aware waking-hours (08:30–22:30) overload check.
 * Explicit night tasks outside 08:30–22:30 (e.g. 23:40–00:25) have 0 waking-window demand
 * and do NOT trigger a false overload warning.
 */
export function computeDayOverloadSummary(
  dateIso: string,
  calendarEvents: LessonBlock[],
  tasks: ScheduledTask[],
  now: Date = new Date()
): DayOverloadSummary {
  const DAY_START = 8 * 60 + 30;
  const DAY_END = 22 * 60 + 30;
  const CAL_BUFFER = 25;

  const isToday = dateIso === formatLocalISO(now);
  const currentMins = isToday ? now.getHours() * 60 + now.getMinutes() : 0;
  let effectiveStart = DAY_START;
  if (isToday && currentMins + 15 > effectiveStart) {
    effectiveStart = Math.ceil((currentMins + 15) / 15) * 15;
  }

  let availableMins = 0;
  if (effectiveStart < DAY_END) {
    const blocked: Array<[number, number]> = [];
    for (const ev of calendarEvents) {
      if (ev.date !== dateIso) continue;
      const s = timeToMinutes(ev.startTime);
      const e = timeToMinutes(ev.endTime);
      if (s !== null && e !== null) {
        if (e === s) continue;
        const effEnd = e < s ? 1440 : e;
        const bs = Math.max(effectiveStart, s - CAL_BUFFER);
        const be = Math.min(DAY_END, effEnd + CAL_BUFFER);
        if (be > bs) blocked.push([bs, be]);
      }
    }
    blocked.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const iv of blocked) {
      if (!merged.length || iv[0] > merged[merged.length - 1][1]) {
        merged.push([...iv]);
      } else {
        merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], iv[1]);
      }
    }
    let blockedTotal = 0;
    for (const [s, e] of merged) blockedTotal += e - s;
    availableMins = Math.max(0, DAY_END - effectiveStart - blockedTotal);
  }

  const openTasks = tasks.filter((t) => t.date === dateIso && !t.done);
  const taskDurs: Array<{ task: ScheduledTask; dur: number; sortStart: number }> = [];
  for (const t of openTasks) {
    if (!t.startTime) {
      taskDurs.push({ task: t, dur: 60, sortStart: 1400 });
      continue;
    }
    const s = timeToMinutes(t.startTime);
    const e = timeToMinutes(t.endTime);
    if (s === null) {
      taskDurs.push({ task: t, dur: 60, sortStart: 1400 });
      continue;
    }
    const relEnd = e !== null ? (e < s ? 1440 + e : e) : s + 60;
    if (isToday && relEnd <= currentMins) continue;
    const winStart = Math.max(DAY_START, isToday ? currentMins : DAY_START, s);
    const winEnd = Math.min(DAY_END, relEnd);
    const wakingDur = Math.max(0, winEnd - winStart);
    if (wakingDur > 0) {
      taskDurs.push({ task: t, dur: wakingDur, sortStart: s });
    }
  }

  const remainingTaskMins = taskDurs.reduce((acc, item) => acc + item.dur, 0);
  const overloadMins = Math.max(0, remainingTaskMins - availableMins);

  const overflowTaskIds: string[] = [];
  if (overloadMins >= 30 && taskDurs.length > 0) {
    const candidates = [...taskDurs].sort((a, b) => {
      const starA = a.task.starred ? 1 : 0;
      const starB = b.task.starred ? 1 : 0;
      if (starA !== starB) return starA - starB;
      return b.sortStart - a.sortStart;
    });
    let deferred = 0;
    for (const c of candidates) {
      if (remainingTaskMins - deferred <= availableMins) break;
      overflowTaskIds.push(c.task.id);
      deferred += c.dur;
    }
  }

  return {
    availableMins,
    remainingTaskMins,
    overloadMins,
    overflowTaskIds,
  };
}
