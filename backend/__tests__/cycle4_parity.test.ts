import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGasEnv } from './helpers/gasEnv';
import { findSmartSlotForDay } from '../../src/lib/dates';
import { parseICSLessons } from '../../src/lib/ics';
import { parseNaturalRussianTask } from '../../src/lib/nlp';

const fixturesPath = path.resolve(__dirname, '../../shared/fixtures/dayhq-fixtures.json');
const fixtures = JSON.parse(fs.readFileSync(fixturesPath, 'utf8'));

describe('Audit Cycle 4 — TS & GAS Parity Regression Suite (P0 + P1)', () => {
  describe('P0-1: GAS parseRussianItem parity with shared nlpCases', () => {
    it('matches TS parseNaturalRussianTask on all shared nlpCases (rejects 10:75 and zero-length 23:59)', () => {
      const env = createGasEnv();
      for (const c of fixtures.nlpCases as Array<{
        input: string;
        expectHasTime: boolean;
        expectStartTime?: string;
        expectEndTime?: string;
      }>) {
        const tsRes = parseNaturalRussianTask(c.input);
        const gasRes = env.ctx.parseRussianItem(c.input);
        const expectedStart = c.expectHasTime ? (c.expectStartTime ?? null) : null;
        const expectedEnd = c.expectHasTime ? (c.expectEndTime ?? null) : null;
        expect(tsRes.startTime ?? null, `TS startTime for "${c.input}"`).toBe(expectedStart);
        expect(tsRes.endTime ?? null, `TS endTime for "${c.input}"`).toBe(expectedEnd);
        expect(gasRes.startTime ?? null, `GAS startTime for "${c.input}"`).toBe(expectedStart);
        expect(gasRes.endTime ?? null, `GAS endTime for "${c.input}"`).toBe(expectedEnd);
      }
    });
  });

  describe('P0-2: Overnight inverted event (e < s) defense-in-depth in slot finders', () => {
    it('blocks inverted overnight event (21:00–01:00) through 24:00 in both TS and GAS', () => {
      const dayIso = '2030-01-10';
      const lessons = [
        { id: 'b', title: 'Busy', date: dayIso, startTime: '08:00', endTime: '20:35' },
        { id: 'g', title: 'Late', date: dayIso, startTime: '21:00', endTime: '01:00' },
      ];
      const tsSlot = findSmartSlotForDay(dayIso, lessons, [], 60, new Date('2030-01-09T00:00:00Z'));
      const env = createGasEnv({ initialState: { tasks: [], gcalEventsCache: [], customEvents: [] } });
      const gasSlot = env.ctx.findFreeSlotCloud(env.getState(), lessons, dayIso, 60);

      expect(tsSlot).toBeNull();
      expect(gasSlot).toBeNull();
    });

    it('skips zero-duration milestone (09:00–09:00) without blocking surrounding window', () => {
      const dayIso = '2030-01-10';
      const lessons = [{ id: 'm', title: 'Milestone', date: dayIso, startTime: '09:00', endTime: '09:00' }];
      const tsSlot = findSmartSlotForDay(dayIso, lessons, [], 60, new Date('2030-01-09T00:00:00Z'));
      const env = createGasEnv({ initialState: { tasks: [], gcalEventsCache: [], customEvents: [] } });
      const gasSlot = env.ctx.findFreeSlotCloud(env.getState(), lessons, dayIso, 60);

      expect(tsSlot).toEqual({ startTime: '08:30', endTime: '09:30' });
      expect(gasSlot).toEqual({ startTime: '08:30', endTime: '09:30' });
    });
  });

  describe('P1-1: ICS parser parity in TS and GAS', () => {
    it('ignores nested VALARM SUMMARY so VEVENT title is preserved', () => {
      const ics = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:valarm-1',
        'SUMMARY:Real Lecture',
        'DTSTART:20300101T090000',
        'DTEND:20300101T100000',
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'SUMMARY:Alarm Reminder',
        'TRIGGER:-PT15M',
        'END:VALARM',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const tsRes = parseICSLessons(ics, '2030-01-01', 5);
      const env = createGasEnv();
      const gasRes = env.ctx.parseIcs16Days(ics, '2030-01-01', 5);

      expect(tsRes).toHaveLength(1);
      expect(gasRes).toHaveLength(1);
      expect(tsRes[0].title).toBe('Real Lecture');
      expect(gasRes[0].title).toBe('Real Lecture');
    });

    it('preserves zero-duration milestone (DTEND == DTSTART) as 09:00–09:00', () => {
      const ics = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:zero-1',
        'SUMMARY:Milestone',
        'DTSTART:20300101T090000',
        'DTEND:20300101T090000',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const tsRes = parseICSLessons(ics, '2030-01-01', 5);
      const env = createGasEnv();
      const gasRes = env.ctx.parseIcs16Days(ics, '2030-01-01', 5);

      expect(tsRes[0]).toMatchObject({ date: '2030-01-01', startTime: '09:00', endTime: '09:00' });
      expect(gasRes[0]).toMatchObject({ date: '2030-01-01', startTime: '09:00', endTime: '09:00' });
    });

    it('supports MONTHLY with BYMONTHDAY=15, BYMONTHDAY=-1, and BYDAY=1MO', () => {
      const env = createGasEnv();

      const icsByMonthDay = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:m-15',
        'SUMMARY:MidMonth',
        'DTSTART:20300101T090000',
        'DTEND:20300101T100000',
        'RRULE:FREQ=MONTHLY;BYMONTHDAY=15;COUNT=2',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');
      expect(parseICSLessons(icsByMonthDay, '2030-01-01', 60).map((x) => x.date)).toEqual([
        '2030-01-15',
        '2030-02-15',
      ]);
      expect(
        env.ctx.parseIcs16Days(icsByMonthDay, '2030-01-01', 60).map((x: { date: string }) => x.date)
      ).toEqual(['2030-01-15', '2030-02-15']);

      const icsLastDay = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:m-last',
        'SUMMARY:LastDay',
        'DTSTART:20300101T090000',
        'DTEND:20300101T100000',
        'RRULE:FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=2',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');
      expect(parseICSLessons(icsLastDay, '2030-01-01', 60).map((x) => x.date)).toEqual([
        '2030-01-31',
        '2030-02-28',
      ]);
      expect(
        env.ctx.parseIcs16Days(icsLastDay, '2030-01-01', 60).map((x: { date: string }) => x.date)
      ).toEqual(['2030-01-31', '2030-02-28']);

      const icsByDay = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:m-1mo',
        'SUMMARY:FirstMon',
        'DTSTART:20300107T090000',
        'DTEND:20300107T100000',
        'RRULE:FREQ=MONTHLY;BYDAY=1MO;COUNT=2',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');
      expect(parseICSLessons(icsByDay, '2030-01-01', 60).map((x) => x.date)).toEqual([
        '2030-01-07',
        '2030-02-04',
      ]);
      expect(
        env.ctx.parseIcs16Days(icsByDay, '2030-01-01', 60).map((x: { date: string }) => x.date)
      ).toEqual(['2030-01-07', '2030-02-04']);
    });

    it('resolves Windows TZIDs (Russian Standard Time, Eastern Standard Time with DST) and Asia/Aqtau', () => {
      const env = createGasEnv();
      const icsWinter = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:win-ru',
        'SUMMARY:RuCall',
        'DTSTART;TZID=Russian Standard Time:20300101T100000',
        'DTEND;TZID=Russian Standard Time:20300101T110000',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:win-est-w',
        'SUMMARY:EstWinter',
        'DTSTART;TZID=Eastern Standard Time:20300101T100000',
        'DTEND;TZID=Eastern Standard Time:20300101T110000',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:kz-aqtau',
        'SUMMARY:Aqtau',
        'DTSTART;TZID=Asia/Aqtau:20300101T090000',
        'DTEND;TZID=Asia/Aqtau:20300101T100000',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:kz-aqtay',
        'SUMMARY:Aqtay',
        'DTSTART;TZID=Asia/Aqtay:20300101T090000',
        'DTEND;TZID=Asia/Aqtay:20300101T100000',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const tsW = parseICSLessons(icsWinter, '2030-01-01', 3).map((x) => [x.title, x.startTime, x.endTime]);
      const gasW = env.ctx
        .parseIcs16Days(icsWinter, '2030-01-01', 3)
        .map((x: { title: string; startTime: string; endTime: string }) => [x.title, x.startTime, x.endTime]);

      const expectedW = [
        ['Aqtau', '09:00', '10:00'],
        ['Aqtay', '09:00', '10:00'],
        ['RuCall', '12:00', '13:00'],
        ['EstWinter', '20:00', '21:00'],
      ];
      expect(tsW).toEqual(expectedW);
      expect(gasW).toEqual(expectedW);

      const icsSummer = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:win-est-s',
        'SUMMARY:EstSummer',
        'DTSTART;TZID=Eastern Standard Time:20300701T100000',
        'DTEND;TZID=Eastern Standard Time:20300701T110000',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');
      expect(parseICSLessons(icsSummer, '2030-07-01', 3)[0]).toMatchObject({
        startTime: '19:00',
        endTime: '20:00',
      });
      expect(env.ctx.parseIcs16Days(icsSummer, '2030-07-01', 3)[0]).toMatchObject({
        startTime: '19:00',
        endTime: '20:00',
      });
    });

    it('unescapes semicolon and backslash identically in TS and GAS', () => {
      const ics = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:esc-1',
        'SUMMARY:Arch\\; Studio\\, Lab\\\\1',
        'DTSTART:20300101T090000',
        'DTEND:20300101T100000',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const tsRes = parseICSLessons(ics, '2030-01-01', 3);
      const env = createGasEnv();
      const gasRes = env.ctx.parseIcs16Days(ics, '2030-01-01', 3);

      expect(tsRes[0].title).toBe('Arch; Studio, Lab\\1');
      expect(gasRes[0].title).toBe('Arch; Studio, Lab\\1');
    });
  });
});
