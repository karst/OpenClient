//! Apps that were already on this computer before you added them to OpenClient.
//!
//! A side repo says where an app normally keeps its files, and what it's called when it's installed (`BeforeDef`).
//! This looks for those, moves your saves and settings to the app's own folder in OpenClient, and removes the old app.
//!
//! The order matters: copy, check, and only then remove anything. If copying fails, everything is put back.

use crate::{settings::{self, Diff, Pick}, model::{BeforeDef, OS}, rpc::{self, Place}, sync::{glob, safe}};
use regex::Regex;
use serde::Serialize;
use std::{fs, path::{Path, PathBuf}, process::Command, time::SystemTime};

type R<T> = Result<T, String>;

/// An app that's installed outside of OpenClient.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Program {
    pub id: String,
    pub name: String,
    pub version: String,
    /// "silent": without questions. "ask": its own uninstaller opens. "hand": your system has to do it.
    pub how: &'static str,
    /// The program and its options that uninstall it.
    #[serde(skip)]
    pub run: Option<(PathBuf, String)>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Found {
    pub folders: Vec<PathBuf>,
    pub files: usize,
    pub size: u64,
    /// Files that are also in OpenClient, but different.
    pub both: usize,
    /// Files that OpenClient doesn't have yet.
    pub new: usize,
    /// Settings that are different.
    pub settings: usize,
    pub programs: Vec<Program>,
}

impl Found { pub fn is_empty(&self) -> bool { self.new + self.both + self.settings == 0 && !self.programs.iter().any(|p| p.how != "hand") } }

struct Item { from: PathBuf, rel: String, size: u64, link: bool }

// ------------------------------------------------------------------ the old files

/// Folders of the system itself, or of OpenClient, can never be moved. Only something inside them.
fn allowed(from: &Path, ours: &[PathBuf]) -> bool {
    let Some(home) = dirs::home_dir() else { return false };
    let known: Vec<PathBuf> = [Some(home.clone()), dirs::document_dir(), dirs::desktop_dir(), dirs::download_dir(), dirs::data_dir(), dirs::data_local_dir(), dirs::config_dir(), dirs::cache_dir()].into_iter().flatten().collect();
    let secret = [".ssh", ".gnupg", ".aws", ".mozilla", ".password-store"];
    from.is_absolute() && !from.components().any(|c| matches!(c, std::path::Component::ParentDir))
        && known.iter().any(|k| from.starts_with(k) && from != k)
        && !known.iter().any(|k| k.starts_with(from))
        && !from.strip_prefix(&home).is_ok_and(|r| r.components().count() < 2 || secret.iter().any(|s| r.starts_with(s)))
        && !ours.iter().any(|o| from.starts_with(o) || o.starts_with(from))
        && fs::symlink_metadata(from).is_ok_and(|m| m.is_dir())
}

/// Old folders on this computer, with where their files go inside {data}.
fn folders(d: &BeforeDef, at: &Place, ours: &[PathBuf]) -> Vec<(PathBuf, String)> {
    let mut out: Vec<(PathBuf, String)> = vec![];
    for f in d.folders.get(OS).into_iter().flatten().filter(|f| f.to.is_empty() || safe(&f.to)) {
        let Some(p) = rpc::expand(&f.from, at).filter(|p| allowed(p, ours)) else { continue };
        if !out.iter().any(|(o, _)| p.starts_with(o) || o.starts_with(&p)) { out.push((p, f.to.clone())); }
    }
    out
}

fn walk(dir: &Path, rel: &str, skip: &[Regex], out: &mut Vec<Item>) -> std::io::Result<()> {
    for e in fs::read_dir(dir)? {
        let e = e?;
        let name = e.file_name().to_string_lossy().into_owned();
        let rel = if rel.is_empty() { name } else { format!("{rel}/{name}") };
        if skip.iter().any(|s| s.is_match(&rel)) { continue }
        let (kind, meta) = (e.file_type()?, e.metadata()?);
        if kind.is_dir() { walk(&e.path(), &rel, skip, out)?; continue }
        out.push(Item { from: e.path(), rel, size: meta.len(), link: kind.is_symlink() });
    }
    Ok(())
}

fn items(d: &BeforeDef, list: &[(PathBuf, String)]) -> R<Vec<Item>> {
    let skip: Vec<Regex> = d.skip.iter().map(|s| glob(s)).collect();
    let (mut out, mut names) = (vec![], std::collections::HashSet::new());
    for (dir, to) in list {
        let mut some = vec![];
        walk(dir, "", &skip, &mut some).map_err(|e| format!("Can't read {}: {e}", dir.display()))?;
        for mut i in some {
            if !to.is_empty() { i.rel = format!("{to}/{}", i.rel); }
            if skip.iter().any(|s| s.is_match(&i.rel)) { continue }
            // Two old folders with the same file: the folder that's first in the list is the best one.
            if names.insert(i.rel.clone()) { out.push(i); }
        }
    }
    Ok(out)
}

fn seconds(p: &Path) -> Option<u64> { fs::metadata(p).ok()?.modified().ok()?.duration_since(SystemTime::UNIX_EPOCH).ok().map(|t| t.as_secs()) }

