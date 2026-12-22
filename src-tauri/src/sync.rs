//! Backup and sync through an ordinary folder: one that Google Drive, Dropbox or a NAS already keeps in sync.
//!
//! What's in that folder (inside "OpenClient Backup"):
//!   devices/<computer>.json   everything one computer knows. Each computer only writes its own file,
//!                             so two computers can never damage each other's.
//!   files/ab/abcdef...        the saves themselves, named after their SHA-256 fingerprint.
//!
//! To sync, a computer reads everyone's file, lets the newest change win for each item, applies that
//! here, and writes the result to its own file.
//!
//! Things you can download again are never copied: we only keep what they are and where they came from.

use crate::model::*;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

type R<T> = Result<T, String>;
pub const FOLDER: &str = "OpenClient Backup";
const MAX_FILE: u64 = 64 << 20;
const KEEP_UNUSED: Duration = Duration::from_secs(30 * 24 * 3600);

// ---------------------------------------------------------------- what we remember

/// A value plus when it was last changed. When two computers disagree, the newest wins.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Timed<T> { pub time: i64, pub value: T }

impl<T: Clone + Serialize> Timed<T> {
    pub fn merge(&mut self, other: &Self) {
        // Same second? Then compare the contents, so that every computer picks the same one.
        let text = |t: &Self| serde_json::to_string(&t.value).unwrap_or_default();
        if other.time > self.time || (other.time == self.time && text(other) > text(self)) { *self = other.clone(); }
    }
}

fn merge_map<T: Clone + Serialize>(into: &mut BTreeMap<String, Timed<T>>, from: &BTreeMap<String, Timed<T>>) {
    for (k, v) in from { into.entry(k.clone()).and_modify(|x| x.merge(v)).or_insert_with(|| v.clone()); }
}

/// One save file. `sha` None means: it was deleted.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Entry { pub sha: Option<String>, pub size: u64 }
/// "folder/path/to/file" -> what's in it
pub type Files = BTreeMap<String, Timed<Entry>>;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct RepoEntry { pub input: String, pub title: String, pub present: bool }

/// Settings that make sense on every computer.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Shared {
    pub favorite: bool,
    pub prerelease: bool,
    pub develop_repo: String,
    pub auto_update: bool,
    pub no_backup: bool,
    pub appearance: Appearance,
    pub sgdb_id: Option<i64>,
    /// kind -> "https://..." (downloaded again) or "file:<sha>.png" (your own image, which is backed up)
    pub art: BTreeMap<String, String>,
    pub module_settings: serde_json::Value,
    pub save_dirs: BTreeMap<String, BTreeMap<String, String>>,
}

