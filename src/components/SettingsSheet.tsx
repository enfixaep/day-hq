import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ClipboardPaste,
  Eye,
  EyeOff,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  CloudHealthReport,
  CloudSettings,
  HabitConfig,
  HabitFrequency,
  RoutineRule,
  TaskTag,
  ThemeMode,
} from '../types';
import { extractSecretKey, fetchCloudHealth, isLocalDirty } from '../lib/storage';
import { BottomSheet } from './BottomSheet';

interface SettingsSheetProps {
  open: boolean;
  initialTab?: 'habits' | 'routines' | 'cloud';
  onClose: () => void;
  habits: HabitConfig[];
  routines: RoutineRule[];
  icsUrl: string;
  extraIcsUrl: string;
  settings: CloudSettings;
  onSaveHabit: (habit: Omit<HabitConfig, 'id' | 'order'> & { id?: string }) => void;
  onToggleHabitHidden: (habitId: string) => void;
  onDeleteHabit: (habitId: string) => void;
  onSaveRoutine: (routine: Omit<RoutineRule, 'id'> & { id?: string }) => void;
  onToggleRoutineEnabled: (routineId: string) => void;
  onDeleteRoutine: (routineId: string) => void;
  onSaveCalendarUrls: (icsUrl: string, extraIcsUrl: string) => void;
  onImportIcsFile: (icsText: string) => number;
  onUpdateCloudSettings: (patch: Partial<CloudSettings>) => void;
  onSetTheme: (theme: ThemeMode) => void;
  onTestReminder: () => Promise<boolean>;
  onRetryIcloudFailed?: (uids?: string[]) => Promise<{ ok: boolean; retriedCount?: number; pendingCount?: number; deadLetterCount?: number; error?: string }>;
}

const ROUTINE_TAGS: TaskTag[] = ['Учёба', 'Быт', 'Зал', 'Личное'];
const ROUTINE_DAYS: Array<{ dow: number; label: string }> = [
  { dow: 1, label: 'Пн' },
  { dow: 2, label: 'Вт' },
  { dow: 3, label: 'Ср' },
  { dow: 4, label: 'Чт' },
  { dow: 5, label: 'Пт' },
  { dow: 6, label: 'Сб' },
  { dow: 0, label: 'Вс' },
];

