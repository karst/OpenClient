//! Copies of games that you own, in your backup folder. You choose them one by one, after a warning.
//!
//! This is separate from the saves on purpose. Saves travel both ways by themselves, and deleting one deletes it
//! everywhere. Games are large, so nothing happens by itself here: a switch makes or removes the copy,
//! and on another computer you press Download. Freeing up space on one computer never touches the others.
//!
//!   <backup>/OpenClient Backup/games/<app>/<the same name and folder as on your computer>
//!
//! With your Google account as the backup they go straight there, without a second copy on this computer.

use crate::{model::AppBox, rpc, sync::{escapes, glob, safe}, Core, R};
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs, io::{Read, Write}, path::{Path, PathBuf}, sync::Arc, time::Instant};
use tauri::Emitter;

/// Only if you agreed to the warning.
pub const AGREED: &str = "own_games_agreed";

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Game {
    pub path: String,
    pub size: u64,
    /// On this computer
    pub here: bool,
    /// In the backup folder. The cloud app may still be uploading it.
    pub saved: bool,
    pub busy: bool,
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

fn list(here: &BTreeMap<String, u64>, saved: &BTreeMap<String, u64>, busy: &dyn Fn(&str) -> bool) -> Vec<Game> {
    let mut out: BTreeMap<String, Game> = here.iter().map(|(p, n)| (p.clone(), Game { path: p.clone(), size: *n, here: true, ..Default::default() })).collect();
    for (p, n) in saved {
        let g = out.entry(p.clone()).or_insert(Game { path: p.clone(), size: *n, ..Default::default() });
        g.saved = true;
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

    pub fn games(&self, b: &AppBox) -> R<Value> {
        let (here, saved, wanted) = self.game_dirs(b)?;
        let in_backup: BTreeMap<String, u64> = if self.on_drive() && saved.is_some() {
            let prefix = format!("games/{}/", b.id);
            self.drive.index().list().filter_map(|(p, e)| Some((p.strip_prefix(&prefix)?.to_string(), e.size))).filter(|(p, _)| safe(p) && wanted.iter().any(|w| w.is_match(p))).collect()
        } else { saved.as_ref().map(|d| files(d, &wanted)).unwrap_or_default() };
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
                for (path, _) in files(&old.join(&b.id), &wanted) {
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
    pub fn game_copy(self: &Arc<Self>, b: &AppBox, how: &str, path: &str) -> R<()> {
        let (here, saved, wanted) = self.game_dirs(b)?;
        let here = here.ok_or("Choose the folder with your games first.")?;
        let saved = saved.ok_or("Choose a backup folder first, in the settings under Backup.")?;
        if !safe(path) || !wanted.iter().any(|w| w.is_match(path)) { return Err("That isn't one of your games.".into()) }
        let (mine, theirs) = (here.join(path), saved.join(path));
        let cloud = self.on_drive().then(|| format!("games/{}/{path}", b.id));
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
        if how == "get" && to.exists() { return Err("You already have a file with that name here.".into()) }
        let from_drive = cloud.is_some() && how == "get";
        if cloud.is_none() || from_drive { fs::create_dir_all(&root).map_err(|e| format!("Can't make {}: {e}", root.display()))?; }
        if (cloud.is_none() || from_drive) && escapes(&root, &to) { return Err("That path is outside the folder.".into()) }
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
            let r = match (&cloud, &entry) {
                (Some(_), Some(e)) if from_drive => tauri::async_runtime::block_on(me.drive.download(e, &to, &step)),
                (Some(at), _) => tauri::async_runtime::block_on(me.drive.upload(at, &from, &step)),
                _ => copy(&from, &to, &step),
            };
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
