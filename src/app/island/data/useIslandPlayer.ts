import { useCallback, useEffect, useState } from "react";
import { usePlayer } from "@/shared/player/usePlayer";
import { artUrl, positionAt } from "@/shared/player/protocol";
import { vividColour } from "@/shared/media/colour";

/**
 * Widgeto's own music player as the island sees it: the manager's player
 * state, a way to drive it, the cover and its colour ready to show.
 */
export function useIslandPlayer() {
  const { state, send } = usePlayer();
  const art = artUrl(state.current?.art);
  const [tint, setTint] = useState<string | null>(null);
  useEffect(() => {
    if (!art) return setTint(null);
    let gone = false;
    void vividColour(art).then((c) => !gone && setTint(c));
    return () => {
      gone = true;
    };
  }, [art]);
  const at = useCallback((now: number) => positionAt(state, now), [state]);
  return { state, send, art, tint, on: state.playing, positionAt: at };
}

export type PlayerRemote = ReturnType<typeof useIslandPlayer>;
