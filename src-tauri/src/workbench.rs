//! The island's workbench: drop files on it, then work on them.
//!
//! The workbench only remembers paths; nothing is copied anywhere. The page
//! keeps the list and this side answers questions about it (what each path is
//! now, a small picture of it) and runs the tools. A tool never changes a file
//! it was given: what it makes (a zip, an unzipped folder, a smaller or
//! converted picture) is written next to the original under a name nothing
//! has yet, and goes back on the workbench.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// The most files one tool takes, so a slip of the mouse is no disaster.
const MAX_FILES: usize = 64;
/// A text file sent to Ask AI is cut to this many characters.
const ASK_CHARS: usize = 40_000;
/// Text files larger than this are not read at all.
const TEXT_BYTES: u64 = 2 * 1024 * 1024;
/// A zip holds at most this much, read from disk, before it gives up; and an
/// archive that unpacks to more than this is left packed.
const ZIP_MAX_BYTES: u64 = 4 * 1024 * 1024 * 1024;
/// A compressed picture is at most this many pixels on its longest side.
const COMPRESS_MAX: u32 = 2560;
/// JPEG quality for a compressed picture, and for every other JPEG written.
const COMPRESS_QUALITY: f32 = 0.72;
const JPG_QUALITY: f32 = 0.92;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Item {
    pub path: String,
    pub name: String,
    /// false once the file was moved or deleted
    pub exists: bool,
    pub dir: bool,
    pub bytes: u64,
}

fn describe(path: &str) -> Item {
    let p = Path::new(path);
    let meta = std::fs::metadata(p).ok();
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        // a drive root has no file name
        .unwrap_or_else(|| path.trim_end_matches(['\\', '/']).to_string());
    Item {
        path: path.to_string(),
        name,
        exists: meta.is_some(),
        dir: meta.as_ref().is_some_and(|m| m.is_dir()),
        bytes: meta.as_ref().filter(|m| m.is_file()).map_or(0, |m| m.len()),
    }
}

fn existing(paths: Vec<String>) -> Vec<PathBuf> {
    paths.into_iter().take(MAX_FILES).map(PathBuf::from).filter(|p| p.exists()).collect()
}

fn lossy(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// What each path on the workbench is right now.
#[tauri::command]
pub fn workbench_info(paths: Vec<String>) -> Vec<Item> {
    paths.iter().take(MAX_FILES).map(|p| describe(p)).collect()
}

/// A small picture of the file: a thumbnail where Windows has one, else its icon.
#[tauri::command]
pub async fn workbench_thumb(path: String) -> Result<Option<String>, String> {
    if !Path::new(&path).exists() {
        return Ok(None);
    }
    crate::apps::on_shell(move || crate::apps::shell_picture(&path, 96, true)).await
}

/// Show the files in Explorer, each folder once, the file selected.
#[tauri::command]
pub async fn workbench_reveal(paths: Vec<String>) -> Result<(), String> {
    let mut seen = Vec::<PathBuf>::new();
    let mut picked = Vec::new();
    for p in existing(paths) {
        let folder = p.parent().map(Path::to_path_buf).unwrap_or_default();
        if !seen.contains(&folder) {
            seen.push(folder);
            picked.push(p);
        }
    }
    if picked.is_empty() {
        return Err("gone".into());
    }
    crate::apps::on_shell(move || picked.iter().try_for_each(|p| crate::library::reveal(p))).await?
}

/// A text file's contents: all of it (up to 2 MB) to copy, or cut to a size
/// a question can carry for Ask AI.
#[tauri::command]
pub async fn workbench_text(path: String, whole: Option<bool>) -> Result<String, String> {
    let limit = if whole.unwrap_or(false) { None } else { Some(ASK_CHARS) };
    tauri::async_runtime::spawn_blocking(move || read_text(Path::new(&path), limit))
        .await
        .map_err(|e| e.to_string())?
}

fn read_text(path: &Path, limit: Option<usize>) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|_| "gone")?;
    if !meta.is_file() || meta.len() > TEXT_BYTES {
        return Err("too big".into());
    }
    let bytes = std::fs::read(path).map_err(|_| "gone")?;
    // a NUL in the first few KB is a binary file, whatever it is called
    if bytes.iter().take(8192).any(|&b| b == 0) {
        return Err("not text".into());
    }
    let text = String::from_utf8_lossy(bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes));
    Ok(match limit.and_then(|n| text.char_indices().nth(n)) {
        Some((cut, _)) => format!("{}\n…", &text[..cut]),
        None => text.into_owned(),
    })
}

