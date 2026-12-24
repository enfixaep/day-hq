import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CloudSettings,
  DeadlineItem,
  DeadlineSize,
  HabitConfig,
  HabitFrequency,
  HQState,
  ScheduledTask,
  SyncStatus,
  TaskTag,
  ThemeMode,
} from '../types';
import { addDaysISO, findSmartSlotForDay, todayISO } from '../lib/dates';
import { parseICSLessons } from '../lib/ics';
import {
  isLocalDirty,
  loadCloudSettings,
  loadLocalStateSync,
  normalizeState,
  pullCloudState,
  pushCloudState,
  recoverFromIndexedDB,
  saveCloudSettings,
  saveLocalState,
  setLocalDirty,
} from '../lib/storage';

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function useHQStore() {
  const [state, setState] = useState<HQState>(() => loadLocalStateSync());
  const [settings, setSettings] = useState<CloudSettings>(() => loadCloudSettings());
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() =>
    loadCloudSettings().endpointUrl ? 'synced' : 'local'
  );
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const pushTimerRef = useRef<number | null>(null);

  // Recover from IndexedDB if localStorage was ever cleared
  useEffect(() => {
    void recoverFromIndexedDB().then(({ state: idbState, settings: idbSettings }) => {
      if (idbSettings && !settingsRef.current.endpointUrl && idbSettings.endpointUrl) {
        setSettings(idbSettings);
        saveCloudSettings(idbSettings);
      }
      if (idbState && idbState.revision > stateRef.current.revision) {
        setState(idbState);
        saveLocalState(idbState);
      }
    });
  }, []);

  // Theme management (system + manual light/dark)
  useEffect(() => {
    const applyTheme = () => {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const isDark =
        settings.theme === 'dark' || (settings.theme === 'system' && prefersDark);
      document.documentElement.classList.toggle('dark', isDark);
    };
    applyTheme();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', applyTheme);
    return () => mq.removeEventListener('change', applyTheme);
  }, [settings.theme]);

  const flushPush = useCallback(async (nextState: HQState, cfg: CloudSettings) => {
    if (!cfg.endpointUrl || !cfg.secretKey) {
      setSyncStatus('local');
      return;
    }
    if (!navigator.onLine) {
      setSyncStatus('offline');
      return;
    }
    setSyncStatus('syncing');
    setSyncError(null);
    try {
      const resp = await pushCloudState(cfg, nextState);
      if (!resp.ok) {
        throw new Error(resp.error || 'Ошибка синхронизации');
      }
      setLocalDirty(false);
      if (resp.lessons) {
        const merged: HQState = {
          ...stateRef.current,
          lessonsCache: resp.lessons,
          lessonsUpdatedAt: resp.lessonsUpdatedAt || new Date().toISOString(),
        };
        setState(merged);
        saveLocalState(merged);
      }
      setSyncStatus('synced');
      setLastSyncedAt(new Date().toISOString());
    } catch (err) {
      setSyncStatus(navigator.onLine ? 'error' : 'offline');
      setSyncError(err instanceof Error ? err.message : 'Сбой сети');
    }
  }, []);

  const schedulePush = useCallback(
    (nextState: HQState) => {
      const cfg = settingsRef.current;
      if (!cfg.endpointUrl || !cfg.secretKey) {
        setSyncStatus('local');
        return;
      }
      setSyncStatus('syncing');
      if (pushTimerRef.current) {
        window.clearTimeout(pushTimerRef.current);
      }
      pushTimerRef.current = window.setTimeout(() => {
        void flushPush(nextState, cfg);
      }, 450);
    },
    [flushPush]
  );

  // Optimistic mutator: 0ms UI update + local persistence + debounced background push
  const mutate = useCallback(
    (updater: (prev: HQState) => HQState) => {
      setState((prev) => {
        const updated = updater(prev);
        const next: HQState = {
          ...updated,
          revision: prev.revision + 1,
          updatedAt: new Date().toISOString(),
        };
        saveLocalState(next);
        setLocalDirty(true);
        schedulePush(next);
        return next;
      });
    },
    [schedulePush]
  );

  const syncNow = useCallback(
    async (overrideSettings?: CloudSettings) => {
      const cfg = overrideSettings ?? settingsRef.current;
      if (!cfg.endpointUrl || !cfg.secretKey) {
        setSyncStatus('local');
        return;
      }
      if (!navigator.onLine) {
        setSyncStatus('offline');
        return;
      }
      setSyncStatus('syncing');
      setSyncError(null);
      try {
        if (isLocalDirty()) {
          await flushPush(stateRef.current, cfg);
        }
        const resp = await pullCloudState(cfg);
        if (!resp.ok) {
          throw new Error(resp.error || 'Неверный ключ или URL');
        }
        if (resp.state) {
          const remote = normalizeState(resp.state);
          const merged: HQState = {
            ...remote,
            lessonsCache: resp.lessons ?? remote.lessonsCache,
            lessonsUpdatedAt: resp.lessonsUpdatedAt ?? remote.lessonsUpdatedAt,
          };
          // Keep newer state, while always uniting new server-side inbox items (e.g. from Apple Shortcuts or Antigravity!)
          if (!isLocalDirty() || merged.revision >= stateRef.current.revision) {
            setState(merged);
            saveLocalState(merged);
            setLocalDirty(false);
          }
        }
        setSyncStatus('synced');
        setLastSyncedAt(new Date().toISOString());
      } catch (err) {
        setSyncStatus(navigator.onLine ? 'error' : 'offline');
        setSyncError(err instanceof Error ? err.message : 'Ошибка подключения');
      }
    },
    [flushPush]
  );

  // Auto-sync on launch, online recovery, and tab focus
  useEffect(() => {
    if (settings.endpointUrl && settings.secretKey) {
      void syncNow();
    }
    const onOnline = () => {
      if (settingsRef.current.endpointUrl && settingsRef.current.secretKey) {
        void syncNow();
      }
    };
    const onVis = () => {
      if (
        document.visibilityState === 'visible' &&
        settingsRef.current.endpointUrl &&
        settingsRef.current.secretKey
      ) {
        void syncNow();
      }
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [settings.endpointUrl, settings.secretKey, syncNow]);

  // --- Actions ---
  const addQuickItem = useCallback(
    (text: string, toToday: boolean, tag: TaskTag = 'Учёба') => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const now = new Date().toISOString();
      const today = todayISO();

      mutate((prev) => {
        if (!toToday) {
          return {
            ...prev,
            inbox: [
              { id: uid('inb'), text: trimmed, tag, createdAt: now, source: 'pwa' },
              ...prev.inbox,
            ],
          };
        }
        const slot = findSmartSlotForDay(today, prev.lessonsCache, prev.tasks, 60);
        const newTask: ScheduledTask = {
          id: uid('tsk'),
          title: trimmed,
          tag,
          date: today,
          startTime: slot.startTime,
          endTime: slot.endTime,
          done: false,
          subtasks: [],
          createdAt: now,
        };
        return {
          ...prev,
          tasks: [...prev.tasks, newTask],
        };
      });
    },
    [mutate]
  );

  const toggleTask = useCallback(
    (taskId: string) => {
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? { ...t, done: !t.done, doneAt: !t.done ? new Date().toISOString() : undefined }
            : t
        ),
      }));
    },
    [mutate]
  );

  const deferTask = useCallback(
    (taskId: string, target: 'tomorrow' | 'inbox') => {
      const tomorrow = addDaysISO(todayISO(), 1);
      const now = new Date().toISOString();
      mutate((prev) => {
        const task = prev.tasks.find((t) => t.id === taskId);
        if (!task) return prev;
        if (target === 'inbox') {
          return {
            ...prev,
            tasks: prev.tasks.filter((t) => t.id !== taskId),
            inbox: [
              { id: uid('inb'), text: task.title, tag: task.tag, createdAt: now, source: 'pwa' },
              ...prev.inbox,
            ],
          };
        }
        const slot = findSmartSlotForDay(tomorrow, prev.lessonsCache, prev.tasks, 60);
        return {
          ...prev,
          tasks: prev.tasks.map((t) =>
            t.id === taskId
              ? { ...t, date: tomorrow, startTime: slot.startTime, endTime: slot.endTime }
              : t
          ),
        };
      });
    },
    [mutate]
  );

  const updateTask = useCallback(
    (taskId: string, patch: Partial<ScheduledTask>) => {
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) => (t.id === taskId ? { ...t, ...patch } : t)),
      }));
    },
    [mutate]
  );

  const deleteTask = useCallback(
    (taskId: string) => {
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.filter((t) => t.id !== taskId),
      }));
    },
    [mutate]
  );

  const promoteInboxToToday = useCallback(
    (inboxId: string) => {
      const today = todayISO();
      const now = new Date().toISOString();
      mutate((prev) => {
        const item = prev.inbox.find((i) => i.id === inboxId);
        if (!item) return prev;
        const slot = findSmartSlotForDay(today, prev.lessonsCache, prev.tasks, 60);
        const newTask: ScheduledTask = {
          id: uid('tsk'),
          title: item.text,
          tag: item.tag || 'Учёба',
          date: today,
          startTime: slot.startTime,
          endTime: slot.endTime,
          done: false,
          subtasks: [],
          createdAt: now,
        };
        return {
          ...prev,
          inbox: prev.inbox.filter((i) => i.id !== inboxId),
          tasks: [...prev.tasks, newTask],
        };
      });
    },
    [mutate]
  );

  const removeInboxItem = useCallback(
    (inboxId: string) => {
      mutate((prev) => ({
        ...prev,
        inbox: prev.inbox.filter((i) => i.id !== inboxId),
      }));
    },
    [mutate]
  );

  const toggleHabitToday = useCallback(
    (habitId: string, dateIso: string = todayISO()) => {
      mutate((prev) => {
        const cur = prev.habitLogs[dateIso] || [];
        const exists = cur.includes(habitId);
        const nextList = exists ? cur.filter((id) => id !== habitId) : [...cur, habitId];
        return {
          ...prev,
          habitLogs: {
            ...prev.habitLogs,
            [dateIso]: nextList,
          },
        };
      });
    },
    [mutate]
  );

  const completeFocusSession = useCallback(() => {
    const today = todayISO();
    mutate((prev) => {
      const focusHabits = prev.habits
        .filter((h) => !h.hidden && h.autoOnFocusComplete)
        .map((h) => h.id);
      if (focusHabits.length === 0) return prev;
      const cur = new Set(prev.habitLogs[today] || []);
      for (const fId of focusHabits) cur.add(fId);
      return {
        ...prev,
        habitLogs: {
          ...prev.habitLogs,
          [today]: Array.from(cur),
        },
      };
    });
  }, [mutate]);

  // Habits CRUD in Settings
  const saveHabit = useCallback(
    (
      habit: Omit<HabitConfig, 'id' | 'order'> & { id?: string }
    ) => {
      mutate((prev) => {
        if (habit.id) {
          return {
            ...prev,
            habits: prev.habits.map((h) =>
              h.id === habit.id
                ? {
                    ...h,
                    title: habit.title.trim() || h.title,
                    subtitle: habit.subtitle,
                    frequency: habit.frequency,
                    targetPerWeek:
                      habit.frequency === 'daily' ? 7 : Math.max(1, Math.min(7, habit.targetPerWeek)),
                    hidden: habit.hidden,
                    autoOnFocusComplete: habit.autoOnFocusComplete,
                  }
                : h
            ),
          };
        }
        const nextOrder = prev.habits.length;
        const created: HabitConfig = {
          id: uid('hab'),
          title: habit.title.trim(),
          subtitle: habit.subtitle?.trim() || undefined,
          frequency: habit.frequency,
          targetPerWeek:
            habit.frequency === 'daily' ? 7 : Math.max(1, Math.min(7, habit.targetPerWeek)),
          hidden: false,
          autoOnFocusComplete: habit.autoOnFocusComplete,
          order: nextOrder,
        };
        return {
          ...prev,
          habits: [...prev.habits, created],
        };
      });
    },
    [mutate]
  );

  const toggleHabitHidden = useCallback(
    (habitId: string) => {
      mutate((prev) => ({
        ...prev,
        habits: prev.habits.map((h) => (h.id === habitId ? { ...h, hidden: !h.hidden } : h)),
      }));
    },
    [mutate]
  );

  const deleteHabit = useCallback(
    (habitId: string) => {
      mutate((prev) => ({
        ...prev,
        habits: prev.habits.filter((h) => h.id !== habitId),
      }));
    },
    [mutate]
  );

  // Deadlines CRUD
  const addDeadline = useCallback(
    (payload: { title: string; subject?: string; dueDate: string; size: DeadlineSize; subtasksText?: string }) => {
      const subs = (payload.subtasksText || '')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((title) => ({ id: uid('dsub'), title, done: false }));
      const item: DeadlineItem = {
        id: uid('ddl'),
        title: payload.title.trim(),
        subject: payload.subject?.trim() || undefined,
        dueDate: payload.dueDate,
        size: payload.size,
        subtasks: subs,
        done: false,
        createdAt: new Date().toISOString(),
      };
      mutate((prev) => ({
        ...prev,
        deadlines: [...prev.deadlines, item].sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
      }));
    },
    [mutate]
  );

  const toggleDeadlineSubtask = useCallback(
    (deadlineId: string, subtaskId: string) => {
      mutate((prev) => ({
        ...prev,
        deadlines: prev.deadlines.map((dl) =>
          dl.id === deadlineId
            ? {
                ...dl,
                subtasks: dl.subtasks.map((s) =>
                  s.id === subtaskId ? { ...s, done: !s.done } : s
                ),
              }
            : dl
        ),
      }));
    },
    [mutate]
  );

  const toggleDeadlineDone = useCallback(
    (deadlineId: string) => {
      mutate((prev) => ({
        ...prev,
        deadlines: prev.deadlines.map((dl) =>
          dl.id === deadlineId ? { ...dl, done: !dl.done } : dl
        ),
      }));
    },
    [mutate]
  );

  const deleteDeadline = useCallback(
    (deadlineId: string) => {
      mutate((prev) => ({
        ...prev,
        deadlines: prev.deadlines.filter((dl) => dl.id !== deadlineId),
      }));
    },
    [mutate]
  );

  const setIcsUrl = useCallback(
    (icsUrl: string) => {
      const normalized = icsUrl.trim().replace(/^webcal:\/\//i, 'https://');
      mutate((prev) => ({
        ...prev,
        icsUrl: normalized,
      }));
    },
    [mutate]
  );

  const importIcsTextLocally = useCallback(
    (icsText: string) => {
      const lessons = parseICSLessons(icsText, todayISO(), 16);
      mutate((prev) => ({
        ...prev,
        lessonsCache: lessons,
        lessonsUpdatedAt: new Date().toISOString(),
      }));
      return lessons.length;
    },
    [mutate]
  );

  const updateCloudSettings = useCallback(
    (patch: Partial<CloudSettings>) => {
      setSettings((prev) => {
        const next: CloudSettings = { ...prev, ...patch };
        saveCloudSettings(next);
        if (
          (patch.endpointUrl !== undefined || patch.secretKey !== undefined) &&
          next.endpointUrl &&
          next.secretKey
        ) {
          void syncNow(next);
        } else if (!next.endpointUrl || !next.secretKey) {
          setSyncStatus('local');
        }
        return next;
      });
    },
    [syncNow]
  );

  const setTheme = useCallback(
    (theme: ThemeMode) => {
      updateCloudSettings({ theme });
    },
    [updateCloudSettings]
  );

  return {
    state,
    settings,
    syncStatus,
    lastSyncedAt,
    syncError,
    syncNow,
    addQuickItem,
    toggleTask,
    deferTask,
    updateTask,
    deleteTask,
    promoteInboxToToday,
    removeInboxItem,
    toggleHabitToday,
    completeFocusSession,
    saveHabit,
    toggleHabitHidden,
    deleteHabit,
    addDeadline,
    toggleDeadlineSubtask,
    toggleDeadlineDone,
    deleteDeadline,
    setIcsUrl,
    importIcsTextLocally,
    updateCloudSettings,
    setTheme,
  };
}

export type { HabitFrequency };