/// Settings that only fit one kind of system: a Windows program name means nothing on Linux.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PerOs { pub asset_match: Option<String>, pub executable: Option<String>, pub args: String, pub env: BTreeMap<String, String> }

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct BoxEntry {
    pub name: String,
    pub shared: Timed<Shared>,
    pub per_os: BTreeMap<String, Timed<PerOs>>,
    /// computer -> seconds played there. Each computer only counts its own, the total is the sum.
    pub playtime: BTreeMap<String, u64>,
    pub last_played: Option<i64>,
    /// Is it installed on the computer that wrote this file?
    pub installed: bool,
    /// Is there something to install at all? A sound set, for example, has nothing.
    pub app: bool,
    pub files: Files,
    /// Files that modules downloaded: not backed up, only remembered.
    pub fetched: BTreeMap<String, Timed<Fetched>>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Device { pub id: String, pub name: String, pub os: String }

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct DeviceFile {
    pub version: u32,
    pub device: Device,
    pub saved_at: i64,
    pub repos: BTreeMap<String, Timed<RepoEntry>>,
    pub boxes: BTreeMap<String, BoxEntry>,
}

/// Combines what all computers know. The order doesn't matter, the result is always the same.
pub fn merge(files: &[DeviceFile]) -> DeviceFile {
    let mut out = DeviceFile::default();
    for f in files {
        merge_map(&mut out.repos, &f.repos);
        for (id, b) in &f.boxes {
            let o = out.boxes.entry(id.clone()).or_default();
            if o.name.is_empty() { o.name = b.name.clone(); }
            o.shared.merge(&b.shared);
            merge_map(&mut o.per_os, &b.per_os);
            merge_map(&mut o.files, &b.files);
            merge_map(&mut o.fetched, &b.fetched);
            o.last_played = o.last_played.max(b.last_played);
            o.installed |= b.installed;
            o.app |= b.app;
            for (d, secs) in &b.playtime { let x = o.playtime.entry(d.clone()).or_default(); *x = (*x).max(*secs); }
        }
    }
    out
}

// ---------------------------------------------------------------- the backup folder

pub struct Store(pub PathBuf);

impl Store {
    /// Picking the backup folder itself works too, not just the folder around it.
    pub fn at(picked: &Path) -> Self {
        Self(if picked.file_name().is_some_and(|n| n == FOLDER) { picked.to_path_buf() } else { picked.join(FOLDER) })
    }

    fn e(&self, e: impl std::fmt::Display) -> String { format!("Problem with the backup folder {}: {e}", self.0.display()) }

    pub fn prepare(&self) -> R<()> {
        // A NAS or drive that isn't connected must not turn into a new, empty backup.
        if !self.0.parent().is_some_and(Path::is_dir) { return Err(self.e("it isn't available right now. Is the drive connected?")) }
        for d in ["devices", "files"] { fs::create_dir_all(self.0.join(d)).map_err(|e| self.e(e))?; }
        let note = self.0.join("README.txt");
        if !note.exists() { let _ = fs::write(note, "OpenClient keeps its backup here: saves, play time, and the list of your repositories.\nLeave the files as they are. OpenClient reads and writes them.\n"); }
        Ok(())
    }

    pub fn read(&self) -> R<Vec<DeviceFile>> {
        let mut out = vec![];
        for e in fs::read_dir(self.0.join("devices")).map_err(|e| self.e(e))?.flatten() {
            if !e.path().extension().is_some_and(|x| x == "json") { continue }
            // A half-synced file can't be read yet. Skip it now, it will be complete next time.
            let Some(d) = fs::read_to_string(e.path()).ok().and_then(|t| serde_json::from_str::<DeviceFile>(&t).ok()) else { continue };
            if d.version > 1 { return Err("This backup was made by a newer OpenClient. Update OpenClient on this computer first.".into()) }
            if d.version == 1 { out.push(d); }
        }
        Ok(out)
    }

    pub fn write(&self, d: &DeviceFile) -> R<()> {
        let text = serde_json::to_string(d).map_err(|e| self.e(e))?;
        put(&self.0.join("devices").join(format!("{}.json", d.device.id)), text.as_bytes()).map_err(|e| self.e(e))
    }

    fn path(&self, sha: &str) -> R<PathBuf> {
        if sha.len() != 64 || !sha.chars().all(|c| c.is_ascii_hexdigit()) { return Err(self.e("it contains something odd.")) }
        Ok(self.0.join("files").join(&sha[..2]).join(sha))
    }

    pub fn save(&self, sha: &str, data: &[u8]) -> R<()> {
        let p = self.path(sha)?;
        if fs::metadata(&p).is_ok_and(|m| m.len() == data.len() as u64) { return Ok(()) }
        put(&p, data).map_err(|e| self.e(e))
    }

    /// None = not there yet, or only half there (your cloud app may still be working on it).
    pub fn load(&self, sha: &str) -> Option<Vec<u8>> {
        fs::read(self.path(sha).ok()?).ok().filter(|d| crate::installer::sha256(d) == sha)
    }

    /// Deletes files that no computer has used for 30 days.
    pub fn clean(&self, all: &[DeviceFile]) {
        let used: HashSet<&str> = all.iter().flat_map(|d| d.boxes.values())
            .flat_map(|b| b.files.values().filter_map(|f| f.value.sha.as_deref())
                .chain(b.shared.value.art.values().filter_map(|a| a.strip_prefix("file:")?.split('.').next()))).collect();
        for d in fs::read_dir(self.0.join("files")).into_iter().flatten().flatten() {
            for f in fs::read_dir(d.path()).into_iter().flatten().flatten() {
                let old = f.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|a| a > KEEP_UNUSED);
                if old && !used.contains(&*f.file_name().to_string_lossy()) { let _ = fs::remove_file(f.path()); }
            }
        }
    }
}