/// The same size and date is enough: a copy keeps its date. Otherwise compare what's in it.
fn same(a: &Path, b: &Path) -> bool { len(a).is_some() && len(a) == len(b) && (seconds(a).zip(seconds(b)).is_some_and(|(x, y)| x.abs_diff(y) <= 2) || equal(a, b)) }

fn len(p: &Path) -> Option<u64> { fs::metadata(p).map(|m| m.len()).ok() }

fn equal(a: &Path, b: &Path) -> bool {
    len(a).is_some() && len(a) == len(b) && crate::installer::sha256_file(a).ok() == crate::installer::sha256_file(b).ok()
}

/// What is there from before? `data` is where it would go.
pub fn look(d: &BeforeDef, at: &Place, data: &Path, ours: &[PathBuf]) -> Found {
    let mut out = Found { programs: programs(d, ours), ..Default::default() };
    for one in folders(d, at, ours) {
        // A folder that can't be read, or has nothing in it, isn't worth a question.
        let Ok(list) = items(d, std::slice::from_ref(&one)) else { continue };
        if list.is_empty() { continue }
        out.files += list.len();
        out.size += list.iter().map(|i| i.size).sum::<u64>();
        for i in &list {
            if let Some(old) = old_settings(d, i, at, data) { out.settings += settings::diff(&d.settings, &i.rel, read(&data.join(&i.rel)).as_deref(), &old, false).len(); continue }
            let to = data.join(&i.rel);
            if fs::symlink_metadata(&to).is_err() { out.new += 1; } else if !i.link && !arrived(&i.from, &to) { out.both += 1; }
        }
        out.folders.push(one.0);
    }
    out
}

/// A text file that isn't too large to be settings.
fn read(p: &Path) -> Option<String> { if fs::metadata(p).ok()?.len() > 1 << 20 { return None } fs::read_to_string(p).ok() }

fn is_compared(d: &BeforeDef, rel: &str) -> bool { is_settings(Path::new(rel)) && d.settings.files.iter().any(|g| glob(g).is_match(rel)) }

/// The text of an old settings file that we compare per setting. Paths to the old folder point to the new one.
fn old_settings(d: &BeforeDef, i: &Item, at: &Place, data: &Path) -> Option<String> {
    if i.link || !is_compared(d, &i.rel) { return None }
    Some(with_new_paths(&read(&i.from)?, &declared(d, at), data))
}

/// The old folders, also if they're gone now.
fn declared(d: &BeforeDef, at: &Place) -> Vec<(PathBuf, String)> { d.folders.get(OS).into_iter().flatten().filter_map(|f| Some((rpc::expand(&f.from, at)?, f.to.clone()))).collect() }

/// Every setting that's different in the old app.
pub fn compare(d: &BeforeDef, at: &Place, data: &Path, ours: &[PathBuf]) -> R<Vec<Diff>> {
    Ok(items(d, &folders(d, at, ours))?.iter().filter_map(|i| Some((i, old_settings(d, i, at, data)?))).flat_map(|(i, old)| settings::diff(&d.settings, &i.rel, read(&data.join(&i.rel)).as_deref(), &old, false)).collect())
}

/// Where OpenClient's own settings files go before they change. Next to it are those of the old app.
const MINE: &str = "openclient";

/// Settings that were kept when you moved an app in: the newest folder that has some, and if they're surely the old app's.
fn kept(d: &BeforeDef, saved: &Path) -> Option<(PathBuf, bool, Vec<String>)> {
    let mut all: Vec<PathBuf> = fs::read_dir(saved).ok()?.flatten().filter(|e| e.file_name().to_string_lossy().starts_with("moved-")).map(|e| e.path()).collect();
    all.sort();
    all.into_iter().rev().find_map(|p| {
        let mut found = vec![];
        walk(&p, "", &[], &mut found).ok()?;
        let list: Vec<String> = found.into_iter().map(|i| i.rel).filter(|r| is_compared(d, r)).collect();
        (!list.is_empty()).then(|| { let sure = p.join(MINE).is_dir(); (p, sure, list) })
    })
}
pub fn can_redo(d: &BeforeDef, saved: &Path) -> bool { !d.settings.files.is_empty() && kept(d, saved).is_some() }

/// Compares what the app uses now with what was kept. The answer also says if that's surely from the old app.
pub fn compare_kept(d: &BeforeDef, at: &Place, data: &Path, saved: &Path) -> Option<(bool, Vec<Diff>)> {
    let (dir, sure, list) = kept(d, saved)?;
    Some((sure, list.iter().filter_map(|r| Some((r, with_new_paths(&read(&dir.join(r))?, &declared(d, at), data)))).flat_map(|(r, t)| settings::diff(&d.settings, r, read(&data.join(r)).as_deref(), &t, !sure)).collect()))
}

