//! A controller layout per app, when you use OpenClient through Steam.
//!
//! Steam ties a layout to an entry in its library. Everything you start from OpenClient would share OpenClient's.
//! So an app that needs its own gets its own entry: Steam adds that itself, the same way as SteamOS's "Add to Steam".
//! When you play, we ask Steam to use the layout of that entry, and afterwards to go back to choosing by itself.
//! Windows has no such way to ask Steam. There, steam.rs writes the entry in Steam's own list. Steam only reads that
//! list when it starts, so it has to restart once.

use crate::{find, handoff, model::*, runner, steam, Core, R};
use std::{fs, path::Path, process::{Command, Stdio}, sync::Arc, time::Duration};

/// Remembers that we changed the layout, in case OpenClient closes before the game does.
const FORCED: &str = "steam_layout_forced";
/// The Steam that was running when we changed its list. As long as that one runs, it doesn't know about the change.
const BEHIND: &str = "steam_behind";

/// One entry of yours in Steam's library.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Entry { pub id: u32, pub name: String, pub exe: String, pub options: String, pub icon: String }

/// The games in one shortcuts.vdf.
fn parse(data: &[u8]) -> Vec<Entry> {
    let text = |g: &steam::Map, key: &str| match steam::get(g, key) { Some(steam::Val::Text(t)) => String::from_utf8_lossy(t).into_owned(), _ => String::new() };
    steam::read(data).unwrap_or_default().iter().map(|g| Entry { id: steam::id_of(g).unwrap_or(0), name: text(g, "appname"), exe: text(g, "exe"), options: text(g, "launchoptions"), icon: text(g, "icon") }).collect()
}

/// Does this entry start OpenClient for exactly this app?
fn plays(e: &Entry, id: &str) -> bool { starts(&format!("{} {}", e.exe, e.options), id) }
pub fn starts(command: &str, id: &str) -> bool { command.split(['"', ' ']).filter(|w| !w.is_empty()).collect::<Vec<_>>().windows(2).any(|w| w == ["--play", id]) }

/// The entry that opens OpenClient itself.
fn ours(all: &[Entry], exe: &Path) -> Option<u32> { all.iter().find(|e| e.id != 0 && !e.options.contains("--") && e.exe.trim_matches('"').eq_ignore_ascii_case(&exe.to_string_lossy())).map(|e| e.id) }

/// The link that starts an entry. For a game that you added yourself, Steam uses a longer number there.
pub fn start_link(id: u32) -> String { format!("steam://rungameid/{}", (id as u64) << 32 | 0x0200_0000) }

/// The entry for this app: the one we asked for, one you made for its program, or one with the same name.
fn pick(all: &[Entry], id: &str, program: Option<&Path>, name: &str) -> Option<u32> {
    let program = program.map(|p| p.to_string_lossy().into_owned());
    all.iter().filter(|e| e.id != 0).find(|e| plays(e, id))
        .or_else(|| all.iter().filter(|e| e.id != 0).find(|e| program.as_ref().is_some_and(|p| e.exe.trim_matches('"').eq_ignore_ascii_case(p))))
        .or_else(|| all.iter().filter(|e| e.id != 0).find(|e| e.name.trim().eq_ignore_ascii_case(name.trim())))
        .map(|e| e.id)
}

fn entries() -> Vec<Entry> {
    find::steam_folders().iter().flat_map(|s| fs::read_dir(s.join("userdata")).into_iter().flatten().flatten())
        .filter_map(|u| fs::read(u.path().join("config/shortcuts.vdf")).ok()).flat_map(|d| parse(&d)).collect()
}

/// OpenClient's own entry, and everything else that you added to Steam yourself. For startmenu.rs.
pub fn my_entry() -> Option<u32> { ours(&entries(), &steam::program().ok()?) }
pub fn others() -> Vec<Entry> { let me = my_entry(); entries().into_iter().filter(|e| e.id != 0 && Some(e.id) != me).collect() }

/// Do we write the entry in Steam's list ourselves? The test setting lets us try that without Windows.
pub fn by_file() -> bool { OS == "windows" || (cfg!(debug_assertions) && std::env::var_os("OPENCLIENT_TEST_STEAM_FILE").is_some()) }

