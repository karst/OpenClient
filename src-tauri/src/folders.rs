//! The Folders tab: where the files of an app are, and a button to open that in Explorer or the file manager of Linux.

use crate::{model::*, rpc, Core, R};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Place { pub title: String, pub hint: String, pub path: PathBuf }

/// Only what really exists, and every folder once. The first name wins.
fn tidy(all: Vec<(String, &str, PathBuf)>) -> Vec<Place> {
    let mut out: Vec<Place> = vec![];
    for (title, hint, path) in all {
        // The same path everywhere, also with the \ of Windows.
        let path: PathBuf = path.components().collect();
        if path.is_dir() && !out.iter().any(|p| p.path == path) { out.push(Place { title, hint: hint.into(), path }); }
    }
    out
}

impl Core {
    pub fn folders_of(&self, id: &str) -> R<Vec<Place>> {
        let b = self.db.get(id)?;
        // A tile is something inside another app.
        let b = match &b.shortcut { Some(s) => self.db.get(&s.parent)?, None => b };
        let (dir, at) = (self.dir(&b.id), self.place(&b));
        let mut all = vec![];
        if b.installed.is_some() { all.push(("Program".to_string(), "Where it's installed. An update replaces this folder", at.app.clone())); }
        all.push(("Saves and settings".into(), "The app's own folder. An update leaves this alone", at.data.clone().unwrap_or_else(|| dir.data())));
        if let Some(m) = &b.module {
            for f in &m.def.folders { if let Some(root) = rpc::base(&m.def, &f.root, &at) { all.push((f.title.clone(), "", if f.path.is_empty() { root } else { root.join(&f.path) })); } }
        }
        for p in b.folders.values() { all.push(("A folder that you chose".into(), "", p.into())); }
        for f in self.save_folders(&b) {
            let title = if f.key == "proton" { "Windows folders" } else { "Files in your backup" };
            all.push((title.into(), if f.key == "proton" { "Documents, saved games and settings of a Windows app" } else { "" }, f.root));
        }
        all.push(("Replaced saves".into(), "Older saves that OpenClient kept for you", self.data.join("save-backups").join(&b.id)));
        Ok(tidy(all))
    }

    /// Folders of OpenClient itself.
    fn own_folders(&self) -> Vec<PathBuf> { [Some(self.data.clone()), self.backup_folder()].into_iter().flatten().chain(self.libraries().into_iter().map(|l| l.path)).collect() }

    /// `id` = an app. Only opens what is on its list, so nothing else can be opened through this.
    pub fn open_place(&self, id: Option<&str>, path: &Path) -> R<()> {
        let ok = match id { Some(id) => self.folders_of(id)?.iter().any(|p| p.path == path), None => self.own_folders().iter().any(|p| p == path) };
        if !ok { return Err("OpenClient doesn't know that folder.".into()) }
        if !path.is_dir() { return Err("That folder isn't there anymore. Is the drive connected?".into()) }
        // In Gaming Mode there's no file manager. It would open somewhere behind the game, or not at all.
        if crate::gaming_mode() { return Err("Folders can only open in Desktop Mode. Press the Steam button, then Power, and choose Switch to Desktop.".into()) }
        crate::open_url(&path.to_string_lossy()).map_err(|_| "Couldn't open your file manager.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shows_every_folder_once() {
        let t = tempfile::tempdir().unwrap();
        let (a, b) = (t.path().join("a"), t.path().join("b"));
        std::fs::create_dir_all(&a).unwrap(); std::fs::create_dir_all(&b).unwrap();
        let v = tidy(vec![("Program".into(), "x", a.clone()), ("Mods".into(), "", b.clone()), ("Same".into(), "", t.path().join("b/")), ("Gone".into(), "", t.path().join("c"))]);
        assert_eq!(v.iter().map(|p| p.title.as_str()).collect::<Vec<_>>(), ["Program", "Mods"]);
        assert_eq!(v[1].path, b);
    }
}
