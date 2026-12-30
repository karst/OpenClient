//! A copy of a whole program in your backup, for programs that you added yourself. Off until you switch it on.
//!
//!   <backup>/OpenClient Backup/programs/<app>/<system>.zip
//!
//! It only goes one way. The computer where you switched it on makes the copy, and makes a new one when the program
//! itself changed. Your other computers can download it, but never change it. So deleting a file on one computer
//! never breaks the program on another.

use crate::{installer, model::*, sync::{escapes, looks_like_content, safe, Store, Timed}, Core, R};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs, io::{Read, Write}, path::{Path, PathBuf}, sync::{Arc, Mutex}, time::{Duration, Instant, UNIX_EPOCH}};
use tauri::Emitter;

const NOTE: &str = "openclient.json";
const MOST: usize = 200_000;

#[derive(PartialEq)]
pub struct Piece { pub rel: String, pub size: u64, pub time: i64 }
#[derive(Default)]
pub struct Found { pub files: Vec<Piece>, pub links: BTreeMap<String, String>, pub size: u64 }

/// Everything a zip can't remember by itself.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Note {
    program: String,
    /// When each file last changed. Saves in here may be old, and this is how the sync can tell.
    times: BTreeMap<String, i64>,
    links: BTreeMap<String, String>,
    /// Files that may be started (Linux and macOS)
    run: Vec<String>,
}

/// All files of a program. `only`: just this file or folder.
pub fn scan(root: &Path, only: Option<&str>) -> R<Found> {
    fn walk(root: &Path, p: &Path, out: &mut Found) -> R<()> {
        let bad = |e: std::io::Error| format!("Can't read {}: {e}", p.display());
        let m = fs::symlink_metadata(p).map_err(bad)?;
        if m.is_dir() {
            for e in fs::read_dir(p).map_err(bad)? { walk(root, &e.map_err(bad)?.path(), out)?; }
            return Ok(())
        }
        let rel = p.strip_prefix(root).map_err(|e| e.to_string())?.to_string_lossy();
        let rel = if cfg!(windows) { rel.replace('\\', "/") } else { rel.into_owned() };
        if rel.ends_with(".openclient-tmp") { return Ok(()) }
        if !safe(&rel) { return Err(format!("\"{rel}\" has a name that other computers don't accept.")) }
        if m.is_symlink() { out.links.insert(rel, fs::read_link(p).map_err(bad)?.to_string_lossy().into_owned()); return Ok(()) }
        if !m.is_file() { return Ok(()) }
        if out.files.len() >= MOST { return Err("There are too many files in this folder to copy.".into()) }
        out.size += m.len();
        out.files.push(Piece { rel, size: m.len(), time: m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs() as i64) });
        Ok(())
    }
    let mut out = Found::default();
    walk(root, &only.map_or(root.to_path_buf(), |o| root.join(o)), &mut out)?;
    out.files.sort_by(|a, b| a.rel.cmp(&b.rel));
    Ok(out)
}

/// Changes when the program changes, and not when it only wrote a save or a log.
fn print_of(f: &Found, program: &str) -> String {
    let list: String = f.files.iter().filter(|p| p.rel == program || looks_like_content(&p.rel) || p.rel.contains(".so.")).map(|p| format!("{}\n{}\n{}\n", p.rel, p.size, p.time)).collect();
    installer::sha256(list.as_bytes())
}

#[cfg(unix)]
fn may_run(p: &Path) -> bool { use std::os::unix::fs::PermissionsExt; fs::metadata(p).is_ok_and(|m| m.permissions().mode() & 0o100 != 0) }
#[cfg(not(unix))]
fn may_run(_: &Path) -> bool { false }

