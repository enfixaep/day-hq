import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NowBanner } from '../NowBanner';
import { TodayView } from '../TodayView';
import { InboxSyncView } from '../InboxSyncView';
import { QuickCaptureForm, createEmptyQuickCaptureDraft } from '../QuickCaptureForm';
import {
  computeDayOverloadSummary,
  formatTasksCountRu,
  isTaskOverdue,
  resolveDayScheduleSlices,
  resolveQuickCaptureIntent,
} from '../../lib/viewHelpers';
import type { LessonBlock, ScheduledTask } from '../../types';
import type { FocusTimerController } from '../../hooks/useFocusTimer';

const dummyTimer: FocusTimerController = {
  activeTaskId: null,
  activeTaskTitle: '',
  presetMins: 25,
  remainingSec: 1500,
  running: false,
  focusDoneBanner: false,
  hasActiveSession: false,
  toggleForTask: vi.fn(),
  toggleCurrent: vi.fn(),
  selectPreset: vi.fn(),
  finishEarly: vi.fn(),
  reset: vi.fn(),
  clearSession: vi.fn(),
};

function makeTask(partial: Partial<ScheduledTask>): ScheduledTask {
  return {
    id: partial.id || 'tsk-1',
    title: partial.title || 'Trial',
    tag: partial.tag || 'Учёба',
    date: partial.date || '2027-01-01',
    startTime: partial.startTime,
    endTime: partial.endTime,
    done: partial.done ?? false,
    starred: partial.starred ?? false,
    subtasks: partial.subtasks || [],
    createdAt: '2027-01-01T00:00:00Z',
    updatedAt: '2027-01-01T00:00:00Z',
  };
}

