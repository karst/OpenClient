//! Connects sync.rs to the rest of OpenClient: collects what this computer knows, and applies what the others changed.

use crate::{drive, installer, model::*, repos::RepoRef, rpc, secrets, sync::*, Core, R};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, HashMap, HashSet}, fs, path::{Path, PathBuf}, sync::{atomic::Ordering, Arc}, time::Duration};
use tauri::Emitter;

pub const SETTING: &str = "backup_folder";
const REPO_LOG: &str = "repo_log";
const PIN_LOG: &str = "pin_log";
const PICK_LOG: &str = "pick_log";
/// The backup folder from before you switched to another one.
pub const OLD_PLACE: &str = "backup_folder_before";
/// Apps you chose from the "In your cloud" list, until they're here.
const WANT: &str = "cloud_want";
pub const FORGET: &str = "backup_forget_lost";
type PinLog = BTreeMap<String, Timed<Option<Shortcut>>>;

/// The result for all apps together.
#[derive(Default)]
pub struct Total { up: usize, down: usize, conflicts: Vec<String>, waiting: usize, lost: Vec<String>, skipped: Vec<String>, ask: Vec<(String, String, Item)> }

/// What still has to happen after the files are done, because it needs the internet.
#[derive(Default)]
struct Todo { add: Vec<(String, RepoEntry)>, pick: BTreeMap<String, Vec<String>>, art: Vec<(String, String, String)>, /** collection -> its cover */ covers: Vec<(String, String)> }

/// Turns a relative or "~/" path into a full one, and refuses folders that are far too broad.
fn save_root(p: PathBuf) -> Option<PathBuf> {
    let home = dirs::home_dir();
    (p.components().count() > 2 && home.as_deref() != Some(&p) && !home.is_some_and(|h| h.starts_with(&p))).then_some(p)
}

/// When everything got a look for the last time.
const FULL: &str = "last_full_sync";
const DAY: i64 = 24 * 3600;
const WARM: i64 = 12 * 3600;

/// How an app was when we last looked at its files.
#[derive(serde::Serialize, serde::Deserialize)]
struct Looked { there: String, rules: String, skipped: Vec<String> }

impl Core {
    pub fn backup_folder(&self) -> Option<PathBuf> {
        if self.on_drive() { return Some(self.drive.local()) }
        self.db.setting(SETTING).filter(|s| !s.is_empty()).map(PathBuf::from)
    }

    /// Does the backup go to your Google account, instead of to a folder?
    pub fn on_drive(&self) -> bool { self.db.setting(SETTING).as_deref() == Some(drive::PLACE) }

    fn store(&self, folder: &Path) -> Store { Store(Store::at(folder).0, self.on_drive().then(|| self.drive.clone())) }

    fn repo_log(&self) -> BTreeMap<String, Timed<RepoEntry>> {
        self.db.setting(REPO_LOG).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
    }

    /// Remembers that a repo was added or removed, so the other computers can follow.
    pub fn log_repo(&self, r: &Repo, present: bool) {
        let mut log = self.repo_log();
        log.insert(r.id.clone(), Timed { time: now(), value: repo_entry(r, present) });
        let _ = self.db.set_setting(REPO_LOG, &serde_json::to_string(&log).unwrap_or_default());
    }

    fn pick_log(&self) -> BTreeMap<String, Timed<bool>> { self.db.setting(PICK_LOG).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default() }

    /// Remembers what you picked in the module browser, so the other computers can follow.
    pub fn log_pick(&self, id: &str, on: bool) {
        let mut log = self.pick_log();
        log.insert(id.into(), Timed { time: now(), value: on });
        let _ = self.db.set_setting(PICK_LOG, &serde_json::to_string(&log).unwrap_or_default());
    }

    fn pin_log(&self) -> PinLog { self.db.setting(PIN_LOG).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default() }

    /// Remembers that a tile was added or taken away, so the other computers can follow.
    pub fn log_pin(&self, id: &str, s: Option<Shortcut>) {
        let mut log = self.pin_log();
        log.insert(id.into(), Timed { time: now(), value: s });
        let _ = self.db.set_setting(PIN_LOG, &serde_json::to_string(&log).unwrap_or_default());
    }

    /// Where this app keeps its saves on this computer.
    pub fn save_folders(&self, b: &AppBox) -> Vec<Folder> {
        let dir = self.dir(&b.id);
        let at = self.place(b);
        let app = dir.current();
        let items: Vec<_> = b.backup.items.iter().map(|i| (glob(&i.pattern), i.pattern.split('/').count(), i.title.clone())).collect();
        let by_hand: Vec<_> = b.backup.by_hand.iter().map(|h| (glob(&h.pattern), h.lists.clone())).collect();
        let (mut include, exclude): (Vec<_>, Vec<_>) = (b.backup.include.iter().map(|p| glob(p)).collect(), b.backup.exclude.iter().map(|p| glob(p)).collect());
        // Without "include" everything already counts.
        if !include.is_empty() { include.extend(by_hand.iter().map(|(re, _)| re.clone())); }
        let mut out = vec![];
        if b.installed.is_some() && app.is_dir() {
            // Of a program that you added yourself, OpenClient can't tell which files are saves. You choose the folder.
            if !b.backup.skip_app_folder && !b.is_own() {
                let only = Some(installer::user_files(&app, &dir.list("current")).into_iter().collect());
                out.push(Folder { key: "app".into(), root: app.clone(), include: vec![], exclude: exclude.clone(), only, items: vec![], by_hand: vec![], depth: 1 });
            }
        }
        if b.installed.is_some() && (b.is_own() || app.is_dir()) {
            // Proton gives each Windows game its own pretend user folder.
            let user = dir.0.join("proton-prefix/pfx/drive_c/users/steamuser");
            if user.is_dir() {
                // A save folder that you chose yourself has its own place in the backup, which Windows also uses. Never the same file twice.
                let chosen = b.save_dirs.values().filter_map(|d| crate::own::saves_here(b, d, &at, &dir.0))
                    .chain(b.backup.folders.values().filter_map(|d| d.get(OS)).flat_map(|l| rpc::expand_all(l, &at)))
                    .filter_map(|p| Some(glob(&format!("{}/**", p.strip_prefix(&user).ok()?.to_string_lossy())))).collect::<Vec<_>>();
                let include = ["Documents/**", "Saved Games/**", "AppData/Roaming/**", "AppData/LocalLow/**"].map(glob).to_vec();
                out.push(Folder { key: "proton".into(), root: user, include, exclude: [glob("AppData/Roaming/Microsoft/**"), glob("**/*.exe"), glob("**/*.dll")].into_iter().chain(chosen).collect(), only: None, items: vec![], by_hand: vec![], depth: 3 });
            }
        }
        // The app's own data folder, unless the manifest says exactly where to look.
        if let Some(data) = at.data.as_ref().filter(|d| d.is_dir() && b.backup.folders.is_empty()) {
            let mut exclude = exclude.clone();
            exclude.extend(["cache/**", "wine/drive_c/windows/**", "wine/drive_c/Program Files*/**", "AppData/Local/Temp/**"].map(glob));
            out.push(Folder { key: "data".into(), root: data.clone(), include: include.clone(), exclude, only: None, items: items.clone(), by_hand: by_hand.clone(), depth: 2 });
        }
        for (name, per_os) in &b.backup.folders {
            let list: Vec<String> = per_os.get(OS).into_iter().flatten().filter(|p| b.installed.is_some() || !(p.starts_with("{app}") || p.starts_with("{data}"))).cloned().collect();
            let all: Vec<PathBuf> = rpc::expand_all(&list, &at).into_iter().filter_map(save_root).collect();
            if let Some(root) = all.iter().find(|p| p.is_dir()).or(all.first()) {
                out.push(Folder { key: format!("repo-{}", crate::repos::slug(name)), root: root.clone(), include: include.clone(), exclude: exclude.clone(), only: None, items: items.clone(), by_hand: by_hand.clone(), depth: 1 });
            }
        }
        for (name, per_os) in &b.save_dirs {
            // Without the program there's no {app} yet.
            if let Some(root) = Some(per_os).filter(|p| b.installed.is_some() || !p.get(OS).is_some_and(|p| p.starts_with("{app}"))).and_then(|p| crate::own::saves_here(b, p, &at, &dir.0)).and_then(save_root) {
                out.push(Folder { key: format!("own-{}", crate::repos::slug(name)), root, include: vec![], exclude: vec![], only: None, items: vec![], by_hand: vec![], depth: 1 });
            }
        }
        out.extend(crate::flash::save_folders(b, &dir));
        out
    }