/// Uses the picked settings from what was kept. The files as they are now go to `backup` first.
pub fn redo(d: &BeforeDef, at: &Place, data: &Path, saved: &Path, backup: &Path, picks: &[Pick]) -> R<usize> {
    let (dir, _, list) = kept(d, saved).ok_or("There are no settings from before.")?;
    let mut n = 0;
    for r in &list {
        let Some(other) = read(&dir.join(r)) else { continue };
        let (to, some) = (data.join(r), picks.iter().filter(|p| p.file == *r).count());
        if some == 0 { continue }
        let now = read(&to).unwrap_or_default();
        if to.exists() { copy(&to, &backup.join(r))?; }
        crate::modnet::write(&to, settings::merge(&now, &with_new_paths(&other, &declared(d, at), data), r, picks).as_bytes())?;
        n += some;
    }
    Ok(n)
}

/// Empties all settings files, so the app starts with its standard settings. Saves stay.
/// Not deleting them: a sync would think they got lost, and bring them back.
pub fn reset(d: &BeforeDef, data: &Path, backup: &Path) -> R<usize> {
    let mut found = vec![];
    if data.is_dir() { walk(data, "", &[], &mut found).map_err(|e| e.to_string())?; }
    let list: Vec<Item> = found.into_iter().filter(|i| !i.link && i.size > 0 && is_compared(d, &i.rel)).collect();
    for i in &list { copy(&i.from, &backup.join(&i.rel))?; }
    for i in &list { crate::modnet::write(&i.from, b"")?; }
    Ok(list.len())
}

/// Which file wins if it's in both places. The other one always goes to `save-backups`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Rule { Newest, Mine, Old }
impl Rule {
    pub fn parse(s: &str) -> Option<Rule> { match s { "newest" => Some(Rule::Newest), "mine" => Some(Rule::Mine), "old" => Some(Rule::Old), _ => None } }
}

#[derive(Debug, Default, PartialEq)]
pub struct Moved { pub files: usize, pub kept: usize, pub settings: usize, pub folders: Vec<PathBuf> }

