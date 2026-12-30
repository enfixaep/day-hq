import { describe, expect, it } from 'vitest';
import { parseICSLessons } from '../ics';

describe('Audit 04 D10-TS: multi-day recurring events without COUNT', () => {
  it('includes 00:00–01:00 on window start for INTERVAL=10 multi-day recurring event without duplicates', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:prev-2d',
      'SUMMARY:Long Daily',
      'DTSTART:20291230T230000',
      'DTEND:20300101T010000',
      'RRULE:FREQ=DAILY;INTERVAL=10',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n');
    const res = parseICSLessons(ics, '2030-01-01', 5);
    expect(res.map((x) => [x.date, x.startTime, x.endTime])).toEqual([
      ['2030-01-01', '00:00', '01:00'],
    ]);
  });

  it('includes 00:00–01:00 on window start for WEEKLY;INTERVAL=2 multi-day recurring event', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:prev-wk',
      'SUMMARY:Long Weekly',
      'DTSTART:20291230T230000',
      'DTEND:20300101T010000',
      'RRULE:FREQ=WEEKLY;INTERVAL=2',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n');
    const res = parseICSLessons(ics, '2030-01-01', 5);
    expect(res.map((x) => [x.date, x.startTime, x.endTime])).toEqual([
      ['2030-01-01', '00:00', '01:00'],
    ]);
  });

  it('preserves COUNT limit and DST transitions', () => {
    const icsDst = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:dst-autumn',
      'SUMMARY:Autumn DST',
      'DTSTART;TZID=Europe/Berlin:20301026T090000',
      'DTEND;TZID=Europe/Berlin:20301026T100000',
      'RRULE:FREQ=DAILY;COUNT=3',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n');
    const res = parseICSLessons(icsDst, '2030-10-26', 5);
    expect(res.map((x) => [x.date, x.startTime, x.endTime])).toEqual([
      ['2030-10-26', '12:00', '13:00'],
      ['2030-10-27', '13:00', '14:00'],
      ['2030-10-28', '13:00', '14:00'],
    ]);
  });
});
