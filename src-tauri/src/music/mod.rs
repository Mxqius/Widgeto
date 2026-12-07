//! The island's own music player: the songs it knows, the playlists made of
//! them, and the files it was asked to open.
//!
//! The player itself is a page (the manager's Web Audio engine); this side
//! finds the songs, reads their tags and covers, serves their bytes
//! (`serve`), publishes the player to Windows' media controls (`smtc`) and
//! offers Widgeto as a music app in Windows' Default apps (`default_app`).
//!
//! Pages name a song by its id only. The one way in for a path is a file the
//! user picked, dropped or opened, and only if it is a sound file.

pub mod default_app;
pub mod serve;
pub mod smtc;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

/// What the player can play. The webview decodes them, so this is the list
/// WebView2 plays out of the box.
pub const AUDIO_EXT: &[&str] = &["mp3", "flac", "m4a", "aac", "ogg", "oga", "opus", "wav", "weba", "webm"];

/// How deep a folder is walked; a Music folder deeper than this is unusual,
/// and a link loop would otherwise never end.
const MAX_DEPTH: usize = 12;

/* ------------------------------------------------------------------ types */

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: u32,
    path: PathBuf,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    /// seconds; 0 when the file did not say
    pub secs: f64,
    /// the cover in the art cache, by its file name there
    pub art: Option<String>,
    mtime: u64,
    size: u64,
    /// opened, dropped or picked rather than found in a watched folder: kept
    /// until the file goes, whatever the folders are
    #[serde(default)]
    opened: bool,
}

/// A song as a page sees it: everything but where it is.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    id: u32,
    title: String,
    artist: Option<String>,
    album: Option<String>,
    secs: f64,
    art: Option<String>,
}

impl From<&Track> for Shown {
    fn from(t: &Track) -> Self {
        Shown {
            id: t.id,
            title: t.title.clone(),
            artist: t.artist.clone(),
            album: t.album.clone(),
            secs: t.secs,
            art: t.art.clone(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    /// 0 asks for a new one when saving
    pub id: u32,
    pub name: String,
    pub tracks: Vec<u32>,
    /// Unix milliseconds
    #[serde(default)]
    pub created: u64,
    /// seconds of crossfade for this list; None follows the player's own
    #[serde(default)]
    pub crossfade: Option<f32>,
    /// the sound preset for this list; None follows the player's own
    #[serde(default)]
    pub effect: Option<String>,
    /// the playlists this one was mixed from, if it is a mix
    #[serde(default)]
    pub mix_of: Vec<u32>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Db {
    tracks: Vec<Track>,
    playlists: Vec<Playlist>,
    #[serde(default)]
    last_track: u32,
    #[serde(default)]
    last_list: u32,
}

impl Db {
    fn next_track(&mut self) -> u32 {
        self.last_track = self.last_track.max(self.tracks.iter().map(|t| t.id).max().unwrap_or(0)) + 1;
        self.last_track
    }
    fn next_list(&mut self) -> u32 {
        self.last_list = self.last_list.max(self.playlists.iter().map(|p| p.id).max().unwrap_or(0)) + 1;
        self.last_list
    }
}

/* ------------------------------------------------------------------ store */

fn db() -> &'static Mutex<Option<Db>> {
    static D: OnceLock<Mutex<Option<Db>>> = OnceLock::new();
    D.get_or_init(|| Mutex::new(None))
}

fn store_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("music.json"))
}

/// Runs `f` on the library, reading it from disk the first time, and writes it
/// back when `f` says it changed something.
fn with<T>(app: &AppHandle, f: impl FnOnce(&mut Db) -> (T, bool)) -> T {
    let mut guard = db().lock().unwrap_or_else(|e| e.into_inner());
    let d = guard.get_or_insert_with(|| {
        store_path(app)
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    });
    let (out, changed) = f(d);
    if changed {
        if let (Some(path), Ok(body)) = (store_path(app), serde_json::to_string(d)) {
            let _ = std::fs::write(path, body);
        }
    }
    out
}

/// The library changed: every page showing it reads it again.
fn announce(app: &AppHandle) {
    let _ = app.emit("music:changed", ());
}

/// Where a song's file is, if it is still there.
pub fn path_of(app: &AppHandle, id: u32) -> Option<PathBuf> {
    with(app, |d| (d.tracks.iter().find(|t| t.id == id).map(|t| t.path.clone()), false)).filter(|p| p.is_file())
}

fn art_dir(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_cache_dir().ok()?.join("music-art");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

/// A cover in the art cache, by the name `Track::art` gives it.
pub fn art_path(app: &AppHandle, key: &str) -> Option<PathBuf> {
    art_key_ok(key).then(|| art_dir(app)).flatten().map(|d| d.join(key)).filter(|p| p.is_file())
}

/// Only names the art cache itself hands out: hex, a dot, a picture type.
fn art_key_ok(key: &str) -> bool {
    key.len() <= 40
        && key.split_once('.').is_some_and(|(hex, ext)| {
            !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit()) && matches!(ext, "jpg" | "png" | "webp")
        })
}

/* ------------------------------------------------------------------ files */

pub fn is_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| AUDIO_EXT.contains(&e.to_ascii_lowercase().as_str()))
}

