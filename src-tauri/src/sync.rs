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
//! Without a cloud app, drive.rs keeps such a folder the same as your Google Drive.
//!
//! Things you can download again are never copied: we only keep what they are and where they came from.

use crate::model::*;
use regex::Regex;
use sha2::{Digest, Sha256};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

type R<T> = Result<T, String>;
pub const FOLDER: &str = "OpenClient Backup";
const KEEP_UNUSED: Duration = Duration::from_secs(7 * 24 * 3600);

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
    pub hide_playing: bool,
    pub contained: Option<bool>,
    pub own_shelf: Option<String>,
    pub appearance: Appearance,
    pub sgdb_id: Option<i64>,
    pub no_art: bool,
    /// The link of the newest version, see pasted.rs.
    pub pasted: Option<String>,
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
    /// Which computer made the latest save, and when. Only for showing it.
    pub saved: Timed<String>,
    /// What you chose to back up, and what not.
    pub items: Items,
    /// computer -> which module (Module::fingerprint) you turned on there. Empty = it's off.
    pub modules: BTreeMap<String, Timed<String>>,
    /// Did you pick this one in the module browser? Time 0 = written by an older version, that doesn't say.
    pub picked: Timed<bool>,
    /// system -> a copy of the whole program, see programs.rs
    pub programs: BTreeMap<String, Timed<crate::model::ProgramCopy>>,
    /// For a tile that a module added. Empty = it was taken away.
    pub shortcut: Timed<Option<Shortcut>>,
}
/// "folder/world" -> yes or no
pub type Items = BTreeMap<String, Timed<bool>>;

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
    pub collections: crate::collections::Collections,
    /// API keys, only if you switched that on for this computer. `merge` leaves them out on purpose,
    /// so other computers never pass them on, and they're gone from the backup once you switch it off.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub keys: BTreeMap<String, Timed<String>>,
}

/// Combines what all computers know. The order doesn't matter, the result is always the same.
pub fn merge(files: &[DeviceFile]) -> DeviceFile {
    let mut out = DeviceFile::default();
    for f in files {
        merge_map(&mut out.repos, &f.repos);
        out.collections.merge(&f.collections);
        for (id, b) in &f.boxes {
            let o = out.boxes.entry(id.clone()).or_default();
            if o.name.is_empty() { o.name = b.name.clone(); }
            o.shared.merge(&b.shared);
            merge_map(&mut o.per_os, &b.per_os);
            merge_map(&mut o.files, &b.files);
            merge_map(&mut o.fetched, &b.fetched);
            merge_map(&mut o.items, &b.items);
            merge_map(&mut o.programs, &b.programs);
            merge_map(&mut o.modules, &b.modules);
            o.shortcut.merge(&b.shortcut);
            o.picked.merge(&b.picked);
            o.saved.merge(&b.saved);
            o.last_played = o.last_played.max(b.last_played);
            o.installed |= b.installed;
            o.app |= b.app;
            for (d, secs) in &b.playtime { let x = o.playtime.entry(d.clone()).or_default(); *x = (*x).max(*secs); }
        }
    }
    out
}

/// Is this thing in the backup part of that repo? A side repo's apps are called "<repo>--<app>".
pub fn belongs(id: &str, repo: &str) -> bool { id == repo || id.strip_prefix(repo).is_some_and(|r| r.starts_with("--")) }

/// Screenshots, settings, and what modules keep for themselves are in the backup too, but you wouldn't call them a save.
fn is_save(key: &str) -> bool {
    let low = key.to_lowercase();
    let parts: Vec<&str> = low.split('/').collect();
    let (dirs, file) = (&parts[..parts.len() - 1], parts[parts.len() - 1]);
    !dirs.iter().any(|d| ["config", "configs", "settings", "gamesettings", "profiles", "screenshot", "screenshots", "textures", "resourcepacks", "shaderpacks", "mods", ".index"].contains(d))
        && !parts.windows(2).any(|w| w[0] == "openclient" && w[1] != "saves")
        && ![".ini", ".cfg", ".conf", ".toml", ".png", ".jpg", ".log"].iter().any(|e| file.ends_with(e))
}

/// Short text that changes when anything about the files of an app changes, on any computer. The lists of your computers
/// are the index of the backup: with this, one look at them tells which apps have something new.
pub fn print(e: Option<&BoxEntry>) -> String {
    e.filter(|e| !e.files.is_empty() || !e.items.is_empty()).map_or(String::new(), |e| crate::installer::sha256(serde_json::to_string(&(&e.files, &e.items)).unwrap_or_default().as_bytes()))
}

/// When the latest save was made.
pub fn latest_save(files: &Files) -> Option<i64> { files.iter().filter(|(k, f)| f.value.sha.is_some() && is_save(k)).map(|(_, f)| f.time).max() }

