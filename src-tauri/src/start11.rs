//! Puts your Steam games in a group in Start11, with their pictures.
//!
//! Start11 is another program, and it has no official way in. It keeps its menu in the registry, the big list of settings
//! in Windows. We learned how it writes things down from a real example, so be careful here: only change our own lines.
//!   Groups                  one line per group:  GRP2005|Steam|<column>|...|<row>|...
//!   GroupContents\GRP2005   one line per tile:   <shortcut>|-1|<size>|<column>|<row>|-1||<number>|<size>|0|-1
//!   Start8\CustomTiles      a picture per tile:  the shortcut with _ for every \  =  the picture
//! Start11 runs inside Windows' own desktop program (explorer.exe) and only reads this when that starts. Until then it
//! can write its old list over ours. So we remember which desktop was running, and check again after a restart.

use crate::{Core, R};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path};

const NAME: &str = "Steam";
/// Tiles go in rows of six small squares. A normal tile is two by two.
const WIDE: usize = 6;

/// What we did last time.
#[derive(Default, Serialize, Deserialize, PartialEq, Clone)]
#[serde(default)]
struct Memory {
    group: String,
    /// We made the group, so we may take it away.
    made: bool,
    /// The shortcuts that we put in it.
    tiles: Vec<String>,
    /// The desktop that was running when we changed something. 0 = Start11 has seen it all.
    waits_for: u32,
}

fn fields(line: &str) -> Vec<&str> { line.split('|').collect() }
fn same(a: &str, b: &str) -> bool { a.to_lowercase() == b.to_lowercase() }
fn has(list: &[String], x: &str) -> bool { list.iter().any(|l| same(l, x)) }

/// Finds our group: the one from last time, or one that you called Steam. None there yet? Then it adds one at the bottom.
/// `ids`: every name that's in use already. Returns the group, and if it's new.
fn group(lines: &mut Vec<String>, ids: &[String], last: &str) -> (String, bool) {
    let normal = |id: &str| id.strip_prefix("GRP").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
    let found = lines.iter().map(|l| fields(l)).find(|f| f[0] == last && normal(last))
        .or_else(|| lines.iter().map(|l| fields(l)).find(|f| normal(f[0]) && f.get(1).is_some_and(|n| same(n.trim(), NAME))));
    if let Some(f) = found { return (f[0].into(), false) }
    // Names look like GRP2002, TABGRP2001 and $G$GRP2004. They share their numbers.
    let number = |id: &str| id.rsplit_once("GRP").and_then(|n| n.1.parse::<u32>().ok()).unwrap_or(0);
    let used = lines.iter().flat_map(|l| fields(l).into_iter().map(number).collect::<Vec<_>>()).chain(ids.iter().map(|i| number(i))).filter(|n| *n < 1_000_000).max().unwrap_or(0).max(2000);
    let row = lines.iter().map(|l| fields(l)).filter(|f| f.get(2) == Some(&"0")).filter_map(|f| f.get(7)?.parse::<u32>().ok()).max().unwrap_or(0) + 1;
    let id = format!("GRP{}", used + 1);
    lines.push(format!("{id}|{NAME}|0|0|0|0|0|{row}|0|0||0||9999|0|0||-1|"));
    (id, true)
}