fn pack(root: &Path, program: &str, f: &Found, to: &Path, step: &dyn Fn(u64, u64)) -> R<()> {
    let bad = |e: &dyn std::fmt::Display| format!("Can't make the copy: {e}");
    let mut z = zip::ZipWriter::new(std::io::BufWriter::new(fs::File::create(to).map_err(|e| bad(&e))?));
    let how = zip::write::SimpleFileOptions::default().compression_level(Some(3)).large_file(true);
    let note = Note {
        program: program.into(), times: f.files.iter().map(|p| (p.rel.clone(), p.time)).collect(), links: f.links.clone(),
        run: f.files.iter().filter(|p| may_run(&root.join(&p.rel))).map(|p| p.rel.clone()).collect(),
    };
    z.start_file(NOTE, how).map_err(|e| bad(&e))?;
    z.write_all(&serde_json::to_vec(&note).map_err(|e| bad(&e))?).map_err(|e| bad(&e))?;
    let (mut buf, mut done, total) = (vec![0; 1 << 20], 0, f.size.max(1));
    for p in &f.files {
        let from = root.join(&p.rel);
        let read = |e: std::io::Error| format!("Can't read {}: {e}", from.display());
        z.start_file(format!("files/{}", p.rel), how).map_err(|e| bad(&e))?;
        let mut src = fs::File::open(&from).map_err(read)?;
        loop {
            let n = src.read(&mut buf).map_err(read)?;
            if n == 0 { break }
            z.write_all(&buf[..n]).map_err(|e| bad(&e))?;
            done += n as u64;
            step(done.min(total), total);
        }
    }
    z.finish().map_err(|e| bad(&e))?.into_inner().map_err(|e| bad(&e))?.sync_all().map_err(|e| bad(&e))
}

/// Does a link stay inside the folder?
fn link_inside(rel: &str, target: &str) -> bool {
    if target.is_empty() || target.starts_with('/') || target.contains(['\\', ':', '\0']) { return false }
    let mut depth = rel.split('/').count() as i64 - 1;
    target.split('/').all(|p| { match p { ".." => depth -= 1, "" | "." => {} _ => depth += 1 } depth >= 0 })
}

/// Unpacks a copy into an empty folder. Returns the program to start.
fn unpack(from: &Path, to: &Path, step: &dyn Fn(u64, u64)) -> R<String> {
    let bad = |e: &dyn std::fmt::Display| format!("Can't open the copy from your backup: {e}");
    let write = |p: &Path, e: std::io::Error| match e.raw_os_error() { Some(28 | 112) => "There isn't enough space left on that drive.".to_string(), _ => format!("Can't write {}: {e}", p.display()) };
    let mut z = zip::ZipArchive::new(std::io::BufReader::new(fs::File::open(from).map_err(|e| bad(&e))?)).map_err(|e| bad(&e))?;
    let mut text = vec![];
    z.by_name(NOTE).map_err(|e| bad(&e))?.take(64 << 20).read_to_end(&mut text).map_err(|e| bad(&e))?;
    let note: Note = serde_json::from_slice(&text).map_err(|e| bad(&e))?;
    let total = z.len() as u64;
    for i in 0..z.len() {
        let mut f = z.by_index(i).map_err(|e| bad(&e))?;
        let name = f.name().to_string();
        let Some(rel) = name.strip_prefix("files/") else { continue };
        if !safe(rel) { return Err(bad(&"it contains something odd.")) }
        let dst = to.join(rel);
        fs::create_dir_all(dst.parent().ok_or("Strange path.")?).map_err(|e| write(&dst, e))?;
        let mut out = fs::File::create(&dst).map_err(|e| write(&dst, e))?;
        std::io::copy(&mut f, &mut out).map_err(|e| write(&dst, e))?;
        if let Some(t) = note.times.get(rel) { let _ = out.set_modified(UNIX_EPOCH + Duration::from_secs((*t).max(0) as u64)); }
        step(i as u64, total);
    }
    for rel in note.run.iter().filter(|r| safe(r)) { let p = to.join(rel); if !escapes(to, &p) { installer::make_executable(&p); } }
    // Links last, so that no file can be written through one.
    for (rel, target) in &note.links {
        let p = to.join(rel);
        if !safe(rel) || !link_inside(rel, target) || p.exists() || p.is_symlink() { continue }
        fs::create_dir_all(p.parent().ok_or("Strange path.")?).map_err(|e| write(&p, e))?;
        if escapes(to, &p) { continue }
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, &p).map_err(|e| write(&p, e))?;
    }
    if !safe(&note.program) || !to.join(&note.program).exists() { return Err(bad(&"the program isn't in it.")) }
    step(total, total);
    Ok(note.program)
}

/// `from`: the system that made the copy.
fn cloud_path(id: &str, from: &str) -> String { format!("programs/{id}/{from}.zip") }

