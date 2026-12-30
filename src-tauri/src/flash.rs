//! Flash games (.swf). Browsers can't play those anymore, and Adobe's own player isn't safe. Ruffle can: https://ruffle.rs
//!
//! Ruffle is a normal app in OpenClient, from its own GitHub page, so it's updated like the rest. The game stays the app
//! that you started: its play time, its saves and its name in Discord are its own.

use crate::{installer::BoxDir, model::*, own, runner, sync::{glob, Folder}, Core, R};
use std::{fs, path::{Path, PathBuf}, process::Command, sync::Arc};

pub const REPO: &str = "ruffle-rs/ruffle";

/// Buttons for games that only know a keyboard. Your own launch arguments come after these, so those win.
const BUTTONS: [&str; 9] = ["d-pad-up=up", "d-pad-down=down", "d-pad-left=left", "d-pad-right=right", "south=space", "east=x", "west=z", "north=c", "start=return"];

/// `whole`: more files belong to this game, and it may read those.
fn options(game: &Path, saves: &Path, whole: bool, fullscreen: bool) -> Vec<String> {
    let mut v: Vec<String> = ["--no-gui", "--storage", "disk", "--save-directory"].map(String::from).into();
    v.push(saves.to_string_lossy().into_owned());
    // Closed off: no other websites or programs, and no connections. A game from years ago has nobody to talk to anyway.
    // The proxy is an address on this computer where nothing listens, so downloads stop there.
    v.extend(["--open-url-mode", "deny", "--tcp-connections", "deny", "--proxy", "http://127.0.0.1:9", "--filesystem-access-mode", if whole { "allow" } else { "deny" }].map(String::from));
    if fullscreen { v.push("--fullscreen".into()); }
    for b in BUTTONS { v.extend(["-B".into(), b.into()]); }
    v.push(game.to_string_lossy().into_owned());
    v
}

fn saves(dir: &Path) -> PathBuf { dir.join("flash") }

/// Ruffle keeps the saves of a game in a folder with the game's own full path, without the drive: localhost/home/me/game.swf/
fn saves_of(dir: &Path, game: &Path) -> Option<PathBuf> {
    // It follows links first, so we do that too.
    let game = fs::canonicalize(game).unwrap_or(game.to_path_buf());
    let url = tauri::Url::from_file_path(game).ok()?;
    let path = url.path().trim_start_matches('/');
    let path = match path.as_bytes() { [_, b':', b'/', ..] => &path[3..], _ => path };
    Some(path.split('/').fold(saves(dir).join("localhost"), |p, x| p.join(x)))
}

fn game_of(b: &AppBox, dir: &Path) -> Option<PathBuf> {
    if !b.is_own() || b.program_kind() != "flash" { return None }
    b.own_program().or_else(|| Some(dir.join("current").join(b.installed.as_ref()?.executable.as_ref()?)))
}

/// Where the backup finds them. The path is different on every computer, so only what comes after it counts.
pub fn save_folders(b: &AppBox, dir: &BoxDir) -> Vec<Folder> {
    let Some(at) = game_of(b, &dir.0).and_then(|g| saves_of(&dir.0, &g)) else { return vec![] };
    let folder = |key: &str, root, include| Folder { key: key.into(), root, include, exclude: vec![], only: None, items: vec![], by_hand: vec![], depth: 1 };
    // Some games ask for a place that all games on a site could share. Here every game has its own.
    vec![folder("flash", at, vec![]), folder("flash-shared", saves(&dir.0).join("localhost"), vec![glob("*.sol")])]
}

/// The game has another path now, so its saves need one too.
pub fn moved(dir: &Path, old: &Path, new: &Path) {
    if own::kind_of(new) != "flash" { return }
    // The old file may be gone already, but the folder that it was in is still there.
    let real = |p: &Path| p.parent().and_then(|d| fs::canonicalize(d).ok()).and_then(|d| Some(d.join(p.file_name()?))).unwrap_or(p.to_path_buf());
    let (Some(from), Some(to)) = (saves_of(dir, &real(old)), saves_of(dir, &real(new))) else { return };
    if from == to || !from.is_dir() || to.exists() { return }
    if let Some(up) = to.parent() { let _ = fs::create_dir_all(up); }
    let _ = fs::rename(from, to);
}

impl Core {
    fn ruffle(&self) -> R<Option<AppBox>> { Ok(self.db.boxes()?.into_iter().find(|b| b.source.as_deref().is_some_and(|s| s.eq_ignore_ascii_case(REPO)))) }

