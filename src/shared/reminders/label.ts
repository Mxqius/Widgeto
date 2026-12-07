import { fmtDate } from "@/shared/i18n/format";

/**
 * When a reminder fires, as short as it can be said: "17:30" today, "Tue 09:00"
 * on another day. Follows the app's language for digits and day names.
 */
export function whenLabel(at: number, h24?: boolean, now: Date = new Date()): string {
  const d = new Date(at);
  const time: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit", ...(h24 === undefined ? {} : { hour12: !h24 }) };
  return d.toDateString() === now.toDateString() ? fmtDate(d, time) : fmtDate(d, { weekday: "short", ...time });
}
