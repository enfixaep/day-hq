import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BottomSheet } from '../BottomSheet';
import { CommandPalette } from '../CommandPalette';
import { ScheduleView } from '../ScheduleView';
import { DeadlinesView } from '../DeadlinesView';
import { SettingsSheet } from '../SettingsSheet';
import { SwipeableTaskRow } from '../SwipeableTaskRow';
import { TaskSheet } from '../TaskSheet';
import { TodayView } from '../TodayView';
import { todayISO } from '../../lib/dates';
import type { DeadlineItem, ScheduledTask } from '../../types';
import type { FocusTimerController } from '../../hooks/useFocusTimer';

async function readSrcFile(relFromComponentsTests: string): Promise<string> {
  const fsMod = 'node:' + 'fs';
  const fs = (await import(/* @vite-ignore */ fsMod)) as {
    readFileSync: (target: URL, encoding: 'utf8') => string;
  };
  return fs.readFileSync(new URL(relFromComponentsTests, import.meta.url), 'utf8');
}

import { createEmptyQuickCaptureDraft } from '../QuickCaptureForm';

const dummyFocusTimer: FocusTimerController = {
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

describe('UI & Accessibility Audit (P2 #9, #10, #11)', () => {
  it('P2 #9: BottomSheet renders role="dialog", aria-modal="true", aria-labelledby, and close button', () => {
    const html = renderToStaticMarkup(
      React.createElement(BottomSheet, {
        open: true,
        onClose: vi.fn(),
        title: 'Настройки и облако',
        children: React.createElement('button', { type: 'button' }, 'Сохранить'),
      })
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby=');
    expect(html).toContain('Настройки и облако');
    expect(html).toContain('aria-label="Закрыть"');
  });

  it('P2 #10: ScheduleView task completion button has accessible name and aria-pressed', () => {
    const task: ScheduledTask = {
      id: 'tsk-sched-1',
      title: 'Сдать лабораторную №4',
      tag: 'Учёба',
      date: todayISO(),
      startTime: '14:00',
      endTime: '15:00',
      done: false,
      subtasks: [],
      createdAt: '2026-12-28T06:00:00Z',
      updatedAt: '2026-12-28T06:00:00Z',
    };
    const html = renderToStaticMarkup(
      React.createElement(ScheduleView, {
        selectedDate: todayISO(),
        onSelectDate: vi.fn(),
        nowMins: 648,
        calendarEvents: [],
        tasks: [task],
        onSelectTask: vi.fn(),
        onSelectEvent: vi.fn(),
        onToggleTask: vi.fn(),
        onUpdateTask: vi.fn(),
        onAddTaskAtSlot: vi.fn(),
        onAddCustomEvent: vi.fn(),
        onDeleteCustomEvent: vi.fn(),
      })
    );
    expect(html).toContain('Отметить выполненной задачу «Сдать лабораторную №4»');
    expect(html).toContain('aria-pressed="false"');
  });

  it('F4: SettingsSheet cloud tab renders accessible manual iCloud retry button', () => {
    const html = renderToStaticMarkup(
      React.createElement(SettingsSheet, {
        open: true,
        initialTab: 'cloud',
        onClose: vi.fn(),
        habits: [],
        routines: [],
        icsUrl: '',
        extraIcsUrl: '',
        settings: { endpointUrl: 'https://example.invalid/exec', secretKey: 'fake', theme: 'system' },
        onSaveHabit: vi.fn(),
        onToggleHabitHidden: vi.fn(),
        onDeleteHabit: vi.fn(),
        onSaveRoutine: vi.fn(),
        onToggleRoutineEnabled: vi.fn(),
        onDeleteRoutine: vi.fn(),
        onSaveCalendarUrls: vi.fn(),
        onImportIcsFile: vi.fn(() => 0),
        onUpdateCloudSettings: vi.fn(),
        onSetTheme: vi.fn(),
        onTestReminder: vi.fn(async () => true),
        onRetryIcloudFailed: vi.fn(async () => ({ ok: true, retriedCount: 1 })),
      })
    );
    expect(html).toContain('Повторить отправку в iCloud');
  });

  it('P2 #10: DeadlinesView completion button has accessible name and aria-pressed', () => {
    const dl: DeadlineItem = {
      id: 'ddl-1',
      title: 'Курсовая по архитектуре',
      subject: 'Архитектура',
      dueDate: '2026-12-31',
      size: 'L',
      subtasks: [],
      done: false,
      createdAt: '2026-12-28T06:00:00Z',
      updatedAt: '2026-12-28T06:00:00Z',
    };
    const html = renderToStaticMarkup(
      React.createElement(DeadlinesView, {
        lessons: [],
        tasks: [],
        deadlines: [dl],
        onAddDeadline: vi.fn(),
        onToggleSubtask: vi.fn(),
        onScheduleSubtask: vi.fn(),
        onAppendSubtasks: vi.fn(),
        onToggleDone: vi.fn(),
        onDelete: vi.fn(),
      })
    );
    expect(html).toContain('Отметить выполненным дедлайн «Курсовая по архитектуре»');
    expect(html).toContain('aria-pressed="false"');
  });

  it('P2 #11: SwipeableTaskRow renders cleanly without invoking callbacks on mount', () => {
    const onComplete = vi.fn();
    const onDefer = vi.fn();
    const html = renderToStaticMarkup(
      React.createElement(SwipeableTaskRow, {
        done: false,
        onComplete,
        onDeferTomorrow: onDefer,
        children: React.createElement('div', null, 'Задача для свайпа'),
      })
    );
    expect(html).toContain('Задача для свайпа');
    expect(onComplete).not.toHaveBeenCalled();
    expect(onDefer).not.toHaveBeenCalled();
  });

  it('B18: CommandPalette uses window keydown Escape, rAF focus, Tab focus trap, and focus restore', async () => {
    const html = renderToStaticMarkup(
      React.createElement(CommandPalette, {
        open: true,
        onClose: vi.fn(),
        hasCloudConfig: true,
        isDark: false,
        onQuickAdd: vi.fn(),
        onNavigate: vi.fn(),
        onOpenEveningCheckIn: vi.fn(),
        onSyncNow: vi.fn(),
        onOpenSettings: vi.fn(),
        onToggleTheme: vi.fn(),
      })
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="Быстрая команда"');

    const src = await readSrcFile('../CommandPalette.tsx');
    expect(src).toContain("window.addEventListener('keydown'");
    expect(src).toContain('requestAnimationFrame');
    expect(src).not.toMatch(/setTimeout\([^)]*focus\(\)\s*,\s*30/);
    expect(src).toContain('previousFocusRef');
    expect(src).toContain('panelRef');
  });

  it('B21/B26: App.tsx UndoToast uses Lucide <X /> (no raw ✕) and >=44px touch targets', async () => {
    const src = await readSrcFile('../../App.tsx');
    expect(src).not.toContain('✕');
    expect(src).toMatch(/import\s*\{[\s\S]*\bX\b[\s\S]*\}\s*from\s*'lucide-react'/);
    const toastBlock = src.slice(src.indexOf('store.toast &&'), src.indexOf('<QuickCaptureSheet'));
    expect(toastBlock).toMatch(/min-h-\[44px\]|h-11/);
    expect(toastBlock).toContain('min-w-[44px]');
    expect(toastBlock).toContain('<X');
    expect(toastBlock).toContain('strokeWidth={1.75}');
  });

  it('B21: Primary mobile buttons in TaskSheet, ScheduleView, TodayView, SettingsSheet are >=44px', () => {
    const task: ScheduledTask = {
      id: 'tsk-touch-1',
      title: 'Проверка тач-целей',
      tag: 'Учёба',
      date: todayISO(),
      startTime: '14:00',
      endTime: '15:00',
      done: false,
      subtasks: [],
      createdAt: '2026-12-28T06:00:00Z',
      updatedAt: '2026-12-28T06:00:00Z',
    };

    const taskSheetHtml = renderToStaticMarkup(
      React.createElement(TaskSheet, {
        task,
        focusTimer: dummyFocusTimer,
        onClose: vi.fn(),
        onUpdate: vi.fn(),
        onToggleDone: vi.fn(),
        onToggleStar: vi.fn(),
        onDefer: vi.fn(),
        onDelete: vi.fn(),
      })
    );
    expect(taskSheetHtml).toMatch(
      /aria-label="Отметить выполненным"[^>]*class="[^"]*(min-h-\[44px\]|h-11)[^"]*(min-w-\[44px\]|w-11)/
    );

    const schedHtml = renderToStaticMarkup(
      React.createElement(ScheduleView, {
        selectedDate: todayISO(),
        onSelectDate: vi.fn(),
        nowMins: 648,
        calendarEvents: [],
        tasks: [task],
        onSelectTask: vi.fn(),
        onSelectEvent: vi.fn(),
        onToggleTask: vi.fn(),
        onUpdateTask: vi.fn(),
        onAddTaskAtSlot: vi.fn(),
        onAddCustomEvent: vi.fn(),
        onDeleteCustomEvent: vi.fn(),
      })
    );
    expect(schedHtml).toMatch(/class="[^"]*(min-h-\[44px\]|h-11)[^"]*"[^>]*>[\s\S]{0,400}<svg[^>]*>[\s\S]*?<\/svg>[\s\S]{0,80}Встреча/);

    const todayHtml = renderToStaticMarkup(
      React.createElement(TodayView, {
        selectedDate: todayISO(),
        onSelectDate: vi.fn(),
        nowMins: 648,
        calendarEvents: [],
        tasks: [task],
        deadlines: [],
        habits: [],
        habitLogs: {},
        focusTimer: dummyFocusTimer,
        hasCloudConfig: false,
        selectedTaskId: null,
        selectedEventId: null,
        quickDraft: createEmptyQuickCaptureDraft(todayISO()),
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
    expect(todayHtml).toMatch(/class="[^"]*(min-h-\[44px\]|h-11)[^"]*"[^>]*>[\s\S]{0,400}Итог дня/);

    const settingsHtml = renderToStaticMarkup(
      React.createElement(SettingsSheet, {
        open: true,
        initialTab: 'cloud',
        onClose: vi.fn(),
        habits: [],
        routines: [],
        icsUrl: '',
        extraIcsUrl: '',
        settings: { endpointUrl: 'https://example.invalid/exec', secretKey: 'fake', theme: 'system' },
        onSaveHabit: vi.fn(),
        onToggleHabitHidden: vi.fn(),
        onDeleteHabit: vi.fn(),
        onSaveRoutine: vi.fn(),
        onToggleRoutineEnabled: vi.fn(),
        onDeleteRoutine: vi.fn(),
        onSaveCalendarUrls: vi.fn(),
        onImportIcsFile: vi.fn(() => 0),
        onUpdateCloudSettings: vi.fn(),
        onSetTheme: vi.fn(),
        onTestReminder: vi.fn(async () => true),
        onRetryIcloudFailed: vi.fn(async () => ({ ok: true, retriedCount: 1 })),
      })
    );
    expect(settingsHtml).toMatch(
      /<button[^>]*class="[^"]*(min-h-\[44px\]|h-11)[^"]*"[^>]*>(?:(?!<\/button>).)*Повторить отправку в iCloud/
    );
  });

  it('GEMINI.md invariants: owned UI files have zero forbidden utility classes or raw emojis', async () => {
    const ownedFiles = [
      '../../App.tsx',
      '../CommandPalette.tsx',
      '../TaskSheet.tsx',
      '../TaskEditor.tsx',
      '../EventInspector.tsx',
      '../QuickCaptureForm.tsx',
      '../DataStatusPanel.tsx',
      '../FocusModeView.tsx',
      '../HabitsMatrix.tsx',
      '../ShortcutsHelpModal.tsx',
      '../EveningCheckInSheet.tsx',
      '../ScheduleView.tsx',
      '../TodayView.tsx',
      '../DeadlinesView.tsx',
      '../InboxSyncView.tsx',
      '../SettingsSheet.tsx',
    ];
    for (const rel of ownedFiles) {
      const src = await readSrcFile(rel);
      expect(src, rel).not.toContain('transition-all');
      expect(src, rel).not.toContain('animate-pulse');
      expect(src, rel).not.toContain('Sparkles');
      expect(src, rel).not.toMatch(/uppercase\s+tracking-wider/);
      expect(src, rel).not.toContain('✕');
    }
  });
});