impl BoxEntry {
    /// The latest save, for on the screen. Backups from older versions don't say which computer made it.
    pub fn show_save(&self, name: impl Fn(&str) -> Option<String>) -> serde_json::Value {
        let Some(time) = latest_save(&self.files) else { return serde_json::Value::Null };
        let device = Some(&self.saved).filter(|s| s.time >= time).and_then(|s| name(&s.value));
        serde_json::json!({ "time": time, "device": device })
    }
}

impl DeviceFile {
    /// Apps from your other computers don't come here by themselves: they wait in the "In your cloud" list until you
    /// choose them (`want`). A repo without apps, like one with only sounds, has nothing to choose, so it does come.
    pub fn repo_comes(&self, repo: &str, want: &HashSet<String>) -> bool {
        let mut apps = false;
        for (id, b) in self.boxes.iter().filter(|(id, _)| belongs(id, repo)) {
            if want.contains(id) || (!b.app && b.shortcut.time == 0 && b.picked.value) { return true }
            apps |= b.app;
        }
        !apps
    }
    /// The same for one thing out of a side repo.
    pub fn box_comes(&self, id: &str, want: &HashSet<String>) -> bool { want.contains(id) || !self.boxes.get(id).is_some_and(|b| b.app) }
}

// ---------------------------------------------------------------- the backup folder

/// The folder, and your Google Drive if that's what is behind it.
pub struct Store(pub PathBuf, pub Option<std::sync::Arc<crate::drive::Drive>>);

impl Store {
    /// Picking the backup folder itself works too, not just the folder around it.
    pub fn at(picked: &Path) -> Self {
        Self(if picked.file_name().is_some_and(|n| n == FOLDER) { picked.to_path_buf() } else { picked.join(FOLDER) }, None)
    }

    fn e(&self, e: impl std::fmt::Display) -> String { format!("Problem with the backup folder {}: {e}", self.0.display()) }

    pub fn prepare(&self) -> R<()> {
        if self.1.is_some() { return ["devices", "files"].iter().try_for_each(|d| fs::create_dir_all(self.0.join(d))).map_err(|e| self.e(e)) }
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
        let to = self.0.join("devices").join(format!("{}.json", d.device.id));
        put(&to, text.as_bytes()).map_err(|e| self.e(e))?;
        #[cfg(unix)]
        if !d.keys.is_empty() { use std::os::unix::fs::PermissionsExt; let _ = fs::set_permissions(&to, fs::Permissions::from_mode(0o600)); }
        Ok(())
    }

    pub fn path(&self, sha: &str) -> R<PathBuf> {
        if sha.len() != 64 || !sha.chars().all(|c| c.is_ascii_hexdigit()) { return Err(self.e("it contains something odd.")) }
        Ok(self.0.join("files").join(&sha[..2]).join(sha))
    }

    /// Is it already in the backup?
    pub fn has(&self, sha: &str, size: u64) -> bool {
        self.path(sha).is_ok_and(|p| fs::metadata(p).is_ok_and(|m| m.len() == size)) || self.1.as_ref().is_some_and(|d| d.has(sha, size))
    }

    /// Where it is in the folder. With Google Drive it's downloaded first if needed.
    fn find(&self, sha: &str) -> R<Option<PathBuf>> {
        let p = self.path(sha)?;
        if p.is_file() { return Ok(Some(p)) }
        Ok(match &self.1 { Some(d) if d.fetch_now(sha, &p)? => Some(p), _ => None })
    }

    pub fn save(&self, sha: &str, data: &[u8]) -> R<()> {
        let p = self.path(sha)?;
        if self.has(sha, data.len() as u64) { return Ok(()) }
        put(&p, data).map_err(|e| self.e(e))
    }

    /// None = not there yet, or only half there (your cloud app may still be working on it).
    pub fn load(&self, sha: &str) -> Option<Vec<u8>> {
        fs::read(self.find(sha).ok()??).ok().filter(|d| crate::installer::sha256(d) == sha)
    }

    pub fn size(&self, sha: &str) -> Option<u64> { fs::metadata(self.path(sha).ok()?).ok().map(|m| m.len()) }

    /// Gives a save to another backup. Not there (yet)? Then there's nothing to give.
    pub fn hand_over(&self, sha: &str, to: &Store) -> R<()> {
        let (a, b) = (self.path(sha)?, to.path(sha)?);
        if !a.is_file() { return Ok(()) }
        let tmp = beside(&b);
        fs::create_dir_all(b.parent().unwrap()).map_err(|e| to.e(e))?;
        // Your cloud app may still be busy with this one. Only a whole save counts.
        if copy_hashed(&a, &tmp).map_err(|e| to.e(e))?.0 != sha { let _ = fs::remove_file(&tmp); return Ok(()) }
        fs::rename(&tmp, &b).map_err(|e| to.e(e))
    }