    /// A save is on the list, but the backup doesn't have it. Looks for exactly the same file elsewhere on this computer:
    /// where the app kept its files before, in older backups, and in the safety copies.
    fn find_lost(&self, b: &AppBox, olds: &[PathBuf], key: &str, e: &Entry) -> Option<PathBuf> {
        let (sha, (folder, rel)) = (e.sha.as_ref()?, key.split_once('/')?);
        if !safe(rel) { return None }
        let mut places = vec![];
        if let Some((_, per_os)) = b.backup.folders.iter().find(|(n, _)| format!("repo-{}", crate::repos::slug(n)) == folder) {
            let list = per_os.get(OS).cloned().unwrap_or_default();
            let now = self.place(b);
            let usual = rpc::Place { app: now.app.clone(), data: None, folders: now.folders.clone(), others: now.others.clone() };
            places.extend([now, usual].iter().flat_map(|at| rpc::expand_all(&list, at)).filter_map(save_root).map(|d| d.join(rel)));
        }
        places.extend(olds.iter().filter_map(|o| Store::at(o).path(sha).ok()));
        places.extend(fs::read_dir(self.data.join("save-backups").join(&b.id)).into_iter().flatten().flatten().map(|d| d.path().join(key)));
        places.into_iter().find(|p| fs::metadata(p).is_ok_and(|m| m.is_file() && m.len() == e.size) && installer::sha256_file(p).is_ok_and(|s| s == *sha))
    }

    /// Downloads by the module: path on this computer -> fingerprint. Those aren't backed up.
    pub fn downloads(&self, b: &AppBox) -> HashMap<PathBuf, String> {
        let at = self.place(b);
        b.fetched.values().filter(|f| !f.value.gone && safe(&f.value.path)).filter_map(|f| {
            Some((rpc::base(&b.module.as_ref()?.def, &f.value.root, &at)?.join(&f.value.path), f.value.sha256.clone()))
        }).collect()
    }

    /// New things larger than this (in MB) wait for your choice. 0 = never ask.
    pub fn backup_limit(&self) -> u64 { self.db.setting("backup_limit").and_then(|s| s.parse().ok()).unwrap_or(250) }

    /// What the sync is doing, for the icon at the top of the main screen. False = nothing.
    fn sync_note(&self, now: Value) {
        *self.sync_step.lock().unwrap() = now.clone();
        let _ = self.app.emit("syncing", now);
    }

    /// Something of this app may have changed on this computer, so the next sync looks at it.
    pub fn may_have_changed(&self, id: &str) { let _ = self.db.set_setting(&format!("unsynced:{id}"), &crate::sync::new_id()); }
    /// You play this now, or just did. Some launchers close while their game goes on, so this one gets a look for a while.
    pub fn played_now(&self, id: &str) { self.may_have_changed(id); let _ = self.db.set_setting(&format!("ran:{id}"), &now().to_string()); }

    /// Everything on this computer that decides which files count. Another answer than last time? Then look again.
    fn rules_of(&self, b: &AppBox) -> String {
        let all = json!([b.installed.as_ref().map(|i| &i.version), b.library, b.backup, b.save_dirs, b.folders, b.fetched, b.backup_items, self.backup_limit(), self.db.setting(SETTING), option_env!("OPENCLIENT_BUILD"), self.db.setting(&format!("unsynced:{}", b.id))]);
        installer::sha256(all.to_string().as_bytes())
    }
    /// A sync also adds to the rules itself, when it notices a new item. That's no reason to look again. Anything else that
    /// changed while we looked is, so this only counts on what we really used.
    fn rules_after(&self, b: &AppBox, before: String, items: &crate::sync::Items) -> String {
        if self.rules_of(b) != before { return before }
        let mut b = b.clone();
        for (k, i) in items { b.backup_items.entry(k.clone()).and_modify(|x| x.merge(i)).or_insert(i.clone()); }
        self.rules_of(&b)
    }
    fn last_look(&self, id: &str) -> Option<Looked> { self.db.setting(&format!("looked:{id}")).and_then(|s| serde_json::from_str(&s).ok()) }

