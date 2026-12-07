import {
  AppWindow, ArrowDownToLine, AudioLines, Check, ChevronDown, CircleAlert, ClipboardCopy, ClipboardPaste, Copy,
  ExternalLink, EyeOff, File, FileArchive, FileCode, FileImage, FileText, FileVideo, Fingerprint, Folder, FolderOpen,
  Image as ImageIcon, Link2, LoaderCircle, Minimize2, Package, PackageOpen, Repeat2, RotateCcw, RotateCw, Scaling,
  ScanText, Sparkles, Trash2, Wallpaper, X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  copyFiles, copyPaths, copyPicture, copyText, extOf, forgetThumb, hashFile, isImage, isText, isZip, nameOf, openFile,
  pasteFiles, readPicture, readTextFile, revealFiles, runPictures, samePath, setWallpaper, sortOf, thumbOf, unzipFiles,
  zipFiles, type BenchFile, type FileSort, type Made, type PictureJob, type Workbench,
} from "../data/useWorkbench";
import { bytes } from "../lib/format";
import { digits, useT } from "../i18n";

export interface WorkbenchPanelProps {
  bench: Workbench;
  /** files are being dragged over the island right now */
  dropping: boolean;
  /** what is being dragged over, once the island's drop target has seen it */
  incoming: string[];
  /** Ask AI is switched on */
  canAsk: boolean;
  /** send a text file's contents to Ask AI */
  onAsk: (name: string, text: string) => void;
  /** where a pasted picture is saved; null for where screenshots usually go */
  shotFolder: string | null;
}

/** How long a plain line under the tools says what just happened. */
const NOTE_MS = 3200;
/** A result with something to do next (show, copy) stays a while longer. */
const RESULT_MS = 9000;
/** How long a file takes to fold away when it is taken off. */
const LEAVE_MS = 240;
/** A file that came on this recently slides in. */
const FRESH_MS = 1600;
/** The longest side of a smaller copy of a picture. */
const SIZES = [1920, 1280, 800] as const;

const SORT_ICON: Record<FileSort, typeof File> = {
  folder: Folder,
  image: FileImage,
  video: FileVideo,
  audio: AudioLines,
  archive: FileArchive,
  doc: FileText,
  code: FileCode,
  app: AppWindow,
  other: File,
};

interface MenuItem {
  icon: typeof File;
  label: string;
  run: () => void;
  danger?: boolean;
}
interface OpenMenu {
  /** where it opens, in the panel's own pixels */
  x: number;
  y: number;
  items: MenuItem[];
  title?: string;
}

/** What the line under the tools says. */
interface Note {
  text: string;
  tone: "good" | "bad" | "plain";
  /** files the last tool made, for Show and Copy */
  made?: string[];
  n: number;
}

/** One tool, offered when the files it works on are there. */
interface Tool {
  id: string;
  icon: typeof File;
  label: string;
  /** which files it is for, said above the tools when only some of the files are */
  group?: string;
  /** the colour of the sort of file it is for */
  sort?: FileSort;
  run?: () => void;
  /** opens a choice instead of running */
  choices?: MenuItem[];
  title?: string;
}

