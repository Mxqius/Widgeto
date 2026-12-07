//! Offering Widgeto as a music player to Windows.
//!
//! Windows 10 and 11 never let an app make itself the default: an app
//! registers what it can open, and the user picks it in Settings > Default
//! apps. So this writes the per-user registration (no admin rights needed) —
//! a ProgId for the sound types, the "Open with" entries and the Capabilities
//! that put Widgeto on the Default apps page — then opens that page.
//!
//! Everything lives under HKCU and is removed again by `unregister`, and by
//! the installer's uninstall hook (`windows/hooks.nsh`).

use serde::Serialize;

/// The sound types offered; kept in step with `AUDIO_EXT`.
pub const EXTS: &[&str] = &["mp3", "flac", "m4a", "aac", "ogg", "oga", "opus", "wav", "weba"];
pub const PROG_ID: &str = "Widgeto.Audio";
const APP_KEY: &str = r"Software\Widgeto";
const CAPS_KEY: &str = r"Software\Widgeto\Capabilities";

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Standing {
    /// not offered to Windows
    None,
    /// offered, but another app opens music
    Registered,
    /// Widgeto opens music files
    Default,
}

#[tauri::command]
pub fn music_default_status() -> Standing {
    #[cfg(windows)]
    {
        imp::status()
    }
    #[cfg(not(windows))]
    Standing::None
}

/// Register, then open Windows' Default apps page on Widgeto, where the user
/// confirms.
#[tauri::command]
pub fn music_default_register() -> Result<(), String> {
    #[cfg(windows)]
    {
        imp::register()?;
        tauri_plugin_opener::open_url("ms-settings:defaultapps?registeredAppUser=Widgeto", None::<&str>)
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    Err("windows only".into())
}

#[tauri::command]
pub fn music_default_unregister() -> Result<(), String> {
    #[cfg(windows)]
    {
        imp::unregister();
        Ok(())
    }
    #[cfg(not(windows))]
    Ok(())
}

#[cfg(windows)]
mod imp {
    use super::*;
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::System::Registry::{
        RegDeleteKeyValueW, RegDeleteTreeW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ,
    };
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};

    fn set(key: &str, name: Option<&str>, value: &str) -> Result<(), String> {
        let data: Vec<u16> = value.encode_utf16().chain(std::iter::once(0)).collect();
        let name = name.map(HSTRING::from);
        let r = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                &HSTRING::from(key),
                name.as_ref().map(|n| PCWSTR(n.as_ptr())).unwrap_or(PCWSTR::null()),
                REG_SZ.0,
                Some(data.as_ptr() as *const core::ffi::c_void),
                (data.len() * 2) as u32,
            )
        };
        r.ok().map_err(|_| format!("couldn't write {key}"))
    }

    fn get(key: &str, name: &str) -> Option<String> {
        let mut buf = [0u16; 260];
        let mut size = (buf.len() * 2) as u32;
        let r = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                &HSTRING::from(key),
                &HSTRING::from(name),
                RRF_RT_REG_SZ,
                None,
                Some(buf.as_mut_ptr() as *mut core::ffi::c_void),
                Some(&mut size),
            )
        };
        if r.is_err() {
            return None;
        }
        let n = (size as usize / 2).saturating_sub(1).min(buf.len());
        Some(String::from_utf16_lossy(&buf[..n]))
    }

    fn exe() -> Result<(String, String), String> {
        let p = std::env::current_exe().map_err(|e| e.to_string())?;
        let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).ok_or("exe")?;
        Ok((p.to_string_lossy().into_owned(), name))
    }

    pub fn register() -> Result<(), String> {
        let (path, name) = exe()?;
        let open = format!("\"{path}\" --play \"%1\"");
        let icon = format!("\"{path}\",0");
        let classes = r"Software\Classes";

        // what the files are when Widgeto opens them
        let prog = format!(r"{classes}\{PROG_ID}");
        set(&prog, None, "Audio file")?;
        set(&prog, Some("FriendlyTypeName"), "Audio file")?;
        set(&format!(r"{prog}\DefaultIcon"), None, &icon)?;
        set(&format!(r"{prog}\shell\open"), Some("FriendlyAppName"), "Widgeto")?;
        set(&format!(r"{prog}\shell\open\command"), None, &open)?;

        // the app itself, for "Open with"
        let app = format!(r"{classes}\Applications\{name}");
        set(&app, Some("FriendlyAppName"), "Widgeto")?;
        set(&format!(r"{app}\shell\open\command"), None, &open)?;

        // what Settings > Default apps lists under Widgeto
        set(CAPS_KEY, Some("ApplicationName"), "Widgeto")?;
        set(CAPS_KEY, Some("ApplicationDescription"), "Plays your music from the Dynamic Island")?;
        set(CAPS_KEY, Some("ApplicationIcon"), &icon)?;
        for ext in EXTS {
            set(&format!(r"{CAPS_KEY}\FileAssociations"), Some(&format!(".{ext}")), PROG_ID)?;
            set(&format!(r"{classes}\.{ext}\OpenWithProgids"), Some(PROG_ID), "")?;
            set(&format!(r"{app}\SupportedTypes"), Some(&format!(".{ext}")), "")?;
        }
        set(r"Software\RegisteredApplications", Some("Widgeto"), CAPS_KEY)?;

        unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
        Ok(())
    }

    pub fn unregister() {
        let classes = r"Software\Classes";
        let name = exe().map(|(_, n)| n).unwrap_or_else(|_| "widgeto.exe".into());
        unsafe {
            for key in [format!(r"{classes}\{PROG_ID}"), format!(r"{classes}\Applications\{name}"), APP_KEY.to_string()] {
                let _ = RegDeleteTreeW(HKEY_CURRENT_USER, &HSTRING::from(key));
            }
            let _ = RegDeleteKeyValueW(HKEY_CURRENT_USER, &HSTRING::from(r"Software\RegisteredApplications"), &HSTRING::from("Widgeto"));
            for ext in EXTS {
                let _ = RegDeleteKeyValueW(
                    HKEY_CURRENT_USER,
                    &HSTRING::from(format!(r"{classes}\.{ext}\OpenWithProgids")),
                    &HSTRING::from(PROG_ID),
                );
            }
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        }
    }

    pub fn status() -> Standing {
        // newer Windows 11 builds keep the choice under UserChoiceLatest
        let base = r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.mp3";
        let chosen = get(&format!(r"{base}\UserChoiceLatest"), "ProgId").or_else(|| get(&format!(r"{base}\UserChoice"), "ProgId"));
        if chosen.as_deref() == Some(PROG_ID) {
            return Standing::Default;
        }
        if get(CAPS_KEY, "ApplicationName").is_some() {
            Standing::Registered
        } else {
            Standing::None
        }
    }
}
