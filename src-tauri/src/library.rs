//! Where apps are stored. Like Steam, there is a list of locations that you manage in the settings,
//! and every app lives in one of them. The first one is "OpenClientApps", next to OpenClient itself.

use serde::{Deserialize, Serialize};
use std::{fs, io, path::{Path, PathBuf}};

type R<T> = Result<T, String>;
pub const FOLDER: &str = "OpenClientApps";
pub const MAIN: &str = "main";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Library { pub id: String, pub path: PathBuf }

/// The folder that OpenClient itself is in, or None if that's not a place for apps (such as /usr/bin).
pub fn install_dir() -> Option<PathBuf> {
    // An AppImage runs from a temporary folder. This variable says where the real file is.
    if let Some(p) = std::env::var_os("APPIMAGE") { return PathBuf::from(p).parent().map(Path::to_path_buf) }
    let exe = std::env::current_exe().ok()?;
    // On a Mac the program is deep inside OpenClient.app. Take the folder around that.
    let outer = exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app")).unwrap_or(&exe);
    outer.parent().map(Path::to_path_buf)
}

/// Makes the folder if needed, and tries if we may write in it.
pub fn writable(dir: &Path) -> R<()> {
    let e = |e: io::Error| format!("OpenClient can't write in {}: {e}", dir.display());
    fs::create_dir_all(dir).map_err(e)?;
    let probe = dir.join(".openclient-test");
    fs::write(&probe, "").map_err(e)?;
    fs::remove_file(&probe).map_err(e)
}

/// `next_to` is where OpenClient is installed. `data` is the fallback for when that's a protected folder.
pub fn default_path(next_to: Option<PathBuf>, data: &Path) -> PathBuf {
    next_to.map(|d| d.join(FOLDER)).filter(|d| writable(d).is_ok()).unwrap_or_else(|| data.join(FOLDER))
}

/// Picking D:\Games gives D:\Games\OpenClientApps. Picking an OpenClientApps folder uses it as it is.
pub fn from_choice(picked: &Path) -> R<PathBuf> {
    if !picked.is_absolute() { return Err("Choose a folder on this computer.".into()) }
    let p = if picked.file_name().is_some_and(|n| n == FOLDER) { picked.to_path_buf() } else { picked.join(FOLDER) };
    writable(&p)?;
    Ok(p)
}

/// Older versions kept apps in the data folder. Moves them if that is instant (same drive).
/// Returns false if it isn't: then the old folder simply stays in use as an extra location.
pub fn adopt_old(old: &Path, new: &Path) -> bool {
    let apps: Vec<_> = fs::read_dir(old).into_iter().flatten().flatten().filter(|e| e.path().is_dir()).collect();
    for e in &apps {
        let to = new.join(e.file_name());
        if to.exists() || fs::rename(e.path(), to).is_err() { return false }
    }
    let _ = fs::remove_dir(old); // only works when empty, which is what we want
    true
}

/// Moves one app to another location. The original is deleted only after everything was copied.
pub fn move_dir(from: &Path, to: &Path) -> R<()> {
    if !from.exists() { return Ok(()) }
    if to.exists() { return Err(format!("{} already exists.", to.display())) }
    fs::create_dir_all(to.parent().ok_or("Strange folder.")?).map_err(|e| e.to_string())?;
    if fs::rename(from, to).is_ok() { return Ok(()) }
    let half = to.with_extension("moving"); // never looks like a finished app
    let _ = fs::remove_dir_all(&half);
    let done = copy_tree(from, &half).and_then(|_| fs::rename(&half, to));
    if let Err(e) = done {
        let _ = fs::remove_dir_all(&half);
        return Err(format!("Couldn't move it, so everything stayed where it was: {e}"));
    }
    fs::remove_dir_all(from).map_err(|e| format!("It was moved, but the old copy in {} couldn't be deleted: {e}", from.display()))
}

pub fn copy_tree(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for e in fs::read_dir(from)? {
        let e = e?;
        let (src, dst, kind) = (e.path(), to.join(e.file_name()), e.file_type()?);
        if kind.is_dir() { copy_tree(&src, &dst)?; continue }
        #[cfg(unix)]
        if kind.is_symlink() { std::os::unix::fs::symlink(fs::read_link(&src)?, &dst)?; continue }
        fs::copy(&src, &dst)?;
        // Keep the "last changed" time: that's how we recognise which settings files you edited.
        if let Ok(t) = e.metadata().and_then(|m| m.modified()) { let _ = fs::File::options().write(true).open(&dst).and_then(|f| f.set_modified(t)); }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_is_next_to_openclient_unless_protected() {
        let t = tempfile::tempdir().unwrap();
        let (app, data) = (t.path().join("app"), t.path().join("data"));
        assert_eq!(default_path(Some(app.clone()), &data), app.join(FOLDER));
        fs::write(t.path().join("file"), "").unwrap(); // a folder can't be made inside a file
        assert_eq!(default_path(Some(t.path().join("file")), &data), data.join(FOLDER));
        assert_eq!(from_choice(&app).unwrap(), app.join(FOLDER));
        assert_eq!(from_choice(&app.join(FOLDER)).unwrap(), app.join(FOLDER));
    }

    #[test]
    fn moves_apps_and_keeps_their_dates() {
        let t = tempfile::tempdir().unwrap();
        let old = t.path().join("old");
        fs::create_dir_all(old.join("game/current")).unwrap();
        fs::write(old.join("game/current/a.ini"), "x").unwrap();
        let date = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000);
        fs::File::options().write(true).open(old.join("game/current/a.ini")).unwrap().set_modified(date).unwrap();
        copy_tree(&old, &t.path().join("copy")).unwrap();
        assert_eq!(fs::metadata(t.path().join("copy/game/current/a.ini")).unwrap().modified().unwrap(), date);

        let new = t.path().join("new");
        fs::create_dir_all(&new).unwrap();
        assert!(adopt_old(&old, &new));
        assert!(new.join("game/current/a.ini").exists() && !old.exists());
        move_dir(&new.join("game"), &t.path().join("other/game")).unwrap();
        assert!(t.path().join("other/game/current/a.ini").exists() && !new.join("game").exists());
        assert!(move_dir(&t.path().join("other/game"), &new).is_err(), "never overwrites");
    }
}