/// Adds and removes tiles. Everything else stays exactly as it was, so also what you moved or resized.
fn tiles(lines: &mut Vec<String>, add: &[String], remove: &[String]) {
    lines.retain(|l| !has(remove, fields(l)[0]));
    let number = |f: &[&str], i: usize| f.get(i).and_then(|n| n.parse::<usize>().ok()).unwrap_or(0);
    // Small, normal, wide and large.
    let mut taken: Vec<[usize; 4]> = lines.iter().map(|l| { let f = fields(l); let (w, h) = match number(&f, 2) { 0 => (1, 1), 1 => (2, 2), 2 => (4, 2), _ => (4, 4) }; [number(&f, 3), number(&f, 4), w, h] }).collect();
    let mut order = lines.iter().map(|l| number(&fields(l), 7)).max().unwrap_or(0);
    let start = taken.iter().map(|t| t[1]).max().unwrap_or(0) / 2;
    for a in add.iter().filter(|a| !a.contains('|')) {
        if lines.iter().any(|l| same(fields(l)[0], a)) { continue }
        let (x, y) = (start * WIDE / 2..).map(|n| (n % (WIDE / 2) * 2, n / (WIDE / 2) * 2))
            .find(|(x, y)| taken.iter().all(|t| x + 2 <= t[0] || t[0] + t[2] <= *x || y + 2 <= t[1] || t[1] + t[3] <= *y)).unwrap_or((0, 0));
        taken.push([x, y, 2, 2]);
        order += 1;
        lines.push(format!("{a}|-1|1|{x}|{y}|-1||{order}|1|0|-1"));
    }
}

/// The name of a tile in the list with pictures.
fn picture_name(path: &str) -> String { path.replace('\\', "_") }

/// Which pictures to write, and which to take out. `now`: what's there. `want`: tile and picture. `home`: our own folder.
fn pictures(now: &BTreeMap<String, String>, want: &[(String, String)], home: &str) -> (Vec<(String, String)>, Vec<String>) {
    let ours = |p: &str| p.to_lowercase().starts_with(&home.to_lowercase());
    let old = |name: &str| now.iter().find(|x| same(x.0, name)).map(|x| x.1);
    let want: Vec<_> = want.iter().map(|w| (picture_name(&w.0), w.1.clone())).collect();
    let out = now.iter().filter(|x| ours(x.1) && !want.iter().any(|w| same(&w.0, x.0))).map(|x| x.0.clone()).collect();
    // A picture that you chose yourself stays.
    (want.into_iter().filter(|w| old(&w.0).is_none_or(|p| ours(p) && *p != w.1)).collect(), out)
}

// ---------------------------------------------------------------- the registry

#[cfg(windows)]
mod system {
    use super::*;
    use winreg::{enums::*, RegKey};

    pub const PLACE: &str = "SOFTWARE\\Stardock\\Start8\\Start8.ini";

    pub fn key(path: &str) -> Option<RegKey> { RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(format!("{PLACE}\\{path}"), KEY_READ | KEY_WRITE).ok() }
    pub fn value(name: &str) -> Option<String> { key("Start8")?.get_value(name).ok() }
    pub fn set_value(name: &str, v: &str) -> R<()> { key("Start8").ok_or("Start11 isn't on this computer.")?.set_value(name, &v).map_err(|e| e.to_string()) }

    /// Names and values. None = something in it isn't text, so it's not what we know. Then we stay out of it.
    pub fn read(path: &str) -> Option<BTreeMap<String, String>> {
        let Some(k) = key(path) else { return Some(BTreeMap::new()) };
        k.enum_values().map(|v| { let (name, v) = v.ok()?; (v.vtype == REG_SZ).then_some(())?; Some((name.clone(), k.get_value::<String, _>(&name).ok()?)) }).collect()
    }
    /// The lines of a list: "0", "1", "2" and so on.
    pub fn lines(path: &str) -> Option<Vec<String>> {
        let mut all = read(path)?.into_iter().map(|(n, v)| Some((n.parse::<u32>().ok()?, v))).collect::<Option<Vec<_>>>()?;
        all.sort();
        Some(all.into_iter().map(|x| x.1).collect())
    }
    pub fn write_lines(path: &str, new: &[String]) -> R<()> {
        let bad = |e: std::io::Error| format!("Can't change Start11's menu: {e}");
        let k = RegKey::predef(HKEY_CURRENT_USER).create_subkey(format!("{PLACE}\\{path}")).map_err(bad)?.0;
        for (i, l) in new.iter().enumerate() { k.set_value(i.to_string(), l).map_err(bad)?; }
        for (n, _) in k.enum_values().flatten().collect::<Vec<_>>() { if n.parse::<usize>().is_ok_and(|n| n >= new.len()) { k.delete_value(n).map_err(bad)?; } }
        Ok(())
    }
    pub fn write_pictures(new: &[(String, String)], gone: &[String]) -> R<()> {
        let bad = |e: std::io::Error| format!("Can't give Start11 the pictures: {e}");
        let k = RegKey::predef(HKEY_CURRENT_USER).create_subkey(format!("{PLACE}\\Start8\\CustomTiles")).map_err(bad)?.0;
        for (n, v) in new { k.set_value(n, v).map_err(bad)?; }
        for n in gone { k.delete_value(n).map_err(bad)?; }
        Ok(())
    }
    pub fn groups_in_use() -> Vec<String> { key("GroupContents").map(|k| k.enum_keys().flatten().collect()).unwrap_or_default() }
    pub fn forget_group(id: &str) { if let Some(k) = key("GroupContents") { let _ = k.delete_subkey(id); } }

