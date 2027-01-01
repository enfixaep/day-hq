import { describe, expect, it } from 'vitest';
import {
  buildMonthCalendarGrid,
  computeDurationMinutes,
  computeOverlapColumns,
  computeRemainingFreeSummary,
  computeTimeInterval,
  deriveDataHealthStatus,
  formatMonthTitleRu,
  getWeekDatesStartingMonday,
  mapHotkeyFromEvent,
  shiftYearMonth,
} from '../viewHelpers';

describe('B.1 viewHelpers — time math, calendar grid, overlap, health, hotkeys', () => {
  it('computes exact end time without rounding, including overnight wrap', () => {
    expect(computeTimeInterval('2026-12-28', '15:00', 60)).toEqual({
      startDate: '2026-12-28',
      startTime: '15:00',
      endDate: '2026-12-28',
      endTime: '16:00',
      durationMins: 60,
      wrapsNextDay: false,
    });
    expect(computeTimeInterval('2026-12-28', '09:20', 45)).toEqual({
      startDate: '2026-12-28',
      startTime: '09:20',
      endDate: '2026-12-28',
      endTime: '10:05',
      durationMins: 45,
      wrapsNextDay: false,
    });
    expect(computeTimeInterval('2026-12-28', '23:40', 50)).toEqual({
      startDate: '2026-12-28',
      startTime: '23:40',
      endDate: '2026-12-29',
      endTime: '00:30',
      durationMins: 50,
      wrapsNextDay: true,
    });
    expect(computeTimeInterval('2026-12-28', 'bad', 60)).toBeNull();
    expect(computeTimeInterval('2026-12-28', '10:00', 0)).toBeNull();
  });

  it('computes duration for regular and overnight spans', () => {
    expect(computeDurationMinutes('10:00', '11:30')).toBe(90);
    expect(computeDurationMinutes('23:30', '00:30')).toBe(60);
    expect(computeDurationMinutes('10:00', '10:00')).toBeNull();
    expect(computeDurationMinutes(undefined, '10:00')).toBeNull();
  });

  it('summarizes remaining free time merging overlapping busy events', () => {
    const now = new Date('2026-12-28T10:48:00');
    const events = [
      { id: 'e1', title: 'Пара', date: '2026-12-28', startTime: '10:00', endTime: '12:00', source: 'icloud' as const },
      { id: 'e2', title: 'Накладка', date: '2026-12-28', startTime: '11:00', endTime: '13:00', source: 'gcal' as const },
    ];
    const tasks = [
      {
        id: 't1',
        title: 'Скетч',
        tag: 'Учёба' as const,
        date: '2026-12-28',
        startTime: '15:00',
        endTime: '16:00',
        done: false,
        subtasks: [],
        createdAt: '2026-12-28T06:00:00Z',
        updatedAt: '2026-12-28T06:00:00Z',
      },
    ];
    const summary = computeRemainingFreeSummary('2026-12-28', events, tasks, now, 30);
    // computeFreeWindowsForDay adds a 15-min buffer around busy intervals:
    // 13:15–14:45 (90m) + 16:15–22:30 (375m) = 465m
    expect(summary.totalFreeMins).toBe(465);
    expect(summary.periodLabel).toBe('до 22:30');
    expect(summary.isToday).toBe(true);
  });

  it('builds Monday-first month grid with Dec->Jan rollover and leap Feb 29', () => {
    const decNext = shiftYearMonth(2026, 11, 1);
    expect(decNext).toEqual({ year: 2027, month0: 0 });
    expect(formatMonthTitleRu(decNext.year, decNext.month0)).toBe('Январь 2027');

    const janPrev = shiftYearMonth(2027, 0, -1);
    expect(janPrev).toEqual({ year: 2026, month0: 11 });

    const feb2028 = buildMonthCalendarGrid(2028, 1);
    expect(feb2028).toHaveLength(42);
    expect(feb2028.some((c) => c.iso === '2028-02-29' && c.inCurrentMonth)).toBe(true);
    expect(feb2028[0].iso).toBe('2028-01-31'); // Monday before Feb 1 2028 (Tuesday)

    const week = getWeekDatesStartingMonday('2027-01-01');
    expect(week[0]).toBe('2026-12-28');
    expect(week[6]).toBe('2027-01-03');
  });

  it('assigns non-overlapping side-by-side columns for overlapping calendar items', () => {
    const placements = computeOverlapColumns([
      { id: 'a', startMins: 600, endMins: 690 },
      { id: 'b', startMins: 630, endMins: 720 },
      { id: 'c', startMins: 780, endMins: 840 },
    ]);
    expect(placements.a.colCount).toBe(2);
    expect(placements.b.colCount).toBe(2);
    expect(placements.a.colIndex).not.toBe(placements.b.colIndex);
    expect(placements.c).toEqual({ colIndex: 0, colCount: 1 });
  });

  it('never reports "Синхронизировано" when pending, error, conflict, storage error, or local-only', () => {
    expect(
      deriveDataHealthStatus({
        hasCloudConfig: true,
        syncStatus: 'synced',
        pendingOpsCount: 0,
        storageError: null,
        conflictsCount: 0,
        deadLetterCount: 0,
      }).label
    ).toBe('Синхронизировано');

    expect(
      deriveDataHealthStatus({
        hasCloudConfig: true,
        syncStatus: 'synced',
        pendingOpsCount: 2,
        storageError: null,
        conflictsCount: 0,
        deadLetterCount: 0,
      }).label
    ).not.toBe('Синхронизировано');

    expect(
      deriveDataHealthStatus({
        hasCloudConfig: true,
        syncStatus: 'synced',
        pendingOpsCount: 0,
        storageError: 'QuotaExceededError',
        conflictsCount: 0,
        deadLetterCount: 0,
      }).code
    ).toBe('storage_error');

    expect(
      deriveDataHealthStatus({
        hasCloudConfig: true,
        syncStatus: 'synced',
        pendingOpsCount: 0,
        storageError: null,
        conflictsCount: 1,
        deadLetterCount: 0,
      }).code
    ).toBe('conflict');

    expect(
      deriveDataHealthStatus({
        hasCloudConfig: true,
        syncStatus: 'synced',
        pendingOpsCount: 0,
        storageError: null,
        conflictsCount: 0,
        deadLetterCount: 3,
      }).code
    ).toBe('icloud_error');

    expect(
      deriveDataHealthStatus({
        hasCloudConfig: false,
        syncStatus: 'local',
        pendingOpsCount: 0,
        storageError: null,
        conflictsCount: 0,
        deadLetterCount: 0,
      }).code
    ).toBe('local_only');
  });

  it('maps hotkeys across RU/EN layouts while ignoring IME, inputs, and Ctrl+Z', () => {
    expect(mapHotkeyFromEvent({ key: 'л', ctrlKey: true })).toBe('command_palette');
    expect(mapHotkeyFromEvent({ key: 'k', metaKey: true })).toBe('command_palette');
    expect(mapHotkeyFromEvent({ key: 'т' })).toBe('quick_capture');
    expect(mapHotkeyFromEvent({ key: 'n' })).toBe('quick_capture');
    expect(mapHotkeyFromEvent({ key: 'к' })).toBe('sync');
    expect(mapHotkeyFromEvent({ key: '?' })).toBe('help');
    expect(mapHotkeyFromEvent({ key: 'z', ctrlKey: true })).toBeNull();
    expect(mapHotkeyFromEvent({ key: 'n', isComposing: true })).toBeNull();
    expect(
      mapHotkeyFromEvent({ key: 'n', target: { tagName: 'INPUT' } as unknown as EventTarget })
    ).toBeNull();
    expect(
      mapHotkeyFromEvent({ key: '1', target: { tagName: 'TEXTAREA' } as unknown as EventTarget })
    ).toBeNull();
  });
});