    /// Do we have to look at the files of this app? `there`: what the lists in the backup say about it.
    fn due(&self, b: &AppBox, there: &str) -> bool {
        self.full.load(Ordering::SeqCst)
            || self.db.setting(&format!("deleted:{}", b.id)).is_some_and(|d| !matches!(d.as_str(), "" | "[]"))
            || self.db.setting(&format!("ran:{}", b.id)).and_then(|t| t.parse::<i64>().ok()).is_some_and(|t| (now() - t).abs() < WARM)
            || self.last_look(&b.id).is_none_or(|l| l.there != there || l.rules != self.rules_of(b))
    }

    /// Looks through the folders of all apps, also of those where nothing seems to have changed.
    pub async fn sync_everything(self: &Arc<Self>) -> R<Total> { let _ = self.db.set_setting(FULL, ""); self.sync(None).await }

    /// Syncs everything, or the saves of one app. Does nothing if no backup folder was chosen.
    pub async fn sync(self: &Arc<Self>, only: Option<&str>) -> R<Total> {
        let Some(folder) = self.backup_folder() else { return Ok(Total::default()) };
        let _one_at_a_time = self.syncing.lock().await;
        self.sync_note(json!({ "step": "look" }));
        // Once a day everything gets a look, for apps that you also start without OpenClient.
        let full = only.is_none() && self.db.setting(FULL).and_then(|t| t.parse::<i64>().ok()).is_none_or(|t| (now() - t).abs() > DAY);
        self.full.store(full, Ordering::SeqCst);
        let result = self.sync_all(&folder, only).await;
        self.full.store(false, Ordering::SeqCst);
        if full && result.is_ok() { let _ = self.db.set_setting(FULL, &now().to_string()); }
        self.sync_note(json!(false));
        let mut status = match &result {
            Ok(r) => json!({ "time": now(), "up": r.up, "down": r.down, "conflicts": r.conflicts, "waiting": r.waiting, "lost": r.lost, "skipped": r.skipped, "ask": r.ask.iter().map(|(id, name, i)| json!({ "box": id, "name": name, "item": i })).collect::<Vec<_>>() }),
            Err(e) => json!({ "time": now(), "error": e }),
        };
        // After syncing one app, keep what we knew about the others and only renew its questions.
        let before = self.db.setting("last_sync").and_then(|s| serde_json::from_str::<Value>(&s).ok()).filter(|b| b.is_object());
        if let (Some(id), Ok(_), Some(mut old)) = (only, &result, before) {
            let mut ask: Vec<Value> = old["ask"].as_array().into_iter().flatten().filter(|a| a["box"] != json!(id)).cloned().collect();
            ask.extend(status["ask"].as_array().into_iter().flatten().cloned());
            old["ask"] = json!(ask);
            status = old;
        }
        self.db.set_setting("last_sync", &status.to_string())?;
        self.changed();
        if result.is_ok() { let me = self.clone(); std::thread::spawn(move || me.programs_update()); }
        result
    }

    async fn sync_all(self: &Arc<Self>, folder: &Path, only: Option<&str>) -> R<Total> {
        if !self.on_drive() { return self.sync_steps(folder, only.map(str::to_string)).await }
        let note = |step: &str, l: drive::Left| self.sync_note(json!({ "step": step, "files": l.files, "done": l.done, "total": l.total }));
        self.drive.pull(&self.device).await?;
        let (me, dir, one) = (self.clone(), folder.to_path_buf(), only.map(str::to_string));
        let need = tokio::task::spawn_blocking(move || me.needed(&me.store(&dir), one.as_deref())).await.map_err(|e| e.to_string())??;
        self.drive.fetch(need, &|l| note("down", l)).await?;
        let total = self.sync_steps(folder, only.map(str::to_string)).await?;
        self.drive.push(&|l| note("up", l)).await?;
        Ok(total)
    }

    /// Saves in the backup that this computer doesn't have yet. Only a guess, to download them all at once:
    /// `sync_files` decides, and gets what's missing here one by one.
    fn needed(&self, store: &Store, only: Option<&str>) -> R<HashSet<String>> {
        store.prepare()?;
        let m = merge(&store.read()?);
        let mut need = HashSet::new();
        for b in self.db.boxes()? {
            if b.no_backup || only.is_some_and(|o| o != b.id) || self.running.lock().unwrap().contains(&b.id) { continue }
            let Some(there) = m.boxes.get(&b.id) else { continue };
            if only.is_none() && !self.due(&b, &crate::sync::print(Some(there))) { continue }
            let known: Known = self.db.setting(&format!("saves:{}", b.id)).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
            for f in self.save_folders(&b) {
                let prefix = format!("{}/", f.key);
                for (k, e) in &there.files {
                    let (Some(rel), Some(sha)) = (k.strip_prefix(&prefix), &e.value.sha) else { continue };
                    let on = |i: &str| b.backup_items.get(i).or(there.items.get(i)).is_none_or(|c| c.value);
                    if known.get(k).is_some_and(|s| s.sha == *sha) || !f.wants(rel) || !on(&f.item(rel).0) { continue }
                    let here = f.root.join(rel);
                    if fs::metadata(&here).is_ok_and(|m| m.len() == e.value.size) && installer::sha256_file(&here).is_ok_and(|s| s == *sha) { continue }
                    need.insert(sha.clone());
                }
            }
        }
        Ok(need)
    }

    /// You used a folder first and now Google Drive. Takes along what's in that folder, and leaves the folder itself alone.
    pub fn import(&self, old: &Path) -> R<()> {
        let (from, to) = (Store::at(old), self.store(&self.drive.local()));
        if !from.0.join("devices").is_dir() { return Ok(()) }
        to.prepare()?;
        let index = self.drive.index();
        for d in from.read()? {
            for (sha, size) in d.boxes.values().flat_map(|b| b.files.values().filter_map(|f| Some((f.value.sha.clone()?, f.value.size)))
                .chain(b.shared.value.art.values().filter_map(|a| { let s = a.strip_prefix("file:")?.split('.').next()?.to_string(); let n = from.size(&s)?; Some((s, n)) }))) {
                if !to.has(&sha, size) { from.hand_over(&sha, &to)?; }
            }
            for sha in d.collections.all.values().filter_map(|c| c.value.cover.strip_prefix("file:")) {
                if from.size(sha).is_some_and(|n| !to.has(sha, n)) { from.hand_over(sha, &to)?; }
            }
            let name = format!("devices/{}.json", d.device.id);
            if index.get(&name).is_none() && !to.0.join(&name).exists() { to.write(&d)?; }
        }
        Ok(())
    }

