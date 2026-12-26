//! Some open source games need the files of the original game. This looks for those files on this computer,
//! and fills them in in the app's own settings, so it doesn't have to ask you.
//! Only in the app's own data folder, and only what isn't filled in yet: what you chose yourself always stays.

use crate::{model::{FindDef, OS}, rpc::{self, Place}};
use std::{fs, path::{Path, PathBuf}};

/// Like root.join(rel), but capitals don't matter. Linux is strict about those, and old games aren't.
fn there(root: &Path, rel: &str) -> bool {
    let mut at = root.to_path_buf();
    for part in rel.split('/') {
        let exact = at.join(part);
        if exact.exists() { at = exact; continue }
        let Some(e) = fs::read_dir(&at).into_iter().flatten().flatten().find(|e| e.file_name().to_string_lossy().eq_ignore_ascii_case(part)) else { return false };
        at = e.path();
    }
    at.is_file()
}

/// The text between the quotes: "D:\\Games" -> D:\Games
fn unquote(v: &str) -> String {
    let v = v.trim();
    let Some(v) = v.strip_prefix('"') else { return v.into() };
    let (mut out, mut c) = (String::new(), v.chars());
    while let Some(x) = c.next() {
        match x { '"' => break, '\\' => out.extend(c.next()), _ => out.push(x) }
    }
    out
}

/// One setting from an .ini file.
fn ini_get(text: &str, section: &str, key: &str) -> Option<String> {
    let mut inside = false;
    for l in text.lines().map(str::trim) {
        if l.starts_with('[') { inside = l == format!("[{section}]"); continue }
        if let Some((k, v)) = l.split_once('=').filter(|_| inside) { if k.trim() == key { return Some(unquote(v)).filter(|v| !v.is_empty()) } }
    }
    None
}

