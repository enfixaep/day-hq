import React, { useState } from 'react';
import {
  ArrowUpRight,
  GraduationCap,
  MapPin,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  User,
  Zap,
} from 'lucide-react';
import {
  AgentLogEntry,
  InboxItem,
  MemoryCategory,
  MemoryFact,
  SyncStatus,
  TaskTag,
} from '../types';

const MEMORY_CATEGORIES: Array<{
  value: MemoryCategory;
  label: string;
  Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}> = [
  { value: 'people', label: 'Люди', Icon: User },
  { value: 'slang', label: 'Сленг и термины', Icon: MessageSquare },
  { value: 'study', label: 'Учёба и профиль', Icon: GraduationCap },
  { value: 'places', label: 'Места', Icon: MapPin },
  { value: 'habits', label: 'Привычки', Icon: Zap },
  { value: 'preferences', label: 'Предпочтения', Icon: SlidersHorizontal },
];

const CAT_MAP = Object.fromEntries(
  MEMORY_CATEGORIES.map((c) => [c.value, c])
) as Record<MemoryCategory, (typeof MEMORY_CATEGORIES)[number]>;

interface InboxSyncViewProps {
  inbox: InboxItem[];
  memory: MemoryFact[];
  agentLogs: AgentLogEntry[];
  syncStatus: SyncStatus;
  lastSyncedAt: string | null;
  syncError: string | null;
  hasCloudConfig: boolean;
  onAddInbox: (text: string, tag?: TaskTag) => void;
  onPromoteToToday: (inboxId: string) => void;
  onRemoveInbox: (inboxId: string) => void;
  onSaveMemory: (payload: {
    id?: string;
    category: MemoryCategory;
    key: string;
    fact: string;
  }) => void;
  onDeleteMemory: (memoryId: string) => void;
  onSyncNow: () => void;
}

function formatTimeShort(iso?: string | null): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '—';
  }
}

