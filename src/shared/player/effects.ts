/**
 * The player's sound presets: a few well-known "remix" moods, plus one the
 * user dials in. They are applied live by the engine in the manager window
 * (speed through the audio element, the rest through Web Audio).
 */

export type EffectId = "off" | "slowed" | "spedUp" | "bass" | "8d" | "lofi" | "custom";

/** One sound, as the engine applies it. */
export interface Sound {
  /** playback speed, which moves the pitch with it: 0.5 – 1.5 */
  rate: number;
  /** how much of the room is heard: 0 – 1 */
  reverb: number;
  /** low-shelf boost in dB: 0 – 12 */
  bass: number;
  /** high frequencies taken away, like an old radio: 0 – 1 */
  muffle: number;
  /** how far the sound circles round the head: 0 – 1 */
  pan: number;
}

export const FLAT: Sound = { rate: 1, reverb: 0, bass: 0, muffle: 0, pan: 0 };

export const EFFECTS: Record<Exclude<EffectId, "custom">, Sound> = {
  off: FLAT,
  slowed: { rate: 0.85, reverb: 0.38, bass: 3, muffle: 0.12, pan: 0 },
  spedUp: { rate: 1.25, reverb: 0, bass: 1, muffle: 0, pan: 0 },
  bass: { rate: 1, reverb: 0, bass: 9, muffle: 0, pan: 0 },
  "8d": { rate: 1, reverb: 0.22, bass: 1, muffle: 0, pan: 1 },
  lofi: { rate: 0.94, reverb: 0.18, bass: 2, muffle: 0.6, pan: 0 },
};

/** In the order the picker shows them, with their English names. */
export const EFFECT_LIST: { id: EffectId; label: string }[] = [
  { id: "off", label: "Original" },
  { id: "slowed", label: "Slowed + reverb" },
  { id: "spedUp", label: "Sped up" },
  { id: "bass", label: "Bass boost" },
  { id: "8d", label: "8D audio" },
  { id: "lofi", label: "Lo-fi" },
  { id: "custom", label: "Custom" },
];

export const isEffect = (v: unknown): v is EffectId => EFFECT_LIST.some((e) => e.id === v);

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));

/** A custom sound kept within what the engine can do. */
export function tidySound(s: Partial<Sound>): Sound {
  return {
    rate: clamp(s.rate ?? 1, 0.5, 1.5),
    reverb: clamp(s.reverb ?? 0, 0, 1),
    bass: clamp(s.bass ?? 0, 0, 12),
    muffle: clamp(s.muffle ?? 0, 0, 1),
    pan: clamp(s.pan ?? 0, 0, 1),
  };
}

export const soundOf = (id: EffectId, custom: Sound): Sound => (id === "custom" ? tidySound(custom) : EFFECTS[id]);

/** The low-pass corner for a muffle amount: 20 kHz (open) down to about 1.6 kHz. */
export const muffleHz = (muffle: number) => 20_000 * Math.pow(0.08, clamp(muffle, 0, 1));