    /// Before a game starts: is everything there that it needs?
    pub async fn ready_to_play(self: &Arc<Self>, id: &str) -> R<()> {
        let b = self.db.get(id)?;
        if !b.is_own() { return Ok(()) }
        match b.program_kind() {
            "flash" => self.get_ruffle().await,
            // Proton may have been installed after the game.
            "windows" if OS == "linux" && b.settings.runner == "native" => self.db.edit(id, |b| if let Some(p) = b.installed.as_ref().and_then(|i| i.executable.clone()) { own::fit_runner(b, Path::new(&p)); }).map(|_| ()),
            _ => Ok(()),
        }
    }

    /// Installs Ruffle if it isn't here yet.
    pub async fn get_ruffle(self: &Arc<Self>) -> R<()> {
        // A game that you just added gets it in the background. Pressing Launch then waits for that.
        static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let _turn = TURN.lock().await;
        let bad = |e| format!("Flash games need Ruffle, and that couldn't be installed: {e}");
        if self.ruffle()?.is_none() { Box::pin(self.add(REPO, None, Some("Ruffle".into()), Some("apps".into()))).await.map_err(bad)?; }
        let r = self.ruffle()?.ok_or("Can't find Ruffle.")?;
        if r.installed.is_none() { self.install(&r.id, None).await.map_err(bad)?; }
        Ok(())
    }

    /// How to start an app. For a Flash game that's Ruffle, with the game.
    pub fn command_for(&self, b: &AppBox, extra: &[String], fill: bool) -> R<Command> {
        let dir = self.dir(&b.id);
        let Some(game) = game_of(b, &dir.0) else { return runner::command(b, &dir.current(), extra) };
        if !game.is_file() { return Err(format!("{} isn't at {} anymore. Choose where it is in its Settings.", b.name, game.display())) }
        let r = self.ruffle()?.filter(|r| r.installed.is_some()).ok_or("Flash games need Ruffle. Connect to the internet and try again, or add ruffle-rs/ruffle in Settings > Repositories.")?;
        let _ = fs::create_dir_all(saves(&dir.0));
        let whole = b.program_dir.is_some() || (b.own_program().is_none() && fs::read_dir(dir.current()).is_ok_and(|d| d.count() > 1));
        let mut args = options(&game, &saves(&dir.0), whole, fill);
        args.extend(shell_words::split(&b.settings.args).map_err(|_| "The launch arguments have an unclosed quote.")?);
        args.extend(extra.iter().cloned());
        let mut c = runner::command(&r, &self.dir(&r.id).current(), &args)?;
        c.envs(&b.settings.env);
        Ok(c)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flash(p: &Path) -> AppBox { AppBox { kind: own::KIND.into(), installed: Some(Installed { version: String::new(), asset: String::new(), sha256: String::new(), verified: false, executable: Some(p.to_string_lossy().into_owned()), develop: false }), ..Default::default() } }

    #[test]
    fn saves_are_found_after_the_path_of_the_game() {
        let t = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(t.path()).unwrap();
        let (dir, game) = (root.join("box"), root.join("My Games/a b.swf"));
        fs::create_dir_all(game.parent().unwrap()).unwrap();
        fs::write(&game, "x").unwrap();
        let at = saves_of(&dir, &game).unwrap();
        assert!(at.starts_with(dir.join("flash/localhost")) && at.ends_with("My%20Games/a%20b.swf"), "{}", at.display());
        assert!(!at.strip_prefix(&dir).unwrap().to_string_lossy().contains(':'), "no drive letter");
        fs::create_dir_all(&at).unwrap();
        fs::write(at.join("save.sol"), "level 5").unwrap();
        let f = save_folders(&flash(&game), &BoxDir(dir.clone()));
        assert_eq!(f[0].root, at);
        // Moved into OpenClient's folder
        let new = dir.join("current/a b.swf");
        fs::create_dir_all(new.parent().unwrap()).unwrap();
        fs::rename(&game, &new).unwrap();
        moved(&dir, &game, &new);
        let f = save_folders(&flash(Path::new("a b.swf")), &BoxDir(dir));
        assert_eq!(fs::read_to_string(f[0].root.join("save.sol")).unwrap(), "level 5");
        assert!(save_folders(&flash(Path::new("/x/game.exe")), &BoxDir(root)).is_empty());
    }

    #[test]
    fn a_game_is_closed_off() {
        let o = options(Path::new("/g/a.swf"), Path::new("/s"), false, true).join(" ");
        for x in ["--open-url-mode deny", "--tcp-connections deny", "--filesystem-access-mode deny", "--proxy http://127.0.0.1:9", "--save-directory /s", "--fullscreen"] { assert!(o.contains(x), "{x}"); }
        assert!(o.ends_with("/g/a.swf"));
        assert!(options(Path::new("/g/a.swf"), Path::new("/s"), true, false).join(" ").contains("--filesystem-access-mode allow"));
    }
}
