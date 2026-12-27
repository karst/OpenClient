//! What modules can get from the internet, and how those files end up on your computer.
//! rpc.rs has already checked the permissions; every redirect is checked here once more.

use crate::{model::*, rpc::{self, allowed_url, Body, Download, Import}, sync::Timed, Core, R};
use reqwest::Response;
use serde_json::{json, Value};
use sha1::Sha1;
use sha2::{Digest, Sha512};
use std::{fs, io::{Cursor, Read}, path::Path, time::Duration};
use tauri_plugin_dialog::DialogExt;

const MAX_TEXT: usize = 12 << 20; // some version lists are several MB
const MAX_FILE: usize = 300 << 20;

/// Debug builds can send all module traffic to a test server.
pub fn route(u: &reqwest::Url) -> String {
    if cfg!(debug_assertions) {
        if let Ok(base) = std::env::var("OPENCLIENT_TEST_NET") {
            return format!("{base}/{}{}{}", u.host_str().unwrap_or(""), u.path(), u.query().map(|q| format!("?{q}")).unwrap_or_default());
        }
    }
    u.to_string()
}

/// `keys`: site, header, and the key you filled in.
async fn get(m: &Module, url: &str, keys: &[(String, String, String)]) -> R<Response> { send(m, url, keys, None).await }

