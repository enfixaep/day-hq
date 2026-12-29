import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BottomSheet } from '../BottomSheet';
import { ScheduleView } from '../ScheduleView';
import { DeadlinesView } from '../DeadlinesView';
import { SettingsSheet } from '../SettingsSheet';
import { SwipeableTaskRow } from '../SwipeableTaskRow';
import { todayISO } from '../../lib/dates';
import type { DeadlineItem, ScheduledTask } from '../../types';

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
        calendarEvents: [],
        tasks: [task],
        onSelectTask: vi.fn(),
        onSelectEvent: vi.fn(),
        onToggleTask: vi.fn(),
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
});
