//! Bluetooth devices coming and going, with their batteries, for the island.
//!
//! Windows has no single "a device connected" event that also carries the
//! battery, so a small thread looks every few seconds, only while the island
//! asks it to, and reports what changed:
//!
//! - which Bluetooth devices are connected, from their association endpoints
//!   (classic and Low Energy alike), with a name and what kind of thing each is;
//! - the battery level Windows itself shows in Settings, which lives as a
//!   property on the device's node in Device Manager.
//!
//! The first look after the watcher starts sets the baseline: devices already
//! connected then are not announced, so starting Widgeto doesn't pop out a
//! line for the mouse that has been connected all day.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

/// What a device is, as far as the island's icon goes.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Headphones,
    Speaker,
    Keyboard,
    Mouse,
    Gamepad,
    Phone,
    Other,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    /// the Bluetooth address, 12 hex digits; stable across connections
    pub id: String,
    pub name: String,
    pub kind: Kind,
    /// 0–100, when the device reports one
    pub battery: Option<u8>,
}

/// One thing that happened, for a pop-out.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", tag = "what")]
pub enum Change {
    Connected { device: Device },
    Disconnected { device: Device },
    /// the battery became known after connecting, so the pop-out can fill it in
    Battery { device: Device },
    /// fell to or below one of the warning levels
    Low { device: Device },
}

/// How often to look while the island wants to hear about it.
const EVERY: Duration = Duration::from_secs(3);
/// Battery levels that earn a warning, once each per connection.
const WARN_AT: [u8; 2] = [20, 10];

static WATCH: AtomicBool = AtomicBool::new(false);
static RUNNING: AtomicBool = AtomicBool::new(false);

/// The island turns the watcher on and off with its pop-out settings.
#[tauri::command]
pub fn bt_watch(app: AppHandle, on: bool) {
    WATCH.store(on, Ordering::SeqCst);
    if on && !RUNNING.swap(true, Ordering::SeqCst) {
        std::thread::spawn(move || watch(app));
    }
}

/// What is connected right now, for the Toggles tab.
#[tauri::command]
pub async fn bt_devices() -> Result<Vec<Device>, String> {
    tauri::async_runtime::spawn_blocking(scan).await.map_err(|e| e.to_string())
}

fn watch(app: AppHandle) {
    let mut seen: Option<Tracker> = None;
    loop {
        if !WATCH.load(Ordering::SeqCst) {
            // asleep until switched back on; the next look starts a new baseline
            seen = None;
            std::thread::sleep(EVERY);
            continue;
        }
        let now = scan();
        match seen.as_mut() {
            None => seen = Some(Tracker::new(now)),
            Some(t) => {
                for change in t.update(now) {
                    let _ = app.emit_to("island", "island:bt", change);
                }
            }
        }
        std::thread::sleep(EVERY);
    }
}

/* ----------------------------------------------------------------- changes */

/// What was connected last time, and which warnings each device has had.
struct Tracker {
    devices: HashMap<String, Device>,
    warned: HashMap<String, u8>,
}

impl Tracker {
    fn new(now: Vec<Device>) -> Self {
        let mut t = Tracker { devices: HashMap::new(), warned: HashMap::new() };
        for d in now {
            // already low when we started: count it as warned
            if let Some(level) = d.battery.and_then(warn_level) {
                t.warned.insert(d.id.clone(), level);
            }
            t.devices.insert(d.id.clone(), d);
        }
        t
    }

    fn update(&mut self, now: Vec<Device>) -> Vec<Change> {
        let mut out = Vec::new();
        let mut next = HashMap::new();
        for d in now {
            match self.devices.get(&d.id) {
                None => out.push(Change::Connected { device: d.clone() }),
                Some(was) => {
                    if was.battery.is_none() && d.battery.is_some() {
                        out.push(Change::Battery { device: d.clone() });
                    }
                }
            }
            if let Some(level) = d.battery.and_then(warn_level) {
                let had = self.warned.get(&d.id).copied();
                // a new, lower warning level; levels go down, so a smaller number is newer
                if had.is_none_or(|h| level < h) {
                    // not on the same look as the connect: that pop-out already shows the level
                    if self.devices.contains_key(&d.id) {
                        out.push(Change::Low { device: d.clone() });
                    }
                    self.warned.insert(d.id.clone(), level);
                }
            } else if d.battery.is_some() {
                // charged back up: warn again next time it runs low
                self.warned.remove(&d.id);
            }
            next.insert(d.id.clone(), d);
        }
        for (id, d) in &self.devices {
            if !next.contains_key(id) {
                out.push(Change::Disconnected { device: d.clone() });
                self.warned.remove(id);
            }
        }
        self.devices = next;
        out
    }
}

