//! Downloads, checks, unpacks and swaps app versions.
//!
//! Every box has its own folder:
//!   current/   the version you play
//!   previous/  the version before it, kept for rollback
//!   staging/   where a new version is prepared; if anything fails, current/ was never touched
//!   current.files.json   which files the release shipped, to tell them apart from your saves

use crate::model::Asset;
use reqwest::{header, Client, StatusCode};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{Duration, UNIX_EPOCH},
};

type R<T> = Result<T, String>;
/// relative path -> (size, modified time) as shipped
type FileList = BTreeMap<String, (u64, u64)>;

fn io_err(what: &str) -> impl Fn(io::Error) -> String + '_ {
    move |e| format!("{what}: {e}")
}

/// Downloads to `part`. If an earlier attempt was cut off, asks the server for just the rest.
pub async fn download(http: &Client, asset: &Asset, part: &Path, progress: &(dyn Fn(u64, u64) + Send + Sync)) -> R<()> {
    fs::create_dir_all(part.parent().unwrap()).map_err(io_err("Can't create the download folder"))?;
    let mut have = fs::metadata(part).map(|m| m.len()).unwrap_or(0);
    if asset.size > 0 && have > asset.size {
        have = 0;
    }
    if have > 0 && have == asset.size {
        return Ok(());
    }
    let mut req = http.get(&asset.url).header(header::ACCEPT, "application/octet-stream");
    if have > 0 {
        req = req.header(header::RANGE, format!("bytes={have}-"));
    }
    let mut res = req.send().await.map_err(crate::repos::net)?;
    if res.status() == StatusCode::RANGE_NOT_SATISFIABLE {
        let _ = fs::remove_file(part);
        return Err("The unfinished download didn't fit any more, so it was removed. Try again.".into());
    }
    res = res.error_for_status().map_err(crate::repos::net)?;
    if res.headers().get(header::CONTENT_TYPE).and_then(|t| t.to_str().ok()).is_some_and(|t| t.starts_with("text/html")) {
        return Err("The site sent a web page instead of the file. Try again later.".into());
    }
    let resumed = res.status() == StatusCode::PARTIAL_CONTENT;
    if !resumed {
        have = 0; // the server ignored our question and sends the whole file
    }
    let mut out = OpenOptions::new().create(true).write(true).append(resumed).truncate(!resumed).open(part)
        .map_err(io_err("Can't write the download"))?;
    let total = if asset.size > 0 { asset.size } else { have + res.content_length().unwrap_or(0) };
    loop {
        // A stalled connection would otherwise wait forever.
        let chunk = tokio::time::timeout(Duration::from_secs(60), res.chunk()).await
            .map_err(|_| "The download stalled. Try again to continue where it stopped.".to_string())?
            .map_err(crate::repos::net)?;
        let Some(chunk) = chunk else { break };
        out.write_all(&chunk).map_err(io_err("Can't write the download"))?;
        have += chunk.len() as u64;
        progress(have, total);
    }
    out.sync_all().ok();
    if asset.size > 0 && have != asset.size {
        return Err("The download stopped early. Try again to continue where it stopped.".into());
    }
    Ok(())
}

pub fn sha256_file(path: &Path) -> R<String> {
    let mut f = File::open(path).map_err(io_err("Can't read the download"))?;
    let mut h = Sha256::new();
    let mut buf = vec![0; 1 << 16];
    loop {
        let n = f.read(&mut buf).map_err(io_err("Can't read the download"))?;
        if n == 0 { break }
        h.update(&buf[..n]);
    }
    Ok(hex(&h.finalize()))
}

pub fn sha256(data: &[u8]) -> String {
    hex(&Sha256::digest(data))
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Finds the hash for `name` in a checksum file ("<hash>  <file>" lines, or just the hash).
pub fn checksum_in(text: &str, name: &str) -> Option<String> {
    let is_hash = |s: &str| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit());
    let lines: Vec<Vec<&str>> = text.lines().map(|l| l.split_whitespace().collect::<Vec<_>>()).filter(|w| !w.is_empty()).collect();
    for w in &lines {
        if w.len() >= 2 && is_hash(w[0]) {
            let file = w[1].trim_start_matches('*');
            if file.rsplit('/').next() == Some(name) {
                return Some(w[0].to_lowercase());
            }
        }
    }
    match lines.as_slice() {
        [w] if w.len() == 1 && is_hash(w[0]) => Some(w[0].to_lowercase()),
        _ => None,
    }
}

