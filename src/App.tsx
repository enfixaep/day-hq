import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CalendarDays,
  CalendarRange,
  CheckCircle2,
  CloudOff,
  Compass,
  Inbox,
  Moon,
  Plus,
  RefreshCw,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { LessonBlock, ScheduledTask } from './types';
import { formatRussianHeaderDate, todayISO } from './lib/dates';
import { useHQStore } from './hooks/useHQStore';
import { useFocusTimer } from './hooks/useFocusTimer';
import { TodayView } from './components/TodayView';
import { ScheduleView } from './components/ScheduleView';
import { DeadlinesView } from './components/DeadlinesView';
import { InboxSyncView } from './components/InboxSyncView';
import { TaskSheet } from './components/TaskSheet';
import { EventSheet } from './components/EventSheet';
import { SettingsSheet } from './components/SettingsSheet';
import { QuickCaptureSheet } from './components/QuickCaptureSheet';
import { CommandPalette } from './components/CommandPalette';
import { EveningCheckInSheet } from './components/EveningCheckInSheet';

type ActiveTab = 'today' | 'schedule' | 'deadlines' | 'inbox';

export const App: React.FC = () => {
  const store = useHQStore();
  const focusTimer = useFocusTimer(store.completeFocusSession);
  const [activeTab, setActiveTab] = useState<ActiveTab>('today');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'habits' | 'routines' | 'cloud'>('habits');
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [eveningCheckInOpen, setEveningCheckInOpen] = useState(false);
  const quickInputRef = useRef<HTMLInputElement | null>(null);

  const today = todayISO();
  const { weekday, dayMonth } = formatRussianHeaderDate(today);

  const activeTask: ScheduledTask | null =
    store.state.tasks.find((t) => t.id === selectedTaskId) || null;
  const activeEvent: LessonBlock | null =
    (store.state.customEvents || []).find((e) => e.id === selectedEventId) || null;

  const hasCloudConfig = Boolean(store.settings.endpointUrl && store.settings.secretKey);
  const openSettings = useCallback(
    (tab?: 'habits' | 'routines' | 'cloud') => {
      setSettingsInitialTab(tab ?? (hasCloudConfig ? 'habits' : 'cloud'));
      setSettingsOpen(true);
    },
    [hasCloudConfig]
  );
  const anyOverlayOpen =
    Boolean(activeTask) ||
    Boolean(activeEvent) ||
    settingsOpen ||
    quickCaptureOpen ||
    commandPaletteOpen ||
    eveningCheckInOpen;

  const openCommandPalette = useCallback(() => {
    setSettingsOpen(false);
    setSelectedTaskId(null);
    setSelectedEventId(null);
    setQuickCaptureOpen(false);
    setEveningCheckInOpen(false);
    setCommandPaletteOpen(true);
  }, []);

  // Global Desktop Keyboard Shortcuts (disabled while any dialog/sheet overlay is open)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (anyOverlayOpen) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openCommandPalette();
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
        openCommandPalette();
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
  }, [anyOverlayOpen, openCommandPalette, hasCloudConfig, store]);

  const syncDotColor =
    store.syncStatus === 'synced'
      ? 'bg-[var(--ok)]'
      : store.syncStatus === 'syncing'
      ? 'bg-[var(--accent)]'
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
    Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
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
      {/* DESKTOP ARCHITECTURAL LEFT SIDEBAR */}
      <aside className="hidden lg:flex lg:flex-col lg:w-[256px] lg:shrink-0 lg:sticky lg:top-0 lg:h-[100dvh] border-r border-[var(--border)] bg-[var(--bg-elevated)]/90 backdrop-blur-md p-4 justify-between">
        <div className="space-y-5">
          {/* Brand & Date */}
          <div className="flex items-center gap-3 px-1 pt-1">
            <div className="h-9 w-9 rounded-xl bg-[#1E2E3E] text-[#F7F6F3] flex items-center justify-center shrink-0">
              <Compass className="w-5 h-5" strokeWidth={1.75} />
            </div>
            <div className="min-w-0">
              <div className="text-[15px] font-semibold tracking-tight leading-tight">
                Штаб дня
              </div>
              <div className="text-[12px] text-[var(--text-secondary)] truncate">
                {weekday}, {dayMonth}
              </div>
            </div>
          </div>

          {/* Command Palette Trigger */}
          <button
            type="button"
            onClick={openCommandPalette}
            className="w-full h-10 px-3 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] text-[13px] font-medium flex items-center justify-between hover:opacity-90 active:scale-98 transition-opacity"
          >
            <span className="flex items-center gap-2">
              <Plus className="w-4 h-4" strokeWidth={2} />
              Быстрая команда
            </span>
            <kbd className="font-mono-num text-[11px] opacity-75">Ctrl+K</kbd>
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
                    <Icon className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                    <span className="truncate">{label}</span>
                  </span>
                  <span className="flex items-center gap-2 shrink-0">
                    {badge !== undefined && (
                      <span
                        className={`font-mono-num min-w-[20px] h-5 px-1.5 rounded-md text-[11px] flex items-center justify-center ${
                          badgeAlert
                            ? 'bg-[var(--terra)] text-white font-semibold'
                            : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                        }`}
                      >
                        {badge}
                      </span>
                    )}
                    <kbd className="font-mono-num text-[11px] text-[var(--text-tertiary)] w-3 text-right">
                      {hotkey}
                    </kbd>
                  </span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Footer */}
        <div className="space-y-2 pt-3 border-t border-[var(--border)]">
          <div className="px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className={`h-2 w-2 rounded-full shrink-0 ${syncDotColor}`} />
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-[var(--text)] truncate">
                  {store.syncStatus === 'syncing'
                    ? 'Синхронизация...'
                    : store.pendingOpsCount > 0
                    ? `В очереди: ${store.pendingOpsCount}`
                    : hasCloudConfig
                    ? 'iCloud + Telegram 24/7'
                    : 'Локальный режим'}
                </div>
                <div className="font-mono-num text-[11px] text-[var(--text-tertiary)] truncate">
                  {store.lastSyncedAt
                    ? `Синхр: ${store.lastSyncedAt.slice(11, 16)} · Память ${memoryCount}/250`
                    : `Память: ${memoryCount}/250`}
                </div>
              </div>
            </div>
            {hasCloudConfig && (
              <button
                type="button"
                onClick={() => void store.syncNow()}
                title="Обновить (R)"
                aria-label="Синхронизировать"
                className="h-8 w-8 rounded-lg flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] transition-colors"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${store.syncStatus === 'syncing' ? 'animate-spin' : ''}`}
                  strokeWidth={1.75}
                />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openSettings()}
              className="flex-1 h-9 px-3 rounded-xl border border-[var(--border)] bg-[var(--bg)] text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text)] flex items-center justify-center gap-1.5 transition-colors"
            >
              <Settings className="w-3.5 h-3.5" strokeWidth={1.75} />
              Настройки
            </button>
            <button
              type="button"
              onClick={() =>
                store.setTheme(store.settings.theme === 'dark' ? 'light' : 'dark')
              }
              title="Переключить тему"
              aria-label="Переключить тему"
              className="h-9 w-9 rounded-xl border border-[var(--border)] bg-[var(--bg)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text)] transition-colors"
            >
              {store.settings.theme === 'dark' ? (
                <Sun className="w-4 h-4" strokeWidth={1.75} />
              ) : (
                <Moon className="w-4 h-4" strokeWidth={1.75} />
              )}
            </button>
          </div>
        </div>
      </aside>

      {/* MAIN COLUMN */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Header */}
        <header className="sticky top-0 z-30 bg-[var(--bg)]/92 backdrop-blur-md border-b border-[var(--border)] safe-top lg:pt-4">
          <div
            className={`mx-auto px-4 lg:px-8 py-3 lg:pb-4 flex items-center justify-between ${
              activeTab === 'today' ? 'max-w-lg lg:max-w-5xl' : 'max-w-lg lg:max-w-3xl'
            }`}
          >
            <div>
              <h1 className="text-[22px] lg:text-[24px] font-semibold tracking-tight leading-tight">
                {pageTitle}
              </h1>
              <div className="text-[12.5px] text-[var(--text-secondary)] mt-0.5">
                {weekday}, {dayMonth}
              </div>
            </div>

            <div className="flex items-center gap-2 lg:hidden">
              {hasCloudConfig && (
                <button
                  type="button"
                  onClick={() => void store.syncNow()}
                  aria-label="Синхронизировать с облаком"
                  className="h-11 w-11 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] flex items-center justify-center text-[var(--text-secondary)] active:scale-95 transition-transform"
                >
                  <RefreshCw
                    className={`w-4 h-4 ${store.syncStatus === 'syncing' ? 'animate-spin' : ''}`}
                    strokeWidth={1.75}
                  />
                </button>
              )}
              <button
                type="button"
                onClick={() => openSettings()}
                aria-label="Настройки и синхронизация"
                className="h-11 px-3 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] flex items-center gap-2 text-[12.5px] text-[var(--text-secondary)] active:scale-95 transition-transform"
              >
                <span className={`h-2 w-2 rounded-full ${syncDotColor}`} />
                <Settings className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>
          </div>
        </header>

        {/* Main Content */}
        <main
          className={`flex-1 w-full mx-auto px-4 lg:px-8 pt-4 lg:pt-6 pb-36 lg:pb-10 ${
            activeTab === 'today' ? 'max-w-lg lg:max-w-5xl' : 'max-w-lg lg:max-w-3xl'
          }`}
        >
          {store.storageError && (
            <div
              role="alert"
              className="mb-4 rounded-2xl border border-[var(--terra)]/45 bg-[var(--bg-elevated)] px-3.5 py-3 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-[var(--terra)]">
                  Ошибка локального сохранения
                </div>
                <div className="text-[11.5px] text-[var(--text-secondary)]">
                  {store.storageError}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void store.retryStorageSave()}
                  className="min-h-[40px] px-3 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] text-[12px] font-medium"
                >
                  Повторить
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob([store.exportLocalBackupJson()], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `day-hq-backup-${today}.json`;
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  className="min-h-[40px] px-3 rounded-xl border border-[var(--border)] text-[12px] font-medium text-[var(--text)]"
                >
                  Экспорт JSON
                </button>
              </div>
            </div>
          )}

          {store.conflicts.length > 0 && (
            <div
              role="alert"
              className="mb-4 rounded-2xl border border-[var(--terra)]/40 bg-[var(--bg-elevated)] px-3.5 py-3 space-y-2"
            >
              <div className="text-[13px] font-medium text-[var(--text)]">
                Конфликт синхронизации ({store.conflicts.length})
              </div>
              {store.conflicts.slice(0, 3).map((cf) => (
                <div
                  key={cf.id}
                  className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[var(--border)]"
                >
                  <div className="text-[12px] text-[var(--text-secondary)] truncate">
                    {cf.entityType}: {cf.field || cf.entityId}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => store.resolveConflict(cf.id, 'local')}
                      className="min-h-[36px] px-2.5 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] text-[12px] font-medium"
                    >
                      Оставить локальную
                    </button>
                    <button
                      type="button"
                      onClick={() => store.resolveConflict(cf.id, 'remote')}
                      className="min-h-[36px] px-2.5 rounded-lg border border-[var(--border)] text-[12px] font-medium text-[var(--text-secondary)]"
                    >
                      Принять облачную
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {!hasCloudConfig && (
            <div className="mb-4 rounded-2xl border border-[var(--accent)]/35 bg-[var(--bg-elevated)] px-3.5 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <CloudOff className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.75} />
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[var(--text)] leading-snug">
                    Облако не подключено
                  </div>
                  <div className="text-[11.5px] text-[var(--text-tertiary)] truncate">
                    Вставьте ключ один раз для автосинхронизации
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => openSettings('cloud')}
                className="min-h-[40px] px-3.5 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] text-[12.5px] font-medium shrink-0 active:scale-95 transition-transform"
              >
                Подключить
              </button>
            </div>
          )}

          {activeTab === 'today' && (
            <TodayView
              calendarEvents={store.calendarEvents}
              tasks={store.state.tasks}
              deadlines={store.state.deadlines}
              habits={store.state.habits}
              habitLogs={store.state.habitLogs}
              focusTimer={focusTimer}
              quickInputRef={quickInputRef}
              onQuickAdd={store.addQuickItem}
              onToggleTask={store.toggleTask}
              onDeferTask={store.deferTask}
              onDeferTaskIds={store.deferTaskIdsToTomorrow}
              onMoveTaskToToday={store.moveTaskToToday}
              onSelectTask={(t) => setSelectedTaskId(t.id)}
              onSelectTaskById={(id) => setSelectedTaskId(id)}
              onSelectEvent={(ev) => setSelectedEventId(ev.id)}
              onToggleHabit={store.toggleHabitToday}
              onOpenHabitSettings={() => openSettings('habits')}
              onOpenScheduleTab={() => setActiveTab('schedule')}
              onOpenDeadlinesTab={() => setActiveTab('deadlines')}
              onOpenEveningCheckIn={() => setEveningCheckInOpen(true)}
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
              onAppendSubtasks={store.appendDeadlineSubtasks}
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
              onAddInbox={(txt, tag) => store.addQuickItem(txt, false, tag)}
              onPromoteToToday={store.promoteInboxToToday}
              onRemoveInbox={store.removeInboxItem}
              onSaveMemory={store.saveMemoryFact}
              onDeleteMemory={store.deleteMemoryFact}
              onSyncNow={() => void store.syncNow()}
            />
          )}
        </main>
      </div>

      {/* Mobile Floating Thumb-Zone '+' Button (Things 3) */}
      {!anyOverlayOpen && (
        <button
          type="button"
          onClick={() => setQuickCaptureOpen(true)}
          aria-label="Добавить задачу или событие"
          className="lg:hidden fixed right-4 bottom-[84px] z-30 h-14 w-14 rounded-2xl bg-[var(--text)] text-[var(--bg-elevated)] shadow-lg flex items-center justify-center active:scale-95 transition-transform"
        >
          <Plus className="w-6 h-6" strokeWidth={2} />
        </button>
      )}

      {/* iOS Bottom Tab Bar */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-40 border-t border-[var(--border)] bg-[var(--bg-elevated)]/94 backdrop-blur-md safe-bottom-nav">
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
                <Icon className="w-5 h-5" strokeWidth={1.75} />
                {badge !== undefined && badgeAlert && (
                  <span className="font-mono-num absolute -top-1 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[var(--terra)] text-white text-[10px] font-semibold flex items-center justify-center">
                    {badge}
                  </span>
                )}
              </div>
              <span className="text-[11px] font-medium">{shortLabel}</span>
            </button>
          ))}
        </div>
      </nav>

      {/* Floating Undo / Info Toast */}
      {store.toast && (
        <div className="fixed bottom-24 lg:bottom-6 inset-x-0 lg:left-[256px] z-50 px-4 pointer-events-none flex justify-center">
          <div className="pointer-events-auto max-w-md w-full rounded-2xl bg-[var(--text)] text-[var(--bg-elevated)] pl-4 pr-1.5 py-1.5 shadow-lg flex items-center justify-between gap-2 text-[13px]">
            <span className="truncate py-2">{store.toast.message}</span>
            <div className="flex items-center gap-1 shrink-0">
              {store.toast.canUndo && (
                <button
                  type="button"
                  onClick={store.undoLast}
                  className="min-h-[44px] h-11 px-3.5 rounded-xl bg-[var(--bg-elevated)]/20 font-medium text-[12.5px] flex items-center justify-center active:scale-95 transition-transform"
                >
                  Отменить
                </button>
              )}
              <button
                type="button"
                onClick={store.dismissToast}
                aria-label="Закрыть"
                className="min-h-[44px] min-w-[44px] h-11 w-11 rounded-xl flex items-center justify-center opacity-75 hover:opacity-100 active:bg-[var(--bg-elevated)]/15 transition-colors"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sheets & Modals */}
      <QuickCaptureSheet
        open={quickCaptureOpen}
        onClose={() => setQuickCaptureOpen(false)}
        onQuickAdd={store.addQuickItem}
      />

      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        hasCloudConfig={hasCloudConfig}
        isDark={
          store.settings.theme === 'dark' ||
          (store.settings.theme === 'system' &&
            typeof document !== 'undefined' &&
            document.documentElement.classList.contains('dark'))
        }
        onQuickAdd={store.addQuickItem}
        onNavigate={setActiveTab}
        onOpenEveningCheckIn={() => setEveningCheckInOpen(true)}
        onSyncNow={() => void store.syncNow()}
        onOpenSettings={() => openSettings()}
        onToggleTheme={() => {
          const currentlyDark =
            store.settings.theme === 'dark' ||
            (store.settings.theme === 'system' &&
              typeof document !== 'undefined' &&
              document.documentElement.classList.contains('dark'));
          store.setTheme(currentlyDark ? 'light' : 'dark');
        }}
      />

      <EveningCheckInSheet
        open={eveningCheckInOpen}
        onClose={() => setEveningCheckInOpen(false)}
        tasks={store.state.tasks}
        habits={store.state.habits}
        habitLogs={store.state.habitLogs}
        onToggleTask={store.toggleTask}
        onToggleHabit={store.toggleHabitToday}
        onDeferAllToTomorrow={store.deferAllTodayToTomorrow}
      />

      <TaskSheet
        task={activeTask}
        focusTimer={focusTimer}
        onClose={() => setSelectedTaskId(null)}
        onUpdate={store.updateTask}
        onToggleDone={store.toggleTask}
        onToggleStar={store.toggleTaskStar}
        onDefer={store.deferTask}
        onDelete={store.deleteTask}
      />

      <EventSheet
        event={activeEvent}
        onClose={() => setSelectedEventId(null)}
        onUpdate={store.updateCustomScheduleEvent}
        onDelete={store.deleteCustomScheduleEvent}
      />

      <SettingsSheet
        open={settingsOpen}
        initialTab={settingsInitialTab}
        onClose={() => setSettingsOpen(false)}
        habits={store.state.habits}
        routines={store.state.routines || []}
        icsUrl={store.state.icsUrl || ''}
        extraIcsUrl={store.state.extraIcsUrl || ''}
        settings={store.settings}
        onSaveHabit={store.saveHabit}
        onToggleHabitHidden={store.toggleHabitHidden}
        onDeleteHabit={store.deleteHabit}
        onSaveRoutine={store.saveRoutine}
        onToggleRoutineEnabled={store.toggleRoutineEnabled}
        onDeleteRoutine={store.deleteRoutine}
        onSaveCalendarUrls={store.setCalendarUrls}
        onImportIcsFile={store.importIcsTextLocally}
        onUpdateCloudSettings={store.updateCloudSettings}
        onSetTheme={store.setTheme}
        onTestReminder={store.triggerTestReminder}
        onRetryIcloudFailed={store.retryIcloudFailed}
      />
    </div>
  );
};
