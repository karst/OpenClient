//! The only door between a module and the computer. A module asks, this file checks the
//! permission the user approved, and only then does the work. Unknown requests are refused.

use crate::model::{Module, ModuleDef, Shortcut, OS};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Digest;
use std::{fs, path::{Path, PathBuf}};

type R<T> = Result<T, String>;

/// "fs:instances_read" -> "instances"
fn fs_root(perm: &str) -> Option<&str> { perm.strip_prefix("fs:")?.strip_suffix("_read") }
/// "fs:instances_write" -> "instances"
fn fs_write(perm: &str) -> Option<&str> { perm.strip_prefix("fs:")?.strip_suffix("_write") }
/// "fs:instances_delete" -> "instances"
fn fs_delete(perm: &str) -> Option<&str> { perm.strip_prefix("fs:")?.strip_suffix("_delete") }
/// "net:api.example.com" -> "api.example.com"
fn net_host(perm: &str) -> Option<&str> {
    let h = perm.strip_prefix("net:")?;
    let ok = h.contains('.') && !h.starts_with('.') && !h.ends_with('.') && h.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || ".-".contains(c));
    // Only names: an address like 192.168.1.1 could be your router.
    (ok && h.chars().any(|c| c.is_ascii_alphabetic())).then_some(h)
}

pub fn check_permission_name(p: &str, def: &ModuleDef) -> R<()> {
    let ok = match p {
        "process:spawn" | "steamos:decky:status" | "library:shortcuts" | "backup:choose" | "games:backup" => true,
        "steamos:scripts" => !def.scripts.is_empty(),
        _ => net_host(p).is_some() || fs_root(p).or(fs_write(p)).or(fs_delete(p)).is_some_and(|r| def.paths.contains_key(r)),
    };
    if ok { Ok(()) } else { Err(format!("openclient-repo.json: permission \"{p}\" is unknown, or what it refers to isn't declared.")) }
}

