//! Moves a game that you added yourself into OpenClient's folder, and back out again.
//!
//! It may be the only copy that you have. So on the same drive it's one rename. To another drive, OpenClient copies it,
//! compares every file, and only then deletes the original. Whatever goes wrong before that, the original stays.

use crate::{installer::sha256_file, library, model::*, own, programs::scan, Core, R};
use std::{fs, path::Path, sync::Arc};

/// Copies `from` (or only the file `only` in it) to the folder `to`, and checks the result. Nothing is deleted.
fn copy_checked(from: &Path, only: Option<&str>, to: &Path, step: &dyn Fn(u64, u64)) -> R<()> {
    let bad = |e: &dyn std::fmt::Display| format!("Couldn't move it, so everything stayed where it was: {e}");
    let was = scan(from, only)?;
    match only {
        Some(o) if !from.join(o).is_dir() => fs::create_dir_all(to).and_then(|_| {
            fs::copy(from.join(o), to.join(o))?;
            let time = fs::metadata(from.join(o))?.modified()?;
            fs::File::options().write(true).open(to.join(o))?.set_modified(time)
        }),
        Some(o) => library::copy_tree(&from.join(o), &to.join(o)),
        None => library::copy_tree(from, to),
    }.map_err(|e| bad(&e))?;
    let is = scan(to, None)?;
    if was.links != is.links || was.files.len() != is.files.len() { return Err(bad(&"not every file arrived.")) }
    let mut done = 0;
    for (a, b) in was.files.iter().zip(&is.files) {
        if a.rel != b.rel || a.size != b.size || sha256_file(&from.join(&a.rel))? != sha256_file(&to.join(&b.rel))? { return Err(bad(&format!("{} isn't the same after copying.", a.rel))) }
        done += a.size;
        step(done.min(was.size), was.size.max(1));
    }
    Ok(())
}

/// Puts it in `to`, which may not exist yet. True = the original is still there, and can be deleted once everything else worked.
fn place(from: &Path, only: Option<&str>, to: &Path, step: &dyn Fn(u64, u64)) -> R<bool> {
    if to.exists() { return Err(format!("{} already exists.", to.display())) }
    let up = to.parent().ok_or("Strange folder.")?;
    fs::create_dir_all(up).map_err(|e| format!("Can't make {}: {e}", up.display()))?;
    match only {
        None => if fs::rename(from, to).is_ok() { return Ok(false) },
        Some(o) => {
            fs::create_dir(to).map_err(|e| format!("Can't make {}: {e}", to.display()))?;
            if fs::rename(from.join(o), to.join(o)).is_ok() { return Ok(false) }
            let _ = fs::remove_dir(to);
        }
    }
    let half = up.join(format!("{}.moving", to.file_name().unwrap_or_default().to_string_lossy())); // never looks finished
    let _ = fs::remove_dir_all(&half);
    copy_checked(from, only, &half, step).and_then(|_| fs::rename(&half, to).map_err(|e| format!("Can't put it in place: {e}"))).inspect_err(|_| { let _ = fs::remove_dir_all(&half); })?;
    Ok(true)
}

/// Undoes a rename, if we couldn't write down where the game went.
fn undo(from: &Path, only: Option<&str>, to: &Path, copied: bool) {
    if copied { let _ = fs::remove_dir_all(to); return }
    match only { None => { let _ = fs::rename(to, from); } Some(o) => { let _ = fs::rename(to.join(o), from.join(o)); let _ = fs::remove_dir(to); } }
}

fn delete(from: &Path, only: Option<&str>) -> std::io::Result<()> {
    let p = only.map_or(from.to_path_buf(), |o| from.join(o));
    if p.is_dir() { fs::remove_dir_all(p) } else { fs::remove_file(p) }
}

/// A folder name that every system accepts.
fn folder_name(name: &str) -> String {
    let s: String = name.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c }).collect();
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let s = s.trim_matches('.').trim();
    if s.is_empty() { "Game".into() } else { s.into() }
}

impl Core {
    /// Is the game itself in OpenClient's folder? Then deleting that folder deletes the game.
    pub fn own_inside(&self, b: &AppBox) -> bool {
        b.is_own() && b.installed.is_some() && b.own_program().is_none_or(|p| p.starts_with(self.dir(&b.id).0))
    }

