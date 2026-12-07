import { useCallback, useEffect, useMemo, useState } from "react";
import { isTauri } from "@/shared/lib/env";
import { invoke } from "./bridge";

/**
 * The island's workbench: drop files on it, then work on them. It keeps
 * paths, not copies; what a tool makes (a zip, a smaller picture) is written
 * next to the original and lands on the workbench too. The list survives a
 * restart so a half-done job isn't lost, but it is a place to work, not to
 * store: clear it when you are done.
 */
export interface BenchFile {
  path: string;
  name: string;
  /** false once the file was moved or deleted */
  exists: boolean;
  dir: boolean;
  bytes: number;
  /** when it came onto the workbench, ms since the epoch */
  added: number;
  /** made by a tool here: from which file, and how big that one was */
  made: Made | null;
}

export interface Made {
  from: string;
  before: number;
}

interface Saved {
  path: string;
  added: number;
  made?: Made;
}

interface Info {
  path: string;
  name: string;
  exists: boolean;
  dir: boolean;
  bytes: number;
}

const KEY = "widgeto.island.workbench";
/** A bench, not a filing cabinet. */
export const MAX_BENCH = 30;

const live = isTauri();

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "jfif", "webp", "bmp", "gif", "tif", "tiff", "heic", "heif", "avif", "ico", "jxr"]);
const TEXT_EXT = new Set([
  "txt", "md", "markdown", "csv", "tsv", "json", "jsonc", "log", "xml", "yml", "yaml", "toml", "ini", "cfg", "conf",
  "env", "html", "htm", "css", "scss", "js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "py", "rs", "go", "java", "kt",
  "c", "h", "cpp", "hpp", "cc", "cs", "rb", "php", "swift", "sh", "bash", "ps1", "bat", "cmd", "sql", "srt", "vtt", "tex",
]);
const ARCHIVE_EXT = new Set(["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz"]);
const VIDEO_EXT = new Set(["mp4", "mkv", "mov", "avi", "webm", "wmv", "m4v"]);
const AUDIO_EXT = new Set(["mp3", "wav", "flac", "m4a", "aac", "ogg", "opus", "wma"]);
const DOC_EXT = new Set(["pdf", "doc", "docx", "rtf", "odt", "xls", "xlsx", "ods", "ppt", "pptx", "odp", "epub"]);
const APP_EXT = new Set(["exe", "msi", "lnk", "appx", "msix"]);

type Named = { dir: boolean; name: string };

export const extOf = (name: string) => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};
export const isImage = (f: Named) => !f.dir && IMAGE_EXT.has(extOf(f.name));
export const isText = (f: Named) => !f.dir && TEXT_EXT.has(extOf(f.name));
/** Only zips can be unpacked here. */
export const isZip = (f: Named) => !f.dir && extOf(f.name) === "zip";

/** What sort of file, for its colour and icon. */
export type FileSort = "folder" | "image" | "video" | "audio" | "archive" | "doc" | "code" | "app" | "other";
export function sortOf(f: Named): FileSort {
  if (f.dir) return "folder";
  const ext = extOf(f.name);
  if (IMAGE_EXT.has(ext)) return "image";
  if (VIDEO_EXT.has(ext)) return "video";
  if (AUDIO_EXT.has(ext)) return "audio";
  if (ARCHIVE_EXT.has(ext)) return "archive";
  if (DOC_EXT.has(ext)) return "doc";
  if (TEXT_EXT.has(ext)) return "code";
  if (APP_EXT.has(ext)) return "app";
  return "other";
}

/** Windows paths are the same file whatever their case. */
export const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const nameOf = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

/** What the page can tell from the path alone, until the native side says more. */
const guess = (path: string): Info => ({
  path,
  name: nameOf(path),
  exists: true,
  dir: !/\.[a-z0-9]{1,5}$/i.test(path),
  // the browser preview has no disk: a believable size, the same each time
  bytes: live ? 0 : fakeSize(path),
});

