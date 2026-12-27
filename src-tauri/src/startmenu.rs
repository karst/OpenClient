//! Puts OpenClient and your Steam games in the Windows Start menu. They start through Steam.
//!
//! Windows makes that menu from the shortcuts in one folder. Start11 reads that folder too, but it leaves out links like
//! `steam://rungameid/440` (`.url` files, what Steam makes itself). So we make real shortcuts (`.lnk`) to a tiny program
//! that opens that link: see `starter/main.rs`.
//!
//! Every game has a folder in `start-menu/` in OpenClient's data folder, named after its number in Steam:
//!   440.exe                           the tiny program. It knows from its name which game to start
//!   440.VisualElementsManifest.xml    tells Start which pictures belong on the tile
//!   tile-270.png, tile-126.png        those pictures, for a big and a small tile
//!   tile-512.png                      the same one for Start11, see start11.rs
//!   icon.ico                          only if we had to convert or find the icon
//!   place.txt                         where the shortcut is
//! Windows doesn't let programs pin something to Start: only you can do that.

use crate::{find, layouts, steam, steamgriddb, Core, R, SGDB_KEY};
use image::{imageops::FilterType, DynamicImage, ImageFormat, RgbaImage};
use serde_json::{json, Value};
use std::{collections::HashMap, fs, path::{Path, PathBuf}, sync::{atomic::{AtomicBool, Ordering}, Arc}};

/// The games get a folder of their own, so they don't end up between your other programs.
const FOLDER: &str = "Steam library";
const ME: &str = "me";
/// OpenClient's installer already makes "OpenClient.lnk", and that one doesn't go through Steam.
const MY_NAME: &str = "OpenClient (Steam)";
/// Behind the pictures that don't fill the tile.
const DARK: [u8; 4] = [0x17, 0x1d, 0x25, 255];

#[cfg(windows)]
const STARTER: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/starter.exe"));
#[cfg(not(windows))]
const STARTER: &[u8] = b"only on Windows";

/// `id`: its number in Steam, or "me". `number`: what comes after steam://rungameid/. `options`: how Steam starts it.
struct Item { id: String, number: String, name: String, icon: Icon, added: bool, options: String }
/// Where the icon comes from: a file that Windows can use as it is, or a picture that we have to convert.
/// `Find`: Steam doesn't say, so we look for one. Until then it's Steam's own.
enum Icon { File(PathBuf), Convert(Vec<u8>), Find(PathBuf) }
/// What's in the Start menu now: number -> shortcut.
type On = HashMap<String, PathBuf>;

/// The folder that Windows makes the Start menu from. None = this system has none.
#[cfg(windows)]
fn programs() -> Option<PathBuf> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    RegKey::predef(HKEY_CURRENT_USER).open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders").ok()
        .and_then(|k| k.get_value::<String, _>("Programs").ok()).map(PathBuf::from).filter(|p| p.is_dir())
        .or_else(|| std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join("Microsoft\\Windows\\Start Menu\\Programs")))
}
/// The test setting lets us look at the page without Windows.
#[cfg(not(windows))]
fn programs() -> Option<PathBuf> { std::env::var_os("OPENCLIENT_TEST_START_MENU").filter(|_| cfg!(debug_assertions)).map(PathBuf::from) }

pub fn there() -> bool { programs().is_some() }

// ---------------------------------------------------------------- the shortcuts

/// Windows doesn't allow every name for a file.
fn file_name(name: &str) -> String {
    let s: String = name.chars().filter(|c| !c.is_control()).map(|c| if "<>:\"/\\|?*".contains(c) { ' ' } else { c }).collect();
    let s: String = s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect();
    let s = s.trim_matches(['.', ' ']);
    let first = s.split('.').next().unwrap_or("").trim().to_uppercase();
    let taken = ["CON", "PRN", "AUX", "NUL"].contains(&first.as_str()) || (first.len() == 4 && (first.starts_with("COM") || first.starts_with("LPT")) && first.ends_with(|c: char| c.is_ascii_digit()));
    if s.is_empty() || taken { format!("Game {s}").trim().into() } else { s.into() }
}

/// What's in the Start menu now. If you threw a shortcut away there yourself, it's off.
fn present(home: &Path) -> On {
    fs::read_dir(home).into_iter().flatten().flatten().filter_map(|e| {
        let number = e.file_name().to_str().filter(|n| is_number(n))?.to_string();
        let file = PathBuf::from(fs::read_to_string(e.path().join("place.txt")).ok()?.lines().next()?);
        file.is_file().then_some((number, file))
    }).collect()
}
fn is_number(s: &str) -> bool { !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) }
fn my_file(programs: &Path) -> PathBuf { programs.join(format!("{MY_NAME}.lnk")) }