    /// The number of the program that draws the desktop, the taskbar and Start.
    pub fn desktop() -> u32 {
        use windows::Win32::UI::WindowsAndMessaging::{GetShellWindow, GetWindowThreadProcessId};
        let mut n = 0;
        unsafe { GetWindowThreadProcessId(GetShellWindow(), Some(&mut n)); }
        n
    }
    /// Windows starts it again by itself.
    pub fn restart_desktop() -> R<()> {
        use windows::Win32::{Foundation::CloseHandle, System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE}};
        let n = desktop();
        if n == 0 { return Err("Windows' desktop isn't running.".into()) }
        unsafe {
            let p = OpenProcess(PROCESS_TERMINATE, false, n).map_err(|e| e.message())?;
            let done = TerminateProcess(p, 1);
            let _ = CloseHandle(p);
            done.map_err(|e| e.message())
        }
    }
}
/// There's no Start11 here, but the page and the tests still have to work.
#[cfg(not(windows))]
mod system {
    use super::*;
    pub fn value(name: &str) -> Option<String> { (crate::startmenu::there() && name == "MenuMode").then(|| "2".into()) }
    pub fn set_value(_: &str, _: &str) -> R<()> { Ok(()) }
    pub fn read(_: &str) -> Option<BTreeMap<String, String>> { Some(BTreeMap::new()) }
    pub fn lines(_: &str) -> Option<Vec<String>> { Some(vec![]) }
    pub fn write_lines(_: &str, _: &[String]) -> R<()> { Ok(()) }
    pub fn write_pictures(_: &[(String, String)], _: &[String]) -> R<()> { Ok(()) }
    pub fn groups_in_use() -> Vec<String> { vec![] }
    pub fn forget_group(_: &str) {}
    pub fn desktop() -> u32 { 1 }
    pub fn restart_desktop() -> R<()> { Err("Only on Windows.".into()) }
}

const STRANGE: &str = "Start11 keeps its menu in a way that OpenClient doesn't know, so nothing was changed.";