/// Writes to a temporary file first, so nobody ever sees half a file.
fn put(p: &Path, data: &[u8]) -> io::Result<()> {
    if let Some(d) = p.parent() { fs::create_dir_all(d)?; }
    let mut tmp = p.as_os_str().to_owned();
    tmp.push(".openclient-tmp");
    fs::write(&tmp, data)?;
    fs::rename(&tmp, p).inspect_err(|_| { let _ = fs::remove_file(&tmp); })
}

// ---------------------------------------------------------------- which files count as saves

/// A folder with saves on this computer.
pub struct Folder {
    /// Its name in the backup, the same on every computer.
    pub key: String,
    pub root: PathBuf,
    pub include: Vec<Regex>,
    pub exclude: Vec<Regex>,
    /// Only for an app's own folder: the files that you or the app made. The rest came with the download.
    pub only: Option<HashSet<String>>,
}

/// "saves/**" and "*/level.dat" -> a regular expression. ** crosses folders, * doesn't.
pub fn glob(p: &str) -> Regex {
    let mut s = String::from("(?i)^");
    let mut rest = p;
    while !rest.is_empty() {
        if let Some(r) = rest.strip_prefix("**/") { s += "(.*/)?"; rest = r }
        else if let Some(r) = rest.strip_prefix("**") { s += ".*"; rest = r }
        else if let Some(r) = rest.strip_prefix('*') { s += "[^/]*"; rest = r }
        else { let c = rest.chars().next().unwrap(); s += &regex::escape(&c.to_string()); rest = &rest[c.len_utf8()..] }
    }
    Regex::new(&(s + "$")).unwrap()
}

/// Programs, archives and game data. These aren't saves, and may be somebody's copyright.
fn looks_like_content(name: &str) -> bool {
    let ext = name.rsplit_once('.').map(|x| x.1.to_lowercase()).unwrap_or_default();
    ["exe", "dll", "so", "dylib", "jar", "msi", "bat", "cmd", "com", "scr", "ps1", "vbs", "sh", "desktop", "appimage", "zip", "7z", "rar", "tar", "gz", "xz",
     "iso", "bin", "cue", "chd", "img", "rom", "nes", "sfc", "smc", "gb", "gbc", "gba", "nds", "3ds", "cia", "z64", "n64", "v64", "gcm", "wbfs", "rvz", "xci", "nsp",
     "pk3", "pk4", "pak", "wad", "vpk", "mpq", "bsa", "ba2", "grf"].contains(&ext.as_str())
}

/// Made by the app, but useless on another computer.
fn is_clutter(path: &str) -> bool {
    let low = path.to_lowercase();
    let mut parts: Vec<&str> = low.split('/').collect();
    let file = parts.pop().unwrap_or("");
    parts.iter().any(|d| ["log", "logs", "cache", "caches", "shadercache", "shader_cache", "crash", "crashes", "crashdumps", "temp", "tmp", "__pycache__"].contains(d))
        || [".log", ".dmp", ".tmp", ".lock", ".openclient-tmp"].iter().any(|e| file.ends_with(e)) || file == "desktop.ini" || file == ".ds_store" || file == "thumbs.db"
}

impl Folder {
    fn wants(&self, rel: &str) -> bool {
        safe(rel) && !is_clutter(rel) && !self.exclude.iter().any(|r| r.is_match(rel)) && (self.include.is_empty() || self.include.iter().any(|r| r.is_match(rel)))
    }
    /// A module may list such files by name in "include". Otherwise they stay on this computer.
    fn is_content(&self, rel: &str) -> bool { self.include.is_empty() && looks_like_content(rel) }
}

/// A path from the backup may never point outside its folder.
pub fn safe(rel: &str) -> bool {
    !rel.is_empty() && !rel.contains(['\\', ':', '\0']) && rel.split('/').all(|p| !p.is_empty() && p != "." && p != "..")
}