export function WorkbenchPanel({ bench, dropping, incoming, canAsk, onAsk, shotFolder }: WorkbenchPanelProps) {
  const t = useT();
  const { files } = bench;
  const [picked, setPicked] = useState<string[]>([]);
  const [leaving, setLeaving] = useState<string[]>([]);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  // the tool at work, and the files it is working on
  const [working, setWorking] = useState<{ tool: string; paths: string[] } | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [openedAt] = useState(Date.now);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);

  // opening the tab is a good moment to see whether anything moved meanwhile
  useEffect(() => bench.refresh(), [bench.refresh]);
  useEffect(() => () => clearTimeout(noteTimer.current), []);

  const say = useCallback((text: string, tone: Note["tone"] = "plain", made?: string[]) => {
    setNote((n) => ({ text, tone, made, n: (n?.n ?? 0) + 1 }));
    clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(null), made?.length ? RESULT_MS : NOTE_MS);
  }, []);

  // the files on show, in order; the ones folding away are on their way out
  const shown = files.filter((f) => !leaving.includes(f.path));
  const pickedNow = picked.filter((p) => shown.some((f) => f.path === p));
  // the tools work on the picked files, or on all of them when none are
  const target = (pickedNow.length ? shown.filter((f) => pickedNow.includes(f.path)) : shown).filter((f) => f.exists);
  const paths = target.map((f) => f.path);
  const one = target.length === 1 ? target[0] : null;
  const images = target.filter(isImage);
  const zips = target.filter(isZip);

  const pick = (path: string) =>
    setPicked((now) => {
      const live = now.filter((p) => shown.some((f) => f.path === p));
      return live.includes(path) ? live.filter((p) => p !== path) : [...live, path];
    });

  const take = useCallback(
    (gone: string[]) => {
      setMenu(null);
      setLeaving((l) => [...l, ...gone]);
      setPicked((p) => p.filter((x) => !gone.includes(x)));
      setTimeout(() => {
        bench.remove(gone);
        setLeaving((l) => l.filter((x) => !gone.includes(x)));
      }, LEAVE_MS);
    },
    [bench],
  );

  /** New files a tool made: onto the workbench, picked, so the next tool works on them. */
  const land = (made: { path: string; from: string; before: number }[]) => {
    made.forEach((m) => forgetThumb(m.path));
    const marks: Record<string, Made> = Object.fromEntries(made.map((m) => [m.path, { from: m.from, before: m.before }]));
    bench.add(
      made.map((m) => m.path),
      marks,
    );
    setPicked(made.map((m) => m.path));
    list.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  /** Runs a tool, with its button turning and its files shimmering meanwhile. */
  const run = async (tool: string, on: string[], work: () => Promise<void>) => {
    if (working) return;
    setMenu(null);
    setWorking({ tool, paths: on });
    try {
      await work();
    } catch {
      say(t("That didn’t work"), "bad");
    } finally {
      setWorking(null);
    }
  };

  /* ---------------------------------------------------------------- tools */
  const pictures = (job: PictureJob, id: string) =>
    run(id, images.map((f) => f.path), async () => {
      const out = await runPictures(images.map((f) => f.path), job);
      if (out.made.length) land(out.made);
      if (job.kind === "compress") {
        const before = out.made.reduce((n, m) => n + m.before, 0);
        const after = out.made.reduce((n, m) => n + m.bytes, 0);
        if (!out.made.length) return say(t("Already as small as it gets"));
        const pct = Math.round((1 - after / Math.max(1, before)) * 100);
        return say(
          t("Saved {size} ({pct}% smaller)", { size: digits(bytes(before - after)), pct: digits(pct) }),
          "good",
          out.made.map((m) => m.path),
        );
      }
      say(
        out.made.length === 1
          ? t("Made {name}", { name: nameOf(out.made[0].path) })
          : t("{n} pictures made", { n: digits(out.made.length) }),
        "good",
        out.made.map((m) => m.path),
      );
    });

  const zip = () =>
    run("zip", paths, async () => {
      const made = await zipFiles(paths);
      land([{ path: made, from: paths[0], before: target.reduce((n, f) => n + f.bytes, 0) }]);
      say(t("Zipped into {name}", { name: nameOf(made) }), "good", [made]);
    });

  const unzip = () =>
    run("unzip", zips.map((f) => f.path), async () => {
      const made = await unzipFiles(zips.map((f) => f.path));
      land(made.map((path, i) => ({ path, from: zips[i]?.path ?? "", before: 0 })));
      say(
        made.length === 1 ? t("Unzipped into {name}", { name: nameOf(made[0]) }) : t("{n} zips unpacked", { n: digits(made.length) }),
        "good",
        made,
      );
    });

  const copy = (on: string[]) =>
    run("copy", on, async () => {
      await copyFiles(on);
      say(on.length > 1 ? t("{n} files copied", { n: digits(on.length) }) : t("Copied, paste it anywhere"), "good");
    });

  const copyPath = (on: string[]) =>
    run("path", on, async () => {
      await copyPaths(on);
      say(on.length > 1 ? t("{n} paths copied", { n: digits(on.length) }) : t("Path copied"), "good");
    });

  const reveal = (on: string[]) =>
    run("reveal", on, async () => {
      await revealFiles(on).catch(() => say(t("Couldn’t open the folder"), "bad"));
    });

  const open = (f: BenchFile) =>
    run("open", [f.path], async () => {
      await openFile(f.path).catch(() => say(t("Couldn’t open it"), "bad"));
    });

  const ocr = (f: BenchFile) =>
    run("ocr", [f.path], async () => {
      try {
        const found = await readPicture(f.path);
        say(t("Text copied: {text}", { text: found.preview }), "good");
      } catch (e) {
        const why = String(e);
        say(
          why.includes("empty")
            ? t("No text in this picture")
            : why.includes("no-language")
              ? t("Windows has no text recogniser for your language")
              : t("Couldn’t read this picture"),
          "bad",
        );
      }
    });

  const copyPic = (f: BenchFile) =>
    run("copypic", [f.path], async () => {
      await copyPicture(f.path);
      say(t("Picture copied, paste it anywhere"), "good");
    });

  const wallpaper = (f: BenchFile) =>
    run("wall", [f.path], async () => {
      await setWallpaper(f.path);
      say(t("It’s your wallpaper now"), "good");
    });

  const checksum = (f: BenchFile) =>
    run("hash", [f.path], async () => {
      const sum = await hashFile(f.path);
      await copyText(sum);
      say(t("SHA-256 copied: {sum}", { sum: `${sum.slice(0, 12)}…` }), "good");
    });

  const copyContents = (f: BenchFile) =>
    run("copytext", [f.path], async () => {
      try {
        const text = await readTextFile(f.path, true);
        await copyText(text);
        say(t("{n} characters copied", { n: digits(text.length) }), "good");
      } catch {
        say(t("Can’t read this file"), "bad");
      }
    });

  const ask = (f: BenchFile) =>
    run("ask", [f.path], async () => {
      try {
        onAsk(f.name, await readTextFile(f.path));
      } catch {
        say(t("Can’t read this file"), "bad");
      }
    });

  const paste = () =>
    run("paste", [], async () => {
      try {
        const got = await pasteFiles(shotFolder);
        const fresh = bench.add(got);
        say(
          fresh ? t("{n} added from the clipboard", { n: digits(fresh) }) : t("Already on the workbench"),
          fresh ? "good" : "plain",
        );
      } catch {
        say(t("Nothing to paste: copy files or a picture first"), "bad");
      }
    });

  const clearAll = () => {
    take(shown.map((f) => f.path));
    setNote(null);
  };

  /* -------------------------------------------------------------- menus */
  const at = (el: HTMLElement) => {
    const box = root.current!.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    // the island is drawn zoomed: back to the panel's own pixels
    const k = box.width / root.current!.offsetWidth || 1;
    return { x: (r.left - box.left) / k, y: (r.bottom - box.top) / k };
  };

  const fileMenu = (f: BenchFile, x: number, y: number) =>
    setMenu({
      x,
      y,
      title: f.name,
      items: [
        ...(f.exists
          ? [
              { icon: ExternalLink, label: t("Open"), run: () => void open(f) },
              { icon: FolderOpen, label: t("Show in folder"), run: () => void reveal([f.path]) },
              { icon: Copy, label: t("Copy file"), run: () => void copy([f.path]) },
              { icon: Link2, label: t("Copy path"), run: () => void copyPath([f.path]) },
            ]
          : []),
        { icon: X, label: t("Take off the workbench"), run: () => take([f.path]), danger: true },
      ],
    });

  /* the tools for what is picked: those for its sort of files first */
  const special: Tool[] = [];
  // a label over a sort's tools only when the files picked are of more than one sort
  const groupOf = (n: number, label: string) => (n === target.length ? undefined : label);
  if (images.length) {
    const n = groupOf(images.length, images.length === 1 ? t("1 picture") : t("{n} pictures", { n: digits(images.length) }));
    special.push(
      { id: "compress", icon: Minimize2, label: t("Compress"), group: n, sort: "image", run: () => void pictures({ kind: "compress" }, "compress"), title: t("A much smaller JPG, for sending") },
      {
        id: "resize", icon: Scaling, label: t("Resize"), group: n, sort: "image",
        choices: SIZES.map((px) => ({ icon: Scaling, label: t("Longest side {n} px", { n: digits(px) }), run: () => void pictures({ kind: "resize", max: px }, "resize") })),
      },
      {
        id: "convert", icon: Repeat2, label: t("Convert"), group: n, sort: "image",
        choices: [
          { icon: ImageIcon, label: t("To PNG"), run: () => void pictures({ kind: "convert", to: "png" }, "convert") },
          { icon: ImageIcon, label: t("To JPG"), run: () => void pictures({ kind: "convert", to: "jpg" }, "convert") },
        ],
      },
      {
        id: "rotate", icon: RotateCw, label: t("Rotate"), group: n, sort: "image",
        choices: [
          { icon: RotateCw, label: t("A quarter turn right"), run: () => void pictures({ kind: "rotate", right: true }, "rotate") },
          { icon: RotateCcw, label: t("A quarter turn left"), run: () => void pictures({ kind: "rotate", right: false }, "rotate") },
        ],
      },
      { id: "clean", icon: EyeOff, label: t("Remove details"), group: n, sort: "image", run: () => void pictures({ kind: "clean" }, "clean"), title: t("A copy without the camera, place and date") },
    );
    if (one && isImage(one)) {
      special.push(
        { id: "ocr", icon: ScanText, label: t("Copy text"), sort: "image", run: () => void ocr(one), title: t("Read the text in the picture and copy it") },
        { id: "copypic", icon: ClipboardCopy, label: t("Copy picture"), sort: "image", run: () => void copyPic(one) },
        { id: "wall", icon: Wallpaper, label: t("Set as wallpaper"), sort: "image", run: () => void wallpaper(one) },
      );
    }
  }
  if (zips.length) {
    special.push({ id: "unzip", icon: PackageOpen, label: t("Unzip"), group: groupOf(zips.length, zips.length === 1 ? t("1 zip") : t("{n} zips", { n: digits(zips.length) })), sort: "archive", run: () => void unzip() });
  }
  if (one && isText(one)) {
    special.push({ id: "copytext", icon: ClipboardCopy, label: t("Copy contents"), sort: "code", run: () => void copyContents(one) });
    if (canAsk) special.push({ id: "ask", icon: Sparkles, label: t("Ask AI"), sort: "code", run: () => void ask(one), title: t("Ask AI about it") });
  }
  const general: Tool[] = target.length
    ? [
        { id: "copy", icon: Copy, label: target.length > 1 ? t("Copy files") : t("Copy file"), run: () => void copy(paths), title: t("Paste them into a folder, a chat or a mail") },
        { id: "zip", icon: Package, label: t("Zip"), run: () => void zip() },
        { id: "reveal", icon: FolderOpen, label: t("Show in folder"), run: () => void reveal(paths) },
        { id: "path", icon: Link2, label: t("Copy path"), run: () => void copyPath(paths) },
        ...(one && !one.dir ? [{ id: "hash", icon: Fingerprint, label: t("Checksum"), run: () => void checksum(one), title: t("Copy its SHA-256") }] : []),
        ...(one ? [{ id: "open", icon: ExternalLink, label: t("Open"), run: () => void open(one) }] : []),
      ]
    : [];
  // a set of tools for this choice of files: shown afresh, one after another
  const toolsKey = `${special.map((x) => x.id).join()}|${target.length}`;

  const madeNote = note?.made?.filter((p) => files.some((f) => samePath(f.path, p))) ?? [];

  return (
    <div
      ref={root}
      className="island-bench"
      onContextMenu={(e) => {
        // a right-click on the island tucks it away; not in here
        e.preventDefault();
        e.stopPropagation();
      }}
      onPointerDown={(e) => {
        if (menu && !(e.target as HTMLElement).closest(".island-bench-menu")) setMenu(null);
      }}
    >
      {files.length === 0 ? (
        <Empty onPaste={() => void paste()} busy={!!working} note={note} />
      ) : (
        <>
          <section className="island-bench-files">
            <header className="island-bench-head">
              <span>
                {t("Files")} <b>{digits(shown.length)}</b>
              </span>
              <span className="flex items-center gap-0.5">
                <IconButton icon={ClipboardPaste} label={t("Paste from the clipboard")} onClick={() => void paste()} disabled={!!working} />
                <IconButton icon={Trash2} label={t("Clear the workbench")} onClick={clearAll} disabled={!!working} />
              </span>
            </header>
            <div ref={list} className="island-bench-list">
              {files.map((f, i) => (
                <FileRow
                  key={f.path}
                  f={f}
                  i={i}
                  on={pickedNow.includes(f.path)}
                  fresh={f.added > openedAt - FRESH_MS && Date.now() - f.added < FRESH_MS}
                  leaving={leaving.includes(f.path)}
                  busy={!!working?.paths.includes(f.path)}
                  onPick={() => pick(f.path)}
                  onOpen={() => f.exists && void open(f)}
                  onRemove={() => take([f.path])}
                  onMenu={(x, y) => {
                    const box = root.current!.getBoundingClientRect();
                    const k = box.width / root.current!.offsetWidth || 1;
                    fileMenu(f, (x - box.left) / k, (y - box.top) / k);
                  }}
                />
              ))}
            </div>
          </section>

          <section className="island-bench-tools">
            <header className="island-bench-head">
              {pickedNow.length ? (
                <span>
                  {t("{n} picked", { n: digits(pickedNow.length) })}
                  <button type="button" className="island-bench-link" onClick={() => setPicked([])}>
                    {t("Pick none")}
                  </button>
                </span>
              ) : (
                <span>
                  {shown.length === 1 ? t("For this file") : t("For all {n} files", { n: digits(shown.length) })}
                  {shown.length > 1 && (
                    <button type="button" className="island-bench-link" onClick={() => setPicked(shown.map((f) => f.path))}>
                      {t("Pick all")}
                    </button>
                  )}
                </span>
              )}
            </header>
            <div key={toolsKey} className="island-bench-grid">
              {(special.length ? special : general).map((tool, i, all) => [
                tool.group && tool.group !== all[i - 1]?.group && (
                  <div key={`g-${tool.group}`} className="island-bench-group" style={{ ["--i" as string]: i }}>
                    {tool.group}
                  </div>
                ),
                <ToolButton
                  key={tool.id}
                  tool={tool}
                  i={i}
                  working={working?.tool === tool.id}
                  disabled={!!working && working.tool !== tool.id}
                  onChoose={(el) => tool.choices && setMenu({ ...at(el), items: tool.choices, title: tool.label })}
                />,
              ])}
              {!target.length && <div className="island-bench-hint">{t("These files were moved or deleted")}</div>}
            </div>
            {special.length > 0 && (
              <div className="island-bench-dock">
                {general.map((tool) => (
                  <IconButton
                    key={tool.id}
                    icon={working?.tool === tool.id ? LoaderCircle : tool.icon}
                    spin={working?.tool === tool.id}
                    label={tool.title ? `${tool.label} · ${tool.title}` : tool.label}
                    onClick={() => tool.run?.()}
                    disabled={!!working}
                  />
                ))}
              </div>
            )}
          </section>

          <footer className="island-bench-status">
            {note ? (
              <span key={note.n} className={`island-bench-note is-${note.tone}`}>
                {note.tone === "good" ? <Check size={12} strokeWidth={2.6} /> : note.tone === "bad" ? <CircleAlert size={12} /> : null}
                <span className="truncate">{note.text}</span>
                {madeNote.length > 0 && (
                  <span className="island-bench-next">
                    <button type="button" onClick={() => void reveal(madeNote)}>
                      {t("Show")}
                    </button>
                    <button type="button" onClick={() => void copy(madeNote)}>
                      {t("Copy")}
                    </button>
                  </span>
                )}
              </span>
            ) : (
              <span key="hint" className="island-bench-note is-hint">
                <span className="truncate">
                  {pickedNow.length ? t("The tools work on the picked files") : t("Click files to pick them · right-click for more")}
                </span>
              </span>
            )}
          </footer>
        </>
      )}

      {dropping && <DropTarget incoming={incoming} />}
      {menu && <Menu menu={menu} />}
    </div>
  );
}

