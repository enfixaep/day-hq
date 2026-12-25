export type TaskTag = 'Учёба' | 'Быт' | 'Зал' | 'Личное';

export type DeadlineSize = 'S' | 'M' | 'L';

export type ThemeMode = 'system' | 'light' | 'dark';

export type CalendarSource = 'icloud' | 'gcal' | 'manual';

export interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

export interface InboxItem {
  id: string;
  text: string;
  tag?: TaskTag;
  createdAt: string;
  source?: 'pwa' | 'shortcut' | 'agent';
}

export interface ScheduledTask {
  id: string;
  title: string;
  tag: TaskTag;
  /** YYYY-MM-DD in local time */
  date: string;
  /** HH:MM (optional if placed on Today without an exact slot yet) */
  startTime?: string;
  /** HH:MM */
  endTime?: string;
  done: boolean;
  doneAt?: string;
  notes?: string;
  subtasks: Subtask[];
  deadlineId?: string;
  gcalEventId?: string;
  icloudUid?: string;
  createdAt: string;
}

export interface DeadlineItem {
  id: string;
  title: string;
  subject?: string;
  /** YYYY-MM-DD */
  dueDate: string;
  size: DeadlineSize;
  subtasks: Subtask[];
  done: boolean;
  notes?: string;
  createdAt: string;
}

export type HabitFrequency = 'daily' | 'weekly';

export interface HabitConfig {
  id: string;
  title: string;
  subtitle?: string;
  frequency: HabitFrequency;
  /** 7 for daily, 1..7 for weekly (e.g., 3 for gym) */
  targetPerWeek: number;
  hidden: boolean;
  /** Auto-check when built-in focus timer finishes */
  autoOnFocusComplete?: boolean;
  order: number;
}

export interface LessonBlock {
  id: string;
  title: string;
  location?: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM */
  startTime: string;
  /** HH:MM */
  endTime: string;
  source?: CalendarSource;
  gcalEventId?: string;
  icloudUid?: string;
}

export interface AgentLogEntry {
  id: string;
  timestamp: string;
  summary: string;
  details?: string;
}

export interface HQState {
  version: number;
  revision: number;
  updatedAt: string;
  icsUrl?: string;
  /** Optional second .ics feed (e.g. Google Calendar private iCal link or second iCloud calendar) */
  extraIcsUrl?: string;
  inbox: InboxItem[];
  tasks: ScheduledTask[];
  deadlines: DeadlineItem[];
  habits: HabitConfig[];
  /** Map of YYYY-MM-DD -> array of completed habit IDs */
  habitLogs: Record<string, string[]>;
  /** Cached 16-day parsed events from iCloud .ics + Google Calendar */
  lessonsCache: LessonBlock[];
  /** External Google Calendar events synced by Antigravity */
  gcalEventsCache?: LessonBlock[];
  /** Fixed schedule events added directly inside the PWA Schedule tab */
  customEvents?: LessonBlock[];
  lessonsUpdatedAt?: string;
  agentLogs: AgentLogEntry[];
}

export interface CloudSettings {
  endpointUrl: string;
  secretKey: string;
  theme: ThemeMode;
}

export type SyncStatus = 'local' | 'syncing' | 'synced' | 'offline' | 'error';

export interface PendingMutation {
  id: string;
  timestamp: string;
  description: string;
}
