import { useCallback, useRef, useState } from "react";
import type { Track } from "./useMedia";
import type { PlayerRemote } from "./useIslandPlayer";
import { useStoredSize, type Size } from "../views/ResizeHandles";

/** What the Music tab's card shows: Widgeto's own player, or another app's song. */
export type MusicSource = "own" | "system";

/** The list under the card, open: as first designed, and how far it can be dragged. */
export const MUSIC_LIST_DEFAULT: Size = { w: 528, h: 352 };
export const MUSIC_LIST_MIN: Size = { w: 528, h: 296 };
export const MUSIC_LIST_MAX_H = 500;

const OPEN_KEY = "widgeto.island.musicList";
const SIZE_KEY = "widgeto.island.musicListSize";
/** How many times the "click again to switch" hint has shown, or "used" once it was. */
const HINT_KEY = "widgeto.island.soundHint";
/** The hint stops coming back after this many showings, used or not. */
const HINT_TIMES = 4;

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: it just won't be remembered */
  }
};

/**
 * The Music tab's own state, kept by the island because the island's shape
 * follows it: which player the card shows, whether the list under it (queue,
 * songs, playlists) is open and how tall, and whether the sound settings have
 * taken the card's place.
 */
export function useMusicTab(player: PlayerRemote, track: Track) {
  const ownHas = !!player.state.current;
  const sysHas = !!track.media?.title;
  // the side last shown: a song paused or stopped stays on the card, rather
  // than the card jumping to the other player the moment it goes quiet
  const last = useRef<MusicSource | null>(null);
  const quiet: MusicSource =
    last.current === "system" && sysHas ? "system" : last.current === "own" || ownHas || !sysHas ? "own" : "system";
  // what is playing wins; with nothing playing, whatever was showing
  const auto: MusicSource = player.on ? "own" : track.media?.playing ? "system" : quiet;
  // a switch by hand holds until what is going on changes
  const [pick, setPick] = useState<{ src: MusicSource; auto: MusicSource } | null>(null);
  const src = pick && pick.auto === auto ? pick.src : auto;
  last.current = src;
  // our own player is always there to switch to; another app's only with a song
  const other: MusicSource | null = src === "system" ? "own" : sysHas ? "system" : null;
  const flip = useCallback(() => {
    if (other) setPick({ src: other, auto });
  }, [other, auto]);
  /** show Widgeto's own player on the card, whatever is playing elsewhere */
  const showOwn = useCallback(() => {
    if (src !== "own") setPick({ src: "own", auto });
  }, [src, auto]);

  const [listWanted, setOpen] = useState(() => read(OPEN_KEY) !== "0");
  const setListOpen = useCallback((open: boolean) => {
    setOpen(open);
    write(OPEN_KEY, open ? "1" : "0");
  }, []);
  const size = useStoredSize(SIZE_KEY, MUSIC_LIST_DEFAULT);

  // the sound settings take the card's place; they are the own player's, so
  // they only ever show on its side of the switch
  const [soundWanted, setSoundOpen] = useState(false);
  const soundOpen = soundWanted && src === "own";

  const [hintUsed, setHintUsed] = useState(() => {
    const v = read(HINT_KEY);
    return v === "used" || Number(v) >= HINT_TIMES;
  });
  /** the hint was on screen once more */
  const hintShown = useCallback(() => {
    const v = read(HINT_KEY);
    if (v === "used") return;
    const n = (Number(v) || 0) + 1;
    write(HINT_KEY, String(n));
  }, []);
  const hintDone = useCallback(() => {
    setHintUsed(true);
    write(HINT_KEY, "used");
  }, []);

  /** the Sound button: the own player's sound in the card's place, or back */
  const toggleSound = useCallback(() => {
    if (soundOpen) return setSoundOpen(false);
    showOwn();
    setSoundOpen(true);
  }, [soundOpen, showOwn]);

  /**
   * The Music tab clicked while it is open: between another app's song and
   * your own player. From the sound settings it is back to the player first.
   */
  const tabAgain = useCallback(() => {
    if (soundOpen) return setSoundOpen(false);
    if (!other) return;
    hintDone();
    flip();
  }, [soundOpen, other, flip, hintDone]);

  return {
    src,
    other,
    flip,
    // the queue, songs and playlists are the own player's, so only its side has them
    listShown: src === "own",
    listOpen: listWanted && src === "own" && !soundOpen,
    /** open by choice, whatever side the card is on: the chevron's state */
    listWanted,
    setListOpen,
    size,
    soundOpen,
    setSoundOpen,
    toggleSound,
    tabAgain,
    hint: !hintUsed,
    hintShown,
    hintDone,
  };
}

export type MusicTab = ReturnType<typeof useMusicTab>;
