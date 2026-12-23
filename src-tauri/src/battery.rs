//! How full is the battery, and is it charging? Nothing is shown on a computer without one.

use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Battery { pub percent: u8, pub charging: bool }

/// Linux has a folder per battery, with a small text file for each fact. `dir` is /sys/class/power_supply.
#[cfg(any(target_os = "linux", test))]
fn from_folder(dir: &std::path::Path) -> Option<Battery> {
    let (mut now, mut full, mut charging) = (0.0, 0.0, false);
    for e in std::fs::read_dir(dir).ok()?.flatten() {
        let get = |name: &str| std::fs::read_to_string(e.path().join(name)).ok().map(|s| s.trim().to_string());
        // A wireless mouse or controller has a battery too. Those say "Device".
        if get("type").as_deref() != Some("Battery") || get("scope").as_deref() == Some("Device") { continue }
        let Some(percent) = get("capacity").and_then(|c| c.parse::<f64>().ok()) else { continue };
        // Some laptops have two batteries. A larger one counts for more.
        let size = ["energy_full", "charge_full"].iter().find_map(|n| get(n)?.parse::<f64>().ok()).filter(|s| *s > 0.0).unwrap_or(1.0);
        now += percent.clamp(0.0, 100.0) * size;
        full += size;
        charging |= get("status").as_deref() == Some("Charging");
    }
    (full > 0.0).then(|| Battery { percent: (now / full).round() as u8, charging })
}

#[cfg(target_os = "linux")]
pub fn read() -> Option<Battery> {
    let test = if cfg!(debug_assertions) { std::env::var_os("OPENCLIENT_TEST_BATTERY") } else { None };
    from_folder(test.as_deref().unwrap_or("/sys/class/power_supply".as_ref()).as_ref())
}

/// Windows answers with a few numbers. 255 means "I don't know", 128 means "there is no battery".
#[cfg(any(windows, test))]
fn from_windows(flag: u8, percent: u8) -> Option<Battery> {
    (flag != 255 && flag & 128 == 0 && percent <= 100).then_some(Battery { percent, charging: flag & 8 != 0 })
}

#[cfg(windows)]
pub fn read() -> Option<Battery> {
    #[repr(C)]
    #[derive(Default)]
    struct Status { plugged: u8, flag: u8, percent: u8, saver: u8, seconds_left: u32, seconds_full: u32 }
    #[link(name = "kernel32")]
    unsafe extern "system" { fn GetSystemPowerStatus(out: *mut Status) -> i32; }
    let mut s = Status::default();
    // Safe: Windows only fills in this one struct, which has exactly the layout it expects.
    if unsafe { GetSystemPowerStatus(&mut s) } == 0 { return None }
    from_windows(s.flag, s.percent)
}

/// A Mac says it in words: " -InternalBattery-0 (id=123)	85%; discharging; 4:12 remaining present: true"
#[cfg(any(target_os = "macos", test))]
fn from_words(text: &str) -> Option<Battery> {
    let line = text.lines().find(|l| l.contains("InternalBattery"))?;
    let mut parts = line.split(';');
    let percent = parts.next()?.trim_end_matches('%').rsplit(|c: char| !c.is_ascii_digit()).next()?.parse().ok().filter(|p| *p <= 100)?;
    Some(Battery { percent, charging: parts.next()?.trim() == "charging" })
}

#[cfg(target_os = "macos")]
pub fn read() -> Option<Battery> {
    from_words(&String::from_utf8_lossy(&std::process::Command::new("pmset").args(["-g", "batt"]).output().ok()?.stdout))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn reads_the_battery_on_every_system() {
        let t = tempfile::tempdir().unwrap();
        let put = |name: &str, facts: &[(&str, &str)]| { fs::create_dir_all(t.path().join(name)).unwrap(); for (k, v) in facts { fs::write(t.path().join(name).join(k), format!("{v}\n")).unwrap(); } };
        put("ACAD", &[("type", "Mains"), ("online", "1")]);
        put("hidpp_battery_0", &[("type", "Battery"), ("scope", "Device"), ("capacity", "3"), ("status", "Charging")]);
        assert_eq!(from_folder(t.path()), None, "a mouse isn't the computer");
        put("BAT1", &[("type", "Battery"), ("capacity", "80"), ("status", "Discharging"), ("charge_full", "3000")]);
        assert_eq!(from_folder(t.path()), Some(Battery { percent: 80, charging: false }));
        put("BAT2", &[("type", "Battery"), ("capacity", "20"), ("status", "Charging"), ("charge_full", "1000")]);
        assert_eq!(from_folder(t.path()), Some(Battery { percent: 65, charging: true }));
        assert_eq!(from_folder(&t.path().join("none")), None);

        assert_eq!(from_windows(128, 255), None);
        assert_eq!(from_windows(255, 255), None);
        assert_eq!(from_windows(1, 90), Some(Battery { percent: 90, charging: false }));
        assert_eq!(from_windows(8 | 1, 90), Some(Battery { percent: 90, charging: true }));

        assert_eq!(from_words("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=123)\t85%; discharging; 4:12 remaining present: true"), Some(Battery { percent: 85, charging: false }));
        assert_eq!(from_words(" -InternalBattery-0 (id=1)\t100%; charging; 0:10 remaining"), Some(Battery { percent: 100, charging: true }));
        assert_eq!(from_words("Now drawing from 'AC Power'\n"), None);
    }
}