/* ====================================================================== */

function FileRow({ f, i, on, fresh, leaving, busy, onPick, onOpen, onRemove, onMenu }: {
  f: BenchFile;
  i: number;
  on: boolean;
  fresh: boolean;
  leaving: boolean;
  busy: boolean;
  onPick: () => void;
  onOpen: () => void;
  onRemove: () => void;
  onMenu: (clientX: number, clientY: number) => void;
}) {
  const t = useT();
  const sort = sortOf(f);
  const ext = f.dir ? "" : extOf(f.name).slice(0, 4).toUpperCase();
  const size = f.bytes > 0 ? digits(bytes(f.bytes)) : "";
  const kind = f.dir ? t("Folder") : ext || t("File");
  // what a tool made shows what it saved, or that it is new
  const saved = f.made && f.made.before > 0 && f.bytes > 0 && f.bytes < f.made.before ? Math.round((1 - f.bytes / f.made.before) * 100) : 0;
  return (
    <div
      role="button"
      tabIndex={-1}
      data-sort={sort}
      className={[
        "island-bench-file",
        on && "is-on",
        fresh && "is-fresh",
        leaving && "is-leaving",
        busy && "is-busy",
        !f.exists && "is-gone",
        f.made && "is-made",
      ]
        .filter(Boolean)
        .join(" ")}
      style={{ ["--i" as string]: Math.min(i, 8) }}
      title={f.exists ? f.path : t("Moved or deleted: {path}", { path: f.path })}
      onClick={onPick}
      onDoubleClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onMenu(e.clientX, e.clientY);
      }}
    >
      <span className="island-bench-pick" aria-hidden>
        <Check size={9} strokeWidth={3.4} />
      </span>
      <Art f={f} sort={sort} />
      <span className="island-bench-text">
        <span className="island-bench-name">{f.name}</span>
        <span className="island-bench-meta">
          {!f.exists ? (
            t("Moved or deleted")
          ) : (
            <>
              <span>{kind}</span>
              {size && <span>{size}</span>}
              {saved > 0 ? (
                <span className="island-bench-tag is-saved">−{digits(saved)}%</span>
              ) : (
                f.made && <span className="island-bench-tag">{t("New")}</span>
              )}
            </>
          )}
        </span>
      </span>
      <button
        type="button"
        className="island-bench-x"
        aria-label={t("Take off the workbench")}
        title={t("Take off the workbench")}
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <X size={11} strokeWidth={2.6} />
      </button>
    </div>
  );
}

