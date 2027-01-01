import React, { useMemo, useState } from 'react';
import { Calendar, Check, ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react';
import { DeadlineItem, DeadlineSize, LessonBlock, ScheduledTask } from '../types';
import {
  addDaysISO,
  compute14DayWorkload,
  daysUntil,
  formatDurationRu,
  formatShortDay,
  todayISO,
} from '../lib/dates';
import { STUDIO_DEADLINE_TEMPLATES, StudioTemplateKey } from '../lib/studioTemplates';
import { BottomSheet } from './BottomSheet';

const SIZE_META: Record<DeadlineSize, { label: string; badge: string; hint: string }> = {
  S: {
    label: 'S · до 1 ч',
    badge: 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]',
    hint: 'Маленькое задание или правка',
  },
  M: {
    label: 'M · 2–3 ч',
    badge: 'bg-[var(--accent-soft)] text-[var(--accent)]',
    hint: 'Расчёт, чертёж или средняя домашка',
  },
  L: {
    label: 'L · Подача',
    badge: 'bg-[var(--terra-soft)] text-[var(--terra)]',
    hint: 'Курсовой, макет, серия рендеров / планшет',
  },
};

const LEVEL_BAR_COLOR = {
  calm: 'bg-[var(--border-strong)]',
  moderate: 'bg-[var(--accent)]',
  busy: 'bg-[var(--warn)]',
  overload: 'bg-[var(--terra)]',
};

const LEVEL_TEXT = {
  calm: 'Свободный день — хорошее окно для проекта',
  moderate: 'Умеренная загрузка',
  busy: 'Плотный день',
  overload: 'Перегруз — лучше разгрузить заранее',
};

interface DeadlinesViewProps {
  lessons: LessonBlock[];
  tasks: ScheduledTask[];
  deadlines: DeadlineItem[];
  onAddDeadline: (payload: {
    title: string;
    subject?: string;
    dueDate: string;
    size: DeadlineSize;
    subtasksText?: string;
  }) => void;
  onToggleSubtask: (deadlineId: string, subtaskId: string) => void;
  onScheduleSubtask: (deadlineId: string, subtaskId: string) => void;
  onAppendSubtasks: (deadlineId: string, titles: string[]) => void;
  onToggleDone: (deadlineId: string) => void;
  onDelete: (deadlineId: string) => void;
}

