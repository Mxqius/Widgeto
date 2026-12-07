//! The island's Quick toggles: keep the PC awake, screen brightness, the
//! Wi-Fi and Bluetooth radios, and dark mode.
//!
//! Each one is read fresh when the tab opens rather than watched, because they
//! change rarely and mostly from here. Anything this PC doesn't have (no
//! Bluetooth radio, a desktop monitor that ignores DDC/CI) comes back as
//! `None`, and the tab leaves that control out instead of showing a dead one.

use serde::Serialize;

/// Whether the PC is being kept awake, and until when.
#[derive(Clone, Copy, Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Awake {
    pub on: bool,
    /// milliseconds since the epoch; `None` while on means until turned off
    pub until: Option<u64>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Toggles {
    pub awake: Awake,
    pub wifi: Option<bool>,
    pub bluetooth: Option<bool>,
    /// apps and Windows itself in dark mode
    pub dark: Option<bool>,
    /// 0–100, of the first display that can be dimmed from here
    pub brightness: Option<u8>,
}

async fn off_main<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn toggles_read() -> Result<Toggles, String> {
    off_main(|| {
        #[cfg(windows)]
        {
            let (wifi, bluetooth) = native::radios::read();
            return Ok(Toggles {
                awake: awake::state(),
                wifi,
                bluetooth,
                dark: native::theme::dark(),
                brightness: native::brightness::read(),
            });
        }
        #[allow(unreachable_code)]
        Ok(Toggles { awake: awake::state(), ..Default::default() })
    })
    .await
}

/// Keep awake on for `minutes` (or until turned off, when `None`), or off.
#[tauri::command]
pub fn toggles_awake(on: bool, minutes: Option<u32>) -> Awake {
    awake::set(on, minutes)
}

/// Turns a radio on or off; returns its state afterwards.
#[tauri::command]
pub async fn toggles_radio(kind: String, on: bool) -> Result<bool, String> {
    off_main(move || {
        #[cfg(windows)]
        return native::radios::set(&kind, on);
        #[allow(unreachable_code)]
        Err(format!("no {kind} radio here"))
    })
    .await
}

#[tauri::command]
pub async fn toggles_dark(on: bool) -> Result<bool, String> {
    off_main(move || {
        #[cfg(windows)]
        return native::theme::set_dark(on);
        #[allow(unreachable_code)]
        Err("dark mode is Windows-only for now".into())
    })
    .await
}

/// Sets every display that can be dimmed from here; returns the new level.
#[tauri::command]
pub async fn toggles_brightness(percent: u8) -> Result<u8, String> {
    off_main(move || {
        #[cfg(windows)]
        return native::brightness::set(percent.min(100));
        #[allow(unreachable_code)]
        Err("brightness is Windows-only for now".into())
    })
    .await
}

/* ------------------------------------------------------------- keep awake */

/// Windows ties "don't sleep" to the thread that asked for it and drops it
/// when that thread ends, so one long-lived thread holds the request and
/// lets it go when its time is up.
mod awake {
    use super::Awake;
    use std::sync::mpsc::{self, RecvTimeoutError, Sender};
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    /// What the holder thread is told: off, on for good, or on until then.
    type Want = Option<Option<Instant>>;

    fn state_cell() -> &'static Mutex<Awake> {
        static S: OnceLock<Mutex<Awake>> = OnceLock::new();
        S.get_or_init(Default::default)
    }

    fn holder() -> &'static Mutex<Sender<Want>> {
        static H: OnceLock<Mutex<Sender<Want>>> = OnceLock::new();
        H.get_or_init(|| {
            let (tx, rx) = mpsc::channel::<Want>();
            std::thread::spawn(move || {
                let mut want: Want = None;
                loop {
                    let next = match want {
                        Some(Some(until)) => match rx.recv_timeout(until.saturating_duration_since(Instant::now())) {
                            Ok(w) => w,
                            Err(RecvTimeoutError::Timeout) => {
                                // time's up
                                if let Ok(mut s) = state_cell().lock() {
                                    *s = Awake::default();
                                }
                                None
                            }
                            Err(RecvTimeoutError::Disconnected) => return,
                        },
                        _ => match rx.recv() {
                            Ok(w) => w,
                            Err(_) => return,
                        },
                    };
                    want = next;
                    hold(want.is_some());
                }
            });
            Mutex::new(tx)
        })
    }

    fn hold(on: bool) {
        #[cfg(windows)]
        unsafe {
            use windows::Win32::System::Power::{
                SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
            };
            let flags = if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED } else { ES_CONTINUOUS };
            SetThreadExecutionState(flags);
        }
        #[cfg(not(windows))]
        let _ = on;
    }

    pub fn state() -> Awake {
        state_cell().lock().map(|s| *s).unwrap_or_default()
    }

    pub fn set(on: bool, minutes: Option<u32>) -> Awake {
        let for_how_long = minutes.filter(|m| *m > 0).map(|m| Duration::from_secs(u64::from(m) * 60));
        let next = if !on {
            Awake::default()
        } else {
            let until = for_how_long.map(|d| {
                let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
                (now + d).as_millis() as u64
            });
            Awake { on: true, until }
        };
        // recorded before the holder hears of it, so a read straight after
        // this returns already agrees
        if let Ok(mut s) = state_cell().lock() {
            *s = next;
        }
        let want: Want = on.then(|| for_how_long.map(|d| Instant::now() + d));
        if let Ok(tx) = holder().lock() {
            let _ = tx.send(want);
        }
        next
    }
}

