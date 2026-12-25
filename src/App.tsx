import React, { useState } from 'react';
import { CalendarDays, CalendarRange, CheckCircle2, Inbox, RefreshCw, Settings } from 'lucide-react';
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

  const today = todayISO();
  const { weekday, dayMonth } = formatRussianHeaderDate(today);

  const activeTask: ScheduledTask | null =
    store.state.tasks.find((t) => t.id === selectedTaskId) || null;
  const activeEvent: LessonBlock | null =
    (store.state.customEvents || []).find((e) => e.id === selectedEventId) || null;

  const hasCloudConfig = Boolean(store.settings.endpointUrl && store.settings.secretKey);

  const syncDotColor =
    store.syncStatus === 'synced'
      ? 'bg-[var(--ok)]'
      : store.syncStatus === 'syncing'
      ? 'bg-[var(--accent)] animate-pulse'
      : store.syncStatus === 'error'
      ? 'bg-[var(--terra)]'
      : 'bg-[var(--border-strong)]';

  return (
    <div className="min-h-[100dvh] flex flex-col bg-[var(--bg)] text-[var(--text)]">
      {/* Top Header */}
      <header className="sticky top-0 z-30 bg-[var(--bg)]/90 backdrop-blur-md border-b border-[var(--border)]/70 safe-top">
        <div className="max-w-lg mx-auto px-4 py-2.5 flex items-center justify-between">
          <div>
            <div className="text-[11.5px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
              {weekday} · {dayMonth}
            </div>
            <h1 className="text-[21px] font-semibold tracking-tight leading-tight">
              {activeTab === 'today'
                ? 'Сегодня'
                : activeTab === 'schedule'
                ? 'Расписание'
                : activeTab === 'deadlines'
                ? 'Дедлайны и учёба'
                : 'Входящие'}
            </h1>
          </div>

          <div className="flex items-center gap-1.5">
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
      <main className="flex-1 max-w-lg w-full mx-auto px-4 pt-4 pb-24">
        {activeTab === 'today' && (
          <TodayView
            calendarEvents={store.calendarEvents}
            tasks={store.state.tasks}
            habits={store.state.habits}
            habitLogs={store.state.habitLogs}
            onQuickAdd={store.addQuickItem}
            onToggleTask={store.toggleTask}
            onDeferTask={store.deferTask}
            onSelectTask={(t) => setSelectedTaskId(t.id)}
            onSelectEvent={(ev) => setSelectedEventId(ev.id)}
            onToggleHabit={store.toggleHabitToday}
            onOpenHabitSettings={() => setSettingsOpen(true)}
            onOpenScheduleTab={() => setActiveTab('schedule')}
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
            agentLogs={store.state.agentLogs}
            syncStatus={store.syncStatus}
            lastSyncedAt={store.lastSyncedAt}
            syncError={store.syncError}
            hasCloudConfig={hasCloudConfig}
            lessonsCount={store.calendarEvents.length}
            onAddInbox={(txt, tag) => store.addQuickItem(txt, false, tag)}
            onPromoteToToday={store.promoteInboxToToday}
            onRemoveInbox={store.removeInboxItem}
            onSyncNow={() => void store.syncNow()}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        )}
      </main>

      {/* iOS Bottom Tab Bar (4 tabs) */}
      <nav className="fixed bottom-0 inset-x-0 z-40 border-t border-[var(--border)] bg-[var(--bg-elevated)]/92 backdrop-blur-md safe-bottom-nav">
        <div className="max-w-lg mx-auto px-2 pt-1.5 grid grid-cols-4 gap-1">
          <button
            type="button"
            onClick={() => setActiveTab('today')}
            className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors ${
              activeTab === 'today' ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]'
            }`}
          >
            <CheckCircle2 className="w-5 h-5" />
            <span className="text-[10.5px] font-medium">Сегодня</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('schedule')}
            className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors ${
              activeTab === 'schedule' ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]'
            }`}
          >
            <CalendarDays className="w-5 h-5" />
            <span className="text-[10.5px] font-medium">Расписание</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('deadlines')}
            className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors relative ${
              activeTab === 'deadlines' ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]'
            }`}
          >
            <CalendarRange className="w-5 h-5" />
            <span className="text-[10.5px] font-medium">Дедлайны</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('inbox')}
            className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors relative ${
              activeTab === 'inbox' ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]'
            }`}
          >
            <div className="relative">
              <Inbox className="w-5 h-5" />
              {store.state.inbox.length > 0 && (
                <span className="absolute -top-1 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[var(--terra)] text-white text-[10px] font-semibold tabular-nums flex items-center justify-center">
                  {store.state.inbox.length}
                </span>
              )}
            </div>
            <span className="text-[10.5px] font-medium">Входящие</span>
          </button>
        </div>
      </nav>

      {/* Floating Undo / Info Toast */}
      {store.toast && (
        <div className="fixed bottom-20 inset-x-0 z-50 px-4 pointer-events-none flex justify-center">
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

      {/* Bottom Sheets */}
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
      />
    </div>
  );
};
