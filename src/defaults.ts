import { HabitConfig, HQState } from './types';
import { todayISO } from './lib/dates';

export const DEFAULT_HABITS: HabitConfig[] = [
  {
    id: 'habit-sleep',
    title: 'Сон вовремя',
    subtitle: 'Лёг до 00:30 / выспался',
    frequency: 'daily',
    targetPerWeek: 7,
    hidden: false,
    order: 0,
  },
  {
    id: 'habit-gym',
    title: 'Зал / спорт',
    subtitle: 'Гибкая цель — 3 тренировки в неделю',
    frequency: 'weekly',
    targetPerWeek: 3,
    hidden: false,
    order: 1,
  },
  {
    id: 'habit-arch',
    title: '20 мин на проект / портфолио',
    subtitle: 'Скетч, 3D, AutoCAD или насмотренность',
    frequency: 'daily',
    targetPerWeek: 7,
    hidden: false,
    order: 2,
  },
  {
    id: 'habit-body',
    title: 'Вода / разминка для спины',
    subtitle: 'Забота о себе за ПК и чертежами',
    frequency: 'daily',
    targetPerWeek: 7,
    hidden: false,
    order: 3,
  },
  {
    id: 'habit-focus',
    title: '1 фокус-слот без телефона',
    subtitle: 'Отмечается сам после фокус-таймера',
    frequency: 'daily',
    targetPerWeek: 7,
    hidden: false,
    autoOnFocusComplete: true,
    order: 4,
  },
];

export function createInitialState(): HQState {
  const today = todayISO();
  const now = new Date().toISOString();

  return {
    version: 2,
    revision: 1,
    isDemo: true,
    updatedAt: now,
    icsUrl: '',
    inbox: [],
    tasks: [
      {
        id: 'tsk-welcome-1',
        title: 'Проверить планы этажей и сетку осей в AutoCAD / Revit',
        tag: 'Учёба',
        date: today,
        startTime: '16:00',
        endTime: '17:00',
        done: false,
        notes: 'Открой задачу тапом, чтобы запустить фокус-таймер на 25 или 45 минут.',
        subtasks: [
          { id: 'sub-1', title: 'Проверить привязки несущих стен', done: false },
          { id: 'sub-2', title: 'Экспортировать черновой лист для проверки пропорций', done: false },
        ],
        createdAt: now,
      },
    ],
    deadlines: [
      {
        id: 'ddl-welcome-1',
        title: 'Подача курсового проекта (планы + разрезы + визуализация)',
        subject: 'Архитектурное проектирование',
        dueDate: addDaysSimple(today, 9),
        size: 'L',
        done: false,
        subtasks: [
          { id: 'dsub-1', title: 'Утвердить планировочную схему и пропорции фасада', done: true },
          { id: 'dsub-2', title: 'Вычертить чистовые планы и разрез в AutoCAD', done: false },
          { id: 'dsub-3', title: 'Собрать 3D-модель и настроить дневной/вечерний свет', done: false },
          { id: 'dsub-4', title: 'Верстка планшета в Illustrator', done: false },
        ],
        createdAt: now,
      },
    ],
    habits: DEFAULT_HABITS,
    habitLogs: {},
    lessonsCache: [],
    agentLogs: [
      {
        id: 'alog-init',
        timestamp: now,
        summary: 'Инициализирован «Штаб дня»',
        details: 'Настроены 5 стартовых привычек архитектора и базовый шаблон состояния.',
      },
    ],
  };
}

function addDaysSimple(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}
