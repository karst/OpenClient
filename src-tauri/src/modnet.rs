//! What modules can get from the internet, and how those files end up on your computer.
//! rpc.rs has already checked the permissions; every redirect is checked here once more.

use crate::{model::*, rpc::{self, allowed_url, Download, Import}, sync::Timed, Core, R};
use reqwest::Response;
use serde_json::{json, Value};
use sha2::{Digest, Sha512};
use std::{fs, io::{Cursor, Read}, path::Path, time::Duration};
use tauri_plugin_dialog::DialogExt;

const MAX_TEXT: usize = 5 << 20;
const MAX_FILE: usize = 300 << 20;

/// Debug builds can send all module traffic to a test server.
fn route(u: &reqwest::Url) -> String {
    if cfg!(debug_assertions) {
        if let Ok(base) = std::env::var("OPENCLIENT_TEST_NET") {
            return format!("{base}/{}{}{}", u.host_str().unwrap_or(""), u.path(), u.query().map(|q| format!("?{q}")).unwrap_or_default());
        }
    }
    u.to_string()
}

async fn get(m: &Module, url: &str) -> R<Response> {
    let http = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).connect_timeout(Duration::from_secs(15))
        .user_agent(concat!("OpenClient/", env!("CARGO_PKG_VERSION"), " (github.com/karst/OpenClient)")).build().map_err(|e| e.to_string())?;
    let mut u = allowed_url(m, url)?;
    for _ in 0..6 {
        let r = http.get(route(&u)).timeout(Duration::from_secs(300)).send().await.map_err(crate::repos::net)?;
        if r.status().is_redirection() {
            let to = r.headers().get("location").and_then(|l| l.to_str().ok()).ok_or("The site sent a broken redirect.")?;
            u = allowed_url(m, u.join(to).map_err(|_| "The site sent a broken redirect.")?.as_str())?;
            continue;
        }
        let host = u.host_str().unwrap_or("The site").to_string();
        return if r.status().is_success() { Ok(r) } else { Err(format!("{host} answered with error {}.", r.status())) };
    }
    Err("The site kept redirecting.".into())
}

async fn read(mut r: Response, max: usize) -> R<Vec<u8>> {
    let mut out = vec![];
    while let Some(c) = r.chunk().await.map_err(crate::repos::net)? {
        if out.len() + c.len() > max { return Err("That file is too large.".into()) }
        out.extend_from_slice(&c);
    }
    Ok(out)
}

pub async fn fetch(m: &Module, url: &str) -> R<Value> {
    Ok(json!(String::from_utf8_lossy(&read(get(m, url).await?, MAX_TEXT).await?)))
}

/// Keeps only characters that work in file names on every system.
fn clean_name(n: &str) -> String {
    let n = n.rsplit(['/', '\\']).next().unwrap_or("");
    let s: String = n.chars().map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c }).collect();
    s.trim_matches([' ', '.']).chars().rev().take(120).collect::<Vec<_>>().into_iter().rev().collect()
}

fn has_type(name: &str, types: &[String]) -> bool {
    name.rsplit_once('.').is_some_and(|(_, e)| types.iter().any(|t| t.trim_start_matches('.').eq_ignore_ascii_case(e)))
}

/// The wanted files inside a zip, or the file itself if it isn't a zip.
fn unpack(data: Vec<u8>, name: &str, types: &[String]) -> R<Vec<(String, Vec<u8>)>> {
    if has_type(name, types) { return Ok(vec![(clean_name(name), data)]) }
    let none = || format!("There is no {} file in this download.", types.join(" or "));
    let mut zip = zip::ZipArchive::new(Cursor::new(data)).map_err(|_| none())?;
    let (mut out, mut room) = (vec![], MAX_FILE);
    for i in 0..zip.len().min(5000) {
        let mut f = zip.by_index(i).map_err(|e| format!("Can't unpack it: {e}"))?;
        let n = clean_name(f.name());
        if !f.is_file() || !has_type(&n, types) || out.iter().any(|(x, _)| *x == n) { continue }
        let mut b = vec![];
        f.by_ref().take(room as u64 + 1).read_to_end(&mut b).map_err(|e| format!("Can't unpack it: {e}"))?;
        if b.len() > room { return Err("That file is too large.".into()) }
        room -= b.len();
        out.push((n, b));
    }
    if out.is_empty() { Err(none()) } else { Ok(out) }
}

fn write(path: &Path, data: &[u8]) -> R<()> {
    let e = |e: std::io::Error| format!("Can't save {}: {e}", path.display());
    fs::create_dir_all(path.parent().ok_or("Strange path.")?).map_err(e)?;
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".openclient-tmp");
    fs::write(&tmp, data).map_err(e)?;
    fs::rename(&tmp, path).map_err(e)
}

