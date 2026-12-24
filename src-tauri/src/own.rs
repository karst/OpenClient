//! Programs that you added yourself, from this computer. OpenClient starts them and backs up their saves,
//! but it didn't download them, so it never updates or deletes them.
//!
//! In the database it's a normal box of kind "own". `installed.executable` is the full path of the program.
//! That path is different on every computer, so it's never in the backup. For a copy that came out of
//! your backup (programs.rs) it's a path inside the box's own folder, just like for a downloaded app.

use crate::{model::*, rpc, runner, short, Core, R};
use std::{fs, path::{Path, PathBuf}, sync::Arc};

pub const KIND: &str = "own";
/// How it's written in the backup's list of repos. Older versions of OpenClient don't understand it, and skip it.
pub const INPUT: &str = "local:";

/// The same name gives the same id, so your computers recognise each other's apps.
pub fn id_of(name: &str) -> String {
    let id = format!("local_{}", crate::repos::slug(name));
    // Names in another script would all turn into dashes, so there a fingerprint makes the difference.
    if name.is_ascii() { id } else { format!("{id}-{}", &crate::installer::sha256(name.to_lowercase().as_bytes())[..8]) }
}
pub fn is_id(id: &str) -> bool { id.starts_with("local_") }

fn ext(p: &Path) -> String { p.extension().unwrap_or_default().to_string_lossy().to_lowercase() }
/// A Mac app is a folder, and an AppImage has everything in one file. Neither needs what's next to it.
fn alone(p: &Path) -> bool { ["app", "appimage"].contains(&ext(p).as_str()) }

impl AppBox {
    pub fn is_own(&self) -> bool { self.kind == KIND }
    /// The full path of a program that is somewhere on this computer. None for a copy in OpenClient's own folder.
    pub fn own_program(&self) -> Option<PathBuf> {
        if !self.is_own() { return None }
        self.installed.as_ref()?.executable.as_ref().map(PathBuf::from).filter(|p| p.is_absolute())
    }
    /// The folder of that program.
    pub fn own_folder(&self) -> Option<PathBuf> {
        let p = self.own_program()?;
        let usual = p.parent()?.to_path_buf();
        // You can choose a folder higher up, for programs like Game/bin/game.exe.
        Some(self.program_dir.as_ref().map(PathBuf::from).filter(|d| !alone(&p) && p.starts_with(d)).unwrap_or(usual))
    }
    /// What belongs to the program: its folder, and if it's only one thing in there, the name of that.
    pub fn own_parts(&self) -> Option<(PathBuf, Option<String>)> {
        let p = self.own_program()?;
        Some((self.own_folder()?, alone(&p).then(|| p.file_name().unwrap_or_default().to_string_lossy().into_owned())))
    }
}

/// Folders that hold more than one program, or your whole computer. Copying those would copy far too much.
pub fn too_broad(dir: &Path) -> bool {
    let home = dirs::home_dir();
    if dir.components().count() <= 2 || home.as_ref().is_some_and(|h| h.starts_with(dir)) { return true }
    let mut shared: Vec<PathBuf> = [dirs::desktop_dir(), dirs::download_dir(), dirs::document_dir(), dirs::data_dir(), dirs::data_local_dir(), dirs::executable_dir()].into_iter().flatten().collect();
    if let Some(h) = home { shared.extend(["Desktop", "Downloads", "Documents", "Applications", "Games", "bin", ".local/bin"].map(|d| h.join(d))); }
    for v in ["ProgramFiles", "ProgramFiles(x86)", "ProgramData"] { shared.extend(std::env::var_os(v).map(PathBuf::from)); }
    // Installed by your system, with files all over the place.
    let mut system: Vec<PathBuf> = ["/usr", "/bin", "/sbin", "/lib", "/etc", "/var/lib", "/snap", "/System", "/Library"].map(PathBuf::from).into();
    system.extend(std::env::var_os("SystemRoot").map(PathBuf::from));
    shared.iter().any(|s| s == dir) || system.iter().any(|s| dir.starts_with(s))
}

/// Writes a folder in a way that also works on your other computers: "{app}/saves" or "~/Documents/My Game".
pub fn portable(path: &str, app: Option<&Path>) -> String {
    let p = Path::new(path);
    if !p.is_absolute() { return path.into() }
    let rest = |root: &Path| p.strip_prefix(root).ok().map(|r| r.to_string_lossy().replace('\\', "/"));
    if let Some(r) = app.filter(|a| !too_broad(a)).and_then(rest) { return format!("{{app}}/{r}") }
    match rpc::home().as_deref().and_then(rest) { Some(r) if !r.is_empty() => format!("~/{r}"), _ => path.into() }
}