/// Unpacks into `dest`. Both archive libraries refuse files that try to escape the folder.
pub fn extract(file: &Path, name: &str, dest: &Path) -> R<()> {
    let bad = |e: &dyn std::fmt::Display| format!("Can't unpack {name}: {e}");
    fs::create_dir_all(dest).map_err(|e| bad(&e))?;
    let f = File::open(file).map_err(|e| bad(&e))?;
    let low = name.to_lowercase();
    if low.ends_with(".zip") {
        zip::ZipArchive::new(f).map_err(|e| bad(&e))?.extract(dest).map_err(|e| bad(&e))
    } else if low.ends_with(".tar.gz") || low.ends_with(".tgz") {
        tar::Archive::new(flate2::read::GzDecoder::new(f)).unpack(dest).map_err(|e| bad(&e))
    } else if low.ends_with(".tar.xz") || low.ends_with(".txz") {
        tar::Archive::new(liblzma::read::XzDecoder::new(f)).unpack(dest).map_err(|e| bad(&e))
    } else if low.ends_with(".7z") {
        drop(f);
        un7z(file, dest).map_err(|e| bad(&e))
    } else {
        // A single program (AppImage or .exe). Only keep the last part of the name.
        let base = Path::new(name).file_name().ok_or("Strange file name.")?;
        let to = dest.join(base);
        fs::copy(file, &to).map_err(|e| bad(&e))?;
        make_executable(&to);
        Ok(())
    }
}

/// Some installers, like Firefox's, are a small program with a 7z behind it. This finds where the 7z starts.
fn start_of_7z(f: &mut File) -> io::Result<u64> {
    let mut head = vec![];
    Read::by_ref(f).take(4 << 20).read_to_end(&mut head)?;
    // The mark of a 7z, and the first number of its version. The small program can have the mark in its own code.
    let start = head.windows(7).position(|w| w == b"7z\xBC\xAF\x27\x1C\x00").unwrap_or(0) as u64;
    f.seek(SeekFrom::Start(start))
}

/// A file that seems to begin somewhere further on.
struct Later { file: File, start: u64 }
impl Read for Later { fn read(&mut self, b: &mut [u8]) -> io::Result<usize> { self.file.read(b) } }
impl Seek for Later {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let at = self.file.seek(match to { SeekFrom::Start(n) => SeekFrom::Start(n + self.start), other => other })?;
        at.checked_sub(self.start).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "before the start"))
    }
}

/// Like the others, but this library leaves checking the names to us.
fn un7z(file: &Path, dest: &Path) -> R<()> {
    let mut escaped = None;
    let mut f = File::open(file).map_err(|e| e.to_string())?;
    let start = start_of_7z(&mut f).map_err(|e| e.to_string())?;
    sevenz_rust2::decompress_with_extract_fn(Later { file: f, start }, dest, |entry, reader, _| {
        let rel = entry.name().replace('\\', "/");
        let rel = rel.trim_end_matches('/');
        if !crate::sync::safe(rel) { escaped = Some(rel.to_string()); return Ok(false) }
        let to = dest.join(rel);
        if entry.is_directory() { fs::create_dir_all(&to)?; return Ok(true) }
        if let Some(d) = to.parent() { fs::create_dir_all(d)?; }
        std::io::copy(reader, &mut File::create(&to)?)?;
        Ok(true)
    }).map_err(|e| e.to_string())?;
    match escaped { Some(n) => Err(format!("it contains a file with a strange name: {n}")), None => Ok(()) }
}

#[cfg(unix)]
pub fn make_executable(p: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(m) = fs::metadata(p) {
        let _ = fs::set_permissions(p, fs::Permissions::from_mode(m.permissions().mode() | 0o755));
    }
}
#[cfg(not(unix))]
pub fn make_executable(_: &Path) {}

/// Many archives wrap everything in one folder. Step into it.
fn content_root(dir: &Path) -> PathBuf {
    let v: Vec<_> = fs::read_dir(dir).into_iter().flatten().flatten().collect();
    match v.as_slice() {
        [one] if one.file_type().is_ok_and(|t| t.is_dir()) && !one.path().extension().is_some_and(|e| e == "app") => one.path(),
        _ => dir.to_path_buf(),
    }
}

fn list_files(root: &Path) -> FileList {
    fn walk(root: &Path, dir: &Path, out: &mut FileList) {
        for e in fs::read_dir(dir).into_iter().flatten().flatten() {
            let Ok(t) = e.file_type() else { continue };
            if t.is_dir() {
                walk(root, &e.path(), out);
            } else if let (Ok(m), Ok(rel)) = (e.path().symlink_metadata(), e.path().strip_prefix(root)) {
                let time = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
                out.insert(rel.to_string_lossy().replace('\\', "/"), (m.len(), time));
            }
        }
    }
    let mut out = FileList::new();
    walk(root, root, &mut out);
    out
}