/// The number of the Steam that's running now, if any.
#[cfg(target_os = "linux")]
fn process() -> Option<u32> {
    fs::read_dir("/proc").into_iter().flatten().flatten().find(|p| fs::read_to_string(p.path().join("comm")).is_ok_and(|c| c.trim() == "steam")).and_then(|p| p.file_name().to_str()?.parse().ok())
}
#[cfg(target_os = "linux")]
fn logged_in() -> bool { process().is_some() }
#[cfg(target_os = "linux")]
fn playing() -> bool { false }
#[cfg(target_os = "linux")]
pub fn program() -> Option<std::path::PathBuf> { Some("steam".into()) }
#[cfg(windows)]
fn registry(key: &str, name: &str) -> Option<u32> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    RegKey::predef(HKEY_CURRENT_USER).open_subkey(key).ok()?.get_value::<u32, _>(name).ok().filter(|n| *n != 0)
}
#[cfg(windows)]
fn process() -> Option<u32> { registry("Software\\Valve\\Steam\\ActiveProcess", "pid") }
#[cfg(windows)]
fn logged_in() -> bool { registry("Software\\Valve\\Steam\\ActiveProcess", "ActiveUser").is_some() }
/// Is a game open that was started from Steam? Restarting would get in its way.
#[cfg(windows)]
fn playing() -> bool { registry("Software\\Valve\\Steam", "RunningAppID").is_some() }
#[cfg(windows)]
pub fn program() -> Option<std::path::PathBuf> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    RegKey::predef(HKEY_CURRENT_USER).open_subkey("Software\\Valve\\Steam").ok()?.get_value::<String, _>("SteamExe").ok().map(Into::into).filter(|p: &std::path::PathBuf| p.is_file())
}
#[cfg(not(any(windows, target_os = "linux")))]
fn process() -> Option<u32> { None }
#[cfg(not(any(windows, target_os = "linux")))]
fn logged_in() -> bool { false }
#[cfg(not(any(windows, target_os = "linux")))]
fn playing() -> bool { false }
#[cfg(not(any(windows, target_os = "linux")))]
pub fn program() -> Option<std::path::PathBuf> { None }

/// Asking Steam something while it's closed would start it, so check first.
fn running() -> bool { process().is_some() }

fn start_steam(option: &str) -> R<()> {
    let mut c = Command::new(program().ok_or("Can't find Steam's program.")?);
    runner::clean_env(&mut c);
    let mut child = c.arg(option).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|e| format!("Can't start Steam: {e}"))?;
    std::thread::spawn(move || child.wait());
    Ok(())
}

async fn wait_for(seconds: u32, ok: impl Fn() -> bool) -> bool {
    for _ in 0..seconds * 2 { if ok() { return true } tokio::time::sleep(Duration::from_millis(500)).await; }
    ok()
}

fn ask(url: &str) -> R<()> {
    if OS != "linux" { return crate::open_url(url) }
    let mut c = Command::new("steam");
    runner::clean_env(&mut c);
    // Steam gives what it starts its own libraries. Its own launcher doesn't want those.
    c.arg(url).env_remove("LD_PRELOAD").env_remove("LD_LIBRARY_PATH").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    match c.spawn() {
        Ok(mut child) => { std::thread::spawn(move || child.wait()); Ok(()) }
        Err(_) => crate::open_url(url), // Steam from Flatpak
    }
}

/// The link that opens Steam's keyboard. It wants to know where the text box is, so that it doesn't cover it.
fn keyboard_link([x, y, w, h]: [i32; 4], lines: bool) -> String {
    format!("steam://open/keyboard?XPosition={x}&YPosition={y}&Width={w}&Height={h}&Mode={}", lines as u8)
}

/// Opens Steam's own keyboard on the screen. If that doesn't work, STEAM + X still does, so it's not worth a message.
pub fn keyboard(place: [i32; 4], lines: bool) { if running() { let _ = ask(&keyboard_link(place, lines)); } }