export const SettingsSheet: React.FC<SettingsSheetProps> = ({
  open,
  initialTab,
  onClose,
  habits,
  routines,
  icsUrl,
  extraIcsUrl,
  settings,
  onSaveHabit,
  onToggleHabitHidden,
  onDeleteHabit,
  onSaveRoutine,
  onToggleRoutineEnabled,
  onDeleteRoutine,
  onSaveCalendarUrls,
  onImportIcsFile,
  onUpdateCloudSettings,
  onSetTheme,
  onTestReminder,
  onRetryIcloudFailed,
}) => {
  const [tab, setTab] = useState<'habits' | 'routines' | 'cloud'>(() =>
    initialTab ?? (settings.secretKey ? 'habits' : 'cloud')
  );
  const prevOpenRef = useRef(false);

  // Routine editor form
  const [editRoutineId, setEditRoutineId] = useState<string | null>(null);
  const [rTitle, setRTitle] = useState('');
  const [rTag, setRTag] = useState<TaskTag>('Зал');
  const [rDays, setRDays] = useState<number[]>([1, 3, 5]);
  const [rStart, setRStart] = useState('18:30');
  const [rEnd, setREnd] = useState('19:45');

  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setTab(initialTab ?? (settings.secretKey ? 'habits' : 'cloud'));
    }
    prevOpenRef.current = open;
  }, [open, initialTab, settings.secretKey]);

  // Habit editor form
  const [editingId, setEditingId] = useState<string | null>(null);
  const [hTitle, setHTitle] = useState('');
  const [hSub, setHSub] = useState('');
  const [hFreq, setHFreq] = useState<HabitFrequency>('daily');
  const [hTarget, setHTarget] = useState(3);
  const [hAutoFocus, setHAutoFocus] = useState(false);

  // Cloud & ICS form
  const [endpointInput, setEndpointInput] = useState(settings.endpointUrl);
  const [keyInput, setKeyInput] = useState(settings.secretKey);
  const [icsInput, setIcsInput] = useState(icsUrl);
  const [extraIcsInput, setExtraIcsInput] = useState(extraIcsUrl);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [health, setHealth] = useState<CloudHealthReport | null>(null);
  const [healthStatus, setHealthStatus] = useState<'idle' | 'checking' | 'ok' | 'warning'>('idle');
  const [healthError, setHealthError] = useState<string | null>(null);
  const [testingPush, setTestingPush] = useState(false);
  const [retryingIcloud, setRetryingIcloud] = useState(false);

  useEffect(() => {
    if (!open || tab !== 'cloud' || !settings.endpointUrl || !settings.secretKey) return;
    let active = true;
    setHealthStatus('checking');
    setHealthError(null);
    void fetchCloudHealth(settings)
      .then((rep) => {
        if (!active) return;
        if (rep.ok) {
          setHealth(rep);
          const triggersCount = rep.triggers?.length ?? 0;
          const allIntegrationsOk =
            rep.integrations ? rep.integrations.telegram && rep.integrations.gemini : true;
          setHealthStatus(triggersCount >= 4 && allIntegrationsOk ? 'ok' : 'warning');
        } else {
          setHealth(null);
          setHealthStatus('warning');
          setHealthError('Сервер не вернул подтверждение');
        }
      })
      .catch(() => {
        if (!active) return;
        setHealth(null);
        setHealthStatus('warning');
        setHealthError('Нет связи с облачным сервером');
      });
    return () => {
      active = false;
    };
  }, [open, tab, settings]);

  useEffect(() => {
    setEndpointInput(settings.endpointUrl);
    setKeyInput(settings.secretKey);
  }, [settings.endpointUrl, settings.secretKey]);

  useEffect(() => {
    setIcsInput(icsUrl);
    setExtraIcsInput(extraIcsUrl);
  }, [icsUrl, extraIcsUrl]);

  const startEditHabit = (h: HabitConfig) => {
    setEditingId(h.id);
    setHTitle(h.title);
    setHSub(h.subtitle || '');
    setHFreq(h.frequency);
    setHTarget(h.targetPerWeek);
    setHAutoFocus(Boolean(h.autoOnFocusComplete));
  };

  const resetHabitForm = () => {
    setEditingId(null);
    setHTitle('');
    setHSub('');
    setHFreq('daily');
    setHTarget(3);
    setHAutoFocus(false);
  };

  const submitHabit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!hTitle.trim()) return;
    const existing = habits.find((h) => h.id === editingId);
    onSaveHabit({
      id: editingId || undefined,
      title: hTitle.trim(),
      subtitle: hSub.trim() || undefined,
      frequency: hFreq,
      targetPerWeek: hFreq === 'daily' ? 7 : hTarget,
      hidden: existing ? existing.hidden : false,
      autoOnFocusComplete: hAutoFocus,
    });
    resetHabitForm();
  };

  const startEditRoutine = (r: RoutineRule) => {
    setEditRoutineId(r.id);
    setRTitle(r.title);
    setRTag(r.tag);
    setRDays(r.daysOfWeek);
    setRStart(r.startTime);
    setREnd(r.endTime);
  };

  const resetRoutineForm = () => {
    setEditRoutineId(null);
    setRTitle('');
    setRTag('Зал');
    setRDays([1, 3, 5]);
    setRStart('18:30');
    setREnd('19:45');
  };

  const toggleRoutineDay = (dow: number) => {
    setRDays((prev) =>
      prev.includes(dow) ? prev.filter((d) => d !== dow) : [...prev, dow]
    );
  };

  const submitRoutine = (e: React.FormEvent) => {
    e.preventDefault();
    if (!rTitle.trim() || rDays.length === 0) return;
    const existing = routines.find((r) => r.id === editRoutineId);
    onSaveRoutine({
      id: editRoutineId || undefined,
      title: rTitle.trim(),
      tag: rTag,
      daysOfWeek: rDays,
      startTime: rStart,
      endTime: rEnd,
      enabled: existing ? existing.enabled : true,
    });
    resetRoutineForm();
  };

  const handleSaveCloud = (e: React.FormEvent) => {
    e.preventDefault();
    const nextEp = endpointInput.trim();
    const nextKey = extractSecretKey(keyInput);
    if (nextKey !== keyInput) {
      setKeyInput(nextKey);
    }
    const authChanged = nextEp !== settings.endpointUrl || nextKey !== settings.secretKey;
    if (authChanged && isLocalDirty()) {
      const ok = window.confirm(
        'Есть неотправленные локальные изменения. При смене ключа или адреса они будут заменены данными из облака. Продолжить?'
      );
      if (!ok) return;
    }
    const urlsChanged =
      icsInput.trim() !== (icsUrl || '').trim() ||
      extraIcsInput.trim() !== (extraIcsUrl || '').trim();
    const isNewAuth = !settings.secretKey && Boolean(nextKey);

    if (urlsChanged && !isNewAuth) {
      onSaveCalendarUrls(icsInput, extraIcsInput);
    }
    onUpdateCloudSettings({
      endpointUrl: nextEp,
      secretKey: nextKey,
    });
    setSavedNotice('Настройки сохранены и запущена синхронизация');
    setTimeout(() => setSavedNotice(null), 3000);
  };

  const handlePasteKey = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      const extracted = extractSecretKey(clip);
      if (extracted) {
        setKeyInput(extracted);
        setSavedNotice('Ключ вставлен — нажмите «Сохранить и синхронизировать»');
        setTimeout(() => setSavedNotice(null), 3000);
      } else {
        setSavedNotice('Буфер обмена пуст');
        setTimeout(() => setSavedNotice(null), 2500);
      }
    } catch {
      setSavedNotice('Нажмите в поле ключа и выберите «Вставить»');
      setTimeout(() => setSavedNotice(null), 3000);
    }
  };

  const handleLocalIcsUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const count = onImportIcsFile(String(reader.result || ''));
      setSavedNotice(`Импортировано событий на 2 месяца: ${count}`);
      setTimeout(() => setSavedNotice(null), 3500);
    };
    reader.readAsText(file);
  };

  return (
    <BottomSheet open={open} onClose={onClose} title="Настройки «Штаба дня»">
      <div className="space-y-4">
        {/* Theme Picker */}
        <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg)] p-1 border border-[var(--border)]">
          {(
            [
              ['system', 'Авто (iOS)'],
              ['light', 'Светлая'],
              ['dark', 'Тёмная'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => onSetTheme(val)}
              className={`flex-1 py-1.5 rounded-lg text-[12.5px] font-medium transition-colors ${
                settings.theme === val
                  ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Section Switcher */}
        <div className="flex border-b border-[var(--border)] gap-4 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => setTab('habits')}
            className={`pb-2 text-[13.5px] font-medium border-b-2 whitespace-nowrap transition-colors ${
              tab === 'habits'
                ? 'border-[var(--text)] text-[var(--text)]'
                : 'border-transparent text-[var(--text-tertiary)]'
            }`}
          >
            Привычки ({habits.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('routines')}
            className={`pb-2 text-[13.5px] font-medium border-b-2 whitespace-nowrap transition-colors ${
              tab === 'routines'
                ? 'border-[var(--text)] text-[var(--text)]'
                : 'border-transparent text-[var(--text-tertiary)]'
            }`}
          >
            Рутины ({routines.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('cloud')}
            className={`pb-2 text-[13.5px] font-medium border-b-2 whitespace-nowrap transition-colors ${
              tab === 'cloud'
                ? 'border-[var(--text)] text-[var(--text)]'
                : 'border-transparent text-[var(--text-tertiary)]'
            }`}
          >
            Облако и расписание (.ics)
          </button>
        </div>

        {tab === 'routines' ? (
          <div className="space-y-4">
            <div className="space-y-2">
              {routines.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-strong)] p-4 text-center text-[13px] text-[var(--text-tertiary)]">
                  Повторяющихся рутин пока нет — добавьте регулярные слоты (зал, обзор недели).
                </div>
              ) : (
                routines.map((r) => (
                  <div
                    key={r.id}
                    className={`rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 flex items-center justify-between gap-2 ${
                      !r.enabled ? 'opacity-50' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-[14px] font-medium text-[var(--text)] truncate">
                        {r.title}
                      </div>
                      <div className="font-mono-num text-[11.5px] text-[var(--text-tertiary)]">
                        {ROUTINE_DAYS.filter((d) => r.daysOfWeek.includes(d.dow))
                          .map((d) => d.label)
                          .join(', ')}{' '}
                        · {r.startTime}–{r.endTime} · {r.tag}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => startEditRoutine(r)}
                        aria-label="Редактировать рутину"
                        className="h-9 w-9 rounded-lg flex items-center justify-center text-[var(--text-secondary)] active:bg-[var(--bg-subtle)]"
                      >
                        <Pencil className="w-4 h-4" strokeWidth={1.75} />
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleRoutineEnabled(r.id)}
                        aria-label={r.enabled ? 'Отключить рутину' : 'Включить рутину'}
                        className="h-9 w-9 rounded-lg flex items-center justify-center text-[var(--text-secondary)] active:bg-[var(--bg-subtle)]"
                      >
                        {r.enabled ? <EyeOff className="w-4 h-4" strokeWidth={1.75} /> : <Eye className="w-4 h-4" strokeWidth={1.75} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteRoutine(r.id)}
                        aria-label="Удалить рутину"
                        className="h-9 w-9 rounded-lg flex items-center justify-center text-[var(--terra)] active:bg-[var(--terra-soft)]"
                      >
                        <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={submitRoutine}
              className="rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-semibold text-[var(--text)]">
                  {editRoutineId ? 'Редактировать рутину' : 'Новая повторяющаяся рутина'}
                </span>
                {editRoutineId && (
                  <button
                    type="button"
                    onClick={resetRoutineForm}
                    className="text-[12px] text-[var(--text-tertiary)]"
                  >
                    Отмена
                  </button>
                )}
              </div>

              <input
                type="text"
                required
                placeholder="Напр.: Тренировка в зале / Обзор недели"
                value={rTitle}
                onChange={(e) => setRTitle(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-2 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />

              <div className="flex items-center justify-between gap-1">
                {ROUTINE_DAYS.map((d) => {
                  const active = rDays.includes(d.dow);
                  return (
                    <button
                      key={d.dow}
                      type="button"
                      onClick={() => toggleRoutineDay(d.dow)}
                      className={`h-10 flex-1 rounded-lg text-[12px] font-medium transition-colors ${
                        active
                          ? 'bg-[var(--accent)] text-white'
                          : 'bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <input
                  type="time"
                  required
                  value={rStart}
                  onChange={(e) => setRStart(e.target.value)}
                  className="rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-2 font-mono-num text-[var(--text)]"
                />
                <input
                  type="time"
                  required
                  value={rEnd}
                  onChange={(e) => setREnd(e.target.value)}
                  className="rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-2 font-mono-num text-[var(--text)]"
                />
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                {ROUTINE_TAGS.map((tg) => (
                  <button
                    key={tg}
                    type="button"
                    onClick={() => setRTag(tg)}
                    className={`px-2.5 py-1 rounded-lg text-[12px] font-medium transition-colors ${
                      rTag === tg
                        ? 'bg-[var(--accent)] text-white'
                        : 'bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text-secondary)]'
                    }`}
                  >
                    {tg}
                  </button>
                ))}
              </div>

              <button
                type="submit"
                disabled={!rTitle.trim() || rDays.length === 0}
                className="w-full h-11 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] text-[13.5px] font-medium flex items-center justify-center gap-1.5 disabled:opacity-40"
              >
                <Plus className="w-4 h-4" strokeWidth={1.75} />
                {editRoutineId ? 'Сохранить рутину' : 'Добавить рутину'}
              </button>
            </form>
          </div>
        ) : tab === 'habits' ? (
          <div className="space-y-4">
            <div className="space-y-2">
              {habits.map((h) => (
                <div
                  key={h.id}
                  className={`rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 flex items-center justify-between gap-2 ${
                    h.hidden ? 'opacity-50' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-[var(--text)] truncate">
                      {h.title}
                    </div>
                    <div className="text-[11.5px] text-[var(--text-tertiary)]">
                      {h.frequency === 'daily'
                        ? 'Ежедневно (7/7)'
                        : `Гибкая: ${h.targetPerWeek} раза в неделю`}
                      {h.autoOnFocusComplete ? ' · Авто после таймера' : ''}
                      {h.hidden ? ' · Скрыта' : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => startEditHabit(h)}
                      aria-label="Редактировать"
                      className="h-9 w-9 rounded-lg flex items-center justify-center text-[var(--text-secondary)] active:bg-[var(--bg-subtle)]"
                    >
                      <Pencil className="w-4 h-4" strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleHabitHidden(h.id)}
                      aria-label={h.hidden ? 'Показать' : 'Скрыть'}
                      className="h-9 w-9 rounded-lg flex items-center justify-center text-[var(--text-secondary)] active:bg-[var(--bg-subtle)]"
                    >
                      {h.hidden ? <Eye className="w-4 h-4" strokeWidth={1.75} /> : <EyeOff className="w-4 h-4" strokeWidth={1.75} />}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteHabit(h.id)}
                      aria-label="Удалить"
                      className="h-9 w-9 rounded-lg flex items-center justify-center text-[var(--terra)] active:bg-[var(--terra-soft)]"
                    >
                      <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Add / Edit Habit Form */}
            <form
              onSubmit={submitHabit}
              className="rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-semibold text-[var(--text)]">
                  {editingId ? 'Редактировать привычку' : 'Добавить привычку'}
                </span>
                {editingId && (
                  <button
                    type="button"
                    onClick={resetHabitForm}
                    className="text-[12px] text-[var(--text-tertiary)]"
                  >
                    Отмена
                  </button>
                )}
              </div>

              <input
                type="text"
                required
                placeholder="Название (напр. Скетчинг 15 мин)"
                value={hTitle}
                onChange={(e) => setHTitle(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-2 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />

              <input
                type="text"
                placeholder="Подсказка (опционально)"
                value={hSub}
                onChange={(e) => setHSub(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-2 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setHFreq('daily')}
                  className={`flex-1 py-2 rounded-xl text-[12.5px] font-medium border ${
                    hFreq === 'daily'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                  }`}
                >
                  Ежедневно (7/7)
                </button>
                <button
                  type="button"
                  onClick={() => setHFreq('weekly')}
                  className={`flex-1 py-2 rounded-xl text-[12.5px] font-medium border ${
                    hFreq === 'weekly'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                  }`}
                >
                  Гибкая (N в нед.)
                </button>
              </div>

              {hFreq === 'weekly' && (
                <div className="flex items-center justify-between px-1">
                  <span className="text-[13px] text-[var(--text-secondary)]">
                    Цель раз за 7 дней:
                  </span>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5, 6].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setHTarget(n)}
                        className={`h-8 w-8 rounded-lg text-[13px] font-medium tabular-nums ${
                          hTarget === n
                            ? 'bg-[var(--accent)] text-white'
                            : 'bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)]'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <label className="flex items-center gap-2.5 text-[13px] text-[var(--text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={hAutoFocus}
                  onChange={(e) => setHAutoFocus(e.target.checked)}
                  className="rounded"
                />
                <span>Отмечать автоматически после фокус-таймера</span>
              </label>

              <button
                type="submit"
                className="w-full h-10 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] text-[13.5px] font-medium flex items-center justify-center gap-1.5"
              >
                <Plus className="w-4 h-4" strokeWidth={1.75} />
                {editingId ? 'Сохранить изменения' : 'Добавить привычку'}
              </button>
            </form>
          </div>
        ) : (
          /* Cloud & iCloud .ics Settings (with iOS Keychain password form!) */
          <form onSubmit={handleSaveCloud} className="space-y-3.5">
            {/* Hidden username lets iOS Safari / iCloud Keychain save the Secret Key under FaceID */}
            <input
              type="text"
              name="username"
              autoComplete="username"
              defaultValue="day-hq-iphone"
              className="hidden"
              readOnly
            />

            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                URL моста Google Apps Script (`.../exec`)
              </label>
              <input
                type="url"
                placeholder="https://script.google.com/macros/s/.../exec"
                value={endpointInput}
                onChange={(e) => setEndpointInput(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                Секретный ключ доступа (сохраняется в Связке ключей iCloud)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  name="password"
                  autoComplete="current-password"
                  placeholder="Ключ или ссылка входа из Telegram"
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  onPaste={(e) => {
                    const pasted = e.clipboardData?.getData('text') || '';
                    if (pasted.includes('#auth=') || pasted.includes('?auth=')) {
                      e.preventDefault();
                      setKeyInput(extractSecretKey(pasted));
                    }
                  }}
                  className="flex-1 min-w-0 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="button"
                  onClick={() => void handlePasteKey()}
                  className="min-h-[44px] px-3 rounded-xl border border-[var(--border)] bg-[var(--bg)] text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text)] flex items-center gap-1.5 shrink-0 active:scale-95 transition-transform"
                >
                  <ClipboardPaste className="w-4 h-4" strokeWidth={1.75} />
                  <span>Вставить</span>
                </button>
              </div>
              {!settings.secretKey && (
                <p className="text-[11.5px] text-[var(--text-tertiary)] mt-1">
                  Можно вставить ключ или целиком ссылку входа из @enfix_dayhq_bot — сохранится в приложении.
                </p>
              )}
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                Календарь iCloud (`webcal://` или `https://...ics`)
              </label>
              <input
                type="text"
                placeholder="webcal://p...-caldav.icloud.com/published/2/..."
                value={icsInput}
                onChange={(e) => setIcsInput(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                Доп. календарь `.ics` (опционально — Google iCal или второй iCloud)
              </label>
              <input
                type="text"
                placeholder="https://calendar.google.com/calendar/ical/.../basic.ics"
                value={extraIcsInput}
                onChange={(e) => setExtraIcsInput(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />
              <p className="text-[11.5px] text-[var(--text-tertiary)] mt-1">
                События вашего Google Календаря также синхронизируются автоматически агентом.
              </p>
            </div>

            {!(settings.endpointUrl && settings.secretKey) && (
              <div className="pt-1">
                <label className="w-full h-10 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg)] text-[12.5px] text-[var(--text-secondary)] flex items-center justify-center gap-2 cursor-pointer active:bg-[var(--bg-subtle)]">
                  <Upload className="w-4 h-4" strokeWidth={1.75} />
                  <span>Или загрузить файл `.ics` вручную (локальный режим)</span>
                  <input
                    type="file"
                    accept=".ics,text/calendar"
                    onChange={handleLocalIcsUpload}
                    className="hidden"
                  />
                </label>
              </div>
            )}

            {settings.secretKey && (
              <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text)]">
                    {healthStatus === 'checking' ? (
                      <Loader2 className="w-4 h-4 text-[var(--accent)] animate-spin" strokeWidth={1.75} />
                    ) : healthStatus === 'ok' ? (
                      <CheckCircle2 className="w-4 h-4 text-[var(--ok)]" strokeWidth={1.75} />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-[var(--terra)]" strokeWidth={1.75} />
                    )}
                    <span>
                      {healthStatus === 'checking'
                        ? 'Проверяю облако...'
                        : healthStatus === 'ok'
                        ? 'Автоматика 24/7 в облаке'
                        : 'Проверьте настройки облака'}
                    </span>
                  </div>
                  {health?.version && (
                    <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
                      v{health.version} · триггеров: {health.triggers?.length ?? 0}/4
                    </span>
                  )}
                </div>
                {healthError && (
                  <div className="text-[11.5px] text-[var(--terra)]">{healthError}</div>
                )}
                {health?.integrations && (
                  <div className="text-[11px] text-[var(--text-tertiary)] flex flex-wrap gap-x-2.5 gap-y-0.5">
                    <span>Telegram: {health.integrations.telegram ? 'OK' : 'выкл'}</span>
                    <span>Gemini: {health.integrations.gemini ? 'OK' : 'выкл'}</span>
                    <span>iCloud: {health.integrations.icloud ? 'OK' : 'выкл'}</span>
                  </div>
                )}
                <div className="text-[11.5px] text-[var(--text-secondary)] leading-relaxed">
                  • Напоминания в Telegram и iCloud: <strong>за 1 час</strong> до начала
                  <br />• Утренний план: <strong>06:00</strong> · Привычки: <strong>21:30</strong> · Перенос гибких задач: <strong>22:00</strong>
                </div>
                <button
                  type="button"
                  disabled={testingPush}
                  onClick={() => {
                    setTestingPush(true);
                    void onTestReminder().finally(() => setTestingPush(false));
                  }}
                  className="w-full min-h-[44px] h-11 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] text-[12.5px] font-medium text-[var(--text)] flex items-center justify-center gap-1.5 hover:bg-[var(--bg-subtle)]/60 active:scale-95 transition-colors disabled:opacity-50"
                >
                  <Bell className="w-4 h-4 text-[var(--accent)]" strokeWidth={1.75} />
                  <span>
                    {testingPush
                      ? 'Отправляю в Telegram...'
                      : 'Прислать тестовое уведомление в Telegram'}
                  </span>
                </button>
                {onRetryIcloudFailed && (
                  <button
                    type="button"
                    disabled={retryingIcloud}
                    onClick={() => {
                      setRetryingIcloud(true);
                      void onRetryIcloudFailed()
                        .then((res) => {
                          if (res.ok && health) {
                            setHealth({
                              ...health,
                              pendingIcloudCount: res.pendingCount ?? health.pendingIcloudCount,
                              deadLetterIcloudCount: res.deadLetterCount ?? health.deadLetterIcloudCount,
                            });
                          }
                        })
                        .finally(() => setRetryingIcloud(false));
                    }}
                    className="w-full min-h-[44px] h-11 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] text-[12.5px] font-medium text-[var(--text)] flex items-center justify-center gap-1.5 hover:bg-[var(--bg-subtle)]/60 active:scale-95 transition-colors disabled:opacity-50"
                  >
                    <RefreshCw className={`w-4 h-4 text-[var(--accent)] ${retryingIcloud ? 'animate-spin' : ''}`} strokeWidth={1.75} />
                    <span>
                      {retryingIcloud
                        ? 'Повторяю отправку в iCloud...'
                        : `Повторить отправку в iCloud${
                            (health?.pendingIcloudCount || 0) + (health?.deadLetterIcloudCount || 0) > 0
                              ? ` (${(health?.pendingIcloudCount || 0) + (health?.deadLetterIcloudCount || 0)})`
                              : ''
                          }`}
                    </span>
                  </button>
                )}
              </div>
            )}

            {savedNotice && (
              <div className="rounded-xl bg-[var(--ok-soft)] px-3 py-2 text-[12.5px] text-[var(--ok)]">
                {savedNotice}
              </div>
            )}

            <button
              type="submit"
              className="w-full h-11 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] font-medium text-[14px] active:scale-98"
            >
              Сохранить и синхронизировать
            </button>
          </form>
        )}
      </div>
    </BottomSheet>
  );
};