/// Settings files that releases ship and people edit.
fn is_config(p: &str) -> bool {
    ["ini", "cfg", "conf", "toml", "yml", "yaml", "json", "xml", "txt"]
        .iter().any(|x| p.to_lowercase().ends_with(&format!(".{x}")))
}

/// Files in `dir` that belong to the user: anything the release didn't ship, plus edited settings files.
pub fn user_files(dir: &Path, list: &Path) -> Vec<String> {
    let shipped: FileList = fs::read_to_string(list).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    list_files(dir).into_iter()
        .filter(|(p, now)| match shipped.get(p) { None => true, Some(then) => then != now && is_config(p) })
        .map(|(p, _)| p)
        .collect()
}

pub struct BoxDir(pub PathBuf);

impl BoxDir {
    pub fn current(&self) -> PathBuf { self.0.join("current") }
    /// Settings and saves of the app. Outside "current", so an update never has to copy them.
    pub fn data(&self) -> PathBuf { self.0.join("data") }
    /// Your files from the program folder, waiting for the app to be installed again.
    fn kept(&self) -> PathBuf { self.0.join("kept") }
    fn previous(&self) -> PathBuf { self.0.join("previous") }
    pub fn list(&self, which: &str) -> PathBuf { self.0.join(format!("{which}.files.json")) }

    /// If the computer lost power halfway through a swap, put the old version back.
    pub fn recover(&self) {
        if !self.current().exists() && self.previous().exists() {
            let _ = fs::rename(self.previous(), self.current());
            let _ = fs::rename(self.list("previous"), self.list("current"));
        }
        let _ = fs::remove_dir_all(self.0.join("staging"));
    }

    /// Prepares the new version next to the old one, then swaps them with two quick renames.
    pub fn install(&self, file: &Path, asset: &str) -> R<()> {
        self.recover();
        let staging = self.0.join("staging");
        let result = (|| {
            extract(file, asset, &staging)?;
            let fresh = content_root(&staging);
            let shipped = serde_json::to_string(&list_files(&fresh)).map_err(|e| e.to_string())?;
            if self.current().exists() {
                for p in user_files(&self.current(), &self.list("current")) {
                    copy_file(&self.current().join(&p), &fresh.join(&p))?;
                }
                self.shelve_current()?;
            } else if self.kept().is_dir() {
                for p in list_files(&self.kept()).keys() { copy_file(&self.kept().join(p), &fresh.join(p))?; }
            }
            if let Err(e) = fs::rename(&fresh, self.current()) {
                self.recover();
                return Err(format!("Can't put the new version in place: {e}"));
            }
            let _ = fs::remove_dir_all(self.kept());
            fs::write(self.list("current"), shipped).map_err(io_err("Can't save the file list"))
        })();
        let _ = fs::remove_dir_all(&staging);
        result
    }

    /// Removes the program, but keeps everything that's yours.
    pub fn uninstall(&self) -> R<()> {
        let e = io_err("Can't uninstall it. Is the app still running?");
        if self.current().is_dir() {
            for p in user_files(&self.current(), &self.list("current")) {
                let (from, to) = (self.current().join(&p), self.kept().join(&p));
                fs::create_dir_all(to.parent().unwrap()).map_err(&e)?;
                fs::rename(from, to).map_err(&e)?;
            }
        }
        for d in ["current", "previous", "staging"] { let d = self.0.join(d); if d.exists() { fs::remove_dir_all(d).map_err(&e)?; } }
        for w in ["current", "previous"] { let _ = fs::remove_file(self.list(w)); }
        Ok(())
    }

    fn shelve_current(&self) -> R<()> {
        if self.previous().exists() {
            fs::remove_dir_all(self.previous()).map_err(io_err("Can't remove the old backup"))?;
        }
        fs::rename(self.current(), self.previous()).map_err(io_err("Can't replace the app. Is it still running?"))?;
        let _ = fs::rename(self.list("current"), self.list("previous"));
        Ok(())
    }

