import type { Weather } from "@/shared/ipc/commands";
import type { IslandEffect } from "@/shared/types/settings";

/** Daylight, the hour either side of sunrise and sunset, or night. */
export type Sky = "day" | "dawn" | "dusk" | "night";

/** How long either side of sunrise or sunset counts as dawn or dusk. */
const TWILIGHT_MS = 35 * 60_000;
const DAY_MS = 86_400_000;

/**
 * Where the sun is at the weather's place right now. Sunrise and sunset are
 * today's, so the clock is read against them shifted by whole days: a reading
 * an hour past midnight is still before tomorrow's sunrise. Without them (an
 * older cached answer, or the poles) Open-Meteo's own day flag decides.
 */
export function skyAt(w: Pick<Weather, "isDay" | "sunrise" | "sunset">, now: number): Sky {
  const { sunrise, sunset } = w;
  if (sunrise == null || sunset == null || sunset <= sunrise) return w.isDay === false ? "night" : "day";
  // the same time of day, moved onto the day the sun times are for
  const shift = Math.floor((now - sunrise) / DAY_MS) * DAY_MS;
  const t = now - Math.max(0, shift);
  if (Math.abs(t - sunrise) <= TWILIGHT_MS) return "dawn";
  if (Math.abs(t - sunset) <= TWILIGHT_MS) return "dusk";
  return t > sunrise && t < sunset ? "day" : "night";
}

export const isNight = (sky: Sky) => sky === "night" || sky === "dusk";

/**
 * The resting island's scene when it follows the weather: rain or snow as it
 * falls outside, fireflies on a clear night, nothing on an ordinary day.
 */
export function sceneOf(w: Weather | undefined, sky: Sky): Exclude<IslandEffect, "weather"> {
  if (!w) return "none";
  switch (w.icon) {
    case "rain":
    case "storm":
      return "rain";
    case "snow":
      return "snow";
    case "sun":
    case "part":
      return isNight(sky) ? "fireflies" : "none";
    default:
      return "none";
  }
}

/** A new moon to count from (6 January 2000, 18:14 UTC), and the moon's month in days. */
const NEW_MOON_MS = Date.UTC(2000, 0, 6, 18, 14);
const LUNAR_DAYS = 29.530588853;

export type MoonPhase =
  | "new" | "waxingCrescent" | "firstQuarter" | "waxingGibbous"
  | "full" | "waningGibbous" | "lastQuarter" | "waningCrescent";

/** How far through its month the moon is, 0 (new) to 0.5 (full) to 1 (new again). */
export function moonAge(now: number): number {
  const days = (now - NEW_MOON_MS) / 86_400_000;
  return (((days / LUNAR_DAYS) % 1) + 1) % 1;
}

export function moonPhase(age: number): MoonPhase {
  if (age < 0.03 || age > 0.97) return "new";
  if (age < 0.22) return "waxingCrescent";
  if (age < 0.28) return "firstQuarter";
  if (age < 0.47) return "waxingGibbous";
  if (age < 0.53) return "full";
  if (age < 0.72) return "waningGibbous";
  if (age < 0.78) return "lastQuarter";
  return "waningCrescent";
}