/// The lowest warning level `battery` is at or under.
fn warn_level(battery: u8) -> Option<u8> {
    WARN_AT.iter().rev().copied().find(|w| battery <= *w)
}

/* -------------------------------------------------------------- addresses */

/// The 12-hex-digit address in an endpoint address ("aa:bb:cc:dd:ee:ff") or
/// a device instance id (`BTHENUM\{…}_VID&…_AABBCCDDEEFF\…`, `BTHLE\DEV_AABBCCDDEEFF\…`).
fn address_in(s: &str) -> Option<String> {
    let flat: String = s.chars().filter(|c| *c != ':').collect();
    flat.split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|tok| tok.len() == 12 && tok.chars().all(|c| c.is_ascii_hexdigit()))
        .last()
        .map(|tok| tok.to_ascii_uppercase())
}

/// Classic Bluetooth class of device: the major class, and the minor bits.
fn kind_from_cod(major: u32, minor: u32) -> Kind {
    match major {
        // audio/video: headset, hands-free, headphones vs. loudspeaker
        4 => match minor {
            5 => Kind::Speaker,
            _ => Kind::Headphones,
        },
        // peripheral: the two high minor bits say keyboard or pointing device
        5 => {
            if minor & 0x10 != 0 {
                Kind::Keyboard
            } else if minor & 0x20 != 0 {
                Kind::Mouse
            } else if matches!(minor & 0x0f, 1 | 2) {
                Kind::Gamepad
            } else {
                Kind::Other
            }
        }
        2 => Kind::Phone,
        _ => Kind::Other,
    }
}

/// Low Energy appearance: category 15 is a human interface device.
fn kind_from_appearance(category: u32, sub: u32) -> Kind {
    match (category, sub) {
        (15, 1) => Kind::Keyboard,
        (15, 2) => Kind::Mouse,
        (15, 3 | 4) => Kind::Gamepad,
        (1, _) => Kind::Phone,
        // newer audio categories: sink, headset, earbuds
        (0x21 | 0x25, _) => Kind::Headphones,
        _ => Kind::Other,
    }
}

/* ------------------------------------------------------------------- scan */

#[cfg(not(windows))]
pub(crate) fn scan() -> Vec<Device> {
    Vec::new()
}

/// Everything connected now, each with its battery if Windows knows it.
#[cfg(windows)]
pub(crate) fn scan() -> Vec<Device> {
    native::scan()
}

#[cfg(windows)]
mod native {
    use std::collections::HashMap;

    use windows::core::{Interface, HSTRING};
    use windows::Devices::Enumeration::{DeviceInformation, DeviceInformationKind};
    use windows_collections::IIterable;
    use windows::Foundation::{IPropertyValue, PropertyType};

    use super::{address_in, kind_from_appearance, kind_from_cod, Device, Kind};

    const CLASSIC: &str = "{e0cbf06c-cd8b-4647-bb8a-263b43f0f974}";
    const LOW_ENERGY: &str = "{bb7bb05e-5972-42b5-94fc-76eaa7084d49}";
    /// DEVPKEY_Bluetooth_Battery: what Settings shows beside a device.
    const BATTERY: &str = "{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2";

    fn find(aqs: &str, props: &[&str], kind: DeviceInformationKind) -> Vec<DeviceInformation> {
        let props: Vec<HSTRING> = props.iter().map(|p| HSTRING::from(*p)).collect();
        let props = IIterable::<HSTRING>::from(props);
        let Ok(op) = DeviceInformation::FindAllAsyncWithKindAqsFilterAndAdditionalProperties(&HSTRING::from(aqs), &props, kind)
        else {
            return Vec::new();
        };
        pollster::block_on(op).map(|c| c.into_iter().collect()).unwrap_or_default()
    }

    fn value(info: &DeviceInformation, name: &str) -> Option<IPropertyValue> {
        let props = info.Properties().ok()?;
        let v = props.Lookup(&HSTRING::from(name)).ok()?;
        v.cast::<IPropertyValue>().ok()
    }

