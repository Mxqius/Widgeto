import { FLAT } from "@/shared/player/effects";
import type { PlayerPrefs, PlayerSlice, Slice } from "./types";

export const DEFAULT_PLAYER: PlayerPrefs = {
  queue: [],
  order: [],
  index: -1,
  position: 0,
  playlistId: null,
  shuffle: false,
  repeat: "off",
  volume: 0.8,
  crossfade: 3,
  effect: "off",
  custom: FLAT,
};

export const createPlayerSlice: Slice<PlayerSlice> = (set, get) => ({
  player: DEFAULT_PLAYER,
  setPlayer: (patch) => set({ player: { ...get().player, ...patch } }),
});
