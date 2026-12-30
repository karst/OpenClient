//! Programs that you added yourself, from this computer. OpenClient starts them and backs up their saves,
//! but it didn't download them, so it never updates or deletes them.
//!
//! In the database it's a normal box of kind "own". `installed.executable` is the full path of the program.
//! That path is different on every computer, so it's never in the backup. For a copy that came out of
//! your backup (programs.rs) it's a path inside the box's own folder, just like for a downloaded app.

use crate::{model::*, rpc, runner, short, Core, R};
use crate::sync::Timed;
use std::{collections::BTreeMap, fs, path::{Path, PathBuf}, sync::Arc};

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

/// What a program needs to start: "windows", "flash", or "" for the system that it's on.
pub fn kind_of(p: &Path) -> &'static str { match ext(p).as_str() { "exe" | "bat" | "cmd" => "windows", "swf" => "flash", _ => "" } }

/// Can this system start a copy that was made on another one? Linux has Proton and Wine for Windows programs, and Ruffle runs everywhere.
/// Copies from older versions of OpenClient don't say what they are. One from Windows was always a Windows program.
fn works_on(os: &str, from: &str, kind: &str) -> bool {
    from == os || kind == "flash" || ((kind == "windows" || (kind.is_empty() && from == "windows")) && ["windows", "linux"].contains(&os))
}

