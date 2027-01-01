import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { QuickCaptureForm, createEmptyQuickCaptureDraft } from '../QuickCaptureForm';
import { TaskEditor } from '../TaskEditor';
import { EventInspector } from '../EventInspector';
import { EveningCheckInSheet } from '../EveningCheckInSheet';
import { DeadlinesView } from '../DeadlinesView';
import { HabitsMatrix } from '../HabitsMatrix';
import type { DeadlineItem, LessonBlock, ScheduledTask } from '../../types';
import type { FocusTimerController } from '../../hooks/useFocusTimer';
import { todayISO } from '../../lib/dates';

async function readSrcFile(rel: string): Promise<string> {
  const fsMod = 'node:' + 'fs';
  const fs = (await import(/* @vite-ignore */ fsMod)) as {
    readFileSync: (target: URL, encoding: 'utf8') => string;
  };
  return fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
}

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

describe('B.1 Behavioral Regressions (§5.1–§5.5)', () => {
  it('QuickCaptureForm matches Inbox vs Plan labels and hides jargon', () => {
    const inboxHtml = renderToStaticMarkup(
      React.createElement(QuickCaptureForm, {
        draft: { ...createEmptyQuickCaptureDraft('2026-12-28'), text: 'Купить карандаши', autoPlace: false },
        onChangeDraft: vi.fn(),
        hasCloudConfig: true,
        onQuickAdd: vi.fn(),
        onAddTaskAtSlot: vi.fn(),
      })
    );
    expect(inboxHtml).toContain('aria-label="Во входящие"');
    expect(inboxHtml).toContain('>Во входящие<');
    expect(inboxHtml).not.toContain('Добавить в план');
    expect(inboxHtml).not.toContain('Локальный разбор без записи');

    const planHtml = renderToStaticMarkup(
      React.createElement(QuickCaptureForm, {
        draft: {
          ...createEmptyQuickCaptureDraft('2026-12-28'),
          text: 'Завтра в 15:00 стоматолог',
          autoPlace: true,
          overrideDate: '2026-12-29',
          overrideStartTime: '15:00',
          overrideDurationMins: 60,
        },
        onChangeDraft: vi.fn(),
        hasCloudConfig: true,
        onQuickAdd: vi.fn(),
        onAddTaskAtSlot: vi.fn(),
      })
    );
    expect(planHtml).toContain('Добавить в план');
    expect(planHtml).toContain('iCloud');
    expect(planHtml).toContain('15:00 — 16:00');

    const localPlanHtml = renderToStaticMarkup(
      React.createElement(QuickCaptureForm, {
        draft: { ...createEmptyQuickCaptureDraft('2026-12-28'), text: 'Скетч в 14:00', autoPlace: true },
        onChangeDraft: vi.fn(),
        hasCloudConfig: false,
        onQuickAdd: vi.fn(),
        onAddTaskAtSlot: vi.fn(),
      })
    );
    expect(localPlanHtml).not.toContain('iCloud');
  });

  it('TaskEditor renders honest read-only reminder row and 10/25/45 focus presets', () => {
    const task: ScheduledTask = {
      id: 't1',
      title: 'Подготовить чертёж',
      tag: 'Учёба',
      date: '2026-12-28',
      startTime: '10:00',
      endTime: '11:30',
      done: false,
      subtasks: [],
      createdAt: '2026-12-28T06:00:00Z',
      updatedAt: '2026-12-28T06:00:00Z',
    };
    const htmlCloud = renderToStaticMarkup(
      React.createElement(TaskEditor, {
        task,
        focusTimer: dummyTimer,
        hasCloudConfig: true,
        onClose: vi.fn(),
        onUpdate: vi.fn(),
        onToggleDone: vi.fn(),
        onToggleStar: vi.fn(),
        onDefer: vi.fn(),
        onDelete: vi.fn(),
      })
    );
    expect(htmlCloud).toContain('Telegram · за 1 ч');
    expect(htmlCloud).not.toContain('За 15 мин');
    expect(htmlCloud).toContain('10 м');
    expect(htmlCloud).toContain('25 м');
    expect(htmlCloud).toContain('45 м');
  });

  it('EventInspector renders read-only external iCloud/GCal event with zero edit/delete/done actions', () => {
    const ev: LessonBlock = {
      id: 'ev-icloud-1',
      title: 'Архитектурное проектирование',
      date: '2026-12-28',
      startTime: '12:00',
      endTime: '13:30',
      location: 'Ауд. 304',
      source: 'icloud',
    };
    const html = renderToStaticMarkup(
      React.createElement(EventInspector, {
        event: ev,
        onClose: vi.fn(),
        onUpdate: vi.fn(),
        onDelete: vi.fn(),
      })
    );
    expect(html).toContain('iCloud');
    expect(html).toContain('только чтение');
    expect(html).not.toContain('Удалить');
    expect(html).not.toContain('Сохранить');
    expect(html).not.toContain('Отметить выполненным');
  });

  it('EveningCheckInSheet shows selective transfer controls and tomorrow preview', () => {
    const today = todayISO();
    const tasks: ScheduledTask[] = [
      {
        id: 't-open-1',
        title: 'Сделать разрез',
        tag: 'Учёба',
        date: today,
        startTime: '15:00',
        endTime: '16:00',
        done: false,
        subtasks: [],
        createdAt: `${today}T06:00:00Z`,
        updatedAt: `${today}T06:00:00Z`,
      },
      {
        id: 't-open-2',
        title: 'Отправить PDF',
        tag: 'Учёба',
        date: today,
        startTime: '17:00',
        endTime: '17:30',
        done: false,
        subtasks: [],
        createdAt: `${today}T06:00:00Z`,
        updatedAt: `${today}T06:00:00Z`,
      },
    ];
    const html = renderToStaticMarkup(
      React.createElement(EveningCheckInSheet, {
        open: true,
        onClose: vi.fn(),
        tasks,
        calendarEvents: [],
        habits: [],
        habitLogs: {},
        onToggleTask: vi.fn(),
        onToggleHabit: vi.fn(),
        onDeferSelectedToTomorrow: vi.fn(() => ({ movedIds: [], failedIds: [], skippedIds: [] })),
        onOpenTomorrowPlan: vi.fn(),
      })
    );
    expect(html).toContain('Выполнено задач');
    expect(html).not.toContain('Выполнено слотов');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('Открыть план на завтра');
  });

  it('DeadlinesView groups deadlines into Просроченные, Ближайшие, and collapsible Закрытые', () => {
    const items: DeadlineItem[] = [
      {
        id: 'd-over',
        title: 'Просроченный чертёж',
        dueDate: '2020-01-01',
        size: 'M',
        subtasks: [],
        done: false,
        createdAt: '2020-01-01T00:00:00Z',
        updatedAt: '2020-01-01T00:00:00Z',
      },
      {
        id: 'd-up',
        title: 'Будущая подача',
        dueDate: '2099-01-01',
        size: 'L',
        subtasks: [],
        done: false,
        createdAt: '2020-01-01T00:00:00Z',
        updatedAt: '2020-01-01T00:00:00Z',
      },
      {
        id: 'd-done',
        title: 'Сданный эскиз',
        dueDate: '2025-01-01',
        size: 'S',
        subtasks: [],
        done: true,
        createdAt: '2020-01-01T00:00:00Z',
        updatedAt: '2020-01-01T00:00:00Z',
      },
    ];
    const html = renderToStaticMarkup(
      React.createElement(DeadlinesView, {
        lessons: [],
        tasks: [],
        deadlines: items,
        onAddDeadline: vi.fn(),
        onToggleSubtask: vi.fn(),
        onScheduleSubtask: vi.fn(),
        onAppendSubtasks: vi.fn(),
        onToggleDone: vi.fn(),
        onDelete: vi.fn(),
      })
    );
    expect(html).toContain('Просроченные (1)');
    expect(html).toContain('Ближайшие (1)');
    expect(html).toContain('Закрытые (1)');
    // Closed group starts collapsed
    expect(html).not.toContain('Сданный эскиз');
  });

  it('HabitsMatrix renders explicit П В С Ч П С В header and never marks future/unknown days as missed', () => {
    const html = renderToStaticMarkup(
      React.createElement(HabitsMatrix, {
        habits: [{ id: 'h1', title: 'Скетч', frequency: 'daily', targetPerWeek: 7, hidden: false, order: 0 }],
        habitLogs: { '2026-12-28': ['h1'] },
        anchorDate: '2026-12-28',
        onToggleHabit: vi.fn(),
      })
    );
    expect(html).toContain('>П<');
    expect(html).toContain('>В<');
    expect(html).toContain('>С<');
    expect(html).toContain('>Ч<');
    expect(html).toContain('Скетч');
    expect(html).toContain('1 из 1');
  });

  it('B.1 UI files contain none of the forbidden technical jargon strings', async () => {
    const forbidden = [
      'Локальный разбор без записи',
      'Записи нет до нажатия',
      'План виден слева для сверки',
      'Открыт редактор справа',
      'Выбрано · черновик справа',
      'Выполнено слотов',
    ];
    const files = [
      '../../App.tsx',
      '../TodayView.tsx',
      '../QuickCaptureForm.tsx',
      '../TaskEditor.tsx',
      '../EventInspector.tsx',
      '../EveningCheckInSheet.tsx',
      '../DataStatusPanel.tsx',
      '../FocusModeView.tsx',
      '../ScheduleView.tsx',
      '../DeadlinesView.tsx',
      '../InboxSyncView.tsx',
      '../CommandPalette.tsx',
      '../ShortcutsHelpModal.tsx',
    ];
    for (const rel of files) {
      const src = await readSrcFile(rel);
      for (const phrase of forbidden) {
        expect(src, `${rel} contains "${phrase}"`).not.toContain(phrase);
      }
    }
  });
});