    /// Copies a file into the backup, piece by piece, so size doesn't matter. Returns its real fingerprint:
    /// it may have changed since we looked.
    pub fn add(&self, from: &Path, sha: &str, size: u64) -> R<(String, u64)> {
        if self.has(sha, size) { return Ok((sha.into(), size)) }
        let tmp = self.0.join("files").join(format!("{sha}.openclient-tmp"));
        let (sha, size) = copy_hashed(from, &tmp).map_err(|e| self.e(e))?;
        let to = self.path(&sha)?;
        fs::create_dir_all(to.parent().unwrap()).and_then(|_| fs::rename(&tmp, to)).map_err(|e| self.e(e))?;
        Ok((sha, size))
    }

    /// Copies a file out of the backup to `to`. False = it isn't completely there yet.
    fn get(&self, sha: &str, to: &Path) -> io::Result<bool> {
        let Some(from) = self.find(sha).map_err(io::Error::other)? else { return Ok(false) };
        fs::create_dir_all(to.parent().unwrap())?;
        let whole = copy_hashed(&from, to)?.0 == sha;
        if !whole { let _ = fs::remove_file(to); }
        Ok(whole)
    }

    /// Deletes files that no computer has used for a week. That's long enough to get an older save back by hand,
    /// and short enough to keep the backup of a big Minecraft world from growing without end.
    pub fn clean(&self, all: &[DeviceFile]) {
        let used: HashSet<&str> = all.iter().flat_map(|d| d.boxes.values())
            .flat_map(|b| b.files.values().filter_map(|f| f.value.sha.as_deref())
                .chain(b.shared.value.art.values().filter_map(|a| a.strip_prefix("file:")?.split('.').next())))
            .chain(all.iter().flat_map(|d| d.collections.all.values()).filter_map(|c| c.value.cover.strip_prefix("file:"))).collect();
        if let Some(d) = &self.1 { return d.clean(&used, now() - KEEP_UNUSED.as_secs() as i64) }
        for d in fs::read_dir(self.0.join("files")).into_iter().flatten().flatten() {
            for f in fs::read_dir(d.path()).into_iter().flatten().flatten() {
                let old = f.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|a| a > KEEP_UNUSED);
                if old && !used.contains(&*f.file_name().to_string_lossy()) { let _ = fs::remove_file(f.path()); }
            }
        }
    }
}

fn copy_hashed(from: &Path, to: &Path) -> io::Result<(String, u64)> {
    use io::{Read, Write};
    let (mut src, mut dst, mut h, mut n) = (fs::File::open(from)?, fs::File::create(to)?, Sha256::new(), 0);
    let mut buf = vec![0; 1 << 20];
    loop {
        let k = src.read(&mut buf)?;
        if k == 0 { break }
        dst.write_all(&buf[..k])?;
        h.update(&buf[..k]);
        n += k as u64;
    }
    Ok((h.finalize().iter().map(|x| format!("{x:02x}")).collect(), n))
}

fn beside(p: &Path) -> PathBuf { let mut s = p.as_os_str().to_owned(); s.push(".openclient-tmp"); s.into() }

/// Writes to a temporary file first, so nobody ever sees half a file.
fn put(p: &Path, data: &[u8]) -> io::Result<()> {
    if let Some(d) = p.parent() { fs::create_dir_all(d)?; }
    let tmp = beside(p);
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
    /// What can be switched on and off separately: pattern, number of folders deep, title.
    pub items: Vec<(Regex, usize, String)>,
    /// Files that only count when you added them yourself: pattern, and the folder beside them with the lists.
    pub by_hand: Vec<(Regex, String)>,
    /// How deep to look for the things that no pattern matches.
    pub depth: usize,
}