    async fn sync_steps(self: &Arc<Self>, folder: &Path, only: Option<String>) -> R<Total> {
        let mut total = Total::default();
        // The next rounds are for what the one before added: first repos, then what you picked from them, then its saves.
        for _ in 0..3 {
            let (me, dir, one) = (self.clone(), folder.to_path_buf(), only.clone());
            let (r, todo) = tokio::task::spawn_blocking(move || me.sync_files(&me.store(&dir), one.as_deref())).await.map_err(|e| e.to_string())??;
            total.up += r.up;
            total.down += r.down;
            total.waiting = r.waiting;
            total.lost = r.lost;
            total.skipped = r.skipped;
            total.ask = r.ask;
            total.conflicts.extend(r.conflicts);
            for (id, kind, url) in todo.art {
                if let Ok(x) = crate::steamgriddb::fetch(&self.http, &url).await { let _ = self.set_art(&id, &kind, &x, url); }
            }
            for (id, url) in todo.covers {
                if let Ok(x) = crate::steamgriddb::fetch(&self.http, &url).await { let _ = self.save_cover(&id, &x, &url); }
            }
            let mut added = false;
            for (id, r) in todo.add {
                let done = match r.input.strip_prefix(crate::own::INPUT) {
                    Some(name) => self.own_add(name, None, None, None).map(|_| ()),
                    None => self.add(&r.input, None, Some(r.title), None).await,
                };
                match done {
                    Ok(()) => added = true,
                    Err(e) => total.skipped.push(format!("{id}: {e}")),
                }
            }
            for (repo, ids) in todo.pick {
                match self.pick(&repo, &ids).await {
                    Ok(()) => added = true,
                    Err(e) => total.skipped.push(format!("{repo}: {e}")),
                }
            }
            if !added { break }
        }
        if only.is_none() { self.want_done()?; }
        Ok(total)
    }

    fn wanted(&self) -> HashSet<String> { self.db.setting(WANT).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default() }

    /// You chose these in the "In your cloud" list. The next sync gets them.
    pub fn want(&self, ids: Vec<String>) -> R<()> {
        let mut all = self.wanted();
        all.extend(ids);
        self.db.set_setting(WANT, &serde_json::to_string(&all).map_err(|e| e.to_string())?)
    }

    /// Forgets the ones that are here now. The others stay, so a sync without internet can be tried again.
    fn want_done(&self) -> R<()> {
        let (mut all, here) = (self.wanted(), self.db.boxes()?);
        if all.is_empty() { return Ok(()) }
        all.retain(|id| !here.iter().any(|b| b.id == *id));
        self.db.set_setting(WANT, &serde_json::to_string(&all).map_err(|e| e.to_string())?)
    }

