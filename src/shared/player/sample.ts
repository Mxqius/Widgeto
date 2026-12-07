import { EMPTY_PLAYER, type PlayerState, type Playlist, type TrackInfo } from "./protocol";

/** What the browser preview shows, where there is no native side to ask. */
export const SAMPLE_TRACKS: TrackInfo[] = [
  { id: 1, title: "Midnight Drive", artist: "Neon Coast", album: "Afterglow", secs: 214, art: null },
  { id: 2, title: "Paper Moons", artist: "Lumen", album: "Tides", secs: 187, art: null },
  { id: 3, title: "Slow Static", artist: "Neon Coast", album: "Afterglow", secs: 241, art: null },
  { id: 4, title: "Glass Garden", artist: "Mira Vale", album: "Bloom", secs: 199, art: null },
  { id: 5, title: "Northbound", artist: "Lumen", album: "Tides", secs: 226, art: null },
  { id: 6, title: "Soft Machines", artist: "Kite Theory", album: null, secs: 172, art: null },
];

export const SAMPLE_PLAYLISTS: Playlist[] = [
  { id: 1, name: "Late night", tracks: [1, 3, 6], created: 0, crossfade: null, effect: "slowed", mixOf: [] },
  { id: 2, name: "Focus", tracks: [2, 4, 5], created: 0, crossfade: 6, effect: null, mixOf: [] },
];

export const SAMPLE_PLAYER: PlayerState = {
  ...EMPTY_PLAYER,
  current: SAMPLE_TRACKS[0],
  playing: true,
  positionSec: 64,
  at: Date.now(),
  rate: 1,
  durationSec: SAMPLE_TRACKS[0].secs,
  queue: SAMPLE_TRACKS.map((t) => t.id),
  index: 0,
};
