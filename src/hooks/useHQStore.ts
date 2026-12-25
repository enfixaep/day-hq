import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CloudSettings,
  DeadlineItem,
  DeadlineSize,
  HabitConfig,
  HabitFrequency,
  HQState,
  LessonBlock,
  ScheduledTask,
  SyncStatus,
  TaskTag,
  ThemeMode,
} from '../types';
import {
  addDaysISO,
  findSmartSlotForDay,
  getUnifiedCalendarEvents,
  minutesToTime,
  timeToMinutes,
  todayISO,
} from '../lib/dates';
import { parseICSLessons } from '../lib/ics';
import { parseNaturalRussianTask } from '../lib/nlp';
import {
  isLocalDirty,
  loadCloudSettings,
  loadLocalStateSync,
  normalizeState,
  pullCloudState,
  pushCloudState,
  recordDismissedInboxId,
  recoverFromIndexedDB,
  saveCloudSettings,
  saveLocalState,
  setLocalDirty,
  smartAddCloudItem,
} from '../lib/storage';

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function useHQStore() {
  const [state, setState] = useState<HQState>(() => loadLocalStateSync());
  const [settings, setSettings] = useState<CloudSettings>(() => loadCloudSettings());
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() =>
    loadCloudSettings().endpointUrl && loadCloudSettings().secretKey ? 'synced' : 'local'
  );
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const pushTimerRef = useRef<number | null>(null);

  // Unified calendar events across iCloud .ics + Google Calendar + manual schedule blocks
  const calendarEvents = useMemo(() => getUnifiedCalendarEvents(state), [state]);

  useEffect(() => {
    void recoverFromIndexedDB().then(({ state: idbState, settings: idbSettings }) => {
      if (idbSettings && !settingsRef.current.secretKey && idbSettings.secretKey) {
        setSettings(idbSettings);
        saveCloudSettings(idbSettings);
      }
      if (idbState && idbState.revision > stateRef.current.revision) {
        setState(idbState);
        saveLocalState(idbState);
      }
    });
  }, []);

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
      if (resp.lessons || resp.inbox) {
        const merged: HQState = {
          ...stateRef.current,
          inbox: Array.isArray(resp.inbox) ? resp.inbox : stateRef.current.inbox,
          lessonsCache: resp.lessons ?? stateRef.current.lessonsCache,
          lessonsUpdatedAt: resp.lessonsUpdatedAt || stateRef.current.lessonsUpdatedAt,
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
    async (overrideSettings?: CloudSettings, pullOnly = false) => {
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
        if (!pullOnly && isLocalDirty() && stateRef.current.revision > 2) {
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
          if (pullOnly || !isLocalDirty() || merged.revision >= stateRef.current.revision) {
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
    const pollId = window.setInterval(() => {
      if (
        document.visibilityState === 'visible' &&
        navigator.onLine &&
        !isLocalDirty() &&
        settingsRef.current.endpointUrl &&
        settingsRef.current.secretKey
      ) {
        void syncNow();
      }
    }, 15000);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(pollId);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [settings.endpointUrl, settings.secretKey, syncNow]);

  // --- Task & Schedule Actions ---
  const addQuickItem = useCallback(
    (text: string, autoPlace: boolean, tag: TaskTag = 'Учёба') => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const now = new Date().toISOString();
      const today = todayISO();

      if (!autoPlace) {
        mutate((prev) => ({
          ...prev,
          inbox: [
            { id: uid('inb'), text: trimmed, tag, createdAt: now, source: 'pwa' },
            ...prev.inbox,
          ],
        }));
        return;
      }

      const cfg = settingsRef.current;
      if (cfg.endpointUrl && cfg.secretKey && navigator.onLine) {
        setSyncStatus('syncing');
        setSyncError(null);
        void smartAddCloudItem(cfg, trimmed, false)
          .then((resp) => {
            if (!resp.ok || !resp.state) {
              throw new Error(resp.error || 'Не удалось разобрать');
            }
            const remote = normalizeState(resp.state);
            setState(remote);
            saveLocalState(remote);
            setLocalDirty(false);
            setSyncStatus('synced');
            setLastSyncedAt(new Date().toISOString());
          })
          .catch(() => {
            // Offline/network fallback: place locally using Russian NLP parser
            mutate((prev) => {
              const parsed = parseNaturalRussianTask(trimmed, now, tag);
              const targetDate = parsed.date || today;
              const allCal = getUnifiedCalendarEvents(prev);
              const slot =
                parsed.startTime && parsed.endTime
                  ? { startTime: parsed.startTime, endTime: parsed.endTime }
                  : findSmartSlotForDay(targetDate, allCal, prev.tasks, 60);
              return {
                ...prev,
                tasks: [
                  ...prev.tasks,
                  {
                    id: uid('tsk'),
                    title: parsed.title,
                    tag: parsed.tag,
                    date: targetDate,
                    startTime: slot.startTime,
                    endTime: slot.endTime,
                    done: false,
                    subtasks: [],
                    createdAt: now,
                  },
                ],
              };
            });
          });
        return;
      }

      mutate((prev) => {
        const parsed = parseNaturalRussianTask(trimmed, now, tag);
        const targetDate = parsed.date || today;
        const allCal = getUnifiedCalendarEvents(prev);
        const slot =
          parsed.startTime && parsed.endTime
            ? { startTime: parsed.startTime, endTime: parsed.endTime }
            : findSmartSlotForDay(targetDate, allCal, prev.tasks, 60);
        const newTask: ScheduledTask = {
          id: uid('tsk'),
          title: parsed.title,
          tag: parsed.tag,
          date: targetDate,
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

  const addTaskAtSlot = useCallback(
    (payload: {
      title: string;
      tag: TaskTag;
      date: string;
      startTime: string;
      endTime: string;
    }) => {
      const trimmed = payload.title.trim();
      if (!trimmed) return;
      mutate((prev) => ({
        ...prev,
        tasks: [
          ...prev.tasks,
          {
            id: uid('tsk'),
            title: trimmed,
            tag: payload.tag,
            date: payload.date,
            startTime: payload.startTime,
            endTime: payload.endTime,
            done: false,
            subtasks: [],
            createdAt: new Date().toISOString(),
          },
        ],
      }));
    },
    [mutate]
  );

  /**
   * Adds a fixed calendar/schedule event on `date` and automatically shifts any colliding flexible task slots!
   */
  const addCustomScheduleEvent = useCallback(
    (payload: {
      title: string;
      location?: string;
      date: string;
      startTime: string;
      endTime: string;
    }) => {
      const trimmed = payload.title.trim();
      if (!trimmed) return;
      mutate((prev) => {
        const newEv: LessonBlock = {
          id: uid('cal'),
          title: trimmed,
          location: payload.location?.trim() || undefined,
          date: payload.date,
          startTime: payload.startTime,
          endTime: payload.endTime,
          source: 'manual',
        };
        const nextCustom = [...(prev.customEvents || []), newEv];
        const evStart = timeToMinutes(payload.startTime);
        const evEnd = timeToMinutes(payload.endTime);
        if (evStart === null || evEnd === null || evEnd <= evStart) {
          return { ...prev, customEvents: nextCustom };
        }

        const allCal = getUnifiedCalendarEvents({ ...prev, customEvents: nextCustom });
        const colliding: ScheduledTask[] = [];
        const keptTasks: ScheduledTask[] = [];

        for (const t of prev.tasks) {
          if (t.date === payload.date && !t.done && t.startTime && t.endTime) {
            const ts = timeToMinutes(t.startTime);
            const te = timeToMinutes(t.endTime);
            if (ts !== null && te !== null && !(te <= evStart - 5 || ts >= evEnd + 5)) {
              colliding.push(t);
              continue;
            }
          }
          keptTasks.push(t);
        }

        for (const ct of colliding) {
          const ts = timeToMinutes(ct.startTime) ?? 960;
          const te = timeToMinutes(ct.endTime) ?? ts + 60;
          const dur = Math.max(30, te - ts);
          const slot = findSmartSlotForDay(payload.date, allCal, keptTasks, dur);
          const sMins = timeToMinutes(slot.startTime) ?? 1200;
          keptTasks.push({
            ...ct,
            startTime: slot.startTime,
            endTime: minutesToTime(sMins + dur),
          });
        }

        return {
          ...prev,
          customEvents: nextCustom,
          tasks: keptTasks,
        };
      });
    },
    [mutate]
  );

  const deleteCustomScheduleEvent = useCallback(
    (eventId: string) => {
      mutate((prev) => ({
        ...prev,
        customEvents: (prev.customEvents || []).filter((e) => e.id !== eventId),
      }));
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
        const allCal = getUnifiedCalendarEvents(prev);
        const slot = findSmartSlotForDay(tomorrow, allCal, prev.tasks, 60);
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
      recordDismissedInboxId(inboxId);
      const today = todayISO();
      const now = new Date().toISOString();
      mutate((prev) => {
        const item = prev.inbox.find((i) => i.id === inboxId);
        if (!item) return prev;
        const parsed = parseNaturalRussianTask(item.text, item.createdAt, item.tag || 'Учёба');
        const targetDate = parsed.date || today;
        const allCal = getUnifiedCalendarEvents(prev);
        const slot =
          parsed.startTime && parsed.endTime
            ? { startTime: parsed.startTime, endTime: parsed.endTime }
            : findSmartSlotForDay(targetDate, allCal, prev.tasks, 60);
        const newTask: ScheduledTask = {
          id: uid('tsk'),
          title: parsed.title,
          tag: parsed.tag,
          date: targetDate,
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
      recordDismissedInboxId(inboxId);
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

  const saveHabit = useCallback(
    (habit: Omit<HabitConfig, 'id' | 'order'> & { id?: string }) => {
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
                      habit.frequency === 'daily'
                        ? 7
                        : Math.max(1, Math.min(7, habit.targetPerWeek)),
                    hidden: habit.hidden,
                    autoOnFocusComplete: habit.autoOnFocusComplete,
                  }
                : h
            ),
          };
        }
        const created: HabitConfig = {
          id: uid('hab'),
          title: habit.title.trim(),
          subtitle: habit.subtitle?.trim() || undefined,
          frequency: habit.frequency,
          targetPerWeek:
            habit.frequency === 'daily' ? 7 : Math.max(1, Math.min(7, habit.targetPerWeek)),
          hidden: false,
          autoOnFocusComplete: habit.autoOnFocusComplete,
          order: prev.habits.length,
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

  const addDeadline = useCallback(
    (payload: {
      title: string;
      subject?: string;
      dueDate: string;
      size: DeadlineSize;
      subtasksText?: string;
    }) => {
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

  const setCalendarUrls = useCallback(
    (icsUrl: string, extraIcsUrl?: string) => {
      const norm1 = icsUrl.trim().replace(/^webcal:\/\//i, 'https://');
      const norm2 = (extraIcsUrl || '').trim().replace(/^webcal:\/\//i, 'https://');
      mutate((prev) => ({
        ...prev,
        icsUrl: norm1,
        extraIcsUrl: norm2,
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
        const keyChanged =
          patch.secretKey !== undefined && patch.secretKey.trim() !== prev.secretKey.trim();
        const urlChanged =
          patch.endpointUrl !== undefined && patch.endpointUrl.trim() !== prev.endpointUrl.trim();
        if ((keyChanged || urlChanged) && next.endpointUrl && next.secretKey) {
          if (pushTimerRef.current) {
            window.clearTimeout(pushTimerRef.current);
            pushTimerRef.current = null;
          }
          setLocalDirty(false);
          void syncNow(next, true);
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
    calendarEvents,
    settings,
    syncStatus,
    lastSyncedAt,
    syncError,
    syncNow,
    addQuickItem,
    addTaskAtSlot,
    addCustomScheduleEvent,
    deleteCustomScheduleEvent,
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
    setCalendarUrls,
    importIcsTextLocally,
    updateCloudSettings,
    setTheme,
  };
}

export type { HabitFrequency };
