//! Copies a file or folder over another one, for modules that bring saves from one app to another.
//!
//! The order matters: first copy next to the old one, check that, and only then trade places.
//! The old one goes to `save-backups`. If anything fails, everything is as it was.

use crate::R;
use std::{fs, path::{Path, PathBuf}};

const MOST: usize = 50_000;

/// Everything in a folder, or just the one file. Links are left out: they can point anywhere.
fn files(from: &Path) -> R<Vec<(PathBuf, u64)>> {
    fn walk(p: &Path, rel: PathBuf, out: &mut Vec<(PathBuf, u64)>) -> R<()> {
        let bad = |e: std::io::Error| format!("Can't read {}: {e}", p.display());
        let m = fs::symlink_metadata(p).map_err(bad)?;
        if m.is_symlink() { return Ok(()) }
        if m.is_dir() { for e in fs::read_dir(p).map_err(bad)? { let e = e.map_err(bad)?; walk(&e.path(), rel.join(e.file_name()), out)?; } return Ok(()) }
        if crate::rpc::is_program(&rel.to_string_lossy().replace('\\', "/")) { return Ok(()) }
        if out.len() >= MOST { return Err("That's too many files for one copy.".into()) }
        out.push((rel, m.len()));
        Ok(())
    }
    let mut out = vec![];
    walk(from, PathBuf::new(), &mut out)?;
    Ok(out)
}

/// `step` hears how many bytes were added. In pieces, so the progress bar also moves during one very big file.
fn bytes(from: &Path, to: &Path, step: &dyn Fn(u64)) -> std::io::Result<()> {
    use std::io::{Read, Write};
    let (mut a, mut b, mut piece) = (fs::File::open(from)?, fs::File::create(to)?, vec![0u8; 1 << 20]);
    loop {
        let n = match a.read(&mut piece) { Ok(0) => break, Ok(n) => n, Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue, Err(e) => return Err(e) };
        b.write_all(&piece[..n])?;
        step(n as u64);
    }
    fs::set_permissions(to, a.metadata()?.permissions())
}

