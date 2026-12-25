//! Copies of games that you own, in your backup folder. You choose them one by one, after a warning.
//!
//! This is separate from the saves on purpose. Saves travel both ways by themselves, and deleting one deletes it
//! everywhere. Games are large, so nothing happens by itself here: a switch makes or removes the copy,
//! and on another computer you press Download. Freeing up space on one computer never touches the others.
//!
//!   <backup>/OpenClient Backup/games/<app>/<the same name and folder as on your computer>
//!
//! A game can also be a small file that needs others, like a list of patches (a mod) for another game. Those go in one
//! .zip with ".pack" behind the name, and their full paths are filled in again on the computer that downloads it.
//!
//! With your Google account as the backup they go straight there, without a second copy on this computer.

use crate::{model::{AppBox, Module}, rpc::{self, Pack, Place}, sync::{escapes, glob, safe}, Core, R};
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs, io::{Read, Write}, path::{Path, PathBuf}, sync::Arc, time::Instant};
use tauri::Emitter;

/// Only if you agreed to the warning.
pub const AGREED: &str = "own_games_agreed";
const PACK: &str = ".pack";
/// In a pack: the small file itself. The others are in with/<root>/.
const ITSELF: &str = "game";

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Game {
    pub path: String,
    pub size: u64,
    /// On this computer
    pub here: bool,
    /// In the backup folder. The cloud app may still be uploading it.
    pub saved: bool,
    pub busy: bool,
    /// How large the copy in the backup is. For a pack that's more than the file here.
    pub saved_size: u64,
}

/// The game that a file in the backup is a copy of, if it is one.
fn game_of(file: &str, wanted: &[regex::Regex]) -> Option<String> {
    let path = file.strip_suffix(PACK).unwrap_or(file);
    (safe(path) && wanted.iter().any(|w| w.is_match(path))).then(|| path.to_string())
}

/// Makes a pack. `step` hears how much of the files is done.
fn pack(to: &Path, text: &str, files: &[(String, String, PathBuf, u64)], step: &dyn Fn(u64, u64)) -> R<()> {
    let bad = |e: &dyn std::fmt::Display| format!("Can't make the copy: {e}");
    let total: u64 = files.iter().map(|f| f.3).sum::<u64>().max(1);
    let mut z = zip::ZipWriter::new(std::io::BufWriter::new(fs::File::create(to).map_err(|e| bad(&e))?));
    let how = zip::write::SimpleFileOptions::default().compression_level(Some(3)).large_file(true);
    z.start_file(ITSELF, how).map_err(|e| bad(&e))?;
    z.write_all(text.as_bytes()).map_err(|e| bad(&e))?;
    let (mut buf, mut done) = (vec![0; 1 << 20], 0);
    for (root, rel, from, _) in files {
        z.start_file(format!("with/{root}/{rel}"), how).map_err(|e| bad(&e))?;
        let mut f = fs::File::open(from).map_err(|e| format!("Can't read {}: {e}", from.display()))?;
        loop {
            let n = f.read(&mut buf).map_err(|e| format!("Can't read {}: {e}", from.display()))?;
            if n == 0 { break }
            z.write_all(&buf[..n]).map_err(|e| bad(&e))?;
            done += n as u64;
            step(done.min(total), total);
        }
    }
    z.finish().map_err(|e| bad(&e))?.into_inner().map_err(|e| bad(&e))?.sync_all().map_err(|e| bad(&e))
}