pub fn home() -> Option<PathBuf> {
    std::env::var_os(if OS == "windows" { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// Where one app lives on this computer.
#[derive(Clone, Debug, Default)]
pub struct Place {
    pub app: PathBuf,
    /// None = the app uses its usual folders.
    pub data: Option<PathBuf>,
    /// Folders that you chose yourself.
    pub folders: std::collections::BTreeMap<String, String>,
    /// Other apps from the same side repo, by their id there. For "{of:id}", see below.
    pub others: std::collections::BTreeMap<String, Other>,
}
#[derive(Clone, Debug, Default)]
pub struct Other { pub data: Option<PathBuf>, pub folders: std::collections::BTreeMap<String, String> }

/// "{of:emulator}/saves" -> ("emulator", None, "saves"), and "{of:emulator:roms}" -> ("emulator", Some("roms"), "").
/// With this, two modules of one side repo can share files, like the saves of a game that both can play.
fn of_other(p: &str) -> Option<(&str, Option<&str>, &str)> {
    let (name, rest) = p.strip_prefix("{of:")?.split_once('}')?;
    let (id, folder) = match name.split_once(':') { Some((i, f)) => (i, Some(f)), None => (name, None) };
    Some((id, folder, rest.strip_prefix('/').unwrap_or(rest)))
}

/// The apps whose folders this module uses. `write`: only those where it may change something.
pub fn partners(def: &ModuleDef, write: bool) -> std::collections::BTreeSet<String> {
    def.paths.iter().filter(|(n, _)| !write || def.permissions.iter().any(|p| fs_write(p) == Some(n)))
        .flat_map(|(_, m)| m.get(OS).into_iter().flatten()).filter_map(|p| of_other(p)).map(|(id, ..)| id.to_string()).collect()
}

/// The title in Game.ini. Games made with RPG Maker call their save folder after it.
fn game_title(app: &Path) -> Option<String> {
    let b = std::fs::read(app.join("Game.ini")).ok()?;
    // Older games don't write it in UTF-8. Every byte is one letter then.
    let text = String::from_utf8(b).unwrap_or_else(|e| e.into_bytes().iter().map(|c| *c as char).collect());
    let t = text.trim_start_matches('\u{feff}').lines().filter_map(|l| l.split_once('=')).find(|(k, _)| k.trim().eq_ignore_ascii_case("title"))?.1.trim().to_string();
    (!t.is_empty() && !t.contains(['/', '\\', ':', '{', '%']) && !t.chars().all(|c| c == '.')).then_some(t)
}

/// "{data}", "~/x", "%APPDATA%/x", "{documents}/x" and "{app}/x" (this box's own installed folder) -> full path
/// "{proton}/x" is in the pretend user folder that Proton gives this game, and "{title}" is the title in its Game.ini.
pub fn expand(p: &str, at: &Place) -> Option<PathBuf> {
    if p.contains("{title}") { return expand(&p.replace("{title}", &game_title(&at.app)?), at) }
    if let Some(r) = p.strip_prefix("{proton}/") { return Some(at.app.parent()?.join("proton-prefix/pfx/drive_c/users/steamuser").join(r)) }
    if let Some(r) = p.strip_prefix("{app}/") { return Some(at.app.join(r)) }
    if let Some(n) = p.strip_prefix("{folder:").and_then(|p| p.strip_suffix('}')) { return at.folders.get(n).map(PathBuf::from) }
    if let Some((id, folder, rest)) = of_other(p) {
        let o = at.others.get(id)?;
        let root = match folder { Some(f) => PathBuf::from(o.folders.get(f)?), None => o.data.clone()? };
        // Never out of that folder.
        if rest.split(['/', '\\']).any(|x| x == "..") { return None }
        return Some(if rest.is_empty() { root } else { root.join(rest) });
    }
    if p == "{data}" { return at.data.clone() }
    if let Some(r) = p.strip_prefix("{data}/") { return Some(at.data.as_ref()?.join(r)) }
    if let Some(r) = p.strip_prefix("{documents}/") { return Some(dirs::document_dir().or_else(|| Some(home()?.join("Documents")))?.join(r)) }
    if let Some(r) = p.strip_prefix("~/") { return Some(home()?.join(r)) }
    if let Some((var, r)) = p.strip_prefix('%').and_then(|s| s.split_once("%/")) {
        return Some(PathBuf::from(std::env::var_os(var)?).join(r));
    }
    let p = PathBuf::from(p);
    p.is_absolute().then_some(p)
}

pub fn declared_paths(def: &ModuleDef, name: &str, at: &Place) -> Vec<PathBuf> {
    expand_all(def.paths.get(name).and_then(|m| m.get(OS)).map(Vec::as_slice).unwrap_or_default(), at)
}

/// If the app keeps its files in its own folder, then only that one counts, and not an old one elsewhere.
pub fn expand_all(list: &[String], at: &Place) -> Vec<PathBuf> {
    let own = at.data.is_some() && list.iter().any(|p| p.starts_with("{data}"));
    list.iter().filter(|p| !own || p.starts_with("{data}")).filter_map(|p| expand(p, at)).collect()
}

/// The folder behind a name: the first declared one that exists, or else the first one.
pub fn base(def: &ModuleDef, name: &str, at: &Place) -> Option<PathBuf> {
    let all = declared_paths(def, name, at);
    all.iter().find(|p| p.is_dir()).or(all.first()).cloned()
}

/// What the approval screen shows for each permission, in plain words.
pub fn explain(def: &ModuleDef, at: &Place) -> Vec<Value> {
    // One line for the internet, with all the sites below it.
    let hosts: Vec<&str> = def.permissions.iter().filter_map(|p| net_host(p)).collect();
    def.permissions.iter().filter(|p| net_host(p).is_none()).map(|p| {
        let (title, details) = match p.as_str() {
            "process:spawn" => ("Start this box's own app, with options it chooses".into(), vec![]),
            "games:backup" => ("Copy games to your backup folder, if you switch that on for a game".into(), vec![]),
            "library:shortcuts" => ("Add tiles to your main page".into(), vec![]),
            "backup:choose" => ("See what is backed up from this app, and switch it on or off".into(), vec![]),
            "steamos:decky:status" => ("Check whether Decky Loader is installed".into(), vec![]),
            "steamos:scripts" => ("Offer these scripts. You confirm each run separately".into(),
                def.scripts.iter().map(|s| format!("{}: {}", s.title, s.url)).collect()),
            _ => {
                let write = fs_write(p);
                let n = write.or(fs_root(p)).or(fs_delete(p)).unwrap_or(p);
                let mut d: Vec<String> = declared_paths(def, n, at).iter().map(|p| p.display().to_string()).collect();
                // Say so while you haven't chosen it yet, and also that it can change.
                let yours = def.paths.get(n).and_then(|m| m.get(OS)).is_some_and(|l| l.iter().any(|p| p.starts_with("{folder:")));
                if d.is_empty() { d.push(if yours { "The folder that you choose" } else { "Nothing on this system" }.into()) }
                (if fs_delete(p).is_some() { format!("Delete things in the \"{n}\" folder. OpenClient asks you every time") }
                    else if write.is_some() { format!("Add, change and rename files in the \"{n}\" folder") } else { format!("Read all files in the \"{n}\" folder") }, d)
            }
        };
        json!({ "id": p, "title": title, "details": details })
    }).chain((!hosts.is_empty()).then(|| json!({ "id": "net", "title": "Use the internet, but only these sites", "details": [hosts.join(", ")] })))
      .chain(def.secrets.values().map(|s| json!({ "id": s.title, "title": format!("Use your {}, if you fill one in", s.title), "details": [format!("Only for {}. The module itself can't read it", s.hosts.join(", "))] })))
      .chain((!def.download.args.is_empty()).then(|| json!({ "id": "download", "title": "Finish a download that you started, without showing its window", "details": [] })))
      .chain((!def.tools.is_empty()).then(|| json!({ "id": "tools", "title": "Use the helper programs of this app", "details": def.tools.values().map(|t| t.title.clone()).collect::<Vec<_>>() })))
      .chain((!def.sounds.is_empty()).then(|| json!({ "id": "sounds", "title": "Replace menu sounds", "details": [def.sounds.keys().cloned().collect::<Vec<_>>().join(", ")] }))).collect()
}

fn need(m: &Module, perm: &str) -> R<()> {
    if m.enabled && m.def.permissions.iter().any(|p| p == perm) { Ok(()) } else { Err(format!("Permission \"{perm}\" was not granted.")) }
}

fn arg<'a>(p: &'a Value, k: &str) -> R<&'a str> {
    p.get(k).and_then(Value::as_str).ok_or_else(|| format!("\"{k}\" is missing."))
}

#[derive(Debug, Clone, PartialEq)]
pub enum Body { Json(Value), Form(Vec<(String, String)>) }

/// Requests that need more than reading (starting apps, fetching scripts) go back to lib.rs.
#[derive(Debug, PartialEq)]
pub enum Reply {
    Value(Value), Spawn(Vec<String>), StopLeft, Script(usize),
    Fetch(String, /** Sent along with the question. */ Option<Body>), OpenUrl(String), Files, Download(Download), Import(Import), Remove { root: String, paths: Vec<String> },
    Info, Secrets, BackupItems, /** Get the newest saves of this app, and of the ones it shares a folder with. */ BackupNewest, BackupChoose { item: String, on: bool }, OpenFolder(PathBuf), ImageUrl(String),
    /// Songs to play.
    Play(crate::music::Album),
    StopMusic,
    /// Songs that you pick, converted to .ogg.
    Audio { root: String, path: String, again: bool },
    PickFolder { name: String, title: String, /** Where the window opens, if that folder exists. */ start: String },
    /// From, to, and a short name for the place of what it replaces. None = don't keep that.
    Copy { from: PathBuf, to: PathBuf, keep: Option<String>, title: String, /** Give the copy the date of now. */ fresh: bool }, Tool { name: String, args: Vec<String> }, Games, Game { how: String, path: String, pack: Option<Pack> },
    /// None = take the tile away again
    Pin { id: String, shortcut: Option<Shortcut> }, Pins,
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct Download {
    pub url: String,
    pub root: String,
    /// The new file, or with `unpack` the folder to put files in.
    pub path: String,
    pub sha256: Option<String>,
    pub sha512: Option<String>,
    pub sha1: Option<String>,
    /// Take a whole folder out of a zip: the one that holds this file, like "level.dat".
    pub folder_with: Option<String>,
    /// An older version of the same thing, which goes away once the new one is safely here.
    pub replaces: Option<String>,
    /// File types to take out of a zip, like ["park", "sv6"].
    pub unpack: Option<Vec<String>>,
    /// The same, but each file type goes to its own folder: { "dat": "objects", "sc6": "scenarios" }.
    pub roots: Option<std::collections::BTreeMap<String, String>>,
    #[serde(default, rename = "ref")]
    pub reference: Value,
}

/// A small file that only works together with others, like a list of patches for a game. They're copied as one.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Pack {
    /// What to put in the small file on the other computer. "{name}" stands for a folder there, see `fill_text`.
    pub text: String,
    pub with: Vec<Piece>,
    /// Files and folders in `with` to leave out, like saves: those have their own backup.
    #[serde(default)]
    pub without: Vec<Piece>,
}

/// A file, or a folder with everything in it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Piece { pub root: String, pub path: String }

#[derive(Debug, PartialEq, Deserialize)]
pub struct Import {
    pub root: String, pub path: String, pub types: Vec<String>, pub folder_with: Option<String>,
    /// Only needed for a moment: stays out of the backup, and the module may remove it.
    #[serde(default)]
    pub temporary: bool,
}

/// May this module use this address? Also asked again for every redirect.
pub fn allowed_url(m: &Module, url: &str) -> R<reqwest::Url> {
    let u = reqwest::Url::parse(url).map_err(|_| "That isn't a web address.".to_string())?;
    let host = u.host_str().unwrap_or("");
    let ok = m.enabled && u.scheme() == "https" && u.port().is_none() && u.username().is_empty() && m.def.permissions.iter().any(|p| net_host(p) == Some(host));
    if ok { Ok(u) } else { Err(format!("This module may not use {host}.")) }
}

/// Things that your computer would run when you open them. Modules never get to add those.
const PROGRAMS: [&str; 18] = ["exe", "dll", "com", "scr", "msi", "bat", "cmd", "ps1", "vbs", "lnk", "url", "hta", "sh", "desktop", "so", "dylib", "appimage", "app"];

pub fn is_program(path: &str) -> bool {
    let ext = path.rsplit('/').next().and_then(|f| f.rsplit_once('.')).map(|x| x.1.to_lowercase()).unwrap_or_default();
    PROGRAMS.contains(&ext.as_str())
}

/// Checks where a module wants to write, and returns the full path.
pub fn target(m: &Module, at: &Place, root: &str, path: &str) -> R<PathBuf> {
    need(m, &format!("fs:{root}_write"))?;
    let base = base(&m.def, root, at).ok_or("That folder doesn't exist on this system.")?;
    if !crate::sync::safe(path) { return Err("That path is outside the allowed folder.".into()) }
    // Windows drops dots and spaces at the end, so "a.exe." would become a program after all.
    if path.split('/').any(|p| p.ends_with(['.', ' '])) { return Err("Names can't end with a dot or a space.".into()) }
    if is_program(path) { return Err("Modules can't add programs.".into()) }
    let full = base.join(path);
    if crate::sync::escapes(&base, &full) { return Err("That path is outside the allowed folder.".into()) }
    Ok(full)
}

/// Checks something that a module wants to delete. Only called after the user said yes.
pub fn deletable(m: &Module, at: &Place, root: &str, path: &str) -> R<PathBuf> {
    need(m, &format!("fs:{root}_delete"))?;
    let base = base(&m.def, root, at).ok_or("That folder doesn't exist on this system.")?;
    let full = base.join(path);
    if !crate::sync::safe(path) || crate::sync::escapes(&base, &full) { return Err("That path is outside the allowed folder.".into()) }
    if !full.exists() { return Err(format!("{path} doesn't exist anymore.")) }
    Ok(full)
}

/// Puts full paths in a text, for files of the app itself that need them. "{roms}/a.iso" becomes "D:/Games/a.iso".
/// Only between quotes, as in .json. Forward slashes work everywhere, also on Windows.
pub fn fill_text(m: &Module, at: &Place, text: &str) -> String {
    let mut text = text.to_string();
    for name in m.def.paths.keys().filter(|n| need(m, &format!("fs:{n}_read")).is_ok()) {
        let Some(b) = base(&m.def, name, at) else { continue };
        let b = b.to_string_lossy();
        let b = if OS == "windows" { b.replace('\\', "/") } else { b.into_owned() };
        text = text.replace(&format!("\"{{{name}}}"), json!(b.trim_end_matches('/')).to_string().trim_end_matches('"'));
    }
    text
}

/// The files in these pieces: root, path in it, full path and size.
pub fn pieces(m: &Module, at: &Place, with: &[Piece], without: &[Piece]) -> R<Vec<(String, String, PathBuf, u64)>> {
    fn walk(root: &str, base: &Path, rel: &str, depth: u32, skip: &dyn Fn(&str) -> bool, out: &mut Vec<(String, String, PathBuf, u64)>) -> R<()> {
        let p = base.join(rel);
        let Ok(meta) = fs::symlink_metadata(&p) else { return Ok(()) };
        if meta.is_symlink() || skip(rel) || depth > 16 { return Ok(()) }
        if out.len() >= 50_000 { return Err("That's too many files for one copy.".into()) }
        if meta.is_file() { out.push((root.into(), rel.into(), p, meta.len())); return Ok(()) }
        let mut names: Vec<_> = fs::read_dir(&p).map_err(|e| e.to_string())?.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        for n in names { let rel = format!("{rel}/{n}"); if crate::sync::safe(&rel) { walk(root, base, &rel, depth + 1, skip, out)?; } }
        Ok(())
    }
    let mut out = vec![];
    for w in with {
        if !crate::sync::safe(&w.path) { return Err("That path is outside the allowed folder.".into()) }
        readable(m, at, &json!({ "root": w.root, "path": w.path }))?;
        let base = base(&m.def, &w.root, at).ok_or("That folder doesn't exist.")?;
        let skip = |rel: &str| without.iter().any(|x| x.root == w.root && rel.to_lowercase() == x.path.to_lowercase()) || is_program(rel);
        walk(&w.root, &base, &w.path, 0, &skip, &mut out)?;
    }
    out.sort();
    out.dedup();
    Ok(out)
}

/// An existing file or folder that the module may read.
fn readable(m: &Module, at: &Place, params: &Value) -> R<PathBuf> {
    let root = arg(params, "root")?;
    need(m, &format!("fs:{root}_read"))?;
    let base = declared_paths(&m.def, root, at).into_iter().find(|p| p.is_dir()).ok_or("That folder doesn't exist.")?;
    crate::runner::inside(&base, params.get("path").and_then(Value::as_str).unwrap_or(""))
}

fn small(p: &Path, max: u64) -> R<Vec<u8>> {
    if fs::metadata(p).map_err(|e| e.to_string())?.len() > max { return Err("That file is too large.".into()) }
    fs::read(p).map_err(|e| e.to_string())
}

/// MurmurHash2 (public domain, by Austin Appleby) with seed 1, over everything except tabs, line ends and spaces.
/// Some mod sites know their files by this number.
fn murmur2(data: &[u8]) -> u32 {
    const M: u32 = 0x5bd1_e995;
    let d: Vec<u8> = data.iter().copied().filter(|b| !matches!(b, 9 | 10 | 13 | 32)).collect();
    let mut h = 1 ^ d.len() as u32;
    let four = d.chunks_exact(4);
    let rest = four.remainder();
    for c in four {
        let mut k = u32::from_le_bytes(c.try_into().unwrap()).wrapping_mul(M);
        k = (k ^ (k >> 24)).wrapping_mul(M);
        h = h.wrapping_mul(M) ^ k;
    }
    if !rest.is_empty() {
        for (i, b) in rest.iter().enumerate() { h ^= (*b as u32) << (8 * i); }
        h = h.wrapping_mul(M);
    }
    h = (h ^ (h >> 13)).wrapping_mul(M);
    h ^ (h >> 15)
}

/// Turns a picture into text that an <img> understands. Anything else is refused.
pub fn data_url(d: &[u8]) -> R<Value> {
    let kind = match d {
        [0x89, b'P', b'N', b'G', ..] => "png",
        [0xff, 0xd8, ..] => "jpeg",
        [b'G', b'I', b'F', ..] => "gif",
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "webp",
        _ => return Err("That isn't a picture.".into()),
    };
    Ok(json!(format!("data:image/{kind};base64,{}", STANDARD.encode(d))))
}

/// "{saves}/a.park" becomes the full path, which the module itself never gets to see.
pub fn fill_args(m: &Module, at: &Place, args: &mut [String]) {
    for name in m.def.paths.keys().filter(|n| need(m, &format!("fs:{n}_read")).is_ok()) {
        if let Some(b) = base(&m.def, name, at) { for a in args.iter_mut() { *a = a.replace(&format!("{{{name}}}"), &b.to_string_lossy()); } }
    }
}

pub fn handle(m: &Module, at: &Place, method: &str, params: &Value) -> R<Reply> {
    if !m.enabled { return Err("This module is turned off.".into()) }
    let value = match method {
        "settings.get" => m.settings.clone(),
        "system.info" => return Ok(Reply::Info),
        "secrets.list" => return Ok(Reply::Secrets),
        "backup.newest" => return Ok(Reply::BackupNewest),
        "backup.items" => { need(m, "backup:choose")?; return Ok(Reply::BackupItems) }
        "backup.choose" => {
            need(m, "backup:choose")?;
            return Ok(Reply::BackupChoose { item: arg(params, "item")?.into(), on: params["on"].as_bool().ok_or("\"on\" is missing.")? });
        }
        "image.get" => match params.get("url").and_then(Value::as_str) {
            Some(u) => { allowed_url(m, u)?; return Ok(Reply::ImageUrl(u.into())) }
            None => data_url(&small(&readable(m, at, params)?, 15 << 20)?)?,
        },
        "ui.openFolder" => {
            let p = readable(m, at, params)?;
            // Only folders: "opening" a file could run it.
            return Ok(Reply::OpenFolder(if p.is_dir() { p } else { p.parent().ok_or("Strange path.")?.into() }));
        }
        "fs.readBytes" => match params.get("length").and_then(Value::as_u64) {
            // Just a part, like the first bytes of a file of several GB.
            Some(n) => {
                use std::io::{Read, Seek, SeekFrom};
                let mut f = fs::File::open(readable(m, at, params)?).map_err(|e| e.to_string())?;
                f.seek(SeekFrom::Start(params.get("offset").and_then(Value::as_u64).unwrap_or(0))).map_err(|e| e.to_string())?;
                let mut d = vec![];
                f.take(n.min(5 << 20)).read_to_end(&mut d).map_err(|e| e.to_string())?;
                json!(STANDARD.encode(d))
            }
            None => json!(STANDARD.encode(small(&readable(m, at, params)?, 5 << 20)?)),
        },
        // Sites can look up a file by its fingerprint, without the file itself leaving this computer.
        "fs.hash" => {
            let data = small(&readable(m, at, params)?, 500 << 20)?;
            let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
            json!({ "sha1": hex(&sha1::Sha1::digest(&data)), "sha512": hex(&sha2::Sha512::digest(&data)), "murmur2": murmur2(&data) })
        }
        "fs.writeText" | "fs.writeBytes" => {
            let p = target(m, at, arg(params, "root")?, arg(params, "path")?)?;
            let data = if method == "fs.writeText" { let t = arg(params, "text")?; if params["fill"] == true { fill_text(m, at, t).into_bytes() } else { t.as_bytes().to_vec() } } else { STANDARD.decode(arg(params, "data")?).map_err(|_| "\"data\" must be base64.")? };
            if data.len() > 5 << 20 { return Err("That's too much for one file.".into()) }
            crate::modnet::write(&p, &data)?;
            json!(true)
        }
        // One zip from pieces, like the .parkobj files of OpenRCT2.
        "fs.pack" => {
            let to = target(m, at, arg(params, "root")?, arg(params, "path")?)?;
            let list = params["files"].as_array().ok_or("\"files\" must be a list.")?;
            if list.is_empty() || list.len() > 500 { return Err("That's not a good number of files for one pack.".into()) }
            let (mut files, mut room) = (vec![], 300usize << 20);
            for f in list {
                let name = arg(f, "name")?;
                if !crate::sync::safe(name) || is_program(name) { return Err("That name isn't allowed in a pack.".into()) }
                let data = if let Some(t) = f["text"].as_str() { t.as_bytes().to_vec() }
                    else if let Some(d) = f["data"].as_str() { STANDARD.decode(d).map_err(|_| "\"data\" must be base64.")? }
                    else { small(&readable(m, at, f)?, room as u64)? };
                room = room.checked_sub(data.len()).ok_or("That's too much for one pack.")?;
                files.push((name.to_string(), data));
            }
            crate::audio::pack(files, &to)?;
            json!(true)
        }
        // A text in a zip, without unpacking the rest.
        "fs.readInside" => {
            use std::io::Read;
            let f = fs::File::open(readable(m, at, params)?).map_err(|e| e.to_string())?;
            let mut zip = zip::ZipArchive::new(f).map_err(|_| "That isn't a zip.")?;
            let f = zip.by_name(arg(params, "name")?).map_err(|_| "That isn't in there.")?;
            let mut d = vec![];
            // A picture comes back as base64, a text as it is.
            let (bytes, most) = if params["bytes"] == true { (true, 5 << 20) } else { (false, 1_000_000) };
            f.take(most + 1).read_to_end(&mut d).map_err(|e| e.to_string())?;
            if d.len() as u64 > most { return Err("That file is too large.".into()) }
            if bytes { json!(STANDARD.encode(d)) } else { json!(String::from_utf8_lossy(&d)) }
        }
        // A piece of something packed inside a file, like the screenshot in a saved park. We stop unpacking after that piece.
        "fs.readPacked" => {
            use std::io::{Read, Seek, SeekFrom};
            let n = |k: &str| params.get(k).and_then(Value::as_u64).unwrap_or(0);
            let (skip, length) = (n("at"), n("length"));
            if skip > 1 << 30 || length > 5 << 20 { return Err("That's too much to unpack.".into()) }
            let mut f = fs::File::open(readable(m, at, params)?).map_err(|e| e.to_string())?;
            f.seek(SeekFrom::Start(n("from"))).map_err(|e| e.to_string())?;
            let mut r: Box<dyn Read> = match arg(params, "how")? {
                "gzip" => Box::new(flate2::read::GzDecoder::new(std::io::BufReader::new(f))),
                "zstd" => Box::new(zstd::stream::read::Decoder::new(f).map_err(|e| e.to_string())?),
                _ => return Err("\"how\" must be gzip or zstd.".into()),
            };
            let bad = |_| "This file is damaged.".to_string();
            std::io::copy(&mut r.by_ref().take(skip), &mut std::io::sink()).map_err(bad)?;
            let mut d = vec![];
            r.take(length).read_to_end(&mut d).map_err(bad)?;
            json!(STANDARD.encode(d))
        }
        // Songs from one file: `songs` are in a zip, like the .parkobj files of OpenRCT2. Without them it's the file itself.
        "sound.play" => {
            let file = readable(m, at, params)?;
            let t = |v: &Value, k: &str| v[k].as_str().unwrap_or("").chars().take(200).collect::<String>();
            let name = t(params, "name"); // how it was before there was a player
            let mut songs: Vec<_> = params["songs"].as_array().map(|l| l.iter().take(100).filter_map(|s| Some(crate::music::Song { file: file.clone(), name: Some(s["name"].as_str()?.into()), title: t(s, "title"), by: t(s, "by") })).collect()).unwrap_or_default();
            if songs.is_empty() { songs.push(crate::music::Song { name: (!name.is_empty()).then_some(name), title: file.file_stem().unwrap_or_default().to_string_lossy().into_owned(), by: String::new(), file }); }
            let first = songs[0].title.clone();
            return Ok(Reply::Play(crate::music::Album { item: t(params, "item"), title: Some(t(params, "title")).filter(|x| !x.is_empty()).unwrap_or(first), at: params["at"].as_u64().unwrap_or(0) as usize, songs }));
        }
        "sound.stop" => return Ok(Reply::StopMusic),
        "audio.import" => {
            let (root, path) = (arg(params, "root")?, arg(params, "path")?);
            target(m, at, root, path)?;
            return Ok(Reply::Audio { root: root.into(), path: path.into(), again: params["again"] == true });
        }
        "fs.list" | "fs.readText" => {
            let root = arg(params, "root")?;
            need(m, &format!("fs:{root}_read"))?;
            let path = params.get("path").and_then(Value::as_str).unwrap_or("");
            // Use the first declared folder that exists (e.g. normal install, then Flatpak).
            let base = declared_paths(&m.def, root, at).into_iter().find(|p| p.is_dir());
            let Some(base) = base else {
                return if method == "fs.list" { Ok(Reply::Value(Value::Null)) } else { Err("That folder doesn't exist.".into()) };
            };
            let p = crate::runner::inside(&base, path)?;
            if method == "fs.list" {
                let mut v: Vec<(String, bool, u64, u64)> = fs::read_dir(p).map_err(|e| e.to_string())?.flatten().map(|e| {
                    let m = e.path().metadata().ok();
                    let time = m.as_ref().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
                    (e.file_name().to_string_lossy().into_owned(), m.as_ref().is_some_and(|m| m.is_dir()), m.as_ref().map_or(0, |m| m.len()), time)
                }).take(2000).collect();
                v.sort();
                json!(v.into_iter().map(|(name, dir, size, time)| json!({ "name": name, "dir": dir, "size": size, "time": time })).collect::<Vec<_>>())
            } else if let Some(tail) = params.get("tail").and_then(Value::as_u64) {
                // Only the end, for logs that can be huge.
                use std::io::{Read, Seek, SeekFrom};
                let mut f = fs::File::open(&p).map_err(|e| e.to_string())?;
                let len = f.metadata().map_err(|e| e.to_string())?.len();
                f.seek(SeekFrom::Start(len.saturating_sub(tail.min(1_000_000)))).map_err(|e| e.to_string())?;
                let mut d = vec![];
                f.take(1_000_000).read_to_end(&mut d).map_err(|e| e.to_string())?;
                json!(String::from_utf8_lossy(&d))
            } else { json!(String::from_utf8_lossy(&small(&p, 1_000_000)?)) }
        }
        "process.launch" => {
            need(m, "process:spawn")?;
            let args = params.get("args").cloned().unwrap_or(json!([]));
            let mut args: Vec<String> = serde_json::from_value(args).map_err(|_| "\"args\" must be a list of texts.")?;
            fill_args(m, at, &mut args);
            return Ok(Reply::Spawn(args));
        }
        "process.tool" => {
            // No permission with a name of its own: older versions refuse a whole side repo when they see one they don't know.
            let name = arg(params, "tool")?;
            if !m.def.tools.contains_key(name) { return Err("That helper wasn't declared.".into()) }
            let mut args: Vec<String> = serde_json::from_value(params.get("args").cloned().unwrap_or(json!([]))).map_err(|_| "\"args\" must be a list of texts.")?;
            fill_args(m, at, &mut args);
            return Ok(Reply::Tool { name: name.into(), args });
        }
        "process.stopLeft" => { need(m, "process:spawn")?; return Ok(Reply::StopLeft) }
        "steamos.deckyStatus" => {
            need(m, "steamos:decky:status")?;
            let dir = home().map(|h| h.join("homebrew"));
            let loader = dir.as_ref().map(|d| d.join("services/PluginLoader")).is_some_and(|p| p.exists());
            let version = dir.and_then(|d| fs::read_to_string(d.join("services/.loader.version")).ok()).map(|s| s.trim().to_string());
            json!({ "supported": OS == "linux", "installed": loader, "version": version })
        }
        "steamos.offerScript" => {
            need(m, "steamos:scripts")?;
            let id = arg(params, "id")?;
            let i = m.def.scripts.iter().position(|s| s.id == id).ok_or("That script wasn't declared.")?;
            return Ok(Reply::Script(i));
        }
        "fs.rename" => {
            let (root, from, to) = (arg(params, "root")?, arg(params, "from")?, arg(params, "to")?);
            let (from, to) = (target(m, at, root, from)?, target(m, at, root, to)?);
            if !from.exists() { return Err("That file doesn't exist.".into()) }
            if to.exists() { return Err("There is already a file with that name.".into()) }
            if to.starts_with(&from) { return Err("A folder can't go inside itself.".into()) }
            fs::rename(from, to).map_err(|e| format!("Can't rename it: {e}"))?;
            json!(true)
        }
        // From one folder of this module to another, like a save from another app. See swap.rs.
        "fs.copy" => {
            let to = &params["to"];
            let (root, path) = (arg(to, "root")?, arg(to, "path")?);
            let (from, to) = (readable(m, at, params)?, target(m, at, root, path)?);
            return Ok(Reply::Copy { from, to, keep: (params["keep"] != false).then(|| format!("{root}/{path}")), title: params["title"].as_str().unwrap_or("").chars().take(80).collect(), fresh: params["fresh"] == true });
        }
        "fs.remove" => {
            let root = arg(params, "root")?;
            let paths: Vec<String> = match params.get("paths") {
                Some(p) => serde_json::from_value(p.clone()).map_err(|_| "\"paths\" must be a list of texts.")?,
                None => vec![arg(params, "path")?.into()],
            };
            for p in &paths { target(m, at, root, p)?; }
            return Ok(Reply::Remove { root: root.into(), paths });
        }
        "fs.download" => {
            let d: Download = serde_json::from_value(params.clone()).map_err(|e| format!("fs.download: {e}"))?;
            allowed_url(m, &d.url)?;
            target(m, at, &d.root, &d.path)?;
            for r in d.roots.iter().flat_map(|r| r.values()) { target(m, at, r, &d.path)?; }
            if let Some(old) = &d.replaces { need(m, &format!("fs:{}_delete", d.root))?; target(m, at, &d.root, old)?; }
            return Ok(Reply::Download(d));
        }
        "fs.import" => {
            let i: Import = serde_json::from_value(params.clone()).map_err(|e| format!("fs.import: {e}"))?;
            target(m, at, &i.root, &i.path)?;
            return Ok(Reply::Import(i));
        }
        "library.pin" | "library.unpin" => {
            need(m, "library:shortcuts")?;
            let id = arg(params, "id")?.to_string();
            if method == "library.unpin" { return Ok(Reply::Pin { id, shortcut: None }) }
            need(m, "process:spawn")?;
            let args = serde_json::from_value(params.get("args").cloned().unwrap_or(json!([]))).map_err(|_| "\"args\" must be a list of texts.")?;
            let short = |k: &str| params.get(k).and_then(Value::as_str).unwrap_or("").chars().take(100).collect::<String>();
            let title = short("title");
            if title.is_empty() { return Err("\"title\" is missing.".into()) }
            return Ok(Reply::Pin { id: id.clone(), shortcut: Some(Shortcut { parent: String::new(), key: id, title, subtitle: short("subtitle"), collection: short("collection"), args, artwork: short("artwork") }) });
        }
        // The user picks the folder, so a module can't choose one for them.
        "ui.pickFolder" => {
            let name = arg(params, "name")?;
            need(m, &format!("fs:{name}_read"))?;
            if !m.def.paths.get(name).and_then(|p| p.get(OS)).is_some_and(|l| l.contains(&format!("{{folder:{name}}}"))) { return Err("That folder can't be chosen.".into()) }
            return Ok(Reply::PickFolder { name: name.into(), title: arg(params, "title").unwrap_or("Choose a folder").chars().take(100).collect(), start: arg(params, "start").unwrap_or("").into() });
        }
        "games.list" => { need(m, "games:backup")?; return Ok(Reply::Games) }
        "games.save" | "games.forget" | "games.get" => { need(m, "games:backup")?;
            let pack = params.get("pack").filter(|p| !p.is_null()).map(|p| serde_json::from_value(p.clone()).map_err(|e| format!("games.save: {e}"))).transpose()?;
            return Ok(Reply::Game { how: method[6..].into(), path: arg(params, "path")?.into(), pack });
        }
        "fs.size" => {
            let with: Vec<Piece> = serde_json::from_value(params["with"].clone()).map_err(|e| format!("fs.size: {e}"))?;
            let without: Vec<Piece> = serde_json::from_value(params.get("without").cloned().unwrap_or(json!([]))).map_err(|e| format!("fs.size: {e}"))?;
            let all = pieces(m, at, &with, &without)?;
            json!({ "files": all.len(), "size": all.iter().map(|x| x.3).sum::<u64>() })
        }
        "library.pins" => { need(m, "library:shortcuts")?; return Ok(Reply::Pins) }
        "files.list" => return Ok(Reply::Files),
        "net.fetch" => { let u = arg(params, "url")?; allowed_url(m, u)?; return Ok(Reply::Fetch(u.into(), body(params)?)) }
        "ui.openUrl" => { let u = arg(params, "url")?; return Ok(Reply::OpenUrl(allowed_url(m, u)?.into())) }
        _ => return Err(format!("Unknown request \"{method}\".")),
    };
    Ok(Reply::Value(value))
}

/// What goes along with `net.fetch`: JSON, or filled-in fields like those of a form on a website.
fn body(params: &Value) -> R<Option<Body>> {
    if let Some(f) = params.get("form").filter(|f| !f.is_null()) {
        let fields = f.as_object().ok_or("\"form\" must be an object with texts.")?.iter()
            .map(|(k, v)| Ok((k.clone(), v.as_str().ok_or("\"form\" must be an object with texts.")?.to_string()))).collect::<R<Vec<_>>>()?;
        return Ok(Some(Body::Form(fields)));
    }
    Ok(params.get("json").filter(|j| !j.is_null()).cloned().map(Body::Json))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn asks_a_site_with_json_or_with_a_form() {
        let m = module("/x", &["net:a.example"]);
        let ask = |extra: Value| { let mut p = json!({ "url": "https://a.example/x" }); p.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone()); handle(&m, &root(), "net.fetch", &p) };
        let is = |b: Option<Body>| Reply::Fetch("https://a.example/x".into(), b);
        assert_eq!(ask(json!({})).unwrap(), is(None));
        assert_eq!(ask(json!({ "json": { "a": 1 } })).unwrap(), is(Some(Body::Json(json!({ "a": 1 })))));
        assert_eq!(ask(json!({ "form": { "version": "1.21" } })).unwrap(), is(Some(Body::Form(vec![("version".into(), "1.21".into())]))));
        assert!(ask(json!({ "form": { "n": 1 } })).is_err() && ask(json!({ "form": "x" })).is_err());
        assert!(handle(&m, &root(), "net.fetch", &json!({ "url": "https://b.example/", "form": {} })).is_err(), "only sites it may use");
    }

    fn root() -> Place { Place { app: "/".into(), data: None, ..Default::default() } }

    fn module(dir: &str, perms: &[&str]) -> Module {
        let mut m = Module { enabled: true, ..Default::default() };
        m.def.permissions = perms.iter().map(|s| s.to_string()).collect();
        m.def.paths.entry("data".into()).or_default().insert(OS.into(), vec!["/does/not/exist".into(), dir.into()]);
        m
    }

    #[test]
    fn moves_a_whole_folder_but_never_over_another_one() {
        let t = tempfile::tempdir().unwrap();
        let mut m = module(t.path().to_str().unwrap(), &["fs:data_read", "fs:data_write"]);
        m.def.paths.get_mut("data").unwrap().insert(OS.into(), vec![t.path().to_string_lossy().into_owned()]);
        fs::create_dir_all(t.path().join("old/deep/game")).unwrap(); fs::write(t.path().join("old/deep/game/main"), "x").unwrap(); fs::create_dir_all(t.path().join("taken")).unwrap();
        let go = |from: &str, to: &str| handle(&m, &root(), "fs.rename", &json!({ "root": "data", "from": from, "to": to }));
        assert!(go("old/deep/game", "game").is_ok());
        assert!(t.path().join("game/main").is_file() && !t.path().join("old/deep/game").exists());
        assert!(go("game", "taken").is_err() && go("game", "game/inside").is_err() && go("game", "../out").is_err() && go("gone", "x").is_err());
    }

    #[test]
    fn a_module_can_use_the_folder_of_another_one() {
        let at = Place { others: [("emu".to_string(), Other { data: Some("/apps/emu/data".into()), folders: [("roms".to_string(), "/games".to_string())].into() })].into(), ..Default::default() };
        let is = |p: &str| expand(p, &at).map(|x| x.to_string_lossy().replace('\\', "/"));
        assert_eq!(is("{of:emu}").as_deref(), Some("/apps/emu/data"));
        assert_eq!(is("{of:emu}/saves/one").as_deref(), Some("/apps/emu/data/saves/one"));
        assert_eq!(is("{of:emu:roms}").as_deref(), Some("/games"));
        assert_eq!(is("{of:emu:other}"), None, "not chosen");
        assert_eq!(is("{of:who}/x"), None, "not there");
        assert_eq!(is("{of:emu}/../../secret"), None, "never out of that folder");
        let def = ModuleDef { permissions: vec!["fs:shared_read".into(), "fs:shared_write".into(), "fs:look_read".into()],
            paths: [("shared", "{of:emu}/saves"), ("look", "{of:other}")].into_iter().map(|(n, p)| (n.to_string(), [(OS.to_string(), vec![p.to_string()])].into())).collect(), ..Default::default() };
        assert_eq!(partners(&def, false).len(), 2);
        assert_eq!(partners(&def, true).into_iter().collect::<Vec<_>>(), ["emu"], "only where it may write");
    }

    #[test]
    fn fingerprints_match_those_of_other_programs() {
        // The outcomes of two other implementations.
        assert_eq!((murmur2(b"abc"), murmur2(b"hello world\n")), (1621425345, 2824650221));
    }
    #[test]
    fn reads_only_what_was_approved() {
        let t = tempfile::tempdir().unwrap();
        fs::create_dir(t.path().join("d")).unwrap();
        fs::write(t.path().join("d/a.cfg"), "name=A").unwrap();
        fs::write(t.path().join("secret"), "s").unwrap();
        let dir = t.path().join("d");
        let dir = dir.to_str().unwrap();
        let read = |m: &Module, p: &str| handle(m, &root(), "fs.readText", &json!({ "root": "data", "path": p }));
        let ok = module(dir, &["fs:data_read"]);
        assert_eq!(read(&ok, "a.cfg").unwrap(), Reply::Value(json!("name=A")));
        assert!(read(&ok, "../secret").is_err());
        assert!(read(&module(dir, &["process:spawn"]), "a.cfg").is_err());
        assert!(read(&Module { enabled: false, ..ok.clone() }, "a.cfg").is_err());
    }

    #[test]
    fn refuses_everything_else() {
        let m = module("/tmp", &["fs:data_read"]);
        for method in ["process.launch", "steamos.deckyStatus", "steamos.offerScript", "shell.exec"] {
            assert!(handle(&m, &root(), method, &json!({ "id": "x" })).is_err(), "{method}");
        }
        let m = module("/tmp", &["process:spawn"]);
        assert_eq!(handle(&m, &root(), "process.launch", &json!({ "args": ["--launch", "a b"] })).unwrap(), Reply::Spawn(vec!["--launch".into(), "a b".into()]));
    }

    #[test]
    fn internet_only_to_approved_hosts() {
        let m = module("/tmp", &["net:api.example.com"]);
        assert!(allowed_url(&m, "https://api.example.com/x?y=1").is_ok());
        for bad in ["http://api.example.com/", "https://example.com/", "https://api.example.com.evil.org/", "https://api.example.com@evil.org/", "https://api.example.com:8443/", "file:///etc/passwd", "x"] {
            assert!(allowed_url(&m, bad).is_err(), "{bad}");
        }
        for bad in ["net:localhost", "net:192.168.1.1", "net:*.com", "net:"] { assert!(check_permission_name(bad, &m.def).is_err(), "{bad}"); }
    }

    #[test]
    fn writes_stay_inside_and_are_never_programs() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().join("d");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("a.jar"), "x").unwrap();
        fs::write(dir.join("b.jar"), "y").unwrap();
        std::os::unix::fs::symlink(t.path(), dir.join("out")).unwrap();
        let m = module(dir.to_str().unwrap(), &["fs:data_read", "fs:data_write"]);
        for bad in ["../x.txt", "/etc/x", "out/x.txt", "a.exe", "x/run.SH", "a.exe.", "c:x"] { assert!(target(&m, &root(), "data", bad).is_err(), "{bad}"); }
        assert!(target(&m, &root(), "data", "new/folder/x.js").is_ok());
        let ren = |m: &Module, a: &str, b: &str| handle(m, &root(), "fs.rename", &json!({ "root": "data", "from": a, "to": b }));
        assert!(ren(&m, "a.jar", "b.jar").is_err(), "never overwrites");
        assert!(ren(&m, "a.jar", "a.exe").is_err());
        assert!(ren(&module(dir.to_str().unwrap(), &["fs:data_read"]), "a.jar", "c.jar").is_err());
        ren(&m, "a.jar", "a.jar.disabled").unwrap();
        assert!(dir.join("a.jar.disabled").exists());
        let spawn = module(dir.to_str().unwrap(), &["process:spawn", "fs:data_read"]);
        let want = format!("{}/x.park", dir.display());
        assert_eq!(handle(&spawn, &root(), "process.launch", &json!({ "args": ["{data}/x.park", "{other}"] })).unwrap(), Reply::Spawn(vec![want, "{other}".into()]));
    }

    #[test]
    fn saves_in_a_folder_with_the_title_of_the_game() {
        let t = tempfile::tempdir().unwrap();
        let at = Place { app: t.path().join("current"), ..Default::default() };
        std::fs::create_dir_all(&at.app).unwrap();
        let p = "{proton}/AppData/Roaming/{title}";
        assert_eq!(expand(p, &at), None, "not installed");
        for (ini, want) in [("[Game]\r\nLibrary=RGSS104E.dll\r\nTitle=Pokémon Ties\r\n".as_bytes(), Some("Pokémon Ties")), (b"[Game]\nTitle=Pok\xe9mon Ties", Some("Pokémon Ties")), (b"[Game]\nTitle=..", None), (b"[Game]\nTitle=a/../../b", None), (b"[Game]\nTitle={title}", None), (b"[Game]\nTitle=", None)] {
            std::fs::write(at.app.join("Game.ini"), ini).unwrap();
            assert_eq!(expand(p, &at), want.map(|w| t.path().join("proton-prefix/pfx/drive_c/users/steamuser/AppData/Roaming").join(w)));
        }
    }

    #[test]
    fn own_folder_wins_over_old_ones_elsewhere() {
        let t = tempfile::tempdir().unwrap();
        let list = ["{data}/saves".to_string(), t.path().to_string_lossy().into_owned()];
        let own = Place { app: "/a".into(), data: Some("/a/data".into()), ..Default::default() };
        assert_eq!(expand_all(&list, &own), [PathBuf::from("/a/data/saves")], "even though the old one exists and this one doesn't yet");
        assert_eq!(expand_all(&list, &root()), [t.path().to_path_buf()]);
    }

    #[test]
    fn copies_only_between_approved_folders() {
        let t = tempfile::tempdir().unwrap();
        fs::create_dir_all(t.path().join("one/save")).unwrap();
        let m = module(t.path().to_str().unwrap(), &["fs:data_read", "fs:data_write"]);
        let ask = |m: &Module, from: &str, to: &str, keep: Value| handle(m, &root(), "fs.copy", &json!({ "root": "data", "path": from, "to": { "root": "data", "path": to }, "keep": keep }));
        assert!(matches!(ask(&m, "one/save", "two/save", Value::Null).unwrap(), Reply::Copy { to, keep: Some(k), .. } if to == t.path().join("two/save") && k == "data/two/save"));
        assert!(matches!(ask(&m, "one/save", "two", json!(false)).unwrap(), Reply::Copy { keep: None, .. }));
        assert!(ask(&m, "one/save", "../out", Value::Null).is_err());
        assert!(ask(&m, "../..", "two", Value::Null).is_err());
        assert!(ask(&module(t.path().to_str().unwrap(), &["fs:data_read"]), "one/save", "two", Value::Null).is_err());
        assert!(ask(&module(t.path().to_str().unwrap(), &["fs:data_write"]), "one/save", "two", Value::Null).is_err());
    }

    #[test]
    fn edits_and_pictures() {
        let t = tempfile::tempdir().unwrap();
        fs::write(t.path().join("fake.png"), "not a picture").unwrap();
        fs::write(t.path().join("log.txt"), "0123456789").unwrap();
        let m = module(t.path().to_str().unwrap(), &["fs:data_read", "fs:data_write"]);
        let call = |m: &Module, method: &str, mut p: Value| { p["root"] = json!("data"); handle(m, &root(), method, &p) };
        call(&m, "fs.writeText", json!({ "path": "new/a.cfg", "text": "name=é" })).unwrap();
        assert_eq!(call(&m, "fs.readText", json!({ "path": "new/a.cfg" })).unwrap(), Reply::Value(json!("name=é")));
        assert_eq!(call(&m, "fs.readText", json!({ "path": "log.txt", "tail": 3 })).unwrap(), Reply::Value(json!("789")));
        call(&m, "fs.writeBytes", json!({ "path": "b.dat", "data": "AAE=" })).unwrap();
        assert_eq!(fs::read(t.path().join("b.dat")).unwrap(), [0, 1]);
        assert!(call(&m, "image.get", json!({ "path": "fake.png" })).is_err());
        assert!(call(&m, "fs.writeText", json!({ "path": "x.bat", "text": "" })).is_err());
        assert!(call(&module(t.path().to_str().unwrap(), &["fs:data_read"]), "fs.writeText", json!({ "path": "a.cfg", "text": "" })).is_err());
        assert!(call(&m, "fs.delete", json!({ "path": "log.txt" })).is_err(), "only OpenClient itself can delete, after asking");
        assert!(deletable(&m, &root(), "data", "log.txt").is_err());
        let m = module(t.path().to_str().unwrap(), &["fs:data_delete"]);
        assert!(deletable(&m, &root(), "data", "log.txt").is_ok());
        for bad in ["", ".", "../x", "new/../.."] { assert!(deletable(&m, &root(), "data", bad).is_err(), "{bad:?}"); }
    }

    #[test]
    fn packs_and_looks_inside() {
        let t = tempfile::tempdir().unwrap();
        let mut m = module(t.path().to_str().unwrap(), &["fs:data_read", "fs:data_write"]);
        fs::write(t.path().join("song.ogg"), b"OggS").unwrap();
        let ask = |m: &Module, files: Value| handle(m, &root(), "fs.pack", &json!({ "root": "data", "path": "Own/a.parkobj", "files": files }));
        ask(&m, json!([{ "name": "object.json", "text": "{}" }, { "name": "images/a.png", "data": "AAE=" }, { "name": "music/1.ogg", "root": "data", "path": "song.ogg" }])).unwrap();
        let inside = |n: &str| handle(&m, &root(), "fs.readInside", &json!({ "root": "data", "path": "Own/a.parkobj", "name": n }));
        assert_eq!(inside("object.json").unwrap(), Reply::Value(json!("{}")));
        assert_eq!(inside("music/1.ogg").unwrap(), Reply::Value(json!("OggS")));
        assert!(inside("gone").is_err());
        assert_eq!(handle(&m, &root(), "fs.readInside", &json!({ "root": "data", "path": "Own/a.parkobj", "name": "images/a.png", "bytes": true })).unwrap(), Reply::Value(json!("AAE=")));
        for bad in ["../x", "a.exe"] { assert!(ask(&m, json!([{ "name": bad, "text": "" }])).is_err()); }
        assert!(ask(&m, json!([{ "name": "x", "root": "data", "path": "../../etc/passwd" }])).is_err());
        assert!(ask(&m, json!([])).is_err());
        m.def.permissions.retain(|p| p != "fs:data_write");
        assert!(ask(&m, json!([{ "name": "x", "text": "" }])).is_err());
    }

    #[test]
    fn unpacks_only_the_piece_you_ask_for() {
        use std::io::Write;
        let t = tempfile::tempdir().unwrap();
        let m = module(t.path().to_str().unwrap(), &["fs:data_read"]);
        let all: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        let mut gz = flate2::write::GzEncoder::new(b"HEADER".to_vec(), Default::default());
        gz.write_all(&all).unwrap();
        fs::write(t.path().join("a.park"), gz.finish().unwrap()).unwrap();
        fs::write(t.path().join("b.park"), [b"HEADER".to_vec(), zstd::stream::encode_all(&all[..], 3).unwrap()].concat()).unwrap();
        let ask = |path: &str, how: &str, at: u64, length: u64| handle(&m, &root(), "fs.readPacked", &json!({ "root": "data", "path": path, "how": how, "from": 6, "at": at, "length": length }));
        for (p, how) in [("a.park", "gzip"), ("b.park", "zstd")] {
            assert_eq!(ask(p, how, 150_000, 1000).unwrap(), Reply::Value(json!(STANDARD.encode(&all[150_000..151_000]))));
        }
        assert!(ask("a.park", "zstd", 0, 10).is_err());
        assert!(ask("a.park", "gzip", 0, 50 << 20).is_err());
        assert!(ask("../a.park", "gzip", 0, 10).is_err());
        // Songs: straight from a file, but not without permission.
        let Reply::Play(a) = handle(&m, &root(), "sound.play", &json!({ "root": "data", "path": "a.park" })).unwrap() else { panic!() };
        assert_eq!((a.title.as_str(), a.songs.len(), a.songs[0].name.as_deref()), ("a", 1, None));
        let Reply::Play(a) = handle(&m, &root(), "sound.play", &json!({ "root": "data", "path": "a.park", "item": "x", "title": "Rock", "at": 1, "songs": [{ "name": "1.ogg", "title": "One", "by": "Me" }, 3, { "name": "2.ogg" }] })).unwrap() else { panic!() };
        assert_eq!((a.title.as_str(), a.item.as_str(), a.at, a.songs.len(), a.songs[0].by.as_str(), a.songs[1].name.as_deref()), ("Rock", "x", 1, 2, "Me", Some("2.ogg")));
        assert!(handle(&module(t.path().to_str().unwrap(), &[]), &root(), "sound.play", &json!({ "root": "data", "path": "a.park" })).is_err());
    }
}