/// `again`: make the shortcut again even if nothing changed. Windows only looks for a new picture when its shortcut is new.
fn put(programs: &Path, home: &Path, on: &mut On, i: &Item, again: bool) -> R<()> {
    let bad = |e: std::io::Error| format!("Can't put {} in the Start menu: {e}", i.name);
    let file = if i.id == ME { my_file(programs) } else {
        on.get(&i.number).cloned().unwrap_or_else(|| {
            let (dir, name) = (programs.join(FOLDER), file_name(&i.name));
            let usual = dir.join(format!("{name}.lnk"));
            // Two games with the same name
            if usual.exists() { dir.join(format!("{name} ({}).lnk", i.number)) } else { usual }
        })
    };
    let own = home.join(&i.number);
    fs::create_dir_all(&own).map_err(bad)?;
    let exe = own.join(format!("{}.exe", i.number));
    if !fs::read(&exe).is_ok_and(|old| old == STARTER) { fs::write(&exe, STARTER).map_err(bad)?; }
    let icon = match &i.icon {
        Icon::File(p) => p.clone(),
        Icon::Find(p) => Some(own.join("icon.ico")).filter(|i| i.is_file()).unwrap_or(p.clone()),
        Icon::Convert(data) => {
            let to = own.join("icon.ico");
            if !to.exists() { fs::write(&to, ico(data).ok_or("That picture can't be an icon.")?).map_err(bad)?; }
            to
        }
    };
    let place = [&file, &exe, &icon].map(|p| p.to_string_lossy().into_owned()).join("\n");
    let note = own.join("place.txt");
    if !again && file.is_file() && fs::read_to_string(&note).is_ok_and(|old| old == place) { return Ok(()) }
    fs::create_dir_all(file.parent().unwrap_or(programs)).map_err(bad)?;
    shortcut(&file, &exe, &icon).map_err(|e| format!("Can't put {} in the Start menu: {e}", i.name))?;
    fs::write(note, place).map_err(bad)?;
    on.insert(i.number.clone(), file);
    Ok(())
}

fn take_out(programs: &Path, home: &Path, on: &mut On, number: &str) -> R<()> {
    if !is_number(number) { return Ok(()) }
    if let Some(f) = on.remove(number) { fs::remove_file(&f).map_err(|e| format!("Can't remove {}: {e}", f.display()))?; }
    let _ = fs::remove_dir_all(home.join(number));
    let _ = fs::remove_dir(programs.join(FOLDER)); // only works when it's empty
    Ok(())
}

/// Windows has its own code for making a shortcut file.
#[cfg(windows)]
fn shortcut(file: &Path, exe: &Path, icon: &Path) -> R<()> {
    use windows::{core::{Interface, HSTRING}, Win32::{System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED}, UI::Shell::{IShellLinkW, ShellLink}}};
    let make = || -> windows::core::Result<()> { unsafe {
        let l: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        l.SetPath(&HSTRING::from(exe))?;
        l.SetWorkingDirectory(&HSTRING::from(exe.parent().unwrap_or(exe)))?;
        l.SetIconLocation(&HSTRING::from(icon), 0)?;
        l.cast::<IPersistFile>()?.Save(&HSTRING::from(file), true)
    } };
    unsafe {
        let ready = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let done = make();
        if ready { CoUninitialize(); }
        done.map_err(|e| e.message())
    }
}
/// For the tests.
#[cfg(not(windows))]
fn shortcut(file: &Path, exe: &Path, icon: &Path) -> R<()> { fs::write(file, format!("{}|{}", exe.display(), icon.display())).map_err(|e| e.to_string()) }

/// Build 90 to 100 made `.url` files, which Start11 doesn't show. Number -> file.
fn old_ones(programs: &Path) -> Vec<(String, PathBuf)> {
    let games = fs::read_dir(programs.join(FOLDER)).into_iter().flatten().flatten().map(|e| e.path());
    games.chain([programs.join("OpenClient.url")]).filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("url"))).filter_map(|p| {
        let number = decode(&fs::read(&p).ok()?).lines().find_map(|l| l.trim().strip_prefix("URL=steam://rungameid/").map(String::from))?;
        is_number(&number).then_some((number, p))
    }).collect()
}
/// Those files are in UTF-16 if there are special letters in them.
fn decode(data: &[u8]) -> String {
    match data.strip_prefix(&[0xff, 0xfe]) {
        Some(d) => String::from_utf16_lossy(&d.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>()),
        None => String::from_utf8_lossy(data).into_owned(),
    }
}