/* ------------------------------------------------------------------ native */

#[cfg(windows)]
mod native {
    /// Wi-Fi and Bluetooth, through the same radio API as Windows' own
    /// quick settings.
    pub mod radios {
        use windows::Devices::Radios::{Radio, RadioAccessStatus, RadioKind, RadioState};

        fn all() -> Vec<Radio> {
            let Ok(op) = Radio::GetRadiosAsync() else { return Vec::new() };
            pollster::block_on(op).map(|v| v.into_iter().collect()).unwrap_or_default()
        }

        fn kind_of(name: &str) -> Option<RadioKind> {
            match name {
                "wifi" => Some(RadioKind::WiFi),
                "bluetooth" => Some(RadioKind::Bluetooth),
                _ => None,
            }
        }

        /// (Wi-Fi, Bluetooth); `None` for one this PC doesn't have.
        pub fn read() -> (Option<bool>, Option<bool>) {
            let radios = all();
            let on = |kind: RadioKind| {
                let mine: Vec<_> = radios.iter().filter(|r| r.Kind().ok() == Some(kind)).collect();
                if mine.is_empty() {
                    return None;
                }
                Some(mine.iter().any(|r| r.State().ok() == Some(RadioState::On)))
            };
            (on(RadioKind::WiFi), on(RadioKind::Bluetooth))
        }

        pub fn set(name: &str, on: bool) -> Result<bool, String> {
            let kind = kind_of(name).ok_or_else(|| format!("unknown radio {name}"))?;
            // desktop apps are normally allowed; asking is what makes it so
            if let Ok(op) = Radio::RequestAccessAsync() {
                if let Ok(access) = pollster::block_on(op) {
                    if access != RadioAccessStatus::Allowed {
                        return Err("Windows didn't allow changing the radio".into());
                    }
                }
            }
            let want = if on { RadioState::On } else { RadioState::Off };
            let mut any = false;
            for r in all().iter().filter(|r| r.Kind().ok() == Some(kind)) {
                any = true;
                let op = r.SetStateAsync(want).map_err(|e| e.to_string())?;
                let access = pollster::block_on(op).map_err(|e| e.to_string())?;
                if access != RadioAccessStatus::Allowed {
                    return Err("Windows didn't allow changing the radio".into());
                }
            }
            if !any {
                return Err(format!("no {name} radio here"));
            }
            let (wifi, bt) = read();
            Ok(if kind == RadioKind::WiFi { wifi } else { bt }.unwrap_or(on))
        }
    }

    /// Light or dark, for apps and for Windows itself, the way Settings sets
    /// it: two values under Personalize, then a broadcast so open windows
    /// repaint.
    pub mod theme {
        use windows::core::{w, HSTRING};
        use windows::Win32::Foundation::{LPARAM, WPARAM};
        use windows::Win32::System::Registry::{
            RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_DWORD, RRF_RT_REG_DWORD,
        };
        use windows::Win32::UI::WindowsAndMessaging::{
            SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
        };

        const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";

        fn read(value: &str) -> Option<u32> {
            let mut data: u32 = 0;
            let mut size = 4u32;
            let r = unsafe {
                RegGetValueW(
                    HKEY_CURRENT_USER,
                    &HSTRING::from(KEY),
                    &HSTRING::from(value),
                    RRF_RT_REG_DWORD,
                    None,
                    Some(&mut data as *mut u32 as *mut core::ffi::c_void),
                    Some(&mut size),
                )
            };
            r.is_ok().then_some(data)
        }