fn mtime(m: &fs::Metadata) -> i64 { m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs() as i64) }

/// What a file looked like on this computer after the last sync.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Seen { pub sha: String, pub size: u64, pub time: i64 }
pub type Known = BTreeMap<String, Seen>;

#[derive(Clone, Debug, Default, Serialize)]
pub struct Report {
    pub up: usize,
    pub down: usize,
    /// Changed on two computers. The newest was kept, the other one went to save-backups.
    pub conflicts: Vec<String>,
    /// In the backup, but the cloud app hasn't delivered it here yet.
    pub waiting: usize,
    /// Left out on purpose: too big, or looks like game data.
    pub skipped: Vec<String>,
}

/// Lists the saves on this computer, plus the files that must be left alone. `ignore` holds downloads by modules: path -> fingerprint.
fn scan(f: &Folder, known: &Known, ignore: &HashMap<PathBuf, String>, report: &mut Report) -> R<(BTreeMap<String, Seen>, HashSet<String>)> {
    fn walk(dir: &Path, depth: u32, out: &mut Vec<(PathBuf, fs::Metadata)>) -> io::Result<()> {
        if depth > 24 { return Ok(()) }
        for e in fs::read_dir(dir)? {
            let e = e?;
            let t = e.file_type()?;
            if t.is_dir() { walk(&e.path(), depth + 1, out)?; } else if t.is_file() { out.push((e.path(), e.metadata()?)); }
        }
        Ok(())
    }
    let mut all = vec![];
    // An unreadable folder must stop us: otherwise its files would look deleted.
    walk(&f.root, 0, &mut all).map_err(|e| format!("Can't read {}: {e}", f.root.display()))?;
    let (mut out, mut leave) = (BTreeMap::new(), HashSet::new());
    for (p, m) in all {
        let Some(rel) = p.strip_prefix(&f.root).ok().map(|r| r.to_string_lossy().replace('\\', "/")) else { continue };
        if !f.wants(&rel) || f.only.as_ref().is_some_and(|o| !o.contains(&rel)) { continue }
        let key = format!("{}/{rel}", f.key);
        let (size, time) = (m.len(), mtime(&m));
        if m.len() > MAX_FILE || f.is_content(&rel) { report.skipped.push(rel); leave.insert(key); continue }
        // Same size and date as last time? Then don't read the whole file again.
        let sha = match known.get(&key) {
            Some(k) if k.size == size && k.time == time => k.sha.clone(),
            _ => crate::installer::sha256_file(&p)?,
        };
        if ignore.get(&p) == Some(&sha) { leave.insert(key); continue }
        out.insert(key, Seen { sha, size, time });
    }
    Ok((out, leave))
}

