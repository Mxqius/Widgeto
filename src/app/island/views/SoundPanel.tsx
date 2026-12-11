import {
  AudioWaveform, ChevronLeft, Disc3, Orbit, Rabbit, RotateCcw, SlidersHorizontal, Speaker, Turtle, Volume1, Volume2, VolumeX,
  type LucideIcon,
} from "lucide-react";
import type { CSSProperties } from "react";
import { EFFECT_LIST, FLAT, soundOf, type EffectId, type Sound } from "@/shared/player/effects";
import { MAX_CROSSFADE } from "@/shared/player/protocol";
import type { PlayerRemote } from "../data/useIslandPlayer";
import { Slider } from "./parts";
import { digits, useT } from "../i18n";

type T = ReturnType<typeof useT>;

/** An effect's name, in the island's language. */
export function fxName(t: T, id: EffectId) {
  switch (id) {
    case "off": return t("Original");
    case "slowed": return t("Slowed + reverb");
    case "spedUp": return t("Sped up");
    case "bass": return t("Bass boost");
    case "8d": return t("8D audio");
    case "lofi": return t("Lo-fi");
    case "custom": return t("Custom");
  }
}

/** A line under each preset's name: what it does to the song. */
function fxBlurb(t: T, id: EffectId) {
  switch (id) {
    case "off": return t("As it was recorded");
    case "slowed": return t("Slow, deep, roomy");
    case "spedUp": return t("Fast and bright");
    case "bass": return t("More low end");
    case "8d": return t("Around your head");
    case "lofi": return t("Warm and muffled");
    case "custom": return t("Your own mix");
  }
}

const FX_ICON: Record<EffectId, LucideIcon> = {
  off: AudioWaveform,
  slowed: Turtle,
  spedUp: Rabbit,
  bass: Speaker,
  "8d": Orbit,
  lofi: Disc3,
  custom: SlidersHorizontal,
};

const pct = (v: number) => `${Math.round(v * 100)}%`;

const KNOBS = [
  { key: "rate", label: "Speed", min: 0.5, max: 1.5, fmt: pct },
  { key: "reverb", label: "Reverb", min: 0, max: 1, fmt: pct },
  { key: "bass", label: "Bass", min: 0, max: 12, fmt: (v: number) => `+${Math.round(v)} dB` },
  { key: "muffle", label: "Muffle", min: 0, max: 1, fmt: pct },
  { key: "pan", label: "8D", min: 0, max: 1, fmt: pct },
] as const satisfies readonly { key: keyof Sound; label: string; min: number; max: number; fmt: (v: number) => string }[];

const FADES = [0, 3, 6, 9, 12];
/** The usual stops, and the one in use if it is none of them (set in Settings, say). */
const fadeStops = (now: number) => [...new Set([...FADES, now])].filter((f) => f <= MAX_CROSSFADE).sort((a, b) => a - b);

/**
 * The own player's sound, in place of its card: a preset to start from, the
 * knobs to make it your own, and how songs blend into each other. Opened by
 * clicking the Music tab again (or the Sound button), and closed the same way.
 */