// ---------------------------------------------------------------- pictures

fn open(data: &[u8]) -> Option<DynamicImage> { image::load_from_memory(data).ok() }

/// Puts a picture in the middle of a square of `n` by `n`. `part`: how much of it the picture fills, in percent.
fn on_square(p: &DynamicImage, n: u32, part: u32, back: [u8; 4]) -> RgbaImage {
    let mut out = RgbaImage::from_pixel(n, n, image::Rgba(back));
    let p = p.resize(n * part / 100, n * part / 100, FilterType::Lanczos3).into_rgba8();
    image::imageops::overlay(&mut out, &p, ((n - p.width()) / 2).into(), ((n - p.height()) / 2).into());
    out
}

/// An icon for Windows, of 256 by 256.
fn ico(data: &[u8]) -> Option<Vec<u8>> {
    let mut out = std::io::Cursor::new(vec![]);
    on_square(&open(data)?, 256, 100, [0; 4]).write_to(&mut out, ImageFormat::Ico).ok()?;
    Some(out.into_inner())
}

/// `Full`: made to fill a square. `Cover`: a tall one, so we cut a square out of it. `Icon`: small, with room around it.
#[derive(Clone, Copy, PartialEq)]
enum Fits { Full, Cover, Icon }

/// Makes the pictures for a tile, and the file that Start and Start11 look for next to the program.
fn tile(own: &Path, number: &str, data: &[u8], fits: Fits) -> Option<()> {
    let p = open(data)?;
    for n in [512, 270, 126] {
        let t = if fits == Fits::Icon { on_square(&p, n, 60, DARK) } else { p.resize_to_fill(n, n, FilterType::Lanczos3).into_rgba8() };
        t.save(own.join(format!("tile-{n}.png"))).ok()?;
    }
    // A square cover almost always has the name of the game in it already.
    let name = if fits == Fits::Full { "off" } else { "on" };
    fs::write(own.join(format!("{number}.VisualElementsManifest.xml")), format!("<?xml version=\"1.0\" encoding=\"utf-8\"?>\r\n<Application xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\">\r\n  <VisualElements BackgroundColor=\"#171d25\" ShowNameOnSquare150x150Logo=\"{name}\" ForegroundText=\"light\" Square150x150Logo=\"tile-270.png\" Square70x70Logo=\"tile-126.png\"/>\r\n</Application>\r\n")).ok()
}

/// A picture that Steam already has on this computer: one that you chose yourself, or else the normal cover.
fn steam_cover(steam: &[PathBuf], id: &str) -> Option<Vec<u8>> {
    let list = |p: PathBuf| fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path());
    let mine = steam.iter().flat_map(|s| list(s.join("userdata"))).flat_map(|u| ["png", "jpg"].map(|e| u.join("config/grid").join(format!("{id}p.{e}"))));
    // Steam put its covers in several places over the years.
    let cache = steam.iter().map(|s| s.join("appcache/librarycache")).flat_map(|c| {
        let own = c.join(id);
        let deeper: Vec<_> = list(own.clone()).filter(|p| p.is_dir()).collect();
        [c.join(format!("{id}_library_600x900.jpg"))].into_iter().chain([own].into_iter().chain(deeper).flat_map(|d| ["library_600x900.jpg", "library_capsule.jpg"].map(|n| d.join(n))))
    });
    mine.chain(cache).find_map(|p| fs::read(p).ok().filter(|d| open(d).is_some()))
}

/// Steam tells Windows about each game that it installs, with its icon.
#[cfg(windows)]
fn steam_icon(id: &str) -> Option<PathBuf> {
    use winreg::{enums::*, RegKey};
    [KEY_WOW64_64KEY, KEY_WOW64_32KEY].into_iter().find_map(|view| RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(format!("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Steam App {id}"), KEY_READ | view).ok()?
        .get_value::<String, _>("DisplayIcon").ok().map(|p| PathBuf::from(p.trim_matches('"'))).filter(|p| p.is_file()))
}
#[cfg(not(windows))]
fn steam_icon(_id: &str) -> Option<PathBuf> { None }

/// For a game that you added to Steam yourself: its icon in Steam, or else the one of its program.
fn added_icon(icon: &str, exe: &str) -> Icon {
    let icon = Path::new(icon.trim_matches('"'));
    let kind = icon.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if icon.is_file() && ["ico", "exe"].contains(&kind.as_str()) { return Icon::File(icon.into()) }
    if let Some(p) = fs::read(icon).ok().filter(|d| open(d).is_some()) { return Icon::Convert(p) }
    Icon::File(exe.trim_matches('"').into())
}

