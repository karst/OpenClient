//! Where OpenClient keeps its own files: settings, covers, and saves that were replaced.
//! Normally that's the usual folder of your system (like %APPDATA%\openclient). If you choose another one,
//! a small file in the usual folder says where the rest went. That's the only way to find it at the next start.

use crate::{db::Db, library, model::OS};
use serde::{Deserialize, Serialize};
use std::{fs, path::{Path, PathBuf}, process::Command};

type R<T> = Result<T, String>;
pub const FOLDER: &str = "OpenClientData";
const POINTER: &str = "location.json";
const DB: &str = "openclient.db";
/// Everything of ours. A list, so that a file of yours in the same folder is never copied or deleted.
const FOLDERS: [&str; 6] = ["artwork", "sounds", "scripts", "steam", "google-drive", "save-backups"];

#[derive(Serialize, Deserialize)]
struct Pointer {
    path: PathBuf,
    /// Where they came from. Deleted once OpenClient has started from the new place.
    #[serde(default)]
    old: Option<PathBuf>,
}

fn pointer(usual: &Path) -> Option<Pointer> { serde_json::from_str(&fs::read_to_string(usual.join(POINTER)).ok()?).ok() }

fn point(usual: &Path, p: &Pointer) -> R<()> {
    let (file, half) = (usual.join(POINTER), usual.join("location.new"));
    fs::create_dir_all(usual).and_then(|_| fs::write(&half, serde_json::to_string(p).unwrap())).and_then(|_| fs::rename(&half, &file)).map_err(|e| format!("Couldn't remember the new folder: {e}"))
}

/// The folder to use. Err is the folder you chose, when it's not there now, like on a drive that isn't connected.
pub fn find(usual: &Path) -> Result<PathBuf, PathBuf> {
    match pointer(usual) {
        Some(p) if p.path != usual => if used(&p.path) { Ok(p.path) } else { Err(p.path) },
        _ => Ok(usual.to_path_buf()),
    }
}

/// Does OpenClient already have files here?
pub fn used(dir: &Path) -> bool { dir.join(DB).is_file() }

/// Picking D:\Games gives D:\Games\OpenClientData.
pub fn from_choice(picked: &Path) -> R<PathBuf> {
    if !picked.is_absolute() { return Err("Choose a folder on this computer.".into()) }
    Ok(if picked.file_name().is_some_and(|n| n == FOLDER) { picked.to_path_buf() } else { picked.join(FOLDER) })
}

fn ours(dir: &Path) -> Vec<PathBuf> {
    let keys = fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_file() && p.extension().is_some_and(|x| x == "key"));
    FOLDERS.iter().map(|f| dir.join(f)).filter(|p| p.is_dir()).chain(keys).collect()
}

/// Copies everything. The database goes last: a folder without one doesn't count as OpenClient's.
/// Nothing is deleted here, so if anything goes wrong you keep what you had.
pub fn copy(db: &Db, from: &Path, to: &Path) -> R<()> {
    if used(to) { return Err("There are already files of OpenClient in that folder.".into()) }
    if to.starts_with(from) && to != from { return Err("Choose a folder outside of the one it's in now.".into()) }
    let new = !to.exists();
    library::writable(to)?;
    let mut done = vec![];
    let mut go = || {
        for p in ours(from) {
            let target = to.join(p.file_name().unwrap());
            if target.exists() { return Err(format!("{} already exists.", target.display())) }
            done.push(target.clone());
            if p.is_dir() { library::copy_tree(&p, &target).map(|_| ()) } else { fs::copy(&p, &target).map(|_| ()) }.map_err(|e| e.to_string())?;
        }
        let file = to.join(DB);
        for end in ["", "-wal", "-shm"] { done.push(to.join(format!("{DB}{end}"))); }
        db.copy_to(&file)?;
        // Covers are remembered with their full path.
        let copy = Db::open(&file)?;
        for b in copy.boxes()? {
            copy.edit(&b.id, |b| for p in b.artwork.values_mut() {
                if let Ok(rest) = Path::new(p.as_str()).strip_prefix(from) { *p = to.join(rest).to_string_lossy().into_owned(); }
            })?;
        }
        Ok(())
    };
    go().map_err(|e| {
        for p in &done { let _ = if p.is_dir() { fs::remove_dir_all(p) } else { fs::remove_file(p) }; }
        if new { let _ = fs::remove_dir(to); }
        format!("Couldn't move OpenClient's files, so everything stayed where it was: {e}")
    })
}

/// From the next start on, use this folder. `old` is cleaned up then.
pub fn switch(usual: &Path, path: &Path, old: Option<&Path>) -> R<()> { point(usual, &Pointer { path: path.into(), old: old.map(Into::into) }) }

