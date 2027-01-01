export type TaskTag = 'Учёба' | 'Быт' | 'Зал' | 'Личное';

export type DeadlineSize = 'S' | 'M' | 'L';

export type ThemeMode = 'system' | 'light' | 'dark';

export type CalendarSource = 'icloud' | 'gcal' | 'manual';

export type MemoryCategory =
  | 'people'
  | 'slang'
  | 'study'
  | 'places'
  | 'habits'
  | 'preferences';

export interface MemoryFact {
  id: string;
  category: MemoryCategory;
  key: string;
  fact: string;
  updatedAt: string;
}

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
  updatedAt?: string;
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
  /** 1-3 daily top focus priorities */
  starred?: boolean;
  /** Logged real focus minutes from Focus Timer */
  focusMinutes?: number;
  /** Optional recurring routine ID */
  routineId?: string;
  notes?: string;
  subtasks: Subtask[];
  deadlineId?: string;
  gcalEventId?: string;
  icloudUid?: string;
  icloudSyncStatus?: 'saved_local' | 'saved_hq' | 'pending_icloud' | 'in_calendar' | 'failed_icloud';
  createdAt: string;
  updatedAt?: string;
  fieldUpdatedAt?: Record<string, string>;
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
  /** Accumulated real focus minutes from linked tasks */
  focusMinutes?: number;
  notes?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface RoutineRule {
  id: string;
  title: string;
  tag: TaskTag;
  /** 0=Sun .. 6=Sat (matches Date.getDay()) */
  daysOfWeek: number[];
  startTime: string;
  endTime: string;
  enabled: boolean;
  updatedAt?: string;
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
  updatedAt?: string;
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
  sourceUid?: string;
  isContinuation?: boolean;
  updatedAt?: string;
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
  calendarUrlsUpdatedAt?: string;
  icsUrlUpdatedAt?: string;
  extraIcsUrlUpdatedAt?: string;
  inbox: InboxItem[];
  tasks: ScheduledTask[];
  deadlines: DeadlineItem[];
  habits: HabitConfig[];
  /** Map of YYYY-MM-DD -> array of completed habit IDs */
  habitLogs: Record<string, string[]>;
  /** Per-day timestamps for conflict-free multi-device habit merging */
  habitLogsUpdatedAt?: Record<string, string>;
  /** Cached 16-day parsed events from iCloud .ics + Google Calendar */
  lessonsCache: LessonBlock[];
  /** External Google Calendar events synced by Antigravity */
  gcalEventsCache?: LessonBlock[];
  /** Fixed schedule events added directly inside the PWA or Telegram */
  customEvents?: LessonBlock[];
  /** Persistent long-term personal memory shared with @enfix_dayhq_bot (up to 250 facts) */
  memory?: MemoryFact[];
  /** Recurring routine rules materialized daily */
  routines?: RoutineRule[];
  /** Rolling tombstone IDs (last 300) preventing stale-device resurrections */
  deletedIds?: string[];
  deletedEpochs?: Record<string, number>;
  /** Minimum server revision still covered by tombstones */
  minSupportedRevision?: number;
  /** True only for untouched starter/demo state */
  isDemo?: boolean;
  /** Server-managed CalDAV pending queue */
  icloudPending?: Array<Record<string, unknown>>;
  /** Server-managed CalDAV dead-letter queue for manual retry */
  icloudDeadLetter?: Array<{
    uid: string;
    title?: string;
    lastError?: string;
    errorKind?: string;
    needsIntervention?: boolean;
    attempts?: number;
  }>;
  lessonsUpdatedAt?: string;
  agentLogs: AgentLogEntry[];
}

export interface CloudSettings {
  endpointUrl: string;
  secretKey: string;
  theme: ThemeMode;
}

export type SyncStatus = 'local' | 'syncing' | 'synced' | 'offline' | 'error';

export interface CloudHealthReport {
  ok: boolean;
  version?: number;
  reminderLeadMins?: number;
  serverTime?: string;
  timezone?: string;
  revision?: number;
  pendingIcloudCount?: number;
  deadLetterIcloudCount?: number;
  triggers?: Array<{ handler: string; source: string; eventType: string }>;
  integrations?: { telegram: boolean; icloud: boolean; gemini: boolean };
  error?: string;
}