/// With `body` it's a POST: a question that is too long for an address.
async fn send(m: &Module, url: &str, keys: &[(String, String, String)], body: Option<&Body>) -> R<Response> {
    let http = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).connect_timeout(Duration::from_secs(15))
        .user_agent(concat!("OpenClient/", env!("CARGO_PKG_VERSION"), " (github.com/karst/OpenClient)")).build().map_err(|e| e.to_string())?;
    let mut u = allowed_url(m, url)?;
    for _ in 0..6 {
        let mut q = match body { Some(Body::Json(b)) => http.post(route(&u)).json(b), Some(Body::Form(f)) => http.post(route(&u)).form(f), None => http.get(route(&u)) }.timeout(Duration::from_secs(300));
        // Looked up again after every redirect, so a key never travels to another site.
        for (_, header, key) in keys.iter().filter(|k| u.host_str() == Some(k.0.as_str())) { q = q.header(header.as_str(), key.as_str()); }
        let r = q.send().await.map_err(crate::repos::net)?;
        if r.status().is_redirection() && body.is_none() {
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

/// The file's name, from the link. Some links only have a number, and the site then sends you on to the real file.
fn name_of(asked: &str, got: &reqwest::Url) -> String {
    let last = |u: &reqwest::Url| {
        let raw = u.path().rsplit('/').next().unwrap_or("").as_bytes().to_vec();
        let (mut out, mut i) = (vec![], 0);
        while i < raw.len() {
            // "%20" is a space
            match raw.get(i + 1..i + 3).filter(|_| raw[i] == b'%').and_then(|h| u8::from_str_radix(std::str::from_utf8(h).ok()?, 16).ok()) {
                Some(b) => { out.push(b); i += 3; }
                None => { out.push(raw[i]); i += 1; }
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    };
    let first = reqwest::Url::parse(asked).map(|u| last(&u)).unwrap_or_default();
    if first.contains('.') { first } else { last(got) }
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

/// Every file goes to the folder for its type. Looks in zips inside the zip too, one level deep: old packs have those.
/// Gives the folder, the name and the file.
fn unpack_to(data: Vec<u8>, name: &str, roots: &std::collections::BTreeMap<String, String>) -> R<Vec<(String, String, Vec<u8>)>> {
    let types: Vec<String> = roots.keys().cloned().collect();
    let mut zips = types.clone();
    zips.push("zip".into());
    // Only the outside is a zip here. A name without a type makes `unpack` open it.
    let outside = if has_type(name, &["zip".into()]) { "" } else { name };
    let none = format!("There is no {} file in this download.", types.join(" or "));
    let (mut out, mut room): (Vec<(String, String, Vec<u8>)>, usize) = (vec![], MAX_FILE);
    for (n, x) in unpack(data, outside, &zips).map_err(|e| if e.starts_with("There is no") { none.clone() } else { e })? {
        let inner = if has_type(&n, &["zip".into()]) { unpack(x, "", &types).unwrap_or_default() } else { vec![(n, x)] };
        for (n, x) in inner {
            let Some((_, root)) = roots.iter().find(|(t, _)| has_type(&n, std::slice::from_ref(*t))) else { continue };
            if out.iter().any(|(r, o, _)| r == root && o.eq_ignore_ascii_case(&n)) { continue }
            room = room.checked_sub(x.len()).ok_or("That file is too large.")?;
            out.push((root.clone(), n, x));
        }
    }
    if out.is_empty() { Err(none) } else { Ok(out) }
}

/// Takes one whole folder out of a zip: the one with `marker` in it. Returns its name and files.
fn unpack_folder(data: Vec<u8>, name: &str, marker: &str) -> R<(String, Vec<(String, Vec<u8>)>)> {
    let bad = |e: zip::result::ZipError| format!("Can't unpack it: {e}");
    let mut zip = zip::ZipArchive::new(Cursor::new(data)).map_err(bad)?;
    let names: Vec<String> = zip.file_names().map(|n| n.replace('\\', "/")).collect();
    // The shortest path wins: some worlds hold older copies of themselves.
    let found = names.iter().filter(|n| n.rsplit('/').next() == Some(marker)).min_by_key(|n| n.len()).ok_or_else(|| format!("There is no {marker} in this download."))?;
    let prefix = found[..found.len() - marker.len()].to_string();
    let title = clean_name(prefix.trim_end_matches('/'));
    let title = if title.is_empty() { clean_name(name.rsplit_once('.').map_or(name, |x| x.0)) } else { title };
    let (mut out, mut room) = (vec![], 2 * MAX_FILE);
    for i in 0..zip.len().min(50_000) {
        let mut f = zip.by_index(i).map_err(bad)?;
        let n = f.name().replace('\\', "/");
        let Some(rel) = n.strip_prefix(&prefix).filter(|r| f.is_file() && crate::sync::safe(r)).map(str::to_string) else { continue };
        let mut b = vec![];
        f.by_ref().take(room as u64 + 1).read_to_end(&mut b).map_err(|e| format!("Can't unpack it: {e}"))?;
        if b.len() > room { return Err("That file is too large.".into()) }
        room -= b.len();
        out.push((rel, b));
    }
    Ok((if title.is_empty() { "Imported".into() } else { title }, out))
}

pub fn write(path: &Path, data: &[u8]) -> R<()> {
    let e = |e: std::io::Error| format!("Can't save {}: {e}", path.display());
    fs::create_dir_all(path.parent().ok_or("Strange path.")?).map_err(e)?;
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".openclient-tmp");
    fs::write(&tmp, data).map_err(e)?;
    fs::rename(&tmp, path).map_err(e)
}

impl Core {
    pub fn secret_id(b: &AppBox, name: &str) -> String { format!("module-{}-{name}", b.id) }

    fn keys_for(&self, b: &AppBox, m: &Module) -> Vec<(String, String, String)> {
        let all = self.module_keys.lock().unwrap();
        m.def.secrets.iter().filter_map(|(n, s)| Some((s, all.get(&Self::secret_id(b, n))?)))
            .flat_map(|(s, key)| s.hosts.iter().map(|h| (h.clone(), s.header.clone(), key.clone()))).collect()
    }

    pub async fn module_fetch(&self, b: &AppBox, m: &Module, url: &str, body: Option<&Body>) -> R<Value> {
        Ok(json!(String::from_utf8_lossy(&read(send(m, url, &self.keys_for(b, m), body).await?, MAX_TEXT).await?)))
    }

    pub async fn module_image(&self, m: &Module, url: &str) -> R<Value> { rpc::data_url(&read(get(m, url, &[]).await?, MAX_TEXT).await?) }

    /// Puts an unpacked folder in place, under a name that's still free. Refuses programs, like everywhere.
    fn place_folder(&self, b: &AppBox, m: &Module, root: &str, path: &str, name: String, files: Vec<(String, Vec<u8>)>) -> R<Value> {
        let at = self.place(b);
        let free = (1..100).map(|n| if n == 1 { format!("{path}/{name}") } else { format!("{path}/{name} ({n})") })
            .find(|p| rpc::target(m, &at, root, &format!("{p}/x")).is_ok_and(|t| !t.parent().unwrap().exists())).ok_or("There are too many with that name.")?;
        for (rel, data) in files { if let Ok(p) = rpc::target(m, &at, root, &format!("{free}/{rel}")) { write(&p, &data)?; } }
        Ok(json!([free]))
    }

    /// Downloads something for a module and remembers where it came from. Returns the new paths.
    pub async fn module_download(&self, b: &AppBox, m: &Module, d: Download) -> R<Value> {
        let r = get(m, &d.url, &self.keys_for(b, m)).await?;
        let sent = r.headers().get("content-disposition").and_then(|h| h.to_str().ok())
            .and_then(|h| h.split("filename=").nth(1)).map(|s| s.split(';').next().unwrap_or("").trim_matches(['"', ' ']).to_string());
        let name = sent.unwrap_or_else(|| name_of(&d.url, r.url()));
        let data = read(r, MAX_FILE).await?;
        if d.sha256.as_ref().is_some_and(|h| !h.eq_ignore_ascii_case(&crate::installer::sha256(&data))) { return Err("The download is damaged or was changed: its SHA-256 doesn't match.".into()) }
        if d.sha512.as_ref().is_some_and(|h| !h.eq_ignore_ascii_case(&Sha512::digest(&data).iter().map(|x| format!("{x:02x}")).collect::<String>())) {
            return Err("The download is damaged or was changed: its SHA-512 doesn't match.".into());
        }
        if d.sha1.as_ref().is_some_and(|h| !h.eq_ignore_ascii_case(&Sha1::digest(&data).iter().map(|x| format!("{x:02x}")).collect::<String>())) {
            return Err("The download is damaged or was changed: its SHA-1 doesn't match.".into());
        }
        if let Some(marker) = d.folder_with.clone() {
            // Not remembered as a download: once you play in a world, it's yours, so it does belong in the backup.
            let (name, files) = tokio::task::spawn_blocking(move || unpack_folder(data, &name, &marker)).await.map_err(|e| e.to_string())??;
            return self.place_folder(b, m, &d.root, &d.path, name, files);
        }
        // Which folder, which path in it, and what goes in the file.
        let files: Vec<(String, String, Vec<u8>)> = if let Some(roots) = d.roots.clone() {
            let list = tokio::task::spawn_blocking(move || unpack_to(data, &name, &roots)).await.map_err(|e| e.to_string())??;
            list.into_iter().map(|(root, n, x)| (root, format!("{}/{n}", d.path), x)).collect()
        } else if let Some(types) = d.unpack.clone() {
            // Asked for the zips inside a zip? Then the outside one isn't a result by itself, whatever its name is.
            let name = if has_type("x.zip", &types) { String::new() } else { name };
            let list = tokio::task::spawn_blocking(move || unpack(data, &name, &types)).await.map_err(|e| e.to_string())??;
            list.into_iter().map(|(n, x)| (d.root.clone(), format!("{}/{n}", d.path), x)).collect()
        } else { vec![(d.root.clone(), d.path.clone(), data)] };
        let at = self.place(b);
        let (mut new, mut failed) = (vec![], None);
        for (root, path, data) in files {
            if let Err(e) = rpc::target(m, &at, &root, &path).and_then(|p| write(&p, &data)) { failed = Some(e); break }
            new.push(Fetched { root, path, url: d.url.clone(), sha256: crate::installer::sha256(&data), reference: d.reference.clone(), gone: false });
        }
        // Remember them all at once: a big set has hundreds of files. Also when one failed, so you can still remove the rest.
        let time = now();
        self.db.edit(&b.id, |b| for f in &new { b.fetched.insert(format!("{}/{}", f.root, f.path), Timed { time, value: f.clone() }); })?;
        if let Some(e) = failed { return Err(e) }
        if d.roots.is_some() { return Ok(json!(new.iter().map(|f| json!({ "root": f.root, "path": f.path })).collect::<Vec<_>>())) }
        let done: Vec<String> = new.into_iter().map(|f| f.path).collect();
        if let Some(old) = d.replaces.filter(|o| !done.contains(o)) {
            let p = rpc::target(m, &at, &d.root, &old)?;
            if p.is_file() { fs::remove_file(p).map_err(|e| format!("The new version is there, but the old one couldn't be deleted: {e}"))?; }
            self.db.edit(&b.id, |b| if let Some(f) = b.fetched.get_mut(&format!("{}/{old}", d.root)) { f.value.gone = true; f.time = now(); })?;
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
        if let Some(marker) = &i.folder_with {
            let (name, files) = unpack_folder(fs::read(&p).map_err(|e| e.to_string())?, &name, marker)?;
            return self.place_folder(b, m, &i.root, &i.path, name, files);
        }
        let at = self.place(b);
        let mut done = vec![];
        for (n, data) in unpack(fs::read(&p).map_err(|e| e.to_string())?, &name, &i.types)? {
            let path = format!("{}/{n}", i.path);
            write(&rpc::target(m, &at, &i.root, &path)?, &data)?;
            if i.temporary {
                let f = Fetched { root: i.root.clone(), path: path.clone(), sha256: crate::installer::sha256(&data), ..Default::default() };
                self.db.edit(&b.id, |b| b.fetched.insert(format!("{}/{path}", i.root), Timed { time: now(), value: f }))?;
            }
            done.push(path);
        }
        Ok(json!(done))
    }

    /// Everything the module downloaded before, also on your other computers.
    pub fn module_files(&self, b: &AppBox, m: &Module) -> Value {
        let at = self.place(b);
        json!(b.fetched.values().filter(|f| !f.value.gone).map(|f| {
            let f = &f.value;
            let here = rpc::base(&m.def, &f.root, &at).is_some_and(|d| crate::sync::safe(&f.path) && d.join(&f.path).is_file());
            json!({ "root": f.root, "path": f.path, "url": f.url, "ref": f.reference, "here": here })
        }).collect::<Vec<_>>())
    }

    /// Modules may only delete what they downloaded themselves.
    pub fn module_remove(&self, b: &AppBox, m: &Module, root: &str, paths: &[String]) -> R<Value> {
        let key = |p: &String| format!("{root}/{p}");
        if paths.iter().any(|p| !b.fetched.get(&key(p)).is_some_and(|f| !f.value.gone)) { return Err("This module didn't download that file, so it can't delete it.".into()) }
        let (at, mut gone, mut failed) = (self.place(b), vec![], None);
        for path in paths {
            let p = rpc::target(m, &at, root, path)?;
            if p.is_file() { if let Err(e) = fs::remove_file(&p) { failed = Some(format!("Can't delete it: {e}")); break } }
            // The folder that we made for it goes too, but only if nothing is left in it.
            if path.contains('/') { if let Some(d) = p.parent() { let _ = fs::remove_dir(d); } }
            gone.push(key(path));
        }
        self.db.edit(&b.id, |b| for k in &gone { if let Some(f) = b.fetched.get_mut(k) { f.value.gone = true; f.time = now(); } })?;
        match failed { Some(e) => Err(e), None => Ok(json!(true)) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn takes_a_whole_world_out_of_a_zip() {
        let mut z = zip::ZipWriter::new(Cursor::new(vec![]));
        for n in ["readme.txt", "My World/level.dat", "My World/region/r.0.0.mca", "My World/old/level.dat", "My World/../../evil.txt"] {
            z.start_file(n, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(n.as_bytes()).unwrap();
        }
        let (name, files) = unpack_folder(z.finish().unwrap().into_inner(), "dl.zip", "level.dat").unwrap();
        assert_eq!(name, "My World");
        assert_eq!(files.iter().map(|f| f.0.as_str()).collect::<Vec<_>>(), ["level.dat", "region/r.0.0.mca", "old/level.dat"]);
    }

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

    #[test]
    fn finds_the_name_after_a_redirect() {
        let u = |t: &str| reqwest::Url::parse(t).unwrap();
        assert_eq!(name_of("https://a.com/downloads/download/26891", &u("https://dl.a.com/parks/26891/Christmas%202026.park")), "Christmas 2026.park");
        assert_eq!(name_of("https://a.com/x/Red%20Baron.zip?y=1", &u("https://cdn.a.com/8f3a")), "Red Baron.zip");
        assert_eq!(name_of("https://a.com/x/50%25%zz.park", &u("https://a.com/")), "50%%zz.park");
        assert_eq!(name_of("https://a.com/caf%C3%A9.park", &u("https://a.com/")), "café.park");
    }

    #[test]
    fn puts_every_file_type_in_its_own_folder() {
        let zip = |files: &[(&str, &[u8])]| {
            let mut z = zip::ZipWriter::new(Cursor::new(vec![]));
            for (n, c) in files { z.start_file(*n, zip::write::SimpleFileOptions::default()).unwrap(); z.write_all(c).unwrap(); }
            z.finish().unwrap().into_inner()
        };
        let roots = [("dat", "objects"), ("sc6", "scenarios"), ("td6", "tracks")].map(|(a, b)| (a.to_string(), b.to_string())).into();
        // Vanilla Tweaks puts data packs, which are zips themselves, in one zip.
        let outside = zip(&[("armor statues v2.8.7 (MC 1.19).zip", b"PK"), ("readme.txt", b"x")]);
        assert_eq!(unpack(outside, "", &["zip".into()]).unwrap(), [("armor statues v2.8.7 (MC 1.19).zip".to_string(), b"PK".to_vec())]);
        let inside = zip(&[("more/WALL.DAT", b"w"), ("deep.zip", b"x")]);
        let all = zip(&[("object/TREE.DAT", b"t"), ("scenario/Park.SC6", b"p"), ("track/Fast.td6", b"f"), ("setup.exe", b"e"), ("readme.txt", b"r"), ("pack.zip", &inside), ("broken.zip", b"no zip")]);
        let mut got: Vec<_> = unpack_to(all, "UCES_Zip.zip", &roots).unwrap().into_iter().map(|(r, n, _)| format!("{r}/{n}")).collect();
        got.sort();
        assert_eq!(got, ["objects/TREE.DAT", "objects/WALL.DAT", "scenarios/Park.SC6", "tracks/Fast.td6"]);
        let e = unpack_to(zip(&[("setup.exe", b"e")]), "a.zip", &roots).unwrap_err();
        assert!(e.starts_with("There is no dat or sc6 or td6 file"), "{e}");
        assert_eq!(unpack_to(vec![1], "one.td6", &roots).unwrap(), [("tracks".to_string(), "one.td6".to_string(), vec![1])]);
    }
}
