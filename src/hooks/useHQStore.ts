import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CloudSettings,
  DeadlineItem,
  DeadlineSize,
  HabitConfig,
  HabitFrequency,
  HQState,
  LessonBlock,
  MemoryCategory,
  MemoryFact,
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
  deleteEventFromICloud,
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
  sendTestTelegramReminder,
  setLocalDirty,
  smartAddCloudItem,
  syncEventToICloud,
} from '../lib/storage';

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function withTombstone(prev: HQState, deletedId: string): string[] {
  const cur = prev.deletedIds || [];
  if (cur.includes(deletedId)) return cur.slice(-300);
  return [...cur, deletedId].slice(-300);
}

export function useHQStore() {
  const [state, setState] = useState<HQState>(() => loadLocalStateSync());
  const [settings, setSettings] = useState<CloudSettings>(() => loadCloudSettings());
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() =>
    loadCloudSettings().endpointUrl && loadCloudSettings().secretKey ? 'synced' : 'local'
  );
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; canUndo?: boolean } | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const pushTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const restoredIdsRef = useRef<string[]>([]);
  const mutationSeqRef = useRef(0);

  const undoSnapshotRef = useRef<{
    state: HQState;
    restoredId?: string;
    restoreICloud?: {
      icloudUid: string;
      title: string;
      date: string;
      startTime: string;
      endTime: string;
      location?: string;
      description?: string;
    };
  } | null>(null);

  const showToast = useCallback(
    (
      message: string,
      undoPayload?: {
        state: HQState;
        restoredId?: string;
        restoreICloud?: {
          icloudUid: string;
          title: string;
          date: string;
          startTime: string;
          endTime: string;
          location?: string;
          description?: string;
        };
      }
    ) => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      undoSnapshotRef.current = undoPayload ?? null;
      setToast({ message, canUndo: Boolean(undoPayload) });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
        undoSnapshotRef.current = null;
      }, 5500);
    },
    []
  );

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast(null);
    undoSnapshotRef.current = null;
  }, []);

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
    const seqAtStart = mutationSeqRef.current;
    const restoredBatch = restoredIdsRef.current.slice();
    restoredIdsRef.current = [];
    setSyncStatus('syncing');
    setSyncError(null);
    try {
      const resp = await pushCloudState(cfg, nextState, restoredBatch);
      if (!resp.ok) {
        throw new Error(resp.error || 'Ошибка синхронизации');
      }
      if (mutationSeqRef.current === seqAtStart) {
        setLocalDirty(false);
        if (resp.state) {
          const merged = normalizeState({
            ...resp.state,
            lessonsCache: resp.lessons ?? resp.state.lessonsCache,
            lessonsUpdatedAt: resp.lessonsUpdatedAt ?? resp.state.lessonsUpdatedAt,
          });
          setState(merged);
          saveLocalState(merged);
        } else if (resp.lessons || resp.inbox) {
          const merged: HQState = {
            ...stateRef.current,
            inbox: Array.isArray(resp.inbox) ? resp.inbox : stateRef.current.inbox,
            lessonsCache: resp.lessons ?? stateRef.current.lessonsCache,
            lessonsUpdatedAt: resp.lessonsUpdatedAt || stateRef.current.lessonsUpdatedAt,
          };
          setState(merged);
          saveLocalState(merged);
        }
      }
      setSyncStatus('synced');
      setLastSyncedAt(new Date().toISOString());
    } catch (err) {
      if (restoredBatch.length > 0) {
        restoredIdsRef.current = Array.from(new Set([...restoredBatch, ...restoredIdsRef.current]));
      }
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
      }, 380);
    },
    [flushPush]
  );

  const mutate = useCallback(
    (updater: (prev: HQState) => HQState) => {
      mutationSeqRef.current += 1;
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
          return;
        }
        const seqBeforePull = mutationSeqRef.current;
        const resp = await pullCloudState(cfg);
        if (!resp.ok) {
          throw new Error(resp.error || 'Неверный ключ или URL');
        }
        if (resp.state && mutationSeqRef.current === seqBeforePull) {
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
      // Always pull-first on fresh mount when revision <= 2 so new tabs/devices never overwrite cloud
      const pullFirst = stateRef.current.revision <= 2;
      void syncNow(undefined, pullFirst);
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
            { id: uid('inb'), text: trimmed, tag, createdAt: now, updatedAt: now, source: 'pwa' },
            ...prev.inbox,
          ],
        }));
        showToast('Сохранено во Входящие');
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
            showToast('Разобрано через Gemini и синхронизировано с iCloud');
          })
          .catch(() => {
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
                    updatedAt: now,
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
          updatedAt: now,
        };
        return {
          ...prev,
          tasks: [...prev.tasks, newTask],
        };
      });
    },
    [mutate, showToast]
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
      const now = new Date().toISOString();
      const taskId = uid('tsk');
      mutate((prev) => ({
        ...prev,
        tasks: [
          ...prev.tasks,
          {
            id: taskId,
            title: trimmed,
            tag: payload.tag,
            date: payload.date,
            startTime: payload.startTime,
            endTime: payload.endTime,
            done: false,
            subtasks: [],
            icloudUid: taskId,
            createdAt: now,
            updatedAt: now,
          },
        ],
      }));
      void syncEventToICloud(settingsRef.current, {
        icloudUid: taskId,
        title: `▫️ ${trimmed}`,
        date: payload.date,
        startTime: payload.startTime,
        endTime: payload.endTime,
        description: `Слот задачи (${payload.tag}) · Штаб дня`,
      });
    },
    [mutate]
  );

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
      const now = new Date().toISOString();
      const evId = uid('cal');
      const shiftedToSync: ScheduledTask[] = [];
      mutate((prev) => {
        const newEv: LessonBlock = {
          id: evId,
          title: trimmed,
          location: payload.location?.trim() || undefined,
          date: payload.date,
          startTime: payload.startTime,
          endTime: payload.endTime,
          source: 'manual',
          icloudUid: evId,
          updatedAt: now,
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
          const updatedCt: ScheduledTask = {
            ...ct,
            startTime: slot.startTime,
            endTime: minutesToTime(sMins + dur),
            updatedAt: now,
          };
          keptTasks.push(updatedCt);
          shiftedToSync.push(updatedCt);
        }

        return {
          ...prev,
          customEvents: nextCustom,
          tasks: keptTasks,
        };
      });

      void syncEventToICloud(settingsRef.current, {
        icloudUid: evId,
        title: trimmed,
        date: payload.date,
        startTime: payload.startTime,
        endTime: payload.endTime,
        location: payload.location?.trim() || '',
        description: 'Событие · Штаб дня',
      });
      shiftedToSync.forEach((st) => {
        if (st.startTime && st.endTime) {
          void syncEventToICloud(settingsRef.current, {
            icloudUid: st.icloudUid || st.id,
            title: `▫️ ${st.title}`,
            date: st.date,
            startTime: st.startTime,
            endTime: st.endTime,
            description: `Слот задачи (${st.tag}) · Штаб дня`,
          });
        }
      });
    },
    [mutate]
  );

  const updateCustomScheduleEvent = useCallback(
    (
      eventId: string,
      patch: Partial<Pick<LessonBlock, 'title' | 'date' | 'startTime' | 'endTime' | 'location'>>
    ) => {
      const existing = (stateRef.current.customEvents || []).find((e) => e.id === eventId);
      if (!existing) return;
      const now = new Date().toISOString();
      const merged: LessonBlock = {
        ...existing,
        ...patch,
        title: (patch.title ?? existing.title).trim() || existing.title,
        location:
          patch.location !== undefined ? patch.location.trim() || undefined : existing.location,
        icloudUid: existing.icloudUid || existing.id,
        updatedAt: now,
      };
      mutate((prev) => ({
        ...prev,
        customEvents: (prev.customEvents || []).map((e) => (e.id === eventId ? merged : e)),
      }));
      void syncEventToICloud(settingsRef.current, {
        icloudUid: merged.icloudUid || merged.id,
        title: merged.title,
        date: merged.date,
        startTime: merged.startTime,
        endTime: merged.endTime,
        location: merged.location || '',
        description: 'Событие · Штаб дня',
      });
      showToast('Событие обновлено и синхронизировано с iCloud');
    },
    [mutate, showToast]
  );

  const deleteCustomScheduleEvent = useCallback(
    (eventId: string) => {
      const prevSnap = stateRef.current;
      const target = (prevSnap.customEvents || []).find((e) => e.id === eventId);
      if (!target) return;
      const icUid = target.icloudUid || target.id;
      mutate((prev) => ({
        ...prev,
        customEvents: (prev.customEvents || []).filter((e) => e.id !== eventId),
        deletedIds: withTombstone(prev, eventId),
      }));
      void deleteEventFromICloud(settingsRef.current, icUid);
      showToast(`Удалено: «${target.title}»`, {
        state: prevSnap,
        restoredId: eventId,
        restoreICloud: {
          icloudUid: icUid,
          title: target.title,
          date: target.date,
          startTime: target.startTime,
          endTime: target.endTime,
          location: target.location,
          description: 'Событие · Штаб дня',
        },
      });
    },
    [mutate, showToast]
  );

  const toggleTask = useCallback(
    (taskId: string) => {
      const now = new Date().toISOString();
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? { ...t, done: !t.done, doneAt: !t.done ? now : undefined, updatedAt: now }
            : t
        ),
      }));
    },
    [mutate]
  );

  const deferTask = useCallback(
    (taskId: string, target: 'tomorrow' | 'inbox') => {
      const prevSnap = stateRef.current;
      const existing = prevSnap.tasks.find((t) => t.id === taskId);
      if (!existing) return;
      const tomorrow = addDaysISO(todayISO(), 1);
      const now = new Date().toISOString();
      const icUid = existing.icloudUid || existing.id;

      if (target === 'inbox') {
        mutate((prev) => ({
          ...prev,
          tasks: prev.tasks.filter((t) => t.id !== taskId),
          deletedIds: withTombstone(prev, taskId),
          inbox: [
            {
              id: uid('inb'),
              text: existing.title,
              tag: existing.tag,
              createdAt: now,
              updatedAt: now,
              source: 'pwa',
            },
            ...prev.inbox,
          ],
        }));
        void deleteEventFromICloud(settingsRef.current, icUid);
        showToast(`Во входящие: «${existing.title}»`, {
          state: prevSnap,
          restoredId: taskId,
          restoreICloud:
            existing.startTime && existing.endTime
              ? {
                  icloudUid: icUid,
                  title: `▫️ ${existing.title}`,
                  date: existing.date,
                  startTime: existing.startTime,
                  endTime: existing.endTime,
                  description: `Слот задачи (${existing.tag}) · Штаб дня`,
                }
              : undefined,
        });
        return;
      }

      const allCal = getUnifiedCalendarEvents(prevSnap);
      const slot = findSmartSlotForDay(tomorrow, allCal, prevSnap.tasks, 60);
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? {
                ...t,
                date: tomorrow,
                startTime: slot.startTime,
                endTime: slot.endTime,
                icloudUid: icUid,
                updatedAt: now,
              }
            : t
        ),
      }));
      void syncEventToICloud(settingsRef.current, {
        icloudUid: icUid,
        title: `▫️ ${existing.title}`,
        date: tomorrow,
        startTime: slot.startTime,
        endTime: slot.endTime,
        description: `Слот задачи (${existing.tag}) · Штаб дня`,
      });
      showToast(`Перенесено на завтра (${slot.startTime}): «${existing.title}»`, {
        state: prevSnap,
        restoreICloud:
          existing.startTime && existing.endTime
            ? {
                icloudUid: icUid,
                title: `▫️ ${existing.title}`,
                date: existing.date,
                startTime: existing.startTime,
                endTime: existing.endTime,
                description: `Слот задачи (${existing.tag}) · Штаб дня`,
              }
            : undefined,
      });
    },
    [mutate, showToast]
  );

  const updateTask = useCallback(
    (taskId: string, patch: Partial<ScheduledTask>) => {
      const existing = stateRef.current.tasks.find((t) => t.id === taskId);
      const now = new Date().toISOString();
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId ? { ...t, ...patch, updatedAt: now } : t
        ),
      }));
      if (
        existing &&
        (patch.title !== undefined ||
          patch.date !== undefined ||
          patch.startTime !== undefined ||
          patch.endTime !== undefined)
      ) {
        const nextTitle = patch.title ?? existing.title;
        const nextDate = patch.date ?? existing.date;
        const nextStart = patch.startTime ?? existing.startTime;
        const nextEnd = patch.endTime ?? existing.endTime;
        if (nextStart && nextEnd) {
          void syncEventToICloud(settingsRef.current, {
            icloudUid: existing.icloudUid || existing.id,
            title: `▫️ ${nextTitle}`,
            date: nextDate,
            startTime: nextStart,
            endTime: nextEnd,
            description: `Слот задачи (${patch.tag ?? existing.tag}) · Штаб дня`,
          });
        }
      }
    },
    [mutate]
  );

  const deleteTask = useCallback(
    (taskId: string) => {
      const prevSnap = stateRef.current;
      const target = prevSnap.tasks.find((t) => t.id === taskId);
      if (!target) return;
      const icUid = target.icloudUid || target.id;
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.filter((t) => t.id !== taskId),
        deletedIds: withTombstone(prev, taskId),
      }));
      void deleteEventFromICloud(settingsRef.current, icUid);
      showToast(`Удалена задача: «${target.title}»`, {
        state: prevSnap,
        restoredId: taskId,
        restoreICloud:
          target.startTime && target.endTime
            ? {
                icloudUid: icUid,
                title: `▫️ ${target.title}`,
                date: target.date,
                startTime: target.startTime,
                endTime: target.endTime,
                description: `Слот задачи (${target.tag}) · Штаб дня`,
              }
            : undefined,
      });
    },
    [mutate, showToast]
  );

  const undoLast = useCallback(() => {
    const snap = undoSnapshotRef.current;
    if (!snap) return;
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    if (snap.restoredId && !restoredIdsRef.current.includes(snap.restoredId)) {
      restoredIdsRef.current.push(snap.restoredId);
    }
    undoSnapshotRef.current = null;
    setToast(null);
    mutate(() => snap.state);
    if (snap.restoreICloud) {
      void syncEventToICloud(settingsRef.current, snap.restoreICloud);
    }
  }, [mutate]);

  const scheduleDeadlineSubtask = useCallback(
    (deadlineId: string, subtaskId: string) => {
      const dl = stateRef.current.deadlines.find((d) => d.id === deadlineId);
      const sub = dl?.subtasks.find((s) => s.id === subtaskId);
      if (!dl || !sub) return;

      const today = todayISO();
      const tomorrow = addDaysISO(today, 1);
      const allCal = getUnifiedCalendarEvents(stateRef.current);
      const nowMins = new Date().getHours() * 60 + new Date().getMinutes();

      let targetDay = today;
      let slot = findSmartSlotForDay(today, allCal, stateRef.current.tasks, 60);
      const slotStartM = timeToMinutes(slot.startTime) ?? 1380;
      if (slotStartM < nowMins + 10 || slotStartM >= 22 * 60) {
        targetDay = tomorrow;
        slot = findSmartSlotForDay(tomorrow, allCal, stateRef.current.tasks, 60);
      }

      const now = new Date().toISOString();
      const taskId = uid('tsk');
      const taskTitle = `${sub.title} (${dl.title})`;
      mutate((prev) => ({
        ...prev,
        tasks: [
          ...prev.tasks,
          {
            id: taskId,
            title: taskTitle,
            tag: 'Учёба',
            date: targetDay,
            startTime: slot.startTime,
            endTime: slot.endTime,
            done: false,
            subtasks: [],
            deadlineId: dl.id,
            icloudUid: taskId,
            createdAt: now,
            updatedAt: now,
          },
        ],
      }));
      void syncEventToICloud(settingsRef.current, {
        icloudUid: taskId,
        title: `▫️ ${taskTitle}`,
        date: targetDay,
        startTime: slot.startTime,
        endTime: slot.endTime,
        description: 'Этап дедлайна (Учёба) · Штаб дня',
      });
      const dayLabel = targetDay === today ? 'сегодня' : 'завтра';
      showToast(`В слот (${dayLabel} ${slot.startTime}–${slot.endTime}) + iCloud`);
    },
    [mutate, showToast]
  );

  const promoteInboxToToday = useCallback(
    (inboxId: string) => {
      recordDismissedInboxId(inboxId);
      const today = todayISO();
      const now = new Date().toISOString();
      const item = stateRef.current.inbox.find((i) => i.id === inboxId);
      if (!item) return;

      const parsed = parseNaturalRussianTask(item.text, item.createdAt, item.tag || 'Учёба');
      const targetDate = parsed.date || today;
      const allCal = getUnifiedCalendarEvents(stateRef.current);
      const slot =
        parsed.startTime && parsed.endTime
          ? { startTime: parsed.startTime, endTime: parsed.endTime }
          : findSmartSlotForDay(targetDate, allCal, stateRef.current.tasks, 60);
      const taskId = uid('tsk');

      mutate((prev) => ({
        ...prev,
        inbox: prev.inbox.filter((i) => i.id !== inboxId),
        deletedIds: withTombstone(prev, inboxId),
        tasks: [
          ...prev.tasks,
          {
            id: taskId,
            title: parsed.title,
            tag: parsed.tag,
            date: targetDate,
            startTime: slot.startTime,
            endTime: slot.endTime,
            done: false,
            subtasks: [],
            icloudUid: taskId,
            createdAt: now,
            updatedAt: now,
          },
        ],
      }));
      void syncEventToICloud(settingsRef.current, {
        icloudUid: taskId,
        title: `▫️ ${parsed.title}`,
        date: targetDate,
        startTime: slot.startTime,
        endTime: slot.endTime,
        description: `Слот задачи (${parsed.tag}) · Штаб дня`,
      });
      showToast(`В слот (${slot.startTime}–${slot.endTime}) + iCloud`);
    },
    [mutate, showToast]
  );

  const removeInboxItem = useCallback(
    (inboxId: string) => {
      recordDismissedInboxId(inboxId);
      const prevSnap = stateRef.current;
      const target = prevSnap.inbox.find((i) => i.id === inboxId);
      mutate((prev) => ({
        ...prev,
        inbox: prev.inbox.filter((i) => i.id !== inboxId),
        deletedIds: withTombstone(prev, inboxId),
      }));
      if (target) {
        showToast(`Удалено из входящих: «${target.text}»`, {
          state: prevSnap,
          restoredId: inboxId,
        });
      }
    },
    [mutate, showToast]
  );

  // --- Persistent Bot Memory Actions (2-way synced with @enfix_dayhq_bot) ---
  const saveMemoryFact = useCallback(
    (payload: { id?: string; category: MemoryCategory; key: string; fact: string }) => {
      const k = payload.key.trim();
      const f = payload.fact.trim();
      if (!k || !f) return;
      const now = new Date().toISOString();
      mutate((prev) => {
        const list = prev.memory || [];
        if (payload.id) {
          return {
            ...prev,
            memory: list.map((m) =>
              m.id === payload.id
                ? { ...m, category: payload.category, key: k, fact: f, updatedAt: now }
                : m
            ),
          };
        }
        const created: MemoryFact = {
          id: uid('mem'),
          category: payload.category,
          key: k,
          fact: f,
          updatedAt: now,
        };
        return {
          ...prev,
          memory: [...list, created].slice(-250),
        };
      });
      showToast('Память бота обновлена');
    },
    [mutate, showToast]
  );

  const deleteMemoryFact = useCallback(
    (memoryId: string) => {
      const prevSnap = stateRef.current;
      const target = (prevSnap.memory || []).find((m) => m.id === memoryId);
      if (!target) return;
      mutate((prev) => ({
        ...prev,
        memory: (prev.memory || []).filter((m) => m.id !== memoryId),
        deletedIds: withTombstone(prev, memoryId),
      }));
      showToast(`Удалено из памяти: «${target.key}»`, {
        state: prevSnap,
        restoredId: memoryId,
      });
    },
    [mutate, showToast]
  );

  // --- Habits Actions ---
  const toggleHabitToday = useCallback(
    (habitId: string, dateIso: string = todayISO()) => {
      const now = new Date().toISOString();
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
          habitLogsUpdatedAt: {
            ...(prev.habitLogsUpdatedAt || {}),
            [dateIso]: now,
          },
        };
      });
    },
    [mutate]
  );

  const completeFocusSession = useCallback(() => {
    const today = todayISO();
    const now = new Date().toISOString();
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
        habitLogsUpdatedAt: {
          ...(prev.habitLogsUpdatedAt || {}),
          [today]: now,
        },
      };
    });
  }, [mutate]);

  const saveHabit = useCallback(
    (habit: Omit<HabitConfig, 'id' | 'order'> & { id?: string }) => {
      const now = new Date().toISOString();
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
                    updatedAt: now,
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
          updatedAt: now,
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
      const now = new Date().toISOString();
      mutate((prev) => ({
        ...prev,
        habits: prev.habits.map((h) =>
          h.id === habitId ? { ...h, hidden: !h.hidden, updatedAt: now } : h
        ),
      }));
    },
    [mutate]
  );

  const deleteHabit = useCallback(
    (habitId: string) => {
      mutate((prev) => ({
        ...prev,
        habits: prev.habits.filter((h) => h.id !== habitId),
        deletedIds: withTombstone(prev, habitId),
      }));
    },
    [mutate]
  );

  // --- Deadlines Actions ---
  const addDeadline = useCallback(
    (payload: {
      title: string;
      subject?: string;
      dueDate: string;
      size: DeadlineSize;
      subtasksText?: string;
    }) => {
      const now = new Date().toISOString();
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
        createdAt: now,
        updatedAt: now,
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
      const now = new Date().toISOString();
      mutate((prev) => ({
        ...prev,
        deadlines: prev.deadlines.map((dl) =>
          dl.id === deadlineId
            ? {
                ...dl,
                updatedAt: now,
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
      const now = new Date().toISOString();
      mutate((prev) => ({
        ...prev,
        deadlines: prev.deadlines.map((dl) =>
          dl.id === deadlineId ? { ...dl, done: !dl.done, updatedAt: now } : dl
        ),
      }));
    },
    [mutate]
  );

  const deleteDeadline = useCallback(
    (deadlineId: string) => {
      const prevSnap = stateRef.current;
      const target = prevSnap.deadlines.find((d) => d.id === deadlineId);
      mutate((prev) => ({
        ...prev,
        deadlines: prev.deadlines.filter((dl) => dl.id !== deadlineId),
        deletedIds: withTombstone(prev, deadlineId),
      }));
      if (target) {
        showToast(`Удалён дедлайн: «${target.title}»`, {
          state: prevSnap,
          restoredId: deadlineId,
        });
      }
    },
    [mutate, showToast]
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

  const triggerTestReminder = useCallback(async () => {
    const cfg = settingsRef.current;
    if (!cfg.endpointUrl || !cfg.secretKey) {
      showToast('Сначала укажите ключ синхронизации');
      return false;
    }
    const res = await sendTestTelegramReminder(cfg);
    if (res.ok) {
      showToast('Тестовое уведомление отправлено в Telegram');
      return true;
    }
    showToast(res.error || 'Не удалось отправить тест');
    return false;
  }, [showToast]);

  return {
    state,
    calendarEvents,
    settings,
    syncStatus,
    lastSyncedAt,
    syncError,
    toast,
    undoLast,
    dismissToast,
    syncNow,
    addQuickItem,
    addTaskAtSlot,
    addCustomScheduleEvent,
    updateCustomScheduleEvent,
    deleteCustomScheduleEvent,
    toggleTask,
    deferTask,
    updateTask,
    deleteTask,
    scheduleDeadlineSubtask,
    promoteInboxToToday,
    removeInboxItem,
    saveMemoryFact,
    deleteMemoryFact,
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
    triggerTestReminder,
  };
}

export type { HabitFrequency };
