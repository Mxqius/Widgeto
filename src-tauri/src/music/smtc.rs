//! The player's place in Windows' own media controls: the flyout by the
//! volume, the lock screen and the media keys on the keyboard.
//!
//! The webview's built-in media session is switched off (see `tune_webview`),
//! so the player publishes itself here instead, tied to the manager window
//! that hosts it. Button presses come back to the player as `player:cmd`.

use serde::Deserialize;
use tauri::AppHandle;

#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SmtcNow {
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    /// the cover, by its name in the art cache
    pub art: Option<String>,
    pub playing: bool,
    /// seconds
    pub position: f64,
    pub duration: f64,
    pub can_prev: bool,
    pub can_next: bool,
}

#[tauri::command]
pub fn music_smtc_update(app: AppHandle, now: SmtcNow) {
    #[cfg(windows)]
    imp::update(app, Some(now));
    #[cfg(not(windows))]
    let _ = (app, now);
}

#[tauri::command]
pub fn music_smtc_clear(app: AppHandle) {
    #[cfg(windows)]
    imp::update(app, None);
    #[cfg(not(windows))]
    let _ = app;
}

#[cfg(windows)]
mod imp {
    use super::SmtcNow;
    use std::cell::RefCell;
    use tauri::{AppHandle, Emitter, Manager};
    use windows::core::{factory, HSTRING};
    use windows::Foundation::{TimeSpan, TypedEventHandler};
    use windows::Media::{
        MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs, SystemMediaTransportControls,
        SystemMediaTransportControlsButton, SystemMediaTransportControlsButtonPressedEventArgs,
        SystemMediaTransportControlsTimelineProperties,
    };
    use windows::Storage::StorageFile;
    use windows::Storage::Streams::RandomAccessStreamReference;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::ISystemMediaTransportControlsInterop;

    struct Held {
        smtc: SystemMediaTransportControls,
        /// what the flyout shows now, so a position tick does not redo the cover
        shown: Option<(String, Option<String>, Option<String>, Option<String>)>,
    }

    thread_local! {
        // only ever touched on the main thread, which owns the manager window
        static HELD: RefCell<Option<Held>> = const { RefCell::new(None) };
    }

    const TICKS: f64 = 10_000_000.0;
    fn span(secs: f64) -> TimeSpan {
        TimeSpan { Duration: (secs.max(0.0) * TICKS) as i64 }
    }

    fn create(app: &AppHandle) -> windows::core::Result<SystemMediaTransportControls> {
        let hwnd = app
            .get_webview_window("main")
            .and_then(|w| w.hwnd().ok())
            .map(|h| HWND(h.0))
            .ok_or_else(|| windows::core::Error::from(windows::Win32::Foundation::E_FAIL))?;
        let interop = factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()?;
        let smtc: SystemMediaTransportControls = unsafe { interop.GetForWindow(hwnd)? };
        smtc.SetIsPlayEnabled(true)?;
        smtc.SetIsPauseEnabled(true)?;
        smtc.SetIsStopEnabled(true)?;

        let a = app.clone();
        smtc.ButtonPressed(&TypedEventHandler::<SystemMediaTransportControls, SystemMediaTransportControlsButtonPressedEventArgs>::new(
            move |_, args| {
                if let Some(args) = args.as_ref() {
                    let kind = match args.Button()? {
                        SystemMediaTransportControlsButton::Play => "resume",
                        SystemMediaTransportControlsButton::Pause => "pause",
                        SystemMediaTransportControlsButton::Stop => "pause",
                        SystemMediaTransportControlsButton::Next => "next",
                        SystemMediaTransportControlsButton::Previous => "prev",
                        _ => return Ok(()),
                    };
                    let _ = a.emit("player:cmd", serde_json::json!({ "type": kind }));
                }
                Ok(())
            },
        ))?;
        let a = app.clone();
        smtc.PlaybackPositionChangeRequested(&TypedEventHandler::<SystemMediaTransportControls, PlaybackPositionChangeRequestedEventArgs>::new(
            move |_, args| {
                if let Some(args) = args.as_ref() {
                    let secs = args.RequestedPlaybackPosition()?.Duration as f64 / TICKS;
                    let _ = a.emit("player:cmd", serde_json::json!({ "type": "seek", "sec": secs }));
                }
                Ok(())
            },
        ))?;
        Ok(smtc)
    }

    fn apply(app: &AppHandle, held: &mut Held, now: &SmtcNow) -> windows::core::Result<()> {
        let s = &held.smtc;
        s.SetIsEnabled(true)?;
        s.SetIsNextEnabled(now.can_next)?;
        s.SetIsPreviousEnabled(now.can_prev)?;
        s.SetPlaybackStatus(if now.playing { MediaPlaybackStatus::Playing } else { MediaPlaybackStatus::Paused })?;

        let key = (now.title.clone(), now.artist.clone(), now.album.clone(), now.art.clone());
        if held.shown.as_ref() != Some(&key) {
            let d = s.DisplayUpdater()?;
            d.ClearAll()?;
            d.SetType(MediaPlaybackType::Music)?;
            let m = d.MusicProperties()?;
            m.SetTitle(&HSTRING::from(&now.title))?;
            m.SetArtist(&HSTRING::from(now.artist.as_deref().unwrap_or("")))?;
            m.SetAlbumTitle(&HSTRING::from(now.album.as_deref().unwrap_or("")))?;
            if let Some(path) = now.art.as_deref().and_then(|k| super::super::art_path(app, k)) {
                let file = pollster::block_on(StorageFile::GetFileFromPathAsync(&HSTRING::from(path.as_os_str()))?)?;
                d.SetThumbnail(&RandomAccessStreamReference::CreateFromFile(&file)?)?;
            }
            d.Update()?;
            held.shown = Some(key);
        }

        let tl = SystemMediaTransportControlsTimelineProperties::new()?;
        tl.SetStartTime(span(0.0))?;
        tl.SetMinSeekTime(span(0.0))?;
        tl.SetEndTime(span(now.duration))?;
        tl.SetMaxSeekTime(span(now.duration))?;
        tl.SetPosition(span(now.position.min(now.duration.max(0.0))))?;
        s.UpdateTimelineProperties(&tl)?;
        Ok(())
    }

    pub fn update(app: AppHandle, now: Option<SmtcNow>) {
        let a = app.clone();
        let _ = app.run_on_main_thread(move || {
            HELD.with(|cell| {
                let mut slot = cell.borrow_mut();
                match now {
                    Some(now) => {
                        if slot.is_none() {
                            match create(&a) {
                                Ok(smtc) => *slot = Some(Held { smtc, shown: None }),
                                Err(_) => return,
                            }
                        }
                        if let Some(held) = slot.as_mut() {
                            let _ = apply(&a, held, &now);
                        }
                    }
                    None => {
                        if let Some(held) = slot.as_mut() {
                            let _ = held.smtc.DisplayUpdater().and_then(|d| {
                                d.ClearAll()?;
                                d.Update()
                            });
                            let _ = held.smtc.SetPlaybackStatus(MediaPlaybackStatus::Closed);
                            let _ = held.smtc.SetIsEnabled(false);
                            held.shown = None;
                        }
                    }
                }
            });
        });
    }
}