impl Core {
    pub fn program_parts(&self, b: &AppBox) -> R<(PathBuf, Option<String>, String)> {
        // Moved into OpenClient's folder: then everything in there belongs to it.
        if let (true, Some(rel)) = (b.moved_in, b.installed.as_ref().and_then(|i| i.executable.clone())) {
            let root = self.dir(&b.id).current();
            if !root.join(&rel).exists() { return Err(format!("{} isn't in {} anymore.", b.name, root.display())) }
            return Ok((root, None, rel))
        }
        let p = b.own_program().ok_or("This only works for a program that you added from this computer.")?;
        Core::own_there(b)?;
        let (root, only) = b.own_parts().ok_or("Strange path.")?;
        if only.is_none() && crate::own::too_broad(&root) { return Err(format!("{} also holds other things, so OpenClient can't tell what belongs to {}. Put the program in a folder of its own first.", root.display(), b.name)) }
        let rel = p.strip_prefix(&root).map_err(|e| e.to_string())?.to_string_lossy().replace('\\', "/");
        Ok((root, only, rel))
    }

    /// Is the copy really there, and whole?
    pub fn program_saved(&self, id: &str, from: &str, c: &ProgramCopy) -> bool {
        if self.on_drive() { return self.drive.index().get(&cloud_path(id, from)).is_some_and(|e| e.size == c.size) }
        self.backup_folder().is_some_and(|f| fs::metadata(Store::at(&f).0.join(cloud_path(id, from))).is_ok_and(|m| m.len() == c.size))
    }

    pub fn program_info(&self, b: &AppBox) -> Value {
        let copy = crate::own::copy_for(&b.programs, OS);
        let (mut v, found) = (json!({ "keeps": b.keeps_program.is_some(), "backup": self.backup_folder().is_some() && !b.no_backup }), self.program_parts(b).and_then(|(root, only, _)| Ok((scan(&root, only.as_deref())?, only.map_or(root.clone(), |o| root.join(o))))));
        match found { Ok((f, at)) => { v["size"] = json!(f.size); v["files"] = json!(f.files.len()); v["folder"] = json!(at); } Err(e) => v["problem"] = json!(e) }
        if let Some((from, c)) = copy { v["copy"] = json!({ "by": c.value.by, "mine": c.value.device == self.device, "size": c.value.size, "time": c.time, "there": self.program_saved(&b.id, from, &c.value) }); }
        v
    }

    /// For a program like Game/bin/game.exe: which folder is the whole game?
    pub fn program_folder(&self, id: &str, dir: &Path) -> R<()> {
        let before = self.db.get(id)?;
        let p = before.own_program().ok_or("This only works for a program that you added from this computer.")?;
        if !p.starts_with(dir) { return Err("The program isn't in that folder.".into()) }
        if crate::own::too_broad(dir) { return Err(format!("{} also holds other things. Choose the folder of just this program.", dir.display())) }
        self.db.edit(id, |b| {
            b.program_dir = Some(dir.to_string_lossy().into_owned());
            // "{app}/saves" was seen from the old folder.
            if let (Some(old), Some(new)) = (before.own_folder(), b.own_folder()) { crate::own::rebase(b, &old, &new); }
        })?;
        self.changed();
        Ok(())
    }

    pub async fn program_keep(self: &Arc<Self>, id: &str, on: bool) -> R<()> {
        let b = self.db.get(id)?;
        if on {
            self.program_parts(&b)?;
            if self.backup_folder().is_none() { return Err("Choose a place for your backup first, in the settings under Backup.".into()) }
            self.db.edit(id, |b| b.keeps_program = Some(now()))?;
            self.changed();
            return self.program_save(id, false)
        }
        if self.copying.lock().unwrap().contains(&(id.to_string(), "program".into())) { return Err("It's still being copied. Wait until that's done.".into()) }
        self.program_forget(&b).await?;
        self.sync_soon();
        Ok(())
    }

    /// Takes the copy out of the backup. The program itself stays where it is.
    pub async fn program_forget(self: &Arc<Self>, b: &AppBox) -> R<()> {
        let Some(since) = b.keeps_program else { return Ok(()) };
        // Another computer made a newer one? Then that one isn't ours to remove.
        let theirs = b.programs.get(OS).is_some_and(|c| c.time > since && !c.value.device.is_empty() && c.value.device != self.device);
        if !theirs {
            if self.on_drive() { self.drive.trash(&cloud_path(&b.id, OS)).await?; } else if let Some(f) = self.backup_folder() {
                let p = Store::at(&f).0.join(cloud_path(&b.id, OS));
                if p.is_file() { fs::remove_file(&p).map_err(|e| format!("Can't remove the copy: {e}"))?; }
            }
        }
        self.db.edit(&b.id, |b| {
            b.keeps_program = None;
            if !theirs { let t = b.programs.get(OS).map_or(0, |c| c.time + 1); b.programs.insert(OS.into(), Timed { time: now().max(t), value: ProgramCopy::default() }); }
        })?;
        self.changed();
        Ok(())
    }

