//! Puts OpenClient and your Steam games in the Windows Start menu. They start through Steam.
//!
//! Windows makes that menu from the files in one folder. We put small text files there that hold a link, like
//! `steam://rungameid/440`. Steam makes exactly the same kind of file itself. Start11 and others read that folder too.
//! Windows doesn't let programs pin something to Start: only you can do that.

use crate::{find, layouts, steam, Core, R};
use serde_json::{json, Value};
use std::{collections::HashMap, fs, path::{Path, PathBuf}};

/// The games get a folder of their own, so they don't end up between your other programs.
const FOLDER: &str = "Steam library";
const ME: &str = "me";

struct Item { id: String, name: String, link: String, icon: Icon, added: bool }
/// Where the picture comes from: a file that Windows can use as it is, or a PNG that we have to convert.
enum Icon { File(PathBuf), Png(Vec<u8>) }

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

// ---------------------------------------------------------------- the files

/// Old Windows functions read these files. They only understand special letters if the file is in UTF-16.
fn encode(text: &str) -> Vec<u8> {
    if text.is_ascii() { return text.into() }
    [0xfeff].into_iter().chain(text.encode_utf16()).flat_map(u16::to_le_bytes).collect()
}
fn decode(data: &[u8]) -> String {
    match data.strip_prefix(&[0xff, 0xfe]) {
        Some(d) => String::from_utf16_lossy(&d.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>()),
        None => String::from_utf8_lossy(data).into_owned(),
    }
}
fn shortcut(link: &str, icon: &Path) -> Vec<u8> { encode(&format!("[InternetShortcut]\r\nURL={link}\r\nIconFile={}\r\nIconIndex=0\r\n", icon.display())) }

/// The Steam link in a file. None = it's something else, so it isn't ours.
fn link_in(file: &Path) -> Option<String> {
    if !file.extension()?.eq_ignore_ascii_case("url") { return None }
    decode(&fs::read(file).ok()?).lines().find_map(|l| l.trim().strip_prefix("URL=").filter(|u| u.starts_with("steam://rungameid/")).map(String::from))
}

/// Windows doesn't allow every name for a file.
fn file_name(name: &str) -> String {
    let s: String = name.chars().filter(|c| !c.is_control()).map(|c| if "<>:\"/\\|?*".contains(c) { ' ' } else { c }).collect();
    let s: String = s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect();
    let s = s.trim_matches(['.', ' ']);
    let first = s.split('.').next().unwrap_or("").trim().to_uppercase();
    let taken = ["CON", "PRN", "AUX", "NUL"].contains(&first.as_str()) || (first.len() == 4 && (first.starts_with("COM") || first.starts_with("LPT")) && first.ends_with(|c: char| c.is_ascii_digit()));
    if s.is_empty() || taken { format!("Game {s}").trim().into() } else { s.into() }
}

/// What's in the Start menu now: link -> file.
fn present(programs: &Path) -> HashMap<String, PathBuf> {
    let games = fs::read_dir(programs.join(FOLDER)).into_iter().flatten().flatten().map(|e| e.path());
    games.filter_map(|p| Some((link_in(&p)?, p))).collect()
}
fn my_file(programs: &Path) -> PathBuf { programs.join("OpenClient.url") }

/// `on`: what's there already, from `present`. Reading that again for every game would take long in a big library.
fn put(programs: &Path, icons: &Path, on: &mut HashMap<String, PathBuf>, i: &Item) -> R<()> {
    let bad = |e: std::io::Error| format!("Can't put {} in the Start menu: {e}", i.name);
    let file = if i.id == ME { my_file(programs) } else {
        let dir = programs.join(FOLDER);
        on.get(&i.link).cloned().unwrap_or_else(|| {
            let name = file_name(&i.name);
            let usual = dir.join(format!("{name}.url"));
            // Two games with the same name
            if usual.exists() { dir.join(format!("{name} ({}).url", i.id)) } else { usual }
        })
    };
    let icon = match &i.icon {
        Icon::File(p) => p.clone(),
        Icon::Png(data) => {
            let to = icons.join(format!("{}.ico", i.id));
            if !to.exists() {
                fs::create_dir_all(icons).map_err(bad)?;
                fs::write(&to, ico(data).ok_or("That picture can't be an icon.")?).map_err(bad)?;
            }
            to
        }
    };
    let new = shortcut(&i.link, &icon);
    if fs::read(&file).is_ok_and(|old| old == new) { return Ok(()) }
    fs::create_dir_all(file.parent().unwrap_or(programs)).map_err(bad)?;
    fs::write(&file, new).map_err(bad)?;
    if i.id != ME { on.insert(i.link.clone(), file); }
    Ok(())
}