    fn sync_files(&self, store: &Store, only: Option<&str>) -> R<(Total, Todo)> {
        store.prepare()?;
        let mut all = store.read()?;
        // A file of our own is one of them: it holds what we knew last time.
        let mut m = merge(&all);
        let mut todo = Todo::default();
        let mut total = Total::default();

        // Repositories
        let local = self.db.repos()?;
        let mut log = self.repo_log();
        for r in &local { log.entry(r.id.clone()).or_insert_with(|| Timed { time: 1, value: repo_entry(r, true) }); }
        for (id, e) in &log { m.repos.entry(id.clone()).and_modify(|x| x.merge(e)).or_insert_with(|| e.clone()); }
        let boxes = self.db.boxes()?;
        let want = self.wanted();
        for (id, e) in &m.repos {
            let here = local.iter().find(|r| r.id == *id);
            if e.value.present && here.is_none() && only.is_none() && m.repo_comes(id, &want) && self.provided_by(&e.value.input).is_none() { todo.add.push((id.clone(), e.value.clone())); }
            // Removed elsewhere. If one of its apps is installed here, leave that decision to you.
            if !e.value.present && here.is_some() && only.is_none() && !boxes.iter().any(|b| b.repo_id == *id && b.installed.is_some()) { self.db.delete_repo(id)?; }
        }
        self.db.set_setting(REPO_LOG, &serde_json::to_string(&m.repos).map_err(|e| e.to_string())?)?;

        // What you picked from side repos
        for (id, p) in self.pick_log() { m.boxes.entry(id).or_default().picked.merge(&p); }
        for b in boxes.iter().filter(|b| b.id != b.repo_id && b.shortcut.is_none()) {
            let p = &mut m.boxes.entry(b.id.clone()).or_default().picked;
            if p.time == 0 { *p = Timed { time: 1, value: true }; }
        }
        for (id, e) in m.boxes.iter().filter(|_| only.is_none()) {
            let Some(repo) = local.iter().find(|r| r.entries.iter().any(|o| o.here && o.id == *id)) else { continue };
            match boxes.iter().find(|b| b.id == *id) {
                None if m.box_comes(id, &want) && (e.picked.value || (e.picked.time == 0 && e.installed)) => todo.pick.entry(repo.id.clone()).or_default().push(id.clone()),
                // Removed elsewhere. If the app is installed here, leave that decision to you.
                Some(b) if !e.picked.value && b.installed.is_none() => self.db.delete_box(id)?,
                _ => {}
            }
        }

        // Tiles that modules added
        for (id, s) in self.pin_log() { m.boxes.entry(id).or_default().shortcut.merge(&s); }
        let here = self.db.boxes()?;
        for (id, e) in m.boxes.iter().filter(|(_, e)| e.shortcut.time > 0) {
            let exists = here.iter().any(|b| b.id == *id);
            match &e.shortcut.value {
                Some(s) if !exists => if let Some(parent) = here.iter().find(|b| b.id == s.parent) { self.db.insert_box(&crate::shortcuts::tile(id, parent, s))?; },
                // A newer version of the module can say that it's part of a series.
                Some(s) if here.iter().any(|b| b.id == *id && b.shortcut.as_ref().is_some_and(|x| x.collection != s.collection)) => self.db.edit(id, |b| if let Some(x) = &mut b.shortcut { x.collection = s.collection.clone(); })?,
                None if exists => self.db.delete_box(id)?,
                _ => {}
            }
        }

        // Collections, and their covers
        m.collections = self.sync_collections(&m.collections)?;
        for (id, c) in m.collections.all.iter().filter(|(_, c)| !c.value.gone && !c.value.cover.is_empty()) {
            let (src, here) = (&c.value.cover, self.cover_file(id, &c.value.cover));
            match (src.strip_prefix("file:"), here) {
                (Some(sha), Some(p)) => if let Ok(d) = fs::read(p) { if installer::sha256(&d) == sha { store.save(sha, &d)?; } },
                (Some(sha), None) => if let Some(d) = store.load(sha) { let _ = self.save_cover(id, &d, src); },
                (None, None) => todo.covers.push((id.to_string(), src.to_string())),
                _ => {}
            }
        }

        // Written only after the backup itself is safely written. Otherwise a sync that fails halfway
        // would think that a deletion or a changed setting was already passed on.
        let mut handled: Vec<(String, Vec<PathBuf>)> = vec![];
        let mut later: Vec<(String, String)> = vec![];
        let mut arrived = vec![];
        let names: HashMap<String, String> = all.iter().map(|d| (d.device.id.clone(), d.device.name.clone())).collect();
        if only.is_none() { self.take_keys(&all)?; }
        let forget = only.is_none() && self.db.setting(FORGET).as_deref() == Some("1");
        // Backups that you used before may still have what's missing in this one.
        let mut olds: Vec<PathBuf> = self.db.setting(OLD_PLACE).filter(|s| !s.is_empty()).map(PathBuf::from).into_iter().collect();
        olds.extend(cloud_folders().into_iter().map(|c| c.path.into()));
        for b in self.db.boxes()? {
            let there = crate::sync::print(m.boxes.get(&b.id));
            let e = m.boxes.entry(b.id.clone()).or_default();
            e.name = b.name.clone();
            // Settings. Compare with what they were after the last sync, to see who changed something.
            let meta = format!("synced:{}", b.id);
            let base: Option<(Shared, PerOs)> = self.db.setting(&meta).and_then(|s| serde_json::from_str(&s).ok());
            for (kind, src) in &b.art_src {
                let Some(sha) = src.strip_prefix("file:").and_then(|s| s.split('.').next()) else { continue };
                if let Some(d) = b.artwork.get(kind).and_then(|p| fs::read(p).ok()) { if installer::sha256(&d) == sha { store.save(sha, &d)?; } }
            }
            let (mine, mine_os) = (shared(&b), per_os(&b));
            settle(&mut e.shared, &mine, base.as_ref().map(|x| &x.0), b.changed_at);
            let slot = e.per_os.entry(OS.into()).or_default();
            settle(slot, &mine_os, base.as_ref().map(|x| &x.1), b.changed_at);
            let (s, os) = (e.shared.value.clone(), slot.value.clone());

            for (d, n) in &b.playtime { let x = e.playtime.entry(d.clone()).or_default(); *x = (*x).max(*n); }
            e.last_played = e.last_played.max(b.last_played);
            e.installed = b.installed.is_some();
            e.app = b.source.is_some() || b.is_own();
            for (k, f) in &b.fetched { e.fetched.entry(k.clone()).and_modify(|x| x.merge(f)).or_insert_with(|| f.clone()); }
            if let Some(module) = &b.module {
                let on = if module.enabled { module.fingerprint() } else { String::new() };
                let slot = e.modules.entry(self.device.clone()).or_default();
                if slot.value != on { *slot = Timed { time: now().max(slot.time + 1), value: on }; }
                let elsewhere: Vec<(&String, &String)> = e.modules.iter().filter(|(d, v)| **d != self.device && !v.value.is_empty()).map(|(d, v)| (&v.value, names.get(d).unwrap_or(d))).collect();
                later.push((format!("module_elsewhere:{}", b.id), serde_json::to_string(&elsewhere).unwrap_or_default()));
            }
            for (k, i) in &b.backup_items { e.items.entry(k.clone()).and_modify(|x| x.merge(i)).or_insert_with(|| i.clone()); }
            for (k, c) in &b.programs { e.programs.entry(k.clone()).and_modify(|x| x.merge(c)).or_insert_with(|| c.clone()); }
            let (play, last, fetched, programs) = (e.playtime.clone(), e.last_played, e.fetched.clone(), e.programs.clone());
            let meta_after = serde_json::to_string(&(&s, &os)).map_err(|e| e.to_string())?;
            let edited = self.db.edit(&b.id, |b| {
                for (d, n) in play { let x = b.playtime.entry(d).or_default(); *x = (*x).max(n); }
                b.last_played = b.last_played.max(last);
                for (k, f) in fetched { b.fetched.entry(k).and_modify(|x| x.merge(&f)).or_insert(f); }
                for (k, c) in programs { b.programs.entry(k).and_modify(|x| x.merge(&c)).or_insert(c); }
                // Did you change something in the last second, while we were busy? Then leave it for the next sync.
                if shared(b) == mine { apply_shared(b, &s); }
                if per_os(b) == mine_os { apply_os(b, &os); }
                b.clone()
            });
            // Removed while we were busy, like a tile. The next sync picks that up.
            let Ok(b) = edited else { continue };
            later.push((meta, meta_after));

            for (kind, src) in &s.art {
                if b.shows_art(kind, src) { continue }
                match src.strip_prefix("file:").and_then(|s| s.split('.').next()) {
                    Some(sha) => if let Some(d) = store.load(sha) { let _ = self.set_art(&b.id, kind, &d, src.clone()); },
                    None => todo.art.push((b.id.clone(), kind.clone(), src.clone())),
                }
            }
            let who = |id: &str| if id == self.device { Some(device_name()) } else { names.get(id).cloned() };
            let shown = format!("latest_save:{}", b.id);
            later.push((shown.clone(), e.show_save(who).to_string()));
            // Saves
            if b.no_backup || only.is_some_and(|o| o != b.id) || self.busy.lock().unwrap().contains(&b.id) { continue }
            let stop = || self.running.lock().unwrap().contains(&b.id);
            if stop() { continue }
            if only.is_none() && !self.due(&b, &there) {
                // Nothing new here, and nothing new in the lists. What we left out last time still counts.
                total.skipped.extend(self.last_look(&b.id).map(|l| l.skipped).unwrap_or_default());
                let save = e.show_save(who).to_string();
                if self.db.setting(&shown).as_ref() != Some(&save) { arrived.push(b.clone()); }
                continue
            }
            // Before we look: what changes in the meantime is for the next time.
            let rules = self.rules_of(&b);
            self.sync_note(json!({ "step": "check", "name": b.name }));
            let ignore = self.downloads(&b);
            let setting = format!("saves:{}", b.id);
            let mut known: Known = self.db.setting(&setting).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
            let backups = self.data.join("save-backups").join(&b.id);
            let gone = format!("deleted:{}", b.id);
            let deleted: Vec<PathBuf> = self.db.setting(&gone).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
            let limit = match self.backup_limit() { 0 => u64::MAX, mb => mb << 20 };
            let folders = self.save_folders(&b);
            let newest = latest_save(&e.files);
            let r = sync_saves(&folders, &mut known, &mut e.files, &mut e.items, &Job { store, backups: &backups, ignore: &ignore, limit, deleted: &deleted, stop: &stop, search: &|key, e| self.find_lost(&b, &olds, key, e) });
            // Only a save from this computer can make it newer.
            if let Some(t) = latest_save(&e.files).filter(|t| newest.is_none_or(|n| *t > n)) { e.saved = Timed { time: t, value: self.device.clone() }; }
            let save = e.show_save(who).to_string();
            // Also when it's only now known which computer made it.
            if r.as_ref().is_ok_and(|r| r.down > 0) || self.db.setting(&shown).as_ref() != Some(&save) { arrived.push(b.clone()); }
            later.push((shown, save));
            // Somebody can throw away files in Google Drive. If this computer still has that save, put it back.
            if r.is_ok() && store.1.is_some() {
                for f in &folders {
                    let prefix = format!("{}/", f.key);
                    for (k, s) in &known {
                        let Some(rel) = k.strip_prefix(&prefix) else { continue };
                        if e.files.get(k).is_some_and(|x| x.value.sha.as_ref() == Some(&s.sha)) && !store.has(&s.sha, s.size) && f.root.join(rel).is_file() { store.add(&f.root.join(rel), &s.sha, s.size)?; }
                    }
                }
            }
            // Something may have been deleted while we were busy. That's for the next round.
            if r.is_ok() && !deleted.is_empty() { handled.push((gone, deleted)); }
            let chosen = e.items.clone();
            let _ = self.db.edit(&b.id, |b| for (k, i) in chosen { b.backup_items.entry(k).and_modify(|x| x.merge(&i)).or_insert(i); });
            // Also remember what did work if something failed halfway.
            later.push((setting, serde_json::to_string(&known).map_err(|e| e.to_string())?));
            let done = r.as_ref().ok().filter(|r| r.waiting == 0 && r.ask.is_empty() && r.lost.is_empty() && !forget).map(|r| r.skipped.iter().map(|c| format!("{}: {c}", b.name)).collect::<Vec<_>>());
            match r {
                Ok(r) => {
                    if r.up + r.down > 0 { self.log(&b.id, format!("Saves synced: {} to the backup, {} from it", r.up, r.down)); }
                    for c in &r.conflicts { self.log(&b.id, format!("{c} changed on two computers. The newest was kept, the other is in {}", backups.display())); }
                    total.up += r.up;
                    total.down += r.down;
                    if forget {
                        // You said to stop looking. The other computers do that too, from this list.
                        for k in &r.lost { if let Some(t) = e.files.get_mut(k) { *t = Timed { time: now().max(t.time + 1), value: Entry::default() }; } }
                    } else {
                        total.waiting += r.waiting;
                        total.lost.extend(r.lost.iter().map(|k| format!("{}: {}", b.name, k.split_once('/').map_or(k.as_str(), |x| x.1))));
                    }
                    total.ask.extend(r.ask.into_iter().map(|i| (b.id.clone(), b.name.clone(), i)));
                    total.conflicts.extend(r.conflicts.into_iter().map(|c| format!("{}: {c}", b.name)));
                    total.skipped.extend(r.skipped.into_iter().map(|c| format!("{}: {c}", b.name)));
                }
                Err(x) => total.skipped.push(format!("{}: {x}", b.name)),
            }
            // Is anything still open, like a question for you or a file that hasn't arrived? Then look again next time.
            let look = done.filter(|_| !stop()).map(|skipped| Looked { there: crate::sync::print(Some(e)), rules: self.rules_after(&b, rules, &e.items), skipped });
            later.push((format!("looked:{}", b.id), look.and_then(|l| serde_json::to_string(&l).ok()).unwrap_or_default()));
        }

        m.version = 1;
        m.device = Device { id: self.device.clone(), name: device_name(), os: OS.into() };
        m.keys = self.keys_for_backup()?;
        // The same as last time? Then don't send it again: your other computers would all get it, for nothing.
        let old = all.iter().find(|d| d.device.id == self.device);
        m.saved_at = old.map_or(0, |d| d.saved_at);
        if m.saved_at < now() - DAY / 2 || old.and_then(|d| serde_json::to_string(d).ok()) != serde_json::to_string(&m).ok() {
            m.saved_at = now();
            store.write(&m)?;
        }
        for (k, v) in later { self.db.set_setting(&k, &v)?; }
        for b in arrived { self.save_arrived(&b); }
        for (k, done) in handled {
            let left: Vec<PathBuf> = self.db.setting(&k).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
            self.db.set_setting(&k, &serde_json::to_string(&left.into_iter().filter(|p| !done.contains(p)).collect::<Vec<_>>()).unwrap_or_default())?;
        }
        if forget { self.db.set_setting(FORGET, "")?; }
        if only.is_none() {
            all.retain(|d| d.device.id != self.device);
            all.push(m);
            store.clean(&all);
        }
        Ok((total, todo))
    }