export default function SoundPanel({ player, ping, onBack }: { player: PlayerRemote; ping?: number; onBack: () => void }) {
  const t = useT();
  const s = player.state;
  const effect: EffectId = s.listEffect ?? s.effect;
  const sound = soundOf(effect, s.custom);
  const fade = s.listCrossfade ?? s.crossfade;
  const tint = player.tint ?? "var(--accent)";
  const pick = (id: EffectId) => player.send({ type: "effect", effect: id });
  // moving a knob on a preset starts a custom sound from that preset
  const knob = (key: keyof Sound, v: number) =>
    player.send({ type: "effect", effect: "custom", custom: { ...(effect === "custom" ? s.custom : sound), [key]: v } });
  const changed = effect !== "off";
  const v = s.volume;
  const VolIcon = v === 0 ? VolumeX : v < 0.5 ? Volume1 : Volume2;

  return (
    <div className="island-sound flex h-full flex-col gap-2.5" style={{ "--tint": tint } as CSSProperties}>
      <div className="flex h-7 shrink-0 items-center gap-2">
        <button className="island-music-act" title={t("Back to the player")} aria-label={t("Back to the player")} onClick={onBack}>
          <ChevronLeft size={14} className="rtl:-scale-x-100" />
        </button>
        <div className="min-w-0">
          <div className="text-[12.5px] leading-tight font-bold text-white">{t("Sound")}</div>
          <div className="truncate text-[10px] leading-tight font-semibold text-white/40">
            {s.listEffect ? t("{name} · set by this playlist", { name: fxName(t, effect) }) : fxName(t, effect)}
          </div>
        </div>
        <button
          className="island-chip island-chip-sm ms-auto flex shrink-0 items-center gap-1"
          disabled={!changed}
          title={t("Back to the original sound")}
          onClick={() => pick("off")}
        >
          <RotateCcw size={10} /> {t("Reset")}
        </button>
        <div className="flex w-[132px] shrink-0 items-center gap-1.5" title={t("Player volume {n}%", { n: Math.round(v * 100) })}>
          <VolIcon size={13} className="shrink-0 text-white/55" />
          <div className="flex-1">
            <Slider
              label={t("Player volume")}
              value={v}
              colour={tint}
              tip={(x) => digits(pct(x))}
              ping={ping}
              onChange={(x) => player.send({ type: "volume", volume: Math.round(x * 100) / 100 })}
            />
          </div>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 gap-3">
        <div className="island-sound-presets" role="radiogroup" aria-label={t("Sound")}>
          {EFFECT_LIST.map((e) => {
            const I = FX_ICON[e.id];
            const on = effect === e.id;
            return (
              <button
                key={e.id}
                role="radio"
                aria-checked={on}
                className={`island-sound-preset ${on ? "is-on" : ""}`}
                title={fxBlurb(t, e.id)}
                onClick={() => pick(e.id)}
              >
                <span className="island-sound-icon">
                  <I size={13} />
                </span>
                <span className="min-w-0 flex-1 text-start">
                  <span className="block truncate text-[11px] leading-tight font-bold">{fxName(t, e.id)}</span>
                  <span className="block truncate text-[9.5px] leading-tight font-semibold text-white/40">{fxBlurb(t, e.id)}</span>
                </span>
              </button>
            );
          })}
        </div>

        <div className="island-sound-knobs">
          <div
            className="text-[10px] font-bold tracking-wide text-white/35 uppercase"
            title={effect !== "custom" ? t("Moving one makes it Custom") : undefined}
          >
            {t("Fine-tune")}
          </div>
          {KNOBS.map((k) => {
            const flat = sound[k.key] === FLAT[k.key];
            return (
              <div key={k.key} className="flex items-center gap-2 text-[10.5px] font-semibold">
                <button
                  className={`w-12 shrink-0 truncate text-start transition-colors ${flat ? "text-white/45" : "text-white/80 hover:text-white"}`}
                  title={flat ? t(k.label) : t("Click to reset {name}", { name: t(k.label) })}
                  onClick={() => !flat && knob(k.key, FLAT[k.key])}
                >
                  {t(k.label)}
                </button>
                <div className="flex-1">
                  <Slider
                    label={t(k.label)}
                    value={(sound[k.key] - k.min) / (k.max - k.min)}
                    colour={flat ? "rgba(255,255,255,0.55)" : tint}
                    tip={(f) => digits(k.fmt(k.min + f * (k.max - k.min)))}
                    onChange={(f) => knob(k.key, k.min + f * (k.max - k.min))}
                  />
                </div>
                <span className="w-11 shrink-0 text-end tabular-nums text-white/45">{digits(k.fmt(sound[k.key]))}</span>
              </div>
            );
          })}
          <div className="flex items-center gap-2 text-[10.5px] font-semibold">
            <span className="w-12 shrink-0 truncate text-white/45" title={t("How long one song fades into the next")}>
              {t("Crossfade")}
            </span>
            <div className="island-seg island-sound-fades" role="radiogroup" aria-label={t("Crossfade")}>
              {fadeStops(fade).map((f) => (
                <button
                  key={f}
                  role="radio"
                  aria-checked={fade === f}
                  className={fade === f ? "is-on" : ""}
                  onClick={() => player.send({ type: "crossfade", seconds: f })}
                >
                  {f === 0 ? t("Off") : t("{n}s", { n: digits(f) })}
                </button>
              ))}
            </div>
          </div>
          {s.listCrossfade != null && (
            <div className="text-[9.5px] font-semibold text-white/35">{t("This playlist sets its own crossfade")}</div>
          )}
        </div>
      </div>
    </div>
  );
}
