import { describe, expect, it } from 'vitest';
import {
  computeDayRealism,
  computeFreeWindowsForDay,
  findSmartSlotForDay,
  timeToMinutes,
} from '../dates';
import { parseICSLessons } from '../ics';
import { detectRussianTag, parseNaturalRussianTask } from '../nlp';

describe('Cycle 5 — Core Parity (dates, ics, nlp)', () => {
  describe('timeToMinutes strict HH:MM bounds (B13)', () => {
    it('accepts valid 00:00–23:59 and 24:00', () => {
      expect(timeToMinutes('00:00')).toBe(0);
      expect(timeToMinutes('08:30')).toBe(510);
      expect(timeToMinutes('9:05')).toBe(545);
      expect(timeToMinutes('23:59')).toBe(1439);
      expect(timeToMinutes('24:00')).toBe(1440);
    });

    it('returns null for out-of-range and malformed time strings', () => {
      expect(timeToMinutes('24:01')).toBeNull();
      expect(timeToMinutes('25:00')).toBeNull();
      expect(timeToMinutes('10:75')).toBeNull();
      expect(timeToMinutes('99:99')).toBeNull();
      expect(timeToMinutes('--:--')).toBeNull();
      expect(timeToMinutes('abc')).toBeNull();
      expect(timeToMinutes('')).toBeNull();
      expect(timeToMinutes(undefined)).toBeNull();
    });

    it('ignores out-of-range 25:00 events in findSmartSlotForDay (matches Python)', () => {
      const day = '2030-06-15';
      const lessons = [
        { id: 'bad', title: 'Bad', date: day, startTime: '08:30', endTime: '25:00' },
      ];
      const slot = findSmartSlotForDay(day, lessons, [], 60, new Date(2026, 11, 29, 8, 0, 0));
      expect(slot).toEqual({ startTime: '08:30', endTime: '09:30' });
    });
  });

  describe('inverted overnight (e < s) and zero-duration (e === s) parity (B12)', () => {
    it('computeFreeWindowsForDay blocks inverted overnight calendar events to DAY_END (matching findSmartSlotForDay)', () => {
      const day = '2030-06-15';
      const lessons = [
        { id: 'l1', title: 'Day', date: day, startTime: '08:00', endTime: '20:35' },
        { id: 'l2', title: 'Night', date: day, startTime: '21:30', endTime: '01:00' },
      ];
      const now = new Date(2026, 11, 29, 8, 0, 0);
      expect(findSmartSlotForDay(day, lessons, [], 60, now)).toBeNull();
      expect(computeFreeWindowsForDay(day, lessons, [], 60, now)).toEqual([]);
    });

    it('computeFreeWindowsForDay blocks inverted overnight open tasks and skips 0-min milestones', () => {
      const day = '2030-06-15';
      const now = new Date(2026, 11, 29, 8, 0, 0);
      const lessons = [
        { id: 'm1', title: 'Milestone', date: day, startTime: '12:00', endTime: '12:00' },
      ];
      const tasks = [
        {
          id: 't-night',
          title: 'Late Shift',
          tag: 'Учёба' as const,
          date: day,
          startTime: '21:00',
          endTime: '01:00',
          done: false,
          subtasks: [],
          createdAt: '2030-06-14T00:00:00Z',
        },
        {
          id: 't-zero',
          title: 'Zero Task',
          tag: 'Учёба' as const,
          date: day,
          startTime: '14:00',
          endTime: '14:00',
          done: false,
          subtasks: [],
          createdAt: '2030-06-14T00:00:00Z',
        },
      ];
      const windows = computeFreeWindowsForDay(day, lessons, tasks, 60, now);
      expect(windows).toEqual([{ startTime: '08:30', endTime: '21:00', durationMins: 750 }]);
    });

    it('computeDayRealism accounts for inverted overnight calendar events and skips 0-min milestones', () => {
      const day = '2030-06-15';
      const now = new Date(2026, 11, 29, 8, 0, 0);
      // Waking day 08:30-22:30 = 840 mins.
      // Event 21:30-01:00 with 25m buffer blocks 21:05-22:30 = 85 mins -> available = 755 mins.
      // 0-min milestone 10:00-10:00 must be skipped (0 mins blocked).
      const events = [
        { id: 'm1', title: 'Milestone', date: day, startTime: '10:00', endTime: '10:00' },
        { id: 'n1', title: 'Night', date: day, startTime: '21:30', endTime: '01:00' },
      ];
      const report = computeDayRealism(day, events, [], now);
      expect(report.availableMins).toBe(755);
    });
  });

  describe('ICS EXDATE;VALUE=DATE TZ-shift fix (B17) & DST fall-back (B14)', () => {
    it('does not shift EXDATE;VALUE=DATE with positive-offset TZID to previous day', () => {
      const ics = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:tokyo-exdate',
        'SUMMARY:Tokyo Class',
        'DTSTART;TZID=Asia/Tokyo:20300101T100000',
        'DTEND;TZID=Asia/Tokyo:20300101T110000',
        'RRULE:FREQ=DAILY;COUNT=3',
        'EXDATE;TZID=Asia/Tokyo;VALUE=DATE:20300102',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');

      const res = parseICSLessons(ics, '2030-01-01', 5);
      expect(res.map((x) => x.date)).toEqual(['2030-01-01', '2030-01-03']);
      expect(res.map((x) => [x.startTime, x.endTime])).toEqual([
        ['06:00', '07:00'],
        ['06:00', '07:00'],
      ]);
    });

    it('handles date-only EXDATE (YYYYMMDD without T) without TZ shift', () => {
      const ics = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:tokyo-exdate-not',
        'SUMMARY:Tokyo Class 2',
        'DTSTART;TZID=Asia/Tokyo:20300101T100000',
        'DTEND;TZID=Asia/Tokyo:20300101T110000',
        'RRULE:FREQ=DAILY;COUNT=3',
        'EXDATE;TZID=Asia/Tokyo:20300102',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');

      const res = parseICSLessons(ics, '2030-01-01', 5);
      expect(res.map((x) => x.date)).toEqual(['2030-01-01', '2030-01-03']);
    });

    it('resolves Europe/Berlin DST fall-back ambiguous 02:30 to 06:30–07:30', () => {
      const ics = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:fb-amb',
        'SUMMARY:AmbiguousFall',
        'DTSTART;TZID=Europe/Berlin:20301027T023000',
        'DTEND;TZID=Europe/Berlin:20301027T033000',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');

      const res = parseICSLessons(ics, '2030-10-26', 4);
      expect(res).toHaveLength(1);
      expect([res[0].date, res[0].startTime, res[0].endTime]).toEqual([
        '2030-10-27',
        '06:30',
        '07:30',
      ]);
    });
  });

  describe('NLP tag parity (B23)', () => {
    it('detects пострич as Личное without Cyrillic \\b issues', () => {
      expect(detectRussianTag('Постричься завтра в 16:00')).toBe('Личное');
      const parsed = parseNaturalRussianTask('Постричься завтра в 16:00', '2026-12-29T10:00:00+05:00');
      expect(parsed.tag).toBe('Личное');
      expect(parsed.startTime).toBe('16:00');
      expect(parsed.endTime).toBe('17:00');
    });

    it('preserves #заливка non-match and бег match', () => {
      expect(detectRussianTag('Сделать #заливка фасада')).toBe('Учёба');
      expect(detectRussianTag('Бег утром завтра в 08:00')).toBe('Зал');
    });
  });
});