/// Syncs the saves of one app. `files` holds what all computers know, and is updated with what's new here.
/// `stop` is asked before every change, so we never touch the saves of a game that just started.
pub fn sync_saves(
    folders: &[Folder], known: &mut Known, files: &mut Files, store: &Store, backups: &Path,
    ignore: &HashMap<PathBuf, String>, stop: &dyn Fn() -> bool,
) -> R<Report> {
    let mut rep = Report::default();
    let keep_dir = backups.join(now().to_string());
    // Before anything here is replaced or removed, a copy goes to save-backups.
    let keep = |key: &str, data: &[u8]| put(&keep_dir.join(key), data).map_err(|e| format!("Can't make a safety copy: {e}"));

    for f in folders {
        let prefix = format!("{}/", f.key);
        let (here, leave) = if f.root.is_dir() { scan(f, known, ignore, &mut rep)? } else { Default::default() };
        // All of them gone at once means a reinstall or an empty folder, not that you deleted every save.
        if !known.keys().any(|k| k.starts_with(&prefix) && here.contains_key(k)) { known.retain(|k, _| !k.starts_with(&prefix)); }

        let keys: HashSet<String> = here.keys().cloned().chain([&*files].iter().flat_map(|m| m.keys()).chain(known.keys()).filter(|k| k.starts_with(&prefix)).cloned()).collect();
        let mut keys: Vec<_> = keys.into_iter().collect();
        keys.sort();
        for key in keys {
            if stop() { return Ok(rep) }
            let rel = &key[prefix.len()..];
            if !f.wants(rel) || f.is_content(rel) || leave.contains(&key) { continue }
            let path = f.root.join(rel);
            let mine = here.get(&key);
            // It exists, but no longer counts as yours: an update of the app now ships this file. That's not a deletion.
            if mine.is_none() && known.contains_key(&key) && path.exists() { known.remove(&key); continue }
            let base = known.get(&key).map(|k| k.sha.clone());
            let theirs = files.get(&key).cloned();
            let (l, r) = (mine.map(|m| m.sha.clone()), theirs.as_ref().and_then(|t| t.value.sha.clone()));
            if l == r {
                match mine { Some(m) => { known.insert(key, m.clone()); } None => { known.remove(&key); } }
                continue;
            }
            let changed_here = l != base;
            let changed_there = theirs.is_some() && r != base;
            let push = match (changed_here, changed_there) {
                (_, false) => true,
                (false, true) => false,
                // Changed on both sides. A save always beats a deletion, and otherwise the newest one wins.
                (true, true) => match (mine, &r) {
                    (None, _) => false,
                    (_, None) => true,
                    (Some(m), Some(sha)) => {
                        let newest = m.time > theirs.as_ref().map_or(0, |t| t.time);
                        if newest { if let Some(d) = store.load(sha) { keep(&key, &d)?; } }
                        rep.conflicts.push(rel.to_string());
                        newest
                    }
                },
            };
            let after = theirs.as_ref().map_or(0, |t| t.time + 1); // our change came after what we knew
            if push {
                if let Some(m) = mine {
                    let data = fs::read(&path).map_err(|e| format!("Can't read {}: {e}", path.display()))?;
                    let sha = crate::installer::sha256(&data); // it may have changed a moment ago
                    store.save(&sha, &data)?;
                    let size = data.len() as u64;
                    files.insert(key.clone(), Timed { time: m.time.max(after), value: Entry { sha: Some(sha.clone()), size } });
                    known.insert(key, Seen { sha, size, time: m.time });
                } else {
                    files.insert(key.clone(), Timed { time: now().max(after), value: Entry::default() });
                    known.remove(&key);
                }
                rep.up += 1;
                continue;
            }
            let entry = theirs.unwrap();
            // Replacing a settings file that came with the app: `mine` is None then, but the file does exist.
            let old = fs::read(&path).ok();
            let Some(sha) = &entry.value.sha else {
                if let Some(o) = &old { keep(&key, o)?; }
                let _ = fs::remove_file(&path);
                known.remove(&key);
                rep.down += 1;
                continue;
            };
            let Some(data) = store.load(sha) else { rep.waiting += 1; continue };
            if escapes(&f.root, &path) { continue }
            if let Some(o) = &old { keep(&key, o)?; }
            put(&path, &data).map_err(|e| format!("Can't restore {}: {e}", path.display()))?;
            let when = UNIX_EPOCH + Duration::from_secs(entry.time.max(0) as u64);
            let _ = fs::File::options().write(true).open(&path).and_then(|x| x.set_modified(when));
            let time = fs::metadata(&path).map(|m| mtime(&m)).unwrap_or(entry.time);
            known.insert(key, Seen { sha: sha.clone(), size: data.len() as u64, time });
            rep.down += 1;
        }
    }
    prune(backups);
    Ok(rep)
}

/// Does a link inside the folder lead somewhere else? Then don't write through it.
pub fn escapes(root: &Path, path: &Path) -> bool {
    if path.is_symlink() { return true }
    let Some(parent) = path.ancestors().skip(1).find(|p| p.exists()) else { return true };
    if !parent.starts_with(root) { return !root.starts_with(parent) }
    match (fs::canonicalize(root), fs::canonicalize(parent)) { (Ok(r), Ok(p)) => !p.starts_with(r), _ => true }
}