function Art({ f, sort }: { f: BenchFile; sort: FileSort }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    setSrc(null);
    if (f.exists) void thumbOf(f.path).then((s) => !gone && setSrc(s));
    return () => {
      gone = true;
    };
  }, [f.path, f.exists]);
  const I = SORT_ICON[sort];
  // a photo fills its square; anything else is its icon on a tint of its colour
  const photo = !!src && (sort === "image" || sort === "video");
  return (
    <span className={`island-bench-art ${photo ? "is-photo" : ""}`}>
      {src ? <img src={src} alt="" draggable={false} /> : <I size={15} strokeWidth={1.7} />}
    </span>
  );
}

function ToolButton({ tool, i, working, disabled, onChoose }: {
  tool: Tool;
  i: number;
  working: boolean;
  disabled: boolean;
  onChoose: (el: HTMLElement) => void;
}) {
  const I = working ? LoaderCircle : tool.icon;
  return (
    <button
      type="button"
      className={`island-bench-tool ${working ? "is-working" : ""}`}
      data-sort={tool.sort}
      style={{ ["--i" as string]: i }}
      title={tool.title}
      disabled={disabled}
      onClick={(e) => (tool.choices ? onChoose(e.currentTarget) : tool.run?.())}
    >
      <span className="island-bench-tool-icon">
        <I size={13} strokeWidth={2} className={working ? "animate-spin" : undefined} />
      </span>
      <span className="truncate">{tool.label}</span>
      {tool.choices && <ChevronDown size={11} className="island-bench-more" />}
    </button>
  );
}

