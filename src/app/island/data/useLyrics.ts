import { useCallback, useState } from "react";
import type { Lyrics, MediaNow } from "@/shared/ipc/commands";
import { isTauri } from "@/shared/lib/env";
import { lineDir, lineSeconds, useLyricIndex, useLyrics } from "@/shared/media/useLyrics";
import { SAMPLE_LYRICS } from "./sample";

/** The line being sung, as the pill shows it. */
export interface SungLine {
  key: string;
  text: string;
  dir: "rtl" | "ltr";
  seconds: number;
}

export interface IslandLyrics {
  /** null while there are none */
  found: Lyrics | null;
  index: number;
  /** null between lines, and while paused */
  line: SungLine | null;
  /** showing in the open panel */
  open: boolean;
  toggle: () => void;
}

/** A song to find the words for: another app's, or Widgeto's own player's. */
export interface LyricsSubject {
  /** changes with the song; null with nothing loaded */
  key: string | null;
  media: Pick<MediaNow, "title" | "artist" | "durationSec"> | undefined;
  positionAt: (now: number) => number;
  playing: boolean;
}

/** Remembered across restarts, like the tuck. */
const HIDE_KEY = "widgeto.island.lyricsHidden";
const readHidden = () => {
  try {
    return localStorage.getItem(HIDE_KEY) === "1";
  } catch {
    return false;
  }
};

/**
 * Whether the open panel shows the words. One switch for every player, so
 * hiding them for one song does not leave them showing for the other.
 */
export function useLyricsHidden() {
  const [hidden, setHidden] = useState(readHidden);
  const toggle = useCallback(() => {
    setHidden((was) => {
      try {
        localStorage.setItem(HIDE_KEY, was ? "0" : "1");
      } catch {
        /* storage unavailable: it just won't be remembered */
      }
      return !was;
    });
  }, []);
  return { hidden, toggle };
}

export type LyricsHidden = ReturnType<typeof useLyricsHidden>;

const sample = () => Promise.resolve(SAMPLE_LYRICS);

/** Lyrics for one song: the current line for the pill, all of them for the panel. */
export function useIslandLyrics(song: LyricsSubject, on: boolean, seen: boolean, shown: LyricsHidden): IslandLyrics {
  const found = useLyrics(song.key, song.media, on, isTauri() ? undefined : sample);
  const index = useLyricIndex(found, song.positionAt, song.playing && seen);

  const text = found?.synced && song.playing ? found.lines[index]?.text : undefined;
  const line: SungLine | null =
    found && text
      ? { key: `${song.key}#${index}`, text, dir: lineDir(text), seconds: lineSeconds(found.lines, index) }
      : null;

  return { found, index, line, open: !!found && !shown.hidden, toggle: shown.toggle };
}
