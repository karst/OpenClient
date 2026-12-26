//! Puts OpenClient itself in your Steam library, as a "non-Steam game" with its own artwork.
//!
//! Steam keeps those games in one small file per account, and their pictures in a folder beside it:
//!
//!   <Steam>/userdata/<account>/config/shortcuts.vdf
//!   <Steam>/userdata/<account>/config/grid/<number>p.jpg, <number>_hero.jpg, ...
//!
//! That file also holds every other game you added by hand, so we're careful with it: we keep a copy from
//! before our first change, and if there's anything in it that we don't understand, we leave it alone.
//! Steam reads the file when it starts. That's why a change only shows up after restarting Steam.

use crate::model::OS;
use std::{fs, path::{Path, PathBuf}};

type R<T> = Result<T, String>;

const NAME: &str = "OpenClient";
/// Steam knows every non-Steam game by a number, and finds its pictures with it. We always use the same one,
/// so the entry is still ours after you move OpenClient. The highest bit is what marks a non-Steam game.
const ID: u32 = 0x8000_0000 | 0x4f43_4c54; // "OCLT"

pub const ICON: &[u8] = include_bytes!("../steam/icon.png");

/// What comes after the number in the file name, and the picture itself. They're built into the program.
const ART: [(&str, &str, &[u8]); 5] = [
    ("p", "jpg", include_bytes!("../steam/grid.jpg")),
    ("", "jpg", include_bytes!("../steam/wide.jpg")),
    ("_hero", "jpg", include_bytes!("../steam/hero.jpg")),
    ("_logo", "png", include_bytes!("../steam/logo.png")),
    ("_icon", "png", ICON),
];

// ---------------------------------------------------------------- the file format

/// Steam's "binary VDF". Every value is: one byte for the type, its name, a zero, and then the value.
/// Names and texts stay plain bytes, so odd characters in someone's game titles come out exactly as they went in.
#[derive(Clone, Debug, PartialEq)]
pub enum Val { Map(Map), Text(Vec<u8>), Int(u32), Long(u64) }
pub type Map = Vec<(Vec<u8>, Val)>;

fn take<'a>(b: &mut &'a [u8], n: usize) -> Option<&'a [u8]> { let (x, rest) = b.split_at_checked(n)?; *b = rest; Some(x) }
fn text(b: &mut &[u8]) -> Option<Vec<u8>> { let n = b.iter().position(|c| *c == 0)?; let t = take(b, n)?.to_vec(); take(b, 1)?; Some(t) }

fn read_map(b: &mut &[u8], depth: u32) -> Option<Map> {
    if depth > 16 { return None }
    let mut out = vec![];
    loop {
        let kind = take(b, 1)?[0];
        if kind == 8 { return Some(out) } // the end of this group
        let key = text(b)?;
        out.push((key, match kind {
            0 => Val::Map(read_map(b, depth + 1)?),
            1 => Val::Text(text(b)?),
            2 => Val::Int(u32::from_le_bytes(take(b, 4)?.try_into().ok()?)),
            7 => Val::Long(u64::from_le_bytes(take(b, 8)?.try_into().ok()?)),
            _ => return None,
        }));
    }
}

fn write_map(m: &Map, out: &mut Vec<u8>) {
    for (key, v) in m {
        out.push(match v { Val::Map(_) => 0, Val::Text(_) => 1, Val::Int(_) => 2, Val::Long(_) => 7 });
        out.extend(key);
        out.push(0);
        match v {
            Val::Map(m) => write_map(m, out),
            Val::Text(t) => { out.extend(t); out.push(0); }
            Val::Int(n) => out.extend(n.to_le_bytes()),
            Val::Long(n) => out.extend(n.to_le_bytes()),
        }
    }
    out.push(8);
}

