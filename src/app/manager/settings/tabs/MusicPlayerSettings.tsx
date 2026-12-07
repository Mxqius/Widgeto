import { useEffect, useState } from "react";
import { CircleCheck, FolderPlus, RefreshCw, X } from "lucide-react";
import { Range, SettingGroup, SettingRow, Slot } from "@/app/manager/ui";
import { useApp } from "@/app/manager/store";
import { digits, useT } from "@/app/manager/i18n";
import { isTauri } from "@/shared/lib/env";
import {
  musicDefaultFolder, musicDefaultRegister, musicDefaultStatus, musicDefaultUnregister, type DefaultStanding,
} from "@/shared/ipc/player";
import { MAX_CROSSFADE } from "@/shared/player/protocol";
import { useMusicLibrary } from "@/shared/player/usePlayer";
import { handlePlayer } from "@/app/manager/player/host";

/**
 * The island's music player: where its songs come from, how they blend, and
 * Widgeto as Windows' music app.
 */
export function MusicPlayerSettings() {
  const t = useT();
  const folders = useApp((s) => s.settings.musicFolders);
  const update = useApp((s) => s.update);
  const crossfade = useApp((s) => s.player.crossfade);
  const lib = useMusicLibrary();
  const scanning = !!lib.scan?.busy;

  const [usual, setUsual] = useState<string | null>(null);
  useEffect(() => {
    if (isTauri()) void musicDefaultFolder().then(setUsual, () => {});
  }, []);

  const add = async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ directory: true, multiple: true });
      const list = Array.isArray(picked) ? picked : picked ? [picked] : [];
      const fresh = list.filter((p) => !folders.includes(p));
      // the first folder chosen replaces the Music folder that was being used
      if (fresh.length) update({ musicFolders: [...(folders.length ? folders : usual ? [usual] : []), ...fresh] });
    } catch {
      /* the folder dialog is only available in the desktop app */
    }
  };
  const remove = (f: string) => update({ musicFolders: folders.filter((x) => x !== f) });
  const shown = folders.length ? folders : usual ? [usual] : [];

  return (
    <SettingGroup title={t("Music player")}>
      <SettingRow
        stack
        title={t("Music folders")}
        hint={
          scanning
            ? t("Looking through {n} files…", { n: digits(lib.scan?.total ?? 0) })
            : t("{n} songs. Songs you open from Explorer play too.", { n: digits(lib.tracks.length) })
        }
      >
        <div className="flex flex-col gap-1.5">
          {shown.map((f) => (
            <div key={f} className="flex items-center gap-2 rounded-lg bg-white/5 px-2.5 py-1.5 text-[12px] text-ink-200">
              <span className="min-w-0 flex-1 truncate" dir="ltr" title={f}>{f}</span>
              {folders.length ? (
                <button className="btn btn-ghost size-6 px-0" title={t("Stop using this folder")} aria-label={t("Stop using this folder")} onClick={() => remove(f)}>
                  <X size={12} />
                </button>
              ) : (
                <span className="text-[11px] text-ink-400">{t("Windows’ Music folder")}</span>
              )}
            </div>
          ))}
          <div className="flex gap-1.5">
            <button className="btn" onClick={() => void add()}>
              <FolderPlus size={12} /> {t("Add a folder…")}
            </button>
            <button className="btn btn-ghost" disabled={scanning} onClick={() => handlePlayer({ type: "rescan" })}>
              <RefreshCw size={12} className={scanning ? "animate-spin" : ""} /> {t("Look again")}
            </button>
          </div>
        </div>
      </SettingRow>

      <SettingRow title={t("Crossfade")} hint={t("Blends the end of one song into the start of the next. Each playlist can have its own.")}>
        <Slot>
          <Range
            label={t("Crossfade")}
            min={0}
            max={MAX_CROSSFADE}
            step={0.5}
            value={crossfade}
            onChange={(v) => handlePlayer({ type: "crossfade", seconds: v })}
            format={(v) => (v === 0 ? t("Off") : t("{n}s", { n: digits(v) }))}
          />
        </Slot>
      </SettingRow>

      <DefaultPlayerRow />
    </SettingGroup>
  );
}

/** Offer Widgeto to Windows as the app that opens music; the user confirms in Settings. */
function DefaultPlayerRow() {
  const t = useT();
  const [standing, setStanding] = useState<DefaultStanding>("none");
  const [busy, setBusy] = useState(false);
  const read = () => {
    if (isTauri()) void musicDefaultStatus().then(setStanding, () => {});
  };
  useEffect(() => {
    read();
    // coming back from Windows' Settings is when the choice will have changed
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);

  const offer = async () => {
    setBusy(true);
    await musicDefaultRegister().catch(() => {});
    setBusy(false);
    read();
  };
  const withdraw = async () => {
    await musicDefaultUnregister().catch(() => {});
    read();
  };

  return (
    <SettingRow
      title={t("Default music player")}
      hint={
        standing === "default"
          ? t("Music files open in the island’s player.")
          : standing === "registered"
            ? t("Widgeto is offered to Windows. Pick it for music files in Settings › Default apps.")
            : t("Open music files from Explorer straight into the island. Windows asks you to confirm in its Settings.")
      }
    >
      <div className="flex items-center gap-1.5">
        {standing === "default" && (
          <span className="flex items-center gap-1 text-[12px] text-emerald-300">
            <CircleCheck size={13} /> {t("Default")}
          </span>
        )}
        {standing !== "none" && (
          <button className="btn btn-ghost" onClick={() => void withdraw()}>
            {t("Remove")}
          </button>
        )}
        {standing !== "default" && (
          <button className="btn" disabled={busy} onClick={() => void offer()}>
            {t("Set as default…")}
          </button>
        )}
      </div>
    </SettingRow>
  );
}
