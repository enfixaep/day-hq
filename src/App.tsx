import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CalendarDays,
  CalendarRange,
  CheckCircle2,
  Compass,
  Inbox,
  Moon,
  Plus,
  RefreshCw,
  Settings,
  Sun,
} from 'lucide-react';
import { LessonBlock, ScheduledTask } from './types';
import { formatRussianHeaderDate, todayISO } from './lib/dates';
import { useHQStore } from './hooks/useHQStore';
import { TodayView } from './components/TodayView';
import { ScheduleView } from './components/ScheduleView';
import { DeadlinesView } from './components/DeadlinesView';
import { InboxSyncView } from './components/InboxSyncView';
import { TaskSheet } from './components/TaskSheet';
import { EventSheet } from './components/EventSheet';
import { SettingsSheet } from './components/SettingsSheet';

type ActiveTab = 'today' | 'schedule' | 'deadlines' | 'inbox';

export const App: React.FC = () => {
  const store = useHQStore();
  const [activeTab, setActiveTab] = useState<ActiveTab>('today');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const quickInputRef = useRef<HTMLInputElement | null>(null);

  const today = todayISO();
  const { weekday, dayMonth } = formatRussianHeaderDate(today);

  const activeTask: ScheduledTask | null =
    store.state.tasks.find((t) => t.id === selectedTaskId) || null;
  const activeEvent: LessonBlock | null =
    (store.state.customEvents || []).find((e) => e.id === selectedEventId) || null;

  const hasCloudConfig = Boolean(store.settings.endpointUrl && store.settings.secretKey);

  const focusQuickCapture = useCallback(() => {
    setActiveTab('today');
    window.setTimeout(() => {
      quickInputRef.current?.focus();
    }, 30);
  }, []);

  // Global Desktop Keyboard Shortcuts (Akiflow / Things 3 ergonomics)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSettingsOpen(false);
        setSelectedTaskId(null);
        setSelectedEventId(null);
        focusQuickCapture();
        return;
      }

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === '/') {
        e.preventDefault();
        focusQuickCapture();
      } else if (e.key === '1') {
        setActiveTab('today');
      } else if (e.key === '2') {
        setActiveTab('schedule');
      } else if (e.key === '3') {
        setActiveTab('deadlines');
      } else if (e.key === '4') {
        setActiveTab('inbox');
      } else if (e.key.toLowerCase() === 'r' && hasCloudConfig) {
        void store.syncNow();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [focusQuickCapture, hasCloudConfig, store]);

  const syncDotColor =
    store.syncStatus === 'synced'
      ? 'bg-[var(--ok)]'
      : store.syncStatus === 'syncing'
      ? 'bg-[var(--accent)] animate-pulse'
      : store.syncStatus === 'error'
      ? 'bg-[var(--terra)]'
      : 'bg-[var(--border-strong)]';

  const todayOpenTasksCount = store.state.tasks.filter(
    (t) => t.date === today && !t.done
  ).length;
  const activeDeadlinesCount = store.state.deadlines.filter((d) => !d.done).length;
  const inboxCount = store.state.inbox.length;
  const memoryCount = (store.state.memory || []).length;

  const pageTitle =
    activeTab === 'today'
      ? 'Сегодня'
      : activeTab === 'schedule'
      ? 'Расписание'
      : activeTab === 'deadlines'
      ? 'Дедлайны и учёба'
      : 'Входящие и память';

  const navItems: Array<{
    id: ActiveTab;
    label: string;
    shortLabel: string;
    hotkey: string;
    badge?: number;
    badgeAlert?: boolean;
    Icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      id: 'today',
      label: 'Сегодня',
      shortLabel: 'Сегодня',
      hotkey: '1',
      badge: todayOpenTasksCount || undefined,
      Icon: CheckCircle2,
    },
    {
      id: 'schedule',
      label: 'Расписание',
      shortLabel: 'Расписание',
      hotkey: '2',
      Icon: CalendarDays,
    },
    {
      id: 'deadlines',
      label: 'Дедлайны и учёба',
      shortLabel: 'Дедлайны',
      hotkey: '3',
      badge: activeDeadlinesCount || undefined,
      Icon: CalendarRange,
    },
    {
      id: 'inbox',
      label: 'Входящие и память',
      shortLabel: 'Входящие',
      hotkey: '4',
      badge: inboxCount || undefined,
      badgeAlert: inboxCount > 0,
      Icon: Inbox,
    },
  ];

  return (
    <div className="min-h-[100dvh] flex flex-col lg:flex-row bg-[var(--bg)] text-[var(--text)]">
      {/* DESKTOP ARCHITECTURAL LEFT SIDEBAR (visible on >= 1024px) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-[258px] lg:shrink-0 lg:sticky lg:top-0 lg:h-[100dvh] border-r border-[var(--border)] bg-[var(--bg-elevated)]/80 backdrop-blur-md p-4 justify-between">
        <div className="space-y-5">
          {/* Brand & Date */}
          <div className="flex items-center gap-3 px-1 pt-0.5">
            <div className="h-9 w-9 rounded-xl bg-[#1E2E3E] text-[#F7F6F3] flex items-center justify-center shadow-xs shrink-0">
              <Compass className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-[15.5px] font-semibold tracking-tight leading-tight">
                Штаб дня
              </div>
              <div className="text-[11.5px] text-[var(--text-secondary)] truncate">
                {weekday}, {dayMonth}
              </div>
            </div>
          </div>

          {/* Quick AI Capture Trigger */}
          <button
            type="button"
            onClick={focusQuickCapture}
            className="w-full h-10 px-3 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] text-[13px] font-medium flex items-center justify-between hover:opacity-92 active:scale-98 transition-all"
          >
            <span className="flex items-center gap-2">
              <Plus className="w-4 h-4" />
              Быстрый ИИ-ввод
            </span>
            <kbd className="text-[10.5px] opacity-75 font-mono">Ctrl+K</kbd>
          </button>

          {/* Navigation Links */}
          <nav className="space-y-1">
            {navItems.map(({ id, label, hotkey, badge, badgeAlert, Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`w-full h-10 px-3 rounded-xl flex items-center justify-between text-[13.5px] font-medium transition-colors ${
                    active
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text)]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{label}</span>
                  </span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    {badge !== undefined && (
                      <span
                        className={`min-w-[20px] h-5 px-1.5 rounded-full text-[11px] tabular-nums flex items-center justify-center ${
                          badgeAlert
                            ? 'bg-[var(--terra)] text-white font-semibold'
                            : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                        }`}
                      >
                        {badge}
                      </span>
                    )}
                    <kbd className="text-[10.5px] text-[var(--text-tertiary)] font-mono w-3.5 text-right">
                      {hotkey}
                    </kbd>
                  </span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Footer: Cloud Status, Theme & Settings */}
        <div className="space-y-2 pt-3 border-t border-[var(--border)]">
          <div className="px-2 py-1.5 rounded-xl bg-[var(--bg)] border border-[var(--border)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className={`h-2 w-2 rounded-full shrink-0 ${syncDotColor}`} />
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-[var(--text)] truncate">
                  {store.syncStatus === 'syncing'
                    ? 'Синхронизация...'
                    : hasCloudConfig
                    ? 'iCloud + Telegram 24/7'
                    : 'Локальный режим'}
                </div>
                <div className="text-[10.5px] text-[var(--text-tertiary)] truncate">
                  Память бота: {memoryCount}/250 · пуш за 1 ч
                </div>
              </div>
            </div>
            {hasCloudConfig && (
              <button
                type="button"
                onClick={() => void store.syncNow()}
                title="Обновить (R)"
                aria-label="Синхронизировать"
                className="h-7 w-7 rounded-lg flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${store.syncStatus === 'syncing' ? 'animate-spin' : ''}`}
                />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="flex-1 h-9 px-3 rounded-xl border border-[var(--border)] bg-[var(--bg)] text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text)] flex items-center justify-center gap-1.5"
            >
              <Settings className="w-3.5 h-3.5" />
              Настройки
            </button>
            <button
              type="button"
              onClick={() =>
                store.setTheme(store.settings.theme === 'dark' ? 'light' : 'dark')
              }
              title="Переключить тему"
              aria-label="Переключить тему"
              className="h-9 w-9 rounded-xl border border-[var(--border)] bg-[var(--bg)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text)]"
            >
              {store.settings.theme === 'dark' ? (
                <Sun className="w-3.5 h-3.5" />
              ) : (
                <Moon className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>
      </aside>

      {/* MAIN COLUMN */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Header (Mobile sticky header + Desktop clean section header) */}
        <header className="sticky top-0 z-30 bg-[var(--bg)]/90 backdrop-blur-md border-b border-[var(--border)]/70 safe-top lg:pt-4">
          <div
            className={`mx-auto px-4 lg:px-8 py-2.5 lg:pb-3.5 flex items-center justify-between ${
              activeTab === 'today' ? 'max-w-lg lg:max-w-5xl' : 'max-w-lg lg:max-w-3xl'
            }`}
          >
            <div>
              <div className="text-[11.5px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
                {weekday} · {dayMonth}
              </div>
              <h1 className="text-[21px] lg:text-[24px] font-semibold tracking-tight leading-tight">
                {pageTitle}
              </h1>
            </div>

            <div className="flex items-center gap-1.5 lg:hidden">
              {hasCloudConfig && (
                <button
                  type="button"
                  onClick={() => void store.syncNow()}
                  aria-label="Синхронизировать с облаком"
                  className="h-10 w-10 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] flex items-center justify-center text-[var(--text-secondary)] active:scale-96"
                >
                  <RefreshCw
                    className={`w-4 h-4 ${store.syncStatus === 'syncing' ? 'animate-spin' : ''}`}
                  />
                </button>
              )}
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                aria-label="Настройки и синхронизация"
                className="h-10 px-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] flex items-center gap-2 text-[12px] text-[var(--text-secondary)] active:scale-96"
              >
                <span className={`h-2 w-2 rounded-full ${syncDotColor}`} />
                <span className="hidden xs:inline">
                  {store.syncStatus === 'syncing'
                    ? 'Синхр.'
                    : hasCloudConfig
                    ? 'Облако'
                    : 'Локально'}
                </span>
                <Settings className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </header>

        {/* Main Content */}
        <main
          className={`flex-1 w-full mx-auto px-4 lg:px-8 pt-4 lg:pt-6 pb-24 lg:pb-10 ${
            activeTab === 'today' ? 'max-w-lg lg:max-w-5xl' : 'max-w-lg lg:max-w-3xl'
          }`}
        >
          {activeTab === 'today' && (
            <TodayView
              calendarEvents={store.calendarEvents}
              tasks={store.state.tasks}
              deadlines={store.state.deadlines}
              habits={store.state.habits}
              habitLogs={store.state.habitLogs}
              quickInputRef={quickInputRef}
              onQuickAdd={store.addQuickItem}
              onToggleTask={store.toggleTask}
              onDeferTask={store.deferTask}
              onMoveTaskToToday={store.moveTaskToToday}
              onSelectTask={(t) => setSelectedTaskId(t.id)}
              onSelectEvent={(ev) => setSelectedEventId(ev.id)}
              onToggleHabit={store.toggleHabitToday}
              onOpenHabitSettings={() => setSettingsOpen(true)}
              onOpenScheduleTab={() => setActiveTab('schedule')}
              onOpenDeadlinesTab={() => setActiveTab('deadlines')}
            />
          )}

          {activeTab === 'schedule' && (
            <ScheduleView
              calendarEvents={store.calendarEvents}
              tasks={store.state.tasks}
              onSelectTask={(t) => setSelectedTaskId(t.id)}
              onSelectEvent={(ev) => setSelectedEventId(ev.id)}
              onToggleTask={store.toggleTask}
              onAddTaskAtSlot={store.addTaskAtSlot}
              onAddCustomEvent={store.addCustomScheduleEvent}
              onDeleteCustomEvent={store.deleteCustomScheduleEvent}
            />
          )}

          {activeTab === 'deadlines' && (
            <DeadlinesView
              lessons={store.calendarEvents}
              tasks={store.state.tasks}
              deadlines={store.state.deadlines}
              onAddDeadline={store.addDeadline}
              onToggleSubtask={store.toggleDeadlineSubtask}
              onScheduleSubtask={store.scheduleDeadlineSubtask}
              onToggleDone={store.toggleDeadlineDone}
              onDelete={store.deleteDeadline}
            />
          )}

          {activeTab === 'inbox' && (
            <InboxSyncView
              inbox={store.state.inbox}
              memory={store.state.memory || []}
              agentLogs={store.state.agentLogs}
              syncStatus={store.syncStatus}
              lastSyncedAt={store.lastSyncedAt}
              syncError={store.syncError}
              hasCloudConfig={hasCloudConfig}
              lessonsCount={store.calendarEvents.length}
              onAddInbox={(txt, tag) => store.addQuickItem(txt, false, tag)}
              onPromoteToToday={store.promoteInboxToToday}
              onRemoveInbox={store.removeInboxItem}
              onSaveMemory={store.saveMemoryFact}
              onDeleteMemory={store.deleteMemoryFact}
              onSyncNow={() => void store.syncNow()}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          )}
        </main>
      </div>

      {/* iOS Bottom Tab Bar (4 tabs — hidden on Desktop >= 1024px) */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-40 border-t border-[var(--border)] bg-[var(--bg-elevated)]/92 backdrop-blur-md safe-bottom-nav">
        <div className="max-w-lg mx-auto px-2 pt-1.5 grid grid-cols-4 gap-1">
          {navItems.map(({ id, shortLabel, badge, badgeAlert, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors ${
                activeTab === id ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]'
              }`}
            >
              <div className="relative">
                <Icon className="w-5 h-5" />
                {badge !== undefined && badgeAlert && (
                  <span className="absolute -top-1 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[var(--terra)] text-white text-[10px] font-semibold tabular-nums flex items-center justify-center">
                    {badge}
                  </span>
                )}
              </div>
              <span className="text-[10.5px] font-medium">{shortLabel}</span>
            </button>
          ))}
        </div>
      </nav>

      {/* Floating Undo / Info Toast */}
      {store.toast && (
        <div className="fixed bottom-20 lg:bottom-6 inset-x-0 lg:left-[258px] z-50 px-4 pointer-events-none flex justify-center">
          <div className="pointer-events-auto max-w-md w-full rounded-2xl bg-[var(--text)] text-[var(--bg-elevated)] px-4 py-2.5 shadow-lg flex items-center justify-between gap-3 text-[13px]">
            <span className="truncate">{store.toast.message}</span>
            <div className="flex items-center gap-2 shrink-0">
              {store.toast.canUndo && (
                <button
                  type="button"
                  onClick={store.undoLast}
                  className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)]/18 font-semibold text-[12.5px] active:scale-95"
                >
                  Отменить
                </button>
              )}
              <button
                type="button"
                onClick={store.dismissToast}
                aria-label="Закрыть"
                className="opacity-70 hover:opacity-100 text-[12px] px-1"
              >
                ✕
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sheets / Modals */}
      <TaskSheet
        task={activeTask}
        onClose={() => setSelectedTaskId(null)}
        onUpdate={store.updateTask}
        onToggleDone={store.toggleTask}
        onDefer={store.deferTask}
        onDelete={store.deleteTask}
        onFocusCompleted={store.completeFocusSession}
      />

      <EventSheet
        event={activeEvent}
        onClose={() => setSelectedEventId(null)}
        onUpdate={store.updateCustomScheduleEvent}
        onDelete={store.deleteCustomScheduleEvent}
      />

      <SettingsSheet
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        habits={store.state.habits}
        icsUrl={store.state.icsUrl || ''}
        extraIcsUrl={store.state.extraIcsUrl || ''}
        settings={store.settings}
        onSaveHabit={store.saveHabit}
        onToggleHabitHidden={store.toggleHabitHidden}
        onDeleteHabit={store.deleteHabit}
        onSaveCalendarUrls={store.setCalendarUrls}
        onImportIcsFile={store.importIcsTextLocally}
        onUpdateCloudSettings={store.updateCloudSettings}
        onSetTheme={store.setTheme}
        onTestReminder={store.triggerTestReminder}
      />
    </div>
  );
};
