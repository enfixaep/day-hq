import { describe, expect, it } from 'vitest';
import { parseICSLessons } from '../ics';
import {
  compute14DayWorkload,
  computeFreeWindowsForDay,
  findSmartSlotForDay,
  getUnifiedCalendarEvents,
} from '../dates';
import { parseNaturalRussianTask } from '../nlp';

describe('RFC 5545 iCloud .ics parser', () => {
  it('expands weekly RRULE classes and respects EXDATE cancellations', () => {
    const sampleIcs = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:arch-studio-101',
      'DTSTART:20261221T090000',
      'DTEND:20261221T103000',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,TH',
      'EXDATE:20261224T090000',
      'SUMMARY:Архитектурное проектирование',
      'LOCATION:Ауд. 304',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    // Window starting Thu 2026-12-24 for 7 days:
    // Thu 2026-12-24 is excluded by EXDATE; Mon 2026-12-28 & Thu 2026-12-31 must appear!
    const lessons = parseICSLessons(sampleIcs, '2026-12-24', 8);
    const dates = lessons.map((l) => l.date);
    expect(dates).not.toContain('2026-12-24');
    expect(dates).toContain('2026-12-28');
    expect(dates).toContain('2026-12-31');
    expect(lessons[0].startTime).toBe('09:00');
    expect(lessons[0].endTime).toBe('10:30');
    expect(lessons[0].location).toBe('Ауд. 304');
  });
});

describe('Smart free-window slot scheduler', () => {
  it('never places tasks over lessons, skips <60m gaps, and leaves 25m buffer', () => {
    const date = '2099-05-10'; // future date so wall-clock "now" doesn't clamp morning
    const lessons = [
      {
        id: 'l1',
        title: 'Конструкции',
        date,
        startTime: '09:00',
        endTime: '10:30',
      },
      {
        id: 'l2',
        title: 'История архитектуры',
        date,
        startTime: '11:15', // only 45m gap between 10:30 and 11:15 -> must skip!
        endTime: '12:45',
      },
    ];

    const slot = findSmartSlotForDay(date, lessons, [], 60);
    // Lesson 2 ends at 12:45 + 25m buffer = 13:10 -> snapped to 15m grid = 13:15..14:15
    expect(slot.startTime).toBe('13:15');
    expect(slot.endTime).toBe('14:15');
  });

  it('weights days with 4 classes much higher than free days in 14-day workload', () => {
    const start = '2026-12-25';
    const lessons = [
      { id: '1', title: 'П1', date: '2026-12-25', startTime: '09:00', endTime: '10:30' },
      { id: '2', title: 'П2', date: '2026-12-25', startTime: '10:45', endTime: '12:15' },
      { id: '3', title: 'П3', date: '2026-12-25', startTime: '13:00', endTime: '14:30' },
      { id: '4', title: 'П4', date: '2026-12-25', startTime: '14:45', endTime: '16:15' },
    ];
    const wl = compute14DayWorkload(start, lessons, [], []);
    expect(wl[0].lessonCount).toBe(4);
    expect(wl[0].totalHours).toBe(6);
    expect(wl[0].level).toBe('busy');
    expect(wl[1].totalHours).toBe(0);
    expect(wl[1].level).toBe('calm');
  });

  it('merges iCloud + Google Calendar events without duplicating Day HQ task slots and finds free windows', () => {
    const unified = getUnifiedCalendarEvents({
      lessonsCache: [
        { id: 'ic-1', title: 'История архитектуры', date: '2026-12-26', startTime: '09:00', endTime: '10:30' },
      ],
      gcalEventsCache: [
        { id: 'gc-1', gcalEventId: 'ev-meeting', title: 'Встреча с заказчиком', date: '2026-12-26', startTime: '14:00', endTime: '15:30', source: 'gcal' },
        { id: 'gc-dup', gcalEventId: 'ev-own-task', title: '[Учёба] Слот', date: '2026-12-26', startTime: '11:00', endTime: '12:00', source: 'gcal' },
      ],
      customEvents: [],
      tasks: [
        {
          id: 't-1',
          title: 'Слот',
          tag: 'Учёба',
          date: '2026-12-26',
          startTime: '11:00',
          endTime: '12:00',
          done: false,
          subtasks: [],
          gcalEventId: 'ev-own-task',
          createdAt: '2026-12-25T00:00:00Z',
        },
      ],
    });

    expect(unified).toHaveLength(2);
    expect(unified.map((u) => u.source)).toEqual(['icloud', 'gcal']);

    const windows = computeFreeWindowsForDay('2026-12-26', unified, [], 60);
    // Between 10:30 (+20m -> 10:50 -> 11:00) and 14:00 (-20m -> 13:40 -> 13:30) => 11:00..13:30 free window!
    expect(windows.some((w) => w.startTime === '11:00' && w.endTime === '13:30')).toBe(true);
  });

  it('parses Cyrillic natural-language time and late-night tomorrow accurately without JS \\b bug', () => {
    const res = parseNaturalRussianTask(
      'подстричься у арины завтра в 16 00',
      '2026-12-25T01:57:26+05:00'
    );
    expect(res.tag).toBe('Личное');
    expect(res.date).toBe('2026-12-25');
    expect(res.startTime).toBe('16:00');
    expect(res.endTime).toBe('17:00');
    expect(res.title).toBe('Подстричься у арины');
  });
});