/// Brings the group up to date. `want`: the shortcuts that belong in it.
fn update_group(m: &mut Memory, want: &[String], desktop: u32) -> R<()> {
    // Start11 has seen it all. So a tile that's gone now, you took out yourself.
    let seen = m.waits_for == 0 || m.waits_for != desktop;
    if seen { m.waits_for = 0; }
    let mut groups = system::lines("Groups").ok_or(STRANGE)?;
    if want.is_empty() && m.tiles.is_empty() { return Ok(()) }
    let before = groups.clone();
    let (id, new) = group(&mut groups, &system::groups_in_use(), &m.group);
    let place = format!("GroupContents\\{id}");
    let old = system::lines(&place).ok_or(STRANGE)?;
    let mut list = old.clone();
    // Did you throw the whole group away? Then start again with all of them.
    let again = new || id != m.group || !seen;
    let add: Vec<String> = want.iter().filter(|w| again || !has(&m.tiles, w)).cloned().collect();
    let remove: Vec<String> = m.tiles.iter().filter(|t| !has(want, t)).cloned().collect();
    tiles(&mut list, &add, &remove);
    let made = new || (m.made && m.group == id);
    if list.is_empty() && made {
        groups.retain(|g| fields(g)[0] != id);
        if groups != before { system::write_lines("Groups", &groups)?; m.waits_for = desktop; }
        system::forget_group(&id);
        *m = Memory { waits_for: m.waits_for, ..Default::default() };
        return Ok(())
    }
    // First the tiles and then the group, so there's never an empty one.
    if list != old { system::write_lines(&place, &list)?; m.waits_for = desktop; }
    if groups != before { system::write_lines("Groups", &groups)?; m.waits_for = desktop; }
    (m.group, m.made, m.tiles) = (id, made, want.to_vec());
    Ok(())
}

impl Core {
    /// For the page in the settings. Null = no Start11 here.
    pub fn start11(&self) -> Value {
        let Some(style) = system::value("MenuMode") else { return Value::Null };
        let m = self.start11_memory();
        let waits = [m.waits_for, self.db.setting("start11_pictures_wait").and_then(|v| v.parse().ok()).unwrap_or(0)];
        let desktop = system::desktop();
        json!({
            "pictures": system::value("LoadTiles").as_deref() == Some("1"),
            // Only its Windows 10 style has groups like this.
            "group": (style == "2").then(|| self.start11_group()),
            "restart": waits.iter().any(|w| *w != 0 && *w == desktop),
        })
    }
    fn start11_memory(&self) -> Memory { self.db.setting("start11_memory").and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default() }
    fn start11_group(&self) -> bool { self.db.setting("start11_group").as_deref() == Some("1") }

    /// Brings Start11 up to date. `on`: per item the shortcut, its program and its picture.
    pub fn update_start11(&self, on: &[(String, String, Option<String>)], home: &Path) -> R<()> {
        static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _one = ONE.lock().unwrap();
        let Some(style) = system::value("MenuMode") else { return Ok(()) };
        let desktop = system::desktop();
        let want: Vec<(String, String)> = if system::value("LoadTiles").as_deref() == Some("1") {
            // Start11 knows a tile by its shortcut, or by its program if you dragged it out of the list yourself.
            on.iter().filter_map(|(file, exe, p)| p.as_ref().map(|p| [(file.clone(), p.clone()), (exe.clone(), p.clone())])).flatten().collect()
        } else { vec![] };
        let (new, gone) = pictures(&system::read("Start8\\CustomTiles").ok_or(STRANGE)?, &want, &home.to_string_lossy());
        if !new.is_empty() || !gone.is_empty() {
            system::write_pictures(&new, &gone)?;
            self.db.set_setting("start11_pictures_wait", &desktop.to_string())?;
        }
        if style != "2" { return Ok(()) }
        let old = self.start11_memory();
        let mut m = old.clone();
        let files: Vec<String> = if self.start11_group() { on.iter().map(|x| x.0.clone()).collect() } else { vec![] };
        let done = update_group(&mut m, &files, desktop);
        if m != old { self.db.set_setting("start11_memory", &serde_json::to_string(&m).map_err(|e| e.to_string())?)?; }
        done
    }

    pub fn set_start11_pictures(&self, on: bool) -> R<()> {
        system::set_value("LoadTiles", if on { "1" } else { "0" })?;
        self.db.set_setting("start11_pictures_wait", &system::desktop().to_string())
    }