fn copy(from: &Path, to: &Path, size: u64, step: &dyn Fn(u64)) -> R<()> {
    let bad = |e: std::io::Error| match e.raw_os_error() { Some(28 | 112) => "There isn't enough space left on that drive.".to_string(), _ => format!("Can't copy {}: {e}", from.display()) };
    fs::create_dir_all(to.parent().ok_or("Strange path.")?).map_err(bad)?;
    bytes(from, to, step).map_err(bad)?;
    let same = fs::metadata(to).is_ok_and(|m| m.len() == size) && (size > 64 << 20 || crate::installer::sha256_file(from).ok() == crate::installer::sha256_file(to).ok());
    if !same { return Err(format!("The copy of {} isn't the same as the original. Is the other app still open?", from.display())) }
    #[cfg(windows)]
    { let mut p = fs::metadata(to).map_err(bad)?.permissions(); if p.readonly() { #[allow(clippy::permissions_set_readonly_false)] p.set_readonly(false); let _ = fs::set_permissions(to, p); } }
    // The date tells which save is the newest, so that has to survive.
    if let Ok(t) = fs::metadata(from).and_then(|m| m.modified()) { let _ = fs::File::options().write(true).open(to).and_then(|f| f.set_modified(t)); }
    Ok(())
}

fn remove(p: &Path) { if p.is_dir() { let _ = fs::remove_dir_all(p); } else { let _ = fs::remove_file(p); } }
/// For a single file there's no name to add.
fn inside(p: &Path, rel: &Path) -> PathBuf { if rel.as_os_str().is_empty() { p.into() } else { p.join(rel) } }
fn there(p: &Path) -> bool { fs::symlink_metadata(p).is_ok() }

/// `old`: where the replaced one goes. None = it isn't kept. `step` hears how much is done, and of how much. Returns how many files were copied.
pub fn swap(from: &Path, to: &Path, old: Option<&Path>, step: &dyn Fn(u64, u64)) -> R<usize> {
    if from.starts_with(to) || to.starts_with(from) { return Err("That's the same folder.".into()) }
    let list = files(from)?;
    if list.is_empty() { return Err("There's nothing in it to copy.".into()) }
    let beside = |end: &str| { let mut n = to.as_os_str().to_owned(); n.push(end); PathBuf::from(n) };
    let (half, aside) = (beside(".openclient-tmp"), beside(".openclient-old"));
    // Did it stop halfway the last time, like when the power went out? Then the old one is still aside.
    if there(&aside) { if there(to) { remove(&aside) } else { fs::rename(&aside, to).map_err(|e| e.to_string())? } }
    remove(&half);
    let done = (|| {
        let mine = if old.is_some() && there(to) { files(to)? } else { vec![] };
        let (all, so_far) = (list.iter().chain(&mine).map(|x| x.1).sum::<u64>(), std::cell::Cell::new(0));
        let add = |n: u64| { so_far.set(so_far.get() + n); step(so_far.get().min(all), all); };
        for (rel, size) in &list { copy(&inside(from, rel), &inside(&half, rel), *size, &add)?; }
        if let Some(old) = old { for (rel, size) in &mine { copy(&inside(to, rel), &inside(old, rel), *size, &add)?; } }
        Ok(())
    })();
    if let Err(e) = done { remove(&half); return Err(e) }
    let bad = |e: std::io::Error| format!("Can't replace {}: {e}. Is the app still open?", to.display());
    if there(to) { if let Err(e) = fs::rename(to, &aside) { remove(&half); return Err(bad(e)) } }
    if let Err(e) = fs::rename(&half, to) { let _ = fs::rename(&aside, to); remove(&half); return Err(bad(e)) }
    remove(&aside);
    Ok(list.len())
}

/// Everything in it was changed just now. A save that you put back is the newest one again, also for your other computers.
pub fn touch(p: &Path) {
    for (rel, _) in files(p).unwrap_or_default() { let _ = fs::File::options().write(true).open(inside(p, &rel)).and_then(|f| f.set_modified(std::time::SystemTime::now())); }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    fn put(p: PathBuf, text: &str, time: u64) {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, text).unwrap();
        fs::File::options().write(true).open(&p).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(time)).unwrap();
    }
    fn names(p: &Path) -> Vec<String> { let mut v: Vec<_> = fs::read_dir(p).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect(); v.sort(); v }

    #[test]
    fn trades_places_and_keeps_the_old_one() {
        let t = tempfile::tempdir().unwrap();
        let (a, b, old) = (t.path().join("a"), t.path().join("b/0"), t.path().join("old/x"));
        put(a.join("save.dat"), "new", 1000);
        put(a.join("deep/more.dat"), "more", 2000);
        put(a.join("evil.exe"), "x", 1);
        put(b.join("save.dat"), "mine", 3000);
        put(b.join("gone.dat"), "only here", 3000);
        let heard = std::cell::RefCell::new(vec![]);
        assert_eq!(swap(&a, &b, Some(&old), &|n, all| heard.borrow_mut().push((n, all))).unwrap(), 2);
        assert!(heard.borrow().iter().all(|h| h.1 == 20) && heard.borrow().last() == Some(&(20, 20)) && heard.borrow().is_sorted(), "both saves count, and it ends at the end: {:?}", heard.borrow());
        assert_eq!(names(&b), ["deep", "save.dat"], "exactly the other save, and never a program");
        assert_eq!(names(&t.path().join("b")), ["0"], "nothing is left lying around");
        assert_eq!(fs::metadata(b.join("save.dat")).unwrap().modified().unwrap(), UNIX_EPOCH + Duration::from_secs(1000));
        assert_eq!((fs::read_to_string(old.join("save.dat")).unwrap().as_str(), old.join("gone.dat").exists()), ("mine", true));
        assert_eq!(names(&a).len(), 3, "the other app's files stay");
        // One file works too.
        assert_eq!(swap(&a.join("save.dat"), &t.path().join("c/one.dat"), None, &|_, _| {}).unwrap(), 1);
        assert_eq!(fs::read_to_string(t.path().join("c/one.dat")).unwrap(), "new");
    }

    #[test]
    fn a_problem_changes_nothing() {
        let t = tempfile::tempdir().unwrap();
        let (a, b) = (t.path().join("a"), t.path().join("b"));
        fs::create_dir_all(&a).unwrap();
        put(b.join("save.dat"), "mine", 1);
        assert!(swap(&a, &b, None, &|_, _| {}).unwrap_err().contains("nothing in it"), "an empty save never replaces a real one");
        assert!(swap(&t.path().join("gone"), &b, None, &|_, _| {}).is_err());
        put(a.join("x"), "x", 1);
        assert!(swap(&a, &a.join("inside"), None, &|_, _| {}).is_err());
        // The place for the old one can't be made, because a file is in the way.
        put(t.path().join("file"), "", 1);
        assert!(swap(&a, &b, Some(&t.path().join("file/old")), &|_, _| {}).is_err());
        assert_eq!((fs::read_to_string(b.join("save.dat")).unwrap().as_str(), names(t.path())), ("mine", vec!["a".to_string(), "b".into(), "file".into()]));
        // It stopped halfway the last time: the old save was aside, and comes back first.
        fs::rename(&b, t.path().join("b.openclient-old")).unwrap();
        assert!(swap(&a, &b, Some(&t.path().join("file/old")), &|_, _| {}).is_err());
        assert_eq!(fs::read_to_string(b.join("save.dat")).unwrap(), "mine");
    }

    #[cfg(unix)]
    #[test]
    fn leaves_links_out() {
        let t = tempfile::tempdir().unwrap();
        put(t.path().join("a/save"), "s", 1);
        std::os::unix::fs::symlink("/etc", t.path().join("a/etc")).unwrap();
        assert_eq!(swap(&t.path().join("a"), &t.path().join("b"), None, &|_, _| {}).unwrap(), 1);
        assert_eq!(names(&t.path().join("b")), ["save"]);
    }
}