// ---------------------------------------------------------------- your Steam library

/// The games that Steam installed: number and name. Steam keeps one small text file for each of them.
fn installed(folders: &[PathBuf]) -> Vec<(String, String)> {
    let value = |text: &str, key: &str| text.lines().find_map(|l| { let mut p = l.trim().splitn(5, '"'); (p.nth(1)? == key).then(|| p.nth(1).zip(p.next())).flatten().map(|(a, _)| a.to_string()) });
    let mut out: Vec<(String, String)> = folders.iter().flat_map(|f| fs::read_dir(f.join("steamapps")).into_iter().flatten().flatten())
        .filter(|e| { let n = e.file_name().to_string_lossy().to_lowercase(); n.starts_with("appmanifest_") && n.ends_with(".acf") })
        .filter_map(|e| {
            let text = String::from_utf8_lossy(&fs::read(e.path()).ok()?).into_owned();
            let (id, name) = (value(&text, "appid")?, value(&text, "name")?);
            // Things that games need, but that you can't play.
            let tool = id == "228980" || name.starts_with("Proton ") || name.starts_with("Steam Linux Runtime");
            (id.parse::<u32>().is_ok_and(|n| n > 0) && !name.is_empty() && !tool).then_some((id, name))
        }).collect();
    out.sort();
    out.dedup_by(|a, b| a.0 == b.0);
    out
}

/// The number that Steam wants for something in its list: a longer one if you added it yourself.
fn number_of(id: u32) -> String { layouts::start_link(id).rsplit('/').next().unwrap_or_default().to_string() }

fn games() -> Vec<Item> {
    let steam = layouts::program().unwrap_or_default();
    let folders: Vec<_> = find::steam_folders().iter().flat_map(|s| find::libraries(s)).collect();
    let mut out: Vec<Item> = installed(&folders).into_iter()
        .map(|(id, name)| Item { number: id.clone(), icon: steam_icon(&id).map_or(Icon::Find(steam.clone()), Icon::File), id, name, added: false, options: String::new() }).collect();
    for e in layouts::others() {
        let number = number_of(e.id);
        if e.name.trim().is_empty() || out.iter().any(|i| i.number == number) { continue }
        out.push(Item { id: e.id.to_string(), number, icon: added_icon(&e.icon, &e.exe), name: e.name, added: true, options: e.options });
    }
    out.sort_by_key(|i| i.name.to_lowercase());
    out
}

fn me() -> Option<Item> {
    layouts::my_entry().map(|n| Item { id: ME.into(), number: number_of(n), name: MY_NAME.into(), icon: Icon::Convert(steam::ICON.into()), added: true, options: String::new() })
}

/// Only one search for pictures at a time.
static LOOKING: AtomicBool = AtomicBool::new(false);
/// This file says that we don't have to look for a picture again.
const DONE: &str = "art-done-2"; // 2: with a picture for Start11, and icons

impl Core {
    fn start_home(&self) -> PathBuf { self.data.join("start-menu") }

    /// For the page in the settings.
    pub fn start_menu(&self) -> R<Value> {
        let programs = programs().ok_or("Only Windows has this Start menu.")?;
        let mut on = present(&self.start_home());
        let mine = my_file(&programs);
        let me = on.values().any(|f| *f == mine);
        on.retain(|_, f| *f != mine);
        let mut list: Vec<Value> = games().into_iter().map(|i| json!({ "id": i.id, "name": i.name, "added": i.added, "on": on.remove(&i.number).is_some(), "gone": false })).collect();
        // Still in the Start menu, but not in Steam anymore. So you can take it out.
        list.extend(on.into_iter().map(|(number, file)| json!({ "id": format!("gone:{number}"), "name": file.file_stem().unwrap_or_default().to_string_lossy(), "added": false, "on": true, "gone": true })));
        Ok(json!({ "me": me, "behind": self.steam_is_behind(), "looking": LOOKING.load(Ordering::Relaxed), "start11": self.start11(), "key": self.key(SGDB_KEY).is_some(), "games": list }))
    }