fn stamp(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Every sound file under `root`, without following links.
fn walk(root: &Path, out: &mut Vec<PathBuf>) {
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            let Ok(kind) = e.file_type() else { continue };
            let path = e.path();
            if kind.is_dir() {
                // hidden and system folders: $RECYCLE.BIN, .git and the like
                let name = e.file_name();
                let skip = name.to_string_lossy().starts_with(['.', '$']);
                if !skip && depth < MAX_DEPTH {
                    stack.push((path, depth + 1));
                }
            } else if kind.is_file() && is_audio(&path) {
                out.push(path);
            }
        }
    }
}

/// What the tags say, with the file name standing in for a missing title.
struct Tags {
    title: String,
    artist: Option<String>,
    album: Option<String>,
    secs: f64,
    cover: Option<(Vec<u8>, &'static str)>,
}

fn read_tags(path: &Path) -> Tags {
    use lofty::prelude::*;

    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let clean = |s: Option<std::borrow::Cow<'_, str>>| {
        s.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
    };
    let Ok(file) = lofty::read_from_path(path) else {
        return Tags { title: stem, artist: None, album: None, secs: 0.0, cover: None };
    };
    let secs = file.properties().duration().as_secs_f64();
    let tag = file.primary_tag().or_else(|| file.first_tag());
    let cover = tag.and_then(|t| {
        let pics = t.pictures();
        let pic = pics
            .iter()
            .find(|p| p.pic_type() == lofty::picture::PictureType::CoverFront)
            .or_else(|| pics.first())?;
        let ext = match pic.mime_type() {
            Some(lofty::picture::MimeType::Png) => "png",
            _ => "jpg",
        };
        Some((pic.data().to_vec(), ext))
    });
    Tags {
        title: tag.and_then(|t| clean(t.title())).unwrap_or(stem),
        artist: tag.and_then(|t| clean(t.artist())),
        album: tag.and_then(|t| clean(t.album())),
        secs,
        cover,
    }
}

/// A picture beside the songs — the folder.jpg many rips come with.
fn folder_cover(dir: &Path) -> Option<(Vec<u8>, &'static str)> {
    for name in ["cover.jpg", "folder.jpg", "Cover.jpg", "Folder.jpg", "front.jpg", "cover.png", "folder.png"] {
        let p = dir.join(name);
        if let Ok(bytes) = std::fs::read(&p) {
            if bytes.len() < 8 * 1024 * 1024 {
                return Some((bytes, if name.ends_with(".png") { "png" } else { "jpg" }));
            }
        }
    }
    None
}

/// Puts a cover in the art cache once, named by what is in it, so an album's
/// twelve songs share one file.
fn store_cover(dir: &Path, bytes: &[u8], ext: &str) -> Option<String> {
    use sha2::{Digest, Sha256};
    let hash = Sha256::digest(bytes);
    let hex: String = hash.iter().take(12).map(|b| format!("{b:02x}")).collect();
    let key = format!("{hex}.{ext}");
    let path = dir.join(&key);
    if !path.is_file() {
        std::fs::write(&path, bytes).ok()?;
    }
    Some(key)
}