/// The copy in the backup that this system can use, and which system made it. One from the same kind of system goes first.
pub fn copy_for<'a>(all: &'a BTreeMap<String, Timed<ProgramCopy>>, os: &str) -> Option<(&'a String, &'a Timed<ProgramCopy>)> {
    all.iter().filter(|(from, c)| !c.value.device.is_empty() && works_on(os, from, &c.value.kind)).max_by_key(|(from, c)| (*from == os, c.time))
}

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
    /// See `kind_of`.
    pub fn program_kind(&self) -> &'static str { self.installed.as_ref().and_then(|i| i.executable.as_ref()).map_or("", |p| kind_of(Path::new(p))) }
    /// What belongs to the program: its folder, and if it's only one thing in there, the name of that.
    pub fn own_parts(&self) -> Option<(PathBuf, Option<String>)> {
        let p = self.own_program()?;
        // A Flash game is mostly one file, in a folder full of others. Unless you say that the whole folder belongs to it.
        let one = alone(&p) || (kind_of(&p) == "flash" && self.program_dir.is_none());
        Some((self.own_folder()?, one.then(|| p.file_name().unwrap_or_default().to_string_lossy().into_owned())))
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

/// "Game/Binaries/Win64/game.exe": the whole game is a few folders higher. Never higher than a folder of just this game.
pub fn whole_folder(program: &Path) -> Option<PathBuf> {
    let mut dir = program.parent()?;
    while dir.file_name().is_some_and(|n| ["bin", "bin32", "bin64", "binaries", "win32", "win64", "x86", "x64", "system", "release"].contains(&n.to_string_lossy().to_lowercase().as_str())) {
        match dir.parent() { Some(up) if !too_broad(up) => dir = up, _ => break }
    }
    Some(dir.to_path_buf())
}

/// Where Wine or Proton keeps the pretend user folder of a Windows program. `dir`: the box's own folder.
pub fn windows_user(b: &AppBox, dir: &Path) -> Option<PathBuf> {
    if b.settings.runner == "wine" { return Some(rpc::home()?.join(".wine/drive_c/users").join(std::env::var_os("USER")?)) }
    Some(dir.join("proton-prefix/pfx/drive_c/users/steamuser"))
}

/// A save folder that was chosen on Windows, but then in the pretend Windows of Wine or Proton.
fn in_wine(path: &str, app: &Path, user: &Path) -> Option<PathBuf> {
    if path.split(['/', '\\']).any(|x| x == "..") { return None }
    if let Some(r) = path.strip_prefix("{app}/") { return Some(app.join(r)) }
    if let Some(r) = path.strip_prefix("{documents}/") { return Some(user.join("Documents").join(r)) }
    // With OneDrive, Windows moves your documents. Wine has no OneDrive.
    let r = path.strip_prefix("~/")?;
    Some(user.join(r.strip_prefix("OneDrive/").unwrap_or(r)))
}

/// The other way round: a folder in that pretend Windows, written like it would be on Windows.
fn from_wine(path: &Path, user: &Path) -> Option<String> {
    let r = path.strip_prefix(user).ok()?.to_string_lossy().into_owned();
    if r.is_empty() { return None }
    Some(r.strip_prefix("Documents/").map_or_else(|| format!("~/{r}"), |r| format!("{{documents}}/{r}")))
}

/// Writes a folder in a way that also works on your other computers: "{app}/saves" or "~/Documents/My Game".
pub fn portable(path: &str, app: Option<&Path>) -> String {
    let p = Path::new(path);
    if !p.is_absolute() { return path.into() }
    let rest = |root: &Path| p.strip_prefix(root).ok().map(|r| r.to_string_lossy().replace('\\', "/"));
    if let Some(r) = app.filter(|a| !too_broad(a)).and_then(rest) { return format!("{{app}}/{r}") }
    // Windows can have this folder somewhere else, like in OneDrive.
    if let (Some(docs), true) = (dirs::document_dir(), cfg!(windows)) { if let Some(r) = rest(&docs).filter(|r| !r.is_empty()) { return format!("{{documents}}/{r}") } }
    match rpc::home().as_deref().and_then(rest) { Some(r) if !r.is_empty() => format!("~/{r}"), _ => path.into() }
}

/// The folder of the whole program became another one. The save folders themselves stay where they are.
pub fn rebase(b: &mut AppBox, old: &Path, new: &Path) {
    for p in b.save_dirs.values_mut().flat_map(|d| d.values_mut()) {
        if let Some(r) = p.strip_prefix("{app}/").filter(|_| old != new) { *p = portable(&old.join(r).to_string_lossy(), Some(new)); }
    }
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
    if OS != "windows" && kind_of(program) == "windows" && b.settings.runner == "native" {
        if let Some(r) = runner::for_windows(runner::runners()) { b.settings.runner = r; }
    }
}

/// Which save folder counts on this computer.
pub fn saves_here(b: &AppBox, per_os: &BTreeMap<String, String>, at: &rpc::Place, dir: &Path) -> Option<PathBuf> {
    if let Some(p) = per_os.get(OS) { return rpc::expand(p, at) }
    if OS != "linux" || !b.is_own() || b.program_kind() != "windows" { return None }
    in_wine(per_os.get("windows")?, &at.app, &windows_user(b, dir)?)
}

/// Under which system a save folder is remembered, and how. `dir`: the box's own folder.
pub fn remember_saves(b: &AppBox, path: &str, app: Option<&Path>, dir: &Path) -> (String, String) {
    if OS == "linux" && b.is_own() && b.program_kind() == "windows" {
        if let Some(p) = windows_user(b, dir).and_then(|u| from_wine(Path::new(path), &u)) { return ("windows".into(), p) }
        let p = portable(path, app);
        if p.starts_with("{app}/") { return ("windows".into(), p) }
    }
    (OS.into(), portable(path, app))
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
            b.save_dirs = [(last, [remember_saves(&b, &dir, b.own_folder().as_deref(), &self.dir(&id).0)].into())].into();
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
        if self.dir(id).current().exists() { return Err("The game is in OpenClient's own folder.".into()) }
        let old = b.own_program();
        self.db.edit(id, |b| {
            b.installed = Some(found(program));
            b.program_dir = None;
            b.trusted = true;
            fit_runner(b, program);
        })?;
        if let Some(old) = old { crate::flash::moved(&self.dir(id).0, &old, program); }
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
        assert_eq!(p(&h.join("Documents/X"), Some(&app)), if cfg!(windows) { "{documents}/X" } else { "~/Documents/X" });
        assert_eq!(p(&h.join("Downloads/X"), Some(&h.join("Downloads"))), "~/Downloads/X", "the place of a loose program says nothing");
        assert_eq!(portable("~/x", None), "~/x");
        let at = rpc::Place { app: app.clone(), ..Default::default() };
        assert_eq!(rpc::expand("{app}/saves/one", &at).unwrap(), app.join("saves/one"));
        assert_eq!(rpc::expand("~/Documents/X", &at).unwrap(), h.join("Documents/X"));
    }

    #[test]
    fn finds_a_copy_that_works_here() {
        let c = |kind: &str, time| Timed { time, value: ProgramCopy { device: "x".into(), kind: kind.into(), ..Default::default() } };
        let from = |all: &[(&str, Timed<ProgramCopy>)], os: &str| copy_for(&all.iter().map(|(k, v)| (k.to_string(), v.clone())).collect(), os).map(|(k, _)| k.clone());
        let old = [("windows", c("", 5))];
        assert_eq!(from(&old, "windows").as_deref(), Some("windows"));
        assert_eq!(from(&old, "linux").as_deref(), Some("windows"), "a copy from before this version");
        assert_eq!(from(&old, "macos"), None);
        assert_eq!(from(&[("linux", c("", 5))], "windows"), None);
        assert_eq!(from(&[("linux", c("windows", 5))], "windows").as_deref(), Some("linux"), "a Windows game that was added on a Steam Deck");
        assert_eq!(from(&[("linux", c("flash", 5))], "macos").as_deref(), Some("linux"));
        assert_eq!(from(&[("windows", c("windows", 9)), ("linux", c("", 5))], "linux").as_deref(), Some("linux"), "its own system goes first");
        let gone = Timed { time: 9, value: ProgramCopy::default() };
        assert_eq!(from(&[("windows", c("windows", 5)), ("linux", gone)], "linux").as_deref(), Some("windows"));
    }

    #[test]
    fn a_flash_game_is_one_file_until_you_say_otherwise() {
        let t = tempfile::tempdir().unwrap();
        let mut b = own(&t.path().join("Flash/one.swf"));
        assert_eq!(b.own_parts().unwrap(), (t.path().join("Flash"), Some("one.swf".into())));
        b.program_dir = Some(t.path().join("Flash").to_string_lossy().into_owned());
        assert_eq!(b.own_parts().unwrap(), (t.path().join("Flash"), None));
    }

    #[test]
    fn finds_the_folder_of_the_whole_game() {
        let root = dirs::home_dir().unwrap().join("Games");
        for (p, whole) in [("Old/game.exe", "Old"), ("Old/bin/game.exe", "Old"), ("Old/Binaries/Win64/game.exe", "Old"), ("Old/data/game.exe", "Old/data"), ("bin/game.exe", "bin")] {
            assert_eq!(whole_folder(&root.join(p)).unwrap(), root.join(whole), "{p}");
        }
    }

    #[test]
    fn save_folders_follow_when_the_whole_game_is_a_higher_folder() {
        let g = dirs::home_dir().unwrap().join("Games/Old");
        let mut b = own(&g.join("bin/game.exe"));
        b.save_dirs = [("a".to_string(), [(OS.to_string(), "{app}/saves".to_string())].into())].into();
        rebase(&mut b, &g.join("bin"), &g);
        assert_eq!(b.save_dirs["a"][OS], "{app}/bin/saves");
    }

    #[cfg(unix)] // Wine isn't for Windows
    #[test]
    fn saves_go_to_the_same_place_in_wine() {
        let (app, user) = (Path::new("/g/current"), Path::new("/g/pfx/drive_c/users/steamuser"));
        let at = |p: &str| in_wine(p, app, user);
        assert_eq!(at("{app}/saves").unwrap(), app.join("saves"));
        assert_eq!(at("{documents}/My Games/X").unwrap(), user.join("Documents/My Games/X"));
        assert_eq!(at("~/Documents/X").unwrap(), user.join("Documents/X"));
        assert_eq!(at("~/OneDrive/Documents/X").unwrap(), user.join("Documents/X"));
        assert_eq!(at("~/AppData/Roaming/X").unwrap(), user.join("AppData/Roaming/X"));
        assert!(at("D:/Saves").is_none() && at("~/../../x").is_none() && at("{app}/../x").is_none());
        for p in ["{documents}/My Games/X", "~/AppData/Roaming/X"] { assert_eq!(from_wine(&at(p).unwrap(), user).unwrap(), p, "and back"); }
        assert!(from_wine(Path::new("/home/me/x"), user).is_none() && from_wine(user, user).is_none());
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