    /// `ids`: from the list, or "me" for OpenClient itself.
    pub fn set_start_menu(&self, ids: &[String], on: bool) -> R<()> {
        let (programs, home) = (programs().ok_or("Only Windows has this Start menu.")?, self.start_home());
        let mut now = present(&home);
        if ids.iter().any(|i| i == ME) {
            if on {
                if me().is_none() {
                    // Steam can only start what's in its list.
                    steam::apply(true)?;
                    self.db.set_setting("in_steam", "1")?;
                    self.steam_must_restart()?;
                    self.changed();
                }
                put(&programs, &home, &mut now, &me().ok_or("Steam doesn't have OpenClient in its list.")?, false)?;
            } else {
                let mine = my_file(&programs);
                for n in now.iter().filter(|x| *x.1 == mine).map(|x| x.0.clone()).collect::<Vec<_>>() { take_out(&programs, &home, &mut now, &n)?; }
            }
        }
        if ids.iter().all(|i| i == ME) { return Ok(()) }
        let all: HashMap<String, Item> = games().into_iter().map(|i| (i.id.clone(), i)).collect();
        for id in ids.iter().filter(|i| *i != ME) {
            match (all.get(id), id.strip_prefix("gone:")) {
                (Some(i), _) if on => put(&programs, &home, &mut now, i, false)?,
                (Some(i), _) => take_out(&programs, &home, &mut now, &i.number)?,
                (None, Some(number)) if !on => take_out(&programs, &home, &mut now, number)?,
                _ => return Err("That game isn't in your Steam library anymore.".into()),
            }
        }
        Ok(())
    }

    /// Did OpenClient's folder or an icon move? Then the shortcuts need the new place.
    pub fn refresh_start_menu(self: &Arc<Self>) {
        let Some(programs) = programs() else { return };
        let home = self.start_home();
        let (mut on, old) = (present(&home), old_ones(&programs));
        if on.is_empty() && old.is_empty() { let _ = self.tell_start11(); return }
        for i in games().iter().chain(me().iter()) {
            let before: Vec<_> = old.iter().filter(|o| o.0 == i.number).collect();
            if !on.contains_key(&i.number) && before.is_empty() { continue }
            if put(&programs, &home, &mut on, i, false).is_ok() { for o in before { let _ = fs::remove_file(&o.1); } }
        }
        self.find_tiles(false);
    }

    /// Looks for a picture for every tile that has none yet, in the background. `again`: for all of them.
    pub fn find_tiles(self: &Arc<Self>, again: bool) {
        let c = self.clone();
        tauri::async_runtime::spawn(async move {
            let Some(programs) = programs() else { return };
            let home = c.start_home();
            if again { for n in present(&home).keys() { let _ = fs::remove_file(home.join(n).join(DONE)); } }
            if LOOKING.swap(true, Ordering::SeqCst) { return }
            // Something can be added while we look. So start over until there's nothing left.
            let mut seen = std::collections::HashSet::new();
            loop {
                let on = present(&home);
                let todo: Vec<Item> = if on.keys().all(|n| seen.contains(n) || home.join(n).join(DONE).exists()) { vec![] }
                    else { games().into_iter().chain(me()).filter(|i| on.contains_key(&i.number) && !home.join(&i.number).join(DONE).exists() && !seen.contains(&i.number)).collect() };
                if todo.is_empty() { break }
                for i in todo {
                    seen.insert(i.number.clone());
                    let (art, done) = c.tile_art(&i).await;
                    let own = home.join(&i.number);
                    // Did you turn it off in the meantime?
                    let mut on = present(&home);
                    if !on.contains_key(&i.number) { continue }
                    let made = art.is_some_and(|(data, fits)| tile(&own, &i.number, &data, fits).is_some());
                    let icon = matches!(i.icon, Icon::Find(_)) && match c.find_icon(&i, &own).await { Some(x) => fs::write(own.join("icon.ico"), x).is_ok(), None => false };
                    if made || icon { let _ = put(&programs, &home, &mut on, &i, true); }
                    if done { let _ = fs::write(own.join(DONE), ""); }
                }
            }
            // Now the pictures are there too. The page looks again until we're done, so this goes first.
            let _ = c.tell_start11();
            LOOKING.store(false, Ordering::SeqCst);
        });
    }

    /// Start11 shows the same things, if you want that.
    pub fn tell_start11(&self) -> R<()> {
        let home = self.start_home();
        let mine = programs().map(|p| my_file(&p));
        let text = |p: PathBuf| p.to_string_lossy().into_owned();
        let mut on: Vec<_> = present(&home).into_iter().map(|(n, file)| (Some(&file) != mine.as_ref(), file.file_name().unwrap_or_default().to_string_lossy().to_lowercase(), n, file)).collect();
        on.sort(); // OpenClient first, and then by name
        let on: Vec<_> = on.into_iter().map(|(_, _, n, file)| { let own = home.join(&n); (text(file), text(own.join(format!("{n}.exe"))), Some(own.join("tile-512.png")).filter(|p| p.is_file()).map(text)) }).collect();
        self.update_start11(&on, &home)
    }
    pub fn set_start11(&self, what: &str, on: bool) -> R<()> {
        match what { "group" => self.set_start11_group(on, &self.start_home())?, _ => self.set_start11_pictures(on)? }
        self.tell_start11()
    }