function fakeSize(path: string) {
  let h = 7;
  for (const c of path) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return /\.[a-z0-9]{1,5}$/i.test(path) ? 40_000 + (h % 4_800_000) : 0;
}

function load(): Saved[] {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "[]") as Saved[];
    if (Array.isArray(s)) return s.filter((x) => typeof x?.path === "string").slice(0, MAX_BENCH);
  } catch {
    /* fall through */
  }
  return [];
}

function save(list: Saved[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable: the workbench lasts until the island closes */
  }
}

export interface Workbench {
  /** newest first */
  files: BenchFile[];
  /**
   * Adds what isn't there yet; something already there moves to the front.
   * `made` marks files a tool just made. Returns how many were new.
   */
  add: (paths: string[], made?: Record<string, Made>) => number;
  remove: (paths: string[]) => void;
  clear: () => void;
  /** look at the files again: one may have been moved or deleted meanwhile */
  refresh: () => void;
}

export function useWorkbench(): Workbench {
  const [saved, setSaved] = useState<Saved[]>(load);
  const [info, setInfo] = useState<Record<string, Info>>({});
  const [look, setLook] = useState(0);

  const commit = useCallback((next: Saved[]) => {
    setSaved(next);
    save(next);
  }, []);

  const add = useCallback(
    (paths: string[], made?: Record<string, Made>) => {
      const current = load();
      const unique = paths.filter((p, i) => p && paths.findIndex((q) => samePath(q, p)) === i);
      const hit = (s: Saved) => unique.some((p) => samePath(p, s.path));
      const fresh = unique.filter((p) => !current.some((s) => samePath(s.path, p)));
      const at = Date.now();
      // dropped again: back to the front, and it counts as just added
      const again = current.filter(hit).map((s) => ({ ...s, added: at }));
      const rest = current.filter((s) => !hit(s));
      const mark = (s: Saved): Saved => (made?.[s.path] ? { ...s, made: made[s.path] } : s);
      commit([...fresh.map((path) => mark({ path, added: at })), ...again.map(mark), ...rest].slice(0, MAX_BENCH));
      return fresh.length;
    },
    [commit],
  );

  const remove = useCallback(
    (paths: string[]) => commit(load().filter((s) => !paths.some((p) => samePath(p, s.path)))),
    [commit],
  );
  const clear = useCallback(() => commit([]), [commit]);
  const refresh = useCallback(() => setLook((n) => n + 1), []);

  // another island page (a reload) changed it
  useEffect(() => {
    const on = (e: StorageEvent) => {
      if (e.key === KEY) setSaved(load());
    };
    window.addEventListener("storage", on);
    return () => window.removeEventListener("storage", on);
  }, []);

  const key = saved.map((s) => s.path).join("\n");
  useEffect(() => {
    if (!live || !key) return;
    let gone = false;
    void invoke<Info[]>("workbench_info", { paths: key.split("\n") })
      .then((list) => {
        if (!gone) setInfo(Object.fromEntries(list.map((f) => [f.path, f])));
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [key, look]);

  const files = useMemo(
    () => saved.map((s) => ({ ...(info[s.path] ?? guess(s.path)), added: s.added, made: s.made ?? null })),
    [saved, info],
  );
  return { files, add, remove, clear, refresh };
}

/* --------------------------------------------------------------- the tools */

/** A thumbnail or icon for each path, fetched once per path while the island runs. */
const thumbs = new Map<string, Promise<string | null>>();
export function thumbOf(path: string): Promise<string | null> {
  if (!live) return Promise.resolve(null);
  let p = thumbs.get(path);
  if (!p) {
    p = invoke<string | null>("workbench_thumb", { path }).catch(() => null);
    thumbs.set(path, p);
  }
  return p;
}
/** A file changed under the same name (a zip made again): look at it afresh. */
export const forgetThumb = (path: string) => thumbs.delete(path);

/** What to do to a picture; see `Job` in workbench.rs. */
export type PictureJob =
  | { kind: "convert"; to: "png" | "jpg" }
  | { kind: "resize"; max: number }
  | { kind: "compress" }
  | { kind: "clean" }
  | { kind: "rotate"; right: boolean };

export interface MadeFile {
  path: string;
  from: string;
  bytes: number;
  before: number;
}
export interface Outcome {
  made: MadeFile[];
  /** pictures a compressed copy would not have been smaller than */
  small: number;
}

/** The text read out of a picture: a line of it, and how much there was. */
export interface Found {
  preview: string;
  count: number;
}

/* The browser preview has no disk: the tools pretend, so the flow can be seen. */
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stemOf = (path: string) => path.replace(/\.[^.\\/]+$/, "");
async function pretend(paths: string[], job: PictureJob): Promise<Outcome> {
  await wait(900);
  const tag = job.kind === "convert" ? "" : ` (${job.kind === "resize" ? `${job.max}px` : job.kind === "compress" ? "compressed" : job.kind === "clean" ? "clean" : "rotated"})`;
  const ext = job.kind === "convert" ? job.to : job.kind === "compress" ? "jpg" : (extOf(paths[0] ?? "") || "png");
  return {
    made: paths.map((from) => {
      const before = fakeSize(from);
      return { path: `${stemOf(from)}${tag}.${ext}`, from, before, bytes: Math.round(before * (job.kind === "compress" ? 0.34 : 0.8)) };
    }),
    small: 0,
  };
}

export const revealFiles = (paths: string[]) => invoke<void>("workbench_reveal", { paths });
export const openFile = (path: string) => invoke<void>("launch", { target: path });
export const copyText = (text: string) => invoke<void>("copy_text", { text });
export const copyPaths = (paths: string[]) => copyText(paths.join("\r\n"));
/** The files themselves on the clipboard, to paste into a folder, a chat or a mail. */
export const copyFiles = (paths: string[]) => invoke<void>("workbench_copy", { paths });
/** Files copied in Explorer, or a copied picture saved as a PNG where screenshots go. */
export const pasteFiles = (folder: string | null) => invoke<string[]>("workbench_paste", { folder });

export const zipFiles = async (paths: string[]) =>
  live ? invoke<string>("workbench_zip", { paths }) : (await wait(900), `${stemOf(paths[0])}.zip`);
export const unzipFiles = async (paths: string[]) =>
  live ? invoke<string[]>("workbench_unzip", { paths }) : (await wait(900), paths.map(stemOf));
export const runPictures = (paths: string[], job: PictureJob) =>
  live ? invoke<Outcome>("workbench_picture", { paths, job }) : pretend(paths, job);
/** Read the text in a picture and copy it. */
export const readPicture = (path: string) => invoke<Found>("workbench_ocr", { path });
export const copyPicture = (path: string) => invoke<void>("workbench_copy_picture", { path });
export const setWallpaper = (path: string) => invoke<void>("workbench_wallpaper", { path });
/** SHA-256 as hex. */
export const hashFile = (path: string) => invoke<string>("workbench_hash", { path });
/** A text file's contents: `whole` for copying, else cut to a size Ask AI can take. */
export const readTextFile = (path: string, whole = false) => invoke<string>("workbench_text", { path, whole });

/** Something to show in the browser preview, where nothing can be dropped. */
export const SAMPLE_DROP = [
  "C:\\Users\\you\\Pictures\\Beach.jpg",
  "C:\\Users\\you\\Pictures\\Receipt.png",
  "C:\\Users\\you\\Downloads\\Quarterly report.pdf",
  "C:\\Users\\you\\Documents\\notes.md",
  "C:\\Users\\you\\Downloads\\fonts.zip",
  "C:\\Users\\you\\Projects\\site",
];