fn take_out(programs: &Path, icons: &Path, on: &mut HashMap<String, PathBuf>, id: &str, link: &str) -> R<()> {
    let file = if id == ME { Some(my_file(programs)).filter(|f| link_in(f).is_some()) } else { on.remove(link) };
    if let Some(f) = file { fs::remove_file(&f).map_err(|e| format!("Can't remove {}: {e}", f.display()))?; }
    let _ = fs::remove_file(icons.join(format!("{id}.ico")));
    let _ = fs::remove_dir(programs.join(FOLDER)); // only works when it's empty
    Ok(())
}

// ---------------------------------------------------------------- icons

/// An .ico file is a small list with pictures in it, and such a picture may be a PNG of at most 256 by 256.
fn ico(data: &[u8]) -> Option<Vec<u8>> {
    let mut d = png::Decoder::new(std::io::Cursor::new(data));
    d.set_transformations(png::Transformations::normalize_to_color8() | png::Transformations::ALPHA);
    let mut r = d.read_info().ok()?;
    let mut buf = vec![0; r.output_buffer_size().filter(|n| *n <= 64 << 20)?];
    let info = r.next_frame(&mut buf).ok()?;
    let (w, h, parts) = (info.width as usize, info.height as usize, info.color_type.samples());
    let rgba = |x: usize, y: usize| { let p = &buf[(y * w + x) * parts..][..parts]; if parts == 2 { [p[0], p[0], p[0], p[1]] } else { [p[0], p[1], p[2], p[3]] } };
    // Fit it in a square, and give every new dot the average of the old ones that it covers.
    let big = w.max(h);
    let n = big.min(256);
    let (left, top) = ((big - w) / 2, (big - h) / 2);
    let mut out = Vec::with_capacity(n * n * 4);
    for y in 0..n { for x in 0..n {
        let (mut sum, mut alpha, mut count) = ([0u64; 3], 0u64, 0u64);
        for yy in y * big / n..((y + 1) * big / n) { for xx in x * big / n..((x + 1) * big / n) {
            count += 1;
            if yy < top || xx < left || yy - top >= h || xx - left >= w { continue }
            let c = rgba(xx - left, yy - top);
            for k in 0..3 { sum[k] += c[k] as u64 * c[3] as u64; }
            alpha += c[3] as u64;
        } }
        out.extend(sum.map(|s| s.checked_div(alpha).unwrap_or(0) as u8));
        out.push(alpha.checked_div(count).unwrap_or(0) as u8);
    } }
    let mut picture = vec![];
    let mut e = png::Encoder::new(&mut picture, n as u32, n as u32);
    e.set_color(png::ColorType::Rgba);
    e.set_depth(png::BitDepth::Eight);
    e.write_header().ok()?.write_image_data(&out).ok()?;
    let side = if n == 256 { 0 } else { n as u8 }; // 256 doesn't fit in one byte, so that's a 0
    let mut file = vec![0, 0, 1, 0, 1, 0, side, side, 0, 0, 1, 0, 32, 0];
    file.extend((picture.len() as u32).to_le_bytes());
    file.extend(22u32.to_le_bytes());
    file.extend(picture);
    Some(file)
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
    if let Some(p) = fs::read(icon).ok().filter(|d| kind == "png" && ico(d).is_some()) { return Icon::Png(p) }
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

fn games() -> Vec<Item> {
    let steam = layouts::program().unwrap_or_default();
    let folders: Vec<_> = find::steam_folders().iter().flat_map(|s| find::libraries(s)).collect();
    let mut out: Vec<Item> = installed(&folders).into_iter()
        .map(|(id, name)| Item { link: format!("steam://rungameid/{id}"), icon: Icon::File(steam_icon(&id).unwrap_or(steam.clone())), id, name, added: false }).collect();
    for e in layouts::others() {
        let link = layouts::start_link(e.id);
        if e.name.trim().is_empty() || out.iter().any(|i| i.link == link) { continue }
        out.push(Item { id: e.id.to_string(), icon: added_icon(&e.icon, &e.exe), name: e.name, link, added: true });
    }
    out.sort_by_key(|i| i.name.to_lowercase());
    out
}

fn me() -> Option<Item> {
    layouts::my_entry().map(|n| Item { id: ME.into(), name: "OpenClient".into(), link: layouts::start_link(n), icon: Icon::Png(steam::ICON.into()), added: true })
}

impl Core {
    fn start_icons(&self) -> PathBuf { self.data.join("start-menu") }

    /// For the page in the settings.
    pub fn start_menu(&self) -> R<Value> {
        let programs = programs().ok_or("Only Windows has this Start menu.")?;
        let mut on = present(&programs);
        let mut list: Vec<Value> = games().into_iter().map(|i| json!({ "id": i.id, "name": i.name, "added": i.added, "on": on.remove(&i.link).is_some(), "gone": false })).collect();
        // Still in the Start menu, but not in Steam anymore. So you can take it out.
        list.extend(on.into_iter().map(|(link, file)| json!({ "id": link, "name": file.file_stem().unwrap_or_default().to_string_lossy(), "added": false, "on": true, "gone": true })));
        Ok(json!({ "me": link_in(&my_file(&programs)).is_some(), "behind": self.steam_is_behind(), "games": list }))
    }

    /// `ids`: numbers from the list, or "me" for OpenClient itself.
    pub fn set_start_menu(&self, ids: &[String], on: bool) -> R<()> {
        let (programs, icons) = (programs().ok_or("Only Windows has this Start menu.")?, self.start_icons());
        let mut now = present(&programs);
        if ids.iter().any(|i| i == ME) {
            if on && me().is_none() {
                // Steam can only start what's in its list.
                steam::apply(true)?;
                self.db.set_setting("in_steam", "1")?;
                self.steam_must_restart()?;
                self.changed();
            }
            if on { put(&programs, &icons, &mut now, &me().ok_or("Steam doesn't have OpenClient in its list.")?)? } else { take_out(&programs, &icons, &mut now, ME, "")? }
        }
        if ids.iter().all(|i| i == ME) { return Ok(()) }
        let all = games();
        for id in ids.iter().filter(|i| *i != ME) {
            match all.iter().find(|i| i.id == *id) {
                Some(i) if on => put(&programs, &icons, &mut now, i)?,
                Some(i) => take_out(&programs, &icons, &mut now, id, &i.link)?,
                None if !on && id.starts_with("steam://") => take_out(&programs, &icons, &mut now, id.rsplit('/').next().unwrap_or("x"), id)?,
                None => return Err("That game isn't in your Steam library anymore.".into()),
            }
        }
        Ok(())
    }

    /// Did OpenClient's folder or an icon move? Then the files in the Start menu need the new place.
    pub fn refresh_start_menu(&self) {
        let Some(programs) = programs() else { return };
        let icons = self.start_icons();
        let mut on = present(&programs);
        if link_in(&my_file(&programs)).is_some() { if let Some(i) = me() { let _ = put(&programs, &icons, &mut on, &i); } }
        if on.is_empty() { return }
        for i in games() { if on.contains_key(&i.link) { let _ = put(&programs, &icons, &mut on, &i); } }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(p: &Path, icons: &Path, i: &Item) -> R<()> { super::put(p, icons, &mut present(p), i) }
    fn take_out(p: &Path, icons: &Path, id: &str, link: &str) -> R<()> { super::take_out(p, icons, &mut present(p), id, link) }
    fn item(id: &str, name: &str) -> Item { Item { id: id.into(), name: name.into(), link: format!("steam://rungameid/{id}"), icon: Icon::File("C:\\Steam\\a.ico".into()), added: false } }

    #[test]
    fn puts_games_in_their_folder_and_takes_them_out() {
        let t = tempfile::tempdir().unwrap();
        let (p, icons) = (t.path().join("Programs"), t.path().join("icons"));
        fs::create_dir_all(p.join(FOLDER)).unwrap();
        let other = p.join(FOLDER).join("Mine.url");
        fs::write(&other, "[InternetShortcut]\r\nURL=https://example.com\r\n").unwrap();
        for i in [item("440", "Team: Fortress 2?"), item("1", "Same"), item("2", "Same"), item("440", "Team: Fortress 2?")] { put(&p, &icons, &i).unwrap(); }
        let on = present(&p);
        assert_eq!(on.len(), 3, "adding twice changes nothing, and your own link isn't ours");
        assert_eq!(on["steam://rungameid/440"], p.join(FOLDER).join("Team Fortress 2.url"));
        assert_eq!(on["steam://rungameid/2"], p.join(FOLDER).join("Same (2).url"));
        assert_eq!(fs::read_to_string(&on["steam://rungameid/1"]).unwrap(), "[InternetShortcut]\r\nURL=steam://rungameid/1\r\nIconFile=C:\\Steam\\a.ico\r\nIconIndex=0\r\n");
        for id in ["440", "1", "2"] { take_out(&p, &icons, id, &format!("steam://rungameid/{id}")).unwrap(); }
        assert!(present(&p).is_empty() && other.exists());
        fs::remove_file(other).unwrap();
        put(&p, &icons, &item("5", "Five")).unwrap();
        take_out(&p, &icons, "5", "steam://rungameid/5").unwrap();
        assert!(!p.join(FOLDER).exists(), "no empty folder stays behind");
    }

    #[test]
    fn openclient_itself_sits_beside_your_programs() {
        let t = tempfile::tempdir().unwrap();
        let (p, icons) = (t.path().join("Programs"), t.path().join("icons"));
        put(&p, &icons, &Item { id: ME.into(), icon: Icon::Png(steam::ICON.into()), ..item("9", "OpenClient") }).unwrap();
        assert_eq!(link_in(&p.join("OpenClient.url")).unwrap(), "steam://rungameid/9");
        assert!(icons.join("me.ico").exists());
        take_out(&p, &icons, ME, "").unwrap();
        assert!(!p.join("OpenClient.url").exists() && !icons.join("me.ico").exists());
    }

    #[test]
    fn names_that_windows_accepts() {
        for (a, b) in [("What? / \"Now\"", "What Now"), ("CON", "Game CON"), ("com1.x", "Game com1.x"), ("Dots...", "Dots"), ("???", "Game"), ("Pokémon", "Pokémon"), ("Control", "Control")] { assert_eq!(file_name(a), b); }
    }

    #[test]
    fn special_letters_come_back_the_same() {
        let text = decode(&shortcut("steam://rungameid/1", Path::new("C:\\Users\\Zoë\\a.ico")));
        assert!(text.trim_start_matches('\u{feff}').starts_with("[InternetShortcut]") && text.contains("Zoë"));
    }

    #[test]
    fn makes_a_small_icon() {
        let i = ico(steam::ICON).unwrap();
        assert_eq!(&i[..6], [0, 0, 1, 0, 1, 0]);
        assert_eq!(u32::from_le_bytes(i[14..18].try_into().unwrap()) as usize, i.len() - 22);
        let r = png::Decoder::new(std::io::Cursor::new(&i[22..])).read_info().unwrap();
        assert!(r.info().width <= 256 && r.info().width == r.info().height);
        assert!(ico(b"no picture").is_none());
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

    /// Does Windows itself read the same from our files, also with special letters in the folder?
    #[cfg(windows)]
    #[test]
    fn windows_reads_our_files() {
        use windows::{core::{HSTRING, w}, Win32::System::WindowsProgramming::GetPrivateProfileStringW};
        assert!(programs().unwrap().is_dir());
        let t = tempfile::tempdir().unwrap();
        for icon in ["C:\\Steam\\a.ico", "C:\\Users\\Zoë 日\\a.ico"] {
            let p = t.path().join("x");
            put(&p, t.path(), &Item { icon: Icon::File(icon.into()), ..item("440", "Pokémon") }).unwrap();
            let file = present(&p).remove("steam://rungameid/440").unwrap();
            let get = |key| { let mut b = [0u16; 400]; let n = unsafe { GetPrivateProfileStringW(w!("InternetShortcut"), key, w!(""), Some(&mut b), &HSTRING::from(file.as_os_str())) }; String::from_utf16_lossy(&b[..n as usize]) };
            assert_eq!((get(w!("URL")).as_str(), get(w!("IconFile")).as_str()), ("steam://rungameid/440", icon));
            // And what Explorer makes of it.
            let script = format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; (New-Object -ComObject WScript.Shell).CreateShortcut('{}').TargetPath", file.display());
            let out = std::process::Command::new("powershell").args(["-NoProfile", "-Command", &script]).output().unwrap();
            assert_eq!(String::from_utf8_lossy(&out.stdout).trim().trim_end_matches('/'), "steam://rungameid/440");
        }
        // Can Windows open the icon that we made?
        let i = t.path().join("i.ico");
        fs::write(&i, ico(steam::ICON).unwrap()).unwrap();
        let script = format!("Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Icon '{}', 32, 32).Width", i.display());
        let out = std::process::Command::new("powershell").args(["-NoProfile", "-Command", &script]).output().unwrap();
        assert!(String::from_utf8_lossy(&out.stdout).trim().parse::<u32>().is_ok_and(|n| n > 0), "{out:?}");
    }
}
