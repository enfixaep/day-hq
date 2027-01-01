import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarDays,
  CalendarRange,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CloudOff,
  Compass,
  HelpCircle,
  Inbox,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { LessonBlock, ScheduledTask } from './types';
import { formatRussianHeaderDate, FreeWindow, todayISO } from './lib/dates';
import {
  buildMonthCalendarGrid,
  deriveDataHealthStatus,
  formatMonthTitleRu,
  mapHotkeyFromEvent,
  shiftYearMonth,
} from './lib/viewHelpers';
import { useHQStore } from './hooks/useHQStore';
import { useFocusTimer } from './hooks/useFocusTimer';
import { useHorizontalSwipe } from './hooks/useHorizontalSwipe';
import { TodayView } from './components/TodayView';
import { ScheduleView } from './components/ScheduleView';
import { DeadlinesView } from './components/DeadlinesView';
import { InboxSyncView } from './components/InboxSyncView';
import { TaskSheet } from './components/TaskSheet';
import { TaskEditor, TaskEditorDraft } from './components/TaskEditor';
import { EventSheet } from './components/EventSheet';
import { EventInspector } from './components/EventInspector';
import { SettingsSheet } from './components/SettingsSheet';
import { QuickCaptureSheet } from './components/QuickCaptureSheet';
import {
  createEmptyQuickCaptureDraft,
  QuickCaptureDraft,
} from './components/QuickCaptureForm';
import { CommandPalette } from './components/CommandPalette';
import { EveningCheckInSheet } from './components/EveningCheckInSheet';
import { FocusModeView } from './components/FocusModeView';
import { DataStatusPanel } from './components/DataStatusPanel';
import { ShortcutsHelpModal } from './components/ShortcutsHelpModal';
import { BottomSheet } from './components/BottomSheet';

type ActiveTab = 'today' | 'schedule' | 'deadlines' | 'inbox';
const TAB_ORDER: ActiveTab[] = ['today', 'schedule', 'deadlines', 'inbox'];

function useIsWideDesktop(): boolean {
  const [wide, setWide] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : false
  );
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1280px)');
    const update = () => setWide(mq.matches);
    update();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', update);
      return () => mq.removeEventListener('change', update);
    }
    mq.addListener(update);
    return () => mq.removeListener(update);
  }, []);
  return wide;
}

const MINI_DOW = ['П', 'В', 'С', 'Ч', 'П', 'С', 'В'];