/// Keeps the 10 newest safety copies.
fn prune(dir: &Path) {
    let mut v: Vec<_> = fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).collect();
    v.sort();
    for old in v.iter().rev().skip(10) { let _ = fs::remove_dir_all(old); }
}

// ---------------------------------------------------------------- finding cloud folders

#[derive(Serialize)]
pub struct Suggestion { pub name: String, pub path: String }

/// Folders of cloud apps that are installed on this computer.
pub fn cloud_folders() -> Vec<Suggestion> {
    let Some(home) = dirs::home_dir() else { return vec![] };
    let mut found: Vec<(&str, PathBuf)> = vec![];
    // Dropbox writes down where its folder is.
    let info = [dirs::data_local_dir().map(|d| d.join("Dropbox/info.json")), dirs::config_dir().map(|d| d.join("Dropbox/info.json")), Some(home.join(".dropbox/info.json"))];
    for i in info.into_iter().flatten() {
        let v: serde_json::Value = fs::read_to_string(i).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        for a in v.as_object().into_iter().flat_map(|o| o.values()) { if let Some(p) = a["path"].as_str() { found.push(("Dropbox", p.into())); } }
    }
    found.push(("Dropbox", home.join("Dropbox")));
    if OS == "windows" { for l in 'D'..='Z' { found.push(("Google Drive", format!("{l}:\\My Drive").into())); found.push(("Google Drive", format!("{l}:\\Mijn Drive").into())); } }
    for e in fs::read_dir(home.join("Library/CloudStorage")).into_iter().flatten().flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        if n.starts_with("GoogleDrive-") { for d in ["My Drive", "Mijn Drive"] { found.push(("Google Drive", e.path().join(d))); } }
        else if n.starts_with("Dropbox") { found.push(("Dropbox", e.path())); }
        else if n.starts_with("OneDrive") { found.push(("OneDrive", e.path())); }
    }
    for d in ["Google Drive/My Drive", "Google Drive"] { found.push(("Google Drive", home.join(d))); }
    if let Some(p) = std::env::var_os("OneDrive") { found.push(("OneDrive", p.into())); }
    found.push(("Nextcloud", home.join("Nextcloud")));
    let mut seen = HashSet::new();
    found.into_iter().filter(|(_, p)| p.is_dir() && seen.insert(p.clone()))
        .map(|(n, p)| Suggestion { name: n.into(), path: p.to_string_lossy().into_owned() }).collect()
}

/// A name you recognise in the list of computers.
pub fn device_name() -> String {
    std::env::var("COMPUTERNAME").ok()
        .or_else(|| fs::read_to_string("/etc/hostname").ok()).or_else(|| std::env::var("HOSTNAME").ok())
        .map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
        .unwrap_or_else(|| match OS { "macos" => "Mac", "windows" => "Windows PC", _ => "Linux PC" }.into())
}

