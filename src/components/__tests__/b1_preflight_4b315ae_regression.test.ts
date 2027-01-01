import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeFreeWindowsForDay,
  findSmartSlotForDay,
  planBatchDeferral,
} from '../../lib/dates';
import { resolveQuickCaptureIntent } from '../../lib/viewHelpers';
import { QuickCaptureForm, createEmptyQuickCaptureDraft } from '../QuickCaptureForm';
import { DataStatusPanel } from '../DataStatusPanel';
import { createInitialState } from '../../defaults';
import {
  buildCompactOpForMutation,
  compactPendingOpsForStorage,
  hasLocalMirrorDivergence,
  JOURNAL_KEY_V2,
  mergeLocalRecords,
  mergeLocalStates,
  persistLocalTransaction,
  readLatestLocalRecordSync,
} from '../../core/localRepo';
import {
  applyPendingOpsToSnapshot,
  mergeCalendarUrlsStates,
  verifyCalendarUrlsPushAck,
} from '../../core/merge';
import {
  LocalDatabaseRecord,
  OpEntry,
  STATE_SCHEMA_VERSION,
} from '../../core/contracts';
import type { HQState, LessonBlock, ScheduledTask } from '../../types';

function makeTask(partial: Partial<ScheduledTask>): ScheduledTask {
  return {
    id: partial.id || 'tsk-1',
    title: partial.title || 'Task',
    tag: partial.tag || 'Учёба',
    date: partial.date || '2027-01-01',
    startTime: partial.startTime,
    endTime: partial.endTime,
    done: partial.done ?? false,
    starred: partial.starred ?? false,
    subtasks: partial.subtasks || [],
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  };
}

function makeEvent(partial: Partial<LessonBlock>): LessonBlock {
  return {
    id: partial.id || 'ev-1',
    title: partial.title || 'Event',
    date: partial.date || '2027-01-01',
    startTime: partial.startTime || '23:00',
    endTime: partial.endTime || '09:30',
    source: partial.source || 'manual',
    isContinuation: partial.isContinuation,
  };
}