export const InboxSyncView: React.FC<InboxSyncViewProps> = ({
  inbox,
  memory,
  agentLogs,
  syncStatus,
  lastSyncedAt,
  syncError,
  hasCloudConfig,
  onAddInbox,
  onPromoteToToday,
  onRemoveInbox,
  onSaveMemory,
  onDeleteMemory,
  onSyncNow,
}) => {
  const [subTab, setSubTab] = useState<'inbox' | 'memory' | 'logs'>('inbox');
  const [quickText, setQuickText] = useState('');

  // Memory editor state
  const [memFormOpen, setMemFormOpen] = useState(false);
  const [editMemId, setEditMemId] = useState<string | null>(null);
  const [memCat, setMemCat] = useState<MemoryCategory>('people');
  const [memKey, setMemKey] = useState('');
  const [memFact, setMemFact] = useState('');

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickText.trim()) return;
    onAddInbox(quickText.trim(), 'Учёба');
    setQuickText('');
  };

  const startNewMemory = () => {
    setEditMemId(null);
    setMemCat('people');
    setMemKey('');
    setMemFact('');
    setMemFormOpen(true);
  };

  const startEditMemory = (m: MemoryFact) => {
    setEditMemId(m.id);
    setMemCat(m.category || 'preferences');
    setMemKey(m.key);
    setMemFact(m.fact);
    setMemFormOpen(true);
  };

  const submitMemory = (e: React.FormEvent) => {
    e.preventDefault();
    if (!memKey.trim() || !memFact.trim()) return;
    onSaveMemory({
      id: editMemId || undefined,
      category: memCat,
      key: memKey,
      fact: memFact,
    });
    setMemFormOpen(false);
    setEditMemId(null);
    setMemKey('');
    setMemFact('');
  };

  return (
    <div className="space-y-5 pb-8">
      {/* Segmented Switcher */}
      <div className="grid grid-cols-3 gap-1 rounded-[12px] bg-[var(--bg-subtle)] p-1">
        <button
          type="button"
          onClick={() => setSubTab('inbox')}
          className={`min-h-[38px] rounded-[9px] text-[13.5px] font-medium transition-colors ${
            subTab === 'inbox'
              ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-card'
              : 'text-[var(--text-secondary)]'
          }`}
        >
          Идеи ({inbox.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('memory')}
          className={`min-h-[38px] rounded-[9px] text-[13.5px] font-medium transition-colors ${
            subTab === 'memory'
              ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-card'
              : 'text-[var(--text-secondary)]'
          }`}
        >
          Память ({memory.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('logs')}
          className={`min-h-[38px] rounded-[9px] text-[13.5px] font-medium transition-colors ${
            subTab === 'logs'
              ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-card'
              : 'text-[var(--text-secondary)]'
          }`}
        >
          Журнал
        </button>
      </div>

      {syncError && (
        <div className="rounded-xl bg-[var(--terra-soft)] px-4 py-2.5 text-[12.5px] text-[var(--terra)] flex items-center justify-between gap-2">
          <span>{syncError}</span>
          {hasCloudConfig && (
            <button
              type="button"
              onClick={onSyncNow}
              className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] text-[var(--text)] text-[12px] font-medium shrink-0"
            >
              Повторить
            </button>
          )}
        </div>
      )}

      {/* SUBTAB 1: INBOX */}
      {subTab === 'inbox' && (
        <section className="space-y-4">
          <form onSubmit={handleAdd} className="hidden lg:flex gap-2">
            <input
              type="text"
              placeholder="Быстрая идея или заметка..."
              value={quickText}
              onChange={(e) => setQuickText(e.target.value)}
              className="flex-1 rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] px-4 py-3 text-[var(--text)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              disabled={!quickText.trim()}
              aria-label="Добавить во входящие"
              className="h-12 w-12 shrink-0 rounded-[14px] bg-[var(--accent)] text-[var(--accent-ink)] flex items-center justify-center disabled:opacity-35 active:scale-95 transition-transform"
            >
              <Plus className="w-5 h-5" strokeWidth={2} />
            </button>
          </form>

          {inbox.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[var(--border-strong)] px-4 py-8 text-center">
              <p className="text-[14px] font-medium text-[var(--text-secondary)]">Входящие чисты</p>
              <p className="text-[12.5px] text-[var(--text-tertiary)] mt-1">
                Идеи с префиксом «? » из Telegram и отложенные заметки появятся здесь
              </p>
            </div>
          ) : (
            <div className="rounded-[16px] border border-[var(--border)] bg-[var(--bg-elevated)] divide-y divide-[var(--border)]">
              {inbox.map((item) => (
                <div
                  key={item.id}
                  className="px-4 py-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-[15px] text-[var(--text)] leading-snug break-words">{item.text}</div>
                    <div className="flex items-center gap-2 mt-0.5 text-[12.5px] text-[var(--text-secondary)]">
                      {item.tag && <span>{item.tag}</span>}
                      {item.source === 'shortcut' && <span>· Telegram</span>}
                      {item.source === 'agent' && <span>· Облако</span>}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onPromoteToToday(item.id)}
                      className="min-h-[40px] px-3 rounded-[10px] bg-[var(--accent-soft)] text-[var(--accent)] text-[13px] font-medium flex items-center gap-1 active:scale-95 transition-transform"
                    >
                      <span>В план</span>
                      <ArrowUpRight className="w-4 h-4" strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveInbox(item.id)}
                      aria-label="Удалить"
                      className="h-10 w-10 rounded-[10px] flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--terra)] active:bg-[var(--bg-subtle)] transition-colors"
                    >
                      <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* SUBTAB 2: BOT MEMORY */}
      {subTab === 'memory' && (
        <section className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <span className="font-mono-num text-[12.5px] text-[var(--text-secondary)]">
              Сохранено {memory.length} из 250 фактов
            </span>
            <button
              type="button"
              onClick={memFormOpen ? () => setMemFormOpen(false) : startNewMemory}
              className="min-h-[40px] px-3 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[12.5px] font-medium text-[var(--text)] flex items-center gap-1.5 active:scale-95 transition-transform"
            >
              <Plus className="w-4 h-4" strokeWidth={1.75} />
              <span>{memFormOpen ? 'Закрыть' : 'Добавить факт'}</span>
            </button>
          </div>

          {memFormOpen && (
            <form
              onSubmit={submitMemory}
              className="rounded-2xl border border-[var(--accent)]/40 bg-[var(--bg-elevated)] p-4 space-y-3"
            >
              <div className="text-[13px] font-medium text-[var(--text)]">
                {editMemId ? 'Редактировать факт' : 'Новый факт для бота'}
              </div>

              <div className="flex flex-wrap gap-1.5">
                {MEMORY_CATEGORIES.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => setMemCat(c.value)}
                    className={`min-h-[36px] px-2.5 py-1 rounded-lg text-[12px] font-medium flex items-center gap-1.5 transition-colors ${
                      memCat === c.value
                        ? 'bg-[var(--accent)] text-white'
                        : 'bg-[var(--bg)] border border-[var(--border)] text-[var(--text-secondary)]'
                    }`}
                  >
                    <c.Icon className="w-3.5 h-3.5" strokeWidth={1.75} />
                    <span>{c.label}</span>
                  </button>
                ))}
              </div>

              <input
                type="text"
                required
                placeholder="Имя, слово или тема (напр.: Арина / Рубежка)"
                value={memKey}
                onChange={(e) => setMemKey(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />

              <textarea
                rows={2}
                required
                placeholder="Что бот должен помнить"
                value={memFact}
                onChange={(e) => setMemFact(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setMemFormOpen(false)}
                  className="h-10 px-3 rounded-xl text-[13px] text-[var(--text-secondary)]"
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  className="h-10 px-4 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] text-[13px] font-medium"
                >
                  Сохранить
                </button>
              </div>
            </form>
          )}

          {memory.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[var(--border-strong)] px-4 py-8 text-center">
              <p className="text-[14px] text-[var(--text-secondary)]">
                Память пока пуста — добавьте факт или скажите боту «Запомни: ...»
              </p>
            </div>
          ) : (
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] divide-y divide-[var(--border)]">
              {memory.map((m) => {
                const cat = CAT_MAP[m.category] || CAT_MAP.preferences;
                const CatIcon = cat.Icon;
                return (
                  <div
                    key={m.id}
                    className="px-4 py-3 flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[14px] font-medium text-[var(--text)]">{m.key}</span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[11px] text-[var(--text-secondary)]">
                          <CatIcon className="w-3 h-3" strokeWidth={1.75} />
                          {cat.label}
                        </span>
                      </div>
                      <p className="text-[13px] text-[var(--text-secondary)] mt-1 leading-snug">
                        {m.fact}
                      </p>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => startEditMemory(m)}
                        aria-label="Редактировать"
                        className="h-11 w-11 sm:h-9 sm:w-9 rounded-xl flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text)] active:bg-[var(--bg-subtle)] transition-colors"
                      >
                        <Pencil className="w-4 h-4" strokeWidth={1.75} />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteMemory(m.id)}
                        aria-label="Удалить"
                        className="h-11 w-11 sm:h-9 sm:w-9 rounded-xl flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--terra)] active:bg-[var(--terra-soft)] transition-colors"
                      >
                        <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* SUBTAB 3: AGENT LOGS */}
      {subTab === 'logs' && (
        <section className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <span className="font-mono-num text-[12px] text-[var(--text-tertiary)]">
              {hasCloudConfig ? `Синхронизировано: ${formatTimeShort(lastSyncedAt)}` : 'Локальный режим'}
            </span>
            {hasCloudConfig && (
              <button
                type="button"
                onClick={onSyncNow}
                className="min-h-[36px] px-3 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] text-[12px] font-medium text-[var(--text-secondary)] flex items-center gap-1.5"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`}
                  strokeWidth={1.75}
                />
                Обновить
              </button>
            )}
          </div>

          <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] divide-y divide-[var(--border)]">
            {agentLogs.length === 0 ? (
              <div className="p-4 text-[13px] text-[var(--text-tertiary)]">
                Записей пока нет. Разборы бота и синхронизации календаря появятся здесь.
              </div>
            ) : (
              agentLogs.slice(0, 12).map((log) => (
                <div key={log.id} className="px-4 py-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[13.5px] font-medium text-[var(--text)]">
                      {log.summary}
                    </span>
                    <span className="font-mono-num text-[11px] text-[var(--text-tertiary)] shrink-0">
                      {formatTimeShort(log.timestamp)}
                    </span>
                  </div>
                  {log.details && (
                    <p className="text-[12.5px] text-[var(--text-secondary)] mt-1 leading-relaxed">
                      {log.details}
                    </p>
                  )}
                </div>
              ))
            )}
          </div>
        </section>
      )}
    </div>
  );
};
