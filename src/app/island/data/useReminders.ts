import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@/shared/lib/env";
import {
  INBOX_EVT, REMINDERS_KEY, markTaskDone, readReminders, readTasks, writeReminders, type Reminder,
} from "@/shared/widgets/inbox";

/** Past this, a reminder that comes due is "missed", not "now": the PC was asleep or Widgeto closed. */
const LATE_MS = 2 * 60_000;

/**
 * Reminders set from quick capture, kept in the localStorage every window
 * shares. The island is the one that keeps time for them: it is always
 * running and on screen, so its clock is never slowed the way a hidden
 * window's is. A reminder that came due while the app was closed fires the
 * next time the island comes up, marked as missed.
 */
export function useReminders(now: number, onDue: (r: Reminder, late: boolean) => void) {
  const [list, setList] = useState<Reminder[]>(readReminders);
  const reload = useCallback(() => setList(readReminders()), []);

  // capture writes the list from its own window
  useEffect(() => {
    const on = (e: StorageEvent) => {
      if (e.key === REMINDERS_KEY) reload();
    };
    window.addEventListener("storage", on);
    return () => window.removeEventListener("storage", on);
  }, [reload]);

  const dueRef = useRef(onDue);
  dueRef.current = onDue;

  useEffect(() => {
    if (!list.some((r) => r.at <= now)) return;
    // read again rather than trusting `list`: one may have been added since
    const all = readReminders();
    const due = all.filter((r) => r.at <= now);
    const rest = all.filter((r) => r.at > now);
    writeReminders(rest);
    setList(rest);
    const tasks = readTasks();
    for (const r of due) {
      // a task ticked off (or deleted) before it was due needs no reminding
      if (r.taskId) {
        const task = tasks.find((x) => x.id === r.taskId);
        if (!task || task.done) continue;
      }
      dueRef.current(r, now - r.at > LATE_MS);
    }
  }, [now, list]);

  const cancel = useCallback((id: string) => {
    const rest = readReminders().filter((r) => r.id !== id);
    writeReminders(rest);
    setList(rest);
  }, []);

  const snooze = useCallback((r: Reminder, minutes: number) => {
    writeReminders([...readReminders().filter((x) => x.id !== r.id), { ...r, at: Date.now() + minutes * 60_000 }]);
    setList(readReminders());
  }, []);

  /** A task's reminder: tick the task off, and tell the Tasks widget. */
  const complete = useCallback(async (r: Reminder) => {
    if (!r.taskId) return;
    markTaskDone(r.taskId);
    if (isTauri()) {
      const { emit } = await import("@tauri-apps/api/event");
      await emit(INBOX_EVT.tasks, null);
    }
  }, []);

  return { list, reload, cancel, snooze, complete };
}

export type Reminders = ReturnType<typeof useReminders>;