    /// Makes the copy in the background. `quiet`: OpenClient does it by itself, so problems only go in the log.
    pub fn program_save(self: &Arc<Self>, id: &str, quiet: bool) -> R<()> {
        let b = self.db.get(id)?;
        let (root, only, program) = self.program_parts(&b)?;
        let folder = self.backup_folder().ok_or("Choose a place for your backup first, in the settings under Backup.")?;
        if self.running.lock().unwrap().contains(id) { return if quiet { Ok(()) } else { Err(format!("Close {} first.", b.name)) } }
        let key = (id.to_string(), "program".to_string());
        if !self.copying.lock().unwrap().insert(key.clone()) { return Ok(()) }
        self.changed();
        let (me, id) = (self.clone(), id.to_string());
        std::thread::spawn(move || {
            let turn = me.copy_turn.lock().unwrap_or_else(|e| e.into_inner());
            let step = me.stepper(&id, format!("Copying {} to your backup", b.name));
            let mut print = String::new();
            let r = (|| -> R<()> {
                let store = Store::at(&folder);
                let cloud = me.on_drive();
                if !cloud { store.prepare()?; }
                let to = store.0.join(cloud_path(&id, OS));
                // Never looks like a finished copy, also not to your cloud app.
                let half = if cloud { me.data.join("downloads").join(format!("{id}.program.tmp")) } else { to.with_extension("openclient-tmp") };
                fs::create_dir_all(half.parent().ok_or("Strange path.")?).map_err(|e| e.to_string())?;
                let done = (|| {
                    let found = scan(&root, only.as_deref())?;
                    print = print_of(&found, &program);
                    pack(&root, &program, &found, &half, &step)?;
                    let (sha, size) = (installer::sha256_file(&half)?, fs::metadata(&half).map_err(|e| e.to_string())?.len());
                    // Switched off or removed while we were busy? Then don't put it there after all.
                    if me.db.get(&id)?.keeps_program.is_none() { return Ok(()) }
                    if cloud { tauri::async_runtime::block_on(me.drive.upload(&cloud_path(&id, OS), &half, &step))?; }
                    else { fs::rename(&half, &to).map_err(|e| format!("Can't make the copy: {e}"))?; }
                    let value = ProgramCopy { device: me.device.clone(), by: crate::sync::device_name(), size, sha, print: print.clone(), kind: crate::own::kind_of(Path::new(&program)).into() };
                    me.db.edit(&id, |b| { let t = b.programs.get(OS).map_or(0, |c| c.time + 1); b.programs.insert(OS.into(), Timed { time: now().max(t), value }); })
                })();
                let _ = fs::remove_file(&half);
                done
            })();
            drop(turn);
            step(0, 0);
            me.copying.lock().unwrap().remove(&key);
            // Don't try the same thing again every 15 minutes.
            let _ = me.db.set_setting(&format!("program_failed:{id}"), if r.is_err() { &print } else { "" });
            me.log(&id, match &r { Ok(()) => "The program is in your backup".to_string(), Err(e) => format!("The program couldn't be copied to your backup: {e}") });
            if let (Err(e), false) = (&r, quiet) { let _ = me.app.emit("problem", e); }
            me.changed();
            if r.is_ok() { me.sync_soon(); }
        });
        Ok(())
    }

    /// Runs after every sync: was a program updated, or did you switch to another place for your backup?
    pub fn programs_update(self: &Arc<Self>) {
        for b in self.db.boxes().unwrap_or_default() {
            let Some(since) = b.keeps_program else { continue };
            let copy = b.programs.get(OS);
            // You switched it on or off on another computer later. Then that computer decides.
            if copy.is_some_and(|c| c.time > since && c.value.device != self.device) { let _ = self.db.edit(&b.id, |b| b.keeps_program = None); continue }
            let Ok((root, only, program)) = self.program_parts(&b) else { continue };
            let Ok(found) = scan(&root, only.as_deref()) else { continue };
            let print = print_of(&found, &program);
            if copy.is_some_and(|c| c.value.print == print && self.program_saved(&b.id, OS, &c.value)) || self.db.setting(&format!("program_failed:{}", b.id)).as_ref() == Some(&print) { continue }
            let _ = self.program_save(&b.id, true);
        }
    }

