import { describe, expect, it } from 'vitest';
import { DEFAULT_ICS_HORIZON_DAYS, parseICSLessons } from '../ics';
import {
  compute14DayWorkload,
  computeDayRealism,
  computeFreeWindowsForDay,
  findNextSlot,
  findSmartSlotForDay,
  getUnifiedCalendarEvents,
  materializeRoutinesForDates,
  planBatchDeferral,
  pluralRu,
} from '../dates';
import { parseNaturalRussianTask } from '../nlp';
import { extractSecretKey, normalizeState } from '../storage';
import { STUDIO_DEADLINE_TEMPLATES } from '../studioTemplates';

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

  it('defaults to 62-day horizon (captures +24d and +60d, excludes +65d) while preserving explicit daysAhead overrides', () => {
    expect(DEFAULT_ICS_HORIZON_DAYS).toBe(62);
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:ev-plus-23',
      'DTSTART:20270125T100000',
      'DTEND:20270125T113000',
      'SUMMARY:Экзамен 25 янв',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:ev-plus-24',
      'DTSTART:20270126T140000',
      'DTEND:20270126T153000',
      'SUMMARY:Подача 26 янв',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:ev-plus-60',
      'DTSTART:20270303T090000',
      'DTEND:20270303T103000',
      'SUMMARY:Пара на +60д',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:ev-plus-65',
      'DTSTART:20270308T090000',
      'DTEND:20270308T103000',
      'SUMMARY:Пара за горизонтом +65д',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const defaultLessons = parseICSLessons(ics, '2027-01-02');
    const defaultDates = defaultLessons.map((l) => l.date);
    expect(defaultDates).toContain('2027-01-25');
    expect(defaultDates).toContain('2027-01-26');
    expect(defaultDates).toContain('2027-03-03');
    expect(defaultDates).not.toContain('2027-03-08');

    const narrowLessons = parseICSLessons(ics, '2027-01-02', 16);
    expect(narrowLessons).toHaveLength(0);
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

    const slot = findSmartSlotForDay(date, lessons, [], 60, new Date(2026, 11, 25, 8, 0, 0));
    // Lesson 2 ends at 12:45 + 25m buffer = 13:10 -> snapped to 15m grid = 13:15..14:15
    expect(slot).not.toBeNull();
    expect(slot!.startTime).toBe('13:15');
    expect(slot!.endTime).toBe('14:15');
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

    const windows = computeFreeWindowsForDay('2026-12-26', unified, [], 60, new Date(2026, 11, 26, 8, 0, 0));
    // Between 10:30 (+25m -> 10:55 -> 11:00) and 14:00 (-25m -> 13:35 -> 13:30) => 11:00..13:30 free window!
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

  it('separates university iCloud classes from personal manual plans in 14-day workload', () => {
    const wl = compute14DayWorkload(
      '2026-12-26',
      [
        {
          id: 'u1',
          title: 'Архитектурные конструкции',
          date: '2026-12-26',
          startTime: '09:00',
          endTime: '10:30',
          source: 'icloud',
        },
        {
          id: 'm1',
          title: 'Стрижка у Арины',
          date: '2026-12-26',
          startTime: '16:00',
          endTime: '17:00',
          source: 'manual',
        },
      ],
      [],
      []
    );
    expect(wl[0].lessonCount).toBe(1);
    expect(wl[0].lessonHours).toBe(1.5);
    expect(wl[0].eventCount).toBe(1);
    expect(wl[0].eventHours).toBe(1);
    expect(wl[0].totalHours).toBe(2.5);
  });

  it('preserves memory, deletedIds tombstones, and habitLogsUpdatedAt during normalizeState', () => {
    const norm = normalizeState({
      revision: 48,
      memory: [
        {
          id: 'mem-1',
          category: 'people',
          key: 'Арина',
          fact: 'Мастер по стрижке',
          updatedAt: '2026-12-26T00:00:00Z',
        },
      ],
      deletedIds: ['cal-old-1', 'tsk-old-2'],
      habitLogs: { '2026-12-26': ['habit-sleep'] },
      habitLogsUpdatedAt: { '2026-12-26': '2026-12-26T08:00:00Z' },
    });
    expect(norm.memory).toHaveLength(1);
    expect(norm.memory?.[0].key).toBe('Арина');
    expect(norm.deletedIds).toEqual(['cal-old-1', 'tsk-old-2']);
    expect(norm.habitLogsUpdatedAt?.['2026-12-26']).toBe('2026-12-26T08:00:00Z');
  });

  it('returns null from findSmartSlotForDay when day is full and scans to next day in findNextSlot', () => {
    const fullDay = '2026-12-27';
    const busy = [
      { id: 'b1', title: 'Блок 1', date: fullDay, startTime: '08:30', endTime: '15:30' },
      { id: 'b2', title: 'Блок 2', date: fullDay, startTime: '15:45', endTime: '22:30' },
    ];
    const now = new Date(2026, 11, 27, 8, 0, 0);
    expect(findSmartSlotForDay(fullDay, busy, [], 60, now)).toBeNull();
    const next = findNextSlot(fullDay, busy, [], 60, now);
    expect(next).not.toBeNull();
    expect(next!.date).toBe('2026-12-28');
    expect(next!.startTime).toBe('08:30');
  });

  it('skips past times in computeFreeWindowsForDay for today', () => {
    const now = new Date(2026, 11, 26, 18, 0, 0);
    const windows = computeFreeWindowsForDay('2026-12-26', [], [], 60, now);
    expect(windows).toHaveLength(1);
    expect(windows[0].startTime).toBe('18:15');
    expect(windows[0].endTime).toBe('22:30');
  });

  it('skips STATUS:CANCELLED VEVENTs in parseICSLessons', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:ev-ok',
      'SUMMARY:Активная пара',
      'DTSTART:20261227T100000',
      'DTEND:20261227T113000',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:ev-cancel',
      'SUMMARY:Отменённая пара',
      'STATUS:CANCELLED',
      'DTSTART:20261227T120000',
      'DTEND:20261227T133000',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const lessons = parseICSLessons(ics, '2026-12-27', 3);
    expect(lessons).toHaveLength(1);
    expect(lessons[0].title).toBe('Активная пара');
  });

  it('skips self-written @dayhq.app VEVENTs in parseICSLessons', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:tsk-123@dayhq.app',
      'SUMMARY:Своя задача',
      'DTSTART:20261227T100000',
      'DTEND:20261227T110000',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:uni-class-1',
      'SUMMARY:Архитектурная физика',
      'DTSTART:20261227T120000',
      'DTEND:20261227T133000',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const lessons = parseICSLessons(ics, '2026-12-27', 3);
    expect(lessons).toHaveLength(1);
    expect(lessons[0].title).toBe('Архитектурная физика');
  });

  it('defers multiple tasks atomically into distinct non-overlapping slots via planBatchDeferral', () => {
    const tasks = [
      { id: 't1', title: 'Задача 1', tag: 'Учёба' as const, date: '2026-12-27', startTime: '10:00', endTime: '11:00', done: false, subtasks: [], createdAt: '2026-12-27T00:00:00Z' },
      { id: 't2', title: 'Задача 2', tag: 'Учёба' as const, date: '2026-12-27', startTime: '12:00', endTime: '13:00', done: false, subtasks: [], createdAt: '2026-12-27T00:00:00Z' },
      { id: 't3', title: 'Задача 3', tag: 'Быт' as const, date: '2026-12-27', startTime: '14:00', endTime: '15:00', done: false, subtasks: [], createdAt: '2026-12-27T00:00:00Z' },
    ];
    const now = new Date(2026, 11, 27, 20, 0, 0);
    const { tasks: out, movedCount } = planBatchDeferral(
      ['t1', 't2', 't3'],
      '2026-12-28',
      [],
      tasks,
      '2026-12-27T15:00:00.000Z',
      now
    );
    expect(movedCount).toBe(3);
    const starts = out.map((t) => t.startTime);
    expect(new Set(starts).size).toBe(3);
    expect(starts).toEqual(['08:30', '09:45', '11:00']);
  });

  it('extracts secret keys cleanly from raw keys, #auth= URLs, and labeled Telegram lines', () => {
    expect(extractSecretKey('dayhq-TEST-1234')).toBe('dayhq-TEST-1234');
    expect(
      extractSecretKey('https://enfixaep.github.io/day-hq/#auth=dayhq-TEST-1234')
    ).toBe('dayhq-TEST-1234');
    expect(extractSecretKey('Ключ: `dayhq-TEST-1234`')).toBe('dayhq-TEST-1234');
    expect(extractSecretKey('  Секретный ключ: "dayhq-TEST-1234"  ')).toBe('dayhq-TEST-1234');
  });

  it('pluralizes Russian task counts accurately via pluralRu', () => {
    expect(pluralRu(1, 'задача', 'задачи', 'задач')).toBe('задача');
    expect(pluralRu(2, 'задача', 'задачи', 'задач')).toBe('задачи');
    expect(pluralRu(5, 'задача', 'задачи', 'задач')).toBe('задач');
    expect(pluralRu(11, 'задача', 'задачи', 'задач')).toBe('задач');
    expect(pluralRu(21, 'задача', 'задачи', 'задач')).toBe('задача');
    expect(pluralRu(22, 'задача', 'задачи', 'задач')).toBe('задачи');
    expect(pluralRu(25, 'задача', 'задачи', 'задач')).toBe('задач');
  });

  it('provides studio deadline templates and pre-flight checklist items', () => {
    expect(STUDIO_DEADLINE_TEMPLATES.submission.size).toBe('L');
    expect(STUDIO_DEADLINE_TEMPLATES.submission.subtasks.length).toBeGreaterThanOrEqual(5);
    expect(STUDIO_DEADLINE_TEMPLATES.preflight.subtasks.some((s) => s.includes('300 DPI'))).toBe(true);
    expect(STUDIO_DEADLINE_TEMPLATES.preflight.subtasks.some((s) => s.includes('CMYK'))).toBe(true);
  });

  it('detects overload in computeDayRealism and protects starred focus tasks first', () => {
    const day = '2026-12-28';
    const now = new Date(2026, 11, 28, 19, 0, 0); // remaining waking time ~3h15m (195m)
    const tasks = [
      {
        id: 't-star',
        title: 'Главный чертёж',
        tag: 'Учёба' as const,
        date: day,
        startTime: '20:00',
        endTime: '22:00',
        done: false,
        starred: true,
        subtasks: [],
        createdAt: '2026-12-28T00:00:00Z',
      },
      {
        id: 't-regular',
        title: 'Мелкое дело',
        tag: 'Быт' as const,
        date: day,
        startTime: '19:30',
        endTime: '21:30',
        done: false,
        starred: false,
        subtasks: [],
        createdAt: '2026-12-28T00:00:00Z',
      },
    ];
    const realism = computeDayRealism(day, [], tasks, now);
    expect(realism.overloadMins).toBeGreaterThanOrEqual(30);
    expect(realism.overflowTaskIds).toEqual(['t-regular']);
  });

  it('materializes enabled routines for matching weekdays and respects deletedIds tombstones', () => {
    const routines = [
      {
        id: 'gym',
        title: 'Тренировка в зале',
        tag: 'Зал' as const,
        daysOfWeek: [1, 3, 5], // Mon, Wed, Fri
        startTime: '18:30',
        endTime: '19:45',
        enabled: true,
      },
    ];
    // 2026-12-28 is Monday (1), 2026-12-29 is Tuesday (2), 2026-12-30 is Wednesday (3)
    const created = materializeRoutinesForDates(
      routines,
      [],
      ['tsk-rt-gym-2026-12-30'],
      ['2026-12-28', '2026-12-29', '2026-12-30'],
      '2026-12-28T06:00:00.000Z'
    );
    expect(created).toHaveLength(1);
    expect(created[0].id).toBe('tsk-rt-gym-2026-12-28');
    expect(created[0].date).toBe('2026-12-28');
  });
});