    /// Swaps current and previous. Newer saves come along; the older saves they replace
    /// are kept in save-backups/, so going back never destroys progress.
    pub fn rollback(&self) -> R<()> {
        if !self.previous().exists() {
            return Err("There is no previous version to go back to.".into());
        }
        let backup = self.0.join("save-backups").join(crate::model::now().to_string());
        for p in user_files(&self.current(), &self.list("current")) {
            let (from, to) = (self.current().join(&p), self.previous().join(&p));
            if to.exists() {
                copy_file(&to, &backup.join(&p))?;
            }
            copy_file(&from, &to)?;
        }
        let tmp = self.0.join("swap");
        let busy = io_err("Can't swap versions. Is the app still running?");
        fs::rename(self.current(), &tmp).map_err(&busy)?;
        if let Err(e) = fs::rename(self.previous(), self.current()) {
            let _ = fs::rename(&tmp, self.current());
            return Err(busy(e));
        }
        fs::rename(&tmp, self.previous()).map_err(&busy)?;
        let t = self.0.join("swap.json");
        let _ = fs::rename(self.list("current"), &t);
        let _ = fs::rename(self.list("previous"), self.list("current"));
        let _ = fs::rename(&t, self.list("previous"));
        Ok(())
    }
}

fn copy_file(from: &Path, to: &Path) -> R<()> {
    let e = |e: io::Error| format!("Can't keep your file {}: {e}", from.display());
    if let Some(p) = to.parent() {
        fs::create_dir_all(p).map_err(e)?;
    }
    let _ = fs::remove_file(to);
    #[cfg(unix)]
    if from.is_symlink() {
        return std::os::unix::fs::symlink(fs::read_link(from).map_err(e)?, to).map_err(e);
    }
    fs::copy(from, to).map(|_| ()).map_err(e)
}