    /// The keys that may go in a backup, and where they're kept. Not the one for GitHub: that one can open your account.
    fn key_names(&self) -> R<Vec<String>> {
        let mut names = vec![crate::SGDB_KEY.to_string()];
        for b in self.db.boxes()? { names.extend(b.module.iter().flat_map(|m| m.def.secrets.keys()).map(|n| Core::secret_id(&b, n))); }
        Ok(names)
    }

    fn key_time(&self, name: &str) -> i64 { self.db.setting(&format!("key_time:{name}")).and_then(|t| t.parse().ok()).unwrap_or(0) }

    /// You filled in, changed or removed a key on this computer.
    pub fn key_changed(self: &Arc<Self>, name: &str) {
        let _ = self.db.set_setting(&format!("key_time:{name}"), &now().max(self.key_time(name) + 1).to_string());
        if self.backs_up_keys() { self.sync_later(None); }
    }

    pub fn backs_up_keys(&self) -> bool { self.db.setting("backup_keys").as_deref() == Some("1") }

    fn local_key(&self, name: &str) -> Option<String> {
        if name == crate::SGDB_KEY { self.keys.lock().unwrap().get(name).cloned() } else { self.module_keys.lock().unwrap().get(name).cloned() }
    }

    fn keys_for_backup(&self) -> R<BTreeMap<String, Timed<String>>> {
        if !self.backs_up_keys() { return Ok(Default::default()) }
        Ok(self.key_names()?.into_iter().filter_map(|n| Some((n.clone(), Timed { time: self.key_time(&n), value: self.local_key(&n)? }))).collect())
    }