/// A name in `dir` that nothing has yet: `stem.ext`, then `stem (2).ext`, …
/// An empty `ext` names a folder.
fn free_name(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let named = |n: Option<u32>| {
        let stem = match n {
            Some(n) => format!("{stem} ({n})"),
            None => stem.to_string(),
        };
        dir.join(if ext.is_empty() { stem } else { format!("{stem}.{ext}") })
    };
    let first = named(None);
    if !first.exists() {
        return first;
    }
    (2..).map(|n| named(Some(n))).find(|p| !p.exists()).unwrap_or(first)
}

/// SHA-256 of a file, as lowercase hex.
#[tauri::command]
pub async fn workbench_hash(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || hash(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

fn hash(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut file = std::fs::File::open(path).map_err(|_| "gone")?;
    let mut sum = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        sum.update(&buf[..n]);
    }
    Ok(sum.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/* -------------------------------------------------------------- archives */

/// Zip the files and folders into one archive beside the first of them.
/// Returns the archive's path.
#[tauri::command]
pub async fn workbench_zip(paths: Vec<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || zip_paths(&existing(paths)).map(|p| lossy(&p)))
        .await
        .map_err(|e| e.to_string())?
}

fn zip_paths(paths: &[PathBuf]) -> Result<PathBuf, String> {
    let first = paths.first().ok_or("gone")?;
    let dir = first.parent().ok_or("no folder")?;
    let stem = if paths.len() == 1 {
        first.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Archive".into())
    } else {
        "Archive".into()
    };
    let out = free_name(dir, &stem, "zip");
    let made = write_zip(&out, paths);
    if made.is_err() {
        let _ = std::fs::remove_file(&out);
    }
    made.map(|_| out)
}

fn write_zip(out: &Path, paths: &[PathBuf]) -> Result<(), String> {
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    let file = std::fs::File::create(out).map_err(|_| "can't write here")?;
    let mut zip = zip::ZipWriter::new(std::io::BufWriter::new(file));
    let opts = SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        // files over 4 GB need the 64-bit headers
        .large_file(true);
    let mut total = 0u64;
    let mut names = Vec::<String>::new();

    let mut stack: Vec<(PathBuf, String)> = paths
        .iter()
        .map(|p| (p.clone(), p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()))
        .collect();
    stack.reverse();
    while let Some((path, name)) = stack.pop() {
        if name.is_empty() || names.contains(&name) {
            continue;
        }
        names.push(name.clone());
        let meta = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if meta.is_dir() {
            zip.add_directory(&name, opts).map_err(|e| e.to_string())?;
            let mut kids: Vec<_> = std::fs::read_dir(&path)
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .map(|e| e.path())
                .collect();
            kids.sort();
            for kid in kids.into_iter().rev() {
                let leaf = kid.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                stack.push((kid, format!("{name}/{leaf}")));
            }
        } else if meta.is_file() {
            total += meta.len();
            if total > ZIP_MAX_BYTES {
                return Err("too big".into());
            }
            zip.start_file(&name, opts).map_err(|e| e.to_string())?;
            let mut src = std::fs::File::open(&path).map_err(|e| e.to_string())?;
            std::io::copy(&mut src, &mut zip).map_err(|e| e.to_string())?;
        }
        // links and the like are left out rather than followed
    }
    zip.finish().map_err(|e| e.to_string())?.flush().map_err(|e| e.to_string())
}

/// Unpack each zip into a folder of its own name beside it. Returns the new
/// folders, leaving out any archive that could not be read.
#[tauri::command]
pub async fn workbench_unzip(paths: Vec<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let made: Vec<String> = existing(paths).iter().filter_map(|p| unzip(p).ok()).map(|p| lossy(&p)).collect();
        if made.is_empty() { Err("failed".to_string()) } else { Ok(made) }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn unzip(archive: &Path) -> Result<PathBuf, String> {
    let file = std::fs::File::open(archive).map_err(|_| "gone")?;
    let mut zip = zip::ZipArchive::new(std::io::BufReader::new(file)).map_err(|_| "not a zip")?;
    let size: u64 = (0..zip.len()).filter_map(|i| zip.by_index_raw(i).ok().map(|f| f.size())).sum();
    if size > ZIP_MAX_BYTES {
        return Err("too big".into());
    }
    let dir = archive.parent().ok_or("no folder")?;
    let stem = archive.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Archive".into());
    let out = free_name(dir, &stem, "");
    // entries that would land outside the folder are refused by `extract`
    let made = zip.extract(&out).map_err(|e| e.to_string());
    if made.is_err() {
        let _ = std::fs::remove_dir_all(&out);
    }
    made.map(|_| out)
}

/* ----------------------------------------------------------------- images */

/// Picture formats this can write.
#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Png,
    Jpg,
}

/// What to do to a picture.
#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Job {
    /// the same picture in another format
    Convert { to: Format },
    /// no more than `max` pixels on the longest side
    Resize { max: u32 },
    /// a much smaller JPEG, for sending
    Compress,
    /// the same picture without its camera, place and date details
    Clean,
    /// a quarter turn, clockwise when `right`
    Rotate { right: bool },
}

/// How a job is carried out on one picture.
#[derive(Debug, PartialEq)]
struct Plan {
    out: PathBuf,
    format: Format,
    max: Option<u32>,
    quality: f32,
    /// a quarter turn on top of the camera's: Some(true) clockwise
    turn: Option<bool>,
}

fn plan(src: &Path, job: Job) -> Plan {
    let ext = src.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    // a JPEG stays a JPEG; anything else (PNG, BMP, GIF, WebP…) becomes a PNG
    let same = if matches!(ext.as_str(), "jpg" | "jpeg" | "jfif") { Format::Jpg } else { Format::Png };
    let stem = src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Picture".into());
    let (format, max, quality, turn, tag) = match job {
        Job::Convert { to } => (to, None, JPG_QUALITY, None, None),
        Job::Resize { max } => (same, Some(max), JPG_QUALITY, None, Some(format!("{max}px"))),
        Job::Compress => (Format::Jpg, Some(COMPRESS_MAX), COMPRESS_QUALITY, None, Some("compressed".into())),
        Job::Clean => (same, None, JPG_QUALITY, None, Some("clean".into())),
        Job::Rotate { right } => (same, None, JPG_QUALITY, Some(right), Some("rotated".into())),
    };
    let stem = match tag {
        Some(tag) => format!("{stem} ({tag})"),
        None => stem,
    };
    let ext = match format {
        Format::Png => "png",
        Format::Jpg => "jpg",
    };
    Plan { out: free_name(src.parent().unwrap_or(Path::new(".")), &stem, ext), format, max, quality, turn }
}

/// One file a tool made.
#[derive(Serialize, Clone, Debug)]
pub struct Made {
    pub path: String,
    /// the file it was made from
    pub from: String,
    pub bytes: u64,
    /// the size of the file it was made from
    pub before: u64,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct Outcome {
    pub made: Vec<Made>,
    /// pictures a compressed copy would not have been smaller than
    pub small: u32,
}

/// Run a job on each picture. The new files are written next to their
/// originals, which are never touched.
#[tauri::command]
pub async fn workbench_picture(paths: Vec<String>, job: Job) -> Result<Outcome, String> {
    let paths: Vec<PathBuf> = existing(paths).into_iter().filter(|p| p.is_file()).collect();
    crate::apps::on_shell(move || {
        let mut outcome = Outcome::default();
        for src in &paths {
            let before = std::fs::metadata(src).map_or(0, |m| m.len());
            let Ok(out) = native::picture(src, &plan(src, job)) else { continue };
            let bytes = std::fs::metadata(&out).map_or(0, |m| m.len());
            if job == Job::Compress && bytes >= before {
                let _ = std::fs::remove_file(&out);
                outcome.small += 1;
                continue;
            }
            outcome.made.push(Made { path: lossy(&out), from: lossy(src), bytes, before });
        }
        outcome
    })
    .await
    .and_then(|o| if o.made.is_empty() && o.small == 0 { Err("failed".into()) } else { Ok(o) })
}

/// The size that fits `max` on the longest side, never larger than it was.
fn fit(w: u32, h: u32, max: Option<u32>) -> (u32, u32) {
    match max {
        Some(m) if m > 0 && w.max(h) > m => {
            let k = m as f64 / w.max(h) as f64;
            (((w as f64 * k).round() as u32).max(1), ((h as f64 * k).round() as u32).max(1))
        }
        _ => (w, h),
    }
}

/// Read the text in a picture and copy it, with the recogniser built into
/// Windows; nothing leaves the PC.
#[tauri::command]
pub async fn workbench_ocr(window: tauri::WebviewWindow, path: String) -> Result<crate::ocr::Found, String> {
    let image = crate::apps::on_shell(move || native::pixels(Path::new(&path)).map_err(|_| "no-image")).await?;
    crate::ocr::run(window, move |owner| crate::ocr::read_and_copy(&image?, owner)).await
}

/// Copy the picture itself, to paste into a chat or a document.
#[tauri::command]
pub async fn workbench_copy_picture(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    let owner = crate::clip::owner_of(&window);
    let image = crate::apps::on_shell(move || native::pixels(Path::new(&path))).await??;
    tauri::async_runtime::spawn_blocking(move || {
        let png = image.png().ok_or("failed")?;
        crate::clip::picture(&image, &png, owner).ok_or("failed")
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(str::to_string)
}

/// Make the picture the desktop's wallpaper.
#[tauri::command]
pub async fn workbench_wallpaper(path: String) -> Result<(), String> {
    if !Path::new(&path).is_file() {
        return Err("gone".into());
    }
    tauri::async_runtime::spawn_blocking(move || native::wallpaper(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

/* -------------------------------------------------------- the clipboard */

/// Put the files on the clipboard, to paste into a folder, a chat or a mail.
#[tauri::command]
pub async fn workbench_copy(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    let owner = crate::clip::owner_of(&window);
    let paths = existing(paths);
    if paths.is_empty() {
        return Err("gone".into());
    }
    tauri::async_runtime::spawn_blocking(move || crate::clip::files(&paths, owner))
        .await
        .ok()
        .flatten()
        .ok_or_else(|| "failed".to_string())
}

/// What the clipboard has for the workbench: the files copied in Explorer, or
/// a copied picture, saved as a PNG where screenshots go (`folder` is the one
/// chosen for them, if any).
#[tauri::command]
pub async fn workbench_paste(app: tauri::AppHandle, folder: Option<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let files = crate::clip::copied_files();
        if !files.is_empty() {
            return Ok(files.into_iter().take(MAX_FILES).collect());
        }
        let image = crate::clip::image().ok_or("nothing")?;
        let png = image.png().ok_or("failed")?;
        let dir = crate::library::folder(&app, crate::library::Kind::Shot, folder.as_deref())?;
        let path = crate::library::fresh(&dir, "Pasted", "png");
        std::fs::write(&path, png).map_err(|e| e.to_string())?;
        Ok(vec![lossy(&path)])
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
mod native {
    use std::path::{Path, PathBuf};

    use windows::core::{w, Interface, GUID, HSTRING, PWSTR};
    use windows::Win32::Foundation::{GENERIC_READ, GENERIC_WRITE};
    use windows::Win32::Graphics::Imaging::*;
    use windows::Win32::System::Com::StructuredStorage::{PropVariantClear, PROPBAG2, PROPVARIANT};
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::System::Variant::{VARIANT, VT_UI2, VT_UI4};

    use super::{fit, Format, Plan};
    use crate::screen::Image;

    /// The most pixels on a side read for copying or reading text.
    const PIXELS_MAX: u32 = 8192;

    fn factory() -> windows::core::Result<IWICImagingFactory> {
        unsafe { CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER) }
    }

    /// The picture, upright, no larger than `max`, with a further quarter
    /// turn if asked for.
    unsafe fn load(
        wic: &IWICImagingFactory,
        src: &Path,
        max: Option<u32>,
        turn: Option<bool>,
    ) -> windows::core::Result<IWICBitmapSource> {
        unsafe {
            let decoder =
                wic.CreateDecoderFromFilename(&HSTRING::from(src.as_os_str()), None, GENERIC_READ, WICDecodeMetadataCacheOnDemand)?;
            let frame = decoder.GetFrame(0)?;
            let (mut w, mut h) = (0u32, 0u32);
            frame.GetSize(&mut w, &mut h)?;

            // smaller first, then turned the way the camera says it was held
            let mut picture: IWICBitmapSource = frame.cast()?;
            let (nw, nh) = fit(w, h, max);
            if (nw, nh) != (w, h) {
                let scaler = wic.CreateBitmapScaler()?;
                scaler.Initialize(&picture, nw, nh, WICBitmapInterpolationModeHighQualityCubic)?;
                picture = scaler.cast()?;
            }
            for t in [orientation(&frame), extra(turn)] {
                if t != WICBitmapTransformRotate0 {
                    // a flip-rotator wants pixels it can read in any order
                    let bmp = wic.CreateBitmapFromSource(&picture, WICBitmapCacheOnLoad)?;
                    let rotator = wic.CreateBitmapFlipRotator()?;
                    rotator.Initialize(&bmp, t)?;
                    picture = rotator.cast()?;
                }
            }
            Ok(picture)
        }
    }

    fn extra(turn: Option<bool>) -> WICBitmapTransformOptions {
        match turn {
            Some(true) => WICBitmapTransformRotate90,
            Some(false) => WICBitmapTransformRotate270,
            None => WICBitmapTransformRotate0,
        }
    }

    /// The picture's pixels as BGRA, laid on white where it is see-through.
    unsafe fn on_white(wic: &IWICImagingFactory, picture: &IWICBitmapSource) -> windows::core::Result<(u32, u32, Vec<u8>)> {
        unsafe {
            let conv = wic.CreateFormatConverter()?;
            conv.Initialize(picture, &GUID_WICPixelFormat32bppPBGRA, WICBitmapDitherTypeNone, None, 0.0, WICBitmapPaletteTypeCustom)?;
            let (mut w, mut h) = (0u32, 0u32);
            conv.GetSize(&mut w, &mut h)?;
            let mut px = vec![0u8; w as usize * h as usize * 4];
            conv.CopyPixels(std::ptr::null(), w * 4, &mut px)?;
            for p in px.chunks_exact_mut(4) {
                let cover = 255 - p[3];
                p[0] = p[0].saturating_add(cover);
                p[1] = p[1].saturating_add(cover);
                p[2] = p[2].saturating_add(cover);
                p[3] = 255;
            }
            Ok((w, h, px))
        }
    }

    pub fn pixels(src: &Path) -> Result<Image, String> {
        unsafe {
            let wic = factory().map_err(|e| e.message())?;
            let picture = load(&wic, src, Some(PIXELS_MAX), None).map_err(|e| e.message())?;
            let (w, h, px) = on_white(&wic, &picture).map_err(|e| e.message())?;
            Ok(Image { w: w as usize, h: h as usize, px })
        }
    }

    pub fn picture(src: &Path, plan: &Plan) -> Result<PathBuf, String> {
        let made = unsafe { write(src, plan) };
        match made {
            Ok(()) => Ok(plan.out.clone()),
            Err(e) => {
                let _ = std::fs::remove_file(&plan.out);
                Err(e.message())
            }
        }
    }

    unsafe fn write(src: &Path, plan: &Plan) -> windows::core::Result<()> {
        unsafe {
            let wic = factory()?;
            let picture = load(&wic, src, plan.max, plan.turn)?;

            let (container, pixels, source): (GUID, GUID, IWICBitmapSource) = match plan.format {
                Format::Png => {
                    let conv = wic.CreateFormatConverter()?;
                    conv.Initialize(&picture, &GUID_WICPixelFormat32bppBGRA, WICBitmapDitherTypeNone, None, 0.0, WICBitmapPaletteTypeCustom)?;
                    (GUID_ContainerFormatPng, GUID_WICPixelFormat32bppBGRA, conv.cast()?)
                }
                Format::Jpg => {
                    // JPEG has no see-through: lay the picture on white, the
                    // way it would look on a page, rather than on black
                    let (w, h, px) = on_white(&wic, &picture)?;
                    let stride = (w * 3 + 3) & !3;
                    let mut rgb = vec![0u8; stride as usize * h as usize];
                    for y in 0..h as usize {
                        for x in 0..w as usize {
                            let s = (y * w as usize + x) * 4;
                            let d = y * stride as usize + x * 3;
                            rgb[d..d + 3].copy_from_slice(&px[s..s + 3]);
                        }
                    }
                    let bmp = wic.CreateBitmapFromMemory(w, h, &GUID_WICPixelFormat24bppBGR, stride, &rgb)?;
                    (GUID_ContainerFormatJpeg, GUID_WICPixelFormat24bppBGR, bmp.cast()?)
                }
            };
            let (mut w, mut h) = (0u32, 0u32);
            source.GetSize(&mut w, &mut h)?;

            // nothing is copied from the original but its pixels: no camera,
            // place or date details come along
            let stream = wic.CreateStream()?;
            stream.InitializeFromFilename(&HSTRING::from(plan.out.as_os_str()), GENERIC_WRITE.0)?;
            let encoder = wic.CreateEncoder(&container, std::ptr::null())?;
            encoder.Initialize(&stream, WICBitmapEncoderNoCache)?;
            let mut target = None;
            let mut props = None;
            encoder.CreateNewFrame(&mut target, &mut props)?;
            let target = target.ok_or_else(windows::core::Error::empty)?;
            if let (Format::Jpg, Some(bag)) = (plan.format, props.as_ref()) {
                let name = PROPBAG2 { pstrName: PWSTR(w!("ImageQuality").as_ptr() as *mut _), ..Default::default() };
                let _ = bag.Write(1, &name, &VARIANT::from(plan.quality));
            }
            target.Initialize(props.as_ref())?;
            target.SetSize(w, h)?;
            let mut fmt = pixels;
            target.SetPixelFormat(&mut fmt)?;
            target.WriteSource(&source, std::ptr::null())?;
            target.Commit()?;
            encoder.Commit()
        }
    }

    /// The EXIF orientation of a photo, as the turn that puts it upright.
    unsafe fn orientation(frame: &IWICBitmapFrameDecode) -> WICBitmapTransformOptions {
        unsafe {
            let Ok(reader) = frame.GetMetadataQueryReader() else {
                return WICBitmapTransformRotate0;
            };
            let mut code = 1u32;
            for q in [w!("/app1/ifd/{ushort=274}"), w!("/ifd/{ushort=274}")] {
                let mut value = PROPVARIANT::default();
                if reader.GetMetadataByName(q, &mut value).is_ok() {
                    let v = &value.Anonymous.Anonymous;
                    code = match v.vt {
                        VT_UI2 => v.Anonymous.uiVal as u32,
                        VT_UI4 => v.Anonymous.ulVal,
                        _ => 1,
                    };
                    let _ = PropVariantClear(&mut value);
                    break;
                }
            }
            match code {
                2 => WICBitmapTransformFlipHorizontal,
                3 => WICBitmapTransformRotate180,
                4 => WICBitmapTransformFlipVertical,
                5 => WICBitmapTransformOptions(WICBitmapTransformRotate90.0 | WICBitmapTransformFlipHorizontal.0),
                6 => WICBitmapTransformRotate90,
                7 => WICBitmapTransformOptions(WICBitmapTransformRotate270.0 | WICBitmapTransformFlipHorizontal.0),
                8 => WICBitmapTransformRotate270,
                _ => WICBitmapTransformRotate0,
            }
        }
    }

    pub fn wallpaper(path: &Path) -> Result<(), String> {
        use windows::Win32::UI::WindowsAndMessaging::{
            SystemParametersInfoW, SPIF_SENDCHANGE, SPIF_UPDATEINIFILE, SPI_SETDESKWALLPAPER,
        };
        let wide: Vec<u16> = path.as_os_str().encode_wide_nul();
        unsafe {
            SystemParametersInfoW(
                SPI_SETDESKWALLPAPER,
                0,
                Some(wide.as_ptr() as *mut _),
                SPIF_UPDATEINIFILE | SPIF_SENDCHANGE,
            )
        }
        .map_err(|e| e.message())
    }

    trait Wide {
        fn encode_wide_nul(&self) -> Vec<u16>;
    }
    impl Wide for std::ffi::OsStr {
        fn encode_wide_nul(&self) -> Vec<u16> {
            use std::os::windows::ffi::OsStrExt;
            self.encode_wide().chain(Some(0)).collect()
        }
    }
}

#[cfg(not(windows))]
mod native {
    use std::path::{Path, PathBuf};

    use super::Plan;
    use crate::screen::Image;

    pub fn picture(_src: &Path, _plan: &Plan) -> Result<PathBuf, String> {
        Err("unsupported".into())
    }
    pub fn pixels(_src: &Path) -> Result<Image, String> {
        Err("unsupported".into())
    }
    pub fn wallpaper(_path: &Path) -> Result<(), String> {
        Err("unsupported".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("widgeto-bench-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn fit_keeps_small_pictures_and_shrinks_large_ones() {
        assert_eq!(fit(800, 600, Some(1280)), (800, 600));
        assert_eq!(fit(4000, 3000, Some(1280)), (1280, 960));
        assert_eq!(fit(3000, 4000, Some(1280)), (960, 1280));
        assert_eq!(fit(4000, 3000, None), (4000, 3000));
        assert_eq!(fit(5000, 1, Some(100)), (100, 1));
    }

    #[test]
    fn free_name_never_overwrites() {
        let dir = scratch("names");
        assert_eq!(free_name(&dir, "a", "zip"), dir.join("a.zip"));
        std::fs::write(dir.join("a.zip"), b"").unwrap();
        assert_eq!(free_name(&dir, "a", "zip"), dir.join("a (2).zip"));
        std::fs::write(dir.join("a (2).zip"), b"").unwrap();
        assert_eq!(free_name(&dir, "a", "zip"), dir.join("a (3).zip"));
        std::fs::create_dir(dir.join("box")).unwrap();
        assert_eq!(free_name(&dir, "box", ""), dir.join("box (2)"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn plans_names_and_formats() {
        let dir = scratch("plans");
        let photo = dir.join("photo.JPG");
        let p = plan(&photo, Job::Resize { max: 1280 });
        assert_eq!((p.out, p.format, p.max), (dir.join("photo (1280px).jpg"), Format::Jpg, Some(1280)));
        let p = plan(&dir.join("shot.webp"), Job::Clean);
        assert_eq!((p.out, p.format), (dir.join("shot (clean).png"), Format::Png));
        let p = plan(&dir.join("shot.png"), Job::Convert { to: Format::Jpg });
        assert_eq!((p.out, p.format), (dir.join("shot.jpg"), Format::Jpg));
        let p = plan(&dir.join("shot.png"), Job::Compress);
        assert_eq!((p.out, p.format, p.max), (dir.join("shot (compressed).jpg"), Format::Jpg, Some(COMPRESS_MAX)));
        let p = plan(&photo, Job::Rotate { right: false });
        assert_eq!((p.out, p.turn), (dir.join("photo (rotated).jpg"), Some(false)));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn jobs_read_from_the_page() {
        let job: Job = serde_json::from_str(r#"{"kind":"convert","to":"jpg"}"#).unwrap();
        assert_eq!(job, Job::Convert { to: Format::Jpg });
        let job: Job = serde_json::from_str(r#"{"kind":"compress"}"#).unwrap();
        assert_eq!(job, Job::Compress);
        let job: Job = serde_json::from_str(r#"{"kind":"rotate","right":true}"#).unwrap();
        assert_eq!(job, Job::Rotate { right: true });
    }

    #[test]
    fn describes_files_folders_and_missing_paths() {
        let dir = scratch("info");
        std::fs::write(dir.join("note.txt"), b"hello").unwrap();
        let file = describe(&dir.join("note.txt").to_string_lossy());
        assert!(file.exists && !file.dir);
        assert_eq!((file.name.as_str(), file.bytes), ("note.txt", 5));
        let folder = describe(&dir.to_string_lossy());
        assert!(folder.exists && folder.dir);
        let gone = describe(&dir.join("nope.txt").to_string_lossy());
        assert!(!gone.exists);
        assert_eq!(gone.name, "nope.txt");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn reads_text_but_not_binaries() {
        let dir = scratch("text");
        std::fs::write(dir.join("a.md"), "\u{FEFF}# Title\nbody").unwrap();
        assert_eq!(read_text(&dir.join("a.md"), Some(ASK_CHARS)).unwrap(), "# Title\nbody");
        std::fs::write(dir.join("b.bin"), [1u8, 0, 2, 3]).unwrap();
        assert!(read_text(&dir.join("b.bin"), None).is_err());
        let long = "x".repeat(ASK_CHARS + 10);
        std::fs::write(dir.join("c.txt"), &long).unwrap();
        assert_eq!(read_text(&dir.join("c.txt"), Some(ASK_CHARS)).unwrap().chars().count(), ASK_CHARS + 2);
        assert_eq!(read_text(&dir.join("c.txt"), None).unwrap(), long);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn hashes_a_file() {
        let dir = scratch("hash");
        std::fs::write(dir.join("abc.txt"), "abc").unwrap();
        assert_eq!(
            hash(&dir.join("abc.txt")).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn zips_and_unzips_files_and_folders() {
        let dir = scratch("zip");
        std::fs::write(dir.join("one.txt"), "one").unwrap();
        std::fs::create_dir_all(dir.join("box/inner")).unwrap();
        std::fs::write(dir.join("box/two.txt"), "two").unwrap();
        std::fs::write(dir.join("box/inner/three.txt"), "three").unwrap();

        let single = zip_paths(&[dir.join("one.txt")]).unwrap();
        assert_eq!(single, dir.join("one.zip"));

        let out = zip_paths(&[dir.join("one.txt"), dir.join("box")]).unwrap();
        assert_eq!(out, dir.join("Archive.zip"));
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&out).unwrap()).unwrap();
        let mut names: Vec<String> = (0..archive.len()).map(|i| archive.by_index(i).unwrap().name().to_string()).collect();
        names.sort();
        assert_eq!(names, ["box/", "box/inner/", "box/inner/three.txt", "box/two.txt", "one.txt"]);

        let folder = unzip(&out).unwrap();
        assert_eq!(folder, dir.join("Archive"));
        assert_eq!(std::fs::read_to_string(folder.join("box/inner/three.txt")).unwrap(), "three");
        // a second time lands beside the first, never over it
        assert_eq!(unzip(&out).unwrap(), dir.join("Archive (2)"));
        assert!(unzip(&dir.join("one.txt")).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(windows)]
    #[test]
    fn converts_shrinks_compresses_and_turns_a_picture() {
        let dir = scratch("image");
        // a 40 x 20 PNG, half see-through
        let src = dir.join("pic.png");
        {
            let file = std::fs::File::create(&src).unwrap();
            let mut enc = png::Encoder::new(file, 40, 20);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            let mut w = enc.write_header().unwrap();
            let px: Vec<u8> = (0..40 * 20).flat_map(|i| [200, 30, 30, if i % 2 == 0 { 255 } else { 0 }]).collect();
            w.write_image_data(&px).unwrap();
        }
        let run = |job| {
            let (tx, rx) = std::sync::mpsc::channel();
            let src = src.clone();
            std::thread::spawn(move || {
                unsafe {
                    let _ = windows::Win32::System::Com::CoInitializeEx(
                        None,
                        windows::Win32::System::Com::COINIT_APARTMENTTHREADED,
                    );
                }
                tx.send(native::picture(&src, &plan(&src, job))).unwrap();
            });
            rx.recv().unwrap()
        };
        let size = |p: &Path| {
            let decoder = png::Decoder::new(std::io::BufReader::new(std::fs::File::open(p).unwrap()));
            let info = decoder.read_info().unwrap();
            (info.info().width, info.info().height)
        };
        let jpg = run(Job::Convert { to: Format::Jpg }).unwrap();
        assert_eq!(jpg, dir.join("pic.jpg"));
        assert!(std::fs::read(&jpg).unwrap().starts_with(&[0xFF, 0xD8]));
        let small = run(Job::Resize { max: 10 }).unwrap();
        assert_eq!((small.clone(), size(&small)), (dir.join("pic (10px).png"), (10, 5)));
        let turned = run(Job::Rotate { right: true }).unwrap();
        assert_eq!(size(&turned), (20, 40));
        let packed = run(Job::Compress).unwrap();
        assert!(std::fs::read(&packed).unwrap().starts_with(&[0xFF, 0xD8]));
        let _ = std::fs::remove_dir_all(dir);
    }
}
