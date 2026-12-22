//! The only door between a module and the computer. A module asks, this file checks the
//! permission the user approved, and only then does the work. Unknown requests are refused.

use crate::model::{Module, ModuleDef, Shortcut, OS};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{fs, path::PathBuf};

type R<T> = Result<T, String>;

/// "fs:instances_read" -> "instances"
fn fs_root(perm: &str) -> Option<&str> { perm.strip_prefix("fs:")?.strip_suffix("_read") }
/// "fs:instances_write" -> "instances"
fn fs_write(perm: &str) -> Option<&str> { perm.strip_prefix("fs:")?.strip_suffix("_write") }
/// "net:api.example.com" -> "api.example.com"
fn net_host(perm: &str) -> Option<&str> {
    let h = perm.strip_prefix("net:")?;
    let ok = h.contains('.') && !h.starts_with('.') && !h.ends_with('.') && h.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || ".-".contains(c));
    // Only names: an address like 192.168.1.1 could be your router.
    (ok && h.chars().any(|c| c.is_ascii_alphabetic())).then_some(h)
}

pub fn check_permission_name(p: &str, def: &ModuleDef) -> R<()> {
    let ok = match p {
        "process:spawn" | "steamos:decky:status" | "library:shortcuts" => true,
        "steamos:scripts" => !def.scripts.is_empty(),
        _ => net_host(p).is_some() || fs_root(p).or(fs_write(p)).is_some_and(|r| def.paths.contains_key(r)),
    };
    if ok { Ok(()) } else { Err(format!("openclient-repo.json: permission \"{p}\" is unknown, or what it refers to isn't declared.")) }
}

fn home() -> Option<PathBuf> {
    std::env::var_os(if OS == "windows" { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// Where one app lives on this computer.
#[derive(Clone, Debug)]
pub struct Place { pub app: PathBuf, /** None = the app uses its usual folders. */ pub data: Option<PathBuf> }

/// "{data}", "~/x", "%APPDATA%/x", "{documents}/x" and "{app}/x" (this box's own installed folder) -> full path
pub fn expand(p: &str, at: &Place) -> Option<PathBuf> {
    if let Some(r) = p.strip_prefix("{app}/") { return Some(at.app.join(r)) }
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
            "library:shortcuts" => ("Add tiles to your main page".into(), vec![]),
            "steamos:decky:status" => ("Check whether Decky Loader is installed".into(), vec![]),
            "steamos:scripts" => ("Offer these scripts. You confirm each run separately".into(),
                def.scripts.iter().map(|s| format!("{}: {}", s.title, s.url)).collect()),
            _ => {
                let write = fs_write(p);
                let n = write.or(fs_root(p)).unwrap_or(p);
                let mut d: Vec<String> = declared_paths(def, n, at).iter().map(|p| p.display().to_string()).collect();
                if d.is_empty() { d.push("Nothing on this system".into()) }
                (if write.is_some() { format!("Add and rename files in the \"{n}\" folder, and delete what it added itself") } else { format!("Read all files in the \"{n}\" folder") }, d)
            }
        };
        json!({ "id": p, "title": title, "details": details })
    }).chain((!hosts.is_empty()).then(|| json!({ "id": "net", "title": "Use the internet, but only these sites", "details": [hosts.join(", ")] })))
      .chain((!def.sounds.is_empty()).then(|| json!({ "id": "sounds", "title": "Replace menu sounds", "details": [def.sounds.keys().cloned().collect::<Vec<_>>().join(", ")] }))).collect()
}

fn need(m: &Module, perm: &str) -> R<()> {
    if m.enabled && m.def.permissions.iter().any(|p| p == perm) { Ok(()) } else { Err(format!("Permission \"{perm}\" was not granted.")) }
}

fn arg<'a>(p: &'a Value, k: &str) -> R<&'a str> {
    p.get(k).and_then(Value::as_str).ok_or_else(|| format!("\"{k}\" is missing."))
}