    /// Folders that something else depends on.
    fn may_move(&self, id: &str, root: &Path) -> R<()> {
        let mine = self.dir(id).0;
        if root.starts_with(&mine) && !root.starts_with(mine.join("disc")) { return Err("It's already in OpenClient's folder.".into()) }
        let mut keep = vec![self.data.clone()];
        keep.extend(self.backup_folder());
        keep.extend(self.libraries().into_iter().map(|l| l.path));
        keep.extend(std::env::current_exe());
        if keep.iter().any(|k| k.starts_with(root)) || self.backup_folder().is_some_and(|b| root.starts_with(b)) { return Err(format!("{} also holds files of OpenClient itself, so it can't be moved.", root.display())) }
        if let Some(o) = self.db.boxes()?.iter().find(|o| o.id != id && o.own_program().is_some_and(|p| p.starts_with(root))) { return Err(format!("{} is in that folder too. Choose the folder of just this game first.", o.name)) }
        Ok(())
    }

    /// Moves the game into OpenClient's folder. Returns a remark if the original couldn't be deleted.
    pub async fn own_move_in(self: &Arc<Self>, id: &str) -> R<Option<String>> {
        let _busy = self.claim(id)?;
        let b = self.db.get(id)?;
        if self.copying.lock().unwrap().contains(&(id.to_string(), "program".into())) { return Err("It's still being copied to your backup. Wait until that's done.".into()) }
        let old = b.own_program().ok_or("It's already in OpenClient's folder.")?;
        let (root, only, rel) = self.program_parts(&b)?;
        if only.is_none() { self.may_move(id, &root)?; } else if old.starts_with(self.dir(id).0) { return Err("It's already in OpenClient's folder.".into()) }
        // It may already have a folder, with saves or a pretend Windows in it. Then it stays there.
        let lib = if self.dir(id).0.exists() { b.library.clone() } else { Some(self.default_library()) };
        library::writable(&self.library_path(lib.as_deref()))?;
        let dir = self.library_path(lib.as_deref()).join(id);
        let (me, name, from, one, to) = (self.clone(), b.name.clone(), root.clone(), only.clone(), dir.join("current"));
        let own_id = id.to_string();
        let copied = tokio::task::spawn_blocking(move || {
            let step = me.stepper(&own_id, format!("Moving {name}"));
            step(0, 1);
            let r = place(&from, one.as_deref(), &to, &step);
            step(0, 0);
            r
        }).await.map_err(|e| e.to_string())??;
        let to = dir.join("current");
        // For a loose file, "{app}" was the folder around it. That one doesn't come along.
        let stays = only.is_some();
        let done = self.db.edit(id, |b| {
            if let Some(i) = &mut b.installed { i.executable = Some(rel.clone()); }
            b.library = lib;
            b.moved_in = true;
            b.program_dir = None;
            if stays { for p in b.save_dirs.values_mut().filter_map(|d| d.get_mut(OS)) { if let Some(r) = p.strip_prefix("{app}/") { *p = own::portable(&root.join(r).to_string_lossy(), None); } } }
        });
        if let Err(e) = done { undo(&root, only.as_deref(), &to, copied); return Err(e) }
        crate::flash::moved(&dir, &old, &to.join(&rel));
        self.may_have_changed(id);
        self.log(id, format!("Moved from {}", root.display()));
        let left = if copied { delete(&root, only.as_deref()).err() } else { None };
        self.changed();
        Ok(left.map(|e| format!("{} is in OpenClient's folder now, but the original in {} couldn't be deleted: {e}. You can do that yourself.", b.name, root.display())))
    }

    /// Puts the game back in a folder that you choose. OpenClient still starts it.
    pub async fn own_move_out(self: &Arc<Self>, id: &str, folder: &Path) -> R<String> {
        let _busy = self.claim(id)?;
        let b = self.db.get(id)?;
        let rel = b.installed.as_ref().and_then(|i| i.executable.clone()).filter(|_| b.is_own() && b.own_program().is_none()).ok_or("This game isn't in OpenClient's folder.")?;
        if self.copying.lock().unwrap().contains(&(id.to_string(), "program".into())) { return Err("It's still being copied to your backup. Wait until that's done.".into()) }
        if !folder.is_absolute() || !folder.is_dir() { return Err("Choose a folder first.".into()) }
        if folder.starts_with(self.dir(id).0) { return Err("Choose a folder outside of OpenClient's own.".into()) }
        let (from, to) = (self.dir(id).current(), folder.join(folder_name(&b.name)));
        if own::too_broad(&to) { return Err("Choose another folder. Other programs live in that one.".into()) }
        let (me, name, src, dst, own_id) = (self.clone(), b.name.clone(), from.clone(), to.clone(), id.to_string());
        let copied = tokio::task::spawn_blocking(move || {
            let step = me.stepper(&own_id, format!("Moving {name}"));
            step(0, 1);
            let r = place(&src, None, &dst, &step);
            step(0, 0);
            r
        }).await.map_err(|e| e.to_string())??;
        let program = to.join(&rel);
        if let Err(e) = self.db.edit(id, |b| {
            if let Some(i) = &mut b.installed { i.executable = Some(program.to_string_lossy().into_owned()); }
            b.moved_in = false;
            // One Flash game stays one file. Of all others, this whole folder belongs to it.
            b.program_dir = (own::kind_of(&program) != "flash" || fs::read_dir(&to).is_ok_and(|d| d.count() > 1)).then(|| to.to_string_lossy().into_owned());
        }) { undo(&from, None, &to, copied); return Err(e) }
        crate::flash::moved(&self.dir(id).0, &from.join(&rel), &program);
        self.may_have_changed(id);
        if copied { let _ = fs::remove_dir_all(&from); }
        self.log(id, format!("Moved to {}", to.display()));
        self.changed();
        Ok(to.to_string_lossy().into_owned())
    }