    /// Keys from your other computers. One that you changed or removed here later than that stays as it is.
    fn take_keys(&self, all: &[DeviceFile]) -> R<()> {
        for name in self.key_names()? {
            let Some(new) = all.iter().filter(|d| d.device.id != self.device).filter_map(|d| d.keys.get(&name)).max_by_key(|k| k.time) else { continue };
            if !wants_key(self.local_key(&name).is_some(), self.key_time(&name), new) { continue }
            secrets::save(&self.data, &name, &new.value)?;
            if name == crate::SGDB_KEY { self.keys.lock().unwrap().insert(crate::SGDB_KEY, new.value.clone()); } else { self.module_keys.lock().unwrap().insert(name.clone(), new.value.clone()); }
            self.db.set_setting(&format!("key_time:{name}"), &new.time.to_string())?;
        }
        Ok(())
    }

    /// On which other computers did you turn on exactly this module? Empty if it's on here, or if you already answered.
    pub fn module_elsewhere(&self, b: &crate::model::AppBox) -> Vec<String> {
        let Some(m) = b.module.as_ref().filter(|m| !m.enabled) else { return vec![] };
        let print = m.fingerprint();
        if self.db.setting(&format!("module_asked:{}", b.id)).as_ref() == Some(&print) { return vec![] }
        let there: Vec<(String, String)> = self.db.setting(&format!("module_elsewhere:{}", b.id)).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        there.into_iter().filter(|(p, _)| *p == print).map(|(_, name)| name).collect()
    }

    /// After you changed how something looks or works. Waits a moment, because you may be changing more.
    pub fn sync_soon(self: &Arc<Self>) {
        if self.backup_folder().is_none() { return }
        let me = self.clone();
        let mine = me.changes.fetch_add(1, Ordering::SeqCst) + 1;
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(4)).await;
            if me.changes.load(Ordering::SeqCst) == mine { let _ = me.sync(None).await; }
        });
    }

    /// Runs after an app closed or was installed. Problems show up in the settings, not as a popup.
    pub fn sync_later(self: &Arc<Self>, id: Option<String>) {
        if self.backup_folder().is_none() { return }
        let me = self.clone();
        tauri::async_runtime::spawn(async move { let _ = me.sync(id.as_deref()).await; });
    }

    /// Gets the newest saves just before you play. Doesn't hold you up for long if the backup is slow.
    pub async fn sync_before_play(self: &Arc<Self>, id: &str) {
        if let Err(e) = self.ready_to_play(id).await { self.log(id, e); }
        if self.backup_folder().is_none() { return }
        let (me, box_id) = (self.clone(), id.to_string());
        let job = tauri::async_runtime::spawn(async move { me.sync(Some(&box_id)).await });
        // When time is up, the job goes on. It stops by itself once the app is marked as running.
        let _ = tokio::time::timeout(Duration::from_secs(12), job).await;
    }
}

fn wants_key(have: bool, my_time: i64, new: &Timed<String>) -> bool {
    let sane = !new.value.is_empty() && new.value.len() < 4096 && new.value.chars().all(|c| c.is_ascii() && !c.is_control());
    sane && (new.time > my_time || (!have && my_time == 0))
}

/// Works out which value counts: the one in the backup, or the one on this computer.
fn settle<T: Clone + PartialEq + serde::Serialize>(there: &mut Timed<T>, mine: &T, base: Option<&T>, changed_at: i64) {
    let changed = match base { Some(b) => b != mine, None => changed_at > 0 };
    if there.time == 0 { *there = Timed { time: changed_at.max(1), value: mine.clone() }; return }
    if !changed { return }
    // Nobody else changed it since our last sync? Then ours is the newest, whatever the clocks say.
    let after = if base == Some(&there.value) { there.time + 1 } else { 0 };
    there.merge(&Timed { time: changed_at.max(after), value: mine.clone() });
}

/// What a backup holds, for the restore screen.
pub fn inspect(folder: &Path) -> R<Value> {
    let store = Store::at(folder);
    if !store.0.join("devices").is_dir() { return Ok(json!({ "found": false })) }
    let all = store.read()?;
    let m = merge(&all);
    let apps: Vec<Value> = m.boxes.iter().filter(|(id, b)| b.app && (m.repos.contains_key(*id) || b.picked.value || (b.picked.time == 0 && (b.installed || !b.files.is_empty()))) && m.repos.iter().any(|(r, e)| e.value.present && (belongs(id, r)))).map(|(id, b)| {
        let files: Vec<&Entry> = b.files.values().map(|f| &f.value).filter(|f| f.sha.is_some()).collect();
        json!({ "id": id, "name": b.name, "playtime": b.playtime.values().sum::<u64>(), "installed": b.installed, "own": crate::own::is_id(id), "program": crate::own::copy_for(&b.programs, OS).map(|(_, c)| c.value.size), "program_from": crate::own::copy_for(&b.programs, OS).map(|(from, c)| if c.value.kind.is_empty() { from.clone() } else { c.value.kind.clone() }), "latest_save": b.show_save(|id| all.iter().find(|d| d.device.id == id).map(|d| d.device.name.clone())), "saves": files.len(), "size": files.iter().map(|f| f.size).sum::<u64>() })
    }).collect();
    let devices: Vec<Value> = all.iter().map(|d| json!({ "name": d.device.name, "os": d.device.os, "time": d.saved_at })).collect();
    Ok(json!({ "found": !all.is_empty(), "apps": apps, "devices": devices, "repos": m.repos.values().filter(|r| r.value.present).count() }))
}

fn repo_entry(r: &Repo, present: bool) -> RepoEntry {
    RepoEntry { input: if r.mode == "local" { format!("{}{}", crate::own::INPUT, r.name) } else { r.reference().input() }, title: r.title.clone(), present }
}