/// The games in the file. None = something in it is new to us, so we shouldn't write it back.
pub fn read(file: &[u8]) -> Option<Vec<Map>> {
    if file.is_empty() { return Some(vec![]) }
    let mut rest = file;
    let root = read_map(&mut rest, 0)?;
    // The real test: does writing it again give exactly the same file?
    let mut again = vec![];
    write_map(&root, &mut again);
    if again != file { return None }
    let [(key, Val::Map(games))] = &root[..] else { return None };
    if !key.eq_ignore_ascii_case(b"shortcuts") { return None }
    games.iter().map(|(_, g)| match g { Val::Map(m) => Some(m.clone()), _ => None }).collect()
}

fn write(games: Vec<Map>) -> Vec<u8> {
    let list = games.into_iter().enumerate().map(|(i, g)| (i.to_string().into_bytes(), Val::Map(g))).collect();
    let mut out = vec![];
    write_map(&vec![(b"shortcuts".to_vec(), Val::Map(list))], &mut out);
    out
}

/// Steam isn't consistent about capitals ("AppName", "appname"), so we don't care about them.
pub fn get<'a>(m: &'a Map, key: &str) -> Option<&'a Val> { m.iter().find(|(k, _)| k.eq_ignore_ascii_case(key.as_bytes())).map(|(_, v)| v) }
fn set(m: &mut Map, key: &str, v: Val) {
    match m.iter_mut().find(|(k, _)| k.eq_ignore_ascii_case(key.as_bytes())) { Some(x) => x.1 = v, None => m.push((key.as_bytes().to_vec(), v)) }
}
pub fn id_of(m: &Map) -> Option<u32> { match get(m, "appid") { Some(Val::Int(n)) if *n != 0 => Some(*n), _ => None } }

// ---------------------------------------------------------------- adding and removing

fn quoted(p: &Path) -> Val { Val::Text(format!("\"{}\"", p.display()).into_bytes()) }

/// Does this entry start OpenClient itself? Apps with their own controller layout start it too, but with "--play". See layouts.rs.
fn starts(m: &Map, exe: &Path) -> bool {
    if matches!(get(m, "launchoptions"), Some(Val::Text(t)) if String::from_utf8_lossy(t).contains("--play ")) { return false }
    let Some(Val::Text(t)) = get(m, "exe") else { return false };
    let (a, b) = (String::from_utf8_lossy(t).trim_matches('"').to_string(), exe.to_string_lossy());
    if OS == "windows" { a.replace('/', "\\").eq_ignore_ascii_case(&b) } else { a == b }
}

/// Saves under another name first, so a power cut can't leave half a file.
fn save(file: &Path, data: &[u8]) -> R<()> {
    let bad = |e: std::io::Error| format!("Can't write {}: {e}", file.display());
    let mut tmp = file.as_os_str().to_owned();
    tmp.push(".openclient-tmp");
    fs::write(&tmp, data).map_err(bad)?;
    fs::rename(&tmp, file).map_err(|e| { let _ = fs::remove_file(&tmp); bad(e) })
}

fn load(config: &Path) -> R<(PathBuf, Vec<u8>, Vec<Map>)> {
    let file = config.join("shortcuts.vdf");
    let old = match fs::read(&file) {
        Ok(d) => d,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![],
        Err(e) => return Err(format!("Can't read {}: {e}", file.display())),
    };
    let games = read(&old).ok_or("Steam's list of non-Steam games looks different than expected, so OpenClient left it alone. You can still add OpenClient by hand in Steam.")?;
    Ok((file, old, games))
}

fn store(file: &Path, old: &[u8], games: Vec<Map>) -> R<()> {
    let new = write(games);
    if new == old { return Ok(()) }
    let copy = file.with_file_name("shortcuts.vdf.openclient-backup");
    if !old.is_empty() && !copy.exists() { save(&copy, old)?; }
    save(file, &new)
}