    /// Brings the program from your backup to this computer.
    pub async fn program_get(self: &Arc<Self>, id: &str, library: Option<String>) -> R<()> {
        {
            let _busy = self.claim(id)?;
            let b = self.db.get(id)?;
            if !b.is_own() || b.installed.is_some() { return Err(format!("You already have {} here.", b.name)) }
            let (from_os, c) = crate::own::copy_for(&b.programs, OS).map(|(from, c)| (from.clone(), c.value.clone())).ok_or_else(|| format!("There is no copy of {} for this system in your backup.", b.name))?;
            // This computer made that copy itself? Then it goes on keeping it, see own_free in moving.rs.
            let ours = b.keeps_program.is_some() && c.device == self.device && from_os == OS;
            let folder = self.backup_folder().ok_or("Choose a place for your backup first, in the settings under Backup.")?;
            if !self.program_saved(id, &from_os, &c) { return Err(format!("The copy of {} isn't completely in your backup yet. Try again later.", b.name)) }
            // Saves may be waiting in the folder that it already has. Then it stays there.
            let lib = library.filter(|_| !self.dir(id).0.exists()).or_else(|| self.dir(id).0.exists().then(|| b.library.clone().unwrap_or_else(|| crate::library::MAIN.into()))).unwrap_or_else(|| self.default_library());
            crate::library::writable(&self.library_path(Some(&lib)))?;
            self.db.edit(id, |b| b.library = Some(lib))?;
            let (me, dir, name) = (self.clone(), self.dir(id), b.name.clone());
            let own = id.to_string();
            let program = tokio::task::spawn_blocking(move || -> R<String> {
                if dir.current().exists() { return Err(format!("{} already exists.", dir.current().display())) }
                let step = me.stepper(&own, format!("Getting {name} from your backup"));
                let (staging, half) = (dir.0.join("staging"), me.data.join("downloads").join(format!("{own}.program.zip")));
                let r = (|| {
                    let from = if me.on_drive() {
                        let e = me.drive.index().get(&cloud_path(&own, &from_os)).cloned().ok_or("The copy isn't in your Google Drive anymore.")?;
                        tauri::async_runtime::block_on(me.drive.download(&e, &half, &step))?;
                        half.clone()
                    } else { Store::at(&folder).0.join(cloud_path(&own, &from_os)) };
                    if installer::sha256_file(&from)? != c.sha { return Err("The copy in your backup is damaged or not complete yet.".to_string()) }
                    let _ = fs::remove_dir_all(&staging);
                    fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
                    let program = unpack(&from, &staging, &step)?;
                    fs::rename(&staging, dir.current()).map_err(|e| format!("Can't put it in place: {e}"))?;
                    Ok(program)
                })();
                let _ = fs::remove_dir_all(&staging);
                let _ = fs::remove_file(&half);
                step(0, 0);
                r
            }).await.map_err(|e| e.to_string())??;
            self.db.edit(id, |b| {
                crate::own::fit_runner(b, Path::new(&program));
                b.installed = Some(Installed { version: String::new(), asset: String::new(), sha256: String::new(), verified: false, executable: Some(program), develop: false });
                b.moved_in = ours;
                b.trusted = ours; // from somewhere else? Then ask once before it runs
            })?;
            // The saves in this copy can be older than the ones we last saw here. Forget those, or an old save looks like a new change.
            self.db.set_setting(&format!("saves:{id}"), "")?;
        }
        self.changed();
        self.sync(Some(id)).await.map(|_| ())
    }

    /// Shows progress on the tile, but not more than a few times per second. Total 0 = done.
    pub fn stepper(self: &Arc<Self>, id: &str, label: String) -> impl Fn(u64, u64) + Sync {
        let (me, id, last) = (self.clone(), id.to_string(), Mutex::new(None::<Instant>));
        move |done, total| {
            let mut last = last.lock().unwrap();
            if done == total || last.is_none_or(|l| l.elapsed().as_millis() > 200) {
                *last = Some(Instant::now());
                let _ = me.app.emit("progress", json!({ "id": id, "stage": if total == 0 { "" } else { &label }, "done": done, "total": total }));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(root: &Path, rel: &str, text: &str, time: u64) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, text).unwrap();
        fs::File::options().write(true).open(&p).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(time)).unwrap();
    }