/// A song as found on disk, ready to go in the library under `id`.
fn make_track(id: u32, path: &Path, meta: &std::fs::Metadata, art: Option<&Path>, covers: &mut HashMap<PathBuf, Option<String>>, opened: bool) -> Track {
    let tags = read_tags(path);
    let art = art.and_then(|dir| match tags.cover {
        Some((bytes, ext)) => store_cover(dir, &bytes, ext),
        None => {
            let folder = path.parent()?.to_path_buf();
            covers
                .entry(folder.clone())
                .or_insert_with(|| folder_cover(&folder).and_then(|(b, e)| store_cover(dir, &b, e)))
                .clone()
        }
    });
    Track {
        id,
        path: path.to_path_buf(),
        title: tags.title,
        artist: tags.artist,
        album: tags.album,
        secs: tags.secs,
        art,
        mtime: stamp(meta),
        size: meta.len(),
        opened,
    }
}

/* ------------------------------------------------------------------- scan */

static SCANNING: AtomicBool = AtomicBool::new(false);
/// A scan asked for while one runs: done again with these folders afterwards.
static AGAIN: Mutex<Option<Vec<PathBuf>>> = Mutex::new(None);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ScanProgress {
    busy: bool,
    /// songs looked at so far
    done: usize,
    /// songs to look at
    total: usize,
}

/// The folders to watch: the ones chosen, or Windows' Music folder.
fn folders_or_default(app: &AppHandle, folders: Vec<String>) -> Vec<PathBuf> {
    let chosen: Vec<PathBuf> = folders
        .iter()
        .map(|f| PathBuf::from(f.trim()))
        .filter(|p| p.is_absolute())
        .collect();
    if !chosen.is_empty() {
        return chosen;
    }
    app.path().audio_dir().map(|d| vec![d]).unwrap_or_default()
}

fn scan(app: &AppHandle, roots: Vec<PathBuf>) {
    let progress = |busy, done, total| {
        let _ = app.emit("music:scan", ScanProgress { busy, done, total });
    };
    progress(true, 0, 0);

    let mut found = Vec::new();
    for r in &roots {
        walk(r, &mut found);
    }
    let total = found.len();

    // what is known already, so unchanged files are not read again
    let known: HashMap<PathBuf, Track> =
        with(app, |d| (d.tracks.iter().map(|t| (t.path.clone(), t.clone())).collect(), false));
    let art = art_dir(app);
    let mut covers = HashMap::new();
    let mut fresh: Vec<Track> = Vec::new();
    let mut new_paths: Vec<(PathBuf, std::fs::Metadata)> = Vec::new();
    for (i, p) in found.iter().enumerate() {
        let Ok(meta) = std::fs::metadata(p) else { continue };
        match known.get(p) {
            Some(t) if t.mtime == stamp(&meta) && t.size == meta.len() => {
                fresh.push(Track { opened: false, ..t.clone() });
            }
            Some(t) => {
                // changed: re-read, keeping the id so playlists still find it
                fresh.push(make_track(t.id, p, &meta, art.as_deref(), &mut covers, false));
            }
            None => new_paths.push((p.clone(), meta)),
        }
        if i % 200 == 0 {
            progress(true, i, total);
        }
    }
    // new files: read outside the lock, ids handed out at the end
    let mut news: Vec<Track> = Vec::with_capacity(new_paths.len());
    for (i, (p, meta)) in new_paths.iter().enumerate() {
        news.push(make_track(0, p, meta, art.as_deref(), &mut covers, false));
        if i % 25 == 0 {
            progress(true, total - new_paths.len() + i, total);
        }
    }

    with(app, |d| {
        let in_folders: HashSet<PathBuf> = fresh.iter().chain(news.iter()).map(|t| t.path.clone()).collect();
        // opened songs stay while their file does, wherever it is
        let mut keep: Vec<Track> = d
            .tracks
            .iter()
            .filter(|t| t.opened && !in_folders.contains(&t.path) && t.path.is_file())
            .cloned()
            .collect();
        keep.extend(fresh);
        for mut t in news {
            t.id = d.next_track();
            keep.push(t);
        }
        d.tracks = keep;
        ((), true)
    });
    progress(false, total, total);
    announce(app);
}