/// Makes a file that starts this app through OpenClient, and hands it to Steam.
fn add(b: &AppBox, dir: &Path) -> R<()> {
    let me = std::env::var_os("APPIMAGE").map(Into::into).or_else(|| std::env::current_exe().ok()).ok_or("Can't find OpenClient itself.")?;
    let clean = |s: &str| s.chars().filter(|c| !c.is_control()).collect::<String>();
    let quoted = clean(&me.to_string_lossy()).replace('\\', "\\\\").replace('"', "\\\"").replace('`', "\\`").replace('$', "\\$").replace('%', "%%");
    let icon = b.artwork.get("icon").or(b.artwork.get("grid")).map(|p| format!("Icon={}\n", clean(p))).unwrap_or_default();
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let file = dir.join(format!("{}.desktop", b.id));
    fs::write(&file, format!("[Desktop Entry]\nType=Application\nName={}\nExec=\"{quoted}\" --play {}\n{icon}Categories=Game;\n", clean(&b.name), b.id)).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    { use std::os::unix::fs::PermissionsExt; let _ = fs::set_permissions(&file, fs::Permissions::from_mode(0o755)); }
    // Steam only accepts this when this file exists, so that a web page can't add things.
    fs::OpenOptions::new().create(true).append(true).open("/tmp/addnonsteamgamefile").map_err(|e| format!("Can't ask Steam: {e}"))?;
    let path: String = file.to_string_lossy().bytes().map(|c| if c.is_ascii_alphanumeric() || b"-_.~".contains(&c) { (c as char).to_string() } else { format!("%{c:02X}") }).collect();
    ask(&format!("steam://addnonsteamgame/{path}"))
}

impl Core {
    fn steam_entry(&self, b: &AppBox) -> Option<u32> {
        let app = self.dir(&b.id).current();
        let program = b.settings.executable.as_ref().or(b.installed.as_ref().and_then(|i| i.executable.as_ref())).map(|x| app.join(x));
        pick(&entries(), &b.id, program.as_deref(), &b.name)
    }

    /// Gives an app its own layout. Adds it to Steam if it isn't there yet.
    pub async fn own_layout(&self, id: &str, on: bool) -> R<()> {
        if on { self.hand_to_steam(id).await?; }
        self.db.edit(id, |b| b.own_layout = on)?;
        self.changed();
        Ok(())
    }

    /// Asks the Steam that's open to add this one. Only on Linux, see `by_file` for Windows.
    pub async fn hand_to_steam(&self, id: &str) -> R<()> {
        let b = self.db.get(id)?;
        if self.steam_entry(&b).is_none() {
            if entries().is_empty() && find::steam_folders().iter().all(|s| !s.is_dir()) { return Err("Steam isn't on this computer.".into()) }
            if by_file() { return Err("Add it to Steam first.".into()) }
            if OS != "linux" { return Err("This doesn't work on a Mac yet.".into()) }
            if !running() { return Err("Start Steam first. OpenClient then adds this app to it.".into()) }
            add(&b, &self.data.join("steam"))?;
            let mut there = false;
            for _ in 0..30 {
                tokio::time::sleep(Duration::from_millis(500)).await;
                if self.steam_entry(&b).is_some() { there = true; break }
            }
            if !there { return Err(format!("Steam didn't add {0}. In Desktop Mode, choose Games > Add a Non-Steam Game in Steam, add something with the name \"{0}\", and turn this on again.", b.name)) }
        }
        Ok(())
    }

    /// Is it in Steam's list, and does the Steam that's running now know that?
    pub fn in_steam_list(&self, b: &AppBox) -> bool { self.steam_entry(b).is_some() && !self.steam_is_behind() }
    pub fn steam_is_behind(&self) -> bool { process().is_some_and(|p| self.db.setting(BEHIND) == Some(p.to_string())) }

    /// We changed Steam's list. If Steam is open now, it only sees that after a restart.
    pub fn steam_must_restart(&self) -> R<()> { process().map_or(Ok(()), |p| self.db.set_setting(BEHIND, &p.to_string())) }