/// Changes one setting, and leaves the rest of the file as it is.
fn ini_set(text: &str, section: &str, key: &str, value: &str) -> String {
    let line = format!("{key} = \"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""));
    let mut out: Vec<String> = text.lines().map(str::to_string).collect();
    let head = format!("[{section}]");
    let Some(start) = out.iter().position(|l| l.trim() == head) else { out.extend([head, line]); return out.join("\n") + "\n" };
    let end = out[start + 1..].iter().position(|l| l.trim_start().starts_with('[')).map_or(out.len(), |n| start + 1 + n);
    match out[start + 1..end].iter().position(|l| l.split_once('=').is_some_and(|(k, _)| k.trim() == key)) {
        Some(n) => out[start + 1 + n] = line,
        None => out.insert(start + 1, line),
    }
    out.join("\n") + "\n"
}

/// Steam can have game folders on several drives. This file lists them.
pub fn libraries(steam: &Path) -> Vec<PathBuf> {
    let text = fs::read_to_string(steam.join("steamapps/libraryfolders.vdf")).unwrap_or_default();
    let mut out = vec![steam.to_path_buf()];
    out.extend(text.lines().filter_map(|l| Some(PathBuf::from(unquote(l.trim().strip_prefix("\"path\"")?)))));
    out
}

#[cfg(windows)]
pub fn steam_folders() -> Vec<PathBuf> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let mut out: Vec<PathBuf> = RegKey::predef(HKEY_CURRENT_USER).open_subkey("Software\\Valve\\Steam").and_then(|k| k.get_value::<String, _>("SteamPath")).map(PathBuf::from).into_iter().collect();
    out.extend(std::env::var_os("ProgramFiles(x86)").map(|p| PathBuf::from(p).join("Steam")));
    out
}
#[cfg(not(windows))]
pub fn steam_folders() -> Vec<PathBuf> {
    let mut out = crate::runner::steam_dirs();
    if OS == "macos" { out.extend(std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support/Steam"))); }
    out
}

/// Where GOG installed its games.
#[cfg(windows)]
fn gog_folders() -> Vec<PathBuf> {
    use winreg::{enums::HKEY_LOCAL_MACHINE, RegKey};
    let Ok(games) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey("SOFTWARE\\WOW6432Node\\GOG.com\\Games") else { return vec![] };
    games.enum_keys().flatten().filter_map(|k| games.open_subkey(k).ok()?.get_value::<String, _>("path").ok()).map(PathBuf::from).collect()
}
#[cfg(not(windows))]
fn gog_folders() -> Vec<PathBuf> { vec![] }

/// Every folder that a store put a game in.
fn store_games() -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = steam_folders().iter().flat_map(|s| libraries(s)).flat_map(|l| fs::read_dir(l.join("steamapps/common")).into_iter().flatten().flatten().map(|e| e.path()).collect::<Vec<_>>()).collect();
    out.sort();
    out.dedup();
    out.extend(gog_folders());
    out
}

fn search(d: &FindDef, old: Vec<PathBuf>, games: &[PathBuf], at: &Place) -> Option<PathBuf> {
    let mut all = old;
    all.extend(d.folders.get(OS).into_iter().flatten().filter_map(|p| rpc::expand(p, at)));
    all.extend(games.iter().cloned());
    // The first set of files is the best one, so look everywhere for that before trying the next.
    d.has.iter().filter(|set| !set.is_empty()).find_map(|set| all.iter().find(|p| p.is_absolute() && set.iter().all(|f| there(p, f))).cloned())
}

/// Fills in what's missing. Returns what was found, for the log.
pub fn fill(defs: &[FindDef], at: &Place) -> Vec<String> { fill_from(defs, at, store_games) }

fn fill_from(defs: &[FindDef], at: &Place, games: impl Fn() -> Vec<PathBuf>) -> Vec<String> {
    let Some(data) = &at.data else { return vec![] }; // the app uses its usual folder, so that's none of our business
    let (mut found, mut list) = (vec![], None);
    for d in defs.iter().filter(|d| crate::sync::safe(&d.file) && !d.key.is_empty()) {
        let file = data.join(&d.file);
        let text = fs::read_to_string(&file).unwrap_or_default();
        if ini_get(&text, &d.section, &d.key).is_some_and(|p| Path::new(&p).is_dir()) { continue }
        // What you once chose in the app itself, before OpenClient gave it its own folder.
        let old = d.before.get(OS).into_iter().flatten().filter_map(|p| rpc::expand(p, at))
            .filter_map(|p| ini_get(&fs::read_to_string(p).ok()?, &d.section, &d.key)).map(PathBuf::from).collect();
        let Some(p) = search(d, old, list.get_or_insert_with(&games), at) else { continue };
        if fs::create_dir_all(data).and_then(|_| fs::write(&file, ini_set(&text, &d.section, &d.key, &p.to_string_lossy()))).is_ok() { found.push(format!("Found {} in {}", d.title, p.display())); }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn def(t: &Path) -> FindDef {
        FindDef { title: "Game 2".into(), has: vec![vec!["Data/g1.dat".into()], vec!["Assets/g1.dat".into()]], file: "config.ini".into(), section: "general".into(), key: "game_path".into(),
            before: [(OS.to_string(), vec![])].into(), folders: [(OS.to_string(), vec![format!("{{app}}/{}", t.join("nowhere").display())])].into() }
    }

    #[test]
    fn finds_the_original_game_and_keeps_your_own_choice() {
        let t = tempfile::tempdir().unwrap();
        let (classic, real, data) = (t.path().join("a classic"), t.path().join("my \"game\""), t.path().join("data"));
        for (d, f) in [(&classic, "Assets/g1.dat"), (&real, "DATA/G1.DAT")] { let p = d.join(f); fs::create_dir_all(p.parent().unwrap()).unwrap(); fs::write(p, "x").unwrap(); }
        let at = Place { app: t.path().join("app"), data: Some(data.clone()), ..Default::default() };
        let games = || vec![classic.clone(), real.clone()];
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join("config.ini"), "[general]\nlanguage = en-GB\ngame_path = \"\"\n[sound]\nvolume = 5\n").unwrap();
        assert_eq!(fill_from(&[def(t.path())], &at, games).len(), 1);
        let text = fs::read_to_string(data.join("config.ini")).unwrap();
        assert_eq!(ini_get(&text, "general", "game_path"), Some(real.to_string_lossy().into_owned()), "the best match, not the first");
        assert!(text.contains("language = en-GB") && text.contains("[sound]\nvolume = 5"));
        // You pick another folder in the game itself.
        fs::write(data.join("config.ini"), ini_set(&text, "general", "game_path", &classic.to_string_lossy())).unwrap();
        assert!(fill_from(&[def(t.path())], &at, games).is_empty());
        // Nothing to find, or not our folder: change nothing.
        let empty = Place { app: at.app.clone(), data: Some(t.path().join("new")), ..Default::default() };
        assert!(fill_from(&[def(t.path())], &empty, Vec::new).is_empty() && !t.path().join("new").exists());
        assert!(fill_from(&[def(t.path())], &Place { data: None, ..at }, games).is_empty());
    }

    #[test]
    fn takes_over_an_older_choice() {
        let t = tempfile::tempdir().unwrap();
        let (app, game) = (t.path().join("app"), t.path().join("g"));
        fs::create_dir_all(game.join("Data")).unwrap();
        fs::write(game.join("Data/g1.dat"), "x").unwrap();
        fs::create_dir_all(&app).unwrap();
        fs::write(app.join("old.ini"), ini_set("", "general", "game_path", &game.to_string_lossy())).unwrap();
        let d = FindDef { before: [(OS.to_string(), vec!["{app}/old.ini".into()])].into(), ..def(t.path()) };
        assert_eq!(fill_from(&[d], &Place { app, data: Some(t.path().join("data")), ..Default::default() }, Vec::new).len(), 1);
    }

    #[test]
    fn reads_steams_list_of_drives() {
        let t = tempfile::tempdir().unwrap();
        fs::create_dir_all(t.path().join("steamapps")).unwrap();
        fs::write(t.path().join("steamapps/libraryfolders.vdf"), "\"libraryfolders\"\n{\n\t\"1\"\n\t{\n\t\t\"path\"\t\t\"D:\\\\Steam Library\"\n\t}\n}").unwrap();
        assert_eq!(libraries(t.path()), [t.path().to_path_buf(), PathBuf::from("D:\\Steam Library")]);
        assert_eq!(ini_get(&ini_set("", "a", "k", "D:\\x \"y\""), "a", "k").as_deref(), Some("D:\\x \"y\""));
    }
}