/// Can this be started at all?
fn check(p: &Path) -> R<()> {
    if ["lnk", "url", "desktop", "webloc"].contains(&ext(p).as_str()) { return Err("That's a shortcut. Choose the program that it opens.".into()) }
    if !p.is_absolute() || !(p.is_file() || (ext(p) == "app" && p.is_dir())) { return Err(format!("There is no program at {}.", p.display())) }
    Ok(())
}

fn found(p: &Path) -> Installed {
    Installed { version: String::new(), asset: String::new(), sha256: String::new(), verified: false, executable: Some(p.to_string_lossy().into_owned()), develop: false }
}

/// A Windows program on another system needs Proton or Wine. Take the first one there is.
pub fn fit_runner(b: &mut AppBox, program: &Path) {
    if OS != "windows" && ext(program) == "exe" && b.settings.runner == "native" {
        if let Some(r) = runner::runners().into_iter().find(|r| r.id != "native") { b.settings.runner = r.id; }
    }
}

impl Core {
    /// `program` None: it comes from your backup, and still has to get its place on this computer.
    pub fn own_add(self: &Arc<Self>, name: &str, program: Option<&Path>, shelf: Option<String>, saves: Option<String>) -> R<String> {
        let name = short(&name.replace(|c: char| c.is_control(), " "), 60);
        if name.is_empty() { return Err("Give it a name first.".into()) }
        if let Some(p) = program { check(p)?; }
        let id = id_of(&name);
        if self.db.repos()?.iter().any(|r| r.id == id) { return Err(format!("You already have an app called {name}. Choose another name.")) }
        let repo = Repo { id: id.clone(), host: None, owner: String::new(), name: name.clone(), git_ref: None, mode: "local".into(), title: name.clone(), error: None, entries: vec![], apps: vec![] };
        let mut b = AppBox {
            id: id.clone(), repo_id: id.clone(), kind: KIND.into(), name: name.clone(), sgdb_name: name, added_at: now(), own_shelf: shelf,
            contained: Some(false), // it already has its files somewhere, so leave it that way
            ..Default::default()
        };
        if let Some(p) = program { b.installed = Some(found(p)); b.trusted = true; fit_runner(&mut b, p); }
        if let Some(dir) = saves {
            let last = Path::new(&dir).file_name().ok_or("Choose a folder for the saves, not a whole drive.")?.to_string_lossy().into_owned();
            b.save_dirs = [(last, [(OS.to_string(), portable(&dir, b.own_folder().as_deref()))].into())].into();
            b.changed_at = now();
        }
        self.db.save_repo(&repo)?;
        self.db.insert_box(&b)?;
        self.log_repo(&repo, true);
        self.changed();
        self.art_for(vec![id.clone()]);
        Ok(id)
    }

    /// Says where the program is on this computer, for the first time or after it moved.
    pub fn own_locate(&self, id: &str, program: &Path) -> R<()> {
        check(program)?;
        let b = self.db.get(id)?;
        if !b.is_own() { return Err("OpenClient installs this app itself.".into()) }
        if self.dir(id).current().exists() { return Err("This app uses the copy from your backup.".into()) }
        self.db.edit(id, |b| {
            b.installed = Some(found(program));
            b.program_dir = None;
            b.trusted = true;
            fit_runner(b, program);
        })?;
        self.changed();
        Ok(())
    }

    /// The program itself, for what's outside OpenClient's folders. A friendly error when it's gone.
    pub fn own_there(b: &AppBox) -> R<()> {
        match b.own_program() { Some(p) if check(&p).is_err() => Err(format!("{} isn't at {} anymore. Choose where it is in its Settings.", b.name, p.display())), _ => Ok(()) }
    }
}