    pub fn set_start11_group(&self, on: bool, home: &Path) -> R<()> {
        if on {
            // A copy of how it was, just in case.
            let all: BTreeMap<String, Option<Vec<String>>> = std::iter::once("Groups".to_string()).chain(system::groups_in_use().into_iter().map(|g| format!("GroupContents\\{g}"))).map(|p| (p.clone(), system::lines(&p))).collect();
            std::fs::create_dir_all(home).and_then(|_| std::fs::write(home.join("start11-before.json"), serde_json::to_vec_pretty(&all).unwrap_or_default())).map_err(|e| format!("Can't keep a copy of Start11's menu: {e}"))?;
        }
        self.db.set_setting("start11_group", if on { "1" } else { "0" })
    }
}

pub fn restart_desktop() -> R<()> { system::restart_desktop() }

#[cfg(test)]
mod tests {
    use super::*;

    /// Written down by the real Start11 v2.
    const GROUPS: [&str; 3] = ["$PINNEDDEF$|Pinned|0|0|0|0|0|1|0|0||0||9999|0|0||-1|", "GRP2002|Apps and games|0|0|0|0|1|2|0|0|TABGRP2001|-10461344||9999|0|0||-1|", "$G$GRP2004|Steam®|0|0|0|0|0|3|0|0||0|shell:AppsFolder\\1|3|0|0||-1|"];
    const MINE: &str = "GRP2005|Steam|1|0|0|0|0|1|0|0||0||9999|0|0||-1|";
    fn s(l: &[&str]) -> Vec<String> { l.iter().map(|x| x.to_string()).collect() }

    #[test]
    fn finds_your_group_or_adds_one() {
        let mut g = s(&GROUPS);
        g.push(MINE.into());
        assert_eq!(group(&mut g, &[], ""), ("GRP2005".into(), false));
        assert_eq!(g.len(), 4);
        let mut g = s(&GROUPS);
        assert_eq!(group(&mut g, &s(&["GRP2003", "$PINNEDDEF$"]), ""), ("GRP2005".into(), true), "a number that nobody uses yet");
        assert_eq!(g[3], "GRP2005|Steam|0|0|0|0|0|4|0|0||0||9999|0|0||-1|");
        assert_eq!(g[..3], s(&GROUPS));
        g[3] = g[3].replace("Steam", "My games");
        assert_eq!(group(&mut g, &[], "GRP2005"), ("GRP2005".into(), false), "you gave it another name");
        assert_eq!(group(&mut vec![], &[], ""), ("GRP2001".into(), true));
    }

    #[test]
    fn puts_tiles_three_in_a_row_and_leaves_yours_alone() {
        let mut t = vec![];
        tiles(&mut t, &s(&["C:\\a.lnk", "C:\\b.lnk", "C:\\c.lnk", "C:\\d.lnk"]), &[]);
        assert_eq!(t, ["C:\\a.lnk|-1|1|0|0|-1||1|1|0|-1", "C:\\b.lnk|-1|1|2|0|-1||2|1|0|-1", "C:\\c.lnk|-1|1|4|0|-1||3|1|0|-1", "C:\\d.lnk|-1|1|0|2|-1||4|1|0|-1"], "the same as in the test on a real PC");
        t[3] = "C:\\d.lnk|-1|2|0|2|-1||4|2|0|-1".into(); // you made it wide
        let yours = t[3].clone();
        tiles(&mut t, &s(&["C:\\E.lnk", "c:\\A.lnk", "C:\\f.lnk", "C:\\x|y.lnk"]), &s(&["C:\\b.lnk"]));
        assert_eq!(t.len(), 5);
        assert_eq!(t[2], yours);
        assert_eq!(t[3..], ["C:\\E.lnk|-1|1|4|2|-1||5|1|0|-1", "C:\\f.lnk|-1|1|0|4|-1||6|1|0|-1"], "next to the wide one, and then a new row");
    }