/// Look through the folders for songs, in the background. Returns at once;
/// `music:scan` reports progress and `music:changed` the outcome.
#[tauri::command]
pub fn music_scan(app: AppHandle, folders: Vec<String>) {
    let roots = folders_or_default(&app, folders);
    if SCANNING.swap(true, Ordering::SeqCst) {
        *AGAIN.lock().unwrap_or_else(|e| e.into_inner()) = Some(roots);
        return;
    }
    std::thread::spawn(move || {
        let mut roots = roots;
        loop {
            scan(&app, roots);
            match AGAIN.lock().unwrap_or_else(|e| e.into_inner()).take() {
                Some(next) => roots = next,
                None => break,
            }
        }
        SCANNING.store(false, Ordering::SeqCst);
    });
}

/// Windows' Music folder, for the settings page to name when none is chosen.
#[tauri::command]
pub fn music_default_folder(app: AppHandle) -> Option<String> {
    app.path().audio_dir().ok().map(|p| p.to_string_lossy().into_owned())
}

/* ----------------------------------------------------------------- tracks */

#[tauri::command]
pub fn music_tracks(app: AppHandle) -> Vec<Shown> {
    let mut list: Vec<Shown> = with(&app, |d| (d.tracks.iter().map(Shown::from).collect(), false));
    list.sort_by_cached_key(|t| {
        (
            t.artist.as_deref().unwrap_or("\u{10FFFF}").to_lowercase(),
            t.album.as_deref().unwrap_or("").to_lowercase(),
            t.title.to_lowercase(),
        )
    });
    list
}

/// Songs from files the user picked, dropped or opened: the ids to play them
/// by, in the order given. Folders are walked; anything not a sound file is
/// left out.
pub fn add_paths(app: &AppHandle, paths: Vec<PathBuf>) -> Vec<u32> {
    let mut files = Vec::new();
    for p in paths {
        if p.is_dir() {
            let mut inside = Vec::new();
            walk(&p, &mut inside);
            inside.sort();
            files.extend(inside);
        } else if p.is_file() && is_audio(&p) {
            files.push(p);
        }
    }
    if files.is_empty() {
        return Vec::new();
    }
    let known: HashMap<PathBuf, u32> =
        with(app, |d| (d.tracks.iter().map(|t| (t.path.clone(), t.id)).collect(), false));
    let art = art_dir(app);
    let mut covers = HashMap::new();
    let mut made = Vec::new();
    for p in &files {
        if known.contains_key(p) {
            continue;
        }
        if let Ok(meta) = std::fs::metadata(p) {
            made.push(make_track(0, p, &meta, art.as_deref(), &mut covers, true));
        }
    }
    let ids = with(app, |d| {
        let mut by_path = known;
        let changed = !made.is_empty();
        for mut t in made {
            t.id = d.next_track();
            by_path.insert(t.path.clone(), t.id);
            d.tracks.push(t);
        }
        (files.iter().filter_map(|p| by_path.get(p).copied()).collect::<Vec<_>>(), changed)
    });
    announce(app);
    ids
}

#[tauri::command]
pub async fn music_add_paths(app: AppHandle, paths: Vec<String>) -> Result<Vec<u32>, String> {
    let paths = paths.into_iter().map(PathBuf::from).collect();
    tauri::async_runtime::spawn_blocking(move || add_paths(&app, paths))
        .await
        .map_err(|e| e.to_string())
}

/// Show a song's file in Explorer.
#[tauri::command]
pub async fn music_reveal(app: AppHandle, id: u32) -> Result<(), String> {
    let path = path_of(&app, id).ok_or("gone")?;
    crate::apps::on_shell(move || crate::library::reveal(&path)).await?
}

/* -------------------------------------------------------------- playlists */

#[tauri::command]
pub fn music_playlists(app: AppHandle) -> Vec<Playlist> {
    with(&app, |d| (d.playlists.clone(), false))
}

