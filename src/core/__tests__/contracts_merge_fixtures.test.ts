import { describe, expect, it } from 'vitest';
import fixtures from '../../../shared/fixtures/dayhq-fixtures.json';
import { computeConnectionId } from '../contracts';
import { applyPendingOpsToSnapshot, mergeEntityFieldLevel, normalizeStatePure } from '../merge';
import { parseICSLessons } from '../../lib/ics';
import { parseNaturalRussianTask } from '../../lib/nlp';
import { HQState } from '../../types';

describe('Stage 1 — Contracts, Merge & Shared Fixtures', () => {
  it('preserves empty habits array and unknown schema fields', () => {
    const normalized = normalizeStatePure({
      habits: [],
      futureExperimentalField: { kept: true },
    } as Partial<HQState> & Record<string, unknown>);
    expect(normalized.habits).toEqual([]);
    expect((normalized as unknown as Record<string, unknown>).futureExperimentalField).toEqual({
      kept: true,
    });
  });

  it('produces secret-free deterministic connectionId', () => {
    const base = ['https', '//example.invalid/macros/s/abc/exec'].join(':');
    const id1 = computeConnectionId(base + '?key=SECRET1');
    const id2 = computeConnectionId(base + '#auth=SECRET2');
    expect(id1).toBe(id2);
    expect(id1).not.toContain('SECRET');
    expect(computeConnectionId('')).toBe('local');
  });

  it('merges independent fields cleanly and flags same-field conflicts', () => {
    const base = {
      id: 'tsk-1',
      title: 'Чертёж',
      startTime: '10:00',
      endTime: '11:00',
      updatedAt: '2026-12-28T08:00:00.000Z',
    };
    const remote = {
      ...base,
      startTime: '12:00',
      endTime: '13:00',
      updatedAt: '2026-12-28T09:00:00.000Z',
    };
    const local = {
      ...base,
      title: 'Чертёж фасада',
      updatedAt: '2026-12-28T09:05:00.000Z',
    };
    const res1 = mergeEntityFieldLevel('tasks', remote, local, base, '2026-12-28T09:10:00.000Z');
    expect(res1.conflicts).toHaveLength(0);
    expect(res1.merged.title).toBe('Чертёж фасада');
    expect(res1.merged.startTime).toBe('12:00');

    const localConflict = {
      ...base,
      startTime: '14:00',
      endTime: '15:00',
      updatedAt: '2026-12-28T09:05:00.000Z',
    };
    const res2 = mergeEntityFieldLevel(
      'tasks',
      remote,
      localConflict,
      base,
      '2026-12-28T09:10:00.000Z'
    );
    expect(res2.conflicts.some((c) => c.field === 'startTime')).toBe(true);
    const startConf = res2.conflicts.find((c) => c.field === 'startTime')!;
    expect(startConf.localValue).toBe('14:00');
    expect(startConf.remoteValue).toBe('12:00');
  });

  it('replays pending ops on top of higher-revision remote snapshot without losing edits', () => {
    const remote = normalizeStatePure({
      revision: 8,
      tasks: [],
      deletedIds: [],
    });
    const res = applyPendingOpsToSnapshot(remote, [
      {
        opId: 'op-1',
        seq: 1,
        connectionId: 'conn-test',
        baseRevision: 1,
        entityType: 'tasks',
        entityId: 'local-1',
        action: 'upsert',
        fields: {
          item: {
            id: 'local-1',
            title: 'UNSENT',
            tag: 'Учёба',
            date: '2026-12-28',
            done: false,
            subtasks: [],
            createdAt: '2026-12-28T08:00:00.000Z',
          },
        },
        createdAt: '2026-12-28T08:00:00.000Z',
      },
    ]);
    expect(res.state.tasks.some((t) => t.id === 'local-1')).toBe(true);
  });

  it('matches all shared ICS fixtures (COUNT, CANCELLED, own UID, EXDATE, RECURRENCE-ID, TZID, Feb 29)', () => {
    for (const c of fixtures.icsCases) {
      const parsed = parseICSLessons(c.ics, c.windowStart, c.daysAhead);
      if (c.expectedDates) {
        expect(
          parsed.map((x) => x.date),
          `ICS case ${c.name}`
        ).toEqual(c.expectedDates);
      }
      if (c.expectedEvents) {
        expect(
          parsed.map((x) => ({
            date: x.date,
            startTime: x.startTime,
            endTime: x.endTime,
            title: x.title,
          })),
          `ICS case ${c.name}`
        ).toEqual(c.expectedEvents);
      }
    }
  });

  it('matches all shared NLP fixtures (23:59, 23:30, 12:70, invalid range minutes)', () => {
    for (const c of fixtures.nlpCases) {
      const t = parseNaturalRussianTask(c.input, c.createdAt, 'Учёба');
      expect(Boolean(t.startTime && t.startTime === t.endTime), c.input).toBe(c.expectZeroLength);
      expect(Boolean(t.startTime), c.input).toBe(c.expectHasTime);
      if (c.expectStartTime) expect(t.startTime, c.input).toBe(c.expectStartTime);
      if (c.expectEndTime) expect(t.endTime, c.input).toBe(c.expectEndTime);
      if (c.expectNeedsClarification) {
        expect(t.needsTimeClarification, c.input).toBe(true);
      }
    }
  });
});