        fn write(value: &str, data: u32) -> Result<(), String> {
            let r = unsafe {
                RegSetKeyValueW(
                    HKEY_CURRENT_USER,
                    &HSTRING::from(KEY),
                    &HSTRING::from(value),
                    REG_DWORD.0,
                    Some(&data as *const u32 as *const core::ffi::c_void),
                    4,
                )
            };
            if r.is_ok() {
                Ok(())
            } else {
                Err(format!("couldn't change {value}"))
            }
        }

        /// Apps are what people mean by dark mode; light is the default when unset.
        pub fn dark() -> Option<bool> {
            Some(read("AppsUseLightTheme").unwrap_or(1) == 0)
        }

        pub fn set_dark(on: bool) -> Result<bool, String> {
            let light = u32::from(!on);
            write("AppsUseLightTheme", light)?;
            write("SystemUsesLightTheme", light)?;
            unsafe {
                let _ = SendMessageTimeoutW(
                    HWND_BROADCAST,
                    WM_SETTINGCHANGE,
                    WPARAM(0),
                    LPARAM(w!("ImmersiveColorSet").as_ptr() as isize),
                    SMTO_ABORTIFHUNG,
                    300,
                    None,
                );
            }
            Ok(dark().unwrap_or(on))
        }
    }

    /// A laptop's own screen through WMI; external monitors over DDC/CI,
    /// which most of them speak and some switch off in their menus.
    pub mod brightness {
        use windows::core::{w, BSTR, PCWSTR};
        use windows::Win32::Devices::Display::{
            DestroyPhysicalMonitors, GetMonitorBrightness, GetNumberOfPhysicalMonitorsFromHMONITOR,
            GetPhysicalMonitorsFromHMONITOR, SetMonitorBrightness, PHYSICAL_MONITOR,
        };
        use windows::Win32::Foundation::{LPARAM, RECT};
        use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, HDC, HMONITOR};
        use windows::Win32::System::Com::{
            CoCreateInstance, CoInitializeEx, CoSetProxyBlanket, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, EOAC_NONE,
            RPC_C_AUTHN_LEVEL_CALL, RPC_C_IMP_LEVEL_IMPERSONATE,
        };
        use windows::Win32::System::Variant::{VariantClear, VARIANT, VT_BSTR, VT_I4, VT_UI1};
        use windows::Win32::System::Wmi::{
            IWbemClassObject, IWbemLocator, IWbemServices, WbemLocator, WBEM_FLAG_FORWARD_ONLY,
            WBEM_FLAG_RETURN_IMMEDIATELY, WBEM_FLAG_RETURN_WBEM_COMPLETE, WBEM_GENERIC_FLAG_TYPE, WBEM_INFINITE,
        };

        /* ---------------------------------------------------- laptop panel */

        fn wmi() -> Option<IWbemServices> {
            unsafe {
                // harmless if this thread is already in the MTA
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                let locator: IWbemLocator = CoCreateInstance(&WbemLocator, None, CLSCTX_INPROC_SERVER).ok()?;
                let svc = locator
                    .ConnectServer(&BSTR::from(r"ROOT\WMI"), &BSTR::new(), &BSTR::new(), &BSTR::new(), 0, &BSTR::new(), None)
                    .ok()?;
                // RPC_C_AUTHN_WINNT, RPC_C_AUTHZ_NONE
                let _ = CoSetProxyBlanket(
                    &svc,
                    10,
                    0,
                    PCWSTR::null(),
                    RPC_C_AUTHN_LEVEL_CALL,
                    RPC_C_IMP_LEVEL_IMPERSONATE,
                    None,
                    EOAC_NONE,
                );
                Some(svc)
            }
        }

        fn rows(svc: &IWbemServices, query: &str) -> Vec<IWbemClassObject> {
            let mut out = Vec::new();
            let Ok(en) = (unsafe {
                svc.ExecQuery(
                    &BSTR::from("WQL"),
                    &BSTR::from(query),
                    WBEM_FLAG_FORWARD_ONLY | WBEM_FLAG_RETURN_IMMEDIATELY,
                    None,
                )
            }) else {
                return out;
            };
            loop {
                let mut row = [None];
                let mut n = 0u32;
                let hr = unsafe { en.Next(WBEM_INFINITE, &mut row, &mut n) };
                if hr.is_err() || n == 0 {
                    break;
                }
                if let Some(o) = row[0].take() {
                    out.push(o);
                }
            }
            out
        }

