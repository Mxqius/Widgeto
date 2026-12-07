import {
  AudioLines, Blend, Check, ChevronDown, ChevronLeft, ChevronUp, FolderOpen, ListEnd, ListMusic, ListPlus, Loader2, Pause,
  Pencil, Play, Plus, RefreshCw, Repeat, Repeat1, Search, Settings2, Shuffle, SkipBack, SkipForward, Sparkles, Trash2,
  Volume1, Volume2, VolumeX, X,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { isTauri } from "@/shared/lib/env";
import { AUDIO_EXTENSIONS, musicAddPaths, musicPlaylistDelete, musicPlaylistSave } from "@/shared/ipc/player";
import { openManagerSettings } from "@/shared/ai/client";
import { EFFECT_LIST, soundOf, type EffectId, type Sound } from "@/shared/player/effects";
import { artUrl, byLine, MAX_CROSSFADE, shuffleGroup, type Playlist, type TrackInfo } from "@/shared/player/protocol";
import { mixPlaylists } from "@/shared/player/shuffle";
import { useMusicLibrary, type MusicLibrary } from "@/shared/player/usePlayer";
import type { PlayerRemote } from "../data/useIslandPlayer";
import { mmss } from "../lib/format";
import { Art, Equalizer, Slider } from "./parts";
import { digits, useT } from "../i18n";

type View = "queue" | "songs" | "lists" | "sound";

/** An effect's name, in the island's language. */
function fxName(t: ReturnType<typeof useT>, id: EffectId) {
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

/** Rows drawn at once; a search narrows a big library to what is wanted. */
const MAX_ROWS = 250;

export interface PlayerPanelProps {
  player: PlayerRemote;
  now: number;
  /** typing in a field holds the island open, as it does for Ask */
  onFocusChange: (focused: boolean) => void;
}

/**
 * Widgeto's own music player. It plays in the manager window, so it carries
 * on when the island closes; this is its remote, with the queue, the library,
 * playlists (made by hand or mixed from others) and the sound.
 */
export default function PlayerPanel({ player, now, onFocusChange }: PlayerPanelProps) {
  const t = useT();
  const lib = useMusicLibrary();
  const s = player.state;
  const [view, setView] = useState<View>(() => (s.queue.length ? "queue" : "songs"));
  const effect = s.listEffect ?? s.effect;

  const VIEWS: { id: View; label: string }[] = [
    { id: "queue", label: t("Queue") },
    { id: "songs", label: t("Songs") },
    { id: "lists", label: t("Playlists") },
  ];

  return (
    <div className="flex h-full flex-col gap-2">
      <NowPlaying player={player} now={now} />

      <div className="flex items-center gap-1.5">
        <div className="island-seg" role="tablist">
          {VIEWS.map((v) => (
            <button key={v.id} role="tab" aria-selected={view === v.id} className={view === v.id ? "is-on" : ""} onClick={() => setView(v.id)}>
              {v.label}
            </button>
          ))}
        </div>
        <button
          className={`island-chip island-chip-sm ms-auto flex items-center gap-1 ${view === "sound" ? "is-on" : ""}`}
          title={t("Sound and crossfade")}
          onClick={() => setView(view === "sound" ? "queue" : "sound")}
        >
          <Sparkles size={11} />
          {effect === "off" ? t("Sound") : fxName(t, effect)}
        </button>
      </div>

      <div className="island-music-body min-h-0 flex-1">
        {view === "queue" && <QueueView player={player} lib={lib} onFocusChange={onFocusChange} />}
        {view === "songs" && <SongsView player={player} lib={lib} onFocusChange={onFocusChange} />}
        {view === "lists" && <ListsView player={player} lib={lib} onFocusChange={onFocusChange} />}
        {view === "sound" && <SoundView player={player} />}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ now playing */

function NowPlaying({ player, now }: { player: PlayerRemote; now: number }) {
  const t = useT();
  const s = player.state;
  const song = s.current;
  const [scrub, setScrub] = useState<number | null>(null);
  const dur = s.durationSec;
  const pos = scrub !== null ? scrub * dur : player.positionAt(now);
  const tint = player.tint ?? "#fff";
  const send = player.send;
  const VolIcon = s.volume === 0 ? VolumeX : s.volume < 0.5 ? Volume1 : Volume2;

  return (
    <>
      <div className="flex items-center gap-3">
        <Art src={player.art} size={40} radius={11} className="island-art-lg" />
        <div className="min-w-0 flex-1">
          <div dir="auto" className="truncate text-start text-[13.5px] font-bold tracking-tight text-white">
            {song?.title ?? t("Your music")}
          </div>
          <div
            dir="auto"
            className="truncate text-start text-[11px] font-medium"
            style={{ color: s.error ? "#fca5a5" : "rgba(255,255,255,0.5)" }}
          >
            {s.error ?? (song ? byLine(song) || t("Unknown artist") : t("Pick a song or a playlist below"))}
          </div>
        </div>
        {s.playing && <Equalizer playing colour={player.tint ?? undefined} height={13} />}
        <div dir="ltr" className="flex shrink-0 items-center gap-0.5">
          <button
            className={`island-icon-btn island-icon-sm island-toggle ${s.shuffle ? "is-on" : ""}`}
            title={s.shuffle ? t("Shuffle on") : t("Shuffle off")}
            onClick={() => send({ type: "shuffle" })}
          >
            <Shuffle size={13} />
          </button>
          <button className="island-icon-btn island-icon-sm" title={t("Previous")} disabled={!s.queue.length} onClick={() => send({ type: "prev" })}>
            <SkipBack size={15} className="fill-current" />
          </button>
          <button
            className="island-play island-play-sm"
            title={s.playing ? t("Pause") : t("Play")}
            disabled={!s.queue.length}
            onClick={() => send({ type: "toggle" })}
          >
            {s.playing ? <Pause size={14} className="fill-current" /> : <Play size={14} className="ml-0.5 fill-current" />}
          </button>
          <button className="island-icon-btn island-icon-sm" title={t("Next")} disabled={!s.queue.length} onClick={() => send({ type: "next" })}>
            <SkipForward size={15} className="fill-current" />
          </button>
          <button
            className={`island-icon-btn island-icon-sm island-toggle ${s.repeat !== "off" ? "is-on" : ""}`}
            title={s.repeat === "one" ? t("Repeat this track") : s.repeat === "all" ? t("Repeat all") : t("Repeat off")}
            onClick={() => send({ type: "repeat" })}
          >
            {s.repeat === "one" ? <Repeat1 size={13} /> : <Repeat size={13} />}
          </button>
        </div>
      </div>

      <div dir="ltr" className="flex items-center gap-2.5 text-[10px] font-semibold tabular-nums text-white/40">
        <span className={`w-8 ${scrub !== null ? "text-white/85" : ""}`}>{mmss(pos)}</span>
        <div className="flex-1">
          <Slider
            label={t("Seek")}
            value={dur > 0 ? pos / dur : 0}
            colour={tint}
            disabled={!song || dur <= 0}
            glide="1s linear"
            onChange={setScrub}
            onCommit={(f) => {
              setScrub(null);
              send({ type: "seek", sec: f * dur });
            }}
          />
        </div>
        <span className="w-8 text-right">-{mmss(Math.max(0, dur - pos))}</span>
        <div className="flex w-[78px] shrink-0 items-center gap-1.5" title={t("Player volume {n}%", { n: Math.round(s.volume * 100) })}>
          <VolIcon size={12} className="shrink-0 text-white/55" />
          <div className="flex-1">
            <Slider label={t("Player volume")} value={s.volume} onChange={(v) => send({ type: "volume", volume: v })} />
          </div>
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ rows */

function SongRow({ song, here, playing, onPlay, children, dim }: {
  song: TrackInfo;
  here?: boolean;
  playing?: boolean;
  onPlay: () => void;
  /** buttons on the row's end, shown on hover */
  children?: ReactNode;
  dim?: boolean;
}) {
  const t = useT();
  const art = artUrl(song.art);
  return (
    <div className={`island-music-row group ${here ? "is-here" : ""} ${dim ? "opacity-50" : ""}`} onDoubleClick={onPlay}>
      <button className="flex min-w-0 flex-1 items-center gap-2.5 text-start" onClick={onPlay} title={t("Play")}>
        <span className="relative shrink-0">
          {art ? (
            <img src={art} alt="" loading="lazy" draggable={false} className="island-music-thumb" />
          ) : (
            <span className="island-music-thumb grid place-items-center">
              <AudioLines size={11} className="text-white/45" />
            </span>
          )}
          {here && (
            <span className="absolute inset-0 grid place-items-center rounded-[6px] bg-black/55">
              <Equalizer playing={!!playing} height={9} bars={3} colour="#fff" />
            </span>
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span dir="auto" className="block truncate text-[11.5px] font-semibold text-white/90">{song.title}</span>
          <span dir="auto" className="block truncate text-[10px] font-medium text-white/40">{byLine(song) || t("Unknown artist")}</span>
        </span>
      </button>
      <span className="island-music-acts">{children}</span>
      <span className="w-8 shrink-0 text-right text-[10px] font-semibold tabular-nums text-white/35">{song.secs > 0 ? mmss(song.secs) : ""}</span>
    </div>
  );
}

function Act({ title, onClick, children, danger }: { title: string; onClick: () => void; children: ReactNode; danger?: boolean }) {
  return (
    <button
      className={`island-music-act ${danger ? "is-danger" : ""}`}
      title={title}
      aria-label={title}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      {children}
    </button>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-[11px] font-semibold text-white/40">
      {children}
    </div>
  );
}

/** A name typed in place: Enter keeps it, Escape or leaving the field drops it. */
function NameField({ initial, placeholder, onDone, onFocusChange }: {
  initial: string;
  placeholder: string;
  onDone: (name: string | null) => void;
  onFocusChange: (f: boolean) => void;
}) {
  const [v, setV] = useState(initial);
  // a field that goes away while it has the focus never says it lost it
  useEffect(() => () => onFocusChange(false), [onFocusChange]);
  return (
    <label className="island-ask-field" style={{ height: 26, paddingInlineStart: 9 }}>
      <ListMusic size={11} className="shrink-0 text-white/45" />
      <input
        autoFocus
        value={v}
        dir="auto"
        placeholder={placeholder}
        maxLength={80}
        onChange={(e) => setV(e.target.value)}
        onFocus={() => onFocusChange(true)}
        onBlur={() => {
          onFocusChange(false);
          onDone(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && v.trim()) onDone(v.trim());
          if (e.key === "Escape") onDone(null);
        }}
        className="min-w-0 flex-1 bg-transparent text-[11.5px] text-white outline-none placeholder:text-white/35"
      />
    </label>
  );
}

/* -------------------------------------------------------------- choosing */

const blank = (name: string, tracks: number[] = []): Playlist => ({
  id: 0, name, tracks, created: 0, crossfade: null, effect: null, mixOf: [],
});

/** Saved, or nothing at all outside the desktop app. */
const save = (p: Playlist) => (isTauri() ? musicPlaylistSave(p).catch(() => null) : Promise.resolve(null));

/** Songs to put in a playlist: pick one, or name a new one. */
function AddTo({ ids, lib, onDone, onFocusChange }: {
  ids: number[];
  lib: MusicLibrary;
  onDone: () => void;
  onFocusChange: (f: boolean) => void;
}) {
  const t = useT();
  const [naming, setNaming] = useState(false);
  const add = async (p: Playlist) => {
    const have = new Set(p.tracks);
    await save({ ...p, tracks: [...p.tracks, ...ids.filter((id) => !have.has(id))] });
    onDone();
  };
  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-white/55">
        <button className="island-music-act" title={t("Back")} onClick={onDone}>
          <ChevronLeft size={13} />
        </button>
        {ids.length === 1 ? t("Add to a playlist") : t("Add {n} songs to a playlist", { n: ids.length })}
      </div>
      {naming ? (
        <NameField
          initial=""
          placeholder={t("New playlist name")}
          onFocusChange={onFocusChange}
          onDone={(name) => (name ? void add(blank(name)) : setNaming(false))}
        />
      ) : (
        <button className="island-music-row text-[11.5px] font-semibold text-white/80" onClick={() => setNaming(true)}>
          <Plus size={13} className="text-white/50" /> {t("New playlist")}
        </button>
      )}
      <div className="island-ask-scroll min-h-0 flex-1 overflow-y-auto">
        {lib.playlists.map((p) => (
          <button key={p.id} className="island-music-row w-full text-[11.5px] font-semibold text-white/85" onClick={() => void add(p)}>
            <ListMusic size={13} className="shrink-0 text-white/45" />
            <span dir="auto" className="min-w-0 flex-1 truncate text-start">{p.name}</span>
            <span className="text-[10px] text-white/35">{digits(p.tracks.length)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ queue */

function QueueView({ player, lib, onFocusChange }: { player: PlayerRemote; lib: MusicLibrary; onFocusChange: (f: boolean) => void }) {
  const t = useT();
  const s = player.state;
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState<number[] | null>(null);
  if (adding) return <AddTo ids={adding} lib={lib} onFocusChange={onFocusChange} onDone={() => setAdding(null)} />;
  if (!s.queue.length) {
    return (
      <Note>
        <ListMusic size={18} className="text-white/30" />
        {t("Nothing queued. Pick songs or a playlist.")}
      </Note>
    );
  }
  const list = s.queue.slice(0, MAX_ROWS);
  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        <span className="text-[10.5px] font-semibold text-white/40">
          {t("{n} songs", { n: digits(s.queue.length) })}
          {s.playlistId != null && lib.playlists.find((p) => p.id === s.playlistId) && (
            <> · <span dir="auto">{lib.playlists.find((p) => p.id === s.playlistId)!.name}</span></>
          )}
        </span>
        <span className="ms-auto" />
        {saving ? (
          <div className="w-44">
            <NameField
              initial=""
              placeholder={t("Name the playlist")}
              onFocusChange={onFocusChange}
              onDone={(name) => {
                setSaving(false);
                if (name) void save(blank(name, s.queue));
              }}
            />
          </div>
        ) : (
          <button className="island-chip island-chip-sm flex items-center gap-1" onClick={() => setSaving(true)}>
            <ListPlus size={11} /> {t("Save as playlist")}
          </button>
        )}
        <button className="island-music-act is-danger" title={t("Clear the queue")} onClick={() => player.send({ type: "clear" })}>
          <Trash2 size={12} />
        </button>
      </div>
      <div className="island-ask-scroll min-h-0 flex-1 overflow-y-auto">
        {list.map((id, i) => {
          const song = lib.byId.get(id);
          if (!song) return null;
          const here = i === s.index;
          return (
            <SongRow key={`${id}:${i}`} song={song} here={here} playing={here && s.playing} dim={i < s.index} onPlay={() => player.send({ type: "jump", index: i })}>
              <Act title={t("Move up")} onClick={() => player.send({ type: "move", index: i, by: -1 })}>
                <ChevronUp size={12} />
              </Act>
              <Act title={t("Move down")} onClick={() => player.send({ type: "move", index: i, by: 1 })}>
                <ChevronDown size={12} />
              </Act>
              <Act title={t("Add to a playlist")} onClick={() => setAdding([id])}>
                <ListPlus size={12} />
              </Act>
              <Act title={t("Remove from the queue")} onClick={() => player.send({ type: "unqueue", index: i })}>
                <X size={12} />
              </Act>
            </SongRow>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ songs */

const matches = (song: TrackInfo, words: string[]) => {
  const hay = `${song.title} ${song.artist ?? ""} ${song.album ?? ""}`.toLowerCase();
  return words.every((w) => hay.includes(w));
};

/** Sound files picked from a file dialog, as library ids. */
async function pickFiles(): Promise<number[]> {
  if (!isTauri()) return [];
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ multiple: true, filters: [{ name: "Audio", extensions: AUDIO_EXTENSIONS }] });
    const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
    return paths.length ? await musicAddPaths(paths) : [];
  } catch {
    return [];
  }
}

function SongsView({ player, lib, onFocusChange }: { player: PlayerRemote; lib: MusicLibrary; onFocusChange: (f: boolean) => void }) {
  const t = useT();
  const [text, setText] = useState("");
  const [adding, setAdding] = useState<number[] | null>(null);
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = useMemo(
    () => (words.length ? lib.tracks.filter((x) => matches(x, words)) : lib.tracks),
    // the words are a fresh array each render; the text says when they change
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lib.tracks, text],
  );
  const cur = player.state.current?.id;

  if (adding) return <AddTo ids={adding} lib={lib} onFocusChange={onFocusChange} onDone={() => setAdding(null)} />;

  const open = async () => {
    const ids = await pickFiles();
    if (!ids.length) return;
    player.send(player.state.queue.length ? { type: "enqueue", ids } : { type: "play", ids });
  };
  const scanning = !!lib.scan?.busy;

  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        <label className="island-ask-field min-w-0 flex-1" style={{ height: 26, paddingInlineStart: 9 }}>
          <Search size={11} className="shrink-0 text-white/45" />
          <input
            value={text}
            dir="auto"
            placeholder={t("Search songs, artists, albums")}
            onChange={(e) => setText(e.target.value)}
            onFocus={() => onFocusChange(true)}
            onBlur={() => onFocusChange(false)}
            onKeyDown={(e) => e.key === "Escape" && setText("")}
            className="min-w-0 flex-1 bg-transparent text-[11.5px] text-white outline-none placeholder:text-white/35"
          />
        </label>
        {found.length > 1 && (
          <button
            className="island-music-act"
            title={words.length ? t("Play these") : t("Play all")}
            onClick={() => player.send({ type: "play", ids: found.map((x) => x.id) })}
          >
            <Play size={12} className="fill-current" />
          </button>
        )}
        <button className="island-music-act" title={t("Open files")} onClick={() => void open()}>
          <FolderOpen size={12} />
        </button>
        <button className="island-music-act" title={scanning ? t("Looking through your folders…") : t("Look for new songs")} onClick={() => player.send({ type: "rescan" })}>
          <RefreshCw size={12} className={scanning ? "animate-spin" : ""} />
        </button>
      </div>
      <div className="island-ask-scroll min-h-0 flex-1 overflow-y-auto">
        {!lib.loaded || (scanning && !lib.tracks.length) ? (
          <Note>
            <Loader2 size={14} className="animate-spin" />
            {scanning && lib.scan?.total ? t("Looking through {n} files…", { n: digits(lib.scan.total) }) : t("Looking…")}
          </Note>
        ) : !lib.tracks.length ? (
          <Note>
            {t("No songs yet. Add a music folder in Settings, or open files.")}
            <span className="flex gap-1.5">
              <button className="island-chip island-chip-sm" onClick={() => void open()}>{t("Open files")}</button>
              <button className="island-chip island-chip-sm" onClick={() => void openManagerSettings("island").catch(() => {})}>
                <Settings2 size={10} className="me-1 inline" />
                {t("Settings")}
              </button>
            </span>
          </Note>
        ) : !found.length ? (
          <Note>{t("No songs match")}</Note>
        ) : (
          <>
            {found.slice(0, MAX_ROWS).map((song, i) => (
              <SongRow
                key={song.id}
                song={song}
                here={song.id === cur}
                playing={song.id === cur && player.state.playing}
                onPlay={() => player.send({ type: "play", ids: found.map((x) => x.id), start: i })}
              >
                <Act title={t("Play next")} onClick={() => player.send({ type: "enqueue", ids: [song.id], next: true })}>
                  <ListEnd size={12} className="-scale-y-100" />
                </Act>
                <Act title={t("Add to the queue")} onClick={() => player.send({ type: "enqueue", ids: [song.id] })}>
                  <ListEnd size={12} />
                </Act>
                <Act title={t("Add to a playlist")} onClick={() => setAdding([song.id])}>
                  <ListPlus size={12} />
                </Act>
              </SongRow>
            ))}
            {found.length > MAX_ROWS && (
              <div className="py-2 text-center text-[10.5px] font-semibold text-white/35">
                {t("{n} more — search to narrow it down", { n: digits(found.length - MAX_ROWS) })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------- playlists */

/** "Mix · Late night + Focus", "Mix · A + B + 2 more" */
function mixName(names: string[], t: ReturnType<typeof useT>) {
  const shown = names.slice(0, 2).join(" + ");
  return names.length > 2 ? t("Mix · {names} + {n} more", { names: shown, n: names.length - 2 }) : t("Mix · {names}", { names: shown });
}

function ListsView({ player, lib, onFocusChange }: { player: PlayerRemote; lib: MusicLibrary; onFocusChange: (f: boolean) => void }) {
  const t = useT();
  const [open, setOpen] = useState<number | null>(null);
  const [naming, setNaming] = useState(false);
  const [mixing, setMixing] = useState<number[] | null>(null);
  const [doomed, setDoomed] = useState<number | null>(null);
  const opened = lib.playlists.find((p) => p.id === open);
  if (opened) return <ListView list={opened} player={player} lib={lib} onBack={() => setOpen(null)} onFocusChange={onFocusChange} />;

  const mix = async () => {
    const lists = lib.playlists.filter((p) => mixing?.includes(p.id));
    if (lists.length < 2) return;
    const ids = mixPlaylists(lists.map((p) => p.tracks.filter((id) => lib.byId.has(id))), (id) => shuffleGroup(lib.byId.get(id)));
    const made = await save({ ...blank(mixName(lists.map((p) => p.name), t), ids), mixOf: lists.map((p) => p.id) });
    setMixing(null);
    if (made) player.send({ type: "playPlaylist", id: made.id });
  };

  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        {mixing ? (
          <>
            <span className="text-[10.5px] font-semibold text-white/55">{t("Pick two or more to mix")}</span>
            <span className="ms-auto" />
            <button className="island-chip island-chip-sm" onClick={() => setMixing(null)}>{t("Cancel")}</button>
            <button className="island-chip island-chip-sm is-on flex items-center gap-1" disabled={mixing.length < 2} onClick={() => void mix()}>
              <Blend size={11} /> {t("Mix {n}", { n: digits(mixing.length) })}
            </button>
          </>
        ) : naming ? (
          <div className="flex-1">
            <NameField
              initial=""
              placeholder={t("New playlist name")}
              onFocusChange={onFocusChange}
              onDone={(name) => {
                setNaming(false);
                if (name) void save(blank(name)).then((p) => p && setOpen(p.id));
              }}
            />
          </div>
        ) : (
          <>
            <button className="island-chip island-chip-sm flex items-center gap-1" onClick={() => setNaming(true)}>
              <Plus size={11} /> {t("New playlist")}
            </button>
            <button
              className="island-chip island-chip-sm flex items-center gap-1"
              disabled={lib.playlists.length < 2}
              title={t("Blend playlists into a new one, shuffled so an artist never plays twice in a row")}
              onClick={() => setMixing([])}
            >
              <Blend size={11} /> {t("Mix playlists")}
            </button>
          </>
        )}
      </div>
      <div className="island-ask-scroll min-h-0 flex-1 overflow-y-auto">
        {!lib.playlists.length ? (
          <Note>
            <ListMusic size={18} className="text-white/30" />
            {t("No playlists yet. Make one, or save the queue as one.")}
          </Note>
        ) : (
          lib.playlists.map((p) => {
            const picked = mixing?.includes(p.id);
            const fx = p.effect && p.effect !== "off" ? fxName(t, p.effect) : null;
            const here = player.state.playlistId === p.id;
            return (
              <div key={p.id} className={`island-music-row group ${here ? "is-here" : ""}`}>
                <button
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-start"
                  onClick={() => (mixing ? setMixing(picked ? mixing.filter((x) => x !== p.id) : [...mixing, p.id]) : setOpen(p.id))}
                >
                  <span className={`island-music-thumb grid place-items-center ${picked ? "is-picked" : ""}`}>
                    {mixing ? (
                      picked ? <Check size={12} /> : null
                    ) : p.mixOf.length ? (
                      <Blend size={12} className="text-white/55" />
                    ) : (
                      <ListMusic size={12} className="text-white/55" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span dir="auto" className="block truncate text-[11.5px] font-semibold text-white/90">{p.name}</span>
                    <span className="block truncate text-[10px] font-medium text-white/40">
                      {[t("{n} songs", { n: digits(p.tracks.length) }), fx, p.crossfade != null ? t("{n}s crossfade", { n: digits(p.crossfade) }) : null]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </button>
                {!mixing && (
                  <span className="island-music-acts">
                    <Act title={t("Play")} onClick={() => player.send({ type: "playPlaylist", id: p.id })}>
                      <Play size={11} className="fill-current" />
                    </Act>
                    <Act title={t("Shuffle play")} onClick={() => player.send({ type: "playPlaylist", id: p.id, shuffle: true })}>
                      <Shuffle size={12} />
                    </Act>
                    <Act
                      danger
                      title={doomed === p.id ? t("Click again to delete") : t("Delete playlist")}
                      onClick={() => {
                        if (doomed !== p.id) return setDoomed(p.id);
                        setDoomed(null);
                        if (isTauri()) void musicPlaylistDelete(p.id).catch(() => {});
                      }}
                    >
                      {doomed === p.id ? <Check size={12} /> : <Trash2 size={12} />}
                    </Act>
                  </span>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

const FADES = [null, 0, 2, 4, 6, 8, 12] as const;

/** One playlist: its songs, its name, and the sound it plays with. */
function ListView({ list, player, lib, onBack, onFocusChange }: {
  list: Playlist;
  player: PlayerRemote;
  lib: MusicLibrary;
  onBack: () => void;
  onFocusChange: (f: boolean) => void;
}) {
  const t = useT();
  const [renaming, setRenaming] = useState(false);
  const [tuning, setTuning] = useState(false);
  const songs = list.tracks.map((id) => lib.byId.get(id)).filter((x): x is TrackInfo => !!x);
  const cur = player.state.playlistId === list.id ? player.state.current?.id : undefined;
  const change = (patch: Partial<Playlist>) => void save({ ...list, ...patch });
  const fxLabel = list.effect ? fxName(t, list.effect) : t("Player’s sound");

  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        <button className="island-music-act" title={t("Back")} onClick={onBack}>
          <ChevronLeft size={13} />
        </button>
        {renaming ? (
          <div className="min-w-0 flex-1">
            <NameField
              initial={list.name}
              placeholder={t("Name the playlist")}
              onFocusChange={onFocusChange}
              onDone={(name) => {
                setRenaming(false);
                if (name && name !== list.name) change({ name });
              }}
            />
          </div>
        ) : (
          <>
            <span dir="auto" className="min-w-0 truncate text-[12px] font-bold text-white">{list.name}</span>
            <Act title={t("Rename")} onClick={() => setRenaming(true)}>
              <Pencil size={11} />
            </Act>
            <span className="ms-auto" />
            <button className={`island-chip island-chip-sm flex items-center gap-1 ${tuning ? "is-on" : ""}`} onClick={() => setTuning(!tuning)}>
              <Sparkles size={10} /> {fxLabel}
            </button>
            <Act title={t("Play")} onClick={() => player.send({ type: "playPlaylist", id: list.id })}>
              <Play size={11} className="fill-current" />
            </Act>
          </>
        )}
      </div>
      <div className="island-ask-scroll min-h-0 flex-1 overflow-y-auto">
        {tuning ? (
          <div className="flex flex-col gap-2 pt-0.5">
            <div className="text-[10.5px] font-semibold text-white/45">{t("This playlist plays with")}</div>
            <div className="flex flex-wrap gap-1">
              <button className={`island-chip island-chip-sm ${list.effect == null ? "is-on" : ""}`} onClick={() => change({ effect: null })}>
                {t("Player’s sound")}
              </button>
              {EFFECT_LIST.filter((e) => e.id !== "custom").map((e) => (
                <button key={e.id} className={`island-chip island-chip-sm ${list.effect === e.id ? "is-on" : ""}`} onClick={() => change({ effect: e.id })}>
                  {fxName(t, e.id)}
                </button>
              ))}
            </div>
            <div className="text-[10.5px] font-semibold text-white/45">{t("Crossfade")}</div>
            <div className="flex flex-wrap gap-1">
              {FADES.map((f) => (
                <button key={String(f)} className={`island-chip island-chip-sm ${list.crossfade === f ? "is-on" : ""}`} onClick={() => change({ crossfade: f })}>
                  {f == null ? t("Player’s") : f === 0 ? t("Off") : t("{n}s", { n: digits(f) })}
                </button>
              ))}
            </div>
          </div>
        ) : !songs.length ? (
          <Note>{t("Empty. Add songs from Songs or the queue with the + button.")}</Note>
        ) : (
          songs.map((song, i) => (
            <SongRow
              key={`${song.id}:${i}`}
              song={song}
              here={song.id === cur}
              playing={song.id === cur && player.state.playing}
              onPlay={() => player.send({ type: "play", ids: songs.map((x) => x.id), start: i, playlistId: list.id })}
            >
              <Act title={t("Move up")} onClick={() => i > 0 && change({ tracks: swap(list.tracks, i, i - 1) })}>
                <ChevronUp size={12} />
              </Act>
              <Act title={t("Move down")} onClick={() => i < list.tracks.length - 1 && change({ tracks: swap(list.tracks, i, i + 1) })}>
                <ChevronDown size={12} />
              </Act>
              <Act title={t("Remove from the playlist")} onClick={() => change({ tracks: list.tracks.filter((_, j) => j !== i) })}>
                <X size={12} />
              </Act>
            </SongRow>
          ))
        )}
      </div>
    </div>
  );
}

const swap = (list: number[], a: number, b: number) => {
  const out = [...list];
  [out[a], out[b]] = [out[b], out[a]];
  return out;
};

/* ------------------------------------------------------------------ sound */

const KNOBS = [
  { key: "rate", label: "Speed", min: 0.5, max: 1.5, fmt: (v: number) => `${Math.round(v * 100)}%` },
  { key: "reverb", label: "Reverb", min: 0, max: 1, fmt: (v: number) => `${Math.round(v * 100)}%` },
  { key: "bass", label: "Bass", min: 0, max: 12, fmt: (v: number) => `+${Math.round(v)} dB` },
  { key: "muffle", label: "Muffle", min: 0, max: 1, fmt: (v: number) => `${Math.round(v * 100)}%` },
  { key: "pan", label: "8D", min: 0, max: 1, fmt: (v: number) => `${Math.round(v * 100)}%` },
] as const satisfies readonly { key: keyof Sound; label: string; min: number; max: number; fmt: (v: number) => string }[];

function SoundView({ player }: { player: PlayerRemote }) {
  const t = useT();
  const s = player.state;
  const effect: EffectId = s.listEffect ?? s.effect;
  const sound = soundOf(effect, s.custom);
  const fade = s.listCrossfade ?? s.crossfade;
  const pick = (id: EffectId) => player.send({ type: "effect", effect: id });
  // moving a knob on a preset starts a custom sound from that preset
  const knob = (key: keyof Sound, v: number) =>
    player.send({ type: "effect", effect: "custom", custom: { ...(effect === "custom" ? s.custom : sound), [key]: v } });

  return (
    <div className="island-ask-scroll flex h-full gap-3 overflow-y-auto">
      <div className="flex w-[184px] shrink-0 flex-wrap content-start gap-1">
        {EFFECT_LIST.map((e) => (
          <button
            key={e.id}
            className={`island-chip island-chip-sm ${effect === e.id ? "is-on" : ""}`}
            title={fxName(t, e.id)}
            onClick={() => pick(e.id)}
          >
            {fxName(t, e.id)}
          </button>
        ))}
        {s.listEffect && <div className="w-full pt-0.5 text-[9.5px] font-semibold text-white/35">{t("Set by this playlist")}</div>}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <Knob
          label={t("Crossfade")}
          shown={fade === 0 ? t("Off") : t("{n}s", { n: digits(fade) })}
          value={fade / MAX_CROSSFADE}
          onChange={(f) => player.send({ type: "crossfade", seconds: Math.round(f * MAX_CROSSFADE * 2) / 2 })}
        />
        {KNOBS.map((k) => (
          <Knob
            key={k.key}
            label={t(k.label)}
            shown={digits(k.fmt(sound[k.key]))}
            value={(sound[k.key] - k.min) / (k.max - k.min)}
            onChange={(f) => knob(k.key, k.min + f * (k.max - k.min))}
          />
        ))}
      </div>
    </div>
  );
}

function Knob({ label, shown, value, onChange }: { label: string; shown: string; value: number; onChange: (v: number) => void }) {
  return (
    <div className="flex items-center gap-2 text-[10.5px] font-semibold">
      <span className="w-16 shrink-0 truncate text-white/55">{label}</span>
      <div className="flex-1">
        <Slider label={label} value={value} onChange={onChange} />
      </div>
      <span className="w-12 shrink-0 text-end tabular-nums text-white/45">{shown}</span>
    </div>
  );
}