/// Something with its own switch in the backup settings.
#[derive(Clone, Debug, Serialize)]
pub struct Item { pub id: String, pub title: String, pub size: u64, pub files: usize, pub on: Option<bool> }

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
pub fn looks_like_content(name: &str) -> bool {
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
    pub fn wants(&self, rel: &str) -> bool {
        safe(rel) && !is_clutter(rel) && !self.exclude.iter().any(|r| r.is_match(rel)) && (self.include.is_empty() || self.include.iter().any(|r| r.is_match(rel)))
    }
    /// A module may list such files by name in "include". Otherwise they stay on this computer.
    /// Which item a file belongs to: its id and title. Items are folders; loose files belong to the folder they're in.
    pub fn item(&self, rel: &str) -> (String, String) {
        let parts: Vec<&str> = rel.split('/').collect();
        for (re, n, title) in &self.items {
            if parts.len() <= *n || self.is_list(rel) { continue }
            let path = parts[..*n].join("/");
            if !re.is_match(&path) { continue }
            let (first, last) = (parts[0], parts[n - 1]);
            // "World: Skyblock (My Pack)", or just "Screenshots (My Pack)" if there's only one of them
            let own = re.as_str().ends_with("[^/]*$");
            let of = if *n > 1 && first != last && re.as_str().starts_with("(?i)^[^/]*/") { format!(" ({first})") } else { String::new() };
            return (format!("{}/{path}", self.key), if own { format!("{title}: {last}{of}") } else { format!("{title}{of}") });
        }
        let path = parts[..self.depth.min(parts.len() - 1)].join("/");
        let title = if path.is_empty() { "Loose files".into() } else if self.items.is_empty() { path.clone() } else { format!("{path}: everything else") };
        (format!("{}/{path}", self.key), title)
    }
    /// Is this one of the lists themselves? Those are always part of "everything else".
    fn is_list(&self, rel: &str) -> bool { self.by_hand.iter().any(|(_, l)| rel.contains(&format!("/{l}/")) || rel.starts_with(&format!("{l}/"))) }
    /// Can this file be downloaded again, because the app has it on a list? `read` remembers lists we already read.
    fn is_listed(&self, rel: &str, read: &mut HashMap<String, Vec<String>>) -> bool {
        if self.is_list(rel) { return false }
        let (dir, name) = rel.rsplit_once('/').unwrap_or(("", rel));
        let Some((_, lists)) = self.by_hand.iter().find(|(re, _)| re.is_match(rel)) else { return false };
        let texts = read.entry(format!("{dir}/{lists}")).or_insert_with(|| {
            fs::read_dir(self.root.join(dir).join(lists)).into_iter().flatten().flatten()
                .filter(|e| e.metadata().is_ok_and(|m| m.is_file() && m.len() < 1 << 20))
                .filter_map(|e| fs::read_to_string(e.path()).ok()).collect()
        });
        // Switched off mods have another name than on the list.
        let name = name.strip_suffix(".disabled").unwrap_or(name);
        texts.iter().any(|t| t.contains(&format!("\"{name}\"")) || t.contains(&format!("'{name}'")))
    }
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
    /// Which files those are.
    pub lost: Vec<String>,
    /// Left out on purpose: it looks like game data.
    pub skipped: Vec<String>,
    /// New and large, so you decide.
    pub ask: Vec<Item>,
}

struct Found { rel: String, path: PathBuf, size: u64, time: i64 }

/// The part of a pattern before the first star: "saves/a*" -> "saves/a".
fn starts(re: &Regex) -> String {
    let s = re.as_str().trim_start_matches("(?i)^").trim_end_matches('$');
    let end = ["(.*/)?", ".*", "[^/]*"].iter().filter_map(|w| s.find(w)).min().unwrap_or(s.len());
    s[..end].replace('\\', "").to_lowercase()
}

/// Every file in the folder that could be a save.
fn walk(f: &Folder) -> R<Vec<Found>> {
    // A folder where nothing can count isn't opened at all. Some have thousands of files, like a game that was unpacked.
    let first: Vec<String> = f.include.iter().map(starts).collect();
    let skip = |rel: &str| {
        let (dir, any) = (format!("{}/", rel.to_lowercase()), format!("{rel}/\u{1}"));
        is_clutter(&any) || f.exclude.iter().any(|r| r.as_str().ends_with(".*$") && r.is_match(&any)) || (!first.is_empty() && !first.iter().any(|p| p.starts_with(&dir) || dir.starts_with(p.as_str())))
    };
    fn deeper(root: &Path, dir: &Path, depth: u32, skip: &dyn Fn(&str) -> bool, out: &mut Vec<Found>) -> io::Result<()> {
        if depth > 24 { return Ok(()) }
        for e in fs::read_dir(dir)? {
            let e = e?;
            let (t, path) = (e.file_type()?, e.path());
            if t.is_dir() { if !path.strip_prefix(root).is_ok_and(|r| skip(&r.to_string_lossy().replace('\\', "/"))) { deeper(root, &path, depth + 1, skip, out)?; } }
            else if t.is_file() {
                let m = e.metadata()?;
                if let Ok(rel) = path.strip_prefix(root) { out.push(Found { rel: rel.to_string_lossy().replace('\\', "/"), size: m.len(), time: mtime(&m), path }); }
            }
        }
        Ok(())
    }
    let mut all = vec![];
    if !f.root.is_dir() { return Ok(all) }
    // An unreadable folder must stop us: otherwise its files would look deleted.
    deeper(&f.root, &f.root, 0, &skip, &mut all).map_err(|e| format!("Can't read {}: {e}", f.root.display()))?;
    let mut read = HashMap::new();
    all.retain(|x| f.wants(&x.rel) && !f.is_listed(&x.rel, &mut read) && f.only.as_ref().is_none_or(|o| o.contains(&x.rel)));
    Ok(all)
}

/// Adds up the size of every item. `ignore`: downloads by modules, which aren't backed up.
fn totals(f: &Folder, all: &[Found], choice: &Items, ignore: &HashMap<PathBuf, String>) -> Vec<Item> {
    let mut out: BTreeMap<String, Item> = BTreeMap::new();
    for x in all.iter().filter(|x| !f.is_content(&x.rel) && !ignore.contains_key(&x.path)) {
        let (id, title) = f.item(&x.rel);
        let on = choice.get(&id).map(|c| c.value);
        let i = out.entry(id.clone()).or_insert(Item { id, title, size: 0, files: 0, on });
        i.size += x.size;
        i.files += 1;
    }
    out.into_values().collect()
}

