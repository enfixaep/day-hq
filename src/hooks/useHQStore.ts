import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CloudSettings,
  DeadlineItem,
  DeadlineSize,
  HabitConfig,
  HabitFrequency,
  HQState,
  InboxItem,
  LessonBlock,
  MemoryCategory,
  MemoryFact,
  RoutineRule,
  ScheduledTask,
  SyncStatus,
  TaskTag,
  ThemeMode,
} from '../types';
import {
  addDaysISO,
  findNextSlot,
  getUnifiedCalendarEvents,
  materializeRoutinesForDates,
  minutesToTime,
  planBatchDeferral,
  timeToMinutes,
  todayISO,
} from '../lib/dates';
import { parseICSLessons } from '../lib/ics';
import { parseNaturalRussianTask } from '../lib/nlp';
import {
  extractSecretKey,
  isLocalDirty,
  loadCloudSettings,
  loadLocalStateSync,
  normalizeState,
  pullCloudState,
  pushCloudState,
  recoverFromIndexedDB,
  saveCloudSettings,
  saveLocalState,
  sendTestTelegramReminder,
  setLocalDirty,
  smartAddCloudItem,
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
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(
    settings.endpointUrl && settings.secretKey ? 'synced' : 'local'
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
  const inFlightRef = useRef(false);
  const pullInFlightRef = useRef(false);
  const lastWakeSyncRef = useRef(0);
  const schedulePushRef = useRef<(s: HQState) => void>(() => {});

  type UndoRestoreTarget =
    | { list: 'tasks'; item: ScheduledTask }
    | { list: 'customEvents'; item: LessonBlock }
    | { list: 'deadlines'; item: DeadlineItem }
    | { list: 'inbox'; item: InboxItem }
    | { list: 'memory'; item: MemoryFact };

  type UndoAction = {
    restore: UndoRestoreTarget;
    removeInboxId?: string;
    restoreICloud?: {
      icloudUid: string;
      title: string;
      date: string;
      startTime: string;
      endTime: string;
      location?: string;
      description?: string;
    };
  };

  const undoActionRef = useRef<UndoAction | null>(null);

  const showToast = useCallback((message: string, undoPayload?: UndoAction) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    undoActionRef.current = undoPayload ?? null;
    setToast({ message, canUndo: Boolean(undoPayload) });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      undoActionRef.current = null;
    }, 5500);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast(null);
    undoActionRef.current = null;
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

  const flushPush = useCallback(async (_ignoredState: HQState, cfg: CloudSettings) => {
    if (!cfg.endpointUrl || !cfg.secretKey) {
      setSyncStatus('local');
      return;
    }
    if (!navigator.onLine) {
      setSyncStatus('offline');
      return;
    }
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const seqAtStart = mutationSeqRef.current;
    const latestState = stateRef.current;
    const restoredBatch = restoredIdsRef.current.slice();
    restoredIdsRef.current = [];
    setSyncStatus('syncing');
    setSyncError(null);
    try {
      const resp = await pushCloudState(cfg, latestState, restoredBatch);
      if (!resp.ok) {
        throw new Error(resp.error || 'Ошибка синхронизации');
      }
      if (mutationSeqRef.current === seqAtStart) {
        setLocalDirty(false);
        if (resp.state) {
          const merged = normalizeState({
            ...resp.state,
            lessonsCache: resp.lessons ?? resp.state.lessonsCache ?? stateRef.current.lessonsCache,
            lessonsUpdatedAt:
              resp.lessonsUpdatedAt ?? resp.state.lessonsUpdatedAt ?? stateRef.current.lessonsUpdatedAt,
            agentLogs: resp.state.agentLogs ?? stateRef.current.agentLogs,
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
    } finally {
      inFlightRef.current = false;
      if (mutationSeqRef.current !== seqAtStart) {
        schedulePushRef.current(stateRef.current);
      }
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
  schedulePushRef.current = schedulePush;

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
    async (overrideSettings?: CloudSettings, pullOnly = false, force = true) => {
      const cfg = overrideSettings ?? settingsRef.current;
      if (!cfg.endpointUrl || !cfg.secretKey) {
        setSyncStatus('local');
        return;
      }
      if (!navigator.onLine) {
        setSyncStatus('offline');
        return;
      }
      if (
        !force &&
        (pullInFlightRef.current || inFlightRef.current || Date.now() - lastWakeSyncRef.current < 1500)
      ) {
        return;
      }
      setSyncStatus('syncing');
      setSyncError(null);
      try {
        if (!pullOnly && isLocalDirty() && stateRef.current.revision > 2) {
          await flushPush(stateRef.current, cfg);
          lastWakeSyncRef.current = Date.now();
          return;
        }
        pullInFlightRef.current = true;
        try {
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
        } finally {
          pullInFlightRef.current = false;
          lastWakeSyncRef.current = Date.now();
        }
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
      void syncNow(undefined, pullFirst, true);
    }
    const onOnline = () => {
      if (settingsRef.current.endpointUrl && settingsRef.current.secretKey) {
        void syncNow(undefined, false, true);
      }
    };
    const onWake = () => {
      if (
        document.visibilityState !== 'hidden' &&
        navigator.onLine &&
        settingsRef.current.endpointUrl &&
        settingsRef.current.secretKey
      ) {
        void syncNow(undefined, false, false);
      }
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        onWake();
      }
    };
    const pollId = window.setInterval(() => {
      onWake();
    }, 15000);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pageshow', onWake);
    window.addEventListener('focus', onWake);
    return () => {
      window.clearInterval(pollId);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pageshow', onWake);
      window.removeEventListener('focus', onWake);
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
        const reqId = uid('req');
        setSyncStatus('syncing');
        setSyncError(null);
        void (async () => {
          try {
            if (isLocalDirty() && stateRef.current.revision > 2) {
              await flushPush(stateRef.current, cfg);
            }
            const seqBefore = mutationSeqRef.current;
            let resp;
            try {
              resp = await smartAddCloudItem(cfg, trimmed, false, reqId);
            } catch {
              resp = await smartAddCloudItem(cfg, trimmed, false, reqId);
            }
            if (!resp.ok || !resp.state) {
              throw new Error(resp.error || 'Не удалось разобрать');
            }
            if (mutationSeqRef.current !== seqBefore || isLocalDirty()) {
              schedulePushRef.current(stateRef.current);
            } else {
              const remote = normalizeState(resp.state);
              setState(remote);
              saveLocalState(remote);
              setLocalDirty(false);
              setSyncStatus('synced');
              setLastSyncedAt(new Date().toISOString());
            }
            const notFound = (resp.results || []).some((r) => r.op === 'not_found');
            showToast(
              notFound
                ? 'Не нашёл запись, ничего не изменено'
                : 'Разобрано через Gemini и синхронизировано с iCloud'
            );
          } catch {
            let placed = false;
            mutate((prev) => {
              const parsed = parseNaturalRussianTask(trimmed, now, tag);
              const targetDate = parsed.date || today;
              const allCal = getUnifiedCalendarEvents(prev);
              const slot =
                parsed.startTime && parsed.endTime
                  ? { date: targetDate, startTime: parsed.startTime, endTime: parsed.endTime }
                  : findNextSlot(targetDate, allCal, prev.tasks, 60);
              if (!slot) {
                return {
                  ...prev,
                  inbox: [
                    { id: uid('inb'), text: trimmed, tag: parsed.tag, createdAt: now, updatedAt: now, source: 'pwa' },
                    ...prev.inbox,
                  ],
                };
              }
              placed = true;
              return {
                ...prev,
                tasks: [
                  ...prev.tasks,
                  {
                    id: uid('tsk'),
                    title: parsed.title,
                    tag: parsed.tag,
                    date: slot.date,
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
            if (!placed) {
              showToast('Свободных слотов на 7 дней нет — сохранено во Входящие');
            }
          }
        })();
        return;
      }

      let placedLocal = false;
      mutate((prev) => {
        const parsed = parseNaturalRussianTask(trimmed, now, tag);
        const targetDate = parsed.date || today;
        const allCal = getUnifiedCalendarEvents(prev);
        const slot =
          parsed.startTime && parsed.endTime
            ? { date: targetDate, startTime: parsed.startTime, endTime: parsed.endTime }
            : findNextSlot(targetDate, allCal, prev.tasks, 60);
        if (!slot) {
          return {
            ...prev,
            inbox: [
              { id: uid('inb'), text: trimmed, tag: parsed.tag, createdAt: now, updatedAt: now, source: 'pwa' },
              ...prev.inbox,
            ],
          };
        }
        placedLocal = true;
        const newTask: ScheduledTask = {
          id: uid('tsk'),
          title: parsed.title,
          tag: parsed.tag,
          date: slot.date,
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
      if (!placedLocal) {
        showToast('Свободных слотов на 7 дней нет — сохранено во Входящие');
      }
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

        const overflowInbox: InboxItem[] = [];
        for (const ct of colliding) {
          const ts = timeToMinutes(ct.startTime) ?? 960;
          const te = timeToMinutes(ct.endTime) ?? ts + 60;
          const dur = Math.max(30, te - ts);
          const slot = findNextSlot(payload.date, allCal, keptTasks, dur);
          if (!slot) {
            overflowInbox.push({
              id: uid('inb'),
              text: ct.title,
              tag: ct.tag,
              createdAt: now,
              updatedAt: now,
              source: 'pwa',
            });
            continue;
          }
          const updatedCt: ScheduledTask = {
            ...ct,
            date: slot.date,
            startTime: slot.startTime,
            endTime: slot.endTime,
            updatedAt: now,
          };
          keptTasks.push(updatedCt);
          shiftedToSync.push(updatedCt);
        }

        return {
          ...prev,
          customEvents: nextCustom,
          tasks: keptTasks,
          inbox: overflowInbox.length ? [...overflowInbox, ...prev.inbox] : prev.inbox,
        };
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
      showToast(`Удалено: «${target.title}»`, {
        restore: { list: 'customEvents', item: target },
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
        const createdInboxId = uid('inb');
        mutate((prev) => ({
          ...prev,
          tasks: prev.tasks.filter((t) => t.id !== taskId),
          deletedIds: withTombstone(prev, taskId),
          inbox: [
            {
              id: createdInboxId,
              text: existing.title,
              tag: existing.tag,
              createdAt: now,
              updatedAt: now,
              source: 'pwa',
            },
            ...prev.inbox,
          ],
        }));
        showToast(`Во входящие: «${existing.title}»`, {
          restore: { list: 'tasks', item: existing },
          removeInboxId: createdInboxId,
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
      const s0 = timeToMinutes(existing.startTime);
      const e0 = timeToMinutes(existing.endTime);
      const dur = s0 !== null && e0 !== null && e0 > s0 ? e0 - s0 : 60;
      const slot = findNextSlot(tomorrow, allCal, prevSnap.tasks, dur);
      if (!slot) {
        showToast('Нет свободных слотов на ближайшие 7 дней — перенесите во Входящие');
        return;
      }
      const sNew = timeToMinutes(slot.startTime) ?? 540;
      const endNew = minutesToTime(sNew + dur);
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? {
                ...t,
                date: slot.date,
                startTime: slot.startTime,
                endTime: endNew,
                icloudUid: icUid,
                updatedAt: now,
              }
            : t
        ),
      }));
      const dayLabel = slot.date === tomorrow ? 'на завтра' : `на ${slot.date}`;
      showToast(`Перенесено ${dayLabel} (${slot.startTime}–${endNew}): «${existing.title}»`, {
        restore: { list: 'tasks', item: existing },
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

  const deferAllTodayToTomorrow = useCallback(() => {
    const today = todayISO();
    const tomorrow = addDaysISO(today, 1);
    const nowIso = new Date().toISOString();
    let moved = 0;
    mutate((prev) => {
      const openIds = prev.tasks.filter((t) => t.date === today && !t.done).map((t) => t.id);
      if (openIds.length === 0) return prev;
      const allCal = getUnifiedCalendarEvents(prev);
      const res = planBatchDeferral(openIds, tomorrow, allCal, prev.tasks, nowIso);
      moved = res.movedCount;
      return { ...prev, tasks: res.tasks };
    });
    if (moved > 0) {
      showToast(`Перенесено на завтра: ${moved}`);
    }
  }, [mutate, showToast]);

  const deferTaskIdsToTomorrow = useCallback(
    (taskIds: string[]) => {
      if (!taskIds.length) return;
      const tomorrow = addDaysISO(todayISO(), 1);
      const nowIso = new Date().toISOString();
      let moved = 0;
      mutate((prev) => {
        const allCal = getUnifiedCalendarEvents(prev);
        const res = planBatchDeferral(taskIds, tomorrow, allCal, prev.tasks, nowIso);
        moved = res.movedCount;
        return { ...prev, tasks: res.tasks };
      });
      if (moved > 0) {
        showToast(`Разгружено на завтра: ${moved}`);
      }
    },
    [mutate, showToast]
  );

  const toggleTaskStar = useCallback(
    (taskId: string) => {
      const target = stateRef.current.tasks.find((t) => t.id === taskId);
      if (!target) return;
      if (!target.starred) {
        const starredCount = stateRef.current.tasks.filter(
          (t) => t.date === target.date && !t.done && t.starred
        ).length;
        if (starredCount >= 3) {
          showToast('На день можно выбрать до 3 главных фокусов');
          return;
        }
      }
      const now = new Date().toISOString();
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId ? { ...t, starred: !t.starred, updatedAt: now } : t
        ),
      }));
    },
    [mutate, showToast]
  );

  const moveTaskToToday = useCallback(
    (taskId: string) => {
      const prevSnap = stateRef.current;
      const existing = prevSnap.tasks.find((t) => t.id === taskId);
      if (!existing) return;
      const today = todayISO();
      const now = new Date().toISOString();
      const allCal = getUnifiedCalendarEvents(prevSnap);
      const s0 = timeToMinutes(existing.startTime);
      const e0 = timeToMinutes(existing.endTime);
      const dur = s0 !== null && e0 !== null && e0 > s0 ? e0 - s0 : 60;
      const slot = findNextSlot(today, allCal, prevSnap.tasks, dur);
      if (!slot) {
        showToast('Нет свободных слотов на ближайшие 7 дней');
        return;
      }
      const icUid = existing.icloudUid || existing.id;
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? {
                ...t,
                date: slot.date,
                startTime: slot.startTime,
                endTime: slot.endTime,
                icloudUid: icUid,
                updatedAt: now,
              }
            : t
        ),
      }));
      const label = slot.date === today ? 'на сегодня' : `на ${slot.date}`;
      showToast(`Перенесено ${label} (${slot.startTime}–${slot.endTime}): «${existing.title}»`);
    },
    [mutate, showToast]
  );

  const updateTask = useCallback(
    (taskId: string, patch: Partial<ScheduledTask>) => {
      const now = new Date().toISOString();
      mutate((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId ? { ...t, ...patch, updatedAt: now } : t
        ),
      }));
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
      showToast(`Удалена задача: «${target.title}»`, {
        restore: { list: 'tasks', item: target },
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
    const act = undoActionRef.current;
    if (!act) return;
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    const restoreId = act.restore.item.id;
    if (restoreId && !restoredIdsRef.current.includes(restoreId)) {
      restoredIdsRef.current.push(restoreId);
    }
    undoActionRef.current = null;
    setToast(null);
    const freshNow = new Date().toISOString();

    mutate((prev) => {
      let nextDeleted = (prev.deletedIds || []).filter((id) => id !== restoreId);
      let nextInbox = prev.inbox;
      if (act.removeInboxId) {
        nextInbox = nextInbox.filter((i) => i.id !== act.removeInboxId);
        if (!nextDeleted.includes(act.removeInboxId)) {
          nextDeleted = [...nextDeleted, act.removeInboxId].slice(-300);
        }
      }

      const upsertById = <T extends { id: string }>(arr: T[], item: T): T[] => {
        const exists = arr.some((x) => x.id === item.id);
        return exists ? arr.map((x) => (x.id === item.id ? item : x)) : [...arr, item];
      };

      const next: HQState = { ...prev, inbox: nextInbox, deletedIds: nextDeleted };
      if (act.restore.list === 'tasks') {
        next.tasks = upsertById(prev.tasks, { ...act.restore.item, updatedAt: freshNow });
      } else if (act.restore.list === 'customEvents') {
        next.customEvents = upsertById(prev.customEvents || [], {
          ...act.restore.item,
          updatedAt: freshNow,
        });
      } else if (act.restore.list === 'deadlines') {
        next.deadlines = upsertById(prev.deadlines, {
          ...act.restore.item,
          updatedAt: freshNow,
        }).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
      } else if (act.restore.list === 'inbox') {
        next.inbox = upsertById(nextInbox, { ...act.restore.item, updatedAt: freshNow });
      } else if (act.restore.list === 'memory') {
        next.memory = upsertById(prev.memory || [], { ...act.restore.item, updatedAt: freshNow });
      }
      return next;
    });
  }, [mutate]);

  const scheduleDeadlineSubtask = useCallback(
    (deadlineId: string, subtaskId: string) => {
      const dl = stateRef.current.deadlines.find((d) => d.id === deadlineId);
      const sub = dl?.subtasks.find((s) => s.id === subtaskId);
      if (!dl || !sub) return;

      const today = todayISO();
      const tomorrow = addDaysISO(today, 1);
      const allCal = getUnifiedCalendarEvents(stateRef.current);
      const slot = findNextSlot(today, allCal, stateRef.current.tasks, 60);
      if (!slot) {
        showToast('Нет свободных слотов на ближайшие 7 дней');
        return;
      }
      const targetDay = slot.date;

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
      const dayLabel = targetDay === today ? 'сегодня' : targetDay === tomorrow ? 'завтра' : targetDay;
      showToast(`В слот (${dayLabel} ${slot.startTime}–${slot.endTime}) + iCloud`);
    },
    [mutate, showToast]
  );

  const promoteInboxToToday = useCallback(
    (inboxId: string) => {
      const today = todayISO();
      const now = new Date().toISOString();
      const item = stateRef.current.inbox.find((i) => i.id === inboxId);
      if (!item) return;

      const parsed = parseNaturalRussianTask(item.text, item.createdAt, item.tag || 'Учёба');
      const targetDate = parsed.date || today;
      const allCal = getUnifiedCalendarEvents(stateRef.current);
      const slot =
        parsed.startTime && parsed.endTime
          ? { date: targetDate, startTime: parsed.startTime, endTime: parsed.endTime }
          : findNextSlot(targetDate, allCal, stateRef.current.tasks, 60);
      if (!slot) {
        showToast('Нет свободных слотов на ближайшие 7 дней — задача осталась во Входящих');
        return;
      }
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
            date: slot.date,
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
      showToast(`В слот (${slot.date} ${slot.startTime}–${slot.endTime}) + iCloud`);
    },
    [mutate, showToast]
  );

  const removeInboxItem = useCallback(
    (inboxId: string) => {
      const prevSnap = stateRef.current;
      const target = prevSnap.inbox.find((i) => i.id === inboxId);
      mutate((prev) => ({
        ...prev,
        inbox: prev.inbox.filter((i) => i.id !== inboxId),
        deletedIds: withTombstone(prev, inboxId),
      }));
      if (target) {
        showToast(`Удалено из входящих: «${target.text}»`, {
          restore: { list: 'inbox', item: target },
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
        restore: { list: 'memory', item: target },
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
            [`${dateIso}|${habitId}`]: now,
          },
        };
      });
    },
    [mutate]
  );

  const completeFocusSession = useCallback(
    (taskId?: string | null, mins = 25) => {
      const today = todayISO();
      const now = new Date().toISOString();
      const safeMins = Math.max(1, Math.round(mins));
      mutate((prev) => {
        const focusHabits = prev.habits
          .filter((h) => !h.hidden && h.autoOnFocusComplete)
          .map((h) => h.id);
        const cur = new Set(prev.habitLogs[today] || []);
        const perHabitTs: Record<string, string> = {};
        for (const fId of focusHabits) {
          cur.add(fId);
          perHabitTs[`${today}|${fId}`] = now;
        }

        let linkedDeadlineId: string | undefined;
        const nextTasks = taskId
          ? prev.tasks.map((t) => {
              if (t.id !== taskId) return t;
              linkedDeadlineId = t.deadlineId;
              return {
                ...t,
                focusMinutes: (t.focusMinutes || 0) + safeMins,
                updatedAt: now,
              };
            })
          : prev.tasks;

        const nextDeadlines = linkedDeadlineId
          ? prev.deadlines.map((dl) =>
              dl.id === linkedDeadlineId
                ? {
                    ...dl,
                    focusMinutes: (dl.focusMinutes || 0) + safeMins,
                    updatedAt: now,
                  }
                : dl
            )
          : prev.deadlines;

        return {
          ...prev,
          tasks: nextTasks,
          deadlines: nextDeadlines,
          habitLogs:
            focusHabits.length > 0
              ? {
                  ...prev.habitLogs,
                  [today]: Array.from(cur),
                }
              : prev.habitLogs,
          habitLogsUpdatedAt:
            focusHabits.length > 0
              ? {
                  ...(prev.habitLogsUpdatedAt || {}),
                  [today]: now,
                  ...perHabitTs,
                }
              : prev.habitLogsUpdatedAt,
        };
      });
    },
    [mutate]
  );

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
          restore: { list: 'deadlines', item: target },
        });
      }
    },
    [mutate, showToast]
  );

  const appendDeadlineSubtasks = useCallback(
    (deadlineId: string, titles: string[]) => {
      const now = new Date().toISOString();
      let addedCount = 0;
      mutate((prev) => ({
        ...prev,
        deadlines: prev.deadlines.map((dl) => {
          if (dl.id !== deadlineId) return dl;
          const existing = new Set(dl.subtasks.map((s) => s.title.trim().toLowerCase()));
          const toAdd = titles
            .map((t) => t.trim())
            .filter((t) => t && !existing.has(t.toLowerCase()))
            .map((title) => ({ id: uid('dsub'), title, done: false }));
          addedCount = toAdd.length;
          if (!toAdd.length) return dl;
          return {
            ...dl,
            subtasks: [...dl.subtasks, ...toAdd],
            updatedAt: now,
          };
        }),
      }));
      if (addedCount > 0) {
        showToast(`Добавлено проверок: ${addedCount}`);
      } else {
        showToast('Все пункты Pre-flight уже есть в списке');
      }
    },
    [mutate, showToast]
  );

  // --- Recurring Routines ---
  const saveRoutine = useCallback(
    (payload: Omit<RoutineRule, 'id'> & { id?: string }) => {
      const now = new Date().toISOString();
      const today = todayISO();
      const tomorrow = addDaysISO(today, 1);
      mutate((prev) => {
        const list = prev.routines || [];
        const nextRoutines = payload.id
          ? list.map((r) =>
              r.id === payload.id
                ? { ...r, ...payload, title: payload.title.trim() || r.title, updatedAt: now }
                : r
            )
          : [
              ...list,
              {
                id: uid('rt'),
                title: payload.title.trim(),
                tag: payload.tag,
                daysOfWeek: payload.daysOfWeek,
                startTime: payload.startTime,
                endTime: payload.endTime,
                enabled: payload.enabled,
                updatedAt: now,
              },
            ];
        const generated = materializeRoutinesForDates(
          nextRoutines,
          prev.tasks,
          prev.deletedIds || [],
          [today, tomorrow],
          now
        );
        return {
          ...prev,
          routines: nextRoutines,
          tasks: generated.length ? [...prev.tasks, ...generated] : prev.tasks,
        };
      });
      showToast('Рутина сохранена');
    },
    [mutate, showToast]
  );

  const toggleRoutineEnabled = useCallback(
    (routineId: string) => {
      const now = new Date().toISOString();
      const today = todayISO();
      const tomorrow = addDaysISO(today, 1);
      mutate((prev) => {
        const nextRoutines = (prev.routines || []).map((r) =>
          r.id === routineId ? { ...r, enabled: !r.enabled, updatedAt: now } : r
        );
        const generated = materializeRoutinesForDates(
          nextRoutines,
          prev.tasks,
          prev.deletedIds || [],
          [today, tomorrow],
          now
        );
        return {
          ...prev,
          routines: nextRoutines,
          tasks: generated.length ? [...prev.tasks, ...generated] : prev.tasks,
        };
      });
    },
    [mutate]
  );

  const deleteRoutine = useCallback(
    (routineId: string) => {
      mutate((prev) => ({
        ...prev,
        routines: (prev.routines || []).filter((r) => r.id !== routineId),
        deletedIds: withTombstone(prev, routineId),
      }));
      showToast('Рутина удалена');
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
        calendarUrlsUpdatedAt: new Date().toISOString(),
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
      const normalizedPatch: Partial<CloudSettings> =
        patch.secretKey !== undefined
          ? { ...patch, secretKey: extractSecretKey(patch.secretKey) }
          : patch;
      setSettings((prev) => {
        const next: CloudSettings = { ...prev, ...normalizedPatch };
        saveCloudSettings(next);
        const keyChanged =
          normalizedPatch.secretKey !== undefined &&
          normalizedPatch.secretKey.trim() !== prev.secretKey.trim();
        const urlChanged =
          normalizedPatch.endpointUrl !== undefined &&
          normalizedPatch.endpointUrl.trim() !== prev.endpointUrl.trim();
        if ((keyChanged || urlChanged) && next.endpointUrl && next.secretKey) {
          if (pushTimerRef.current) {
            window.clearTimeout(pushTimerRef.current);
            pushTimerRef.current = null;
          }
          setLocalDirty(false);
          void syncNow(next, true, true);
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
    toggleTaskStar,
    deferTask,
    deferAllTodayToTomorrow,
    deferTaskIdsToTomorrow,
    moveTaskToToday,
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
    appendDeadlineSubtasks,
    saveRoutine,
    toggleRoutineEnabled,
    deleteRoutine,
    setCalendarUrls,
    importIcsTextLocally,
    updateCloudSettings,
    setTheme,
    triggerTestReminder,
  };
}

export type { HabitFrequency };