/// Puts everything from a pack in its place. Files that you already have stay as they are.
/// The small file goes last: as long as it isn't there, the game counts as not here, so you can try again.
fn unpack(from: &Path, m: &Module, at: &Place, to: &Path, step: &dyn Fn(u64, u64)) -> R<()> {
    let bad = |e: &dyn std::fmt::Display| format!("Can't open the copy from your backup: {e}");
    let mut z = zip::ZipArchive::new(std::io::BufReader::new(fs::File::open(from).map_err(|e| bad(&e))?)).map_err(|e| bad(&e))?;
    let mut text = String::new();
    z.by_name(ITSELF).map_err(|e| bad(&e))?.take(1 << 20).read_to_string(&mut text).map_err(|e| bad(&e))?;
    let total = z.len() as u64;
    for i in 0..z.len() {
        let mut f = z.by_index(i).map_err(|e| bad(&e))?;
        let name = f.name().to_string();
        let Some((root, rel)) = name.strip_prefix("with/").and_then(|n| n.split_once('/')) else { continue };
        // The same rules as when the module would write it itself.
        let dst = rpc::target(m, at, root, rel)?;
        if dst.exists() { continue }
        let write = |e: std::io::Error| match e.raw_os_error() {
            Some(28 | 112) => "There isn't enough space left on that drive.".to_string(),
            _ => format!("Can't write {}: {e}", dst.display()),
        };
        fs::create_dir_all(dst.parent().ok_or("Strange path.")?).map_err(write)?;
        let mut tmp = dst.as_os_str().to_owned();
        tmp.push(".openclient-tmp");
        let done = fs::File::create(&tmp).and_then(|mut o| std::io::copy(&mut f, &mut o).map(|_| ())).and_then(|_| fs::rename(&tmp, &dst));
        if let Err(e) = done { let _ = fs::remove_file(&tmp); return Err(write(e)) }
        step(i as u64, total);
    }
    if !to.exists() { crate::modnet::write(to, rpc::fill_text(m, at, &text).as_bytes())?; }
    step(total, total);
    Ok(())
}