/// Requests that need more than reading (starting apps, fetching scripts) go back to lib.rs.
#[derive(Debug, PartialEq)]
pub enum Reply {
    Value(Value), Spawn(Vec<String>), Script(usize),
    Fetch(String), OpenUrl(String), Files, Download(Download), Import(Import), Remove { root: String, path: String },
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
    /// File types to take out of a zip, like ["park", "sv6"].
    pub unpack: Option<Vec<String>>,
    #[serde(default, rename = "ref")]
    pub reference: Value,
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct Import { pub root: String, pub path: String, pub types: Vec<String> }

/// May this module use this address? Also asked again for every redirect.
pub fn allowed_url(m: &Module, url: &str) -> R<reqwest::Url> {
    let u = reqwest::Url::parse(url).map_err(|_| "That isn't a web address.".to_string())?;
    let host = u.host_str().unwrap_or("");
    let ok = m.enabled && u.scheme() == "https" && u.port().is_none() && u.username().is_empty() && m.def.permissions.iter().any(|p| net_host(p) == Some(host));
    if ok { Ok(u) } else { Err(format!("This module may not use {host}.")) }
}

/// Things that your computer would run when you open them. Modules never get to add those.
const PROGRAMS: [&str; 18] = ["exe", "dll", "com", "scr", "msi", "bat", "cmd", "ps1", "vbs", "lnk", "url", "hta", "sh", "desktop", "so", "dylib", "appimage", "app"];

/// Checks where a module wants to write, and returns the full path.
pub fn target(m: &Module, at: &Place, root: &str, path: &str) -> R<PathBuf> {
    need(m, &format!("fs:{root}_write"))?;
    let base = base(&m.def, root, at).ok_or("That folder doesn't exist on this system.")?;
    if !crate::sync::safe(path) { return Err("That path is outside the allowed folder.".into()) }
    // Windows drops dots and spaces at the end, so "a.exe." would become a program after all.
    if path.split('/').any(|p| p.ends_with(['.', ' '])) { return Err("Names can't end with a dot or a space.".into()) }
    let ext = path.rsplit('/').next().and_then(|f| f.rsplit_once('.')).map(|x| x.1.to_lowercase()).unwrap_or_default();
    if PROGRAMS.contains(&ext.as_str()) { return Err("Modules can't add programs.".into()) }
    let full = base.join(path);
    if crate::sync::escapes(&base, &full) { return Err("That path is outside the allowed folder.".into()) }
    Ok(full)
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
        "system.info" => json!({ "os": OS }),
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
                let mut v: Vec<(String, bool)> = fs::read_dir(p).map_err(|e| e.to_string())?.flatten()
                    .map(|e| (e.file_name().to_string_lossy().into_owned(), e.path().is_dir())).take(2000).collect();
                v.sort();
                json!(v.into_iter().map(|(name, dir)| json!({ "name": name, "dir": dir })).collect::<Vec<_>>())
            } else {
                if fs::metadata(&p).map_err(|e| e.to_string())?.len() > 1_000_000 { return Err("That file is too large.".into()) }
                json!(String::from_utf8_lossy(&fs::read(p).map_err(|e| e.to_string())?))
            }
        }
        "process.launch" => {
            need(m, "process:spawn")?;
            let args = params.get("args").cloned().unwrap_or(json!([]));
            let mut args: Vec<String> = serde_json::from_value(args).map_err(|_| "\"args\" must be a list of texts.")?;
            fill_args(m, at, &mut args);
            return Ok(Reply::Spawn(args));
        }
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
            if !from.is_file() { return Err("That file doesn't exist.".into()) }
            if to.exists() { return Err("There is already a file with that name.".into()) }
            fs::rename(from, to).map_err(|e| format!("Can't rename it: {e}"))?;
            json!(true)
        }
        "fs.remove" => {
            let (root, path) = (arg(params, "root")?, arg(params, "path")?);
            target(m, at, root, path)?;
            return Ok(Reply::Remove { root: root.into(), path: path.into() });
        }
        "fs.download" => {
            let d: Download = serde_json::from_value(params.clone()).map_err(|e| format!("fs.download: {e}"))?;
            allowed_url(m, &d.url)?;
            target(m, at, &d.root, &d.path)?;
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
            return Ok(Reply::Pin { id, shortcut: Some(Shortcut { parent: String::new(), title, subtitle: short("subtitle"), args }) });
        }
        "library.pins" => { need(m, "library:shortcuts")?; return Ok(Reply::Pins) }
        "files.list" => return Ok(Reply::Files),
        "net.fetch" => { let u = arg(params, "url")?; allowed_url(m, u)?; return Ok(Reply::Fetch(u.into())) }
        "ui.openUrl" => { let u = arg(params, "url")?; return Ok(Reply::OpenUrl(allowed_url(m, u)?.into())) }
        _ => return Err(format!("Unknown request \"{method}\".")),
    };
    Ok(Reply::Value(value))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn root() -> Place { Place { app: "/".into(), data: None } }

    fn module(dir: &str, perms: &[&str]) -> Module {
        let mut m = Module { enabled: true, ..Default::default() };
        m.def.permissions = perms.iter().map(|s| s.to_string()).collect();
        m.def.paths.entry("data".into()).or_default().insert(OS.into(), vec!["/does/not/exist".into(), dir.into()]);
        m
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
    fn own_folder_wins_over_old_ones_elsewhere() {
        let t = tempfile::tempdir().unwrap();
        let list = ["{data}/saves".to_string(), t.path().to_string_lossy().into_owned()];
        let own = Place { app: "/a".into(), data: Some("/a/data".into()) };
        assert_eq!(expand_all(&list, &own), [PathBuf::from("/a/data/saves")], "even though the old one exists and this one doesn't yet");
        assert_eq!(expand_all(&list, &root()), [t.path().to_path_buf()]);
    }
}
