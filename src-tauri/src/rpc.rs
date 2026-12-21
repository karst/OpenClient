//! The only door between a module and the computer. A module asks, this file checks the
//! permission the user approved, and only then does the work. Unknown requests are refused.

use crate::model::{Module, ModuleDef, OS};
use serde_json::{json, Value};
use std::{fs, path::{Path, PathBuf}};

type R<T> = Result<T, String>;

/// "fs:instances_read" -> "instances"
fn fs_root(perm: &str) -> Option<&str> {
    perm.strip_prefix("fs:")?.strip_suffix("_read")
}

pub fn check_permission_name(p: &str, def: &ModuleDef) -> R<()> {
    let ok = match p {
        "process:spawn" | "steamos:decky:status" => true,
        "steamos:scripts" => !def.scripts.is_empty(),
        _ => fs_root(p).is_some_and(|r| def.paths.contains_key(r)),
    };
    if ok { Ok(()) } else { Err(format!("openclient-repo.json: permission \"{p}\" is unknown, or what it refers to isn't declared.")) }
}

fn home() -> Option<PathBuf> {
    std::env::var_os(if OS == "windows" { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// "~/x", "%APPDATA%/x" and "{app}/x" (this box's own installed folder) -> full path
fn expand(p: &str, app: &Path) -> Option<PathBuf> {
    if let Some(r) = p.strip_prefix("{app}/") { return Some(app.join(r)) }
    if let Some(r) = p.strip_prefix("~/") { return Some(home()?.join(r)) }
    if let Some((var, r)) = p.strip_prefix('%').and_then(|s| s.split_once("%/")) {
        return Some(PathBuf::from(std::env::var_os(var)?).join(r));
    }
    let p = PathBuf::from(p);
    p.is_absolute().then_some(p)
}

pub fn declared_paths(def: &ModuleDef, name: &str, app: &Path) -> Vec<PathBuf> {
    def.paths.get(name).and_then(|m| m.get(OS)).into_iter().flatten().filter_map(|p| expand(p, app)).collect()
}

/// What the approval screen shows for each permission, in plain words.
pub fn explain(def: &ModuleDef, app: &Path) -> Vec<Value> {
    def.permissions.iter().map(|p| {
        let (title, details) = match p.as_str() {
            "process:spawn" => ("Start this box's own app, with options it chooses".into(), vec![]),
            "steamos:decky:status" => ("Check whether Decky Loader is installed".into(), vec![]),
            "steamos:scripts" => ("Offer these scripts. You confirm each run separately".into(),
                def.scripts.iter().map(|s| format!("{}: {}", s.title, s.url)).collect()),
            _ => {
                let n = fs_root(p).unwrap_or(p);
                let mut d: Vec<String> = declared_paths(def, n, app).iter().map(|p| p.display().to_string()).collect();
                if d.is_empty() { d.push("Nothing on this system".into()) }
                (format!("Read all files in the \"{n}\" folder"), d)
            }
        };
        json!({ "id": p, "title": title, "details": details })
    }).collect()
}

fn need(m: &Module, perm: &str) -> R<()> {
    if m.enabled && m.def.permissions.iter().any(|p| p == perm) { Ok(()) } else { Err(format!("Permission \"{perm}\" was not granted.")) }
}

fn arg<'a>(p: &'a Value, k: &str) -> R<&'a str> {
    p.get(k).and_then(Value::as_str).ok_or_else(|| format!("\"{k}\" is missing."))
}

/// Requests that need more than reading (starting apps, fetching scripts) go back to lib.rs.
#[derive(Debug, PartialEq)]
pub enum Reply { Value(Value), Spawn(Vec<String>), Script(usize) }

pub fn handle(m: &Module, app: &Path, method: &str, params: &Value) -> R<Reply> {
    if !m.enabled { return Err("This module is turned off.".into()) }
    let value = match method {
        "settings.get" => m.settings.clone(),
        "system.info" => json!({ "os": OS }),
        "fs.list" | "fs.readText" => {
            let root = arg(params, "root")?;
            need(m, &format!("fs:{root}_read"))?;
            let path = params.get("path").and_then(Value::as_str).unwrap_or("");
            // Use the first declared folder that exists (e.g. normal install, then Flatpak).
            let base = declared_paths(&m.def, root, app).into_iter().find(|p| p.is_dir());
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
            return Ok(Reply::Spawn(serde_json::from_value(args).map_err(|_| "\"args\" must be a list of texts.")?));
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
        _ => return Err(format!("Unknown request \"{method}\".")),
    };
    Ok(Reply::Value(value))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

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
        let read = |m: &Module, p: &str| handle(m, Path::new("/"), "fs.readText", &json!({ "root": "data", "path": p }));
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
            assert!(handle(&m, Path::new("/"), method, &json!({ "id": "x" })).is_err(), "{method}");
        }
        let m = module("/tmp", &["process:spawn"]);
        assert_eq!(handle(&m, Path::new("/"), "process.launch", &json!({ "args": ["--launch", "a b"] })).unwrap(), Reply::Spawn(vec!["--launch".into(), "a b".into()]));
    }
}