/// Adds OpenClient, or corrects the entry if OpenClient moved. Doing it twice changes nothing.
fn add(config: &Path, exe: &Path) -> R<()> {
    let (file, old, mut games) = load(config)?;
    let at = games.iter().position(|g| id_of(g) == Some(ID)).or_else(|| games.iter().position(|g| starts(g, exe)));
    // Did you add OpenClient by hand before? Then that entry stays as it is, and only gets the pictures.
    let id = at.and_then(|i| id_of(&games[i])).unwrap_or(ID);

    let grid = config.join("grid");
    fs::create_dir_all(&grid).map_err(|e| format!("Can't make {}: {e}", grid.display()))?;
    for (part, ext, data) in ART {
        // A picture that you chose yourself in Steam stays.
        if !["png", "jpg", "jpeg", "webp"].iter().any(|x| grid.join(format!("{id}{part}.{x}")).exists()) { save(&grid.join(format!("{id}{part}.{ext}")), data)?; }
    }

    if id == ID {
        let i = at.unwrap_or_else(|| { games.push(vec![]); games.len() - 1 });
        let g = &mut games[i];
        let text = |s: &str| Val::Text(s.as_bytes().to_vec());
        if g.is_empty() {
            *g = vec![
                ("appid", Val::Int(ID)), ("AppName", text(NAME)), ("Exe", text("")), ("StartDir", text("")), ("icon", text(&grid.join(format!("{ID}_icon.png")).to_string_lossy())),
                ("ShortcutPath", text("")), ("LaunchOptions", text("")), ("IsHidden", Val::Int(0)), ("AllowDesktopConfig", Val::Int(1)), ("AllowOverlay", Val::Int(1)),
                ("OpenVR", Val::Int(0)), ("Devkit", Val::Int(0)), ("DevkitGameID", text("")), ("DevkitOverrideAppID", Val::Int(0)), ("LastPlayTime", Val::Int(0)),
                ("FlatpakAppID", text("")), ("tags", Val::Map(vec![])),
            ].into_iter().map(|(k, v)| (k.as_bytes().to_vec(), v)).collect();
        }
        // Only these change later on. The name, launch options and so on are yours to edit in Steam.
        set(g, "appid", Val::Int(ID));
        if !starts(g, exe) {
            set(g, "Exe", quoted(exe));
            set(g, "StartDir", quoted(exe.parent().unwrap_or(exe)));
        }
    }
    store(&file, &old, games)
}

/// The number for one app: always the same for the same app, and never one that's in use.
fn number(id: &str, games: &[Map]) -> u32 {
    let mut n = id.bytes().fold(0x811c_9dc5u32, |h, b| (h ^ b as u32).wrapping_mul(0x0100_0193)) | 0x8000_0000;
    while n == ID || games.iter().any(|g| id_of(g) == Some(n)) { n = n.wrapping_add(1) | 0x8000_0000; }
    n
}

/// Adds one app, that Steam then starts through OpenClient. `art`: "grid", "hero", "logo" or "icon" -> a picture.
fn add_game(config: &Path, exe: &Path, id: &str, name: &str, art: &std::collections::BTreeMap<String, String>) -> R<u32> {
    let (file, old, mut games) = load(config)?;
    let n = number(id, &games);
    let grid = config.join("grid");
    let mut icon = String::new();
    for (kind, part) in [("grid", "p"), ("hero", "_hero"), ("logo", "_logo"), ("icon", "_icon")] {
        let Some(from) = art.get(kind).map(Path::new) else { continue };
        let to = grid.join(format!("{n}{part}.{}", from.extension().and_then(|e| e.to_str()).unwrap_or("png")));
        // Nice to have. Without it, Steam shows the name.
        if fs::create_dir_all(&grid).and_then(|_| fs::copy(from, &to)).is_ok() && kind == "icon" { icon = to.to_string_lossy().into_owned(); }
    }
    let text = |s: &str| Val::Text(s.bytes().filter(|b| *b != 0).collect());
    games.push(vec![
        ("appid", Val::Int(n)), ("AppName", text(name)), ("Exe", quoted(exe)), ("StartDir", quoted(exe.parent().unwrap_or(exe))), ("icon", text(&icon)),
        ("ShortcutPath", text("")), ("LaunchOptions", text(&format!("--play {id}"))), ("IsHidden", Val::Int(0)), ("AllowDesktopConfig", Val::Int(1)), ("AllowOverlay", Val::Int(1)),
        ("OpenVR", Val::Int(0)), ("Devkit", Val::Int(0)), ("DevkitGameID", text("")), ("DevkitOverrideAppID", Val::Int(0)), ("LastPlayTime", Val::Int(0)),
        ("FlatpakAppID", text("")), ("tags", Val::Map(vec![])),
    ].into_iter().map(|(k, v)| (k.as_bytes().to_vec(), v)).collect());
    store(&file, &old, games)?;
    Ok(n)
}