/// Copies one file, checks the copy, and keeps its date.
fn copy(from: &Path, to: &Path) -> R<()> {
    let bad = |e: std::io::Error| match e.raw_os_error() {
        Some(28 | 112) => "There isn't enough space left on that drive.".to_string(),
        _ => format!("Can't copy {}: {e}", from.display()),
    };
    fs::create_dir_all(to.parent().ok_or("Strange path.")?).map_err(bad)?;
    let mut half = to.as_os_str().to_owned();
    half.push(".openclient-tmp");
    let half = PathBuf::from(half);
    let meta = fs::metadata(from).map_err(bad)?;
    let done = fs::copy(from, &half).map_err(bad).and_then(|n| {
        // Large files are only checked by size, or this would take twice as long.
        if n != meta.len() || (n < 64 << 20 && !equal(from, &half)) { return Err(format!("The copy of {} isn't the same as the original.", from.display())) }
        #[cfg(windows)]
        { let mut p = fs::metadata(&half).map_err(bad)?.permissions(); if p.readonly() { #[allow(clippy::permissions_set_readonly_false)] p.set_readonly(false); let _ = fs::set_permissions(&half, p); } }
        if let Ok(t) = meta.modified() { let _ = fs::File::options().write(true).open(&half).and_then(|f| f.set_modified(t)); }
        fs::rename(&half, to).map_err(bad)
    });
    if done.is_err() { let _ = fs::remove_file(&half); }
    done
}

#[cfg(unix)]
fn link(from: &Path, to: &Path) -> R<()> {
    fs::create_dir_all(to.parent().ok_or("Strange path.")?).and_then(|_| fs::read_link(from)).and_then(|t| std::os::unix::fs::symlink(t, to)).map_err(|e| format!("Can't copy {}: {e}", from.display()))
}
#[cfg(not(unix))]
fn link(from: &Path, _: &Path) -> R<()> { Err(format!("{} is a link to another place. OpenClient can't move those.", from.display())) }

/// Settings files can have the full path of the old folder in them. Point those to the new one.
fn new_paths(file: &Path, list: &[(PathBuf, String)], data: &Path) {
    if !is_settings(file) || fs::metadata(file).map_or(true, |m| m.len() > 1 << 20) { return }
    let Ok(text) = fs::read_to_string(file) else { return };
    let new = with_new_paths(&text, list, data);
    if new == text { return }
    let time = fs::metadata(file).and_then(|m| m.modified());
    if fs::write(file, new).is_ok() { if let Ok(t) = time { let _ = fs::File::options().write(true).open(file).and_then(|f| f.set_modified(t)); } }
}

fn with_new_paths(text: &str, list: &[(PathBuf, String)], data: &Path) -> String {
    let mut new = text.to_string();
    for (old, to) in list {
        let (a, b) = (old.to_string_lossy().into_owned(), if to.is_empty() { data.to_path_buf() } else { data.join(to) }.to_string_lossy().into_owned());
        // The same path can be written in three ways: C:\x, C:/x and C:\\x
        for style in [|s: &str| s.to_string(), |s: &str| s.replace('\\', "/"), |s: &str| s.replace('\\', "\\\\")] {
            let (a, b) = (style(&a), style(&b));
            // Only whole names: not "Dolphin Emulator 2" when the folder is "Dolphin Emulator".
            let whole = Regex::new(&format!(r#"(?m){}([/\\"';,\r]|$)"#, regex::escape(&a))).unwrap();
            new = whole.replace_all(&new, |c: &regex::Captures| format!("{b}{}", &c[1])).into_owned();
        }
    }
    new
}

/// Copies everything to the app's own folder. The old files are still there after this.
pub fn bring(d: &BeforeDef, at: &Place, data: &Path, ours: &[PathBuf], rule: Rule, picks: &[Pick], saved: &Path, step: &dyn Fn(u64, u64, &str)) -> R<Moved> {
    let list = folders(d, at, ours);
    let all = items(d, &list)?;
    let total = all.iter().map(|i| i.size).sum::<u64>().max(1);
    let (mut new, mut replaced, mut done, mut out) = (vec![], vec![], 0, Moved { folders: list.iter().map(|x| x.0.clone()).collect(), ..Default::default() });
    let mut go = || -> R<()> {
        for (n, i) in all.iter().enumerate() {
            step(done.min(total), total, &format!("File {} of {}: {}", n + 1, all.len(), i.rel));
            done += i.size;
            let to = data.join(&i.rel);
            let there = fs::symlink_metadata(&to).is_ok();
            if let Some(old) = old_settings(d, i, at, data) {
                // OpenClient's settings stay, except the ones you picked. Both files are kept.
                copy(&i.from, &saved.join(&i.rel))?;
                fs::create_dir_all(saved.join(MINE)).map_err(|e| e.to_string())?;
                let now = read(&to);
                let text = settings::merge(now.as_deref().unwrap_or_default(), &old, &i.rel, picks);
                if text != now.clone().unwrap_or_default() {
                    if there { let mine = saved.join(MINE).join(&i.rel); copy(&to, &mine)?; replaced.push((mine, to.clone())); } else { new.push(to.clone()); }
                    crate::modnet::write(&to, text.as_bytes())?;
                    out.settings += picks.iter().filter(|p| p.file == i.rel).count();
                }
                continue
            }
            if i.link { if !there { link(&i.from, &to)?; new.push(to); } continue }
            if !there { copy(&i.from, &to)?; new.push(to); out.files += 1; }
            else if to.is_dir() { return Err(format!("{} is a folder in OpenClient, but a file in the old place.", i.rel)) }
            else if !same(&i.from, &to) {
                let time = |p: &Path| fs::metadata(p).and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH);
                let old_wins = match rule { Rule::Old => true, Rule::Mine => false, Rule::Newest => time(&i.from) > time(&to) };
                let keep = saved.join(&i.rel);
                copy(if old_wins { &to } else { &i.from }, &keep)?;
                out.kept += 1;
                if old_wins { replaced.push((keep, to.clone())); copy(&i.from, &to)?; out.files += 1; }
            }
        }
        step(total, total, "");
        Ok(())
    };
    if let Err(e) = go() {
        // Back to how it was.
        for p in &new { let _ = fs::remove_file(p); }
        for (keep, to) in &replaced { let _ = copy(keep, to); }
        return Err(format!("Nothing was moved, and your old files are still there. {e}"));
    }
    for p in new.iter().chain(replaced.iter().map(|x| &x.1)) { new_paths(p, &list, data); }
    Ok(out)
}

/// What happens to the old folder: "bin", "delete" or "leave". Returns the folders that are still there.
/// Checks first that nothing was added to it in the meantime, like by the old app that's still open.
pub fn clean(d: &BeforeDef, at: &Place, data: &Path, ours: &[PathBuf], how: &str, saved: &Path) -> Vec<String> {
    if how != "bin" && how != "delete" { return vec![] }
    let mut left = vec![];
    for one in folders(d, at, ours) {
        let safe_now = items(d, std::slice::from_ref(&one)).is_ok_and(|l| l.iter().all(|i| { let to = data.join(&i.rel); if i.link { fs::read_link(&to).is_ok_and(|t| fs::read_link(&i.from).is_ok_and(|f| f == t)) } else { arrived(&i.from, &to) || arrived(&i.from, &saved.join(&i.rel)) } }));
        let gone = if !safe_now { Err("something in it wasn't moved".to_string()) }
            else if how == "bin" { trash::delete(&one.0).map_err(|e| e.to_string()) }
            else { fs::remove_dir_all(&one.0).map_err(|e| e.to_string()) };
        if let Err(e) = gone { left.push(format!("{} ({e})", one.0.display())); }
    }
    left
}

/// Same date is enough: a settings file can have other paths in it now.
fn arrived(from: &Path, to: &Path) -> bool {
    to.is_file() && (same(from, to) || (is_settings(to) && seconds(from).zip(seconds(to)).is_some_and(|(x, y)| x.abs_diff(y) <= 2)))
}
fn is_settings(p: &Path) -> bool { p.extension().is_some_and(|e| ["ini", "cfg"].iter().any(|x| e.eq_ignore_ascii_case(x))) }

// ------------------------------------------------------------------ the old app

#[cfg(any(windows, test))]
/// Names in the manifest are patterns for the whole name, like "OpenRCT2( [0-9.]+)?".
fn whole(p: &str) -> Option<Regex> { Regex::new(&format!("(?i)^(?:{p})$")).ok() }

/// Splits `"C:\a b\un.exe" /S` in the program and its options. Some apps forget the quotes.
#[cfg(any(windows, test))]
fn command(s: &str, exists: impl Fn(&str) -> bool) -> Option<(PathBuf, String)> {
    let s = s.trim();
    if let Some((exe, rest)) = s.strip_prefix('"').and_then(|r| r.split_once('"')) { return Some((exe.into(), rest.trim().into())) }
    let low = s.to_ascii_lowercase();
    let end = low.match_indices(".exe").map(|(i, _)| i + 4).find(|&i| s.is_char_boundary(i) && (i == s.len() || s[i..].starts_with(' ')) && exists(&s[..i]))?;
    Some((s[..end].into(), s[end..].trim().into()))
}

/// How to uninstall, from what the app wrote down in Windows.
#[cfg(any(windows, test))]
fn how(key: &str, quiet: &str, normal: &str, msi: bool, exists: impl Fn(&str) -> bool, nsis: impl Fn(&Path) -> bool) -> (&'static str, Option<(PathBuf, String)>) {
    if msi && key.starts_with('{') && key.ends_with('}') { return ("silent", Some(("msiexec.exe".into(), format!("/x {key} /passive /norestart")))) }
    if let Some(c) = command(quiet, &exists) { return ("silent", Some(c)) }
    match command(normal, &exists) {
        // This kind of uninstaller always understands /S, also if the app doesn't mention it.
        Some((exe, args)) if nsis(&exe) => ("silent", Some((exe, format!("/S {args}").trim().into()))),
        Some(c) => ("ask", Some(c)),
        None => ("hand", None),
    }
}

#[cfg(windows)]
fn programs(d: &BeforeDef, ours: &[PathBuf]) -> Vec<Program> {
    use winreg::{enums::*, RegKey};
    let wanted: Vec<Regex> = d.programs.get(OS).into_iter().flatten().filter_map(|p| whole(p)).collect();
    if wanted.is_empty() { return vec![] }
    let mut out: Vec<Program> = vec![];
    for (root, name, flag) in [(HKEY_CURRENT_USER, "user", KEY_WOW64_64KEY), (HKEY_LOCAL_MACHINE, "all", KEY_WOW64_64KEY), (HKEY_LOCAL_MACHINE, "all32", KEY_WOW64_32KEY)] {
        let Ok(list) = RegKey::predef(root).open_subkey_with_flags("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall", KEY_READ | flag) else { continue };
        for key in list.enum_keys().flatten() {
            let Ok(k) = list.open_subkey_with_flags(&key, KEY_READ | flag) else { continue };
            let text = |n: &str| k.get_value::<String, _>(n).unwrap_or_default();
            let title = text("DisplayName");
            if !wanted.iter().any(|w| w.is_match(title.trim())) { continue }
            let place = text("InstallLocation");
            let place = Path::new(place.trim_matches('"'));
            if place.is_absolute() && ours.iter().any(|o| place.starts_with(o)) { continue }
            let msi = k.get_value::<u32, _>("WindowsInstaller").unwrap_or(0) == 1;
            let (how, run) = how(&key, &text("QuietUninstallString"), &text("UninstallString"), msi, |p| Path::new(p).is_file(), is_nsis);
            out.push(Program { id: format!("{name}:{key}"), name: title, version: text("DisplayVersion"), how, run });
        }
    }
    out
}

/// Installers made with NSIS have its name in them.
#[cfg(windows)]
fn is_nsis(exe: &Path) -> bool {
    use std::io::Read;
    let mut b = vec![];
    fs::File::open(exe).and_then(|f| f.take(8 << 20).read_to_end(&mut b)).is_ok() && b.windows(13).any(|w| w == b"Nullsoft.NSIS")
}

#[cfg(windows)]
fn run(p: &Program) -> R<()> {
    use std::os::windows::process::CommandExt;
    let (exe, args) = p.run.as_ref().ok_or("This one has no uninstaller.")?;
    // Start-Process shows the question "Do you want to allow this app to make changes?" if that's needed. Starting it
    // directly would just fail. The values go along as variables, so nothing in them can be read as a command.
    let script = "$ErrorActionPreference='Stop'; try { $a=@{FilePath=$env:OC_EXE; Wait=$true}; if ($env:OC_ARGS) { $a.ArgumentList=$env:OC_ARGS }; Start-Process @a } catch { exit 1 }";
    let ok = Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script])
        .env("OC_EXE", exe).env("OC_ARGS", args).creation_flags(0x0800_0000).status().map_err(|e| e.to_string())?;
    if ok.success() { Ok(()) } else { Err("the uninstaller didn't start, or you said no".into()) }
}

#[cfg(not(windows))]
fn output(cmd: &str, args: &[&str]) -> R<String> {
    let mut c = Command::new(cmd);
    crate::runner::clean_env(&mut c);
    let o = c.args(args).stdin(std::process::Stdio::null()).output().map_err(|e| e.to_string())?;
    if o.status.success() { return Ok(String::from_utf8_lossy(&o.stdout).into_owned()) }
    Err(String::from_utf8_lossy(&o.stderr).trim().lines().last().unwrap_or("it stopped with an error").to_string())
}

/// "flatpak:<id>" is an app from Discover or another app store. "system:<program>" came with the system.
#[cfg(all(not(windows), not(target_os = "macos")))]
fn programs(d: &BeforeDef, _: &[PathBuf]) -> Vec<Program> {
    let (mut out, mut apps) = (vec![], None);
    for p in d.programs.get(OS).into_iter().flatten() {
        if let Some(id) = p.strip_prefix("flatpak:") {
            let list = apps.get_or_insert_with(|| output("flatpak", &["list", "--app", "--columns=application,name,version,installation"]).unwrap_or_default());
            for l in list.lines() {
                let c: Vec<&str> = l.split('\t').map(str::trim).collect();
                if c.first() != Some(&id) { continue }
                let place = if c.get(3) == Some(&"user") { "--user" } else { "--system" };
                out.push(Program { id: format!("{p}{place}"), name: c.get(1).unwrap_or(&id).to_string(), version: c.get(2).unwrap_or(&"").to_string(), how: "silent", run: Some((id.into(), place.into())) });
            }
        } else if let Some(name) = p.strip_prefix("system:").filter(|n| !n.contains('/')) {
            if ["/usr/bin", "/usr/games"].iter().any(|b| Path::new(b).join(name).is_file()) { out.push(Program { id: p.clone(), name: name.into(), version: String::new(), how: "hand", run: None }); }
        }
    }
    out
}
#[cfg(all(not(windows), not(target_os = "macos")))]
fn run(p: &Program) -> R<()> {
    let (id, place) = p.run.as_ref().ok_or("your system has to remove this one")?;
    output("flatpak", &["uninstall", "--noninteractive", "-y", place, &id.to_string_lossy()]).map(|_| ())
}

/// On a Mac an app is one folder, like "OpenRCT2.app".
#[cfg(target_os = "macos")]
fn programs(d: &BeforeDef, _: &[PathBuf]) -> Vec<Program> {
    let mut places = vec![PathBuf::from("/Applications")];
    places.extend(dirs::home_dir().map(|h| h.join("Applications")));
    d.programs.get(OS).into_iter().flatten().filter(|n| n.ends_with(".app") && !n.contains('/')).flat_map(|n| places.iter().map(move |p| p.join(n))).filter(|p| p.is_dir())
        .map(|p| Program { id: p.to_string_lossy().into_owned(), name: p.file_stem().unwrap_or_default().to_string_lossy().into_owned(), version: String::new(), how: "silent", run: Some((p, String::new())) }).collect()
}
#[cfg(target_os = "macos")]
fn run(p: &Program) -> R<()> { let _ = output; trash::delete(&p.run.as_ref().ok_or("nothing to remove")?.0).map_err(|e| e.to_string()) }

/// Uninstalls, and checks if it's really gone. Some uninstallers start a copy of themselves and return right away.
pub fn uninstall(d: &BeforeDef, ours: &[PathBuf], id: &str) -> R<String> {
    let find = || programs(d, ours).into_iter().find(|p| p.id == id);
    let Some(p) = find() else { return Err("That app isn't installed anymore.".into()) };
    run(&p).map_err(|e| format!("{} wasn't uninstalled: {e}.", p.name))?;
    let tries = if p.how == "ask" { 600 } else { 120 };
    for _ in 0..tries {
        if find().is_none() { return Ok(p.name) }
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
    Err(format!("{} is still installed.", p.name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::FromTo;
    use std::time::{Duration, UNIX_EPOCH};

    fn put(p: PathBuf, text: &str, time: u64) { fs::create_dir_all(p.parent().unwrap()).unwrap(); fs::write(&p, text).unwrap(); fs::File::options().write(true).open(&p).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(time)).unwrap(); }
    fn get(p: PathBuf) -> String { fs::read_to_string(p).unwrap_or_else(|_| "-".into()) }

    /// A test folder in your real home folder, because only things in there may be moved.
    struct Home(PathBuf);
    impl Home { fn new() -> Home { let p = dirs::data_dir().unwrap().join(format!("openclient-test-{}", crate::sync::new_id())); fs::create_dir_all(&p).unwrap(); Home(p) } }
    impl Drop for Home { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }

    fn def(h: &Home) -> BeforeDef {
        let f = |from: &str, to: &str| FromTo { from: h.0.join(from).to_string_lossy().into_owned(), to: to.into() };
        BeforeDef { folders: [(OS.to_string(), vec![f("Old App", ""), f("old-config", "Config"), f("nowhere", "")])].into(), skip: vec!["Cache/**".into()], ..Default::default() }
    }

    #[test]
    fn moves_everything_and_keeps_both_versions() {
        for (rule, a, b, kept_a, kept_b) in [(Rule::Newest, "old a", "mine b", "mine a", "old b"), (Rule::Mine, "mine a", "mine b", "old a", "old b"), (Rule::Old, "old a", "old b", "mine a", "mine b")] {
            let h = Home::new();
            let (d, at, data, saved, old) = (def(&h), Place::default(), h.0.join("oc/data"), h.0.join("saved"), h.0.join("Old App"));
            put(old.join("saves/a"), "old a", 2000); put(data.join("saves/a"), "mine a", 1000);
            put(old.join("saves/b"), "old b", 1000); put(data.join("saves/b"), "mine b", 2000);
            put(old.join("saves/c"), "same", 1000); put(data.join("saves/c"), "same", 5000);
            put(old.join("Cache/x"), "junk", 1000); put(old.join("deep/er/d"), "d", 1234);
            let path = |s: &str| h.0.join(s).to_string_lossy().into_owned();
            put(h.0.join("old-config/app.ini"), &format!("load = {}/tex\nother = {} 2/tex\n", path("Old App"), path("Old App")), 1000);
            let f = look(&d, &at, &data, &[]);
            assert_eq!((f.folders.len(), f.files, f.both, f.new), (2, 5, 2, 2));
            let m = bring(&d, &at, &data, &[], rule, &[], &saved, &|_, _, _| {}).unwrap();
            assert_eq!(m.kept, 2);
            assert_eq!((get(data.join("saves/a")), get(data.join("saves/b"))), (a.into(), b.into()), "{rule:?}");
            assert_eq!((get(saved.join("saves/a")), get(saved.join("saves/b"))), (kept_a.into(), kept_b.into()), "{rule:?}");
            assert_eq!(fs::metadata(data.join("deep/er/d")).unwrap().modified().unwrap(), UNIX_EPOCH + Duration::from_secs(1234));
            assert!(!data.join("Cache").exists() && old.join("saves/a").exists(), "nothing is removed yet");
            assert_eq!(get(data.join("Config/app.ini")), format!("load = {}/tex\nother = {} 2/tex\n", data.display(), path("Old App")));
            assert!(clean(&d, &at, &data, &[], "leave", &saved).is_empty() && old.exists());
            // The old app wrote something after we copied.
            put(old.join("saves/new"), "late", 9000);
            assert_eq!(clean(&d, &at, &data, &[], "delete", &saved).len(), 1);
            assert!(old.join("saves/new").exists());
            fs::remove_file(old.join("saves/new")).unwrap();
            assert_eq!(clean(&d, &at, &data, &[], "delete", &saved), Vec::<String>::new());
            assert!(!old.exists() && !h.0.join("old-config").exists());
            assert_eq!(look(&d, &at, &data, &[]), Found::default());
        }
    }

    #[test]
    fn asks_per_setting() {
        let h = Home::new();
        let (mut d, at, data, all, old) = (def(&h), Place::default(), h.0.join("oc/data"), h.0.join("saved"), h.0.join("Old App"));
        d.settings.files = vec!["Config/*.ini".into()];
        let saved = all.join("moved-5");
        put(h.0.join("old-config/app.ini"), &format!("[Core]\nVideo = OGL\nLoad = {}/tex\nNand = /elsewhere\n", old.display()), 9000);
        put(data.join("Config/app.ini"), &format!("[Core]\nVideo = Vulkan\nLoad = {}/tex\n", data.display()), 1000);
        put(h.0.join("old-config/new.ini"), "[A]\nx = 1\n", 1000);
        put(old.join("save"), "s", 1000);
        assert_eq!(look(&d, &at, &data, &[]), Found { folders: vec![old.clone(), h.0.join("old-config")], files: 3, size: look(&d, &at, &data, &[]).size, both: 0, new: 1, settings: 3, programs: vec![] });
        let list = compare(&d, &at, &data, &[]).unwrap();
        assert_eq!(list.iter().map(|x| x.pick.key.as_str()).collect::<std::collections::BTreeSet<_>>(), ["Nand", "Video", "x"].into(), "the path to the old folder is the same setting");
        // Nothing picked: OpenClient's settings win, also if the old file is newer.
        let nand = list.iter().find(|x| x.pick.key == "Nand").unwrap().pick.clone();
        let m = bring(&d, &at, &data, &[], Rule::Newest, &[nand], &saved, &|_, _, _| {}).unwrap();
        assert_eq!((m.settings, m.kept), (1, 0));
        assert_eq!(get(data.join("Config/app.ini")), format!("[Core]\nVideo = Vulkan\nLoad = {}/tex\nNand = /elsewhere\n", data.display()));
        assert!(!data.join("Config/new.ini").exists());
        assert_eq!(clean(&d, &at, &data, &[], "delete", &saved), Vec::<String>::new());
        // You can still change your mind, also now the old folder is gone.
        assert!(can_redo(&d, &all));
        let (sure, list) = compare_kept(&d, &at, &data, &all).unwrap();
        assert!(sure && list.len() == 2, "{list:?}");
        assert_eq!(redo(&d, &at, &data, &all, &all.join("settings-6"), &list.iter().map(|x| x.pick.clone()).collect::<Vec<_>>()).unwrap(), 2);
        assert!(get(data.join("Config/app.ini")).contains("Video = OGL") && get(data.join("Config/new.ini")) == "[A]\nx = 1\n" && get(all.join("settings-6/Config/app.ini")).contains("Vulkan"));
        assert_eq!(reset(&d, &data, &all.join("settings-7")).unwrap(), 2);
        assert!(get(data.join("Config/app.ini")).is_empty() && data.join("save").exists() && all.join("settings-7/Config/new.ini").exists());
    }

    #[test]
    fn puts_everything_back_when_it_fails() {
        let h = Home::new();
        let (d, data, old) = (def(&h), h.0.join("oc/data"), h.0.join("Old App"));
        put(old.join("a"), "old a", 2000); put(data.join("a"), "mine a", 1000);
        put(old.join("b"), "b", 1000);
        put(old.join("c"), "c", 1000); put(data.join("c/inside"), "a folder with that name", 1000);
        assert!(bring(&d, &Place::default(), &data, &[], Rule::Newest, &[], &h.0.join("saved"), &|_, _, _| {}).unwrap_err().contains("still there"));
        assert_eq!((get(data.join("a")), get(data.join("b")), get(old.join("a"))), ("mine a".into(), "-".into(), "old a".into()));
    }

    #[test]
    fn never_touches_whole_folders_of_the_system() {
        let h = Home::new();
        let home = dirs::home_dir().unwrap();
        for p in [home.clone(), home.join("x"), dirs::data_dir().unwrap(), dirs::config_dir().unwrap(), home.join(".ssh/keys"), PathBuf::from("/usr/share"), h.0.join("../x"), home.parent().unwrap().into()] { assert!(!allowed(&p, &[]), "{}", p.display()); }
        assert!(allowed(&h.0, &[]));
        assert!(!allowed(&h.0, &[h.0.join("apps")]) && !allowed(&h.0, &[h.0.parent().unwrap().into()]), "OpenClient's own files");
    }

    #[test]
    fn knows_how_to_uninstall() {
        let there = |p: &str| p == "C:\\Program Files\\OpenRCT2\\uninstall.exe" || p == "C:\\x\\unins000.exe";
        let (no, yes) = (|_: &Path| false, |_: &Path| true);
        let c = |a: &str, b: &str| Some((PathBuf::from(a), b.to_string()));
        assert_eq!(how("OpenRCT2", "", "C:\\Program Files\\OpenRCT2\\uninstall.exe", false, there, yes), ("silent", c("C:\\Program Files\\OpenRCT2\\uninstall.exe", "/S")));
        assert_eq!(how("OpenRCT2", "", "C:\\Program Files\\OpenRCT2\\uninstall.exe", false, there, no), ("ask", c("C:\\Program Files\\OpenRCT2\\uninstall.exe", "")));
        assert_eq!(how("P", "\"C:\\a b\\uninstall.exe\" /S _?=C:\\a b", "x", false, there, no), ("silent", c("C:\\a b\\uninstall.exe", "/S _?=C:\\a b")));
        assert_eq!(how("P", "", "C:\\x\\unins000.exe /LOG", false, there, no), ("ask", c("C:\\x\\unins000.exe", "/LOG")));
        assert_eq!(how("{12-34}", "", "MsiExec.exe /I{12-34}", true, there, no), ("silent", c("msiexec.exe", "/x {12-34} /passive /norestart")));
        assert_eq!(how("P", "", "", false, there, no), ("hand", None));
        assert!(whole("OpenRCT2( [0-9.]+)?").unwrap().is_match("OpenRCT2 0.4.20") && !whole("Dolphin").unwrap().is_match("Dolphin Browser"));
    }

    /// Writes a made-up app in the list of Windows, and uninstalls it.
    #[cfg(windows)]
    #[test]
    fn uninstalls_on_windows() {
        use winreg::{enums::*, RegKey};
        let h = Home::new();
        let path = format!("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{}", h.0.file_name().unwrap().to_string_lossy());
        let (k, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(&path).unwrap();
        k.set_value("DisplayName", &"OpenClient Test App 1.2").unwrap();
        k.set_value("DisplayVersion", &"1.2").unwrap();
        k.set_value("QuietUninstallString", &format!("\"C:\\Windows\\System32\\reg.exe\" delete \"HKCU\\{path}\" /f")).unwrap();
        let d = BeforeDef { programs: [(OS.to_string(), vec!["OpenClient Test App( [0-9.]+)?".to_string()])].into(), ..Default::default() };
        let all = programs(&d, &[]);
        assert_eq!((all.len(), all[0].how, all[0].version.as_str()), (1, "silent", "1.2"));
        assert_eq!(uninstall(&d, &[], &all[0].id).unwrap(), "OpenClient Test App 1.2");
        assert!(programs(&d, &[]).is_empty());
        // The Recycle Bin
        put(h.0.join("bin me/a"), "a", 1000);
        trash::delete(h.0.join("bin me")).unwrap();
        assert!(!h.0.join("bin me").exists());
    }
}