function IconButton({ icon: I, label, onClick, disabled, spin }: {
  icon: typeof Copy;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  spin?: boolean;
}) {
  return (
    <button type="button" className="island-bench-icon" title={label} aria-label={label} onClick={onClick} disabled={disabled}>
      <I size={13} className={spin ? "animate-spin" : undefined} />
    </button>
  );
}

function DropTarget({ incoming }: { incoming: string[] }) {
  const t = useT();
  const shown = incoming.slice(0, 3);
  const more = incoming.length - shown.length;
  return (
    <div className="island-bench-drop">
      <span className="island-bench-drop-ring" aria-hidden />
      <span className="island-bench-drop-icon">
        <ArrowDownToLine size={18} strokeWidth={2.2} />
      </span>
      <div className="text-[13px] font-semibold text-white">
        {incoming.length > 1
          ? t("Drop {n} files on the workbench", { n: digits(incoming.length) })
          : incoming.length === 1
            ? t("Drop it on the workbench")
            : t("Drop to work on it")}
      </div>
      {shown.length > 0 ? (
        <div className="island-bench-drop-names">
          {shown.map((p, i) => {
            const name = nameOf(p);
            return (
              <span key={p} className="island-bench-chip" data-sort={sortOf({ dir: !/\.[a-z0-9]{1,5}$/i.test(p), name })} style={{ ["--i" as string]: i }}>
                <i />
                {name}
              </span>
            );
          })}
          {more > 0 && <span className="island-bench-chip is-more">+{digits(more)}</span>}
        </div>
      ) : (
        <div className="text-[11px] text-white/45">{t("Files stay where they are; what you make lands next to them")}</div>
      )}
    </div>
  );
}

