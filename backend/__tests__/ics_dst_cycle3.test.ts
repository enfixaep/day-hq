import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseICSLessons } from '../../src/lib/ics';
import { createGasEnv } from './helpers/gasEnv';

function buildEvent(
  uid = 'x',
  s = '20300101T090000',
  e = '20300101T100000',
  more = '',
  param = ''
) {
  return `BEGIN:VEVENT\nUID:${uid}\nSUMMARY:Test\nDTSTART${param}:${s}\nDTEND${param}:${e}\n${more}\nEND:VEVENT`;
}

function wrapCal(body: string) {
  return `BEGIN:VCALENDAR\nVERSION:2.0\n${body}\nEND:VCALENDAR`;
}

const norm = (xs: Array<{ date: string; startTime: string; endTime: string }>) =>
  xs.map((t) => [t.date, t.startTime, t.endTime]);

describe('Audit Cycle 3 вЂ” F5 Exact DST Transitions & Full 15-Case ICS Parity', () => {
  const gas = createGasEnv().ctx;

  it('matches exact start & end times for Europe/Berlin spring-forward, autumn fall-back, January, and no-DST zones', () => {
    const springIcs = wrapCal(
      buildEvent('spring', '20300330T090000', '20300330T100000', 'RRULE:FREQ=DAILY;COUNT=3', ';TZID=Europe/Berlin')
    );
    const expectedSpring = [
      ['2030-03-30', '13:00', '14:00'],
      ['2030-03-31', '12:00', '13:00'],
      ['2030-04-01', '12:00', '13:00'],
    ];
    expect(norm(parseICSLessons(springIcs, '2030-03-30', 8))).toEqual(expectedSpring);
    expect(norm(gas.parseIcs16Days(springIcs, '2030-03-30', 8))).toEqual(expectedSpring);

    const autumnIcs = wrapCal(
      buildEvent('autumn', '20301026T090000', '20301026T100000', 'RRULE:FREQ=DAILY;COUNT=3', ';TZID=Europe/Berlin')
    );
    const expectedAutumn = [
      ['2030-10-26', '12:00', '13:00'],
      ['2030-10-27', '13:00', '14:00'],
      ['2030-10-28', '13:00', '14:00'],
    ];
    expect(norm(parseICSLessons(autumnIcs, '2030-10-26', 8))).toEqual(expectedAutumn);
    expect(norm(gas.parseIcs16Days(autumnIcs, '2030-10-26', 8))).toEqual(expectedAutumn);

    const janBerlin = wrapCal(buildEvent('jan', '20300101T090000', '20300101T100000', '', ';TZID=Europe/Berlin'));
    expect(norm(parseICSLessons(janBerlin, '2030-01-01', 8))).toEqual([['2030-01-01', '13:00', '14:00']]);
    expect(norm(gas.parseIcs16Days(janBerlin, '2030-01-01', 8))).toEqual([['2030-01-01', '13:00', '14:00']]);

    const moscow = wrapCal(buildEvent('msk', '20300330T090000', '20300330T100000', 'RRULE:FREQ=DAILY;COUNT=3', ';TZID=Europe/Moscow'));
    const expectedMoscow = [
      ['2030-03-30', '11:00', '12:00'],
      ['2030-03-31', '11:00', '12:00'],
      ['2030-04-01', '11:00', '12:00'],
    ];
    expect(norm(parseICSLessons(moscow, '2030-03-30', 8))).toEqual(expectedMoscow);
    expect(norm(gas.parseIcs16Days(moscow, '2030-03-30', 8))).toEqual(expectedMoscow);
  });

  it('has zero divergences between TS and GAS across all 15 audit ICS cases', () => {
    const fixturePath = path.resolve(process.cwd(), 'shared/fixtures/dayhq-fixtures.json');
    const fixtures = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
    const cases: Array<[string, string, string, number]> = fixtures.icsCases.map(
      (c: { name: string; ics: string; windowStart: string; daysAhead: number }) => [
        c.name,
        c.ics,
        c.windowStart,
        c.daysAhead,
      ]
    );
    cases.push(
      ['night', wrapCal(buildEvent('x', '20300101T233000', '20300102T010000')), '2030-01-01', 8],
      ['allDay', wrapCal(buildEvent('x', '20300101', '20300102', '', ';VALUE=DATE')), '2030-01-01', 8],
      ['monthly', wrapCal(buildEvent('x', '20300101T090000', '20300101T100000', 'RRULE:FREQ=MONTHLY;COUNT=2')), '2030-01-01', 8],
      ['dailyweekday', wrapCal(buildEvent('x', '20300101T090000', '20300101T100000', 'RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR;COUNT=6')), '2030-01-01', 8],
      ['until', wrapCal(buildEvent('x', '20300101T090000', '20300101T100000', 'RRULE:FREQ=DAILY;UNTIL=20300103T080000')), '2030-01-01', 8],
      ['tzid', wrapCal(buildEvent('x', '20300101T090000', '20300101T100000', '', ';TZID=Europe/Berlin')), '2030-01-01', 8],
      ['utc', wrapCal(buildEvent('x', '20300101T204500Z', '20300101T214500Z')), '2030-01-01', 8],
      ['overlap', wrapCal(buildEvent('x', '20300101T090000', '20300101T100000', 'RRULE:FREQ=DAILY;COUNT=2') + '\n' + buildEvent('x', '20300102T110000', '20300102T120000', 'RECURRENCE-ID:20300102T090000')), '2030-01-01', 8],
      ['spring', wrapCal(buildEvent('x', '20300330T090000', '20300330T100000', 'RRULE:FREQ=DAILY;COUNT=3', ';TZID=Europe/Berlin')), '2030-03-30', 8]
    );
    expect(cases).toHaveLength(15);

    let divergent = 0;
    for (const [, ics, winStart, daysAhead] of cases) {
      const tsOut = norm(parseICSLessons(ics, winStart, daysAhead));
      const gsOut = norm(gas.parseIcs16Days(ics, winStart, daysAhead));
      if (JSON.stringify(tsOut) !== JSON.stringify(gsOut)) {
        divergent += 1;
      }
      expect(tsOut).toEqual(gsOut);
    }
    expect(divergent).toBe(0);
  });
});