/// Everything you can switch on or off for an app.
pub fn list_items(folders: &[Folder], choice: &Items, ignore: &HashMap<PathBuf, String>) -> R<Vec<Item>> {
    let mut out = vec![];
    for f in folders { out.extend(totals(f, &walk(f)?, choice, ignore)); }
    Ok(out)
}

/// The rules for one sync.
pub struct Job<'a> {
    pub store: &'a Store,
    /// Where safety copies go.
    pub backups: &'a Path,
    /// Downloads by modules: path -> fingerprint
    pub ignore: &'a HashMap<PathBuf, String>,
    /// New items larger than this wait for your decision.
    pub limit: u64,
    /// What you deleted from inside OpenClient, so there's no doubt that you meant it.
    pub deleted: &'a [PathBuf],
    /// Asked before every change, so we never touch the saves of a game that just started.
    pub stop: &'a dyn Fn() -> bool,
    /// Not in the backup? Then this computer may have the same file somewhere else.
    pub search: &'a dyn Fn(&str, &Entry) -> Option<PathBuf>,
}

/// Syncs the saves of one app. `files` and `items` hold what all computers know, and are updated with what's new here.
pub fn sync_saves(folders: &[Folder], known: &mut Known, files: &mut Files, items: &mut Items, job: &Job) -> R<Report> {
    let Job { store, backups, ignore, limit, deleted, stop, search } = *job;
    let mut rep = Report::default();
    let keep_dir = backups.join(now().to_string());
    // Before anything here is replaced or removed, it goes to save-backups.
    let keep = |key: &str, p: &Path| -> R<()> {
        if !p.is_file() { return Ok(()) }
        let to = keep_dir.join(key);
        fs::create_dir_all(to.parent().unwrap()).and_then(|_| fs::copy(p, to)).map(|_| ()).map_err(|e| format!("Can't make a safety copy: {e}"))
    };

    for f in folders {
        let prefix = format!("{}/", f.key);
        let all = walk(f)?;

        // First decide per item. Something new is backed up by itself, unless it's large: then we ask you, once.
        for i in totals(f, &all, items, ignore) {
            if i.on.is_some() { continue }
            let there = files.iter().any(|(k, v)| v.value.sha.is_some() && k.strip_prefix(&prefix).is_some_and(|r| f.item(r).0 == i.id));
            // Time 1: a choice that you made yourself, on any computer, always counts for more.
            if there || i.size <= limit { items.insert(i.id, Timed { time: 1, value: true }); } else { rep.ask.push(i); }
        }
        let asked: HashSet<&String> = rep.ask.iter().map(|i| &i.id).collect();
        let on = |rel: &str| { let id = f.item(rel).0; !asked.contains(&id) && items.get(&id).is_none_or(|c| c.value) };
        // Switched off: forget it, without treating it as deleted. Every computer keeps what it has.
        let off = |k: &String| k.strip_prefix(&prefix).is_some_and(|r| safe(r) && !on(r));
        files.retain(|k, _| !off(k));
        known.retain(|k, _| !off(k));
        // The same for what turned out to be on a list: it no longer needs a copy, but nobody deleted it.
        let mut read = HashMap::new();
        let mut listed = |k: &String| k.strip_prefix(&prefix).is_some_and(|r| safe(r) && f.is_listed(r, &mut read));
        files.retain(|k, _| !listed(k));
        known.retain(|k, _| !listed(k));

        let (mut here, mut leave) = (BTreeMap::new(), HashSet::new());
        for x in all {
            let key = format!("{prefix}{}", x.rel);
            if !on(&x.rel) { leave.insert(key); continue }
            if f.is_content(&x.rel) { rep.skipped.push(x.rel); leave.insert(key); continue }
            // Same size and date as last time? Then don't read the whole file again.
            let sha = match known.get(&key) {
                Some(k) if k.size == x.size && k.time == x.time => k.sha.clone(),
                _ => crate::installer::sha256_file(&x.path)?,
            };
            if ignore.get(&x.path) == Some(&sha) { leave.insert(key); continue }
            here.insert(key, Seen { sha, size: x.size, time: x.time });
        }
        // Deleted on purpose: say so in the backup, also if it was the last one.
        let on_purpose: Vec<String> = known.keys().chain(files.keys()).filter(|k| k.strip_prefix(&prefix).is_some_and(|r| safe(r) && { let p = f.root.join(r); !p.exists() && deleted.iter().any(|d| p.starts_with(d)) })).cloned().collect();
        for k in on_purpose {
            known.remove(&k);
            if let Some(t) = files.get_mut(&k).filter(|t| t.value.sha.is_some()) { *t = Timed { time: now().max(t.time + 1), value: Entry::default() }; rep.up += 1; }
        }
        // All of them gone at once means a reinstall or an empty folder, not that you deleted every save.
        if !known.keys().any(|k| k.starts_with(&prefix) && here.contains_key(k)) { known.retain(|k, _| !k.starts_with(&prefix)); }

        let keys: HashSet<String> = here.keys().chain(files.keys()).chain(known.keys()).filter(|k| k.starts_with(&prefix)).cloned().collect();
        let mut keys: Vec<_> = keys.into_iter().collect();
        keys.sort();
        for key in keys {
            if stop() { return Ok(rep) }
            let rel = &key[prefix.len()..];
            if !f.wants(rel) || f.is_content(rel) || leave.contains(&key) || !on(rel) { continue }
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
                        if newest { store.get(sha, &keep_dir.join(&key)).map_err(|e| format!("Can't make a safety copy: {e}"))?; }
                        rep.conflicts.push(rel.to_string());
                        newest
                    }
                },
            };
            let after = theirs.as_ref().map_or(0, |t| t.time + 1); // our change came after what we knew
            if push {
                if let Some(m) = mine {
                    let (sha, size) = store.add(&path, &m.sha, m.size)?;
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
            let Some(sha) = &entry.value.sha else {
                keep(&key, &path)?;
                let _ = fs::remove_file(&path);
                known.remove(&key);
                rep.down += 1;
                continue;
            };
            if escapes(&f.root, &path) { continue }
            let bad = |e: io::Error| format!("Can't restore {}: {e}", path.display());
            let tmp = beside(&path);
            if !store.get(sha, &tmp).map_err(bad)? {
                // Put it back in the backup, so your other computers get it too.
                let found = search(&key, &entry.value).is_some_and(|p| store.add(&p, sha, entry.value.size).is_ok());
                if !found || !store.get(sha, &tmp).map_err(bad)? { rep.waiting += 1; rep.lost.push(key); continue }
            }
            // This may also replace a settings file that came with the app.
            keep(&key, &path)?;
            let when = UNIX_EPOCH + Duration::from_secs(entry.time.max(0) as u64);
            let _ = fs::File::options().write(true).open(&tmp).and_then(|x| x.set_modified(when));
            fs::rename(&tmp, &path).inspect_err(|_| { let _ = fs::remove_file(&tmp); }).map_err(bad)?;
            let m = fs::metadata(&path).map_err(bad)?;
            known.insert(key, Seen { sha: sha.clone(), size: m.len(), time: mtime(&m) });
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

    #[test]
    fn knows_the_latest_save_and_who_made_it() {
        let f = |time, sha: Option<&str>| Timed { time, value: Entry { sha: sha.map(Into::into), size: 1 } };
        let mut b = BoxEntry { files: [("data/slot1.sav".into(), f(10, Some("a"))), ("data/slot2.sav".into(), f(20, Some("b"))), ("data/gone.sav".into(), f(90, None)),
            ("data/ScreenShots/x.png".into(), f(80, Some("c"))), ("data/Config/x.dat".into(), f(70, Some("d"))), ("user/OpenClient/setups/pc.json".into(), f(60, Some("e")))].into(), ..Default::default() };
        let name = |id: &str| (id == "deck").then(|| "Steam Deck".to_string());
        assert_eq!(b.show_save(name), serde_json::json!({ "time": 20, "device": null }), "an older version didn't write down who");
        b.saved = Timed { time: 20, value: "deck".into() };
        assert_eq!(b.show_save(name)["device"], "Steam Deck");
        b.files.insert("user/OpenClient/saves/1/x".into(), f(30, Some("f")));
        assert_eq!(b.show_save(name), serde_json::json!({ "time": 30, "device": null }), "never the wrong computer");
        assert_eq!(BoxEntry::default().show_save(name), serde_json::Value::Null);
    }

    #[test]
    fn apps_from_the_backup_wait_until_you_choose_them() {
        let mut m = DeviceFile::default();
        let mut put = |id: &str, app, picked| { m.boxes.insert(id.into(), BoxEntry { app, picked: Timed { time: 1, value: picked }, ..Default::default() }); };
        put("me-game", true, false);
        put("me-side--dolphin", true, true);
        put("me-side--prism", true, true);
        put("me-mix--app", true, true);
        put("me-mix--sounds", false, true);
        let (none, one): (HashSet<String>, HashSet<String>) = (HashSet::new(), ["me-side--dolphin".to_string()].into());
        assert!(!m.repo_comes("me-game", &none) && !m.repo_comes("me-side", &none));
        assert!(m.repo_comes("me-side", &one) && !m.repo_comes("me-game", &one));
        assert!(m.box_comes("me-side--dolphin", &one) && !m.box_comes("me-side--prism", &one), "only the one you chose");
        assert!(m.repo_comes("me-mix", &none) && m.box_comes("me-mix--sounds", &none) && !m.box_comes("me-mix--app", &none), "a sound set isn't an app");
        assert!(m.repo_comes("me-empty", &none), "nothing to choose");
        assert!(!belongs("me-game2", "me-game"));
    }

    /// A pretend computer with one save folder. All of them share the same backup folder.
    struct Pc { name: &'static str, dir: PathBuf, known: Known, cloud: PathBuf, include: Vec<Regex>, only: Option<HashSet<String>>, limit: u64, deleted: Vec<PathBuf>, choose: Vec<(&'static str, bool)> }

    impl Pc {
        fn new(t: &Path, name: &'static str) -> Self {
            let (dir, cloud) = (t.join(name), t.join("cloud"));
            fs::create_dir_all(dir.join("game")).unwrap();
            fs::create_dir_all(&cloud).unwrap();
            Self { name, dir, known: Known::new(), cloud, include: vec![], only: None, limit: 1000, deleted: vec![], choose: vec![] }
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
            let f = Folder { key: "app".into(), root: self.dir.join("game"), include: self.include.clone(), exclude: vec![], only: self.only.clone(), items: vec![(glob("worlds/*"), 2, "World".into())], by_hand: vec![(glob("mods/*.jar*"), ".index".into())], depth: 1 };
            let b = all.boxes.entry("g".into()).or_default();
            for (id, on) in self.choose.drain(..) { b.items.insert(id.into(), Timed { time: 50, value: on }); }
            let r = sync_saves(&[f], &mut self.known, &mut b.files, &mut b.items, &Job { store: &store, backups: &self.dir.join("backups"), ignore, limit: self.limit, deleted: &self.deleted, stop: &|| false, search: &|_, e| fs::read_dir(self.dir.join("elsewhere")).ok()?.flatten().map(|f| f.path()).find(|p| crate::installer::sha256_file(p).ok() == e.sha) }).unwrap();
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
    fn does_not_open_folders_where_nothing_counts() {
        let t = tempfile::tempdir().unwrap();
        for p in ["screenshots/a.png", "screenshots/deep/b.png", "extracted/x/big", "cache/c", "Saves/one/main", "saves-old/x", "mods/m/f", "loose"] { let p = t.path().join(p); fs::create_dir_all(p.parent().unwrap()).unwrap(); fs::write(p, "x").unwrap(); }
        let go = |inc: &[&str], exc: &[&str]| { let f = Folder { key: "d".into(), root: t.path().into(), include: inc.iter().map(|p| glob(p)).collect(), exclude: exc.iter().map(|p| glob(p)).collect(), only: None, items: vec![], by_hand: vec![], depth: 1 }; let mut v: Vec<_> = walk(&f).unwrap().into_iter().map(|x| x.rel).collect(); v.sort(); v };
        // The same answer as looking everywhere and then choosing.
        assert_eq!(go(&["screenshots/**"], &[]), ["screenshots/a.png", "screenshots/deep/b.png"]);
        assert_eq!(go(&["saves/*/main", "loose"], &[]), ["Saves/one/main", "loose"]);
        assert_eq!(go(&["**/main"], &[]), ["Saves/one/main"]);
        assert_eq!(go(&[], &["extracted/**", "mods/*/f", "screenshots/deep/**"]), ["Saves/one/main", "loose", "saves-old/x", "screenshots/a.png"]);
        assert_eq!(starts(&glob("my.saves/a*/b")), "my.saves/a");
        #[cfg(unix)]
        { use std::os::unix::fs::PermissionsExt; fs::set_permissions(t.path().join("extracted"), fs::Permissions::from_mode(0o000)).unwrap(); assert_eq!(go(&["loose"], &[]), ["loose"]); fs::set_permissions(t.path().join("extracted"), fs::Permissions::from_mode(0o755)).unwrap(); }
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
        // But once you change a downloaded file yourself, it's yours.
        a.write("plugin/x.js", "changed by me", 2);
        assert_eq!(a.sync_with(&fetched).up, 1);
    }

    #[test]
    fn large_new_things_wait_for_your_choice() {
        let t = tempfile::tempdir().unwrap();
        let (mut a, mut b) = (Pc::new(t.path(), "a"), Pc::new(t.path(), "b"));
        a.write("worlds/Small/level.dat", "x", 1);
        a.write("worlds/Huge/r.mca", &"x".repeat(2000), 1);
        let r = a.sync();
        assert_eq!(r.ask.iter().map(|i| (i.id.as_str(), i.title.as_str(), i.size)).collect::<Vec<_>>(), [("app/worlds/Huge", "World: Huge", 2000)]);
        b.sync();
        assert!(b.read("worlds/Small/level.dat").is_some() && b.read("worlds/Huge/r.mca").is_none());
        // Accepted: also when something large is added to it later.
        a.choose = vec![("app/worlds/Huge", true)];
        a.write("worlds/Huge/r2.mca", &"y".repeat(9000), 1);
        assert_eq!(a.sync().ask.len(), 0);
        b.sync();
        assert_eq!(b.read("worlds/Huge/r2.mca").unwrap().len(), 9000);
        // The same for something that started small.
        a.write("worlds/Small/r.mca", &"z".repeat(9000), 1);
        assert_eq!(a.sync().ask.len(), 0);
    }

    #[test]
    fn switching_something_off_deletes_nothing() {
        let t = tempfile::tempdir().unwrap();
        let (mut a, mut b) = (Pc::new(t.path(), "a"), Pc::new(t.path(), "b"));
        a.write("worlds/One/level.dat", "one", 1);
        a.write("worlds/Two/level.dat", "two", 1);
        a.sync();
        b.sync();
        a.choose = vec![("app/worlds/One", false)];
        a.sync();
        b.sync();
        a.sync();
        for p in [&a, &b] { assert_eq!((p.read("worlds/One/level.dat").as_deref(), p.read("worlds/Two/level.dat").as_deref()), (Some("one"), Some("two")), "{}", p.name); }
        let all = merge(&Store::at(&a.cloud).read().unwrap());
        b.sync();
        assert!(all.boxes["g"].files.keys().filter(|k| k.contains("One")).count() <= 1);
        // On again: it comes back into the backup.
        a.choose = vec![("app/worlds/One", true)];
        a.write("worlds/One/level.dat", "one more", 9);
        a.sync();
        b.sync();
        assert_eq!(b.read("worlds/One/level.dat").unwrap(), "one more");
    }

    #[test]
    fn only_files_that_you_added_yourself_are_copied() {
        let t = tempfile::tempdir().unwrap();
        let (mut a, mut b) = (Pc::new(t.path(), "a"), Pc::new(t.path(), "b"));
        a.include = vec![glob("mods/*.jar*"), glob("mods/.index/**")];
        b.include = a.include.clone();
        a.write("mods/own.jar", "own", 1);
        a.write("mods/shop.jar", "shop", 1);
        a.write("mods/off.jar.disabled", "off", 1);
        a.write("mods/.index/shop.pw.toml", "filename = 'shop.jar'", 1);
        a.write("mods/.index/off.pw.toml", "filename = \"off.jar\"", 1);
        a.sync();
        b.sync();
        assert_eq!(b.read("mods/own.jar").as_deref(), Some("own"));
        assert!(!b.dir.join("game/mods/shop.jar").exists() && !b.dir.join("game/mods/off.jar.disabled").exists(), "these can be downloaded again");
        assert!(b.dir.join("game/mods/.index/shop.pw.toml").exists());
        // Recognized later: the backup lets go of it, and nobody loses the file.
        a.write("mods/.index/own.pw.toml", "filename = 'own.jar'", 2);
        a.sync();
        b.sync(); // gets the list now, and only uses it the next time
        b.sync();
        assert_eq!((a.read("mods/own.jar").as_deref(), b.read("mods/own.jar").as_deref()), (Some("own"), Some("own")));
        assert!(!a.known.keys().chain(b.known.keys()).any(|k| k.ends_with("own.jar")), "no longer in the backup");
    }

    #[test]
    fn deleting_the_last_one_on_purpose_really_deletes_it() {
        let t = tempfile::tempdir().unwrap();
        let (mut a, mut b) = (Pc::new(t.path(), "a"), Pc::new(t.path(), "b"));
        a.write("worlds/Only/level.dat", "x", 1);
        a.sync();
        b.sync();
        fs::remove_dir_all(a.dir.join("game/worlds/Only")).unwrap();
        a.deleted = vec![a.dir.join("game/worlds/Only")];
        a.sync();
        assert!(a.read("worlds/Only/level.dat").is_none(), "it doesn't come back");
        b.sync();
        assert!(b.read("worlds/Only/level.dat").is_none() && b.backups().contains(&"x".to_string()));
        // Making a new one with the same name works as usual.
        a.deleted.clear();
        a.write("worlds/Only/level.dat", "new", 5);
        a.sync();
        b.sync();
        assert_eq!(b.read("worlds/Only/level.dat").unwrap(), "new");
    }

    #[test]
    fn a_save_that_is_missing_from_the_backup_comes_back() {
        let t = tempfile::tempdir().unwrap();
        let (mut a, mut b) = (Pc::new(t.path(), "a"), Pc::new(t.path(), "b"));
        a.write("park.sav", "my park", 100);
        a.sync();
        let sha = crate::installer::sha256(b"my park");
        let blob = t.path().join("cloud").join(FOLDER).join("files").join(&sha[..2]).join(&sha);
        fs::remove_file(&blob).unwrap();
        let r = b.sync();
        assert_eq!((r.waiting, r.lost.len()), (1, 1));
        // b still has it, in a folder that the app used before.
        fs::create_dir_all(b.dir.join("elsewhere")).unwrap();
        fs::write(b.dir.join("elsewhere/old.sav"), "my park").unwrap();
        fs::write(b.dir.join("elsewhere/other.sav"), "not this").unwrap();
        let r = b.sync();
        assert_eq!((r.waiting, r.down), (0, 1));
        assert_eq!(b.read("park.sav").as_deref(), Some("my park"));
        assert_eq!(fs::read(&blob).unwrap(), b"my park");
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
