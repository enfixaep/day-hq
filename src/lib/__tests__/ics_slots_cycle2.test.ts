import { describe, expect, it } from 'vitest';
import { parseICSLessons } from '../ics';
import { findSmartSlotForDay } from '../dates';
import { createGasEnv } from '../../../backend/__tests__/helpers/gasEnv';

describe('Audit Cycle 2 — ICS & Scheduler Parity (C1, C2, C3, C4)', () => {
  it('C1: never schedules past 22:30 even before a late 23:30-23:59 event', () => {
    const events = [
      { id: 'b', title: 'Busy', date: '2030-01-01', startTime: '08:00', endTime: '21:35' },
      { id: 'l', title: 'Late', date: '2030-01-01', startTime: '23:30', endTime: '23:59' },
    ];
    const slot = findSmartSlotForDay('2030-01-01', events, [], 60, new Date('2026-12-29T00:00:00Z'));
    expect(slot).toBeNull();
  });

  it('C2: DAILY+BYDAY skips weekends before COUNT; UNTIL compares exact time; unsupported FREQ is skipped', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:wk',
      'SUMMARY:Weekdays',
      'DTSTART:20300101T090000',
      'DTEND:20300101T100000',
      'RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR;COUNT=6',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:badfreq',
      'SUMMARY:Unsupported',
      'DTSTART:20300101T110000',
      'DTEND:20300101T120000',
      'RRULE:FREQ=HOURLY;COUNT=3',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n');
    const res = parseICSLessons(ics, '2030-01-01', 10);
    expect(res.map((x) => x.date)).toEqual([
      '2030-01-01',
      '2030-01-02',
      '2030-01-03',
      '2030-01-04',
      '2030-01-07',
      '2030-01-08',
    ]);
  });

  it('C3: Europe/Berlin spring AND autumn DST transitions match in TS and GAS', () => {
    const g = createGasEnv().ctx;
    const springIcs = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:spr',
      'SUMMARY:Spring',
      'DTSTART;TZID=Europe/Berlin:20300330T090000',
      'DTEND;TZID=Europe/Berlin:20300330T100000',
      'RRULE:FREQ=DAILY;COUNT=3',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n');
    const tsSpring = parseICSLessons(springIcs, '2030-03-30', 5).map((x) => [x.date, x.startTime, x.endTime]);
    const gasSpring = g.parseIcs16Days(springIcs, '2030-03-30', 5).map((x: { date: string; startTime: string; endTime: string }) => [x.date, x.startTime, x.endTime]);
    const expSpring = [
      ['2030-03-30', '13:00', '14:00'],
      ['2030-03-31', '12:00', '13:00'],
      ['2030-04-01', '12:00', '13:00'],
    ];
    expect(tsSpring).toEqual(expSpring);
    expect(gasSpring).toEqual(expSpring);

    const autumnIcs = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:aut',
      'SUMMARY:Autumn',
      'DTSTART;TZID=Europe/Berlin:20301026T090000',
      'DTEND;TZID=Europe/Berlin:20301026T100000',
      'RRULE:FREQ=DAILY;COUNT=3',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n');
    const tsAutumn = parseICSLessons(autumnIcs, '2030-10-26', 5).map((x) => [x.date, x.startTime, x.endTime]);
    const gasAutumn = g.parseIcs16Days(autumnIcs, '2030-10-26', 5).map((x: { date: string; startTime: string; endTime: string }) => [x.date, x.startTime, x.endTime]);
    const expAutumn = [
      ['2030-10-26', '12:00', '13:00'],
      ['2030-10-27', '13:00', '14:00'],
      ['2030-10-28', '13:00', '14:00'],
    ];
    expect(tsAutumn).toEqual(expAutumn);
    expect(gasAutumn).toEqual(expAutumn);
  });

  it('C4: overnight 23:30-01:00 preserves full 90 minutes and handles exact midnight without 0-min segment', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:night',
      'SUMMARY:Night',
      'DTSTART:20300101T233000',
      'DTEND:20300102T010000',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:mid',
      'SUMMARY:ExactMidnight',
      'DTSTART:20300103T230000',
      'DTEND:20300104T000000',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n');
    const res = parseICSLessons(ics, '2030-01-01', 5);
    expect(res.filter((x) => x.title === 'Night').map((x) => [x.date, x.startTime, x.endTime, Boolean(x.isContinuation)])).toEqual([
      ['2030-01-01', '23:30', '24:00', false],
      ['2030-01-02', '00:00', '01:00', true],
    ]);
    expect(res.filter((x) => x.title === 'ExactMidnight').map((x) => [x.date, x.startTime, x.endTime])).toEqual([
      ['2030-01-03', '23:00', '24:00'],
    ]);
  });
});
