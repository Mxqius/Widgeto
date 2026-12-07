import { useCallback, useEffect, useMemo, useState } from "react";
import { isTauri } from "@/shared/lib/env";
import { musicPlaylists, musicTracks } from "@/shared/ipc/player";
import {
  EMPTY_PLAYER, MUSIC_EVT, PLAYER_EVT, type Playlist, type PlayerCmd, type PlayerState, type ScanProgress, type TrackInfo,
} from "./protocol";
import { SAMPLE_PLAYER, SAMPLE_PLAYLISTS, SAMPLE_TRACKS } from "./sample";

/** Send a command to the player in the manager window. */
export async function sendPlayer(cmd: PlayerCmd) {
  if (!isTauri()) return;
  const { emit } = await import("@tauri-apps/api/event");
  await emit(PLAYER_EVT.cmd, cmd);
}

/**
 * The player as a remote sees it: the manager's latest state, and a way to
 * tell it what to do. Says hello on mount so a window that opens while
 * something is already playing shows it straight away.
 */
export function usePlayer() {
  const [state, setState] = useState<PlayerState>(isTauri() ? EMPTY_PLAYER : SAMPLE_PLAYER);

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    let un: (() => void) | undefined;
    void import("@tauri-apps/api/event").then(async ({ listen, emit }) => {
      const off = await listen<PlayerState>(PLAYER_EVT.state, (e) => alive && setState(e.payload));
      if (!alive) return off();
      un = off;
      await emit(PLAYER_EVT.hello);
    });
    return () => {
      alive = false;
      un?.();
    };
  }, []);

  const send = useCallback((cmd: PlayerCmd) => {
    if (isTauri()) void sendPlayer(cmd);
    else setState((s) => pretend(s, cmd));
  }, []);
  return { state, send };
}

/** The browser preview has no player: the buttons move the sample along. */
function pretend(s: PlayerState, cmd: PlayerCmd): PlayerState {
  const now = Date.now();
  const at = (index: number): PlayerState => {
    const t = SAMPLE_TRACKS.find((x) => x.id === s.queue[index]) ?? null;
    return { ...s, index, current: t, durationSec: t?.secs ?? 0, positionSec: 0, at: now, playing: true, rate: 1 };
  };
  switch (cmd.type) {
    case "toggle":
      return { ...s, playing: !s.playing, positionSec: s.positionSec + (s.playing ? (now - s.at) / 1000 : 0), at: now, rate: 1 };
    case "next":
      return at((s.index + 1) % s.queue.length);
    case "prev":
      return at((s.index - 1 + s.queue.length) % s.queue.length);
    case "jump":
      return at(cmd.index);
    case "shuffle":
      return { ...s, shuffle: !s.shuffle };
    case "repeat":
      return { ...s, repeat: s.repeat === "off" ? "all" : s.repeat === "all" ? "one" : "off" };
    case "volume":
      return { ...s, volume: cmd.volume };
    case "crossfade":
      return { ...s, crossfade: cmd.seconds };
    case "effect":
      return { ...s, effect: cmd.effect, custom: { ...s.custom, ...cmd.custom } };
    case "seek":
      return { ...s, positionSec: cmd.sec, at: now };
    default:
      return s;
  }
}

/* --------------------------------------------------------------- library */

interface Library {
  tracks: TrackInfo[];
  playlists: Playlist[];
  loaded: boolean;
}

// one copy per window, shared by every component that shows the library
let lib: Library = isTauri() ? { tracks: [], playlists: [], loaded: false } : { tracks: SAMPLE_TRACKS, playlists: SAMPLE_PLAYLISTS, loaded: true };
let scan: ScanProgress | null = null;
const subs = new Set<() => void>();
let loading: Promise<void> | null = null;
let listening = false;

function tell() {
  subs.forEach((fn) => fn());
}

function load() {
  if (!isTauri()) return Promise.resolve();
  loading ??= Promise.all([musicTracks(), musicPlaylists()])
    .then(([tracks, playlists]) => {
      lib = { tracks, playlists, loaded: true };
      tell();
    })
    .catch(() => {})
    .finally(() => {
      loading = null;
    });
  return loading;
}

function listen() {
  if (listening || !isTauri()) return;
  listening = true;
  void import("@tauri-apps/api/event").then(async ({ listen }) => {
    await listen(MUSIC_EVT.changed, () => void load());
    await listen<ScanProgress>(MUSIC_EVT.scan, (e) => {
      scan = e.payload.busy ? e.payload : null;
      tell();
    });
  });
}

/**
 * The songs and playlists, read from the native side once per window and
 * again whenever they change. `byId` finds a song for a queue entry.
 */
export function useMusicLibrary(active = true) {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!active) return;
    const fn = () => bump((n) => n + 1);
    subs.add(fn);
    listen();
    if (!lib.loaded) void load();
    return () => void subs.delete(fn);
  }, [active]);
  const { tracks, playlists, loaded } = lib;
  const byId = useMemo(() => new Map(tracks.map((t) => [t.id, t])), [tracks]);
  return { tracks, playlists, loaded, byId, scan, reload: load };
}

export type MusicLibrary = ReturnType<typeof useMusicLibrary>;