pub fn apply_game(id: &str, name: &str, art: &std::collections::BTreeMap<String, String>) -> R<u32> {
    add_game(&config().ok_or("Can't find Steam. Start it and log in once, then try again.")?, &program()?, id, name, art)
}

/// Takes out our entry and our pictures. An entry or picture that you made yourself stays.
fn remove(config: &Path, exe: &Path) -> R<()> {
    let (file, old, mut games) = load(config)?;
    let mut ids = vec![ID];
    ids.extend(games.iter().filter(|g| starts(g, exe)).filter_map(id_of));
    games.retain(|g| id_of(g) != Some(ID));
    store(&file, &old, games)?;
    for id in ids {
        for (part, ext, data) in ART {
            let p = config.join("grid").join(format!("{id}{part}.{ext}"));
            if fs::read(&p).is_ok_and(|d| d == data) { let _ = fs::remove_file(p); }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- finding Steam

/// The settings folder of the account that used Steam last. Steam saves localconfig.vdf all the time.
fn account(steams: &[PathBuf]) -> Option<PathBuf> {
    steams.iter().flat_map(|s| fs::read_dir(s.join("userdata")).into_iter().flatten().flatten())
        .filter(|e| e.file_name().to_string_lossy().parse::<u32>().is_ok_and(|n| n > 0))
        .filter_map(|e| { let c = e.path().join("config"); Some((fs::metadata(c.join("localconfig.vdf")).ok()?.modified().ok()?, c)) })
        .max_by_key(|x| x.0).map(|x| x.1)
}

fn config() -> Option<PathBuf> {
    // Steam from Flatpak runs in a sealed box, and can't start programs outside of it.
    let steams: Vec<_> = crate::find::steam_folders().into_iter().filter(|p| !p.components().any(|c| c.as_os_str() == ".var")).collect();
    account(&steams)
}

/// Is there a Steam on this computer that someone has logged in to?
pub fn found() -> bool { config().is_some() }

/// The file that Steam should start.
pub fn program() -> R<PathBuf> {
    // An AppImage runs from a temporary folder, so we need the file itself.
    let exe = std::env::var_os("APPIMAGE").map(PathBuf::from).map_or_else(std::env::current_exe, Ok).map_err(|e| format!("Can't find OpenClient's own file: {e}"))?;
    if exe.components().any(|c| c.as_os_str() == "AppTranslocation") { return Err("Move OpenClient to your Applications folder first, and start it from there.".into()) }
    Ok(exe)
}

pub fn apply(on: bool) -> R<()> {
    let Some(config) = config() else {
        // Steam is gone, and our entry with it.
        return if on { Err("Can't find Steam. Start it and log in once, then try again.".into()) } else { Ok(()) };
    };
    if on { add(&config, &program()?) } else { remove(&config, &program()?) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game(id: u32, name: &str, exe: &str) -> Map {
        [("appid", Val::Int(id)), ("appname", Val::Text(name.into())), ("exe", Val::Text(exe.into())), ("tags", Val::Map(vec![(b"0".to_vec(), Val::Text(b"RPG".to_vec()))]))]
            .into_iter().map(|(k, v)| (k.as_bytes().to_vec(), v)).collect()
    }
    fn games(c: &Path) -> Vec<Map> { read(&fs::read(c.join("shortcuts.vdf")).unwrap()).unwrap() }
    fn here() -> tempfile::TempDir { tempfile::tempdir().unwrap() }
    const EXE: &str = "/apps/OpenClient";

    #[test]
    fn reads_and_writes_the_bytes_steam_uses() {
        let file = b"\0shortcuts\0\x000\0\x02appid\0\x01\x02\x03\x84\x01AppName\0Doom\0\0tags\0\x08\x08\x08\x08";
        let g = read(file).unwrap();
        assert_eq!(id_of(&g[0]), Some(0x84030201));
        assert_eq!(get(&g[0], "appname"), Some(&Val::Text(b"Doom".to_vec())));
        assert_eq!(write(g), file);
    }

    #[test]
    fn adds_itself_once_and_keeps_other_games() {
        let t = here();
        let other = game(0x9000_0001, "D\u{e9}j\u{e0} \u{ff}", "\"/x/y\"");
        let before = write(vec![other.clone()]);
        fs::write(t.path().join("shortcuts.vdf"), &before).unwrap();
        add(t.path(), Path::new(EXE)).unwrap();
        let once = fs::read(t.path().join("shortcuts.vdf")).unwrap();
        add(t.path(), Path::new(EXE)).unwrap();
        assert_eq!(fs::read(t.path().join("shortcuts.vdf")).unwrap(), once);
        let g = games(t.path());
        assert_eq!((g.len(), &g[0], id_of(&g[1])), (2, &other, Some(ID)));
        assert_eq!(get(&g[1], "Exe"), Some(&Val::Text(b"\"/apps/OpenClient\"".to_vec())));
        assert_eq!(fs::read(t.path().join("shortcuts.vdf.openclient-backup")).unwrap(), before);
        for (part, ext, data) in ART { assert_eq!(fs::read(t.path().join(format!("grid/{ID}{part}.{ext}"))).unwrap(), data); }

        remove(t.path(), Path::new(EXE)).unwrap();
        assert_eq!(fs::read(t.path().join("shortcuts.vdf")).unwrap(), before);
        assert_eq!(fs::read_dir(t.path().join("grid")).unwrap().count(), 0);
    }

    #[test]
    fn follows_openclient_and_keeps_your_changes() {
        let t = here();
        add(t.path(), Path::new(EXE)).unwrap();
        let mut g = games(t.path());
        set(&mut g[0], "AppName", Val::Text(b"My launcher".to_vec()));
        fs::write(t.path().join("shortcuts.vdf"), write(g)).unwrap();
        let mine = t.path().join(format!("grid/{ID}_hero.jpg"));
        fs::write(&mine, "my own picture").unwrap();

        add(t.path(), Path::new("/new/OpenClient")).unwrap();
        let g = games(t.path());
        assert_eq!(g.len(), 1);
        assert_eq!(get(&g[0], "AppName"), Some(&Val::Text(b"My launcher".to_vec())));
        assert_eq!(get(&g[0], "StartDir"), Some(&Val::Text(b"\"/new\"".to_vec())));
        remove(t.path(), Path::new("/new/OpenClient")).unwrap();
        assert_eq!(fs::read(&mine).unwrap(), b"my own picture");
    }

    #[test]
    fn an_entry_you_made_yourself_only_gets_pictures() {
        let t = here();
        let before = write(vec![game(0x9000_0002, "OC", "\"/apps/OpenClient\"")]);
        fs::write(t.path().join("shortcuts.vdf"), &before).unwrap();
        add(t.path(), Path::new(EXE)).unwrap();
        assert!(t.path().join(format!("grid/{}p.jpg", 0x9000_0002u32)).exists());
        remove(t.path(), Path::new(EXE)).unwrap();
        assert_eq!(fs::read(t.path().join("shortcuts.vdf")).unwrap(), before);
        assert_eq!(fs::read_dir(t.path().join("grid")).unwrap().count(), 0);
    }

    #[test]
    fn a_game_that_openclient_plays_is_not_openclient() {
        let t = here();
        let mut g = game(0x9000_0003, "Dolphin", "\"/apps/OpenClient\"");
        set(&mut g, "LaunchOptions", Val::Text(b"--play a--dolphin".to_vec()));
        fs::write(t.path().join("shortcuts.vdf"), write(vec![g.clone()])).unwrap();
        add(t.path(), Path::new(EXE)).unwrap();
        let now = games(t.path());
        assert_eq!((now.len(), &now[0], id_of(&now[1])), (2, &g, Some(ID)));
        assert!(!t.path().join(format!("grid/{}p.jpg", 0x9000_0003u32)).exists());
        remove(t.path(), Path::new(EXE)).unwrap();
        assert_eq!(games(t.path()), [g]);
    }

    #[test]
    fn adds_an_app_with_its_pictures() {
        let t = here();
        let other = game(0x9000_0001, "Other", "\"/x\"");
        fs::write(t.path().join("shortcuts.vdf"), write(vec![other.clone()])).unwrap();
        let cover = t.path().join("cover.webp");
        fs::write(&cover, "c").unwrap();
        let art = [("grid".to_string(), cover.to_string_lossy().into_owned()), ("hero".to_string(), "/nowhere.png".to_string())].into();
        let n = add_game(t.path(), Path::new(EXE), "a--b", "My Game", &art).unwrap();
        let g = games(t.path());
        assert_eq!((g.len(), &g[0], id_of(&g[1])), (2, &other, Some(n)));
        assert_eq!((get(&g[1], "AppName"), get(&g[1], "LaunchOptions")), (Some(&Val::Text(b"My Game".to_vec())), Some(&Val::Text(b"--play a--b".to_vec()))));
        assert!(n >= 0x8000_0000 && t.path().join(format!("grid/{n}p.webp")).exists());
        assert_eq!(number("a--b", &[]), n);
        assert_ne!(number("a--b", &g), n);
        // A file we don't understand stays as it is.
        fs::write(t.path().join("shortcuts.vdf"), "text").unwrap();
        assert!(add_game(t.path(), Path::new(EXE), "c", "C", &art).is_err());
    }

    #[test]
    fn leaves_a_file_it_does_not_understand_alone() {
        let good = write(vec![game(1, "a", "b")]);
        let extra = [&good[..], b"more"].concat();
        for bad in [&good[..good.len() - 1], &extra[..], b"\0shortcuts\0\x05what\0\x08\x08", b"text"] {
            let t = here();
            fs::write(t.path().join("shortcuts.vdf"), bad).unwrap();
            assert!(add(t.path(), Path::new(EXE)).is_err());
            assert!(remove(t.path(), Path::new(EXE)).is_err());
            assert_eq!(fs::read(t.path().join("shortcuts.vdf")).unwrap(), bad);
            assert!(!t.path().join("grid").exists());
        }
    }

    #[test]
    fn picks_the_account_that_used_steam_last() {
        let t = here();
        let make = |id: &str, age: u64| {
            let c = t.path().join("userdata").join(id).join("config");
            fs::create_dir_all(&c).unwrap();
            let f = fs::File::create(c.join("localconfig.vdf")).unwrap();
            f.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(age)).unwrap();
            c
        };
        make("111", 500);
        let want = make("222", 100);
        make("0", 1);
        make("anonymous", 1);
        assert_eq!(account(&[t.path().to_path_buf()]), Some(want));
        assert_eq!(account(&[]), None);
    }
}