    /// Deletes the game from this computer. Only if the whole game is in your backup, so you can get it back.
    pub async fn own_free(self: &Arc<Self>, id: &str) -> R<()> {
        let b = self.db.get(id)?;
        if !self.own_inside(&b) { return Err("You added this program yourself, so OpenClient doesn't uninstall it.".into()) }
        if b.own_program().is_some() { return Err("An installer put this game here, so it can only be removed together with its tile.".into()) }
        // The newest saves first. A save in the game's own folder goes away with it.
        self.sync(Some(id)).await?;
        let _busy = self.claim(id)?;
        let b = self.db.get(id)?;
        let saved = own::copy_for(&b.programs, OS).is_some_and(|(from, c)| self.program_saved(id, from, &c.value));
        if !saved || self.copying.lock().unwrap().contains(&(id.to_string(), "program".into())) { return Err(format!("{} isn't completely in your backup yet, and this may be your only copy. Turn on \"Back up the whole program\" first.", b.name)) }
        self.db.edit(id, |b| { b.installed = None; b.moved_in = false; b.trusted = false; })?;
        fs::remove_dir_all(self.dir(id).current()).map_err(|e| format!("Can't delete everything: {e}"))?;
        self.changed();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game(root: &Path) -> std::path::PathBuf {
        let g = root.join("Old Game");
        fs::create_dir_all(g.join("empty")).unwrap();
        fs::create_dir_all(g.join("bin")).unwrap();
        fs::write(g.join("bin/game.exe"), "program").unwrap();
        fs::write(g.join("save.dat"), "level 5").unwrap();
        g
    }

    #[test]
    fn copies_everything_before_the_original_may_go() {
        let t = tempfile::tempdir().unwrap();
        let (g, to) = (game(t.path()), t.path().join("to"));
        copy_checked(&g, None, &to, &|_, _| {}).unwrap();
        assert_eq!(fs::read_to_string(to.join("save.dat")).unwrap(), "level 5");
        assert!(to.join("empty").is_dir(), "some old games want their empty folders");
        assert!(g.join("bin/game.exe").exists(), "copying never deletes");
        assert!(scan(&g, None).unwrap().files == scan(&to, None).unwrap().files, "the dates too, so the backup doesn't need a new copy");
    }

    #[test]
    fn notices_a_file_that_isnt_the_same() {
        let t = tempfile::tempdir().unwrap();
        let (g, to) = (game(t.path()), t.path().join("to"));
        fs::create_dir_all(&to).unwrap();
        fs::write(to.join("from before.txt"), "x").unwrap();
        assert!(copy_checked(&g, None, &to, &|_, _| {}).unwrap_err().contains("stayed where it was"));
        assert!(g.join("save.dat").exists());
    }

    #[test]
    fn moves_and_moves_back() {
        let t = tempfile::tempdir().unwrap();
        let (g, to) = (game(t.path()), t.path().join("lib/x/current"));
        let copied = place(&g, None, &to, &|_, _| {}).unwrap();
        assert!(!copied && !g.exists() && to.join("bin/game.exe").exists());
        assert!(place(&to, None, t.path(), &|_, _| {}).unwrap_err().contains("already exists"));
        undo(&g, None, &to, copied);
        assert!(g.join("bin/game.exe").exists() && !to.exists());
        // One file out of a folder with others
        fs::write(t.path().join("a.swf"), "a").unwrap();
        fs::write(t.path().join("b.swf"), "b").unwrap();
        place(t.path(), Some("a.swf"), &to, &|_, _| {}).unwrap();
        assert!(to.join("a.swf").exists() && !t.path().join("a.swf").exists() && t.path().join("b.swf").exists());
        assert!(delete(t.path(), Some("b.swf")).is_ok() && g.exists());
    }

    #[test]
    fn names_that_every_system_accepts() {
        for (a, b) in [("Game: The \"Old\" One?", "Game The Old One"), ("../..", "Game"), ("a/b", "a b"), ("Mr.", "Mr")] { assert_eq!(folder_name(a), b); }
    }
}