    /// An icon for a game when Steam doesn't tell Windows which one it has.
    async fn find_icon(&self, i: &Item, own: &Path) -> Option<Vec<u8>> {
        if let Some(key) = self.key(SGDB_KEY) {
            for p in steamgriddb::steam_images(&self.http, &key, &i.id, "icon").await.unwrap_or_default().iter().take(3) {
                if let Some(x) = steamgriddb::fetch(&self.http, &p.url).await.ok().and_then(|d| ico(&d)) { return Some(x) }
            }
        }
        // Steam's own small one, or else the picture of the tile.
        let small = find::steam_folders().iter().flat_map(|s| fs::read_dir(s.join("appcache/librarycache").join(&i.id)).into_iter().flatten().flatten()).map(|e| e.path())
            .find(|p| p.extension().is_some_and(|e| e == "jpg") && p.file_stem().is_some_and(|n| n.len() == 40)).and_then(|p| ico(&fs::read(p).ok()?));
        small.or_else(|| ico(&fs::read(own.join("tile-270.png")).ok()?))
    }

    /// The best picture for a tile, and if we can stop looking. Without internet or a key, we try again next time.
    async fn tile_art(&self, i: &Item) -> (Option<(Vec<u8>, Fits)>, bool) {
        if i.id == ME { return (Some((steam::ICON.into(), Fits::Icon)), true) }
        let mut done = false;
        if let Some(key) = self.key(SGDB_KEY) {
            match self.square_art(&key, i).await {
                Ok(Some(data)) => return (Some((data, Fits::Full)), true),
                Ok(None) => done = true,
                Err(_) => {}
            }
        }
        let own = steam_cover(&find::steam_folders(), &i.id).map(|d| (d, Fits::Cover));
        let icon = || match &i.icon {
            Icon::Find(_) => None,
            Icon::Convert(d) => Some((d.clone(), Fits::Icon)),
            Icon::File(p) => fs::read(p).ok().filter(|d| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("ico")) && open(d).is_some()).map(|d| (d, Fits::Icon)),
        };
        (own.or_else(icon), done)
    }

    /// A square cover from SteamGridDB. For a game that you added yourself, only if we're sure which one it is.
    async fn square_art(&self, key: &str, i: &Item) -> R<Option<Vec<u8>>> {
        let images = if !i.added { steamgriddb::steam_images(&self.http, key, &i.id, "square").await? } else {
            // Is it one of OpenClient's own? Then you may have chosen already.
            let own = self.db.boxes()?.into_iter().find(|b| layouts::starts(&i.options, &b.id));
            let game = match own {
                Some(b) if b.no_art => None,
                Some(b) if b.sgdb_id.is_some() => b.sgdb_id,
                _ => steamgriddb::sure(&steamgriddb::find(&self.http, key, &i.name).await?, &i.name),
            };
            match game { Some(g) => steamgriddb::images(&self.http, key, g, "square").await?, None => vec![] }
        };
        for p in images.iter().take(3) {
            let data = steamgriddb::fetch(&self.http, &p.url).await?;
            if open(&data).is_some() { return Ok(Some(data)) }
        }
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, name: &str) -> Item { Item { id: id.into(), number: id.into(), name: name.into(), icon: Icon::File("C:\\Steam\\a.ico".into()), added: false, options: String::new() } }
    fn add(p: &Path, home: &Path, i: &Item) { put(p, home, &mut present(home), i, false).unwrap(); }
    fn picture(w: u32, h: u32) -> Vec<u8> {
        let mut out = std::io::Cursor::new(vec![]);
        RgbaImage::from_fn(w, h, |_, y| image::Rgba(if y < h / 2 { [255, 0, 0, 255] } else { [0, 0, 255, 255] })).write_to(&mut out, ImageFormat::Png).unwrap();
        out.into_inner()
    }

    #[test]
    fn puts_games_in_their_folder_and_takes_them_out() {
        let t = tempfile::tempdir().unwrap();
        let (p, home) = (t.path().join("Programs"), t.path().join("start-menu"));
        fs::create_dir_all(p.join(FOLDER)).unwrap();
        let other = p.join(FOLDER).join("Mine.lnk");
        fs::write(&other, "x").unwrap();
        for i in [item("440", "Team: Fortress 2?"), item("1", "Same"), item("2", "Same"), item("440", "Team: Fortress 2?")] { add(&p, &home, &i); }
        let on = present(&home);
        assert_eq!(on.len(), 3, "adding twice changes nothing");
        assert_eq!(on["440"], p.join(FOLDER).join("Team Fortress 2.lnk"));
        assert_eq!(on["2"], p.join(FOLDER).join("Same (2).lnk"));
        assert_eq!(fs::read(home.join("440/440.exe")).unwrap(), STARTER);
        fs::remove_file(&on["1"]).unwrap();
        assert!(!present(&home).contains_key("1"), "you threw it away in Start yourself");
        for id in ["440", "1", "2"] { take_out(&p, &home, &mut present(&home), id).unwrap(); }
        assert!(present(&home).is_empty() && other.exists() && !home.join("440").exists());
        take_out(&p, &home, &mut present(&home), "../..").unwrap();
        assert!(p.exists(), "only our own folders");
        fs::remove_file(other).unwrap();
        add(&p, &home, &item("5", "Five"));
        take_out(&p, &home, &mut present(&home), "5").unwrap();
        assert!(!p.join(FOLDER).exists(), "no empty folder stays behind");
    }

    #[test]
    fn openclient_itself_sits_beside_your_programs() {
        let t = tempfile::tempdir().unwrap();
        let (p, home) = (t.path().join("Programs"), t.path().join("start-menu"));
        fs::create_dir_all(&p).unwrap();
        fs::write(p.join("OpenClient.lnk"), "from the installer").unwrap();
        add(&p, &home, &Item { id: ME.into(), icon: Icon::Convert(steam::ICON.into()), ..item("9", MY_NAME) });
        assert_eq!(present(&home)["9"], my_file(&p));
        assert!(home.join("9/icon.ico").exists());
        take_out(&p, &home, &mut present(&home), "9").unwrap();
        assert_eq!(fs::read_to_string(p.join("OpenClient.lnk")).unwrap(), "from the installer");
    }

    #[test]
    fn finds_the_links_from_before() {
        let t = tempfile::tempdir().unwrap();
        fs::create_dir_all(t.path().join(FOLDER)).unwrap();
        fs::write(t.path().join("OpenClient.url"), "[InternetShortcut]\r\nURL=steam://rungameid/9\r\n").unwrap();
        let special: Vec<u8> = "\u{feff}[InternetShortcut]\r\nURL=steam://rungameid/440\r\nIconFile=Zoë\r\n".encode_utf16().flat_map(u16::to_le_bytes).collect();
        fs::write(t.path().join(FOLDER).join("A.url"), special).unwrap();
        fs::write(t.path().join(FOLDER).join("B.url"), "[InternetShortcut]\r\nURL=https://example.com\r\n").unwrap();
        assert_eq!(old_ones(t.path()).into_iter().map(|o| o.0).collect::<Vec<_>>(), ["440", "9"]);
    }

    #[test]
    fn makes_tiles_and_icons() {
        let t = tempfile::tempdir().unwrap();
        let dot = |n: u32, x, y| image::open(t.path().join(format!("tile-{n}.png"))).unwrap().into_rgba8().get_pixel(x, y).0;
        tile(t.path(), "440", &picture(600, 900), Fits::Cover).unwrap();
        assert_eq!((dot(270, 0, 0), dot(270, 269, 269), dot(126, 125, 125)), ([255, 0, 0, 255], [0, 0, 255, 255], [0, 0, 255, 255]), "fills the whole tile");
        let xml = || fs::read_to_string(t.path().join("440.VisualElementsManifest.xml")).unwrap();
        assert!(xml().contains("ShowNameOnSquare150x150Logo=\"on\"") && xml().contains("Square150x150Logo=\"tile-270.png\""));
        tile(t.path(), "440", &picture(512, 512), Fits::Full).unwrap();
        assert!(xml().contains("ShowNameOnSquare150x150Logo=\"off\""));
        tile(t.path(), "440", &picture(32, 32), Fits::Icon).unwrap();
        assert_eq!((dot(270, 0, 0), dot(270, 135, 100)), (DARK, [255, 0, 0, 255]), "a small icon gets room around it");
        assert!(tile(t.path(), "440", b"no picture", Fits::Full).is_none());
        let i = open(&ico(steam::ICON).unwrap()).unwrap();
        assert_eq!((i.width(), i.height()), (256, 256));
        assert!(ico(b"no picture").is_none());
    }

    #[test]
    fn finds_the_cover_that_steam_has() {
        let t = tempfile::tempdir().unwrap();
        let s = [t.path().to_path_buf()];
        assert!(steam_cover(&s, "440").is_none());
        let deep = t.path().join("appcache/librarycache/440/abc");
        fs::create_dir_all(&deep).unwrap();
        fs::write(deep.join("library_600x900.jpg"), picture(6, 9)).unwrap();
        assert_eq!(steam_cover(&s, "440").unwrap(), picture(6, 9));
        let grid = t.path().join("userdata/1/config/grid");
        fs::create_dir_all(&grid).unwrap();
        fs::write(grid.join("440p.png"), picture(12, 18)).unwrap();
        assert_eq!(steam_cover(&s, "440").unwrap(), picture(12, 18), "the one that you chose goes first");
    }

    #[test]
    fn names_that_windows_accepts() {
        for (a, b) in [("What? / \"Now\"", "What Now"), ("CON", "Game CON"), ("com1.x", "Game com1.x"), ("Dots...", "Dots"), ("???", "Game"), ("Pokémon", "Pokémon"), ("Control", "Control")] { assert_eq!(file_name(a), b); }
    }

    #[test]
    fn finds_what_steam_installed() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().join("steamapps");
        fs::create_dir_all(&dir).unwrap();
        for (id, name) in [("440", "Team Fortress 2"), ("228980", "Steamworks Common Redistributables"), ("1", "Proton 9.0")] {
            fs::write(dir.join(format!("appmanifest_{id}.acf")), format!("\"AppState\"\n{{\n\t\"appid\"\t\t\"{id}\"\n\t\"name\"\t\t\"{name}\"\n}}\n")).unwrap();
        }
        fs::write(dir.join("appmanifest_7.acf"), "broken").unwrap();
        assert_eq!(installed(&[t.path().into(), t.path().into()]), [("440".to_string(), "Team Fortress 2".to_string())]);
    }

    /// On GitHub's Windows machine: does Windows understand our shortcut, and does clicking it give Steam the right link?
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn windows_starts_the_right_game() {
        use std::process::Command;
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        let ps = |s: &str| { let o = Command::new("powershell").args(["-NoProfile", "-Command", &format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; {s}")]).output().unwrap(); String::from_utf8_lossy(&o.stdout).trim().to_string() };
        let t = tempfile::tempdir().unwrap();
        // A folder with special letters, like a user name can have.
        let home = t.path().join("Zoë 日").join("start-menu");
        let p = programs().unwrap();
        let number = "14934864712985214976";
        add(&p, &home, &Item { icon: Icon::Convert(steam::ICON.into()), ..item(number, "OpenClient test Pokémon") });
        add(&p, &home, &item("440", "OpenClient test 2"));
        tile(&home.join(number), number, steam::ICON, Fits::Full).unwrap();
        let file = present(&home).remove(number).unwrap();
        let target = ps(&format!("(New-Object -ComObject Shell.Application).Namespace('{}').ParseName('{}').GetLink.Path", file.parent().unwrap().display(), file.file_name().unwrap().to_str().unwrap()));
        assert_eq!(Path::new(&target).file_name(), Some(format!("{number}.exe").as_ref()), "{target}");
        assert!(ps(&format!("Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Icon '{}', 32, 32).Width", home.join(number).join("icon.ico").display())).parse::<u32>().is_ok_and(|n| n > 0));
        println!("the starter is {} bytes", STARTER.len());
        // A pretend Steam, that writes down which link it got.
        let said = t.path().join("said.txt");
        let steam = RegKey::predef(HKEY_CURRENT_USER).create_subkey("Software\\Classes\\steam").unwrap().0;
        steam.set_value("URL Protocol", &"").unwrap();
        steam.create_subkey("shell\\open\\command").unwrap().0.set_value("", &format!("powershell -NoProfile -Command \"Set-Content -LiteralPath '{}' -Value '%1'\"", said.display())).unwrap();
        Command::new("cmd").args(["/c", "start", ""]).arg(&file).status().unwrap();
        for _ in 0..60 { if fs::read_to_string(&said).is_ok_and(|s| s.contains('\n')) { break } std::thread::sleep(std::time::Duration::from_millis(500)); }
        let got = fs::read_to_string(&said).unwrap_or_default();
        println!("in Windows' own list: {}", ps("Start-Sleep 5; Get-StartApps | Where-Object Name -like 'OpenClient test*' | Format-Table -HideTableHeaders | Out-String"));
        RegKey::predef(HKEY_CURRENT_USER).delete_subkey_all("Software\\Classes\\steam").unwrap();
        for n in [number, "440"] { take_out(&p, &home, &mut present(&home), n).unwrap(); }
        assert_eq!(got.trim().trim_end_matches('/'), format!("steam://rungameid/{number}"));
        assert!(!p.join(FOLDER).exists());
    }
}