impl Core {
    /// Downloads something for a module and remembers where it came from. Returns the new paths.
    pub async fn module_download(&self, b: &AppBox, m: &Module, d: Download) -> R<Value> {
        let r = get(m, &d.url).await?;
        let sent = r.headers().get("content-disposition").and_then(|h| h.to_str().ok())
            .and_then(|h| h.split("filename=").nth(1)).map(|s| s.split(';').next().unwrap_or("").trim_matches(['"', ' ']).to_string());
        let name = sent.unwrap_or_else(|| d.url.split(['?', '#']).next().unwrap_or("").rsplit('/').next().unwrap_or("").replace("%20", " "));
        let data = read(r, MAX_FILE).await?;
        if d.sha256.as_ref().is_some_and(|h| !h.eq_ignore_ascii_case(&crate::installer::sha256(&data))) { return Err("The download is damaged or was changed: its SHA-256 doesn't match.".into()) }
        if d.sha512.as_ref().is_some_and(|h| !h.eq_ignore_ascii_case(&Sha512::digest(&data).iter().map(|x| format!("{x:02x}")).collect::<String>())) {
            return Err("The download is damaged or was changed: its SHA-512 doesn't match.".into());
        }
        let files: Vec<(String, Vec<u8>)> = match &d.unpack {
            None => vec![(d.path.clone(), data)],
            Some(types) => {
                let types = types.clone();
                let list = tokio::task::spawn_blocking(move || unpack(data, &name, &types)).await.map_err(|e| e.to_string())??;
                list.into_iter().map(|(n, x)| (format!("{}/{n}", d.path), x)).collect()
            }
        };
        let app = self.dir(&b.id).current();
        let mut done = vec![];
        for (path, data) in files {
            write(&rpc::target(m, &app, &d.root, &path)?, &data)?;
            let f = Fetched { root: d.root.clone(), path: path.clone(), url: d.url.clone(), sha256: crate::installer::sha256(&data), reference: d.reference.clone(), gone: false };
            self.db.edit(&b.id, |b| b.fetched.insert(format!("{}/{path}", d.root), Timed { time: now(), value: f }))?;
            done.push(path);
        }
        Ok(json!(done))
    }

    /// The user picks a file on this computer, and a copy goes to the module's folder.
    /// It isn't remembered as a download, so it does get backed up.
    pub async fn module_import(&self, b: &AppBox, m: &Module, i: Import) -> R<Value> {
        let app = self.app.clone();
        let mut types: Vec<String> = i.types.iter().map(|t| t.trim_start_matches('.').to_string()).collect();
        types.push("zip".into());
        let picked = tokio::task::spawn_blocking(move || {
            let types: Vec<&str> = types.iter().map(String::as_str).collect();
            app.dialog().file().add_filter("Files", &types).blocking_pick_file()
        }).await.map_err(|e| e.to_string())?;
        let Some(p) = picked.and_then(|p| p.into_path().ok()) else { return Ok(Value::Null) };
        if fs::metadata(&p).map_err(|e| e.to_string())?.len() > MAX_FILE as u64 { return Err("That file is too large.".into()) }
        let name = p.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let dir = self.dir(&b.id).current();
        let mut done = vec![];
        for (n, data) in unpack(fs::read(&p).map_err(|e| e.to_string())?, &name, &i.types)? {
            let path = format!("{}/{n}", i.path);
            write(&rpc::target(m, &dir, &i.root, &path)?, &data)?;
            done.push(path);
        }
        Ok(json!(done))
    }

    /// Everything the module downloaded before, also on your other computers.
    pub fn module_files(&self, b: &AppBox, m: &Module) -> Value {
        let app = self.dir(&b.id).current();
        json!(b.fetched.values().filter(|f| !f.value.gone).map(|f| {
            let f = &f.value;
            let here = rpc::base(&m.def, &f.root, &app).is_some_and(|d| crate::sync::safe(&f.path) && d.join(&f.path).is_file());
            json!({ "root": f.root, "path": f.path, "url": f.url, "ref": f.reference, "here": here })
        }).collect::<Vec<_>>())
    }

    /// Modules may only delete what they downloaded themselves.
    pub fn module_remove(&self, b: &AppBox, m: &Module, root: &str, path: &str) -> R<Value> {
        let key = format!("{root}/{path}");
        if !b.fetched.get(&key).is_some_and(|f| !f.value.gone) { return Err("This module didn't download that file, so it can't delete it.".into()) }
        let p = rpc::target(m, &self.dir(&b.id).current(), root, path)?;
        if p.is_file() { fs::remove_file(&p).map_err(|e| format!("Can't delete it: {e}"))?; }
        self.db.edit(&b.id, |b| if let Some(f) = b.fetched.get_mut(&key) { f.value.gone = true; f.time = now(); })?;
        Ok(json!(true))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn takes_only_the_wanted_files_out_of_a_zip() {
        let mut z = zip::ZipWriter::new(Cursor::new(vec![]));
        for (n, c) in [("Park/My: Park.PARK", "p"), ("readme.txt", "r"), ("../../evil.park", "e"), ("run.exe", "x")] {
            z.start_file(n, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(c.as_bytes()).unwrap();
        }
        let data = z.finish().unwrap().into_inner();
        let types = vec!["park".to_string(), "sv6".into()];
        let mut names: Vec<_> = unpack(data.clone(), "x.zip", &types).unwrap().into_iter().map(|x| x.0).collect();
        names.sort();
        assert_eq!(names, ["My_ Park.PARK", "evil.park"], "folders are dropped, so nothing can escape");
        assert!(unpack(data, "x.zip", &["td6".into()]).is_err());
        assert_eq!(unpack(vec![1], "a.sv6", &types).unwrap()[0].0, "a.sv6");
    }
}