    #[test]
    fn a_program_is_the_same_on_another_computer() {
        let t = tempfile::tempdir().unwrap();
        let (a, b, z) = (t.path().join("a"), t.path().join("b"), t.path().join("p.zip"));
        put(&a, "bin/game", "program", 1_000_000);
        put(&a, "saves/one.sav", "old save", 2_000_000);
        installer::make_executable(&a.join("bin/game"));
        #[cfg(unix)]
        { std::os::unix::fs::symlink("bin/game", a.join("start")).unwrap(); std::os::unix::fs::symlink("/etc", a.join("out")).unwrap(); }
        let f = scan(&a, None).unwrap();
        assert_eq!((f.files.len(), f.size), (2, 15));
        pack(&a, "bin/game", &f, &z, &|_, _| {}).unwrap();
        assert_eq!(unpack(&z, &b, &|_, _| {}).unwrap(), "bin/game");
        let time = |p: &str| fs::metadata(b.join(p)).unwrap().modified().unwrap().duration_since(UNIX_EPOCH).unwrap().as_secs();
        assert_eq!((time("bin/game"), time("saves/one.sav")), (1_000_000, 2_000_000), "an old save doesn't look new");
        #[cfg(unix)]
        {
            assert!(may_run(&b.join("bin/game")) && !may_run(&b.join("saves/one.sav")));
            assert_eq!(fs::read_to_string(b.join("start")).unwrap(), "program");
            assert!(!b.join("out").is_symlink(), "a link to the rest of the computer doesn't come along");
        }
    }

    #[test]
    fn only_takes_the_one_file_of_an_appimage() {
        let t = tempfile::tempdir().unwrap();
        put(t.path(), "One.AppImage", "1", 5);
        put(t.path(), "Taxes.pdf", "private", 5);
        assert_eq!(scan(t.path(), Some("One.AppImage")).unwrap().files.iter().map(|p| p.rel.as_str()).collect::<Vec<_>>(), ["One.AppImage"]);
    }

    #[test]
    fn a_new_save_is_no_reason_for_a_new_copy() {
        let t = tempfile::tempdir().unwrap();
        put(t.path(), "game", "1", 5);
        put(t.path(), "data.pak", "1", 5);
        put(t.path(), "one.sav", "1", 5);
        let p = || print_of(&scan(t.path(), None).unwrap(), "game");
        let first = p();
        put(t.path(), "one.sav", "22", 9);
        put(t.path(), "new.log", "x", 9);
        assert_eq!(p(), first);
        put(t.path(), "data.pak", "1", 6);
        let second = p();
        assert_ne!(second, first);
        put(t.path(), "game", "2", 7);
        assert_ne!(p(), second, "also a program without a file type");
    }

    #[test]
    fn a_changed_backup_cant_write_elsewhere() {
        let t = tempfile::tempdir().unwrap();
        let zip = |files: &[&str], note: Value| {
            let p = t.path().join("bad.zip");
            let mut z = zip::ZipWriter::new(fs::File::create(&p).unwrap());
            let how = zip::write::SimpleFileOptions::default();
            z.start_file(NOTE, how).unwrap();
            z.write_all(note.to_string().as_bytes()).unwrap();
            for f in files { z.start_file(*f, how).unwrap(); z.write_all(b"x").unwrap(); }
            z.finish().unwrap();
            p
        };
        let to = t.path().join("to/deep");
        assert!(unpack(&zip(&["files/../../evil"], json!({ "program": "a" })), &to, &|_, _| {}).is_err());
        assert!(unpack(&zip(&["files/a"], json!({ "program": "../../bad.zip" })), &to, &|_, _| {}).is_err());
        assert!(unpack(&zip(&["files/a"], json!({ "program": "gone" })), &to, &|_, _| {}).is_err());
        assert!(!t.path().join("evil").exists() && !t.path().join("to/evil").exists());
        for (rel, target, ok) in [("a/b", "c", true), ("a/b", "../c", true), ("a/b", "../../c", false), ("a", "/etc", false), ("a/b", "x/../../../c", false), ("a", "C:\\x", false)] { assert_eq!(link_inside(rel, target), ok, "{rel} -> {target}"); }
    }
}