/// Random enough to tell your computers apart.
pub fn new_id() -> String {
    let t = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    crate::installer::sha256(format!("{t}-{}-{}", std::process::id(), device_name()).as_bytes())[..12].to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A pretend computer with one save folder. All of them share the same backup folder.
    struct Pc { name: &'static str, dir: PathBuf, known: Known, cloud: PathBuf, include: Vec<Regex>, only: Option<HashSet<String>> }

    impl Pc {
        fn new(t: &Path, name: &'static str) -> Self {
            let (dir, cloud) = (t.join(name), t.join("cloud"));
            fs::create_dir_all(dir.join("game")).unwrap();
            fs::create_dir_all(&cloud).unwrap();
            Self { name, dir, known: Known::new(), cloud, include: vec![], only: None }
        }
        fn write(&self, p: &str, text: &str, time: u64) {
            let p = self.dir.join("game").join(p);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(&p, text).unwrap();
            fs::File::options().write(true).open(p).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(time)).unwrap();
        }
        fn read(&self, p: &str) -> Option<String> { fs::read_to_string(self.dir.join("game").join(p)).ok() }
        fn sync(&mut self) -> Report { self.sync_with(&HashMap::new()) }
        fn sync_with(&mut self, ignore: &HashMap<PathBuf, String>) -> Report {
            let store = Store::at(&self.cloud);
            store.prepare().unwrap();
            let mut all = merge(&store.read().unwrap());
            let f = Folder { key: "app".into(), root: self.dir.join("game"), include: self.include.clone(), exclude: vec![], only: self.only.clone() };
            let r = sync_saves(&[f], &mut self.known, &mut all.boxes.entry("g".into()).or_default().files, &store, &self.dir.join("backups"), ignore, &|| false).unwrap();
            all.version = 1;
            all.device.id = self.name.into();
            store.write(&all).unwrap();
            r
        }
        fn backups(&self) -> Vec<String> {
            fn walk(d: &Path, out: &mut Vec<String>) {
                for e in fs::read_dir(d).into_iter().flatten().flatten() { if e.path().is_dir() { walk(&e.path(), out) } else { out.push(fs::read_to_string(e.path()).unwrap()) } }
            }
            let mut v = vec![];
            walk(&self.dir.join("backups"), &mut v);
            v
        }
    }

    #[test]
    fn saves_travel_both_ways() {
        let t = tempfile::tempdir().unwrap();
        let (mut a, mut b) = (Pc::new(t.path(), "a"), Pc::new(t.path(), "b"));
        a.write("saves/1.sav", "level 1", 100);
        assert_eq!(a.sync().up, 1);
        assert_eq!(b.sync().down, 1);
        assert_eq!(b.read("saves/1.sav").unwrap(), "level 1");
        // The clock of b is behind: its later progress must still win.
        b.write("saves/1.sav", "level 2", 50);
        b.sync();
        a.sync();
        assert_eq!(a.read("saves/1.sav").unwrap(), "level 2");
        for p in [&mut a, &mut b] { let r = p.sync(); assert_eq!((r.up, r.down), (0, 0), "nothing left to do"); }
    }

    #[test]
    fn a_conflict_keeps_both_versions() {
        let t = tempfile::tempdir().unwrap();
        let (mut a, mut b) = (Pc::new(t.path(), "a"), Pc::new(t.path(), "b"));
        a.write("1.sav", "start", 100);
        a.sync();
        b.sync();
        a.write("1.sav", "from a", 300);
        b.write("1.sav", "from b", 200);
        a.sync();
        assert_eq!(b.sync().conflicts, ["1.sav"]);
        assert_eq!(b.read("1.sav").unwrap(), "from a");
        assert!(b.backups().contains(&"from b".to_string()));
        // And the other way round: ours is newer, theirs is kept.
        a.write("1.sav", "a again", 400);
        b.write("1.sav", "b again", 500);
        a.sync();
        b.sync();
        assert_eq!(b.read("1.sav").unwrap(), "b again");
        assert!(b.backups().contains(&"a again".to_string()));
    }

    #[test]
    fn deleting_one_save_syncs_but_losing_all_of_them_restores() {
        let t = tempfile::tempdir().unwrap();
        let (mut a, mut b) = (Pc::new(t.path(), "a"), Pc::new(t.path(), "b"));
        a.write("1.sav", "one", 100);
        a.write("2.sav", "two", 100);
        a.sync();
        b.sync();
        fs::remove_file(a.dir.join("game/1.sav")).unwrap();
        a.sync();
        b.sync();
        assert_eq!((b.read("1.sav"), b.read("2.sav").as_deref()), (None, Some("two")));
        assert!(b.backups().contains(&"one".to_string()), "a removed save can be found back");
        fs::remove_dir_all(b.dir.join("game")).unwrap(); // uninstalled
        b.sync();
        assert_eq!(b.read("2.sav").unwrap(), "two");
        assert_eq!(a.read("2.sav").unwrap(), "two");
    }

    #[test]
    fn leaves_out_what_can_be_downloaded_again() {
        let t = tempfile::tempdir().unwrap();
        let mut a = Pc::new(t.path(), "a");
        a.write("game.pak", "somebody's work", 1);
        a.write("tool.exe", "x", 1);
        a.write("logs/today.txt", "x", 1);
        a.write("shipped.txt", "came with the download", 1);
        a.write("plugin/x.js", "module download", 1);
        a.write("1.sav", "mine", 1);
        a.only = Some(["game.pak", "tool.exe", "logs/today.txt", "plugin/x.js", "1.sav"].map(String::from).into());
        let fetched = HashMap::from([(a.dir.join("game/plugin/x.js"), crate::installer::sha256(b"module download"))]);
        let r = a.sync_with(&fetched);
        assert_eq!(r.up, 1);
        assert_eq!(r.skipped.len(), 2);
        // A save that grew too big stays as it is. The older, smaller one from the backup must not replace it.
        fs::File::options().write(true).open(a.dir.join("game/1.sav")).unwrap().set_len(MAX_FILE + 1).unwrap();
        a.sync_with(&fetched);
        a.sync_with(&fetched);
        assert_eq!(fs::metadata(a.dir.join("game/1.sav")).unwrap().len(), MAX_FILE + 1);
        // But once you change a downloaded file yourself, it's yours.
        a.write("plugin/x.js", "changed by me", 2);
        assert_eq!(a.sync_with(&fetched).up, 1);
    }

    #[test]
    fn half_synced_and_malicious_backups_do_no_harm() {
        let t = tempfile::tempdir().unwrap();
        let (mut a, mut b) = (Pc::new(t.path(), "a"), Pc::new(t.path(), "b"));
        a.write("1.sav", "whole", 100);
        a.sync();
        let sha = crate::installer::sha256(b"whole");
        let blob = t.path().join("cloud").join(FOLDER).join("files").join(&sha[..2]).join(&sha);
        fs::write(&blob, "who").unwrap();
        assert_eq!(b.sync().waiting, 1);
        assert_eq!(b.read("1.sav"), None);
        a.known.clear();
        fs::write(&blob, "whole").unwrap();
        assert_eq!(b.sync().down, 1);

        let store = Store::at(&b.cloud);
        let mut evil = DeviceFile { version: 1, device: Device { id: "evil".into(), ..Default::default() }, ..Default::default() };
        let files = &mut evil.boxes.entry("g".into()).or_default().files;
        for k in ["app/../../evil.sav", "app//etc/x", "app/run.exe", "app/C:\\x"] { files.insert(k.into(), Timed { time: 9, value: Entry { sha: Some(sha.clone()), size: 5 } }); }
        store.write(&evil).unwrap();
        assert_eq!(b.sync().down, 0);
        assert!(!t.path().join("evil.sav").exists() && b.read("run.exe").is_none());
    }

    #[test]
    fn a_missing_drive_is_an_error_and_not_an_empty_backup() {
        assert!(Store::at(Path::new("/not/connected")).prepare().is_err());
    }

    #[test]
    fn playtime_adds_up_and_newest_settings_win() {
        let dev = |id: &str, secs, time, fav| {
            let mut d = DeviceFile { version: 1, device: Device { id: id.into(), ..Default::default() }, ..Default::default() };
            let b = d.boxes.entry("g".into()).or_default();
            b.playtime.insert(id.into(), secs);
            b.shared = Timed { time, value: Shared { favorite: fav, ..Default::default() } };
            d
        };
        let (a, b) = (dev("a", 60, 5, true), dev("b", 30, 9, false));
        for order in [[a.clone(), b.clone()], [b, a]] {
            let m = merge(&order);
            assert_eq!(m.boxes["g"].playtime.values().sum::<u64>(), 90);
            assert!(!m.boxes["g"].shared.value.favorite);
            // Syncing twice must not count anything twice.
            assert_eq!(merge(&[m.clone(), m.clone(), order[0].clone()]).boxes["g"].playtime.values().sum::<u64>(), 90);
        }
    }

    #[test]
    fn patterns() {
        assert!(glob("*/*minecraft/saves/**").is_match("Pack 1/.minecraft/saves/World/level.dat"));
        assert!(!glob("*/instance.cfg").is_match("a/b/instance.cfg"));
        assert!(glob("**/session.lock").is_match("a/b/session.lock") && glob("**/session.lock").is_match("session.lock"));
    }
}