        fn get(o: &IWbemClassObject, name: PCWSTR) -> Option<VARIANT> {
            let mut v = VARIANT::default();
            unsafe { o.Get(name, 0, &mut v, None, None) }.ok()?;
            Some(v)
        }

        fn panel_read() -> Option<u8> {
            let svc = wmi()?;
            let row = rows(&svc, "SELECT CurrentBrightness FROM WmiMonitorBrightness WHERE Active=TRUE")
                .into_iter()
                .next()?;
            let mut v = get(&row, w!("CurrentBrightness"))?;
            let out = unsafe {
                let inner = &v.Anonymous.Anonymous;
                (inner.vt == VT_UI1).then(|| inner.Anonymous.bVal)
            };
            unsafe {
                let _ = VariantClear(&mut v);
            }
            out
        }

        fn int(vt: windows::Win32::System::Variant::VARENUM, set: impl FnOnce(&mut VARIANT)) -> VARIANT {
            let mut v = VARIANT::default();
            unsafe {
                (*v.Anonymous.Anonymous).vt = vt;
            }
            set(&mut v);
            v
        }

        /// `false` when there is no laptop panel to set.
        fn panel_set(percent: u8) -> Result<bool, String> {
            let Some(svc) = wmi() else { return Ok(false) };
            let paths: Vec<BSTR> = rows(&svc, "SELECT * FROM WmiMonitorBrightnessMethods WHERE Active=TRUE")
                .iter()
                .filter_map(|o| {
                    let mut v = get(o, w!("__PATH"))?;
                    let path = unsafe {
                        let inner = &v.Anonymous.Anonymous;
                        (inner.vt == VT_BSTR).then(|| (*inner.Anonymous.bstrVal).clone())
                    };
                    unsafe {
                        let _ = VariantClear(&mut v);
                    }
                    path
                })
                .collect();
            if paths.is_empty() {
                return Ok(false);
            }
            unsafe {
                let mut class = None;
                svc.GetObject(
                    &BSTR::from("WmiMonitorBrightnessMethods"),
                    WBEM_FLAG_RETURN_WBEM_COMPLETE,
                    None,
                    Some(&mut class),
                    None,
                )
                .map_err(|e| e.to_string())?;
                let class: IWbemClassObject = class.ok_or("no brightness class")?;
                let mut signature = None;
                class
                    .GetMethod(w!("WmiSetBrightness"), 0, &mut signature, std::ptr::null_mut())
                    .map_err(|e| e.to_string())?;
                let params = signature.ok_or("no brightness method")?.SpawnInstance(0).map_err(|e| e.to_string())?;
                let timeout = int(VT_I4, |v| (*v.Anonymous.Anonymous).Anonymous.lVal = 0);
                let level = int(VT_UI1, |v| (*v.Anonymous.Anonymous).Anonymous.bVal = percent);
                params.Put(w!("Timeout"), 0, &timeout, 0).map_err(|e| e.to_string())?;
                params.Put(w!("Brightness"), 0, &level, 0).map_err(|e| e.to_string())?;
                for path in &paths {
                    svc.ExecMethod(
                        path,
                        &BSTR::from("WmiSetBrightness"),
                        WBEM_GENERIC_FLAG_TYPE(0),
                        None,
                        &params,
                        None,
                        None,
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
            Ok(true)
        }

        /* ------------------------------------------------ external, DDC/CI */

        /// Every physical monitor; destroyed again by `release`.
        fn physical() -> Vec<PHYSICAL_MONITOR> {
            unsafe extern "system" fn each(m: HMONITOR, _: HDC, _: *mut RECT, out: LPARAM) -> windows::core::BOOL {
                let out = &mut *(out.0 as *mut Vec<HMONITOR>);
                out.push(m);
                true.into()
            }
            let mut monitors: Vec<HMONITOR> = Vec::new();
            unsafe {
                let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM(&mut monitors as *mut _ as isize));
            }
            let mut out = Vec::new();
            for m in monitors {
                let mut n = 0u32;
                if unsafe { GetNumberOfPhysicalMonitorsFromHMONITOR(m, &mut n) }.is_err() || n == 0 {
                    continue;
                }
                let mut list = vec![PHYSICAL_MONITOR::default(); n as usize];
                if unsafe { GetPhysicalMonitorsFromHMONITOR(m, &mut list) }.is_ok() {
                    out.extend(list);
                }
            }
            out
        }

        fn release(list: &[PHYSICAL_MONITOR]) {
            if !list.is_empty() {
                unsafe {
                    let _ = DestroyPhysicalMonitors(list);
                }
            }
        }

        /// DDC/CI is a slow serial link, and a monitor that was asked something
        /// a moment ago often drops the next command; a short pause and another
        /// try is what every brightness tool ends up doing.
        fn ddc_retry<T>(mut f: impl FnMut() -> Option<T>) -> Option<T> {
            for attempt in 0..DDC_TRIES {
                if attempt > 0 {
                    std::thread::sleep(DDC_PAUSE);
                }
                if let Some(v) = f() {
                    return Some(v);
                }
            }
            None
        }
        const DDC_TRIES: u32 = 4;
        const DDC_PAUSE: std::time::Duration = std::time::Duration::from_millis(60);

        /// (min, current, max) of one monitor, if it answers.
        fn ddc_read(pm: &PHYSICAL_MONITOR) -> Option<(u32, u32, u32)> {
            ddc_retry(|| {
                let (mut lo, mut now, mut hi) = (0u32, 0u32, 0u32);
                let ok = unsafe { GetMonitorBrightness(pm.hPhysicalMonitor, &mut lo, &mut now, &mut hi) };
                (ok != 0 && hi > lo).then_some((lo, now, hi))
            })
        }

        fn to_percent((lo, now, hi): (u32, u32, u32)) -> u8 {
            (((now.saturating_sub(lo)) as f64 / (hi - lo) as f64) * 100.0).round().clamp(0.0, 100.0) as u8
        }

        /* ---------------------------------------------------------- both */

        /// One conversation with the displays at a time: a read from the tab
        /// and a change from the slider crossing on the DDC/CI link make the
        /// monitor drop both, and every retry adds to how long the tab waits.
        fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
            static LINK: std::sync::Mutex<()> = std::sync::Mutex::new(());
            LINK.lock().unwrap_or_else(|e| e.into_inner())
        }

        pub fn read() -> Option<u8> {
            let _link = one_at_a_time();
            if let Some(p) = panel_read() {
                return Some(p);
            }
            let list = physical();
            let found = list.iter().find_map(ddc_read).map(to_percent);
            release(&list);
            found
        }

        pub fn set(percent: u8) -> Result<u8, String> {
            let _link = one_at_a_time();
            let panel = panel_set(percent)?;
            let list = physical();
            let mut external = false;
            for pm in &list {
                if let Some((lo, _, hi)) = ddc_read(pm) {
                    let value = lo + ((hi - lo) as f64 * f64::from(percent) / 100.0).round() as u32;
                    external |= ddc_retry(|| (unsafe { SetMonitorBrightness(pm.hPhysicalMonitor, value) } != 0).then_some(())).is_some();
                }
            }
            release(&list);
            if !panel && !external {
                return Err("no display here can be dimmed from Widgeto".into());
            }
            Ok(percent)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keep_awake_for_a_while_and_off() {
        let a = awake::set(true, Some(30));
        assert!(a.on);
        let until = a.until.expect("a time limit");
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        assert!(until > now + 29 * 60_000 && until <= now + 30 * 60_000 + 1000);
        assert_eq!(awake::state(), a);

        let forever = awake::set(true, None);
        assert_eq!(forever, Awake { on: true, until: None });

        assert_eq!(awake::set(false, None), Awake::default());
        assert_eq!(awake::state(), Awake::default());
    }

    /// Reads the real machine; prints rather than asserts, since what's
    /// present depends on the PC.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn read_this_pc() {
        let t = std::time::Instant::now();
        let (wifi, bt) = native::radios::read();
        println!("wifi {wifi:?} bluetooth {bt:?} in {:?}", t.elapsed());
        let t = std::time::Instant::now();
        println!("dark {:?} in {:?}", native::theme::dark(), t.elapsed());
        let t = std::time::Instant::now();
        println!("brightness {:?} in {:?}", native::brightness::read(), t.elapsed());
        let t = std::time::Instant::now();
        println!("bluetooth devices {} in {:?}", crate::bluetooth::scan().len(), t.elapsed());
    }

    /// Writes the brightness it just read, so nothing visibly changes but the
    /// whole write path runs.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn set_brightness_to_itself() {
        let Some(now) = native::brightness::read() else { return };
        assert_eq!(native::brightness::set(now), Ok(now));
        assert_eq!(native::brightness::read(), Some(now));
    }
}
