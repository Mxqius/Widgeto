import { Flag, Pause, Play, RotateCcw, X } from "lucide-react";
import { MAX_TIMERS, leftOf, type Timers } from "../data/useTimers";
import { mmss } from "../lib/format";
import { digits, useT } from "../i18n";
import { Ring } from "./parts";

/** One click each: the lengths people actually set. */
const PRESETS = [1, 3, 5, 10, 15, 30, 60];

/** "5 min", "1 h", "1 h 30 min", "45 s". */
export function useDuration() {
  const t = useT();
  return (seconds: number) => {
    if (seconds < 60) return t("{n} s", { n: digits(seconds) });
    const h = Math.floor(seconds / 3600);
    const m = Math.round((seconds % 3600) / 60);
    if (!h) return t("{n} min", { n: digits(m) });
    return m ? t("{h} h {m} min", { h: digits(h), m: digits(m) }) : t("{n} h", { n: digits(h) });
  };
}

/** Several countdowns at once: a row of lengths to start one, and the ones going. */
export function TimersView({ timers, now }: { timers: Timers; now: number }) {
  const t = useT();
  const duration = useDuration();
  const full = timers.timers.length >= MAX_TIMERS;
  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex flex-wrap gap-1.5">
        {PRESETS.map((m) => (
          <button
            key={m}
            type="button"
            disabled={full}
            onClick={() => timers.add(m)}
            title={t("Start a {length} timer", { length: duration(m * 60) })}
            className="island-chip island-chip-sm disabled:opacity-30"
          >
            {m < 60 ? t("{n}m", { n: digits(m) }) : t("{n}h", { n: digits(m / 60) })}
          </button>
        ))}
      </div>
      {timers.timers.length === 0 ? (
        <div className="grid flex-1 place-items-center text-[11.5px] font-semibold text-white/40">
          {t("Pick a length to start a timer")}
        </div>
      ) : (
        <ul className="island-ask-scroll -me-1 min-h-0 flex-1 space-y-1 overflow-y-auto pe-1">
          {timers.timers.map((c) => {
            const left = leftOf(c, now);
            const running = c.endAt !== null;
            return (
              <li key={c.id} className="flex items-center gap-2.5 rounded-xl bg-white/5 py-1 ps-1.5 pe-1">
                <Ring value={c.total ? 1 - left / c.total : 0} size={20} stroke={2.5} />
                <span className="text-[11.5px] font-semibold text-white/55">{duration(c.total)}</span>
                <span
                  className="ms-auto text-[13px] font-bold tabular-nums"
                  style={{ color: running ? "var(--accent)" : "rgba(255,255,255,0.55)" }}
                >
                  {mmss(left)}
                </span>
                <button
                  type="button"
                  className="island-icon-btn island-icon-sm"
                  title={running ? t("Pause") : t("Resume")}
                  onClick={() => timers.toggle(c.id)}
                >
                  {running ? <Pause size={12} className="fill-current" /> : <Play size={12} className="fill-current" />}
                </button>
                <button
                  type="button"
                  className="island-icon-btn island-icon-sm text-white/50"
                  title={t("Remove timer")}
                  onClick={() => timers.remove(c.id)}
                >
                  <X size={13} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** 1:02.3, or 1:02:03.4 past the hour. */
export function stopwatchText(ms: number) {
  const tenths = Math.floor(ms / 100);
  const s = Math.floor(tenths / 10);
  return `${mmss(s)}${digits(`.${tenths % 10}`)}`;
}

/** A stopwatch with laps. */
export function StopwatchView({ timers }: { timers: Timers }) {
  const t = useT();
  const w = timers.watch;
  const laps = w.laps.map((at, i) => ({ n: i + 1, split: at - (w.laps[i - 1] ?? 0) })).slice(-3).reverse();
  return (
    <div className="flex h-full items-center gap-5">
      <div className="flex flex-col gap-3">
        <div className="text-[34px] leading-none font-bold tracking-tight tabular-nums text-white" dir="ltr">
          {stopwatchText(w.ms)}
        </div>
        <div className="flex items-center gap-2">
          <button className="island-pill-btn" onClick={w.toggle}>
            {w.running ? <Pause size={13} className="fill-current" /> : <Play size={13} className="fill-current" />}
            {w.running ? t("Pause") : w.active ? t("Resume") : t("Start")}
          </button>
          <button
            className="island-icon-btn island-icon-btn-bg"
            title={t("Lap")}
            disabled={!w.running}
            onClick={w.lap}
          >
            <Flag size={14} />
          </button>
          <button className="island-icon-btn island-icon-btn-bg" title={t("Reset")} disabled={!w.active} onClick={w.reset}>
            <RotateCcw size={14} />
          </button>
        </div>
      </div>
      {laps.length > 0 && (
        <ul className="ms-auto min-w-0 space-y-1 text-[11px] font-semibold">
          {laps.map((l) => (
            <li key={l.n} className="flex justify-between gap-4 text-white/55">
              <span>{t("Lap {n}", { n: digits(l.n) })}</span>
              <span className="tabular-nums text-white/85" dir="ltr">{stopwatchText(l.split)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
