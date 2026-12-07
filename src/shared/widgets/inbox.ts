import { uid } from "@/shared/lib/math";

/**
 * Where quick capture drops things: the Notes text and the Tasks list, kept in
 * the localStorage every window shares.
 *
 * Capture writes here itself rather than asking the widget to, so a line is
 * kept even when that widget is not on the desktop. When it is, the event
 * tells it to read the new value back (and the island to say so).
 */
export const NOTES_KEY = "widgeto.notes.notes";
export const TASKS_KEY = "widgeto.tasks.tasks";
export const REMINDERS_KEY = "widgeto.reminders";

export const INBOX_EVT = {
  note: "notes:append",
  task: "tasks:append",
  /** a reminder was set (payload: the Reminder) */
  remind: "reminders:added",
  /** the task list changed somewhere other than the Tasks widget: re-read it */
  tasks: "tasks:changed",
} as const;

export interface Task {
  id: string;
  text: string;
  done: boolean;
  /** when it is due, in ms since the epoch; the island reminds then */
  due?: number;
}

/** Something to be reminded of, set from quick capture. */
export interface Reminder {
  id: string;
  text: string;
  /** when, in ms since the epoch */
  at: number;
  /** the task it belongs to, when it was captured as one: done, it stays quiet */
  taskId?: string;
}

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* quota or private storage: nothing more to do */
  }
}

export function appendNote(line: string) {
  const prev = read<string>(NOTES_KEY);
  write(NOTES_KEY, prev ? `${prev}\n${line}` : line);
}

/** Adds a task, due at `due` if given; returns its id. */
export function appendTask(text: string, due?: number): string {
  const prev = read<Task[]>(TASKS_KEY);
  const task: Task = due ? { id: uid(), text, done: false, due } : { id: uid(), text, done: false };
  write(TASKS_KEY, [...(Array.isArray(prev) ? prev : []), task]);
  return task.id;
}

export function readTasks(): Task[] {
  const list = read<Task[]>(TASKS_KEY);
  return Array.isArray(list) ? list : [];
}

/** Ticks a task off from outside the widget; the caller sends `INBOX_EVT.tasks`. */
export function markTaskDone(id: string) {
  write(TASKS_KEY, readTasks().map((x) => (x.id === id ? { ...x, done: true } : x)));
}

/** Every reminder still to come, soonest first. */
export function readReminders(): Reminder[] {
  const list = read<Reminder[]>(REMINDERS_KEY);
  return Array.isArray(list) ? list.filter((r) => r && typeof r.at === "number").sort((a, b) => a.at - b.at) : [];
}

export function writeReminders(list: Reminder[]) {
  write(REMINDERS_KEY, [...list].sort((a, b) => a.at - b.at));
}

export function addReminder(text: string, at: number, taskId?: string): Reminder {
  const r: Reminder = taskId ? { id: uid(), text, at, taskId } : { id: uid(), text, at };
  writeReminders([...readReminders(), r]);
  return r;
}

/**
 * The Focus Timer widget finished a session (payload: "focus" | "short" |
 * "long"), so the island can chime and say so as it does for its own timer.
 */
export const FOCUS_DONE_EVT = "focus:done";