describe('B.1 4b315ae preflight fixes (Findings 1–4)', () => {
  describe('Finding 1 (P1): overnight spillover in smart slot, free windows, and deferral', () => {
    const now = new Date('2027-01-01T14:00:00+05:00');

    it('blocks morning of next day for overnight task 23:00–09:30 with 10-min buffer', () => {
      const night = makeTask({
        id: 'tsk-night',
        title: 'Night',
        date: '2027-01-01',
        startTime: '23:00',
        endTime: '09:30',
      });

      const slot = findSmartSlotForDay('2027-01-02', [], [night], 45, now);
      expect(slot).toEqual({ startTime: '09:45', endTime: '10:30' });

      const windows = computeFreeWindowsForDay('2027-01-02', [], [night], 30, now);
      expect(windows[0]?.startTime).toBe('09:45');
    });

    it('blocks morning of next day for overnight calendar event with 25-min buffer', () => {
      const nightEv = makeEvent({
        id: 'ev-night',
        title: 'Night Shift',
        date: '2027-01-01',
        startTime: '23:00',
        endTime: '09:30',
      });

      const slot = findSmartSlotForDay('2027-01-02', [nightEv], [], 45, now);
      expect(slot).toEqual({ startTime: '10:00', endTime: '10:45' });

      const windows = computeFreeWindowsForDay('2027-01-02', [nightEv], [], 30, now);
      expect(windows[0]?.startTime).toBe('10:00');
    });

    it('does NOT block next day when previous-day task or event ends exactly at midnight (00:00 or 24:00)', () => {
      const ends00 = makeTask({
        id: 'tsk-mid-00',
        title: 'Until Midnight 00',
        date: '2027-01-01',
        startTime: '23:00',
        endTime: '00:00',
      });
      const ends24 = makeEvent({
        id: 'ev-mid-24',
        title: 'Until Midnight 24',
        date: '2027-01-01',
        startTime: '22:00',
        endTime: '24:00',
      });

      expect(findSmartSlotForDay('2027-01-02', [ends24], [ends00], 45, now)).toEqual({
        startTime: '08:30',
        endTime: '09:15',
      });
    });

    it('returns null when overnight task + busy morning leave no free slot on target day', () => {
      const night = makeTask({
        id: 'tsk-night-full',
        title: 'Night Full',
        date: '2027-01-01',
        startTime: '23:00',
        endTime: '22:15',
      });
      expect(findSmartSlotForDay('2027-01-02', [], [night], 45, now)).toBeNull();
    });

    it('planBatchDeferral respects overnight task from previous day', () => {
      const night = makeTask({
        id: 'tsk-night',
        title: 'Night',
        date: '2027-01-01',
        startTime: '23:00',
        endTime: '09:30',
      });
      const toMove = makeTask({
        id: 'tsk-move',
        title: 'Move me',
        date: '2027-01-01',
        startTime: '15:00',
        endTime: '15:45',
      });
      const res = planBatchDeferral(
        ['tsk-move'],
        '2027-01-02',
        [],
        [night, toMove],
        '2027-01-01T14:00:00.000Z',
        now
      );
      expect(res.movedCount).toBe(1);
      const moved = res.tasks.find((t) => t.id === 'tsk-move')!;
      expect(moved.date).toBe('2027-01-02');
      expect(moved.startTime).toBe('09:45');
      expect(moved.endTime).toBe('10:30');
    });
  });

  describe('Finding 2 (P1): clear resets overrideDate and distinguishes screen date vs manual override', () => {
    const now = new Date('2027-01-01T14:00:00+05:00');

    it('after clearing overrideDate, new text with "сегодня" resolves to today instead of previous overrideDate', () => {
      const beforeClear = resolveQuickCaptureIntent(
        {
          ...createEmptyQuickCaptureDraft(),
          text: 'Job завтра в 13:00',
          overrideDate: '2031-03-05',
        },
        '2027-01-01',
        now
      );
      expect(beforeClear.effectiveDate).toBe('2031-03-05');

      const afterClear = resolveQuickCaptureIntent(
        {
          ...createEmptyQuickCaptureDraft(),
          text: 'Other сегодня в 14:00',
          overrideDate: null,
        },
        '2027-01-01',
        now
      );
      expect(afterClear.effectiveDate).toBe('2027-01-01');
      expect(afterClear.intervalPreview?.startDate).toBe('2027-01-01');
      expect(afterClear.intervalPreview?.startTime).toBe('14:00');
    });

    it('uses current screen defaultDate when no manual override and no date token, but lets NLP date override screen date', () => {
      const noToken = resolveQuickCaptureIntent(
        {
          ...createEmptyQuickCaptureDraft(),
          text: 'Other в 14:00',
          overrideDate: null,
        },
        '2027-01-03',
        now
      );
      expect(noToken.effectiveDate).toBe('2027-01-03');

      const withTodayToken = resolveQuickCaptureIntent(
        {
          ...createEmptyQuickCaptureDraft(),
          text: 'Other сегодня в 14:00',
          overrideDate: null,
        },
        '2027-01-03',
        now
      );
      expect(withTodayToken.effectiveDate).toBe('2027-01-01');
    });
  });

  describe('Finding 3 (P2): manual tag wins over NLP auto-tag in both input orders while preserving auto-detection', () => {
    const now = new Date('2027-01-01T14:00:00+05:00');

    it('preserves NLP auto-tag "Зал" when tag was NOT manually overridden', () => {
      const intent = resolveQuickCaptureIntent(
        {
          ...createEmptyQuickCaptureDraft(),
          text: 'Тренировка завтра в 12:00',
          tag: 'Учёба',
          tagOverridden: false,
        },
        '2027-01-01',
        now
      );
      expect(intent.tag).toBe('Зал');
      expect(intent.hasExplicitOverrides).toBe(false);
    });

    it('honors manual tag "Быт" over NLP "Зал" and marks hasExplicitOverrides=true (protects cloud-stub path too)', () => {
      const intent = resolveQuickCaptureIntent(
        {
          ...createEmptyQuickCaptureDraft(),
          text: 'Тренировка завтра в 12:00',
          tag: 'Быт',
          tagOverridden: true,
          overrideDurationMins: 45,
        },
        '2027-01-01',
        now
      );
      expect(intent.tag).toBe('Быт');
      expect(intent.hasExplicitOverrides).toBe(true);
      expect(intent.intervalPreview?.endTime).toBe('12:45');

      const html = renderToStaticMarkup(
        React.createElement(QuickCaptureForm, {
          draft: {
            ...createEmptyQuickCaptureDraft(),
            text: 'Тренировка завтра в 12:00',
            tag: 'Быт',
            tagOverridden: true,
          },
          defaultDate: '2027-01-01',
          hasCloudConfig: false,
          onChangeDraft: vi.fn(),
          onQuickAdd: vi.fn(),
          onAddTaskAtSlot: vi.fn(),
        })
      );
      expect(html).toContain('aria-pressed="true"');
    });

    it('honors explicit manual selection of default tag "Учёба" over NLP "Зал"', () => {
      const intent = resolveQuickCaptureIntent(
        {
          ...createEmptyQuickCaptureDraft(),
          text: 'Тренировка завтра в 12:00',
          tag: 'Учёба',
          tagOverridden: true,
        },
        '2027-01-01',
        now
      );
      expect(intent.tag).toBe('Учёба');
      expect(intent.hasExplicitOverrides).toBe(true);
    });
  });

  const origLocalStorage = globalThis.localStorage;

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: origLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  function installMockLocalStorage(opts?: { failKey?: string }) {
    const map = new Map<string, string>();
    const mock: Storage = {
      get length() {
        return map.size;
      },
      clear: () => map.clear(),
      key: (i: number) => Array.from(map.keys())[i] ?? null,
      getItem: (k: string) => map.get(k) ?? null,
      removeItem: (k: string) => {
        map.delete(k);
      },
      setItem: (k: string, v: string) => {
        if (opts?.failKey && k === opts.failKey) {
          throw new DOMException('QuotaExceededError', 'QuotaExceededError');
        }
        map.set(k, v);
      },
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: mock,
      configurable: true,
      writable: true,
    });
    return map;
  }

  describe('Finding 4 (P1): compact op journal (220 ops), mirror quota error, reload divergence detection, and ACK', () => {

    it('220 rapid two-tab offline task additions preserve all 220 opIds in <200KB (no O(N^2) bloat) and replay cleanly', () => {
      let state: HQState = createInitialState();
      const ops: OpEntry[] = [];
      for (let i = 0; i < 220; i++) {
        const tab = i % 2 === 0 ? 'A' : 'B';
        const title = `Case${tab}${String(Math.floor(i / 2)).padStart(3, '0')}`;
        const task = makeTask({
          id: `tsk-${tab}-${i}`,
          title,
          date: '2027-01-01',
          startTime: '10:00',
          endTime: '10:30',
        });
        const nextState: HQState = {
          ...state,
          revision: state.revision + 1,
          updatedAt: new Date(1798790400000 + i * 1000).toISOString(),
          tasks: [...state.tasks, task],
        };
        const op = buildCompactOpForMutation({
          opId: `op-${tab}-${i}`,
          seq: i + 1,
          connectionId: 'local',
          baseRevision: 1,
          prevState: state,
          nextState,
          createdAt: nextState.updatedAt,
        });
        expect(op.action).toBe('upsert');
        expect(op.entityType).toBe('tasks');
        expect(op.entityId).toBe(task.id);
        ops.push(op);
        state = nextState;
      }

      const compacted = compactPendingOpsForStorage(ops);
      expect(compacted.length).toBe(220);
      expect(new Set(compacted.map((o) => o.opId)).size).toBe(220);

      const serializedLen = JSON.stringify(compacted).length;
      // Previously 6,154,998 chars; now well under 200,000 chars!
      expect(serializedLen).toBeLessThan(200_000);

      // Replay all 220 compact ops onto empty remote state -> all 220 tasks restored
      const remoteBase: HQState = { ...createInitialState(), tasks: [] };
      const replayed = applyPendingOpsToSnapshot(remoteBase, compacted);
      expect(replayed.state.tasks.length).toBe(220);
    });

    it('compacts multiple legacy state_snapshot ops without losing any opId', () => {
      const s1 = createInitialState();
      const s2: HQState = {
        ...s1,
        revision: 2,
        tasks: [makeTask({ id: 't1', title: 'One' })],
      };
      const s3: HQState = {
        ...s2,
        revision: 3,
        tasks: [makeTask({ id: 't1', title: 'One' }), makeTask({ id: 't2', title: 'Two' })],
      };
      const rawOps: OpEntry[] = [
        {
          opId: 'snap-1',
          seq: 1,
          connectionId: 'local',
          baseRevision: 1,
          entityType: 'state',
          entityId: 'local-mutation',
          action: 'state_snapshot',
          fields: { snapshot: s2 },
          createdAt: '2027-01-01T00:00:01Z',
        },
        {
          opId: 'snap-2',
          seq: 2,
          connectionId: 'local',
          baseRevision: 1,
          entityType: 'state',
          entityId: 'local-mutation',
          action: 'state_snapshot',
          fields: { snapshot: s3 },
          createdAt: '2027-01-01T00:00:02Z',
        },
      ];
      const compacted = compactPendingOpsForStorage(rawOps);
      expect(compacted.map((o) => o.opId)).toEqual(['snap-1', 'snap-2']);
      expect(compacted[0].fields).toBeUndefined();
      expect(compacted[1].fields?.snapshot).toBeTruthy();

      const replayed = applyPendingOpsToSnapshot({ ...createInitialState(), tasks: [] }, compacted);
      expect(replayed.state.tasks.map((t) => t.id)).toEqual(['t1', 't2']);
    });

    it('reports mirror write failure, detects divergence on reload, heals on retry, and clears only ACKed opIds', async () => {
      const storageMap = installMockLocalStorage({ failKey: JOURNAL_KEY_V2 });
      const base = createInitialState();
      const t1 = makeTask({ id: 't1', title: 'Task 1' });
      const t2 = makeTask({ id: 't2', title: 'Task 2' });
      const st: HQState = { ...base, revision: 3, tasks: [t1, t2] };

      const rec: LocalDatabaseRecord = {
        schemaVersion: STATE_SCHEMA_VERSION,
        connectionId: 'local',
        isDemo: false,
        serverRevision: 1,
        localSeq: 2,
        state: st,
        pendingOps: [
          {
            opId: 'op-1',
            seq: 1,
            connectionId: 'local',
            baseRevision: 1,
            entityType: 'tasks',
            entityId: 't1',
            action: 'upsert',
            fields: { item: t1 },
            createdAt: '2027-01-01T00:00:01Z',
          },
          {
            opId: 'op-2',
            seq: 2,
            connectionId: 'local',
            baseRevision: 1,
            entityType: 'tasks',
            entityId: 't2',
            action: 'upsert',
            fields: { item: t2 },
            createdAt: '2027-01-01T00:00:02Z',
          },
        ],
        conflicts: [],
        restoredIds: [],
        ackedOpIds: [],
        lastSyncedAt: null,
      };

      // 1. Mirror fails on JOURNAL_KEY_V2 -> returns ok:false, mirrorOk:false
      const failRes = await persistLocalTransaction(rec);
      expect(failRes.ok).toBe(false);
      expect(failRes.mirrorOk).toBe(false);
      expect(failRes.error).toContain('Недостаточно прав или места');

      // 2. Reload check: mirror is missing op-1, op-2 -> divergence detected!
      const mirrorAfterFail = readLatestLocalRecordSync({
        endpointUrl: '',
        secretKey: '',
        theme: 'system',
      });
      expect(hasLocalMirrorDivergence(rec, mirrorAfterFail)).toBe(true);

      // 3. Quota freed -> retry heals mirror cleanly
      installMockLocalStorage();
      const healRes = await persistLocalTransaction(rec);
      expect(healRes.ok).toBe(true);
      expect(healRes.mirrorOk).toBe(true);
      const mirrorAfterHeal = readLatestLocalRecordSync({
        endpointUrl: '',
        secretKey: '',
        theme: 'system',
      });
      expect(hasLocalMirrorDivergence(rec, mirrorAfterHeal)).toBe(false);
      expect(mirrorAfterHeal?.pendingOps.map((o) => o.opId)).toEqual(['op-1', 'op-2']);

      // 4. ACK only op-1 -> op-2 stays intact, op-1 removed
      const ackRes = await persistLocalTransaction(
        { ...rec, localSeq: 3 },
        { ackedOpIds: ['op-1'], connectionId: 'local' }
      );
      expect(ackRes.ok).toBe(true);
      expect(ackRes.committed?.pendingOps.map((o) => o.opId)).toEqual(['op-2']);
      const mirrorAfterAck = readLatestLocalRecordSync({
        endpointUrl: '',
        secretKey: '',
        theme: 'system',
      });
      expect(mirrorAfterAck?.pendingOps.map((o) => o.opId)).toEqual(['op-2']);
      expect(storageMap.size).toBeGreaterThanOrEqual(0);
    });

    it('mergeLocalRecords preserves all opIds across concurrent tabs while compacting snapshots', () => {
      const base = createInitialState();
      const tA = makeTask({ id: 'tA', title: 'From Tab A' });
      const tB = makeTask({ id: 'tB', title: 'From Tab B' });
      const recA: LocalDatabaseRecord = {
        schemaVersion: STATE_SCHEMA_VERSION,
        connectionId: 'local',
        isDemo: false,
        serverRevision: 1,
        localSeq: 1,
        state: { ...base, revision: 2, tasks: [tA] },
        pendingOps: [
          {
            opId: 'op-A',
            seq: 1,
            connectionId: 'local',
            baseRevision: 1,
            entityType: 'tasks',
            entityId: 'tA',
            action: 'upsert',
            fields: { item: tA },
            createdAt: '2027-01-01T00:00:01Z',
          },
        ],
        conflicts: [],
        restoredIds: [],
        ackedOpIds: [],
        lastSyncedAt: null,
      };
      const recB: LocalDatabaseRecord = {
        ...recA,
        localSeq: 2,
        state: { ...base, revision: 2, tasks: [tB] },
        pendingOps: [
          {
            opId: 'op-B',
            seq: 2,
            connectionId: 'local',
            baseRevision: 1,
            entityType: 'tasks',
            entityId: 'tB',
            action: 'upsert',
            fields: { item: tB },
            createdAt: '2027-01-01T00:00:02Z',
          },
        ],
      };
      const merged = mergeLocalRecords(recA, recB);
      expect(merged.pendingOps.map((o) => o.opId)).toEqual(['op-A', 'op-B']);
      expect(merged.state.tasks.map((t) => t.id).sort()).toEqual(['tA', 'tB']);
    });
  });

  describe('5. Local replay for habitLogs & calendar URLs (compact ops + legacy state_snapshot)', () => {
    it('emits compact habit_log op for check & uncheck and replays over delayed push response', () => {
      const day = '2027-01-01';
      const habitId = 'hh';
      const t0 = '2027-01-01T10:00:00.000Z';
      const t1 = '2027-01-01T10:00:05.000Z';
      const prev: HQState = { ...createInitialState(), habitLogs: {}, habitLogsUpdatedAt: {} };

      // 1. Check habit -> emits compact habit_log op
      const checked: HQState = {
        ...prev,
        revision: prev.revision + 1,
        updatedAt: t0,
        habitLogs: { [day]: [habitId] },
        habitLogsUpdatedAt: { [day]: t0, [`${day}|${habitId}`]: t0 },
      };
      const checkOp = buildCompactOpForMutation({
        opId: 'op-habit-check',
        seq: 1,
        connectionId: 'local',
        baseRevision: prev.revision,
        prevState: prev,
        nextState: checked,
        createdAt: t0,
      });
      expect(checkOp.action).toBe('habit_log');
      expect(checkOp.entityType).toBe('habitLogs');
      expect(checkOp.fields?.done).toBe(true);

      // Delayed server ACK returns older/empty habitLogs -> replay preserves checked habit
      const remoteEmpty: HQState = { ...prev, revision: prev.revision + 1 };
      const afterCheck = applyPendingOpsToSnapshot(
        remoteEmpty,
        compactPendingOpsForStorage([checkOp]),
        t0
      );
      expect(afterCheck.state.habitLogs[day]).toContain(habitId);

      // 2. Uncheck habit -> emits compact habit_log(done:false) and clears remote habit
      const unchecked: HQState = {
        ...checked,
        revision: checked.revision + 1,
        updatedAt: t1,
        habitLogs: { [day]: [] },
        habitLogsUpdatedAt: { [day]: t1, [`${day}|${habitId}`]: t1 },
      };
      const uncheckOp = buildCompactOpForMutation({
        opId: 'op-habit-uncheck',
        seq: 2,
        connectionId: 'local',
        baseRevision: checked.revision,
        prevState: checked,
        nextState: unchecked,
        createdAt: t1,
      });
      expect(uncheckOp.action).toBe('habit_log');
      expect(uncheckOp.fields?.done).toBe(false);

      const afterUncheck = applyPendingOpsToSnapshot(
        checked,
        compactPendingOpsForStorage([uncheckOp]),
        t1
      );
      expect(afterUncheck.state.habitLogs[day] || []).not.toContain(habitId);
    });

    it('preserves independent remote habits on the same day, different days, and respects newer remote toggle', () => {
      const day1 = '2027-01-01';
      const day2 = '2027-01-02';
      const t1 = '2027-01-01T10:00:01.000Z';
      const t2 = '2027-01-01T10:00:02.000Z';
      const base: HQState = { ...createInitialState(), habitLogs: {}, habitLogsUpdatedAt: {} };

      const localNext: HQState = {
        ...base,
        revision: base.revision + 1,
        updatedAt: t1,
        habitLogs: { [day1]: ['h1'] },
        habitLogsUpdatedAt: { [day1]: t1, [`${day1}|h1`]: t1 },
      };
      const opH1 = buildCompactOpForMutation({
        opId: 'op-h1',
        seq: 1,
        connectionId: 'local',
        baseRevision: base.revision,
        prevState: base,
        nextState: localNext,
        createdAt: t1,
      });

      // Remote has h2 on same day1 (newer t2) + h3 on different day2
      const remote: HQState = {
        ...base,
        revision: base.revision + 2,
        updatedAt: t2,
        habitLogs: { [day1]: ['h2'], [day2]: ['h3'] },
        habitLogsUpdatedAt: {
          [day1]: t2,
          [`${day1}|h2`]: t2,
          [day2]: t2,
          [`${day2}|h3`]: t2,
        },
      };

      const replayed = applyPendingOpsToSnapshot(remote, [opH1], t2);
      expect(replayed.state.habitLogs[day1].sort()).toEqual(['h1', 'h2']);
      expect(replayed.state.habitLogs[day2]).toEqual(['h3']);

      // Stale local op for h1 (t1) must NOT overwrite newer remote uncheck of h1 (t2)
      const remoteUncheckedH1: HQState = {
        ...base,
        revision: base.revision + 3,
        updatedAt: t2,
        habitLogs: { [day1]: [] },
        habitLogsUpdatedAt: { [day1]: t2, [`${day1}|h1`]: t2 },
      };
      const replayedStale = applyPendingOpsToSnapshot(remoteUncheckedH1, [opH1], t2);
      expect(replayedStale.state.habitLogs[day1]).toEqual([]);
    });

    it('emits compact calendar_urls op for set, partial update, and intentional clear to empty string', () => {
      const t1 = '2027-01-01T10:00:01.000Z';
      const t2 = '2027-01-01T10:00:02.000Z';
      const t3 = '2027-01-01T10:00:03.000Z';
      const base: HQState = {
        ...createInitialState(),
        icsUrl: '',
        extraIcsUrl: '',
        calendarUrlsUpdatedAt: undefined,
      };

      // 1. Set primary icsUrl only -> preserves remote extraIcsUrl
      const next1: HQState = {
        ...base,
        revision: base.revision + 1,
        icsUrl: 'https://calendar.invalid/primary.ics',
        calendarUrlsUpdatedAt: t1,
      };
      const op1 = buildCompactOpForMutation({
        opId: 'op-url-1',
        seq: 1,
        connectionId: 'local',
        baseRevision: base.revision,
        prevState: base,
        nextState: next1,
        createdAt: t1,
      });
      expect(op1.action).toBe('calendar_urls');
      expect(op1.fields?.icsUrl).toBe('https://calendar.invalid/primary.ics');
      expect('extraIcsUrl' in (op1.fields || {})).toBe(false);

      const remoteWithExtra: HQState = {
        ...base,
        revision: base.revision + 1,
        extraIcsUrl: 'https://calendar.invalid/remote-extra.ics',
      };
      const after1 = applyPendingOpsToSnapshot(remoteWithExtra, [op1], t1);
      expect(after1.state.icsUrl).toBe('https://calendar.invalid/primary.ics');
      expect(after1.state.extraIcsUrl).toBe('https://calendar.invalid/remote-extra.ics');

      // 2. Intentionally clear icsUrl to '' and set extraIcsUrl
      const next2: HQState = {
        ...next1,
        revision: next1.revision + 1,
        icsUrl: '',
        extraIcsUrl: 'https://calendar.invalid/second.ics',
        calendarUrlsUpdatedAt: t2,
      };
      const op2 = buildCompactOpForMutation({
        opId: 'op-url-2',
        seq: 2,
        connectionId: 'local',
        baseRevision: next1.revision,
        prevState: next1,
        nextState: next2,
        createdAt: t2,
      });
      expect(op2.action).toBe('calendar_urls');
      expect(op2.fields?.icsUrl).toBe('');
      expect(op2.fields?.extraIcsUrl).toBe('https://calendar.invalid/second.ics');

      const after2 = applyPendingOpsToSnapshot(after1.state, [op2], t2);
      expect(after2.state.icsUrl).toBe('');
      expect(after2.state.extraIcsUrl).toBe('https://calendar.invalid/second.ics');

      // 3. Stale local calendar_urls op (t1) must NOT overwrite newer remote URL (t3)
      const remoteNewer: HQState = {
        ...base,
        revision: base.revision + 5,
        icsUrl: 'https://calendar.invalid/newer-remote.ics',
        calendarUrlsUpdatedAt: t3,
      };
      const afterStale = applyPendingOpsToSnapshot(remoteNewer, [op1], t3);
      expect(afterStale.state.icsUrl).toBe('https://calendar.invalid/newer-remote.ics');
    });

    it('replays legacy state_snapshot ops for habitLogs (check/uncheck) and calendar URLs (set/clear) without wiping remote edits', () => {
      const day1 = '2027-01-01';
      const day2 = '2027-01-02';
      const t1 = '2027-01-01T10:00:01.000Z';
      const t2 = '2027-01-01T10:00:02.000Z';
      const base: HQState = { ...createInitialState(), habitLogs: {}, habitLogsUpdatedAt: {}, icsUrl: '', extraIcsUrl: '' };

      // Legacy snapshot: checks h1 on day1, unchecks h0 on day1, sets icsUrl, clears extraIcsUrl
      const snapState: HQState = {
        ...base,
        revision: 3,
        updatedAt: t2,
        habitLogs: { [day1]: ['h1'] },
        habitLogsUpdatedAt: {
          [day1]: t2,
          [`${day1}|h1`]: t2,
          [`${day1}|h0`]: t2,
        },
        icsUrl: 'https://calendar.invalid/legacy.ics',
        extraIcsUrl: '',
        calendarUrlsUpdatedAt: t2,
      };
      const legacyOp: OpEntry = {
        opId: 'legacy-snap-1',
        seq: 1,
        connectionId: 'local',
        baseRevision: 1,
        entityType: 'state',
        entityId: 'local-mutation',
        action: 'state_snapshot',
        fields: { snapshot: snapState },
        createdAt: t2,
      };

      // Remote has h0 (older t1), independent h2 on day1 (t2), h3 on day2 (t1), and older URLs (t1)
      const remote: HQState = {
        ...base,
        revision: 4,
        updatedAt: t2,
        habitLogs: { [day1]: ['h0', 'h2'], [day2]: ['h3'] },
        habitLogsUpdatedAt: {
          [day1]: t2,
          [`${day1}|h0`]: t1,
          [`${day1}|h2`]: t2,
          [day2]: t1,
          [`${day2}|h3`]: t1,
        },
        icsUrl: 'https://calendar.invalid/old.ics',
        extraIcsUrl: 'https://calendar.invalid/old-extra.ics',
        calendarUrlsUpdatedAt: t1,
      };

      const replayed = applyPendingOpsToSnapshot(remote, [legacyOp], t2);
      expect(replayed.state.habitLogs[day1].sort()).toEqual(['h1', 'h2']);
      expect(replayed.state.habitLogs[day1]).not.toContain('h0');
      expect(replayed.state.habitLogs[day2]).toEqual(['h3']);
      expect(replayed.state.icsUrl).toBe('https://calendar.invalid/legacy.ics');
      expect(replayed.state.extraIcsUrl).toBe('');
    });

    it('handles mixed queue (task + habit + URL), partial ACK, reconnect replay, and outgoing second push payload', async () => {
      installMockLocalStorage();
      const day = '2027-01-01';
      const t1 = '2027-01-01T10:00:01.000Z';
      const t2 = '2027-01-01T10:00:02.000Z';
      const t3 = '2027-01-01T10:00:03.000Z';

      const s0: HQState = { ...createInitialState(), tasks: [], habitLogs: {}, habitLogsUpdatedAt: {}, icsUrl: '' };
      const task1 = makeTask({ id: 't-mix-1', title: 'Mixed Task', updatedAt: t1 });
      const s1: HQState = { ...s0, revision: 2, updatedAt: t1, tasks: [task1] };
      const opTask = buildCompactOpForMutation({
        opId: 'op-mix-task',
        seq: 1,
        connectionId: 'local',
        baseRevision: 1,
        prevState: s0,
        nextState: s1,
        createdAt: t1,
      });

      const s2: HQState = {
        ...s1,
        revision: 3,
        updatedAt: t2,
        habitLogs: { [day]: ['hh'] },
        habitLogsUpdatedAt: { [day]: t2, [`${day}|hh`]: t2 },
      };
      const opHabit = buildCompactOpForMutation({
        opId: 'op-mix-habit',
        seq: 2,
        connectionId: 'local',
        baseRevision: 1,
        prevState: s1,
        nextState: s2,
        createdAt: t2,
      });

      const s3: HQState = {
        ...s2,
        revision: 4,
        updatedAt: t3,
        icsUrl: 'https://calendar.invalid/mixed.ics',
        calendarUrlsUpdatedAt: t3,
      };
      const opUrl = buildCompactOpForMutation({
        opId: 'op-mix-url',
        seq: 3,
        connectionId: 'local',
        baseRevision: 1,
        prevState: s2,
        nextState: s3,
        createdAt: t3,
      });

      expect([opTask.action, opHabit.action, opUrl.action]).toEqual([
        'upsert',
        'habit_log',
        'calendar_urls',
      ]);

      // Persist all 3 ops locally, then simulate delayed push #1 ACKing ONLY op-mix-task
      const recAll: LocalDatabaseRecord = {
        schemaVersion: STATE_SCHEMA_VERSION,
        connectionId: 'local',
        isDemo: false,
        serverRevision: 1,
        localSeq: 3,
        state: s3,
        pendingOps: compactPendingOpsForStorage([opTask, opHabit, opUrl]),
        conflicts: [],
        restoredIds: [],
        ackedOpIds: [],
        lastSyncedAt: null,
      };
      await persistLocalTransaction(recAll);

      // Server returns rev 2 with task1 only (no habit, no URL) and confirms only op-mix-task
      const serverAfterPush1: HQState = { ...s1, revision: 2 };
      const remainingAfterPush1 = recAll.pendingOps.filter((o) => o.opId !== 'op-mix-task');
      const replayedAfterPush1 = applyPendingOpsToSnapshot(serverAfterPush1, remainingAfterPush1, t3);

      // Outgoing second push state MUST contain task1 + habit 'hh' + icsUrl!
      expect(replayedAfterPush1.state.tasks.some((t) => t.id === 't-mix-1')).toBe(true);
      expect(replayedAfterPush1.state.habitLogs[day]).toContain('hh');
      expect(replayedAfterPush1.state.icsUrl).toBe('https://calendar.invalid/mixed.ics');

      // Commit partial ACK and verify reload preserves remaining 2 unconfirmed ops + state
      const ackCommit = await persistLocalTransaction(
        {
          ...recAll,
          serverRevision: 2,
          state: replayedAfterPush1.state,
          pendingOps: remainingAfterPush1,
        },
        { ackedOpIds: ['op-mix-task'], connectionId: 'local' }
      );
      expect(ackCommit.ok).toBe(true);
      const reloaded = readLatestLocalRecordSync({ endpointUrl: '', secretKey: '', theme: 'system' });
      expect(reloaded?.pendingOps.map((o) => o.opId)).toEqual(['op-mix-habit', 'op-mix-url']);
      expect(reloaded?.state.habitLogs[day]).toContain('hh');
      expect(reloaded?.state.icsUrl).toBe('https://calendar.invalid/mixed.ics');
    });
  });

  describe('6. Independent calendar URL merge, conflicts, legacy journals, ACK & redaction', () => {
    const t = (m: number) => new Date(Date.UTC(2027, 0, 1, 10, m)).toISOString();

    const makeBaseUrls = (): HQState => ({
      ...createInitialState(),
      icsUrl: 'https://a.invalid/old.ics',
      extraIcsUrl: 'https://b.invalid/old.ics',
      icsUrlUpdatedAt: t(0),
      extraIcsUrlUpdatedAt: t(0),
      calendarUrlsUpdatedAt: t(0),
      updatedAt: t(0),
    });

    it('replays older primary edit over newer remote secondary without dropping either or bumping timestamp', () => {
      const base = makeBaseUrls();
      const localA: HQState = {
        ...base,
        icsUrl: 'https://a.invalid/new.ics',
        icsUrlUpdatedAt: t(1),
        calendarUrlsUpdatedAt: t(1),
        updatedAt: t(1),
      };
      const remoteB: HQState = {
        ...base,
        extraIcsUrl: 'https://b.invalid/new.ics',
        extraIcsUrlUpdatedAt: t(2),
        calendarUrlsUpdatedAt: t(2),
        updatedAt: t(2),
      };
      const opA = buildCompactOpForMutation({
        opId: 'op-cal-a',
        seq: 1,
        connectionId: 'local',
        baseRevision: 1,
        prevState: base,
        nextState: localA,
        createdAt: t(1),
      });
      expect(opA.fields?.baseIcsUrl).toBe('https://a.invalid/old.ics');

      // Also works against a legacy remote that only has shared calendarUrlsUpdatedAt = t(2)
      const legacyRemoteB: HQState = {
        ...remoteB,
        icsUrlUpdatedAt: undefined,
        extraIcsUrlUpdatedAt: undefined,
      };
      const resLegacy = applyPendingOpsToSnapshot(legacyRemoteB, compactPendingOpsForStorage([opA]), t(5));
      expect([resLegacy.state.icsUrl, resLegacy.state.extraIcsUrl]).toEqual([
        'https://a.invalid/new.ics',
        'https://b.invalid/new.ics',
      ]);
      expect(resLegacy.conflicts).toHaveLength(0);
      expect(resLegacy.state.calendarUrlsUpdatedAt).toBe(t(2));

      const resPerField = applyPendingOpsToSnapshot(remoteB, compactPendingOpsForStorage([opA]), t(5));
      expect([resPerField.state.icsUrl, resPerField.state.extraIcsUrl]).toEqual([
        'https://a.invalid/new.ics',
        'https://b.invalid/new.ics',
      ]);
      expect(resPerField.conflicts).toHaveLength(0);
      expect(resPerField.state.icsUrlUpdatedAt).toBe(t(1));
      expect(resPerField.state.extraIcsUrlUpdatedAt).toBe(t(2));
      expect(resPerField.state.calendarUrlsUpdatedAt).toBe(t(2));
    });

    it('replays newer secondary edit over older remote primary', () => {
      const base = makeBaseUrls();
      const remoteA: HQState = {
        ...base,
        icsUrl: 'https://a.invalid/new.ics',
        icsUrlUpdatedAt: t(1),
        calendarUrlsUpdatedAt: t(1),
        updatedAt: t(1),
      };
      const localB: HQState = {
        ...base,
        extraIcsUrl: 'https://b.invalid/new.ics',
        extraIcsUrlUpdatedAt: t(2),
        calendarUrlsUpdatedAt: t(2),
        updatedAt: t(2),
      };
      const opB = buildCompactOpForMutation({
        opId: 'op-cal-b',
        seq: 2,
        connectionId: 'local',
        baseRevision: 1,
        prevState: base,
        nextState: localB,
        createdAt: t(2),
      });
      const res = applyPendingOpsToSnapshot(remoteA, compactPendingOpsForStorage([opB]), t(5));
      expect([res.state.icsUrl, res.state.extraIcsUrl]).toEqual([
        'https://a.invalid/new.ics',
        'https://b.invalid/new.ics',
      ]);
      expect(res.conflicts).toHaveLength(0);
      expect(res.state.calendarUrlsUpdatedAt).toBe(t(2));
    });

    it('treats empty string as intentional deletion for secondary over newer primary and vice versa', () => {
      const base = makeBaseUrls();
      const clearExtra: HQState = {
        ...base,
        extraIcsUrl: '',
        extraIcsUrlUpdatedAt: t(2),
        calendarUrlsUpdatedAt: t(2),
        updatedAt: t(2),
      };
      const opClearExtra = buildCompactOpForMutation({
        opId: 'op-clear-extra',
        seq: 2,
        connectionId: 'local',
        baseRevision: 1,
        prevState: base,
        nextState: clearExtra,
        createdAt: t(2),
      });
      const newerPrimary: HQState = {
        ...base,
        icsUrl: 'https://a.invalid/new.ics',
        icsUrlUpdatedAt: t(3),
        calendarUrlsUpdatedAt: t(3),
        updatedAt: t(3),
      };
      const res1 = applyPendingOpsToSnapshot(newerPrimary, [opClearExtra], t(5));
      expect([res1.state.icsUrl, res1.state.extraIcsUrl]).toEqual(['https://a.invalid/new.ics', '']);
      expect(res1.conflicts).toHaveLength(0);

      const clearPrimary: HQState = {
        ...base,
        icsUrl: '',
        icsUrlUpdatedAt: t(1),
        calendarUrlsUpdatedAt: t(1),
        updatedAt: t(1),
      };
      const opClearPrimary = buildCompactOpForMutation({
        opId: 'op-clear-primary',
        seq: 1,
        connectionId: 'local',
        baseRevision: 1,
        prevState: base,
        nextState: clearPrimary,
        createdAt: t(1),
      });
      const newerSecondary: HQState = {
        ...base,
        extraIcsUrl: 'https://b.invalid/new.ics',
        extraIcsUrlUpdatedAt: t(4),
        calendarUrlsUpdatedAt: t(4),
        updatedAt: t(4),
      };
      const res2 = applyPendingOpsToSnapshot(newerSecondary, [opClearPrimary], t(5));
      expect([res2.state.icsUrl, res2.state.extraIcsUrl]).toEqual(['', 'https://b.invalid/new.ics']);
      expect(res2.conflicts).toHaveLength(0);
    });

    it('merges both directions with mergeLocalStates and legacy states + ops with mergeLocalRecords', () => {
      const base = makeBaseUrls();
      const a: HQState = {
        ...base,
        icsUrl: 'https://a.invalid/new.ics',
        icsUrlUpdatedAt: t(1),
        calendarUrlsUpdatedAt: t(1),
        updatedAt: t(1),
      };
      const b: HQState = {
        ...base,
        extraIcsUrl: 'https://b.invalid/new.ics',
        extraIcsUrlUpdatedAt: t(2),
        calendarUrlsUpdatedAt: t(2),
        updatedAt: t(2),
      };
      const ab = mergeLocalStates(a, b);
      const ba = mergeLocalStates(b, a);
      expect([ab.icsUrl, ab.extraIcsUrl]).toEqual(['https://a.invalid/new.ics', 'https://b.invalid/new.ics']);
      expect([ba.icsUrl, ba.extraIcsUrl]).toEqual(['https://a.invalid/new.ics', 'https://b.invalid/new.ics']);
      expect(ab.icsUrlUpdatedAt).toBe(t(1));
      expect(ab.extraIcsUrlUpdatedAt).toBe(t(2));
      expect(ab.calendarUrlsUpdatedAt).toBe(t(2));

      // Even if tab snapshots themselves lack per-field timestamps, pending calendar_urls ops recover both
      const legacyBase: HQState = {
        ...base,
        icsUrlUpdatedAt: undefined,
        extraIcsUrlUpdatedAt: undefined,
      };
      const legacyA: HQState = {
        ...legacyBase,
        icsUrl: 'https://a.invalid/new.ics',
        calendarUrlsUpdatedAt: t(1),
        updatedAt: t(1),
      };
      const legacyB: HQState = {
        ...legacyBase,
        extraIcsUrl: 'https://b.invalid/new.ics',
        calendarUrlsUpdatedAt: t(2),
        updatedAt: t(2),
      };
      const opA = buildCompactOpForMutation({
        opId: 'op-tab-a',
        seq: 1,
        connectionId: 'local',
        baseRevision: 1,
        prevState: legacyBase,
        nextState: legacyA,
        createdAt: t(1),
      });
      const opB = buildCompactOpForMutation({
        opId: 'op-tab-b',
        seq: 2,
        connectionId: 'local',
        baseRevision: 1,
        prevState: legacyBase,
        nextState: legacyB,
        createdAt: t(2),
      });
      const recA: LocalDatabaseRecord = {
        schemaVersion: STATE_SCHEMA_VERSION,
        connectionId: 'local',
        isDemo: false,
        serverRevision: 1,
        localSeq: 1,
        state: legacyA,
        pendingOps: [opA],
        conflicts: [],
        restoredIds: [],
        ackedOpIds: [],
        lastSyncedAt: null,
      };
      const recB: LocalDatabaseRecord = {
        ...recA,
        localSeq: 2,
        state: legacyB,
        pendingOps: [opB],
      };
      const merged = mergeLocalRecords(recA, recB);
      expect([merged.state.icsUrl, merged.state.extraIcsUrl]).toEqual([
        'https://a.invalid/new.ics',
        'https://b.invalid/new.ics',
      ]);
      expect(merged.conflicts).toHaveLength(0);
    });

    it('resolves same-field conflicts deterministically and always records SyncConflict', () => {
      const base = makeBaseUrls();
      const localNew: HQState = {
        ...base,
        icsUrl: 'https://a.invalid/local.ics',
        icsUrlUpdatedAt: t(1),
        calendarUrlsUpdatedAt: t(1),
      };
      const opLocal = buildCompactOpForMutation({
        opId: 'op-same-1',
        seq: 1,
        connectionId: 'local',
        baseRevision: 1,
        prevState: base,
        nextState: localNew,
        createdAt: t(1),
      });

      // Newer remote clears same field -> remote wins + conflict
      const remoteNewerClear: HQState = {
        ...base,
        icsUrl: '',
        icsUrlUpdatedAt: t(3),
        calendarUrlsUpdatedAt: t(3),
      };
      const resRemoteWins = applyPendingOpsToSnapshot(remoteNewerClear, [opLocal], t(5));
      expect(resRemoteWins.state.icsUrl).toBe('');
      expect(resRemoteWins.conflicts).toHaveLength(1);
      expect(resRemoteWins.conflicts[0].entityType).toBe('settings');
      expect(resRemoteWins.conflicts[0].field).toBe('icsUrl');

      // Older remote edit -> newer local wins + conflict
      const opLocalNewer = buildCompactOpForMutation({
        opId: 'op-same-2',
        seq: 2,
        connectionId: 'local',
        baseRevision: 1,
        prevState: base,
        nextState: { ...localNew, icsUrlUpdatedAt: t(4), calendarUrlsUpdatedAt: t(4) },
        createdAt: t(4),
      });
      const remoteOlder: HQState = {
        ...base,
        icsUrl: 'https://a.invalid/remote-older.ics',
        icsUrlUpdatedAt: t(2),
        calendarUrlsUpdatedAt: t(2),
      };
      const resLocalWins = applyPendingOpsToSnapshot(remoteOlder, [opLocalNewer], t(5));
      expect(resLocalWins.state.icsUrl).toBe('https://a.invalid/local.ics');
      expect(resLocalWins.conflicts).toHaveLength(1);

      // Equal timestamps -> local preserved + conflict
      const remoteTie: HQState = {
        ...base,
        icsUrl: 'https://a.invalid/remote-tie.ics',
        icsUrlUpdatedAt: t(1),
        calendarUrlsUpdatedAt: t(1),
      };
      const resTie = applyPendingOpsToSnapshot(remoteTie, [opLocal], t(5));
      expect(resTie.state.icsUrl).toBe('https://a.invalid/local.ics');
      expect(resTie.conflicts).toHaveLength(1);
    });

    it('handles sequential single-tab edits without false conflicts', () => {
      const s0 = makeBaseUrls();
      const s1: HQState = {
        ...s0,
        icsUrl: 'https://a.invalid/v1.ics',
        icsUrlUpdatedAt: t(1),
        calendarUrlsUpdatedAt: t(1),
      };
      const s2: HQState = {
        ...s1,
        icsUrl: 'https://a.invalid/v2.ics',
        icsUrlUpdatedAt: t(2),
        calendarUrlsUpdatedAt: t(2),
      };
      const op1 = buildCompactOpForMutation({
        opId: 'op-seq-1',
        seq: 1,
        connectionId: 'local',
        baseRevision: 1,
        prevState: s0,
        nextState: s1,
        createdAt: t(1),
      });
      const op2 = buildCompactOpForMutation({
        opId: 'op-seq-2',
        seq: 2,
        connectionId: 'local',
        baseRevision: 1,
        prevState: s1,
        nextState: s2,
        createdAt: t(2),
      });

      const replayed = applyPendingOpsToSnapshot(s0, [op1, op2], t(5));
      expect(replayed.state.icsUrl).toBe('https://a.invalid/v2.ics');
      expect(replayed.conflicts).toHaveLength(0);

      const rec1: LocalDatabaseRecord = {
        schemaVersion: STATE_SCHEMA_VERSION,
        connectionId: 'local',
        isDemo: false,
        serverRevision: 1,
        localSeq: 1,
        state: s1,
        pendingOps: [op1],
        conflicts: [],
        restoredIds: [],
        ackedOpIds: [],
        lastSyncedAt: null,
      };
      const rec2: LocalDatabaseRecord = {
        ...rec1,
        localSeq: 2,
        state: s2,
        pendingOps: [op1, op2],
      };
      const merged = mergeLocalRecords(rec1, rec2);
      expect(merged.state.icsUrl).toBe('https://a.invalid/v2.ics');
      expect(merged.conflicts).toHaveLength(0);
    });

    it('handles swapping URLs and simultaneous clear of both URLs', () => {
      const base = makeBaseUrls();
      const swapped: HQState = {
        ...base,
        icsUrl: base.extraIcsUrl,
        extraIcsUrl: base.icsUrl,
        icsUrlUpdatedAt: t(1),
        extraIcsUrlUpdatedAt: t(1),
        calendarUrlsUpdatedAt: t(1),
      };
      const opSwap = buildCompactOpForMutation({
        opId: 'op-swap',
        seq: 1,
        connectionId: 'local',
        baseRevision: 1,
        prevState: base,
        nextState: swapped,
        createdAt: t(1),
      });
      const resSwap = applyPendingOpsToSnapshot(base, [opSwap], t(5));
      expect([resSwap.state.icsUrl, resSwap.state.extraIcsUrl]).toEqual([
        base.extraIcsUrl,
        base.icsUrl,
      ]);
      expect(resSwap.conflicts).toHaveLength(0);

      const cleared: HQState = {
        ...base,
        icsUrl: '',
        extraIcsUrl: '',
        icsUrlUpdatedAt: t(2),
        extraIcsUrlUpdatedAt: t(2),
        calendarUrlsUpdatedAt: t(2),
      };
      const opClearBoth = buildCompactOpForMutation({
        opId: 'op-clear-both',
        seq: 2,
        connectionId: 'local',
        baseRevision: 1,
        prevState: base,
        nextState: cleared,
        createdAt: t(2),
      });
      const resClear = applyPendingOpsToSnapshot(base, [opClearBoth], t(5));
      expect([resClear.state.icsUrl, resClear.state.extraIcsUrl]).toEqual(['', '']);
      expect(resClear.conflicts).toHaveLength(0);
    });

    it('handles legacy journals without base values and legacy state_snapshot with/without baseCalendarUrls', () => {
      const legacyOpNoBase: OpEntry = {
        opId: 'legacy-url-op',
        seq: 1,
        connectionId: 'local',
        baseRevision: 1,
        entityType: 'settings',
        entityId: 'calendar-urls',
        action: 'calendar_urls',
        fields: {
          icsUrl: 'https://a.invalid/legacy-local.ics',
          updatedAt: t(1),
        },
        createdAt: t(1),
      };
      const remoteLegacyNewer: HQState = {
        ...makeBaseUrls(),
        icsUrlUpdatedAt: undefined,
        extraIcsUrlUpdatedAt: undefined,
        extraIcsUrl: 'https://b.invalid/remote.ics',
        calendarUrlsUpdatedAt: t(2),
      };
      const resUncertain = applyPendingOpsToSnapshot(remoteLegacyNewer, [legacyOpNoBase], t(5));
      expect(resUncertain.state.icsUrl).toBe('https://a.invalid/old.ics');
      expect(resUncertain.conflicts).toHaveLength(1);
      expect(resUncertain.conflicts[0].localValue).toBe('https://a.invalid/legacy-local.ics');

      const remoteLegacyTie: HQState = {
        ...remoteLegacyNewer,
        calendarUrlsUpdatedAt: t(1),
      };
      const resTie = applyPendingOpsToSnapshot(remoteLegacyTie, [legacyOpNoBase], t(5));
      expect(resTie.state.icsUrl).toBe('https://a.invalid/legacy-local.ics');
      expect(resTie.conflicts).toHaveLength(1);

      // Legacy state_snapshot WITH baseCalendarUrls resolves cleanly with zero conflicts
      const base = makeBaseUrls();
      const snapWithBase: OpEntry = {
        opId: 'snap-with-base',
        seq: 1,
        connectionId: 'local',
        baseRevision: 1,
        entityType: 'state',
        entityId: 'local-mutation',
        action: 'state_snapshot',
        fields: {
          snapshot: {
            ...base,
            icsUrl: 'https://a.invalid/new.ics',
            icsUrlUpdatedAt: t(1),
            calendarUrlsUpdatedAt: t(1),
          },
          baseCalendarUrls: {
            icsUrl: base.icsUrl,
            extraIcsUrl: base.extraIcsUrl,
            icsUrlUpdatedAt: t(0),
            extraIcsUrlUpdatedAt: t(0),
            calendarUrlsUpdatedAt: t(0),
          },
        },
        createdAt: t(1),
      };
      const remoteB: HQState = {
        ...base,
        extraIcsUrl: 'https://b.invalid/new.ics',
        extraIcsUrlUpdatedAt: t(2),
        calendarUrlsUpdatedAt: t(2),
      };
      const resSnapBase = applyPendingOpsToSnapshot(remoteB, [snapWithBase], t(5));
      expect([resSnapBase.state.icsUrl, resSnapBase.state.extraIcsUrl]).toEqual([
        'https://a.invalid/new.ics',
        'https://b.invalid/new.ics',
      ]);
      expect(resSnapBase.conflicts).toHaveLength(0);

      // Legacy state_snapshot WITHOUT baseCalendarUrls + legacy remote -> emits conflict rather than silent drop
      const mergedLegacy = mergeCalendarUrlsStates(
        {
          icsUrl: 'https://a.invalid/old.ics',
          extraIcsUrl: 'https://b.invalid/new.ics',
          calendarUrlsUpdatedAt: t(2),
        },
        {
          icsUrl: 'https://a.invalid/new.ics',
          extraIcsUrl: 'https://b.invalid/old.ics',
          icsUrlUpdatedAt: t(1),
          calendarUrlsUpdatedAt: t(1),
        }
      );
      expect(mergedLegacy.conflicts.length).toBeGreaterThanOrEqual(1);
    });

    it('verifyCalendarUrlsPushAck catches dropped edits on legacy server ACK and allows clean deduped/newer ACK', () => {
      const base = makeBaseUrls();
      const localA: HQState = {
        ...base,
        icsUrl: 'https://a.invalid/new.ics',
        icsUrlUpdatedAt: t(1),
        calendarUrlsUpdatedAt: t(1),
      };
      const opA = buildCompactOpForMutation({
        opId: 'op-ack-a',
        seq: 1,
        connectionId: 'local',
        baseRevision: 1,
        prevState: base,
        nextState: localA,
        createdAt: t(1),
      });

      // Updated server applied both -> clean ACK
      const remoteApplied: HQState = {
        ...base,
        icsUrl: 'https://a.invalid/new.ics',
        extraIcsUrl: 'https://b.invalid/new.ics',
        icsUrlUpdatedAt: t(1),
        extraIcsUrlUpdatedAt: t(2),
        calendarUrlsUpdatedAt: t(2),
      };
      expect(verifyCalendarUrlsPushAck([opA], new Set(['op-ack-a']), remoteApplied)).toEqual({
        unappliedOpIds: [],
        conflicts: [],
      });

      // Legacy v19 server confirmed opId but silently dropped icsUrl (kept base)
      const remoteDroppedLegacy: HQState = {
        ...base,
        icsUrlUpdatedAt: undefined,
        extraIcsUrlUpdatedAt: undefined,
        extraIcsUrl: 'https://b.invalid/new.ics',
        calendarUrlsUpdatedAt: t(2),
      };
      const dropCheck = verifyCalendarUrlsPushAck([opA], new Set(['op-ack-a']), remoteDroppedLegacy);
      expect(dropCheck.unappliedOpIds).toEqual(['op-ack-a']);
      expect(dropCheck.conflicts).toHaveLength(1);
      expect(dropCheck.conflicts[0].field).toBe('icsUrl');

      // Deduped repeat ACK where a genuinely newer per-field remote edit superseded opA -> clean
      const remoteSuperseded: HQState = {
        ...base,
        icsUrl: 'https://a.invalid/v3.ics',
        icsUrlUpdatedAt: t(5),
        calendarUrlsUpdatedAt: t(5),
      };
      const dedupCheck = verifyCalendarUrlsPushAck([opA], new Set(['op-ack-a']), remoteSuperseded, {
        deduped: true,
      });
      expect(dedupCheck.unappliedOpIds).toEqual([]);
      expect(dedupCheck.conflicts).toHaveLength(0);

      // Multiple sequential calendar_urls ops in one batch (v1 -> v2) confirmed with v2 -> clean
      const localV2: HQState = {
        ...localA,
        icsUrl: 'https://a.invalid/v2.ics',
        icsUrlUpdatedAt: t(2),
        calendarUrlsUpdatedAt: t(2),
      };
      const opV2 = buildCompactOpForMutation({
        opId: 'op-ack-v2',
        seq: 2,
        connectionId: 'local',
        baseRevision: 1,
        prevState: localA,
        nextState: localV2,
        createdAt: t(2),
      });
      const seqCheck = verifyCalendarUrlsPushAck(
        [opA, opV2],
        new Set(['op-ack-a', 'op-ack-v2']),
        { ...localV2, icsUrl: 'https://a.invalid/v2.ics' }
      );
      expect(seqCheck.unappliedOpIds).toEqual([]);
      expect(seqCheck.conflicts).toHaveLength(0);
    });

    it('persists per-field URL timestamps, pending ops, and conflicts across reload', async () => {
      installMockLocalStorage();
      const base = makeBaseUrls();
      const st: HQState = {
        ...base,
        revision: 2,
        icsUrl: 'https://a.invalid/new.ics',
        extraIcsUrl: 'https://b.invalid/remote.ics',
        icsUrlUpdatedAt: t(1),
        extraIcsUrlUpdatedAt: t(2),
        calendarUrlsUpdatedAt: t(2),
      };
      const op = buildCompactOpForMutation({
        opId: 'op-persist-cal',
        seq: 1,
        connectionId: 'local',
        baseRevision: 1,
        prevState: base,
        nextState: { ...base, icsUrl: st.icsUrl, icsUrlUpdatedAt: t(1), calendarUrlsUpdatedAt: t(1) },
        createdAt: t(1),
      });
      const rec: LocalDatabaseRecord = {
        schemaVersion: STATE_SCHEMA_VERSION,
        connectionId: 'local',
        isDemo: false,
        serverRevision: 1,
        localSeq: 1,
        state: st,
        pendingOps: [op],
        conflicts: [
          {
            id: 'conf-settings-calendar-urls-icsUrl',
            entityType: 'settings',
            entityId: 'calendar-urls',
            entityTitle: 'Адреса календарей',
            field: 'icsUrl',
            localValue: 'https://a.invalid/new.ics',
            remoteValue: '',
            localUpdatedAt: t(1),
            remoteUpdatedAt: t(2),
            detectedAt: t(3),
          },
        ],
        restoredIds: [],
        ackedOpIds: [],
        lastSyncedAt: null,
      };
      const saved = await persistLocalTransaction(rec);
      expect(saved.ok).toBe(true);
      const reloaded = readLatestLocalRecordSync({ endpointUrl: '', secretKey: '', theme: 'system' });
      expect(reloaded?.state.icsUrl).toBe('https://a.invalid/new.ics');
      expect(reloaded?.state.extraIcsUrl).toBe('https://b.invalid/remote.ics');
      expect(reloaded?.state.icsUrlUpdatedAt).toBe(t(1));
      expect(reloaded?.state.extraIcsUrlUpdatedAt).toBe(t(2));
      expect(reloaded?.pendingOps.map((o) => o.opId)).toEqual(['op-persist-cal']);
      expect(reloaded?.conflicts).toHaveLength(1);
    });

    it('redacts secret calendar URL paths and tokens in DataStatusPanel conflict view', () => {
      const html = renderToStaticMarkup(
        React.createElement(DataStatusPanel, {
          health: { code: 'conflict', label: 'Конфликт версий', tone: 'err', isCritical: true },
          hasCloudConfig: true,
          storageError: null,
          syncError: null,
          pendingOpsCount: 1,
          deadLetterCount: 0,
          memoryCount: 0,
          lastSyncedAt: t(0),
          conflicts: [
            {
              id: 'conf-settings-calendar-urls-icsUrl',
              entityType: 'settings',
              entityId: 'calendar-urls',
              entityTitle: 'Адреса календарей',
              field: 'icsUrl',
              localValue: 'https://calendar.invalid/private-secret-token-123/basic.ics?key=supersecret',
              remoteValue: '',
              localUpdatedAt: t(1),
              remoteUpdatedAt: t(2),
              detectedAt: t(3),
            },
          ],
          onClose: vi.fn(),
          onSyncNow: vi.fn(),
          onRetryStorageSave: vi.fn(),
          onRetryIcloudFailed: vi.fn(),
          onResolveConflict: vi.fn(),
          onExportJson: vi.fn(),
          onOpenCloudSettings: vi.fn(),
        })
      );
      expect(html).toContain('Основной календарь');
      expect(html).toContain('Календарь (calendar.invalid)');
      expect(html).toContain('Пусто (удалён)');
      expect(html).not.toContain('private-secret-token-123');
      expect(html).not.toContain('supersecret');
      expect(html).not.toContain('basic.ics');
    });

    it('protects modern state from legacy mixed-version mergeCalendarUrlsStates and mergeLocalRecords (forward, reverse, clear, reload)', async () => {
      installMockLocalStorage();
      const aNew = 'https://a.invalid/new.ics';
      const aOld = 'https://a.invalid/old.ics';
      const bNew = 'https://b.invalid/new.ics';
      const bOld = 'https://b.invalid/old.ics';

      // 1. Forward mixed18: modern remote (A-new @ t1, '' @ t0) + legacy local (A-old, B-new, shared t2)
      const fwd = mergeCalendarUrlsStates(
        {
          icsUrl: aNew,
          extraIcsUrl: '',
          icsUrlUpdatedAt: t(1),
          extraIcsUrlUpdatedAt: t(0),
          calendarUrlsUpdatedAt: t(1),
        },
        {
          icsUrl: aOld,
          extraIcsUrl: bNew,
          calendarUrlsUpdatedAt: t(2),
        }
      );
      expect([fwd.icsUrl, fwd.extraIcsUrl]).toEqual([aNew, '']);
      expect(fwd.conflicts).toHaveLength(2);
      expect(fwd.conflicts.find((c) => c.field === 'icsUrl')?.localValue).toBe(aOld);
      expect(fwd.conflicts.find((c) => c.field === 'icsUrl')?.remoteValue).toBe(aNew);
      expect(fwd.conflicts.find((c) => c.field === 'extraIcsUrl')?.localValue).toBe(bNew);
      expect(fwd.conflicts.find((c) => c.field === 'extraIcsUrl')?.remoteValue).toBe('');

      // 2. Reverse order: modern remote (A-old @ t0, B-new @ t2) + legacy local (A-new, B-old, shared t1)
      const rev = mergeCalendarUrlsStates(
        {
          icsUrl: aOld,
          extraIcsUrl: bNew,
          icsUrlUpdatedAt: t(0),
          extraIcsUrlUpdatedAt: t(2),
          calendarUrlsUpdatedAt: t(2),
        },
        {
          icsUrl: aNew,
          extraIcsUrl: bOld,
          calendarUrlsUpdatedAt: t(1),
        }
      );
      expect([rev.icsUrl, rev.extraIcsUrl]).toEqual([aOld, bNew]);
      expect(rev.conflicts).toHaveLength(2);
      expect(rev.conflicts.find((c) => c.field === 'icsUrl')?.localValue).toBe(aNew);

      // 3. Legacy intentional clear '' against modern remote -> keeps saved values + explicit conflicts
      const clr = mergeCalendarUrlsStates(
        {
          icsUrl: aNew,
          extraIcsUrl: bOld,
          icsUrlUpdatedAt: t(1),
          extraIcsUrlUpdatedAt: t(0),
          calendarUrlsUpdatedAt: t(1),
        },
        {
          icsUrl: aOld,
          extraIcsUrl: '',
          calendarUrlsUpdatedAt: t(2),
        }
      );
      expect([clr.icsUrl, clr.extraIcsUrl]).toEqual([aNew, bOld]);
      expect(clr.conflicts.find((c) => c.field === 'extraIcsUrl')?.localValue).toBe('');

      // 4. mergeLocalRecords propagates mixed-version conflicts when no compact calendar_urls op exists, surviving reload
      const modernTab: LocalDatabaseRecord = {
        schemaVersion: STATE_SCHEMA_VERSION,
        connectionId: 'local',
        isDemo: false,
        serverRevision: 1,
        localSeq: 1,
        state: {
          ...createInitialState(),
          icsUrl: aNew,
          extraIcsUrl: '',
          icsUrlUpdatedAt: t(1),
          extraIcsUrlUpdatedAt: t(0),
          calendarUrlsUpdatedAt: t(1),
          updatedAt: t(1),
        },
        pendingOps: [],
        conflicts: [],
        restoredIds: [],
        ackedOpIds: [],
        lastSyncedAt: null,
      };
      const legacyTab: LocalDatabaseRecord = {
        ...modernTab,
        localSeq: 2,
        state: {
          ...createInitialState(),
          icsUrl: aOld,
          extraIcsUrl: bNew,
          icsUrlUpdatedAt: undefined,
          extraIcsUrlUpdatedAt: undefined,
          calendarUrlsUpdatedAt: t(2),
          updatedAt: t(2),
        },
      };
      const mergedRec = mergeLocalRecords(legacyTab, modernTab);
      expect([mergedRec.state.icsUrl, mergedRec.state.extraIcsUrl]).toEqual([aNew, '']);
      expect(mergedRec.conflicts).toHaveLength(2);
      const persistRes = await persistLocalTransaction(mergedRec);
      expect(persistRes.ok).toBe(true);
      const reloaded = readLatestLocalRecordSync({ endpointUrl: '', secretKey: '', theme: 'system' });
      expect(reloaded?.conflicts).toHaveLength(2);
      expect(reloaded?.state.icsUrl).toBe(aNew);
    });
  });
});