/// Goes back to the usual folder, and leaves the other one alone.
pub fn forget(usual: &Path) -> R<()> { fs::remove_file(usual.join(POINTER)).map_err(|e| e.to_string()) }

/// OpenClient started from the new place, so the old files can go. Your apps stay, if they were in the same folder.
pub fn clean(usual: &Path, now: &Path) {
    let Some(Pointer { path, old: Some(old) }) = pointer(usual) else { return };
    if path != now || old == now || !used(now) { return }
    let mut ok = true;
    let mut all = ours(&old);
    all.extend([DB, "openclient.db-wal", "openclient.db-shm", "downloads"].iter().map(|f| old.join(f)).filter(|p| p.exists()));
    for p in all { ok &= if p.is_dir() { fs::remove_dir_all(&p) } else { fs::remove_file(&p) }.is_ok(); }
    if old != usual { let _ = fs::remove_dir(&old); } // only works when it's empty
    if !ok { return } // Windows may still be busy with a file. Try again at the next start
    let _ = if path == usual { forget(usual) } else { switch(usual, &path, None) };
}

/// Starts OpenClient again. After this, the running one has to close.
pub fn start_again() -> R<()> {
    let me = std::env::var_os("APPIMAGE").map(PathBuf::from).map_or_else(std::env::current_exe, Ok).map_err(|e| e.to_string())?;
    let mut c = Command::new(me);
    if OS == "linux" { crate::runner::clean_env(&mut c); }
    c.spawn().map(|_| ()).map_err(|e| format!("Close OpenClient and open it again. It couldn't do that by itself: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_there_and_back() {
        let t = tempfile::tempdir().unwrap();
        let (usual, new) = (t.path().join("usual"), t.path().join("disk").join(FOLDER));
        for d in ["artwork/a--b", "OpenClientApps/a--b", "downloads"] { fs::create_dir_all(usual.join(d)).unwrap(); }
        fs::write(usual.join("artwork/a--b/grid.png"), "g").unwrap();
        fs::write(usual.join("sgdb.key"), "k").unwrap();
        fs::write(usual.join("mine.txt"), "m").unwrap();
        let db = Db::open(&usual.join(DB)).unwrap();
        db.set_setting("x", "1").unwrap();
        assert_eq!(find(&usual), Ok(usual.clone()));
        copy(&db, &usual, &new).unwrap();
        db.set_setting("late", "1").unwrap();
        assert!(copy(&db, &usual, &new).is_err(), "never over other files");
        switch(&usual, &new, Some(&usual)).unwrap();
        drop(db);
        assert_eq!(find(&usual), Ok(new.clone()));
        clean(&usual, &new);
        assert!(!usual.join(DB).exists() && !usual.join("artwork").exists() && !usual.join("sgdb.key").exists() && !usual.join("downloads").exists());
        assert!(usual.join("OpenClientApps/a--b").exists() && usual.join("mine.txt").exists(), "not ours to delete");
        assert!(new.join("artwork/a--b/grid.png").exists() && new.join("sgdb.key").exists() && !new.join("mine.txt").exists());

        // The drive isn't connected
        fs::rename(t.path().join("disk"), t.path().join("away")).unwrap();
        assert_eq!(find(&usual), Err(new.clone()));
        fs::rename(t.path().join("away"), t.path().join("disk")).unwrap();

        let db = Db::open(&find(&usual).unwrap().join(DB)).unwrap();
        assert_eq!(db.setting("x").as_deref(), Some("1"));
        copy(&db, &new, &usual).unwrap();
        switch(&usual, &usual, Some(&new)).unwrap();
        drop(db);
        assert_eq!(find(&usual), Ok(usual.clone()));
        clean(&usual, &usual);
        assert!(!new.exists() && !usual.join(POINTER).exists() && usual.join("artwork/a--b/grid.png").exists());
    }

    #[test]
    fn a_failed_move_leaves_nothing_behind() {
        let t = tempfile::tempdir().unwrap();
        let (from, to) = (t.path().join("a"), t.path().join("b"));
        fs::create_dir_all(from.join("artwork")).unwrap();
        fs::create_dir_all(from.join("sounds")).unwrap();
        fs::create_dir_all(to.join("sounds")).unwrap(); // something of yours is in the way
        let db = Db::open(&from.join(DB)).unwrap();
        assert!(copy(&db, &from, &to).is_err());
        assert!(!to.join("artwork").exists() && to.join("sounds").exists() && used(&from) && !used(&to));
        assert!(copy(&db, &from, &from.join("x")).is_err());
    }
}