/// The whole job: download to `part`, verify, unpack, swap. `published` is the hash the project gave us, if any.
/// Returns the file's own hash.
pub async fn install(
    http: &Client, dir: BoxDir, part: PathBuf, asset: &Asset, published: Option<String>, stage: &(dyn Fn(&str, u64, u64) + Send + Sync),
) -> R<String> {
    download(http, asset, &part, &|a, b| stage("Downloading", a, b)).await?;
    let name = asset.name.clone();
    stage("Unpacking", 1, 1);
    // Hashing and unpacking are heavy, so they run on a separate thread to keep the app responsive.
    tokio::task::spawn_blocking(move || {
        let hash = sha256_file(&part)?;
        if let Some(want) = published {
            if !want.eq_ignore_ascii_case(&hash) {
                let _ = fs::remove_file(&part);
                return Err(format!("SHA-256 check failed, so nothing was installed.\nExpected {want}\nGot      {hash}"));
            }
        }
        dir.install(&part, &name)?;
        let _ = fs::remove_file(&part);
        Ok(hash)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn zip_with(dir: &Path, files: &[(&str, &str)]) -> PathBuf {
        let p = dir.join("a.zip");
        let mut z = zip::ZipWriter::new(File::create(&p).unwrap());
        for (n, c) in files {
            z.start_file(*n, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(c.as_bytes()).unwrap();
        }
        z.finish().unwrap();
        p
    }
    fn read(d: &BoxDir, p: &str) -> String { fs::read_to_string(d.current().join(p)).unwrap_or_else(|_| "<missing>".into()) }

    #[test]
    fn unpacks_7z() {
        let t = tempfile::tempdir().unwrap();
        fs::create_dir_all(t.path().join("in/App-x64/Sys")).unwrap();
        fs::write(t.path().join("in/App-x64/App.exe"), vec![5; 100_000]).unwrap();
        fs::write(t.path().join("in/App-x64/Sys/a.ini"), "x").unwrap();
        let z = t.path().join("a.7z");
        sevenz_rust2::compress_to_path(t.path().join("in"), &z).unwrap();
        extract(&z, "App.7z", &t.path().join("out")).unwrap();
        // The same with a program in front, like an installer.
        let mut sfx = b"MZ some program".repeat(1000);
        sfx.extend(fs::read(&z).unwrap());
        fs::write(t.path().join("sfx"), sfx).unwrap();
        extract(&t.path().join("sfx"), "App.7z", &t.path().join("out2")).unwrap();
        assert_eq!(fs::read_to_string(t.path().join("out2/App-x64/Sys/a.ini")).unwrap(), "x");
        assert_eq!((fs::read(t.path().join("out/App-x64/App.exe")).unwrap().len(), fs::read_to_string(t.path().join("out/App-x64/Sys/a.ini")).unwrap().as_str()), (100_000, "x"));
    }

    #[test]
    fn update_keeps_saves_and_rollback_restores() {
        let t = tempfile::tempdir().unwrap();
        let d = BoxDir(t.path().join("box"));
        d.install(&zip_with(t.path(), &[("g/game", "one"), ("g/old.dat", "x"), ("g/options.ini", "default")]), "a.zip").unwrap();
        fs::create_dir_all(d.current().join("saves")).unwrap();
        fs::write(d.current().join("saves/1.sav"), "level 1").unwrap();
        fs::write(d.current().join("options.ini"), "changed by me").unwrap();

        d.install(&zip_with(t.path(), &[("g/game", "two"), ("g/options.ini", "default 2")]), "a.zip").unwrap();
        assert_eq!(read(&d, "game"), "two");
        assert_eq!(read(&d, "saves/1.sav"), "level 1");
        assert_eq!(read(&d, "options.ini"), "changed by me");
        assert_eq!(read(&d, "old.dat"), "<missing>", "files the new release dropped must not linger");

        fs::write(d.current().join("saves/1.sav"), "level 2!").unwrap();
        d.rollback().unwrap();
        assert_eq!(read(&d, "game"), "one");
        assert_eq!(read(&d, "saves/1.sav"), "level 2!");
        let b = fs::read_dir(d.0.join("save-backups")).unwrap().next().unwrap().unwrap().path();
        assert_eq!(fs::read_to_string(b.join("saves/1.sav")).unwrap(), "level 1");
        d.rollback().unwrap();
        assert_eq!(read(&d, "game"), "two");
    }

    #[test]
    fn uninstalling_keeps_your_files() {
        let t = tempfile::tempdir().unwrap();
        let d = BoxDir(t.path().join("box"));
        let z = zip_with(t.path(), &[("g/game", "one"), ("g/options.ini", "default")]);
        d.install(&z, "a.zip").unwrap();
        fs::create_dir_all(d.data()).unwrap();
        fs::write(d.data().join("world"), "w").unwrap();
        fs::write(d.current().join("1.sav"), "level 1").unwrap();
        d.uninstall().unwrap();
        assert!(!d.current().exists() && d.data().join("world").exists());
        d.install(&z, "a.zip").unwrap();
        assert_eq!((read(&d, "1.sav").as_str(), read(&d, "game").as_str()), ("level 1", "one"));
        assert!(!d.kept().exists());
    }

    #[test]
    fn broken_download_leaves_the_app_alone() {
        let t = tempfile::tempdir().unwrap();
        let d = BoxDir(t.path().join("box"));
        d.install(&zip_with(t.path(), &[("game", "one")]), "a.zip").unwrap();
        let junk = t.path().join("junk.zip");
        fs::write(&junk, "not a zip").unwrap();
        assert!(d.install(&junk, "junk.zip").is_err());
        assert_eq!(read(&d, "game"), "one");
    }

    #[test]
    fn recovers_from_a_crash_between_renames() {
        let t = tempfile::tempdir().unwrap();
        let d = BoxDir(t.path().join("box"));
        d.install(&zip_with(t.path(), &[("game", "one")]), "a.zip").unwrap();
        d.shelve_current().unwrap();
        d.recover();
        assert_eq!(read(&d, "game"), "one");
    }

    #[test]
    fn archives_cannot_write_outside_their_folder() {
        let t = tempfile::tempdir().unwrap();
        let z = zip_with(t.path(), &[("../../evil.txt", "x")]);
        let _ = extract(&z, "a.zip", &t.path().join("deep/er/out"));
        assert!(!t.path().join("deep/evil.txt").exists() && !t.path().join("evil.txt").exists());
    }

    #[test]
    fn reads_checksum_files() {
        let h = "a".repeat(64);
        assert_eq!(checksum_in(&format!("{}  other\n{h} *dist/app.zip\n", "b".repeat(64)), "app.zip"), Some(h.clone()));
        assert_eq!(checksum_in(&h, "app.zip"), Some(h));
        assert_eq!(checksum_in("nothing here", "app.zip"), None);
    }

    #[tokio::test]
    async fn resumes_a_download() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/f", l.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut buf = [0; 2048];
            let n = s.read(&mut buf).unwrap();
            s.write_all(b"HTTP/1.1 206 Partial Content\r\nContent-Length: 5\r\nConnection: close\r\n\r\nworld").unwrap();
            String::from_utf8_lossy(&buf[..n]).to_lowercase()
        });
        let t = tempfile::tempdir().unwrap();
        let part = t.path().join("x.part");
        fs::write(&part, "hello").unwrap();
        let a = Asset { name: "f".into(), url, size: 10, digest: None };
        download(&Client::builder().no_proxy().build().unwrap(), &a, &part, &|_, _| {}).await.unwrap();
        assert!(server.join().unwrap().contains("range: bytes=5-"));
        assert_eq!(fs::read_to_string(part).unwrap(), "helloworld");
    }
}