/** What the workbench can do, shown while it is empty. */
function Empty({ onPaste, busy, note }: { onPaste: () => void; busy: boolean; note: Note | null }) {
  const t = useT();
  const can: { icon: typeof File; label: string; sort: FileSort }[] = [
    { icon: Minimize2, label: t("Compress pictures"), sort: "image" },
    { icon: Scaling, label: t("Resize and convert"), sort: "image" },
    { icon: ScanText, label: t("Copy text from a picture"), sort: "image" },
    { icon: PackageOpen, label: t("Zip and unzip"), sort: "archive" },
    { icon: Fingerprint, label: t("Checksums"), sort: "app" },
    { icon: Sparkles, label: t("Ask AI about a file"), sort: "code" },
  ];
  return (
    <div className="island-bench-empty">
      <div className="island-bench-well">
        <span className="island-bench-well-icon">
          <ArrowDownToLine size={17} strokeWidth={2.2} />
        </span>
        <div className="text-[12.5px] font-semibold text-white/90">{t("Drop files here")}</div>
        <div className="text-center text-[10.5px] leading-snug text-white/45">{t("Drag them to the top of the screen")}</div>
        <button type="button" className="island-bench-btn" onClick={onPaste} disabled={busy}>
          <ClipboardPaste size={12} />
          {t("Paste")}
        </button>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="island-bench-head">
          <span>{t("What it can do")}</span>
        </div>
        <div className="island-bench-can">
          {can.map((c, i) => (
            <span key={c.label} className="island-bench-can-item" data-sort={c.sort} style={{ ["--i" as string]: i }}>
              <c.icon size={12} strokeWidth={2} />
              <span className="truncate">{c.label}</span>
            </span>
          ))}
        </div>
        {note && (
          <span key={note.n} className={`island-bench-note is-${note.tone}`}>
            <span className="truncate">{note.text}</span>
          </span>
        )}
      </div>
    </div>
  );
}

function Menu({ menu }: { menu: OpenMenu }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });
  // kept inside the panel: pulled back from the right edge, and above its
  // anchor when there is no room below
  useLayoutEffect(() => {
    const el = box.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.max(0, Math.min(menu.x, parent.offsetWidth - w));
    const top = menu.y + 4 + h > parent.offsetHeight + 10 ? Math.max(-6, menu.y - h - 34) : menu.y + 4;
    setPos({ left, top });
  }, [menu]);
  return (
    <div ref={box} className="island-bench-menu" style={pos}>
      {menu.title && <div className="island-bench-menu-title">{menu.title}</div>}
      {menu.items.map((x, i) => (
        <MenuRow key={i} item={x} />
      ))}
    </div>
  );
}

function MenuRow({ item }: { item: MenuItem }): ReactNode {
  const I = item.icon;
  return (
    <button type="button" className={`island-bench-menu-row ${item.danger ? "is-danger" : ""}`} onClick={item.run}>
      <I size={13} />
      <span className="truncate">{item.label}</span>
    </button>
  );
}