export const App: React.FC = () => {
  const store = useHQStore();
  const focusTimer = useFocusTimer(store.completeFocusSession);
  const isWideDesktop = useIsWideDesktop();

  const [today, setToday] = useState<string>(() => todayISO());
  const [nowMins, setNowMins] = useState<number>(() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  });

  const [activeTab, setActiveTab] = useState<ActiveTab>('today');
  const prevTabRef = useRef<ActiveTab>('today');
  const tabDirRef = useRef<'none' | 'left' | 'right'>('none');
  if (prevTabRef.current !== activeTab) {
    const prevIdx = TAB_ORDER.indexOf(prevTabRef.current);
    const nextIdx = TAB_ORDER.indexOf(activeTab);
    tabDirRef.current = nextIdx > prevIdx ? 'right' : nextIdx < prevIdx ? 'left' : 'none';
    prevTabRef.current = activeTab;
  }
  const activeTabIdx = TAB_ORDER.indexOf(activeTab);
  const tabAnimClass =
    tabDirRef.current === 'right'
      ? 'animate-tab-from-right'
      : tabDirRef.current === 'left'
      ? 'animate-tab-from-left'
      : '';

  // Smooth Toast enter/exit + swipe-to-dismiss
  const [renderedToast, setRenderedToast] = useState(store.toast);
  const [toastExiting, setToastExiting] = useState(false);
  useEffect(() => {
    if (store.toast) {
      setRenderedToast(store.toast);
      setToastExiting(false);
      return;
    }
    if (!renderedToast) return;
    setToastExiting(true);
    const timer = window.setTimeout(() => {
      setRenderedToast(null);
      setToastExiting(false);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [store.toast, renderedToast]);

  const toastSwipe = useHorizontalSwipe({
    onSwipeLeft: store.dismissToast,
    onSwipeRight: store.dismissToast,
    enabled: Boolean(store.toast),
  });
  const [selectedDate, setSelectedDate] = useState<string>(() => todayISO());
  const [calMonth, setCalMonth] = useState<{ year: number; month0: number }>(() => {
    const d = new Date();
    return { year: d.getFullYear(), month0: d.getMonth() };
  });

  const prevTodayRef = useRef<string>(today);
  const selectedDateRef = useRef<string>(selectedDate);
  selectedDateRef.current = selectedDate;

  useEffect(() => {
    let timeoutId: number | null = null;
    const syncClock = () => {
      const d = new Date();
      setNowMins(d.getHours() * 60 + d.getMinutes());
      const iso = todayISO();
      const prevIso = prevTodayRef.current;
      if (iso !== prevIso) {
        prevTodayRef.current = iso;
        setToday(iso);
        // Advance selectedDate across midnight automatically when user was viewing "today"
        if (selectedDateRef.current === prevIso) {
          setSelectedDate(iso);
          const [y, m] = iso.split('-').map(Number);
          if (y && m) setCalMonth({ year: y, month0: m - 1 });
        }
      }
    };
    const scheduleNextMinute = () => {
      const d = new Date();
      const delayMs = Math.max(500, (60 - d.getSeconds()) * 1000 - d.getMilliseconds() + 50);
      timeoutId = window.setTimeout(() => {
        syncClock();
        scheduleNextMinute();
      }, delayMs);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncClock();
    };
    syncClock();
    scheduleNextMinute();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [dataStatusOpen, setDataStatusOpen] = useState(false);
  const [focusModeOpen, setFocusModeOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'habits' | 'routines' | 'cloud'>('habits');
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [eveningCheckInOpen, setEveningCheckInOpen] = useState(false);

  const [quickDraft, setQuickDraft] = useState<QuickCaptureDraft>(() =>
    createEmptyQuickCaptureDraft()
  );

  const quickInputRef = useRef<HTMLInputElement | null>(null);
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const taskEditorDraftsRef = useRef<Record<string, TaskEditorDraft>>({});

  const handleChangeQuickDraft = useCallback((patch: Partial<QuickCaptureDraft>) => {
    setQuickDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  const restoreFocusToTrigger = useCallback(() => {
    const el = lastTriggerRef.current;
    lastTriggerRef.current = null;
    if (el && document.contains(el)) {
      window.requestAnimationFrame(() => el.focus());
    }
  }, []);

  const closeEditors = useCallback(() => {
    if (selectedTaskId) {
      delete taskEditorDraftsRef.current[selectedTaskId];
    }
    setSelectedTaskId(null);
    setSelectedEventId(null);
    setDataStatusOpen(false);
    restoreFocusToTrigger();
  }, [restoreFocusToTrigger, selectedTaskId]);

  const handleSelectDate = useCallback((iso: string) => {
    setSelectedDate(iso);
    const [y, m] = iso.split('-').map(Number);
    if (y && m) {
      setCalMonth({ year: y, month0: m - 1 });
    }
  }, []);

  const handleSelectTask = useCallback((taskId: string, triggerEl?: HTMLElement | null) => {
    if (triggerEl) lastTriggerRef.current = triggerEl;
    setSelectedEventId(null);
    setDataStatusOpen(false);
    setSelectedTaskId(taskId);
  }, []);

  const handleSelectEvent = useCallback((ev: LessonBlock, triggerEl?: HTMLElement | null) => {
    if (triggerEl) lastTriggerRef.current = triggerEl;
    setSelectedTaskId(null);
    setDataStatusOpen(false);
    setSelectedEventId(ev.id);
  }, []);

  const handleOpenDataStatus = useCallback(() => {
    setSelectedTaskId(null);
    setSelectedEventId(null);
    setDataStatusOpen(true);
  }, []);

  const handleOpenMobileCapture = useCallback(
    (presetWindow?: FreeWindow) => {
      if (presetWindow) {
        setQuickDraft((prev) => ({
          ...prev,
          autoPlace: true,
          overrideDate: selectedDate,
          overrideStartTime: presetWindow.startTime,
          overrideDurationMins: Math.min(60, Math.max(30, presetWindow.durationMins)),
        }));
      }
      setQuickCaptureOpen(true);
    },
    [selectedDate]
  );

  const { weekday, dayMonth } = formatRussianHeaderDate(today);

  const activeTask: ScheduledTask | null =
    store.state.tasks.find((t) => t.id === selectedTaskId) || null;

  // Allow inspecting ALL events (both manual custom events AND read-only iCloud/Google events)
  const activeEvent: LessonBlock | null = useMemo(() => {
    if (!selectedEventId) return null;
    return store.calendarEvents.find((e) => e.id === selectedEventId) || null;
  }, [store.calendarEvents, selectedEventId]);

  const hasCloudConfig = Boolean(store.settings.endpointUrl && store.settings.secretKey);
  const openSettings = useCallback(
    (tab?: 'habits' | 'routines' | 'cloud') => {
      setSettingsInitialTab(tab ?? (hasCloudConfig ? 'habits' : 'cloud'));
      setSettingsOpen(true);
    },
    [hasCloudConfig]
  );

  const health = useMemo(
    () =>
      deriveDataHealthStatus({
        hasCloudConfig,
        syncStatus: store.syncStatus,
        pendingOpsCount: store.pendingOpsCount,
        storageError: store.storageError,
        conflictsCount: store.conflicts.length,
        deadLetterCount: store.deadLetterIcloudCount,
      }),
    [
      hasCloudConfig,
      store.syncStatus,
      store.pendingOpsCount,
      store.storageError,
      store.conflicts.length,
      store.deadLetterIcloudCount,
    ]
  );

  const isDark =
    store.settings.theme === 'dark' ||
    (store.settings.theme === 'system' &&
      typeof document !== 'undefined' &&
      document.documentElement.classList.contains('dark'));

  const modalOverlayOpen =
    settingsOpen ||
    quickCaptureOpen ||
    commandPaletteOpen ||
    eveningCheckInOpen ||
    focusModeOpen ||
    shortcutsOpen ||
    (!isWideDesktop && (Boolean(activeTask) || Boolean(activeEvent) || dataStatusOpen));

  const openCommandPalette = useCallback(() => {
    setSettingsOpen(false);
    setQuickCaptureOpen(false);
    setEveningCheckInOpen(false);
    setShortcutsOpen(false);
    setCommandPaletteOpen(true);
  }, []);

  // Layout-independent RU/EN keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!modalOverlayOpen && isWideDesktop && (activeTask || activeEvent || dataStatusOpen)) {
          e.preventDefault();
          closeEditors();
        }
        return;
      }

      if (modalOverlayOpen) return;

      const mapped = mapHotkeyFromEvent(e);
      if (!mapped) return;

      if (mapped === 'command_palette') {
        e.preventDefault();
        openCommandPalette();
      } else if (mapped === 'help') {
        e.preventDefault();
        setShortcutsOpen(true);
      } else if (mapped === 'quick_capture') {
        e.preventDefault();
        setQuickCaptureOpen(true);
      } else if (mapped === 'tab_today') {
        setActiveTab('today');
      } else if (mapped === 'tab_schedule') {
        setActiveTab('schedule');
      } else if (mapped === 'tab_deadlines') {
        setActiveTab('deadlines');
      } else if (mapped === 'tab_inbox') {
        setActiveTab('inbox');
      } else if (mapped === 'sync' && hasCloudConfig) {
        void store.syncNow();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    modalOverlayOpen,
    isWideDesktop,
    activeTask,
    activeEvent,
    dataStatusOpen,
    closeEditors,
    openCommandPalette,
    hasCloudConfig,
    store,
  ]);

  const handleExportJson = useCallback(() => {
    const blob = new Blob([store.exportLocalBackupJson()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `day-hq-backup-${today}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [store, today]);

  const syncDotColor =
    health.tone === 'ok'
      ? 'bg-[var(--ok)]'
      : health.tone === 'info'
      ? 'bg-[var(--accent)]'
      : health.tone === 'warn'
      ? 'bg-[var(--warn)]'
      : health.tone === 'err'
      ? 'bg-[var(--terra)]'
      : 'bg-[var(--ctrl-border)]';

  const todayOpenTasksCount = store.state.tasks.filter((t) => t.date === today && !t.done).length;
  const activeDeadlinesCount = store.state.deadlines.filter((d) => !d.done).length;
  const inboxCount = store.state.inbox.length;
  const memoryCount = (store.state.memory || []).length;

  const miniCells = useMemo(
    () => buildMonthCalendarGrid(calMonth.year, calMonth.month0),
    [calMonth.year, calMonth.month0]
  );

  const busyDates = useMemo(() => {
    const s = new Set<string>();
    for (const t of store.state.tasks) {
      if (!t.done && t.date) s.add(t.date);
    }
    for (const ev of store.calendarEvents) {
      if (ev.date) s.add(ev.date);
    }
    return s;
  }, [store.state.tasks, store.calendarEvents]);

  const pageTitle =
    activeTab === 'today'
      ? 'Сегодня'
      : activeTab === 'schedule'
      ? 'Расписание'
      : activeTab === 'deadlines'
      ? 'Дедлайны'
      : 'Входящие';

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
      label: 'Дедлайны',
      shortLabel: 'Дедлайны',
      hotkey: '3',
      badge: activeDeadlinesCount || undefined,
      Icon: CalendarRange,
    },
    {
      id: 'inbox',
      label: 'Входящие',
      shortLabel: 'Входящие',
      hotkey: '4',
      badge: inboxCount || undefined,
      badgeAlert: inboxCount > 0,
      Icon: Inbox,
    },
  ];

  // Desktop non-modal right panel override (only active on >=1280px inside TodayView)
  const desktopRightPanelOverride =
    isWideDesktop && activeTab === 'today' ? (
      dataStatusOpen ? (
        <div className="rounded-[18px] bg-[var(--bg-elevated)] border border-[var(--border)] shadow-card p-5 animate-panel-in">
          <DataStatusPanel
            health={health}
            hasCloudConfig={hasCloudConfig}
            storageError={store.storageError}
            syncError={store.syncError}
            pendingOpsCount={store.pendingOpsCount}
            deadLetterCount={store.deadLetterIcloudCount}
            memoryCount={memoryCount}
            lastSyncedAt={store.lastSyncedAt}
            conflicts={store.conflicts}
            onClose={closeEditors}
            onSyncNow={() => void store.syncNow()}
            onRetryStorageSave={() => void store.retryStorageSave()}
            onRetryIcloudFailed={() => void store.retryIcloudFailed()}
            onResolveConflict={store.resolveConflict}
            onExportJson={handleExportJson}
            onOpenCloudSettings={() => {
              closeEditors();
              openSettings('cloud');
            }}
          />
        </div>
      ) : activeTask ? (
        <div className="rounded-[18px] bg-[var(--bg-elevated)] border border-[var(--border)] shadow-card p-5 animate-panel-in">
          <TaskEditor
            task={activeTask}
            focusTimer={focusTimer}
            hasCloudConfig={hasCloudConfig}
            showInlineClose
            onClose={closeEditors}
            onUpdate={store.updateTask}
            onToggleDone={store.toggleTask}
            onToggleStar={store.toggleTaskStar}
            onDefer={store.deferTask}
            onDelete={store.deleteTask}
            onOpenFocusMode={() => setFocusModeOpen(true)}
            draftCacheRef={taskEditorDraftsRef}
          />
        </div>
      ) : activeEvent ? (
        <div className="rounded-[18px] bg-[var(--bg-elevated)] border border-[var(--border)] shadow-card p-5 animate-panel-in">
          <EventInspector
            event={activeEvent}
            hasCloudConfig={hasCloudConfig}
            showInlineClose
            onClose={closeEditors}
            onUpdate={store.updateCustomScheduleEvent}
            onDelete={store.deleteCustomScheduleEvent}
          />
        </div>
      ) : null
    ) : null;

  const toggleTheme = () => store.setTheme(isDark ? 'light' : 'dark');

  return (
    <div className="min-h-[100dvh] flex flex-col lg:flex-row bg-[var(--bg)] text-[var(--text)] overflow-x-clip">
      {/* DESKTOP SIDEBAR (collapsible 236px -> 68px rail) */}
      <aside
        className={`hidden lg:flex lg:flex-col lg:shrink-0 lg:sticky lg:top-0 lg:h-[100dvh] border-r border-[var(--border)] bg-[var(--bg-sidebar)] transition-[width] duration-200 ${
          sidebarCollapsed ? 'lg:w-[68px] p-2.5' : 'lg:w-[236px] p-3.5'
        } justify-between`}
      >
        <div className="space-y-4 min-w-0">
          {/* Brand + Collapse button */}
          <div
            className={`flex items-center ${
              sidebarCollapsed ? 'justify-center' : 'justify-between px-1'
            } pt-0.5`}
          >
            {!sidebarCollapsed && (
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-8 w-8 rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] flex items-center justify-center shrink-0">
                  <Compass className="w-[18px] h-[18px]" strokeWidth={1.85} />
                </div>
                <span className="text-[15.5px] font-semibold tracking-tight truncate">
                  Day HQ
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => setSidebarCollapsed((v) => !v)}
              aria-label={sidebarCollapsed ? 'Развернуть панель' : 'Свернуть панель'}
              title={sidebarCollapsed ? 'Развернуть панель' : 'Свернуть панель'}
              className="h-8 w-8 rounded-[8px] flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text)]"
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" strokeWidth={1.75} />
              ) : (
                <PanelLeftClose className="w-4 h-4" strokeWidth={1.75} />
              )}
            </button>
          </div>

          {/* Search / Command Palette */}
          <button
            type="button"
            onClick={openCommandPalette}
            aria-label="Поиск и быстрая команда"
            className={`w-full min-h-[38px] rounded-[10px] bg-[var(--bg-elevated)] border border-[var(--border)] text-[13.5px] text-[var(--text-secondary)] hover:text-[var(--text)] flex items-center transition-colors ${
              sidebarCollapsed ? 'justify-center px-0' : 'justify-between px-3'
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <Search className="w-4 h-4 shrink-0" strokeWidth={1.75} />
              {!sidebarCollapsed && <span className="truncate">Поиск</span>}
            </span>
            {!sidebarCollapsed && (
              <kbd className="text-[11px] text-[var(--text-tertiary)] tabular-nums shrink-0">
                Ctrl+K
              </kbd>
            )}
          </button>

          {/* Navigation Links (single clean counter, hotkeys visible on hover) */}
          <nav aria-label="Разделы" className="space-y-0.5">
            {navItems.map(({ id, label, hotkey, badge, badgeAlert, Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  title={sidebarCollapsed ? `${label} (${hotkey})` : undefined}
                  aria-current={active ? 'page' : undefined}
                  className={`group w-full min-h-[38px] rounded-[10px] flex items-center text-[14px] font-medium transition-colors ${
                    sidebarCollapsed ? 'justify-center px-0 relative' : 'justify-between px-2.5'
                  } ${
                    active
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text)]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-[17px] h-[17px] shrink-0" strokeWidth={1.75} />
                    {!sidebarCollapsed && <span className="truncate">{label}</span>}
                  </span>
                  {!sidebarCollapsed && (
                    <span className="flex items-center gap-1.5 shrink-0">
                      <kbd className="hidden group-hover:inline-block text-[11px] text-[var(--text-tertiary)] tabular-nums">
                        {hotkey}
                      </kbd>
                      {badge !== undefined && (
                        <span
                          className={`tabular-nums min-w-[20px] h-5 px-1.5 rounded-full text-[11.5px] flex items-center justify-center ${
                            badgeAlert
                              ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-semibold'
                              : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          {badge}
                        </span>
                      )}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Mini Calendar (expanded sidebar only) */}
          {!sidebarCollapsed && (
            <div className="pt-3 border-t border-[var(--border)]">
              <div className="flex items-center justify-between mb-2 px-1">
                <span className="text-[12.5px] font-semibold text-[var(--text)]">
                  {formatMonthTitleRu(calMonth.year, calMonth.month0)}
                </span>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    aria-label="Предыдущий месяц"
                    onClick={() =>
                      setCalMonth((prev) => shiftYearMonth(prev.year, prev.month0, -1))
                    }
                    className="h-6 w-6 rounded-[6px] flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    aria-label="Следующий месяц"
                    onClick={() =>
                      setCalMonth((prev) => shiftYearMonth(prev.year, prev.month0, 1))
                    }
                    className="h-6 w-6 rounded-[6px] flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                  >
                    <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.75} />
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-7 gap-y-0.5 text-center">
                {MINI_DOW.map((d, i) => (
                  <span
                    key={`${d}-${i}`}
                    className="text-[10.5px] font-medium text-[var(--text-tertiary)] pb-1"
                  >
                    {d}
                  </span>
                ))}
                {miniCells.map((cell) => {
                  const isSel = cell.iso === selectedDate;
                  const isTod = cell.iso === today;
                  const hasDot = busyDates.has(cell.iso);
                  return (
                    <button
                      key={cell.iso}
                      type="button"
                      onClick={() => {
                        handleSelectDate(cell.iso);
                        if (activeTab !== 'today' && activeTab !== 'schedule') {
                          setActiveTab('today');
                        }
                      }}
                      className={`h-7 w-7 mx-auto rounded-full flex flex-col items-center justify-center text-[11.5px] tabular-nums relative transition-colors ${
                        isSel
                          ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-semibold'
                          : isTod
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                          : cell.inCurrentMonth
                          ? 'text-[var(--text)] hover:bg-[var(--bg-subtle)]'
                          : 'text-[var(--text-tertiary)]/55 hover:bg-[var(--bg-subtle)]'
                      }`}
                    >
                      <span>{cell.day}</span>
                      {hasDot && !isSel && (
                        <span className="w-1 h-1 rounded-full bg-[var(--accent)]/60 absolute bottom-[2px]" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Sidebar Footer */}
        <div className="space-y-2 pt-3 border-t border-[var(--border)]">
          <button
            type="button"
            onClick={handleOpenDataStatus}
            aria-label="Состояние данных"
            className={`w-full min-h-[38px] rounded-[10px] hover:bg-[var(--bg-subtle)] transition-colors flex items-center gap-2 text-left ${
              sidebarCollapsed ? 'justify-center px-0' : 'px-2.5'
            }`}
          >
            <span className={`h-2 w-2 rounded-full shrink-0 ${syncDotColor}`} />
            {!sidebarCollapsed && (
              <span className="text-[12.5px] font-medium text-[var(--text-secondary)] truncate flex-1">
                {health.label}
              </span>
            )}
          </button>

          <div
            className={`flex items-center gap-1.5 ${
              sidebarCollapsed ? 'flex-col' : ''
            }`}
          >
            <button
              type="button"
              onClick={() => openSettings()}
              aria-label="Настройки"
              title="Настройки"
              className={`min-h-[36px] rounded-[9px] text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text)] flex items-center justify-center gap-1.5 transition-colors ${
                sidebarCollapsed ? 'w-9' : 'flex-1 px-2.5'
              }`}
            >
              <Settings className="w-4 h-4" strokeWidth={1.75} />
              {!sidebarCollapsed && <span>Настройки</span>}
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Переключить тему"
              title="Переключить тему"
              className="h-9 w-9 rounded-[9px] flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text)] transition-colors shrink-0"
            >
              {isDark ? (
                <Sun className="w-4 h-4" strokeWidth={1.75} />
              ) : (
                <Moon className="w-4 h-4" strokeWidth={1.75} />
              )}
            </button>
            {!sidebarCollapsed && (
              <button
                type="button"
                onClick={() => setShortcutsOpen(true)}
                aria-label="Горячие клавиши"
                title="Горячие клавиши (?)"
                className="h-9 w-9 rounded-[9px] flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text)] transition-colors shrink-0"
              >
                <HelpCircle className="w-4 h-4" strokeWidth={1.75} />
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* MAIN COLUMN */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Compact mobile top bar (hidden on desktop where TodayView renders its own title) */}
        <header className="lg:hidden sticky top-0 z-30 bg-[var(--bg)]/92 backdrop-blur-md border-b border-[var(--border)] safe-top">
          <div className="max-w-lg mx-auto px-4 py-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h1 className="text-[26px] font-semibold tracking-[-0.02em] leading-tight text-[var(--text)]">
                {pageTitle}
              </h1>
              <div className="text-[13px] text-[var(--text-secondary)]">
                {weekday}, {dayMonth}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {hasCloudConfig && (
                <button
                  type="button"
                  onClick={() => void store.syncNow()}
                  aria-label="Синхронизировать с облаком"
                  className="h-11 w-11 rounded-[12px] flex items-center justify-center text-[var(--text-secondary)] active:bg-[var(--bg-subtle)]"
                >
                  <RefreshCw
                    className={`w-[18px] h-[18px] ${
                      store.syncStatus === 'syncing' ? 'animate-spin' : ''
                    }`}
                    strokeWidth={1.75}
                  />
                </button>
              )}
              <button
                type="button"
                onClick={handleOpenDataStatus}
                aria-label={`Состояние данных: ${health.label}`}
                className="h-11 w-11 rounded-[12px] flex items-center justify-center active:bg-[var(--bg-subtle)]"
              >
                <span className={`h-2.5 w-2.5 rounded-full ${syncDotColor}`} />
              </button>
              <button
                type="button"
                onClick={() => openSettings()}
                aria-label="Настройки"
                className="h-11 w-11 rounded-[12px] flex items-center justify-center text-[var(--text-secondary)] active:bg-[var(--bg-subtle)]"
              >
                <Settings className="w-[18px] h-[18px]" strokeWidth={1.75} />
              </button>
            </div>
          </div>
        </header>

        {/* Main Content Area */}
        <main
          className={`flex-1 w-full mx-auto px-4 sm:px-5 lg:px-8 xl:px-10 pt-4 lg:pt-7 pb-44 lg:pb-10 ${
            activeTab === 'today'
              ? 'max-w-lg lg:max-w-[1200px]'
              : activeTab === 'schedule'
              ? 'max-w-lg lg:max-w-[1160px]'
              : 'max-w-lg lg:max-w-3xl'
          }`}
        >
          {/* CRITICAL: Storage error always visible with Retry + Export */}
          {store.storageError && (
            <div
              role="alert"
              className="mb-4 rounded-[14px] bg-[var(--terra-soft)] border border-[var(--terra)]/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold text-[var(--terra)]">
                  Ошибка локального сохранения
                </div>
                <div className="text-[13px] text-[var(--text)] mt-0.5 break-words">
                  {store.storageError}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void store.retryStorageSave()}
                  className="min-h-[40px] px-3.5 rounded-[10px] bg-[var(--terra)] text-white text-[13px] font-medium"
                >
                  Повторить
                </button>
                <button
                  type="button"
                  onClick={handleExportJson}
                  className="min-h-[40px] px-3.5 rounded-[10px] bg-[var(--bg-elevated)] text-[var(--text)] text-[13px] font-medium"
                >
                  Экспорт JSON
                </button>
              </div>
            </div>
          )}

          {/* Compact 1-line conflict banner pointing to DataStatusPanel */}
          {store.conflicts.length > 0 && (
            <div
              role="alert"
              className="mb-4 rounded-[14px] bg-[var(--terra-soft)] px-4 py-2.5 flex items-center justify-between gap-3"
            >
              <span className="text-[13.5px] font-medium text-[var(--terra)]">
                Конфликт версий ({store.conflicts.length}) — требуется выбор
              </span>
              <button
                type="button"
                onClick={handleOpenDataStatus}
                className="min-h-[38px] px-3 rounded-[9px] bg-[var(--bg-elevated)] text-[var(--text)] text-[13px] font-medium shrink-0"
              >
                Сравнить
              </button>
            </div>
          )}

          {/* Compact 1-line iCloud / sync error banner */}
          {(store.deadLetterIcloudCount > 0 || (store.syncError && hasCloudConfig)) &&
            !store.storageError && (
              <div
                role="status"
                className="mb-4 rounded-[14px] bg-[var(--warn-soft)] px-4 py-2.5 flex items-center justify-between gap-3"
              >
                <span className="text-[13.5px] text-[var(--text)] truncate">
                  {store.deadLetterIcloudCount > 0
                    ? `Не удалось отправить в iCloud: ${store.deadLetterIcloudCount}`
                    : store.syncError}
                </span>
                <button
                  type="button"
                  onClick={handleOpenDataStatus}
                  className="min-h-[38px] px-3 rounded-[9px] bg-[var(--bg-elevated)] text-[var(--text)] text-[13px] font-medium shrink-0"
                >
                  Подробнее
                </button>
              </div>
            )}

          {/* Calm compact local-only banner */}
          {!hasCloudConfig && (
            <div className="mb-3 rounded-[14px] bg-[var(--bg-elevated)] border border-[var(--border)] px-3.5 py-2 flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <CloudOff className="w-4 h-4 text-[var(--text-secondary)] shrink-0" strokeWidth={1.75} />
                <span className="text-[13px] sm:text-[13.5px] text-[var(--text-secondary)] truncate">
                  <span className="sm:hidden">Только на этом устройстве</span>
                  <span className="hidden sm:inline">Облако не подключено — данные хранятся на этом устройстве</span>
                </span>
              </div>
              <button
                type="button"
                onClick={() => openSettings('cloud')}
                className="min-h-[34px] px-3 rounded-[9px] bg-[var(--accent-soft)] text-[var(--accent)] text-[13px] font-medium shrink-0"
              >
                Подключить
              </button>
            </div>
          )}

          <div key={activeTab} className={tabAnimClass}>
          {activeTab === 'today' && (
            <TodayView
              selectedDate={selectedDate}
              onSelectDate={handleSelectDate}
              calendarEvents={store.calendarEvents}
              tasks={store.state.tasks}
              deadlines={store.state.deadlines}
              habits={store.state.habits}
              habitLogs={store.state.habitLogs}
              focusTimer={focusTimer}
              hasCloudConfig={hasCloudConfig}
              selectedTaskId={selectedTaskId}
              selectedEventId={selectedEventId}
              quickDraft={quickDraft}
              onChangeQuickDraft={handleChangeQuickDraft}
              quickInputRef={quickInputRef}
              onQuickAdd={store.addQuickItem}
              onAddTaskAtSlot={store.addTaskAtSlot}
              onSubmitCapture={store.submitQuickCapture}
              onToggleTask={store.toggleTask}
              onDeferTask={store.deferTask}
              onDeferTaskIds={store.deferTaskIdsToTomorrow}
              onMoveTaskToToday={store.moveTaskToToday}
              onSelectTask={handleSelectTask}
              onSelectEvent={handleSelectEvent}
              onToggleHabit={store.toggleHabitToday}
              onOpenHabitSettings={() => openSettings('habits')}
              onOpenScheduleTab={(iso) => {
                if (iso) handleSelectDate(iso);
                setActiveTab('schedule');
              }}
              onOpenDeadlinesTab={() => setActiveTab('deadlines')}
              onOpenInboxTab={() => setActiveTab('inbox')}
              onOpenEveningCheckIn={() => setEveningCheckInOpen(true)}
              onOpenFocusMode={() => setFocusModeOpen(true)}
              onOpenMobileCapture={handleOpenMobileCapture}
              desktopRightPanel={desktopRightPanelOverride}
              nowMins={nowMins}
            />
          )}

          {activeTab === 'schedule' && (
            <ScheduleView
                selectedDate={selectedDate}
                onSelectDate={handleSelectDate}
                calendarEvents={store.calendarEvents}
                tasks={store.state.tasks}
                nowMins={nowMins}
                onSelectTask={handleSelectTask}
                onSelectEvent={handleSelectEvent}
                onToggleTask={store.toggleTask}
                onUpdateTask={store.updateTask}
                onAddTaskAtSlot={store.addTaskAtSlot}
                onAddCustomEvent={store.addCustomScheduleEvent}
                onDeleteCustomEvent={store.deleteCustomScheduleEvent}
              />
          )}

          {activeTab === 'deadlines' && (
            <>
              <div className="hidden lg:flex items-baseline justify-between mb-5">
                <h1 className="text-[30px] font-semibold tracking-[-0.025em] leading-tight text-[var(--text)]">
                  Дедлайны
                </h1>
              </div>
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
            </>
          )}

          {activeTab === 'inbox' && (
            <>
              <div className="hidden lg:flex items-baseline justify-between mb-5">
                <h1 className="text-[30px] font-semibold tracking-[-0.025em] leading-tight text-[var(--text)]">
                  Входящие
                </h1>
              </div>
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
            </>
          )}
          </div>
        </main>
      </div>

      {/* Mobile Docked Quick Capture Bar + 4-tab bar (replaces floating '+' FAB) */}
      <div className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-[var(--bg-elevated)]/92 backdrop-blur-md border-t border-[var(--border)] safe-bottom-nav">
        <div className="max-w-lg mx-auto px-3 pt-2 pb-1">
          <button
            type="button"
            onClick={() => {
              if (!quickDraft.text.trim()) {
                handleChangeQuickDraft({ autoPlace: activeTab !== 'inbox' });
              }
              setQuickCaptureOpen(true);
            }}
            aria-label="Записать задачу или мысль"
            className="w-full min-h-[44px] px-3.5 rounded-[12px] bg-[var(--bg-subtle)] text-[var(--text-secondary)] flex items-center gap-2.5 text-[15px] text-left active:opacity-85 transition-opacity"
          >
            <Plus className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={2.2} />
            <span className="truncate">
              {quickDraft.text.trim()
                ? quickDraft.text
                : 'Записать задачу или мысль'}
            </span>
          </button>
        </div>

        <nav aria-label="Навигация" className="relative max-w-lg mx-auto px-2 pt-0.5 grid grid-cols-4 gap-1">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-2 top-0.5 bottom-0 grid grid-cols-4 gap-1"
          >
            <div
              className="rounded-[10px] bg-[var(--accent-soft)] transition-transform duration-300 ease-[var(--ease-ios)]"
              style={{
                transform: `translate3d(calc(${activeTabIdx * 100}% + ${activeTabIdx * 4}px), 0, 0)`,
              }}
            />
          </div>
          {navItems.map(({ id, shortLabel, badge, badgeAlert, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                aria-current={active ? 'page' : undefined}
                className={`relative z-10 min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-[10px] transition-colors ${
                  active ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)]'
                }`}
              >
                <div className="relative">
                  <Icon className="w-5 h-5" strokeWidth={active ? 2 : 1.75} />
                  {badge !== undefined && badgeAlert && (
                    <span className="tabular-nums absolute -top-1 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[var(--accent)] text-[var(--accent-ink)] text-[10px] font-semibold flex items-center justify-center">
                      {badge}
                    </span>
                  )}
                </div>
                <span className="text-[11px] font-medium">{shortLabel}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Floating Undo / Info Toast (positioned cleanly ABOVE mobile capture dock + tab bar) */}
      {(renderedToast || (store.toast && renderedToast)) && (
        <div
          className={`fixed bottom-[126px] lg:bottom-6 inset-x-0 z-50 px-4 pointer-events-none flex justify-center ${
            sidebarCollapsed ? 'lg:left-[68px]' : 'lg:left-[236px]'
          }`}
        >
          <div
            role="status"
            {...toastSwipe.handlers}
            style={{
              transform: toastSwipe.offsetX
                ? `translate3d(${toastSwipe.offsetX}px, 0, 0)`
                : undefined,
              transition: toastSwipe.isDragging
                ? 'none'
                : 'transform 220ms var(--ease-ios)',
            }}
            className={`pointer-events-auto max-w-md w-full rounded-[14px] bg-[var(--text)] text-[var(--bg-elevated)] pl-4 pr-1.5 py-1.5 shadow-pop flex items-center justify-between gap-2 text-[13.5px] ${
              toastExiting ? 'animate-toast-out' : 'animate-toast-in'
            }`}
          >
            <span className="truncate py-2">{renderedToast.message}</span>
            <div className="flex items-center gap-1 shrink-0">
              {renderedToast.canUndo && (
                <button
                  type="button"
                  onClick={store.undoLast}
                  className="min-h-[44px] h-11 px-3.5 rounded-[9px] bg-[var(--bg-elevated)]/20 font-medium text-[13px] flex items-center justify-center active:scale-95 transition-transform"
                >
                  Отменить
                </button>
              )}
              <button
                type="button"
                onClick={store.dismissToast}
                aria-label="Закрыть уведомление"
                className="min-h-[44px] min-w-[44px] h-11 w-11 rounded-[9px] flex items-center justify-center opacity-80 hover:opacity-100"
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
        draft={quickDraft}
        hasCloudConfig={hasCloudConfig}
        defaultDate={selectedDate}
        onChangeDraft={handleChangeQuickDraft}
        onClose={() => {
          setQuickCaptureOpen(false);
          setQuickDraft((prev) =>
            prev.text.trim()
              ? prev
              : {
                  ...prev,
                  tag: 'Учёба',
                  tagOverridden: false,
                  overrideDate: null,
                  overrideStartTime: null,
                  overrideDurationMins: null,
                }
          );
        }}
        onQuickAdd={store.addQuickItem}
        onAddTaskAtSlot={store.addTaskAtSlot}
        onSubmitCapture={store.submitQuickCapture}
      />

      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        hasCloudConfig={hasCloudConfig}
        isDark={isDark}
        onQuickAdd={store.addQuickItem}
        onNavigate={setActiveTab}
        onOpenEveningCheckIn={() => setEveningCheckInOpen(true)}
        onSyncNow={() => void store.syncNow()}
        onOpenSettings={() => openSettings()}
        onOpenShortcutsHelp={() => setShortcutsOpen(true)}
        onOpenQuickCapture={() => setQuickCaptureOpen(true)}
        onToggleTheme={toggleTheme}
      />

      <ShortcutsHelpModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <EveningCheckInSheet
        open={eveningCheckInOpen}
        onClose={() => setEveningCheckInOpen(false)}
        tasks={store.state.tasks}
        calendarEvents={store.calendarEvents}
        habits={store.state.habits}
        habitLogs={store.state.habitLogs}
        onToggleTask={store.toggleTask}
        onToggleHabit={(hId) => store.toggleHabitToday(hId, today)}
        onDeferSelectedToTomorrow={store.deferTaskIdsToTomorrow}
        onOpenTomorrowPlan={(tmIso) => {
          handleSelectDate(tmIso);
          setActiveTab('today');
        }}
      />

      <FocusModeView
        open={focusModeOpen}
        focusTimer={focusTimer}
        calendarEvents={store.calendarEvents}
        tasks={store.state.tasks}
        today={today}
        nowMins={nowMins}
        onClose={() => setFocusModeOpen(false)}
        onCompleteTask={store.toggleTask}
        onQuickInboxNote={(txt, auto, tag) => store.addQuickItem(txt, auto, tag)}
      />

      {/* Modal sheets for Task / Event / Data Status when NOT in wide-desktop Today inline right panel */}
      {!(isWideDesktop && activeTab === 'today') && (
        <>
          <TaskSheet
            task={activeTask}
            focusTimer={focusTimer}
            hasCloudConfig={hasCloudConfig}
            onClose={closeEditors}
            onUpdate={store.updateTask}
            onToggleDone={store.toggleTask}
            onToggleStar={store.toggleTaskStar}
            onDefer={store.deferTask}
            onDelete={store.deleteTask}
            onOpenFocusMode={() => setFocusModeOpen(true)}
            draftCacheRef={taskEditorDraftsRef}
          />

          <EventSheet
            event={activeEvent}
            hasCloudConfig={hasCloudConfig}
            onClose={closeEditors}
            onUpdate={store.updateCustomScheduleEvent}
            onDelete={store.deleteCustomScheduleEvent}
          />

          <BottomSheet
            open={dataStatusOpen}
            onClose={closeEditors}
            title="Состояние данных"
            allowExpand
          >
            <DataStatusPanel
              health={health}
              hasCloudConfig={hasCloudConfig}
              storageError={store.storageError}
              syncError={store.syncError}
              pendingOpsCount={store.pendingOpsCount}
              deadLetterCount={store.deadLetterIcloudCount}
              memoryCount={memoryCount}
              lastSyncedAt={store.lastSyncedAt}
              conflicts={store.conflicts}
              onClose={closeEditors}
              onSyncNow={() => void store.syncNow()}
              onRetryStorageSave={() => void store.retryStorageSave()}
              onRetryIcloudFailed={() => void store.retryIcloudFailed()}
              onResolveConflict={store.resolveConflict}
              onExportJson={handleExportJson}
              onOpenCloudSettings={() => {
                closeEditors();
                openSettings('cloud');
              }}
            />
          </BottomSheet>
        </>
      )}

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