    /// Puts an app in Steam's library by writing its list. `restart`: close Steam for a moment, so it reads the new list.
    pub async fn add_to_steam(&self, id: &str, restart: bool) -> R<()> {
        let b = self.db.get(id)?;
        let say = |stage: &str| { let _ = tauri::Emitter::emit(&self.app, "progress", serde_json::json!({ "id": "steam", "stage": stage, "done": 0, "total": 0 })); };
        let restart = restart && running();
        if restart {
            // Steam waits for the games it started, and OpenClient can be one of those.
            if std::env::var_os("SteamGameId").is_some() || std::env::var_os("SteamAppId").is_some() { return Err("OpenClient itself was started from Steam now, so Steam can't restart. Choose \"Restart Steam later\", or start OpenClient without Steam once.".into()) }
            if playing() { return Err("Close the game that you started from Steam first.".into()) }
            say("Closing Steam");
            start_steam("-shutdown")?;
            if !wait_for(60, || !running()).await { say(""); return Err("Steam didn't close. Is it asking you something, or still updating a game? Close Steam yourself and try again.".into()) }
            // It still writes a few files at the very end.
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
        say("Adding it to Steam");
        let added = if self.steam_entry(&b).is_some() { Ok(0) } else { steam::apply_game(&b.id, &b.name, &b.artwork) };
        if restart {
            // Also if adding failed: Steam was open, so it should be open again.
            say("Starting Steam again");
            let started = start_steam("-silent");
            added?;
            started?;
            if !wait_for(90, logged_in).await { say(""); return Err(format!("{} is in Steam now, but Steam isn't ready yet. Log in there, and then try again.", b.name)) }
            tokio::time::sleep(Duration::from_secs(4)).await; // its windows come a moment later
        } else {
            added?;
            self.steam_must_restart()?;
        }
        say("");
        self.log(id, "Added to Steam");
        self.changed();
        Ok(())
    }

    /// Opens Steam's screen with the buttons of this app. The first time, that also gives it its own layout.
    pub async fn open_layout(&self, id: &str) -> R<()> {
        if !self.db.get(id)?.own_layout || self.steam_entry(&self.db.get(id)?).is_none() { self.own_layout(id, true).await?; }
        if self.steam_is_behind() { return Err("Restart Steam first. It doesn't know this one yet.".into()) }
        // On Windows, the link itself starts Steam.
        if !running() && !by_file() { return Err("Start Steam first. The buttons are chosen there.".into()) }
        let entry = self.steam_entry(&self.db.get(id)?).ok_or("Steam doesn't have this one in its library.")?;
        ask(&format!("steam://controllerconfig/{entry}"))
    }

    /// Starts a game as its own entry in Steam's library, if it has one. See handoff.rs.
    pub fn through_steam(&self, app: &AppBox, tile: Option<&str>, shown: &crate::Playing, c: &Command) -> R<Option<handoff::Playing>> {
        // With "quit_after", Steam already started us for this one game.
        if !handoff::possible() || !running() || self.quit_after.lock().unwrap().is_some() || self.steam_is_behind() { return Ok(None) }
        let all = entries();
        let entry = |tile: Option<&str>| tile.into_iter().chain([app.id.as_str()]).find_map(|id| all.iter().find(|e| e.id != 0 && plays(e, id)).map(|e| (id.to_string(), e.id)));
        let own = entry(tile);
        // Opened from Windows: only for apps that ask for it. No entry of its own? Then OpenClient's will do.
        let found = if crate::overlay::by_steam() { own } else if app.data.through_steam { own.or_else(|| ours(&all, &steam::program().ok()?).map(|e| (handoff::OURS.to_string(), e))) }
            // Only so that your friends on Steam see the name.
            else if self.steam_names() && !shown.hidden { entry(shown.tile.as_deref()) } else { None };
        let Some((id, entry)) = found else { return Ok(None) };
        let p = handoff::through_steam(&self.usual, &id, c, || ask(&start_link(entry)))?;
        self.log(&app.id, if p.is_some() { "Steam started it as its own game" } else { "Steam didn't start it, so OpenClient does" });
        Ok(p)
    }

    /// Just before an app starts. `tile` has its own layout if you gave it one, otherwise the app's counts.
    pub fn use_layout(&self, app: &AppBox, tile: Option<&str>) -> bool {
        let tile = tile.and_then(|t| self.db.get(t).ok()).filter(|t| t.own_layout);
        let Some(b) = tile.as_ref().or(Some(app)).filter(|b| b.own_layout) else { return false };
        if !running() { return false }
        // On Windows this also counts inside Steam's menu: your buttons then go to the game, and you can't use the menu.
        if OS == "windows" && crate::overlay::by_steam() { return false }
        let Some(id) = self.steam_entry(b) else { self.log(&app.id, format!("Steam no longer has an entry for {}, so it keeps the layout of OpenClient", b.name)); return false };
        let ok = ask(&format!("steam://forceinputappid/{id}")).is_ok();
        if ok { let _ = self.db.set_setting(FORCED, "1"); self.log(&app.id, format!("Asked Steam for the controller layout of {}", b.name)); }
        ok
    }

    /// Lets Steam choose the layout itself again.
    pub fn free_layout(&self) {
        if self.db.setting(FORCED).as_deref() != Some("1") { return }
        if running() { let _ = ask("steam://forceinputappid/0"); }
        let _ = self.db.set_setting(FORCED, "");
    }

    /// Steam started OpenClient for one app: "--play <id>". Closes OpenClient again when you're done.
    pub async fn play_now(self: &Arc<Self>, id: &str) -> R<()> {
        let b = self.db.get(id).map_err(|_| "Steam wants to start something that isn't in OpenClient anymore.")?;
        let tile = b.shortcut.is_some().then(|| id.to_string());
        let (app, args) = self.target_of(b)?;
        if !app.trusted { return Err(format!("Start {} once from here first.", app.name)) }
        self.begin(&app.id, tile.as_deref())?;
        self.sync_before_play(&app.id).await;
        *self.quit_after.lock().unwrap() = Some(app.id.clone());
        self.launch(&app.id, &args, tile).inspect_err(|_| *self.quit_after.lock().unwrap() = None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(list: &[(u32, &str, &str, &str)]) -> Vec<u8> {
        let mut d = b"\x00shortcuts\x00".to_vec();
        for (i, (id, name, exe, opt)) in list.iter().enumerate() {
            d.extend(format!("\x00{i}\x00\x02appid\x00").bytes());
            d.extend(id.to_le_bytes());
            d.extend(format!("\x01AppName\x00{name}\x00\x01Exe\x00{exe}\x00\x01LaunchOptions\x00{opt}\x00\x02IsHidden\x00\x00\x00\x00\x00\x00tags\x00\x010\x00fav\x00\x08\x08").bytes());
        }
        d.extend(b"\x08\x08");
        d
    }

    #[test]
    fn tells_steam_where_the_text_box_is() {
        assert_eq!(keyboard_link([32, 20, 288, 44], false), "steam://open/keyboard?XPosition=32&YPosition=20&Width=288&Height=44&Mode=0");
        assert!(keyboard_link([0; 4], true).ends_with("&Mode=1"));
    }

    #[test]
    fn finds_an_app_in_steams_list() {
        let all = parse(&file(&[(4_000_000_001, "Dolphin", "\"/x/dolphin\"", ""), (4_000_000_002, "Mine", "\"/home/deck/OpenClient.AppImage\"", "--play a--b"), (4_000_000_003, "Other", "\"/home/deck/OpenClient.AppImage\"", "--play a--b--c")]));
        assert_eq!(all.len(), 3);
        assert_eq!(all[1], Entry { id: 4_000_000_002, name: "Mine".into(), exe: "\"/home/deck/OpenClient.AppImage\"".into(), options: "--play a--b".into(), ..Default::default() });
        assert_eq!(pick(&all, "a--b", None, "Dolphin"), Some(4_000_000_002), "the one we asked for");
        assert_eq!(pick(&all, "a--b--c", None, ""), Some(4_000_000_003), "not one that only starts the same");
        assert_eq!(pick(&all, "z", Some(Path::new("/x/dolphin")), "?"), Some(4_000_000_001));
        assert_eq!(pick(&all, "z", None, "dolphin "), Some(4_000_000_001));
        assert_eq!(pick(&all, "z", None, "Nope"), None);
        let exe = Path::new("/home/deck/openclient.appimage");
        assert_eq!(ours(&all, exe), None, "those start one game");
        assert_eq!(ours(&parse(&file(&[(7, "Launcher", "\"/home/deck/OpenClient.AppImage\"", "")])), exe), Some(7));
        assert_eq!(start_link(0x8000_0001), "steam://rungameid/9223372041183297536");
        assert!(parse(b"").is_empty() && parse(b"\x00shortcuts\x00\x00").is_empty() && parse(&file(&[(1, "a", "b", "c")])[..30]).is_empty());
    }
}