/// Saves a playlist: a new one when its id is 0, else in place. Returns it as saved.
#[tauri::command]
pub fn music_playlist_save(app: AppHandle, playlist: Playlist) -> Result<Playlist, String> {
    let name = playlist.name.trim();
    if name.is_empty() {
        return Err("name".into());
    }
    let mut p = Playlist { name: name.chars().take(80).collect(), ..playlist };
    let saved = with(&app, |d| {
        if p.id == 0 {
            p.id = d.next_list();
            p.created = now_ms();
            d.playlists.push(p.clone());
            return (Ok(p), true);
        }
        match d.playlists.iter_mut().find(|x| x.id == p.id) {
            Some(x) => {
                p.created = x.created;
                *x = p.clone();
                (Ok(p), true)
            }
            None => (Err("gone".to_string()), false),
        }
    })?;
    announce(&app);
    Ok(saved)
}

#[tauri::command]
pub fn music_playlist_delete(app: AppHandle, id: u32) {
    let gone = with(&app, |d| {
        let before = d.playlists.len();
        d.playlists.retain(|p| p.id != id);
        let changed = d.playlists.len() != before;
        (changed, changed)
    });
    if gone {
        announce(&app);
    }
}

/* ------------------------------------------------------- opened from Explorer */

/// The sound files on a command line: `widgeto --play "a.mp3"` from the file
/// association, or a file dropped onto the exe. Relative paths are taken from
/// where the launch happened.
pub fn audio_args<I: IntoIterator<Item = String>>(args: I, cwd: &Path) -> Vec<PathBuf> {
    args.into_iter()
        .skip(1)
        .filter(|a| !a.starts_with("--"))
        .map(|a| {
            let p = PathBuf::from(a.trim_matches('"'));
            if p.is_absolute() { p } else { cwd.join(p) }
        })
        .filter(|p| is_audio(p))
        .collect()
}

/// Opened before the player was listening: handed over when it asks.
struct Pending {
    ready: bool,
    ids: Vec<u32>,
}
static PENDING: Mutex<Pending> = Mutex::new(Pending { ready: false, ids: Vec::new() });

/// Files to play now, from a launch: read them in the background, then hand
/// them to the player — straight away if it is listening, else when it asks.
pub fn open_paths(app: &AppHandle, paths: Vec<PathBuf>) {
    let app = app.clone();
    std::thread::spawn(move || {
        let ids = add_paths(&app, paths);
        if ids.is_empty() {
            return;
        }
        let mut p = PENDING.lock().unwrap_or_else(|e| e.into_inner());
        if p.ready {
            let _ = app.emit_to("main", "player:open", ids);
        } else {
            p.ids.extend(ids);
        }
    });
}

/// The player is listening now: anything opened before that, to play.
#[tauri::command]
pub fn music_take_pending() -> Vec<u32> {
    let mut p = PENDING.lock().unwrap_or_else(|e| e.into_inner());
    p.ready = true;
    std::mem::take(&mut p.ids)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audio_ext_is_case_blind() {
        assert!(is_audio(Path::new(r"C:\m\Song.MP3")));
        assert!(is_audio(Path::new(r"C:\m\a.flac")));
        assert!(!is_audio(Path::new(r"C:\m\cover.jpg")));
        assert!(!is_audio(Path::new(r"C:\m\noext")));
    }

    #[test]
    fn args_pick_sound_files_only() {
        let cwd = Path::new(r"C:\here");
        let args = ["widgeto.exe", "--play", r"C:\m\a.mp3", "--startup", "b.flac", "notes.txt"].map(String::from);
        let got = audio_args(args, cwd);
        assert_eq!(got, vec![PathBuf::from(r"C:\m\a.mp3"), PathBuf::from(r"C:\here\b.flac")]);
    }

    #[test]
    fn art_keys_are_checked() {
        for k in ["../x.jpg", "abc", "zz.jpg", "abc.exe", "", "ab.jpg/../x"] {
            assert!(!art_key_ok(k), "{k}");
        }
        assert!(art_key_ok("0a1b2c.jpg"));
    }

    #[test]
    fn ids_are_never_reused() {
        let mut d = Db::default();
        let a = d.next_track();
        d.tracks.clear();
        let b = d.next_track();
        assert!(b > a);
    }
}
