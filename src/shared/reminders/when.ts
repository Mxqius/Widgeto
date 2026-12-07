/**
 * Reading a time out of a quick-capture line: "call mom in 20m",
 * "at 17:30 stand-up", "۲۰ دقیقه دیگه زنگ بزن", "فردا ساعت ۹ دندانپزشک".
 *
 * The time has to sit at the start or the end of the line, so "meet in the
 * lobby" or "at home" in the middle of a note never turns into a reminder.
 * Whatever is left over is what the reminder says.
 */

export interface When {
  /** what to be reminded of, without the time */
  text: string;
  /** when, in ms since the epoch */
  at: number;
}

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Persian and Arabic digits as ASCII, one character for one, so positions still line up. */
function asciiDigits(s: string): string {
  return s.replace(/[۰-۹٠-٩]/g, (d) => String((d.charCodeAt(0) - (d >= "۰" ? 0x06f0 : 0x0660)) % 10));
}

type Rule = {
  /** the phrase, with its own groups; matched without regard to case */
  re: string;
  at: (m: RegExpMatchArray, now: Date) => number | null;
};

const unitMs = (u: string): number => {
  const x = u.toLowerCase();
  if (x.startsWith("s") || x === "ثانیه") return 1000;
  if (x.startsWith("h") || x === "ساعت") return HOUR;
  return MIN;
};

const LATER_FA = "(?:دیگه|دیگر|بعد)";

/** The next time the clock reads h:m; tomorrow's when today's has gone. */
function nextAt(now: Date, h: number, m: number, dayOffset = 0): number {
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  d.setDate(d.getDate() + dayOffset);
  if (dayOffset === 0 && d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/**
 * A clock time with no am or pm: "at 9" at two in the afternoon means nine
 * tonight, not tomorrow morning; "at 17:30" is plainly 24-hour.
 */
function clockAt(now: Date, h: number, m: number, meridiem: "am" | "pm" | null, tomorrow: boolean): number | null {
  if (m > 59 || h > 23) return null;
  if (meridiem) {
    if (h < 1 || h > 12) return null;
    const h24 = (h % 12) + (meridiem === "pm" ? 12 : 0);
    return nextAt(now, h24, m, tomorrow ? 1 : 0);
  }
  if (tomorrow || h === 0 || h >= 13) return nextAt(now, h, m, tomorrow ? 1 : 0);
  // 1–12: whichever of morning and evening comes next
  const a = nextAt(now, h, m);
  const b = h === 12 ? a : nextAt(now, h + 12, m);
  return Math.min(a, b);
}

const FA_AM = "صبح";
const FA_PM = "(?:عصر|بعدازظهر|بعد از ظهر|شب)";

const RULES: Rule[] = [
  // in 20m · in 2 hours · in 90 sec · in 1.5h
  {
    re: "in\\s+(\\d+(?:\\.\\d+)?)\\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)",
    at: (m, now) => now.getTime() + Math.round(parseFloat(m[1]) * unitMs(m[2])),
  },
  // in an hour · in a minute · in half an hour
  {
    re: "in\\s+(an?|one|half\\s+an)\\s+(hour|minute)",
    at: (m, now) => now.getTime() + (m[1].startsWith("half") ? 0.5 : 1) * unitMs(m[2]),
  },
  // tomorrow at 9 · at 5pm · at 17:30 · at 9:15 am tomorrow
  {
    re: "(tomorrow\\s+)?at\\s+(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?(\\s+tomorrow)?",
    at: (m, now) =>
      clockAt(now, +m[2], m[3] ? +m[3] : 0, (m[4]?.toLowerCase() as "am" | "pm") ?? null, !!(m[1] || m[5])),
  },
  // ۲۰ دقیقه دیگه · ۲ ساعت بعد · ۳۰ ثانیه دیگر
  {
    re: `(\\d+(?:\\.\\d+)?)\\s*(ثانیه|دقیقه|ساعت)\\s*${LATER_FA}`,
    at: (m, now) => now.getTime() + Math.round(parseFloat(m[1]) * unitMs(m[2])),
  },
  // نیم ساعت دیگه · یک ساعت دیگه · یه ربع دیگه
  {
    re: `(نیم\\s*ساعت|یک\\s*ساعت|یه\\s*ساعت|یه\\s*ربع|یک\\s*ربع)\\s*${LATER_FA}`,
    at: (m, now) => now.getTime() + (m[1].startsWith("نیم") ? 30 * MIN : m[1].includes("ربع") ? 15 * MIN : HOUR),
  },
  // فردا ساعت ۹ · ساعت ۱۷:۳۰ · ساعت ۵ عصر · ساعت ۸ صبح فردا
  {
    re: `(فردا\\s+)?ساعت\\s*(\\d{1,2})(?:[:٫.](\\d{2}))?(?:\\s*(${FA_AM}|${FA_PM}))?(\\s+فردا)?`,
    at: (m, now) =>
      clockAt(now, +m[2], m[3] ? +m[3] : 0, m[4] ? (m[4] === FA_AM ? "am" : "pm") : null, !!(m[1] || m[5])),
  },
];

/** Trimmed of the space and punctuation left where the time was cut out. */
const tidy = (s: string) => s.replace(/^[\s,،:;\-–—]+|[\s,،:;\-–—]+$/g, "").trim();

/** The time in `line`, and the rest of it; null when it has none. */
export function parseWhen(line: string, now: Date = new Date()): When | null {
  const original = line.trim();
  const plain = asciiDigits(original);
  for (const rule of RULES) {
    const start = new RegExp(`^${rule.re}(?=[\\s,،:]|$)`, "i").exec(plain);
    // the end form's leading boundary is not a group, so both share group numbers
    const end = start ? null : new RegExp(`(?:^|[\\s,،])${rule.re}$`, "i").exec(plain);
    const m = start ?? end;
    if (!m) continue;
    const at = rule.at(m, now);
    if (at === null || !(at > now.getTime())) continue;
    const rest = start ? original.slice(m[0].length) : original.slice(0, m.index);
    return { text: tidy(rest), at };
  }
  return null;
}
