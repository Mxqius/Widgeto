import { call } from "./commands";
import type { Playlist, TrackInfo } from "@/shared/player/protocol";
import type { EffectId } from "@/shared/player/effects";

/**
 * The music player's native side: the songs it knows, playlists, Windows'
 * media controls and the default-app registration. Songs are named by id;
 * only files the user picked, dropped or opened go in by path.
 */

/** What the player can open; kept in step with the native side's list. */
export const AUDIO_EXTENSIONS = ["mp3", "flac", "m4a", "aac", "ogg", "oga", "opus", "wav", "weba", "webm"];

export const musicTracks = () => call<TrackInfo[]>("music_tracks");
/** Look through the folders (none: Windows' Music folder) in the background. */
export const musicScan = (folders: string[]) => call<void>("music_scan", { folders });
export const musicDefaultFolder = () => call<string | null>("music_default_folder");
/** Sound files (or folders of them) to the library; their ids, in the order given. */
export const musicAddPaths = (paths: string[]) => call<number[]>("music_add_paths", { paths });
export const musicReveal = (id: number) => call<void>("music_reveal", { id });
export const musicTakePending = () => call<number[]>("music_take_pending");

interface StoredPlaylist extends Omit<Playlist, "effect"> {
  effect: string | null;
}
export const musicPlaylists = () => call<StoredPlaylist[]>("music_playlists") as Promise<Playlist[]>;
export const musicPlaylistSave = (playlist: Playlist) =>
  call<StoredPlaylist>("music_playlist_save", { playlist }) as Promise<Playlist>;
export const musicPlaylistDelete = (id: number) => call<void>("music_playlist_delete", { id });

export interface SmtcNow {
  title: string;
  artist: string | null;
  album: string | null;
  art: string | null;
  playing: boolean;
  position: number;
  duration: number;
  canPrev: boolean;
  canNext: boolean;
}
export const musicSmtcUpdate = (now: SmtcNow) => call<void>("music_smtc_update", { now });
export const musicSmtcClear = () => call<void>("music_smtc_clear");

/** none: not offered to Windows; registered: offered, another app is chosen; default: Widgeto opens music. */
export type DefaultStanding = "none" | "registered" | "default";
export const musicDefaultStatus = () => call<DefaultStanding>("music_default_status");
/** Offer Widgeto to Windows and open Settings > Default apps on it. */
export const musicDefaultRegister = () => call<void>("music_default_register");
export const musicDefaultUnregister = () => call<void>("music_default_unregister");

export type { EffectId };