    fn number(info: &DeviceInformation, name: &str) -> Option<u32> {
        let v = value(info, name)?;
        match v.Type().ok()? {
            PropertyType::UInt8 => v.GetUInt8().ok().map(u32::from),
            PropertyType::UInt16 => v.GetUInt16().ok().map(u32::from),
            PropertyType::UInt32 => v.GetUInt32().ok(),
            PropertyType::Int32 => v.GetInt32().ok().and_then(|n| u32::try_from(n).ok()),
            _ => None,
        }
    }

    fn text(info: &DeviceInformation, name: &str) -> Option<String> {
        let v = value(info, name)?;
        (v.Type().ok()? == PropertyType::String).then(|| v.GetString().ok().map(|s| s.to_string())).flatten()
    }

    /// Battery by address, from every Bluetooth node in Device Manager that has one.
    fn batteries() -> HashMap<String, u8> {
        let aqs = format!("System.Devices.ClassGuid:=\"{CLASSIC}\"");
        let mut out = HashMap::new();
        for node in find(&aqs, &[BATTERY], DeviceInformationKind::Device) {
            let Some(level) = number(&node, BATTERY) else { continue };
            let Some(addr) = node.Id().ok().and_then(|id| address_in(&id.to_string())) else { continue };
            // a headset can report through more than one node; they agree, keep one
            out.entry(addr).or_insert(level.min(100) as u8);
        }
        out
    }

    pub fn scan() -> Vec<super::Device> {
        scan_where(true)
    }