/// Files in this folder that match, with their size. Not too deep, and not endlessly many.
fn files(root: &Path, wanted: &[regex::Regex]) -> BTreeMap<String, u64> {
    fn walk(root: &Path, dir: &Path, depth: u32, wanted: &[regex::Regex], out: &mut BTreeMap<String, u64>) {
        for e in fs::read_dir(dir).into_iter().flatten().flatten() {
            if out.len() >= 5000 { return }
            let (path, Ok(t)) = (e.path(), e.file_type()) else { continue };
            if t.is_dir() { if depth < 6 { walk(root, &path, depth + 1, wanted, out); } continue }
            let Some(rel) = path.strip_prefix(root).ok().map(|r| r.to_string_lossy().replace('\\', "/")) else { continue };
            if t.is_file() && safe(&rel) && wanted.iter().any(|w| w.is_match(&rel)) { out.insert(rel, e.metadata().map_or(0, |m| m.len())); }
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, 0, wanted, &mut out);
    out
}

/// A game in the backup, for the "In your cloud" list.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CloudGame { #[serde(rename = "box")] pub id: String, pub path: String, pub size: u64 }

/// "<app>/<game>" -> which app and which game. Other files don't count.
fn cloud_game(file: &str, size: u64) -> Option<CloudGame> {
    let (id, path) = file.split_once('/')?;
    if !safe(file) || path.ends_with(".openclient-tmp") { return None }
    Some(CloudGame { id: id.into(), path: path.strip_suffix(PACK).unwrap_or(path).into(), size })
}

/// The files in the backup: games, and packs of them.
fn copies(dir: &Path, wanted: &[regex::Regex]) -> BTreeMap<String, u64> {
    let mut out = files(dir, wanted);
    out.extend(files(dir, &[glob(&format!("**/*{PACK}"))]).into_iter().filter(|(p, _)| game_of(p, wanted).is_some()));
    out
}

fn list(here: &BTreeMap<String, u64>, saved: &BTreeMap<String, u64>, busy: &dyn Fn(&str) -> bool) -> Vec<Game> {
    let mut out: BTreeMap<String, Game> = here.iter().map(|(p, n)| (p.clone(), Game { path: p.clone(), size: *n, here: true, ..Default::default() })).collect();
    for (p, n) in saved {
        let g = out.entry(p.clone()).or_insert(Game { path: p.clone(), size: *n, ..Default::default() });
        g.saved = true;
        g.saved_size = *n;
    }
    out.into_values().map(|g| Game { busy: busy(&g.path), ..g }).collect()
}

/// Copies to a temporary name first, so a half copy never looks like a whole game.
fn copy(from: &Path, to: &Path, step: &dyn Fn(u64, u64)) -> R<()> {
    let bad = |e: std::io::Error| match e.raw_os_error() {
        Some(28 | 112) => "There isn't enough space left on that drive.".to_string(),
        _ => format!("Can't copy {}: {e}", from.file_name().unwrap_or_default().to_string_lossy()),
    };
    let mut src = fs::File::open(from).map_err(bad)?;
    let total = src.metadata().map_err(bad)?.len();
    fs::create_dir_all(to.parent().ok_or("Strange path.")?).map_err(bad)?;
    let mut name = to.as_os_str().to_owned();
    name.push(".openclient-tmp");
    let tmp = PathBuf::from(name);
    let work = || -> std::io::Result<()> {
        let (mut dst, mut buf, mut done) = (fs::File::create(&tmp)?, vec![0; 4 << 20], 0);
        loop {
            let n = src.read(&mut buf)?;
            if n == 0 { break }
            dst.write_all(&buf[..n])?;
            done += n as u64;
            step(done, total);
        }
        dst.sync_all()?;
        drop(dst);
        if done != total { return Err(std::io::Error::other("the file changed while copying")) }
        fs::rename(&tmp, to)
    };
    let mut work = work;
    work().map_err(|e| { let _ = fs::remove_file(&tmp); bad(e) })
}

impl Core {
    /// Your own folder with games, the copies in the backup, and which files count.
    fn game_dirs(&self, b: &AppBox) -> R<(Option<PathBuf>, Option<PathBuf>, Vec<regex::Regex>)> {
        let g = b.backup.own_games.as_ref().ok_or("This app has no games of its own.")?;
        let here = b.module.as_ref().and_then(|m| rpc::base(&m.def, &g.folder, &self.place(b)));
        let saved = self.backup_folder().filter(|_| !b.no_backup).map(|f| crate::sync::Store::at(&f).0.join("games").join(&b.id));
        Ok((here, saved, g.include.iter().map(|p| glob(p)).collect()))
    }

    /// All games in this backup, also those of apps that aren't on this computer. Nothing is downloaded for it.
    pub fn cloud_games(&self, folder: Option<&Path>) -> Vec<CloudGame> {
        match folder {
            Some(f) => files(&crate::sync::Store::at(f).0.join("games"), &[glob("**")]).iter().filter_map(|(p, n)| cloud_game(p, *n)).collect(),
            None => self.drive.index().list().filter_map(|(p, e)| cloud_game(p.strip_prefix("games/")?, e.size)).collect(),
        }
    }

    /// What has to happen before this app's games can come here: "app", "module", "folder", or nothing.
    /// Also which ones are here already.
    pub fn games_need(&self, id: &str) -> (&'static str, Vec<String>) {
        let Ok(b) = self.db.get(id) else { return ("app", vec![]) };
        let Some(m) = b.module.as_ref().filter(|_| b.installed.is_some()) else { return ("app", vec![]) };
        if !m.enabled || !m.def.permissions.iter().any(|p| p == "games:backup") { return ("module", vec![]) }
        let Ok((Some(dir), _, wanted)) = self.game_dirs(&b) else { return ("folder", vec![]) };
        ("", files(&dir, &wanted).into_keys().collect())
    }

    pub fn games(&self, b: &AppBox) -> R<Value> {
        let (here, saved, wanted) = self.game_dirs(b)?;
        let in_backup: BTreeMap<String, u64> = if self.on_drive() && saved.is_some() {
            let prefix = format!("games/{}/", b.id);
            self.drive.index().list().filter_map(|(p, e)| Some((p.strip_prefix(&prefix)?.to_string(), e.size))).filter_map(|(p, n)| Some((game_of(&p, &wanted)?, n))).collect()
        } else { saved.as_ref().map(|d| copies(d, &wanted).into_iter().filter_map(|(p, n)| Some((game_of(&p, &wanted)?, n))).collect()).unwrap_or_default() };
        let of = |d: &Option<PathBuf>| d.as_ref().map(|d| files(d, &wanted)).unwrap_or_default();
        let copying = self.copying.lock().unwrap().clone();
        Ok(json!({
            "folder": here, "backup": saved.is_some(),
            "games": list(&of(&here), &in_backup, &|p| copying.contains(&(b.id.clone(), p.to_string()))),
        }))
    }

    /// After switching from a folder to Google Drive: send the games that were in that folder, one after another.
    pub fn games_to_drive(self: &Arc<Self>, old: &Path) {
        let (me, old) = (self.clone(), crate::sync::Store::at(old).0.join("games"));
        std::thread::spawn(move || {
            for b in me.db.boxes().unwrap_or_default() {
                let Ok((_, _, wanted)) = me.game_dirs(&b) else { continue };
                for (path, _) in copies(&old.join(&b.id), &wanted) {
                    let at = format!("games/{}/{path}", b.id);
                    if !me.on_drive() { return }
                    if me.drive.index().get(&at).is_some() || !me.copying.lock().unwrap().insert((b.id.clone(), path.clone())) { continue }
                    let turn = me.copy_turn.lock().unwrap_or_else(|e| e.into_inner());
                    me.changed();
                    let label = format!("Copying to your backup: {}", path.rsplit('/').next().unwrap_or(&path));
                    let r = tauri::async_runtime::block_on(me.drive.upload(&at, &old.join(&b.id).join(&path), &|done, total| { let _ = me.app.emit("progress", json!({ "id": b.id, "stage": label, "done": done, "total": total })); }));
                    drop(turn);
                    let _ = me.app.emit("progress", json!({ "id": b.id, "stage": "", "done": 0, "total": 0 }));
                    me.copying.lock().unwrap().remove(&(b.id.clone(), path));
                    me.changed();
                    if let Err(e) = r { let _ = me.app.emit("problem", format!("Not all games in your old backup folder are in Google Drive yet: {e}")); return }
                }
            }
        });
    }

    /// `how`: "save" copies it to the backup, "forget" removes that copy, "get" brings it to this computer.
    pub fn game_copy(self: &Arc<Self>, b: &AppBox, how: &str, path: &str, new: Option<Pack>) -> R<()> {
        let (here, saved, wanted) = self.game_dirs(b)?;
        let here = here.ok_or("Choose the folder with your games first.")?;
        let saved = saved.ok_or("Choose a backup folder first, in the settings under Backup.")?;
        if !safe(path) || !wanted.iter().any(|w| w.is_match(path)) { return Err("That isn't one of your games.".into()) }
        // Is it a pack? When saving, the module says so. After that, the name in the backup does.
        let at = |name: &str| format!("games/{}/{name}", b.id);
        let packed = format!("{path}{PACK}");
        let is_pack = if how == "save" { new.is_some() } else if self.on_drive() { self.drive.index().get(&at(&packed)).is_some() } else { saved.join(&packed).is_file() };
        let name = if is_pack { packed } else { path.to_string() };
        let (mine, theirs) = (here.join(path), saved.join(&name));
        let cloud = self.on_drive().then(|| at(&name));
        if how == "forget" {
            if self.copying.lock().unwrap().contains(&(b.id.clone(), path.to_string())) { return Err("It's still being copied. Wait until that's done.".into()) }
            if let Some(at) = cloud {
                let me = self.clone();
                tauri::async_runtime::spawn(async move { if let Err(e) = me.drive.trash(&at).await { let _ = me.app.emit("problem", e); } me.changed(); });
                return Ok(())
            }
            if escapes(&saved, &theirs) { return Err("That path is outside the backup folder.".into()) }
            if theirs.is_file() { fs::remove_file(&theirs).map_err(|e| format!("Can't remove the copy: {e}"))?; }
            self.changed();
            return Ok(());
        }
        if self.db.setting(AGREED).as_deref() != Some("1") { return Err("own-games".into()) } // our page then shows the warning, see ModuleHost.tsx
        let (from, to, root) = match how { "save" => (mine, theirs, saved), "get" => (theirs, mine, here), _ => return Err("Unknown request.".into()) };
        let entry = cloud.as_ref().and_then(|at| self.drive.index().get(at).cloned());
        if if how == "get" && cloud.is_some() { entry.is_none() } else { !from.is_file() } { return Err("That game isn't there anymore.".into()) }
        // Never replace a game that you already have here.
        if how == "get" && !is_pack && to.exists() { return Err("You already have a file with that name here.".into()) }
        let from_drive = cloud.is_some() && how == "get";
        if cloud.is_none() || from_drive { fs::create_dir_all(&root).map_err(|e| format!("Can't make {}: {e}", root.display()))?; }
        if (cloud.is_none() || from_drive) && escapes(&root, &to) { return Err("That path is outside the folder.".into()) }
        let (module, place) = (b.module.clone().ok_or("This app has no module.")?, self.place(b));
        let with = new.as_ref().map(|p| rpc::pieces(&module, &place, &p.with, &p.without)).transpose()?;
        let key = (b.id.clone(), path.to_string());
        if !self.copying.lock().unwrap().insert(key.clone()) { return Ok(()) }
        self.changed();
        let (me, id) = (self.clone(), b.id.clone());
        let label = format!("{} {}", if how == "save" { "Copying to your backup:" } else { "Downloading from your backup:" }, path.rsplit('/').next().unwrap_or(path));
        std::thread::spawn(move || {
            // One at a time, because two at once only makes both slower.
            let turn = me.copy_turn.lock().unwrap_or_else(|e| e.into_inner());
            let last = std::sync::Mutex::new(None::<Instant>);
            let step = |done, total| {
                let mut last = last.lock().unwrap();
                if done == total || last.is_none_or(|l| l.elapsed().as_millis() > 200) {
                    *last = Some(Instant::now());
                    let _ = me.app.emit("progress", json!({ "id": id, "stage": label, "done": done, "total": total }));
                }
            };
            // A pack is made or opened next to where it goes, or in our own folder when the other side is Google Drive.
            let half = if cloud.is_some() { me.data.join("downloads").join(format!("{}.pack.tmp", crate::sync::new_id())) } else { PathBuf::from(format!("{}.openclient-tmp", to.display())) };
            let make = |text: &str, with: &[_]| -> R<()> {
                fs::create_dir_all(half.parent().ok_or("Strange path.")?).map_err(|e| e.to_string())?;
                pack(&half, text, with, &step)?;
                match &cloud {
                    Some(at) => tauri::async_runtime::block_on(me.drive.upload(at, &half, &step)),
                    None => fs::rename(&half, &to).map_err(|e| format!("Can't make the copy: {e}")),
                }
            };
            let r = match (&cloud, &entry) {
                _ if is_pack && !from_drive && new.is_some() => make(&new.as_ref().unwrap().text, with.as_deref().unwrap_or_default()),
                (_, Some(e)) if is_pack => tauri::async_runtime::block_on(me.drive.download(e, &half, &step)).and_then(|_| unpack(&half, &module, &place, &to, &step)),
                _ if is_pack => unpack(&from, &module, &place, &to, &step),
                (Some(_), Some(e)) if from_drive => tauri::async_runtime::block_on(me.drive.download(e, &to, &step)),
                (Some(at), _) => tauri::async_runtime::block_on(me.drive.upload(at, &from, &step)),
                _ => copy(&from, &to, &step),
            };
            if is_pack { let _ = fs::remove_file(&half); }
            drop(turn);
            let _ = me.app.emit("progress", json!({ "id": id, "stage": "", "done": 0, "total": 0 }));
            me.log(&id, match &r { Ok(()) => format!("{label} done"), Err(e) => e.clone() });
            if let Err(e) = r { let _ = me.app.emit("problem", e); }
            me.copying.lock().unwrap().remove(&key);
            me.changed();
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_what_is_here_and_what_is_in_the_backup() {
        let t = tempfile::tempdir().unwrap();
        let (here, saved) = (t.path().join("roms"), t.path().join("saved"));
        for (d, f) in [(&here, "A.iso"), (&here, "sub/B.RVZ"), (&here, "readme.txt"), (&here, "C.iso.openclient-tmp"), (&saved, "A.iso"), (&saved, "Only there.iso")] {
            fs::create_dir_all(d.join(f).parent().unwrap()).unwrap();
            fs::write(d.join(f), "game").unwrap();
        }
        let w = [glob("**/*.iso"), glob("**/*.rvz")];
        let l = list(&files(&here, &w), &files(&saved, &w), &|p| p == "A.iso");
        let short: Vec<_> = l.iter().map(|g| (g.path.as_str(), g.here, g.saved, g.busy)).collect();
        assert_eq!(short, [("A.iso", true, true, true), ("Only there.iso", false, true, false), ("sub/B.RVZ", true, false, false)]);
    }

    #[test]
    fn finds_games_of_apps_that_arent_here() {
        let game = |id: &str, path: &str, size| Some(CloudGame { id: id.into(), path: path.into(), size });
        assert_eq!(cloud_game("me--dolphin/sub/A.iso", 5), game("me--dolphin", "sub/A.iso", 5));
        assert_eq!(cloud_game("me--dolphin/mod.json.pack", 9), game("me--dolphin", "mod.json", 9));
        for no in ["loose.iso", "me/A.iso.openclient-tmp", "me/../A.iso"] { assert_eq!(cloud_game(no, 1), None, "{no}"); }
    }

    #[test]
    fn a_pack_works_on_another_computer() {
        use crate::model::{ModuleDef, OS};
        let t = tempfile::tempdir().unwrap();
        let def: ModuleDef = serde_json::from_value(json!({
            "entry": "x.js", "permissions": ["fs:roms_read", "fs:user_read", "fs:user_write"],
            "paths": { "roms": { OS: ["{folder:roms}"] }, "user": { OS: ["{data}"] } },
        })).unwrap();
        let m = Module { def, enabled: true, ..Default::default() };
        let pc = |n: &str| {
            let d = t.path().join(n);
            for f in ["roms", "user/Load"] { fs::create_dir_all(d.join(f)).unwrap(); }
            Place { app: d.join("app"), data: Some(d.join("user")), folders: [("roms".to_string(), d.join("roms").to_string_lossy().into_owned())].into(), ..Default::default() }
        };
        let (a, b) = (pc("a"), pc("b"));
        let put = |at: &Place, f: &str, text: &str| { let p = at.data.as_ref().unwrap().join(f); fs::create_dir_all(p.parent().unwrap()).unwrap(); fs::write(p, text).unwrap() };
        for (f, x) in [("Load/Mod/a.bin", "A"), ("Load/Mod/sub/b.arc", "B"), ("Load/Mod/Save/s.sav", "S"), ("Load/Mod/tool.exe", "E"), ("Load/mod.xml", "X"), ("Load/Other/o", "O")] { put(&a, f, x); }
        let piece = |p: &str| rpc::Piece { root: "user".into(), path: p.into() };
        let with = rpc::pieces(&m, &a, &[piece("Load/Mod"), piece("Load/mod.xml"), piece("Load/Mod/sub")], &[piece("Load/mod/save")]).unwrap();
        assert_eq!(with.iter().map(|x| x.1.as_str()).collect::<Vec<_>>(), ["Load/Mod/a.bin", "Load/Mod/sub/b.arc", "Load/mod.xml"], "no saves, programs or doubles");
        assert!(rpc::pieces(&m, &a, &[piece("../x")], &[]).is_err());
        let file = t.path().join("m.json.pack");
        pack(&file, r#"{"a":"{roms}/A.iso","b":"{user}/Load/mod.xml"}"#, &with, &|_, _| {}).unwrap();
        put(&b, "Load/mod.xml", "mine");
        let to = t.path().join("b/roms/m.json");
        unpack(&file, &m, &b, &to, &|_, _| {}).unwrap();
        let user = b.data.clone().unwrap();
        assert_eq!(fs::read_to_string(user.join("Load/Mod/sub/b.arc")).unwrap(), "B");
        assert_eq!(fs::read_to_string(user.join("Load/mod.xml")).unwrap(), "mine", "never replaces what you have");
        let v: Value = serde_json::from_str(&fs::read_to_string(&to).unwrap()).unwrap();
        assert_eq!(v["a"].as_str().unwrap(), format!("{}/A.iso", b.folders["roms"].replace('\\', "/")));
        // A module that may not write there can't do it with a pack either.
        let mut less = m.clone();
        less.def.permissions.pop();
        fs::remove_file(user.join("Load/Mod/a.bin")).unwrap();
        assert!(unpack(&file, &less, &b, &to, &|_, _| {}).is_err() && !user.join("Load/Mod/a.bin").exists());
        let w = [glob("**/*.json")];
        assert_eq!((game_of("x/m.json.pack", &w), game_of("m.json", &w), game_of("m.txt.pack", &w)), (Some("x/m.json".into()), Some("m.json".into()), None));
    }

    #[test]
    fn a_copy_is_whole_or_not_there() {
        let t = tempfile::tempdir().unwrap();
        let (a, b) = (t.path().join("a.iso"), t.path().join("x/y/a.iso"));
        fs::write(&a, vec![7; 9 << 20]).unwrap();
        let steps = std::cell::Cell::new(0);
        copy(&a, &b, &|_, _| steps.set(steps.get() + 1)).unwrap();
        assert_eq!((fs::read(&b).unwrap().len(), steps.get()), (9 << 20, 3));
        assert!(copy(&t.path().join("no.iso"), &t.path().join("z.iso"), &|_, _| {}).is_err() && !t.path().join("z.iso").exists());
    }
}
