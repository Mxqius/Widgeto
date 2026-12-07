/**
 * Checks the quick-capture time reader against fixed lines, at a fixed "now"
 * of 14:00. Run with `npm run test:when`; exits non-zero on a failure.
 */
import { parseWhen } from "../src/shared/reminders/when.ts";
const now = new Date(2026, 11, 7, 14, 0, 0);
const fmt = (ms: number) => { const d = new Date(ms); return `${d.getDate()===7?"today":"tmrw"} ${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}:${String(d.getSeconds()).padStart(2,"0")}`; };
const cases: [string, string | null, string?][] = [
  ["call mom in 20m", "call mom", "today 14:20:00"],
  ["in 2 hours stretch", "stretch", "today 16:00:00"],
  ["in 90 sec tea", "tea", "today 14:01:30"],
  ["in 1.5h leave", "leave", "today 15:30:00"],
  ["in 20 minutes, check oven", "check oven", "today 14:20:00"],
  ["in half an hour pizza", "pizza", "today 14:30:00"],
  ["in an hour", "", "today 15:00:00"],
  ["at 17:30 stand-up", "stand-up", "today 17:30:00"],
  ["stand-up at 9", "stand-up", "today 21:00:00"],
  ["dentist tomorrow at 9", "dentist", "tmrw 09:00:00"],
  ["at 9:15 am tomorrow gym", "gym", "tmrw 09:15:00"],
  ["at 5pm call", "call", "today 17:00:00"],
  ["at 10am standup", "standup", "tmrw 10:00:00"],
  ["at 13:00 lunch", "lunch", "tmrw 13:00:00"],
  ["۲۰ دقیقه دیگه زنگ بزن", "زنگ بزن", "today 14:20:00"],
  ["زنگ بزن ۲ ساعت بعد", "زنگ بزن", "today 16:00:00"],
  ["نیم ساعت دیگه چای", "چای", "today 14:30:00"],
  ["یه ربع دیگه برو", "برو", "today 14:15:00"],
  ["فردا ساعت ۹ دندانپزشک", "دندانپزشک", "tmrw 09:00:00"],
  ["جلسه ساعت ۱۷:۳۰", "جلسه", "today 17:30:00"],
  ["ساعت ۵ عصر ورزش", "ورزش", "today 17:00:00"],
  ["ساعت ۸ صبح نان", "نان", "tmrw 08:00:00"],
  // not reminders
  ["meet in the lobby", null],
  ["at home tonight", null],
  ["buy milk", null],
  ["at 25:00 nope", null],
  ["I was in 2 meetings today", null],
];
let bad = 0;
for (const [line, text, when] of cases) {
  const r = parseWhen(line, now);
  const got = r ? `${JSON.stringify(r.text)} @ ${fmt(r.at)}` : "null";
  const want = text === null ? "null" : `${JSON.stringify(text)} @ ${when}`;
  const ok = got === want;
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${line}  ->  ${got}${ok ? "" : "   (want " + want + ")"}`);
}
console.log(bad ? `${bad} failed` : "all passed");
if (bad) process.exit(1);