    /// `connected: false` lists every paired device instead; tests use it to
    /// see the query work while nothing happens to be connected.
    pub fn scan_where(connected: bool) -> Vec<super::Device> {
        // paired, written the way Windows' own selectors write it: the
        // IssueInquiry half is what tells Windows not to search the air for
        // nearby devices first, which with the radio on held every look up
        // for half a minute
        let connected = if connected { " AND System.Devices.Aep.IsConnected:=System.StructuredQueryType.Boolean#True" } else { "" };
        let aqs = format!(
            "(System.Devices.Aep.ProtocolId:=\"{CLASSIC}\" OR System.Devices.Aep.ProtocolId:=\"{LOW_ENERGY}\") \
             AND (System.Devices.Aep.IsPaired:=System.StructuredQueryType.Boolean#True \
             OR System.Devices.Aep.Bluetooth.IssueInquiry:=System.StructuredQueryType.Boolean#False){connected}"
        );
        let props = [
            "System.Devices.Aep.DeviceAddress",
            "System.Devices.Aep.Bluetooth.Cod.Major",
            "System.Devices.Aep.Bluetooth.Cod.Minor",
            "System.Devices.Aep.Bluetooth.Le.Appearance.Category",
            "System.Devices.Aep.Bluetooth.Le.Appearance.Subcategory",
        ];
        let endpoints = find(&aqs, &props, DeviceInformationKind::AssociationEndpoint);
        if endpoints.is_empty() {
            return Vec::new();
        }
        let battery = batteries();
        let mut out: Vec<Device> = Vec::new();
        for ep in endpoints {
            let Some(id) = text(&ep, "System.Devices.Aep.DeviceAddress").and_then(|a| address_in(&a)) else { continue };
            // a device that is both classic and Low Energy shows up twice
            if out.iter().any(|d| d.id == id) {
                continue;
            }
            let name = ep.Name().map(|n| n.to_string()).unwrap_or_default();
            let kind = match number(&ep, "System.Devices.Aep.Bluetooth.Cod.Major") {
                Some(major) if major != 0 => {
                    kind_from_cod(major, number(&ep, "System.Devices.Aep.Bluetooth.Cod.Minor").unwrap_or(0))
                }
                _ => match number(&ep, "System.Devices.Aep.Bluetooth.Le.Appearance.Category") {
                    Some(cat) => kind_from_appearance(
                        cat,
                        number(&ep, "System.Devices.Aep.Bluetooth.Le.Appearance.Subcategory").unwrap_or(0),
                    ),
                    None => Kind::Other,
                },
            };
            out.push(Device {
                battery: battery.get(&id).copied(),
                name: if name.trim().is_empty() { id.clone() } else { name },
                id,
                kind,
            });
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dev(id: &str, battery: Option<u8>) -> Device {
        Device { id: id.into(), name: format!("dev {id}"), kind: Kind::Headphones, battery }
    }

    #[test]
    fn addresses_from_both_spellings() {
        assert_eq!(address_in("aa:bb:cc:dd:ee:0f").as_deref(), Some("AABBCCDDEE0F"));
        assert_eq!(address_in(r"BTHLE\DEV_D1C2B3A49586\7&1A2B3C4D&0&D1C2B3A49586").as_deref(), Some("D1C2B3A49586"));
        assert_eq!(
            address_in(r"BTHENUM\{0000111E-0000-1000-8000-00805F9B34FB}_VID&0001004C_PID&200E\7&2B3C&0&A1B2C3D4E5F6_C00000000").as_deref(),
            Some("A1B2C3D4E5F6")
        );
        assert_eq!(address_in(r"BTHENUM\DEV_A1B2C3D4E5F6\8&1F2E3D4C&0&BLUETOOTHDEVICE_A1B2C3D4E5F6").as_deref(), Some("A1B2C3D4E5F6"));
        assert_eq!(address_in("no address here"), None);
    }

    #[test]
    fn kinds_from_class_and_appearance() {
        assert_eq!(kind_from_cod(4, 6), Kind::Headphones);
        assert_eq!(kind_from_cod(4, 5), Kind::Speaker);
        assert_eq!(kind_from_cod(5, 0x10), Kind::Keyboard);
        assert_eq!(kind_from_cod(5, 0x20), Kind::Mouse);
        assert_eq!(kind_from_cod(5, 0x02), Kind::Gamepad);
        assert_eq!(kind_from_cod(2, 3), Kind::Phone);
        assert_eq!(kind_from_appearance(15, 2), Kind::Mouse);
        assert_eq!(kind_from_appearance(0, 0), Kind::Other);
    }

    #[test]
    fn baseline_is_quiet_then_changes_are_reported() {
        let mut t = Tracker::new(vec![dev("A", Some(80))]);
        assert!(t.update(vec![dev("A", Some(80))]).is_empty());

        // B connects without a battery, then the battery turns up
        let c = t.update(vec![dev("A", Some(80)), dev("B", None)]);
        assert_eq!(c, vec![Change::Connected { device: dev("B", None) }]);
        let c = t.update(vec![dev("A", Some(80)), dev("B", Some(55))]);
        assert_eq!(c, vec![Change::Battery { device: dev("B", Some(55)) }]);

        // A leaves
        let c = t.update(vec![dev("B", Some(55))]);
        assert_eq!(c, vec![Change::Disconnected { device: dev("A", Some(80)) }]);
    }

    #[test]
    fn low_battery_warns_once_per_level() {
        let mut t = Tracker::new(vec![dev("A", Some(40))]);
        assert_eq!(t.update(vec![dev("A", Some(20))]), vec![Change::Low { device: dev("A", Some(20)) }]);
        assert!(t.update(vec![dev("A", Some(18))]).is_empty());
        assert_eq!(t.update(vec![dev("A", Some(9))]), vec![Change::Low { device: dev("A", Some(9)) }]);
        assert!(t.update(vec![dev("A", Some(8))]).is_empty());
        // charged, then low again: warns again
        assert!(t.update(vec![dev("A", Some(60))]).is_empty());
        assert_eq!(t.update(vec![dev("A", Some(15))]), vec![Change::Low { device: dev("A", Some(15)) }]);
    }

    #[test]
    fn already_low_at_start_or_connect_is_not_a_second_pop_out() {
        let mut t = Tracker::new(vec![dev("A", Some(10))]);
        assert!(t.update(vec![dev("A", Some(10))]).is_empty());
        // connecting low: the connect pop-out shows the level, no warning on top
        let c = t.update(vec![dev("A", Some(10)), dev("B", Some(12))]);
        assert_eq!(c, vec![Change::Connected { device: dev("B", Some(12)) }]);
        assert!(t.update(vec![dev("A", Some(10)), dev("B", Some(11))]).is_empty());
    }

    /// Reads the real machine; prints, since what is connected depends on the PC.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn read_this_pc() {
        for d in scan() {
            println!("connected {d:?}");
        }
        for d in native::scan_where(false) {
            println!("paired {d:?}");
        }
    }
}