export const DeadlinesView: React.FC<DeadlinesViewProps> = ({
  lessons,
  tasks,
  deadlines,
  onAddDeadline,
  onToggleSubtask,
  onScheduleSubtask,
  onAppendSubtasks,
  onToggleDone,
  onDelete,
}) => {
  const today = todayISO();
  const [selectedDate, setSelectedDate] = useState<string>(today);
  const [expandedId, setExpandedId] = useState<string | null>(
    deadlines.find((d) => !d.done)?.id ?? deadlines[0]?.id ?? null
  );
  const [closedOpen, setClosedOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);

  // Add form state
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState('');
  const [dueDate, setDueDate] = useState(() => addDaysISO(today, 5));
  const [size, setSize] = useState<DeadlineSize>('M');
  const [subtasksText, setSubtasksText] = useState('');

  const workload = useMemo(
    () => compute14DayWorkload(today, lessons, tasks, deadlines),
    [today, lessons, tasks, deadlines]
  );

  const selectedDayInfo = workload.find((w) => w.date === selectedDate) || workload[0];

  const { overdueDeadlines, upcomingDeadlines, closedDeadlines } = useMemo(() => {
    const overdue: DeadlineItem[] = [];
    const upcoming: DeadlineItem[] = [];
    const closed: DeadlineItem[] = [];
    for (const d of deadlines) {
      if (d.done) {
        closed.push(d);
      } else if (daysUntil(today, d.dueDate) < 0) {
        overdue.push(d);
      } else {
        upcoming.push(d);
      }
    }
    const byDue = (a: DeadlineItem, b: DeadlineItem) => a.dueDate.localeCompare(b.dueDate);
    return {
      overdueDeadlines: overdue.sort(byDue),
      upcomingDeadlines: upcoming.sort(byDue),
      closedDeadlines: closed.sort(byDue),
    };
  }, [deadlines, today]);

  const renderDeadlineCard = (dl: DeadlineItem) => {
    const diff = daysUntil(today, dl.dueDate);
    const dueLabel =
      diff < 0
        ? `просрочено (${Math.abs(diff)} дн.)`
        : diff === 0
        ? 'сегодня'
        : diff === 1
        ? 'завтра'
        : `через ${diff} дн.`;
    const subTotal = dl.subtasks.length;
    const subDone = dl.subtasks.filter((s) => s.done).length;
    const pct = subTotal > 0 ? Math.round((subDone / subTotal) * 100) : dl.done ? 100 : 0;
    const isExpanded = expandedId === dl.id;

    return (
      <div
        key={dl.id}
        className={`rounded-[16px] border border-[var(--border)] bg-[var(--bg-elevated)] p-4 transition-opacity ${
          dl.done ? 'opacity-65' : ''
        }`}
      >
        <div className="flex items-start gap-3">
          <button
            type="button"
            onClick={() => onToggleDone(dl.id)}
            aria-label={
              dl.done
                ? `Вернуть дедлайн «${dl.title}» в активные`
                : `Отметить выполненным дедлайн «${dl.title}»`
            }
            aria-pressed={dl.done}
            className="-m-2.5 min-h-[44px] min-w-[44px] shrink-0 flex items-center justify-center rounded-xl transition-colors"
          >
            <span
              className={`h-[22px] w-[22px] rounded-full border-[1.5px] flex items-center justify-center ${
                dl.done
                  ? 'bg-[var(--ok)] border-[var(--ok)] text-white'
                  : 'border-[var(--ctrl-border)]'
              }`}
            >
              {dl.done && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
            </span>
          </button>

          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 mb-1">
              <span
                className={`px-2 py-0.5 rounded-[7px] text-[11.5px] font-medium ${
                  SIZE_META[dl.size].badge
                }`}
              >
                {SIZE_META[dl.size].label}
              </span>
              <span
                className={`text-[12.5px] tabular-nums font-medium ${
                  diff <= 2 && !dl.done
                    ? 'text-[var(--terra)]'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                {dl.dueDate} · {dueLabel}
              </span>
              {(dl.focusMinutes || 0) > 0 && (
                <span className="tabular-nums px-2 py-0.5 rounded-[7px] bg-[var(--accent-soft)] text-[var(--accent)] text-[11.5px] font-medium">
                  Факт: {formatDurationRu(dl.focusMinutes || 0)}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => setExpandedId(isExpanded ? null : dl.id)}
              className="w-full text-left flex items-center justify-between gap-2 min-h-[36px]"
            >
              <div className="min-w-0">
                <div
                  className={`text-[15.5px] font-medium ${
                    dl.done ? 'line-through text-[var(--text-tertiary)]' : 'text-[var(--text)]'
                  }`}
                >
                  {dl.title}
                </div>
                {dl.subject && (
                  <div className="text-[13px] text-[var(--text-secondary)] mt-0.5">
                    {dl.subject}
                  </div>
                )}
              </div>
              {isExpanded ? (
                <ChevronUp className="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              ) : (
                <ChevronDown className="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              )}
            </button>

            {subTotal > 0 && (
              <div className="mt-2.5 flex items-center gap-2.5">
                <div className="flex-1 h-[4px] rounded-full bg-[var(--bg-muted)] overflow-hidden">
                  <div
                    style={{ width: `${pct}%` }}
                    className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300"
                  />
                </div>
                <span className="tabular-nums text-[12px] text-[var(--text-secondary)]">
                  {subDone}/{subTotal}
                </span>
              </div>
            )}
          </div>
        </div>

        {isExpanded && (
          <div className="mt-3 pt-3 border-t border-[var(--border)] space-y-1.5">
            {dl.subtasks.length === 0 ? (
              <p className="text-[13px] text-[var(--text-secondary)]">
                Этапов пока нет — добавьте их вручную или примените шаблон.
              </p>
            ) : (
              dl.subtasks.map((st) => (
                <div
                  key={st.id}
                  className="w-full flex items-center justify-between gap-2 py-1 px-1.5 rounded-[10px] hover:bg-[var(--bg-subtle)]/60"
                >
                  <button
                    type="button"
                    onClick={() => onToggleSubtask(dl.id, st.id)}
                    className="flex-1 min-w-0 flex items-center gap-2.5 min-h-[38px] text-left"
                  >
                    <span
                      className={`h-[18px] w-[18px] rounded-[5px] border-[1.5px] flex items-center justify-center shrink-0 ${
                        st.done
                          ? 'bg-[var(--ok)] border-[var(--ok)] text-white'
                          : 'border-[var(--ctrl-border)]'
                      }`}
                    >
                      {st.done && <Check className="w-3 h-3 stroke-[2.5]" />}
                    </span>
                    <span
                      className={`text-[14px] ${
                        st.done
                          ? 'line-through text-[var(--text-tertiary)]'
                          : 'text-[var(--text)]'
                      }`}
                    >
                      {st.title}
                    </span>
                  </button>
                  {!st.done && !dl.done && (
                    <button
                      type="button"
                      onClick={() => onScheduleSubtask(dl.id, st.id)}
                      className="min-h-[36px] px-3 rounded-[9px] bg-[var(--accent-soft)] text-[var(--accent)] text-[12.5px] font-medium shrink-0 active:scale-95 transition-transform"
                    >
                      + В слот
                    </button>
                  )}
                </div>
              ))
            )}
            <div className="pt-1.5 flex items-center justify-between gap-2 flex-wrap">
              {!dl.done ? (
                <button
                  type="button"
                  onClick={() =>
                    onAppendSubtasks(dl.id, STUDIO_DEADLINE_TEMPLATES.preflight.subtasks)
                  }
                  className="min-h-[36px] text-[12.5px] font-medium text-[var(--accent)] px-3 py-1.5 rounded-[9px] bg-[var(--accent-soft)] active:scale-95 transition-transform"
                >
                  + Pre-flight печати
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                onClick={() => onDelete(dl.id)}
                className="min-h-[36px] text-[12.5px] text-[var(--terra)] flex items-center gap-1 px-2.5 py-1 rounded-[9px] active:bg-[var(--terra-soft)]"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Удалить дедлайн
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    onAddDeadline({ title, subject, dueDate, size, subtasksText });
    setTitle('');
    setSubject('');
    setSubtasksText('');
    setAddOpen(false);
  };

  const applyTemplate = (key: StudioTemplateKey) => {
    const tpl = STUDIO_DEADLINE_TEMPLATES[key];
    if (key === 'submission') setSize('L');
    const currentLines = subtasksText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const existing = new Set(currentLines.map((s) => s.toLowerCase()));
    const merged = [...currentLines];
    for (const st of tpl.subtasks) {
      if (!existing.has(st.toLowerCase())) merged.push(st);
    }
    setSubtasksText(merged.join('\n'));
  };

  return (
    <div className="space-y-6 pb-8">
      {/* 1. 14-Day Workload Strip */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] p-4">
        <div className="mb-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[14px] font-medium text-[var(--text)]">
              Нагрузка на 14 дней
            </h2>
            <div className="flex items-center gap-2.5 text-[11px] text-[var(--text-tertiary)] shrink-0 whitespace-nowrap">
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[var(--accent)]" /> норма
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[var(--terra)]" /> перегруз
              </span>
            </div>
          </div>
          <p className="text-[12px] text-[var(--text-tertiary)] mt-1">
            Учитывает пары, слоты задач и вес дедлайнов
          </p>
        </div>

        <div className="grid grid-cols-7 gap-1.5 sm:grid-cols-14">
          {workload.map((day) => {
            const { dow, dayNum } = formatShortDay(day.date);
            const isSelected = day.date === selectedDate;
            const heightPct = Math.min(100, Math.max(10, Math.round((day.totalHours / 10) * 100)));

            return (
              <button
                key={day.date}
                type="button"
                onClick={() => setSelectedDate(day.date)}
                className={`flex flex-col items-center rounded-xl py-2 px-1 transition-colors ${
                  isSelected
                    ? 'bg-[var(--bg-subtle)] ring-1 ring-[var(--border-strong)]'
                    : 'hover:bg-[var(--bg-subtle)]/50'
                }`}
              >
                <span className="text-[10.5px] text-[var(--text-tertiary)]">{dow}</span>
                <span className="text-[12px] font-semibold tabular-nums text-[var(--text)] mb-1.5">
                  {dayNum}
                </span>
                <div className="h-12 w-3 rounded-full bg-[var(--bg-subtle)] flex items-end overflow-hidden p-[1px]">
                  <div
                    style={{ height: `${heightPct}%` }}
                    className={`w-full rounded-full transition-[height] duration-300 ${LEVEL_BAR_COLOR[day.level]}`}
                  />
                </div>
                <span className="mt-1 h-1.5 flex items-center justify-center">
                  {day.dueDeadlines.length > 0 && (
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--terra)]" />
                  )}
                </span>
              </button>
            );
          })}
        </div>

        {selectedDayInfo && (
          <div className="mt-3 pt-2.5 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
            <span className="text-[var(--text)] font-medium">
              {LEVEL_TEXT[selectedDayInfo.level]}
            </span>
            <span className="tabular-nums text-[var(--text-secondary)]">
              Пары: {selectedDayInfo.lessonCount} ({selectedDayInfo.lessonHours} ч)
              {selectedDayInfo.eventCount > 0
                ? ` · Планы: ${selectedDayInfo.eventCount} (${selectedDayInfo.eventHours} ч)`
                : ''}
              {' · '}Задачи/сдачи: ~
              {(selectedDayInfo.taskHours + selectedDayInfo.deadlinePressureHours).toFixed(1)} ч
            </span>
          </div>
        )}
      </section>

      {/* 2. Deadlines List grouped into Просроченные / Ближайшие / Закрытые */}
      <section className="space-y-5">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-[17px] font-semibold text-[var(--text)]">
            Сдачи и курсовые ({overdueDeadlines.length + upcomingDeadlines.length})
          </h2>
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="min-h-[40px] px-3.5 rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] text-[13.5px] font-medium flex items-center gap-1.5 active:scale-95 transition-transform"
          >
            <Plus className="w-4 h-4" strokeWidth={2} />
            Дедлайн
          </button>
        </div>

        {deadlines.length === 0 ? (
          <div className="rounded-[16px] border border-dashed border-[var(--border-strong)] px-4 py-8 text-center">
            <p className="text-[15px] text-[var(--text-secondary)]">Активных дедлайнов нет</p>
            <p className="text-[13px] text-[var(--text-tertiary)] mt-1">
              Добавьте подачу или курсовую, чтобы разбить её на шаги
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {overdueDeadlines.length > 0 && (
              <div className="space-y-2.5">
                <div className="px-1 text-[14px] font-semibold text-[var(--terra)] tabular-nums">
                  Просроченные ({overdueDeadlines.length})
                </div>
                <div className="space-y-2.5">{overdueDeadlines.map(renderDeadlineCard)}</div>
              </div>
            )}

            {upcomingDeadlines.length > 0 && (
              <div className="space-y-2.5">
                <div className="px-1 text-[14px] font-semibold text-[var(--text-secondary)] tabular-nums">
                  Ближайшие ({upcomingDeadlines.length})
                </div>
                <div className="space-y-2.5">{upcomingDeadlines.map(renderDeadlineCard)}</div>
              </div>
            )}

            {overdueDeadlines.length === 0 && upcomingDeadlines.length === 0 && (
              <div className="rounded-[16px] border border-[var(--border)] bg-[var(--bg-elevated)] px-4 py-6 text-center text-[14px] text-[var(--text-secondary)]">
                Все текущие дедлайны закрыты
              </div>
            )}

            {closedDeadlines.length > 0 && (
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => setClosedOpen((v) => !v)}
                  aria-expanded={closedOpen}
                  className="px-1 min-h-[36px] inline-flex items-center gap-1.5 text-[14px] font-medium text-[var(--text-secondary)] hover:text-[var(--text)]"
                >
                  {closedOpen ? (
                    <ChevronUp className="w-4 h-4" strokeWidth={1.75} />
                  ) : (
                    <ChevronDown className="w-4 h-4" strokeWidth={1.75} />
                  )}
                  <span className="tabular-nums">Закрытые ({closedDeadlines.length})</span>
                </button>
                {closedOpen && (
                  <div className="space-y-2.5">{closedDeadlines.map(renderDeadlineCard)}</div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* New Deadline Sheet */}
      <BottomSheet open={addOpen} onClose={() => setAddOpen(false)} title="Новый учебный дедлайн">
        <form onSubmit={handleCreate} className="space-y-3.5">
          <div>
            <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
              Что сдаём
            </label>
            <input
              type="text"
              required
              placeholder="Напр.: Подача фасадов и разреза М 1:100"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                Предмет (опционально)
              </label>
              <input
                type="text"
                placeholder="Арх. проектирование"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                Дата сдачи
              </label>
              <div className="relative">
                <input
                  type="date"
                  required
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] tabular-nums focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
              Объём задачи
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(['S', 'M', 'L'] as DeadlineSize[]).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => setSize(sz)}
                  className={`rounded-xl border p-2.5 text-left transition-colors ${
                    size === sz
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border)] bg-[var(--bg)]'
                  }`}
                >
                  <div className="text-[13px] font-semibold text-[var(--text)]">
                    {SIZE_META[sz].label}
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] mt-0.5 leading-tight">
                    {SIZE_META[sz].hint}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
              <label className="text-[12px] font-medium text-[var(--text-secondary)]">
                Этапы (каждый с новой строки)
              </label>
              <div className="flex items-center gap-1">
                {(['submission', 'model', 'preflight'] as StudioTemplateKey[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => applyTemplate(key)}
                    className="min-h-[36px] px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text)] transition-colors"
                  >
                    + {key === 'submission' ? 'Курсовой' : key === 'model' ? 'Макет' : 'Pre-flight'}
                  </button>
                ))}
              </div>
            </div>
            <textarea
              rows={3}
              placeholder={'Черновой план в AutoCAD\nМодель в SketchUp / Revit\nПодача в Illustrator'}
              value={subtasksText}
              onChange={(e) => setSubtasksText(e.target.value)}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <button
            type="submit"
            className="w-full h-11 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] font-medium flex items-center justify-center gap-2 active:scale-98 transition-transform"
          >
            <Calendar className="w-4 h-4" />
            Сохранить дедлайн
          </button>
        </form>
      </BottomSheet>
    </div>
  );
};
