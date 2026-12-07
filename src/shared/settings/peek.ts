/**
 * The 12- or 24-hour clock as the manager last saved it, for windows that get
 * no config pushed to them (quick capture). `undefined` lets the language
 * decide, as before the manager ever saved anything.
 *
 * Read-only, and from the same store the manager persists, so there is
 * nothing to keep in step; the key and shape are zustand's persist format.
 */
const STORE_KEY = "widgeto.v3";

export function storedClock24h(): boolean | undefined {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const v = raw ? (JSON.parse(raw) as { state?: { settings?: { clock24h?: unknown } } }).state?.settings?.clock24h : undefined;
    return typeof v === "boolean" ? v : undefined;
  } catch {
    return undefined;
  }
}