/// Only if it isn't allowed to start yet, like a fresh AppImage. Nothing else about the file changes.
pub fn allow_start(p: &Path) {
    #[cfg(unix)]
    { use std::os::unix::fs::PermissionsExt; if fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 == 0) { crate::installer::make_executable(p); } }
    #[cfg(not(unix))]
    let _ = fs::metadata(p);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn own(p: &Path) -> AppBox { AppBox { kind: KIND.into(), installed: Some(found(p)), ..Default::default() } }

    #[test]
    fn the_same_name_is_the_same_app() {
        assert_eq!(id_of("My Game"), "local_my-game");
        assert_eq!(id_of("my game"), id_of("My Game"));
        assert_ne!(id_of("ゼルダ"), id_of("マリオ"));
        assert!(crate::repos::RepoRef::parse("local:My Game").is_err(), "older versions skip it");
    }

    #[test]
    fn knows_what_belongs_to_a_program() {
        let t = tempfile::tempdir().unwrap();
        let game = t.path().join("Game/bin/game.exe");
        let mut b = own(&game);
        assert_eq!(b.own_parts().unwrap(), (t.path().join("Game/bin"), None));
        b.program_dir = Some(t.path().join("Game").to_string_lossy().into_owned());
        assert_eq!(b.own_folder().unwrap(), t.path().join("Game"));
        b.program_dir = Some(t.path().join("Other").to_string_lossy().into_owned());
        assert_eq!(b.own_folder().unwrap(), t.path().join("Game/bin"), "a folder without the program doesn't count");
        assert_eq!(own(&t.path().join("Many/One.AppImage")).own_parts().unwrap(), (t.path().join("Many"), Some("One.AppImage".into())));
        assert!(AppBox { kind: "app".into(), ..own(&game) }.own_program().is_none(), "never for an app that OpenClient installs");
        assert!(check(&t.path().join("x.lnk")).unwrap_err().contains("shortcut"));
    }

    #[test]
    fn folders_that_hold_more_than_one_program() {
        let h = dirs::home_dir().unwrap();
        for d in [h.clone(), h.join("Downloads"), h.join("Games"), h.parent().unwrap().to_path_buf()] { assert!(too_broad(&d), "{}", d.display()); }
        assert!(!too_broad(&h.join("Games/My Game")));
        #[cfg(unix)]
        for d in ["/", "/opt", "/usr/bin", "/usr/share/game"] { assert!(too_broad(Path::new(d)), "{d}"); }
        #[cfg(unix)]
        assert!(!too_broad(Path::new("/opt/game")));
    }

    #[test]
    fn save_folders_that_work_on_every_computer() {
        let (h, app) = (dirs::home_dir().unwrap(), dirs::home_dir().unwrap().join("Games/My Game"));
        let p = |x: &Path, a: Option<&Path>| portable(&x.to_string_lossy(), a);
        assert_eq!(p(&app.join("saves/one"), Some(&app)), "{app}/saves/one");
        assert_eq!(p(&app, Some(&app)), "{app}/");
        assert_eq!(p(&h.join("Documents/X"), Some(&app)), "~/Documents/X");
        assert_eq!(p(&h.join("Downloads/X"), Some(&h.join("Downloads"))), "~/Downloads/X", "the place of a loose program says nothing");
        assert_eq!(portable("~/x", None), "~/x");
        let at = rpc::Place { app: app.clone(), ..Default::default() };
        assert_eq!(rpc::expand("{app}/saves/one", &at).unwrap(), app.join("saves/one"));
        assert_eq!(rpc::expand("~/Documents/X", &at).unwrap(), h.join("Documents/X"));
    }

    #[cfg(unix)]
    #[test]
    fn starts_from_its_own_place() {
        let t = tempfile::tempdir().unwrap();
        let (game, out) = (t.path().join("Game/start.sh"), t.path().join("out"));
        fs::create_dir_all(game.parent().unwrap()).unwrap();
        fs::write(&game, format!("#!/bin/sh\npwd > '{}'\n", out.display())).unwrap();
        allow_start(&game);
        let mut b = own(&game);
        b.contained = Some(false);
        b.settings.executable = Some("../../evil".into()); // may come from the backup, and doesn't count here
        let box_dir = t.path().join("box/current");
        assert!(runner::launch(&b, &box_dir, &[]).unwrap().wait().unwrap().success());
        assert_eq!(fs::canonicalize(fs::read_to_string(out).unwrap().trim()).unwrap(), fs::canonicalize(t.path().join("Game")).unwrap());
        assert!(!t.path().join("box").exists(), "nothing is made for it");
        // A downloaded app can't point to a program outside its own folder.
        fs::create_dir_all(&box_dir).unwrap();
        b.kind = "app".into();
        b.settings.executable = Some(game.to_string_lossy().into_owned());
        assert!(runner::launch(&b, &box_dir, &[]).is_err());
        fs::remove_file(&game).unwrap();
        assert!(runner::launch(&own(&game), &box_dir, &[]).unwrap_err().contains("isn't at"));
    }
}