fn shared(b: &AppBox) -> Shared {
    Shared {
        favorite: b.favorite, prerelease: b.prerelease, develop_repo: b.develop_repo.clone(), auto_update: b.settings.auto_update, no_backup: b.no_backup, hide_playing: b.hide_playing, contained: b.contained, own_shelf: b.own_shelf.clone(),
        appearance: b.appearance.clone(), sgdb_id: b.sgdb_id, no_art: b.no_art, pasted: b.pasted.clone(), art: b.art_src.clone(), save_dirs: b.save_dirs.clone(),
        module_settings: b.module.as_ref().map(|m| m.settings.clone()).unwrap_or_default(),
    }
}

fn apply_shared(b: &mut AppBox, s: &Shared) {
    b.favorite = s.favorite;
    b.prerelease = s.prerelease;
    if RepoRef::parse(&s.develop_repo).is_ok() || s.develop_repo.is_empty() { b.develop_repo = s.develop_repo.clone(); }
    b.settings.auto_update = s.auto_update;
    b.no_backup = s.no_backup;
    b.hide_playing = s.hide_playing;
    b.contained = s.contained;
    b.own_shelf = s.own_shelf.clone();
    b.appearance = s.appearance.clone();
    b.sgdb_id = s.sgdb_id;
    b.no_art = s.no_art;
    // None can also come from an older OpenClient, which doesn't know about links.
    if s.pasted.is_some() && s.pasted != b.pasted {
        b.pasted = s.pasted.clone();
        if let Some(r) = b.paste().and_then(|p| crate::pasted::newest(b, p).ok()) { b.latest = Some(r); }
    }
    if s.sgdb_id.is_some() || s.no_art { b.ask_art = false; } // answered on another computer
    // Images that were cleared elsewhere. Ones without a known source (from older versions) stay.
    let was = std::mem::replace(&mut b.art_src, s.art.clone());
    b.artwork.retain(|k, _| s.art.contains_key(k) || !was.contains_key(k));
    b.save_dirs = s.save_dirs.clone();
    if let Some(m) = &mut b.module { if !s.module_settings.is_null() { m.settings = s.module_settings.clone(); } }
}

fn per_os(b: &AppBox) -> PerOs {
    PerOs { asset_match: b.asset_match.clone(), executable: b.settings.executable.clone(), args: b.settings.args.clone(), env: b.settings.env.clone() }
}

fn apply_os(b: &mut AppBox, s: &PerOs) {
    b.asset_match = s.asset_match.clone();
    b.settings.executable = s.executable.clone();
    b.settings.args = s.args.clone();
    b.settings.env = s.env.clone();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_from_another_computer() {
        let key = |t, v: &str| Timed { time: t, value: v.to_string() };
        assert!(wants_key(false, 0, &key(0, "abc")), "a new computer takes it");
        assert!(!wants_key(true, 0, &key(0, "abc")), "one you already have here stays");
        assert!(wants_key(true, 5, &key(9, "abc")), "replaced elsewhere, later");
        assert!(!wants_key(false, 9, &key(5, "abc")), "removed here after that");
        assert!(!wants_key(false, 0, &key(0, "a\nb")) && !wants_key(false, 0, &key(3, "")));
    }

    #[test]
    fn settings_from_two_computers_dont_undo_each_other() {
        let mut there = Timed::<String>::default();
        settle(&mut there, &"start".into(), None, 0);
        assert_eq!(there.value, "start");
        settle(&mut there, &"from a".into(), Some(&"start".to_string()), 50);
        // b didn't touch this setting, so its old value doesn't count.
        settle(&mut there, &"start".into(), Some(&"start".to_string()), 900);
        assert_eq!(there.value, "from a");
        // The clock of b is behind, but it saw a's value before changing it.
        settle(&mut there, &"from b".into(), Some(&"from a".to_string()), 10);
        assert_eq!(there.value, "from b");
        // A new computer with untouched settings takes over what's there.
        settle(&mut there, &"default".into(), None, 0);
        assert_eq!(there.value, "from b");
    }

    #[test]
    fn a_new_cover_from_another_computer_is_downloaded() {
        let t = tempfile::tempdir().unwrap();
        let old = t.path().join("grid-1.png");
        fs::write(&old, "old").unwrap();
        let art = |u: &str| BTreeMap::from([("grid".to_string(), u.to_string())]);
        let mut here = AppBox { artwork: art(&old.to_string_lossy()), art_src: art("https://x/old"), art_here: art("https://x/old"), ..Default::default() };
        assert!(here.shows_art("grid", "https://x/old"));
        apply_shared(&mut here, &shared(&AppBox { art_src: art("https://x/new"), ..Default::default() }));
        assert!(!here.shows_art("grid", "https://x/new"), "the old cover on this disk isn't the new one");
        assert!(here.artwork.contains_key("grid"), "until then the old one stays visible");
    }

    #[test]
    fn you_only_say_once_which_one_it_is() {
        let asking = || AppBox { ask_art: true, ..Default::default() };
        let mut here = asking();
        apply_shared(&mut here, &shared(&asking()));
        assert!(here.ask_art, "nobody answered yet");
        apply_shared(&mut here, &shared(&AppBox { no_art: true, ..Default::default() }));
        assert!(here.no_art && !here.ask_art);
        let mut here = asking();
        apply_shared(&mut here, &shared(&AppBox { sgdb_id: Some(7), ..Default::default() }));
        assert!(here.sgdb_id == Some(7) && !here.ask_art);
    }

    #[test]
    fn your_shelf_goes_to_your_other_computers() {
        let mut there = AppBox::default();
        apply_shared(&mut there, &shared(&AppBox { own_shelf: Some("media".into()), hide_playing: true, ..Default::default() }));
        assert!(there.hide_playing, "what you hide from friends stays hidden on your other computers");
        assert_eq!(there.own_shelf.as_deref(), Some("media"));
    }

    #[test]
    fn far_too_broad_save_folders_are_refused() {
        let home = dirs::home_dir().unwrap();
        let at = rpc::Place { app: "/a/b/c".into(), data: None, ..Default::default() };
        for bad in ["/", "~/", "/home", "relative/x"] { assert!(rpc::expand(bad, &at).and_then(save_root).is_none(), "{bad}"); }
        assert_eq!(rpc::expand("~/Games/Saves", &at).and_then(save_root), Some(home.join("Games/Saves")));
        assert_eq!(rpc::expand("{app}/instances", &at).and_then(save_root), Some("/a/b/c/instances".into()));
    }
}