describe('Codex Preflight 84b0b1b fixes (P1.1, P1.2, P2)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it('P1.1: resolveQuickCaptureIntent respects explicit overrides including today, future date without hour, and duration', () => {
    const now = new Date('2027-01-01T10:48:00+05:00');

    // Case 1: "Trial завтра в 15:00" + explicit today override MUST resolve to 2027-01-01 15:00–16:00
    const c1 = resolveQuickCaptureIntent(
      {
        ...createEmptyQuickCaptureDraft(),
        text: 'Trial завтра в 15:00',
        overrideDate: '2027-01-01',
      },
      '2027-01-01',
      now
    );
    expect(c1.effectiveDate).toBe('2027-01-01');
    expect(c1.intervalPreview?.startDate).toBe('2027-01-01');
    expect(c1.intervalPreview?.startTime).toBe('15:00');
    expect(c1.intervalPreview?.endTime).toBe('16:00');

    // Case 2: "Trial завтра" without hour + explicit date 2031-03-05 MUST resolve to 2031-03-05
    const c2 = resolveQuickCaptureIntent(
      {
        ...createEmptyQuickCaptureDraft(),
        text: 'Trial завтра',
        overrideDate: '2031-03-05',
      },
      '2027-01-01',
      now
    );
    expect(c2.effectiveDate).toBe('2031-03-05');
    expect(c2.hasExplicitOverrides).toBe(true);
    expect(c2.intervalPreview).toBeNull();

    // Case 3: "Trial завтра" + duration 45 min keeps 45 min duration & explicit override flag
    const c3 = resolveQuickCaptureIntent(
      {
        ...createEmptyQuickCaptureDraft(),
        text: 'Trial завтра',
        overrideDurationMins: 45,
      },
      '2027-01-01',
      now
    );
    expect(c3.effectiveDate).toBe('2027-01-02');
    expect(c3.effectiveDurationMins).toBe(45);
    expect(c3.hasExplicitOverrides).toBe(true);

    // Case 4: "Trial завтра в 23:40" + duration 45 min wraps to 00:25 next day
    const c4 = resolveQuickCaptureIntent(
      {
        ...createEmptyQuickCaptureDraft(),
        text: 'Trial завтра в 23:40',
        overrideDurationMins: 45,
      },
      '2027-01-01',
      now
    );
    expect(c4.intervalPreview?.startDate).toBe('2027-01-02');
    expect(c4.intervalPreview?.startTime).toBe('23:40');
    expect(c4.intervalPreview?.endDate).toBe('2027-01-03');
    expect(c4.intervalPreview?.endTime).toBe('00:25');
    expect(c4.intervalPreview?.wrapsNextDay).toBe(true);

    // QuickCaptureForm renders the chips using the exact same intent (pinned system clock)
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T14:00:00+05:00'));
    try {
      const htmlToday = renderToStaticMarkup(
        React.createElement(QuickCaptureForm, {
          draft: {
            ...createEmptyQuickCaptureDraft(),
            text: 'Trial завтра в 15:00',
            overrideDate: '2027-01-01',
          },
          defaultDate: '2027-01-01',
          hasCloudConfig: false,
          onChangeDraft: vi.fn(),
          onQuickAdd: vi.fn(),
          onAddTaskAtSlot: vi.fn(),
        })
      );
      expect(htmlToday).toContain('Сегодня');
      expect(htmlToday).toContain('15:00 — 16:00');

      const htmlTomorrow = renderToStaticMarkup(
        React.createElement(QuickCaptureForm, {
          draft: {
            ...createEmptyQuickCaptureDraft(),
            text: 'Trial завтра в 15:00',
            overrideDate: '2027-01-02',
          },
          defaultDate: '2027-01-01',
          hasCloudConfig: false,
          onChangeDraft: vi.fn(),
          onQuickAdd: vi.fn(),
          onAddTaskAtSlot: vi.fn(),
        })
      );
      expect(htmlTomorrow).toContain('Завтра');
      expect(htmlTomorrow).toContain('15:00 — 16:00');
      expect(htmlTomorrow).not.toContain('Сегодня');

      const htmlFuture = renderToStaticMarkup(
        React.createElement(QuickCaptureForm, {
          draft: {
            ...createEmptyQuickCaptureDraft(),
            text: 'Trial завтра в 15:00',
            overrideDate: '2027-01-05',
          },
          defaultDate: '2027-01-01',
          hasCloudConfig: false,
          onChangeDraft: vi.fn(),
          onQuickAdd: vi.fn(),
          onAddTaskAtSlot: vi.fn(),
        })
      );
      expect(htmlFuture).toContain('5 янв');
      expect(htmlFuture).toContain('15:00 — 16:00');
      expect(htmlFuture).not.toContain('Сегодня');
    } finally {
      vi.useRealTimers();
    }
  });

  it('P1.2: overnight task 2027-01-01 23:40–00:25 resolves remaining mins accurately across midnight and excludes endpoint', () => {
    const nightTask = makeTask({
      id: 'tsk-night',
      title: 'Trial',
      date: '2027-01-01',
      startTime: '23:40',
      endTime: '00:25',
    });

    // At 2027-01-01 23:50 -> 35 min remaining (NOT 10 min!), 0 overload!
    const s2350 = resolveDayScheduleSlices('2027-01-01', [], [nightTask], true, 23 * 60 + 50);
    expect(s2350.activeSlice?.id).toBe('tsk-night');
    expect(s2350.activeRemainingMins).toBe(35);
    expect(s2350.activeTotalMins).toBe(45);

    const ov2350 = computeDayOverloadSummary(
      '2027-01-01',
      [],
      [nightTask],
      new Date('2027-01-01T23:50:00+05:00')
    );
    expect(ov2350.overloadMins).toBe(0);

    const banner2350 = renderToStaticMarkup(
      React.createElement(NowBanner, {
        selectedDate: '2027-01-01',
        isToday: true,
        nowMins: 23 * 60 + 50,
        calendarEvents: [],
        tasks: [nightTask],
        freeWindows: [],
        focusTimer: dummyTimer,
        onToggleTask: vi.fn(),
        onOpenFocusMode: vi.fn(),
      })
    );
    expect(banner2350).toContain('до 00:25');
    expect(banner2350).toContain('35 мин');

    // At 2027-01-02 00:10 -> active carry-over with 15 min remaining, NOT empty day, NOT overdue!
    const s0010 = resolveDayScheduleSlices('2027-01-02', [], [nightTask], true, 10);
    expect(s0010.activeSlice?.id).toBe('tsk-night');
    expect(s0010.activeSlice?.isCarryOver).toBe(true);
    expect(s0010.activeRemainingMins).toBe(15);
    expect(s0010.hasAnyOnDay).toBe(true);
    expect(isTaskOverdue(nightTask, '2027-01-02')).toBe(false);

    const banner0010 = renderToStaticMarkup(
      React.createElement(NowBanner, {
        selectedDate: '2027-01-02',
        isToday: true,
        nowMins: 10,
        calendarEvents: [],
        tasks: [nightTask],
        freeWindows: [{ startTime: '08:30', endTime: '22:30', durationMins: 840 }],
        focusTimer: dummyTimer,
        onToggleTask: vi.fn(),
        onOpenFocusMode: vi.fn(),
      })
    );
    expect(banner0010).toContain('Trial');
    expect(banner0010).toContain('15 мин');
    expect(banner0010).not.toContain('Свободный день');

    // At 2027-01-02 00:25 (exact endpoint) -> excluded from active, moved to "Ранее"
    const s0025 = resolveDayScheduleSlices('2027-01-02', [], [nightTask], true, 25);
    expect(s0025.activeSlice).toBeNull();
    expect(s0025.earlierOpenTasks.map((x) => x.id)).toEqual(['tsk-night']);

    // Split .ics overnight event (23:30–24:00 + 00:00–00:30 continuation)
    const icsEvents: LessonBlock[] = [
      { id: 'ev-1', title: 'Ночной рендер', date: '2027-01-01', startTime: '23:30', endTime: '24:00', source: 'icloud' },
      { id: 'ev-1-c', title: 'Ночной рендер', date: '2027-01-02', startTime: '00:00', endTime: '00:30', source: 'icloud', isContinuation: true },
    ];
    const ev2350 = resolveDayScheduleSlices('2027-01-01', icsEvents, [], true, 23 * 60 + 50);
    expect(ev2350.activeSlice?.id).toBe('ev-1');
    expect(ev2350.activeRemainingMins).toBe(40);
    const ev0010 = resolveDayScheduleSlices('2027-01-02', icsEvents, [], true, 10);
    expect(ev0010.activeSlice?.id).toBe('ev-1-c');
    expect(ev0010.activeRemainingMins).toBe(20);
  });

  it('P2: pluralization, future free window label, "Ранее" separation, separated desktop "Итог дня", and mobile Inbox input', () => {
    expect(formatTasksCountRu(1)).toBe('1 задача');
    expect(formatTasksCountRu(2)).toBe('2 задачи');
    expect(formatTasksCountRu(5)).toBe('5 задач');
    expect(formatTasksCountRu(11)).toBe('11 задач');
    expect(formatTasksCountRu(21)).toBe('21 задача');
    expect(formatTasksCountRu(22)).toBe('22 задачи');

    // Future free window at 18:56 shows "Ближайшее окно" (not "Сейчас свободно")
    const banner1856 = renderToStaticMarkup(
      React.createElement(NowBanner, {
        selectedDate: '2027-01-01',
        isToday: true,
        nowMins: 18 * 60 + 56,
        calendarEvents: [],
        tasks: [],
        freeWindows: [{ startTime: '19:15', endTime: '22:30', durationMins: 195 }],
        focusTimer: dummyTimer,
        onToggleTask: vi.fn(),
        onOpenFocusMode: vi.fn(),
      })
    );
    expect(banner1856).toContain('Ближайшее окно');
    expect(banner1856).not.toContain('Сейчас свободно');

    // TodayView at 18:56 with open 10:00–11:30 task puts it under "Ранее", not "Далее"
    const pastTask = makeTask({
      id: 'tsk-past',
      title: 'Trial',
      date: '2027-01-01',
      startTime: '10:00',
      endTime: '11:30',
    });
    const prevDate = '2026-12-30';
    const overdueTask = makeTask({
      id: 'tsk-ov',
      title: 'Старый долг',
      date: prevDate,
      startTime: '12:00',
      endTime: '13:00',
    });

    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T18:56:00+05:00'));
    try {
      const html = renderToStaticMarkup(
        React.createElement(TodayView, {
          selectedDate: '2027-01-01',
          onSelectDate: vi.fn(),
          nowMins: 18 * 60 + 56,
          calendarEvents: [],
          tasks: [pastTask, overdueTask],
          deadlines: [],
          habits: [],
          habitLogs: {},
          focusTimer: dummyTimer,
          hasCloudConfig: false,
          selectedTaskId: null,
          selectedEventId: null,
          quickDraft: createEmptyQuickCaptureDraft(),
          onChangeQuickDraft: vi.fn(),
          onQuickAdd: vi.fn(),
          onAddTaskAtSlot: vi.fn(),
          onToggleTask: vi.fn(),
          onDeferTask: vi.fn(),
          onDeferTaskIds: vi.fn(),
          onMoveTaskToToday: vi.fn(),
          onSelectTask: vi.fn(),
          onSelectEvent: vi.fn(),
          onToggleHabit: vi.fn(),
          onOpenHabitSettings: vi.fn(),
          onOpenScheduleTab: vi.fn(),
          onOpenDeadlinesTab: vi.fn(),
          onOpenInboxTab: vi.fn(),
          onOpenEveningCheckIn: vi.fn(),
          onOpenFocusMode: vi.fn(),
          onOpenMobileCapture: vi.fn(),
        })
      );
      expect(html).toContain('1 задача');
      expect(html).not.toMatch(/1 задач(?![аи])/);
      expect(html).toContain('Ранее');
      expect(html).toContain('Ближайшее окно');
      // "Ранее" appears BEFORE "Далее"
      expect(html.indexOf('Ранее')).toBeLessThan(html.indexOf('Далее'));
      // "Trial" sits inside "Ранее", before "Далее"
      expect(html.indexOf('Trial')).toBeGreaterThan(html.indexOf('Ранее'));
      expect(html.indexOf('Trial')).toBeLessThan(html.indexOf('Далее'));
      // Overdue task is visible by default (not hidden behind collapsed toggle)
      expect(html).toContain('Старый долг');
      // Desktop "Итог дня" sits OUTSIDE the date-nav group
      expect(html).toMatch(/aria-label="Навигация по датам"[\s\S]*?<\/div>\s*<button[^>]*aria-label="Итог дня"/);
    } finally {
      vi.useRealTimers();
    }

    // InboxSyncView hides duplicate inline input on mobile (<lg)
    const inboxHtml = renderToStaticMarkup(
      React.createElement(InboxSyncView, {
        inbox: [],
        memory: [],
        agentLogs: [],
        syncStatus: 'local',
        lastSyncedAt: null,
        syncError: null,
        hasCloudConfig: false,
        onAddInbox: vi.fn(),
        onPromoteToToday: vi.fn(),
        onRemoveInbox: vi.fn(),
        onSaveMemory: vi.fn(),
        onDeleteMemory: vi.fn(),
        onSyncNow: vi.fn(),
      })
    );
    expect(inboxHtml).toContain('hidden lg:flex gap-2');
  });
});