    #[test]
    fn gives_pictures_but_keeps_your_own() {
        let home = "C:\\OC\\start-menu";
        let now: BTreeMap<String, String> = [("C:_a.lnk", "D:\\my own.png"), ("C:_old.lnk", "C:\\oc\\start-menu\\5\\tile-512.png"), ("C:_b.lnk", "C:\\OC\\start-menu\\2\\tile-270.png"), ("C:_other.lnk", "D:\\x.png")].map(|(a, b)| (a.to_string(), b.to_string())).into();
        let want = [("C:\\a.lnk", "1"), ("C:\\b.lnk", "2"), ("C:\\Steam library\\c.lnk", "3")].map(|(a, n)| (a.to_string(), format!("{home}\\{n}\\tile-512.png")));
        let (new, gone) = pictures(&now, &want, home);
        assert_eq!(new, [("C:_b.lnk".to_string(), format!("{home}\\2\\tile-512.png")), ("C:_Steam library_c.lnk".to_string(), format!("{home}\\3\\tile-512.png"))]);
        assert_eq!(gone, ["C:_old.lnk"]);
    }

    /// On GitHub's Windows machine, with a pretend Start11 in the real registry.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn changes_only_its_own_part_of_the_registry() {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        let root = RegKey::predef(HKEY_CURRENT_USER);
        assert!(root.open_subkey("SOFTWARE\\Stardock").is_err(), "never on a computer with the real Start11");
        system::write_lines("Groups", &s(&GROUPS)).unwrap();
        system::write_lines("GroupContents\\GRP2002", &s(&["^steam://run/285330|-1|1|2|0|-1||2|1|0|-1"])).unwrap();
        let all = s(&["C:\\a.lnk", "C:\\b.lnk", "C:\\c.lnk"]);
        let mut m = Memory::default();
        let now = || system::lines("GroupContents\\GRP2005").unwrap().iter().map(|l| fields(l)[0].to_string()).collect::<Vec<_>>();
        update_group(&mut m, &all, 7).unwrap();
        assert_eq!((now(), m.waits_for, m.made), (all.clone(), 7, true));
        // Start11 wrote its old list over ours, before the desktop restarted.
        system::write_lines("GroupContents\\GRP2005", &all[..1].iter().map(|a| format!("{a}|-1|1|0|0|-1||1|1|0|-1")).collect::<Vec<_>>()).unwrap();
        update_group(&mut m, &all, 7).unwrap();
        assert_eq!(now(), all, "so we put them back");
        // After the restart you take one out yourself.
        update_group(&mut m, &all, 8).unwrap();
        assert_eq!(m.waits_for, 0);
        let two: Vec<_> = system::lines("GroupContents\\GRP2005").unwrap().into_iter().skip(1).collect();
        system::write_lines("GroupContents\\GRP2005", &two).unwrap();
        update_group(&mut m, &all, 8).unwrap();
        assert_eq!((now(), m.waits_for), (all[1..].to_vec(), 0), "it stays out, and there's nothing to restart for");
        update_group(&mut m, &all[2..], 8).unwrap();
        assert_eq!(now(), all[2..]);
        update_group(&mut m, &[], 8).unwrap();
        assert_eq!(system::lines("Groups").unwrap(), s(&GROUPS), "our group is gone, the others are the same");
        assert_eq!(system::groups_in_use(), ["GRP2002"]);
        // Your own group stays, also when it's empty.
        system::write_lines("Groups", &s(&[GROUPS[0], MINE])).unwrap();
        update_group(&mut m, &all, 8).unwrap();
        update_group(&mut m, &[], 8).unwrap();
        assert_eq!(system::lines("Groups").unwrap(), s(&[GROUPS[0], MINE]));
        system::write_pictures(&[("C:_a.lnk".into(), "C:\\p.png".into())], &[]).unwrap();
        assert_eq!(system::read("Start8\\CustomTiles").unwrap()["C:_a.lnk"], "C:\\p.png");
        root.delete_subkey_all("SOFTWARE\\Stardock").unwrap();
    }
}
