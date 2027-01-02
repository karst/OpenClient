//! The heart of the backend. Every function marked `#[tauri::command]` can be called from
//! the React side with `invoke("name", { ... })`. They return `Result`: Ok = data, Err = message for the user.

mod audio;
mod battery;
mod before;
mod backup;
mod cloud;
mod db;
mod discord;
mod drive;
mod gamepad;
mod home;
mod installer;
mod library;
mod model;
mod music;
mod modnet;
mod own;
mod handover;
mod pasted;
mod moving;
mod flash;
mod disc;
mod programs;
mod repos;
mod rpc;
mod runner;
mod screen;
mod secrets;
mod settings;
mod find;
mod folders;
mod games;
mod shelves;
mod collections;
mod sites;
mod shortcuts;
mod notes;
mod sounds;
mod layouts;
mod overlay;
mod ended;
mod family;
mod handoff;
mod start11;
mod startmenu;
mod steam;
mod swap;
mod tools;
mod steamgriddb;
mod sync;
mod twins;
mod updater;

use db::Db;
use installer::BoxDir;
use library::Library;
use model::*;
use repos::{GitHub, RepoRef};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{BufRead, BufReader},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};

type R<T> = Result<T, String>;
type St<'a> = State<'a, Arc<Core>>;

const SGDB_KEY: &str = "STEAMGRIDDB_API_KEY";
const GITHUB_KEY: &str = "OPENCLIENT_GITHUB_TOKEN";

/// A script that was downloaded and shown to the user, waiting for their yes.
struct Offer { body: Vec<u8>, sha256: String }

/// After this long you can always try again.
const PATIENCE: Duration = Duration::from_secs(60);
/// Where we can't see windows, a program that's still open after this is really there.
const SETTLE: Duration = Duration::from_secs(5);
/// Is the game there? `shown`: do we see its window? None if this system doesn't tell.
fn is_up(shown: Option<bool>, since: Duration) -> bool { shown.unwrap_or(since >= SETTLE) || since >= PATIENCE }

struct Core {
    app: AppHandle,
    db: Db,
    http: reqwest::Client,
    data: PathBuf,
    /// Where `data` normally is, see home.rs
    usual: PathBuf,
    /// A made-up name for this computer, to tell play time and backups apart.
    device: String,
    keys: Mutex<HashMap<&'static str, String>>,
    /// Keys for modules. They're never sent to the module or to our own page.
    module_keys: Mutex<HashMap<String, String>>,
    /// Games being copied: box and path, see games.rs
    copying: Mutex<HashSet<(String, String)>>,
    copy_turn: Mutex<()>,
    /// Apps that were already on this computer, see before.rs
    old: Mutex<HashMap<String, before::Found>>,
    /// Counts your changes, see `sync_soon`.
    changes: std::sync::atomic::AtomicU64,
    /// Boxes that are being installed, updated or removed right now.
    busy: Mutex<HashSet<String>>,
    running: Mutex<HashSet<String>>,
    /// Boxes that you just started, until we see the game. Then you can't start them a second time by accident.
    starting: Mutex<HashSet<String>>,
    /// Your browser is downloading these, see pasted.rs.
    waiting: Mutex<HashSet<String>>,
    /// The download went wrong without a window, so the next time the browser stays open.
    keep_browser: Mutex<HashSet<String>>,
    /// The programs of every open game. The bool: you chose to force it to close.
    games_open: Mutex<HashMap<String, (Arc<Mutex<family::Family>>, bool)>>,
    offers: Mutex<HashMap<String, Offer>>,
    checking: tokio::sync::Mutex<()>,
    syncing: tokio::sync::Mutex<()>,
    /// What the sync is doing right now, see `sync_note`.
    sync_step: Mutex<Value>,
    /// Steam started OpenClient just for this app, so close when it's done.
    quit_after: Mutex<Option<String>>,
    /// How each app ended the last time, for modules. See ended.rs.
    ends: Mutex<std::collections::HashMap<String, Value>>,
    /// Goes up when another app changed a folder that this one shares. Then its module looks again.
    touched: Mutex<std::collections::HashMap<String, u64>>,
    /// Apps that a module starts to do a job, and not to play. They tell how far they are, see `how_far`.
    /// The file is where the app writes that, if it isn't to us.
    jobs: Mutex<HashMap<String, Option<PathBuf>>>,
    /// Which game a module is about to start in its app, and what to look for on SteamGridDB. See `Playing`.
    titles: Mutex<HashMap<String, (String, String)>>,
    /// What your friends see in Discord. See discord.rs.
    discord: discord::Discord,
    friends_see: Mutex<discord::Open>,
    /// This sync looks at every app. See backup.rs.
    full: std::sync::atomic::AtomicBool,
    /// Your Google Drive, if you signed in.
    drive: Arc<drive::Drive>,
    sounds: sounds::Sounds,
    music: Arc<music::Music>,
    /// Menu sounds of the module that is chosen in the settings.
    custom_sounds: Mutex<sounds::Set>,
    /// A newer OpenClient, if there is one.
    app_update: Mutex<Option<(Release, Asset)>>,
    /// Wakes the background check early when its setting changes.
    wake: tokio::sync::Notify,
}

/// What your friends may see of a game that starts.
#[derive(Default)]
struct Playing {
    name: String,
    /// You don't want to show this one.
    hidden: bool,
    image: Option<String>,
    /// Its number on SteamGridDB, or else what to look for there.
    game: Option<i64>,
    search: String,
    /// The tile on your main page, also if you started it from the page of its module.
    tile: Option<String>,
}

/// Marks a box as busy, and un-marks it automatically when it goes out of scope, even after an error.
struct Busy<'a>(&'a Core, String);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.busy.lock().unwrap().remove(&self.1);
        self.0.changed();
    }
}

impl Core {
    /// Tells the UI to reload its data.
    fn changed(&self) { let _ = self.app.emit("changed", ()); }

    fn log(&self, id: &str, line: impl Into<String>) {
        let _ = self.app.emit("log", json!({ "id": id, "line": line.into() }));
    }

    fn test_builds(&self) -> bool { self.db.setting("test_builds").as_deref() == Some("1") }
    fn steam_layer(&self) -> bool { self.db.setting("steam_layer").as_deref() != Some("0") }
    fn in_discord(&self) -> bool { self.db.setting("discord").as_deref() != Some("0") }
    /// Lets Steam start games with an entry of their own, so that your friends there see the name. See layouts.rs.
    fn steam_names(&self) -> bool { self.db.setting("steam_names").as_deref() != Some("0") }
    fn in_steam(&self) -> bool { self.db.setting("in_steam").as_deref() == Some("1") }
    fn sound_on(&self) -> bool { self.db.setting("sound_on").as_deref() != Some("0") }
    fn volume(&self) -> u8 { self.db.setting("sound_volume").and_then(|v| v.parse().ok()).unwrap_or(70) }
    fn auto_check(&self) -> bool { self.db.setting("check_on_start").as_deref() != Some("0") }
    fn libraries(&self) -> Vec<Library> {
        self.db.setting("libraries").and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
    }
    fn save_libraries(&self, l: &[Library]) -> R<()> { self.db.set_setting("libraries", &serde_json::to_string(l).map_err(|e| e.to_string())?) }
    fn default_library(&self) -> String { self.db.setting("library_default").unwrap_or_else(|| library::MAIN.into()) }
    fn library_path(&self, id: Option<&str>) -> PathBuf {
        let all = self.libraries();
        all.iter().find(|l| Some(l.id.as_str()) == id).or(all.first()).map(|l| l.path.clone()).unwrap_or_else(|| self.data.join(library::FOLDER))
    }
    /// The folder of an app, in whichever storage location it lives.
    fn dir(&self, id: &str) -> BoxDir {
        let lib = self.db.get(id).ok().and_then(|b| b.library);
        BoxDir(self.library_path(lib.as_deref()).join(id))
    }
    /// Where an app's files are: its program folder, and its own data folder if it uses that.
    fn place(&self, b: &AppBox) -> rpc::Place {
        let d = self.dir(&b.id);
        // Only apps of the same side repo, and only if the module says that it uses them.
        let others = b.module.iter().flat_map(|m| rpc::partners(&m.def, false)).filter_map(|n| {
            let o = self.db.get(&format!("{}--{}", b.repo_id, repos::slug(&n))).ok().filter(|o| o.repo_id == b.repo_id && o.id != b.id)?;
            Some((n, rpc::Other { data: o.is_contained().then(|| self.dir(&o.id).data()), folders: o.folders.clone() }))
        }).collect();
        rpc::Place { app: b.own_folder().unwrap_or_else(|| d.current()), data: b.is_contained().then(|| d.data()), folders: b.folders.clone(), others }
    }

    /// The apps with a module that uses the folder of this one.
    fn users_of(&self, b: &AppBox) -> Vec<String> {
        self.db.boxes().unwrap_or_default().into_iter().filter(|o| o.id != b.id && o.repo_id == b.repo_id && o.module.as_ref().is_some_and(|m| m.enabled && rpc::partners(&m.def, false).iter().any(|n| format!("{}--{}", b.repo_id, repos::slug(n)) == b.id))).map(|o| o.id).collect()
    }

    /// A save of this app came in from another computer. Its module looks again, and so do the ones that share it.
    fn save_arrived(&self, b: &AppBox) {
        let mut all = self.users_of(b);
        all.push(b.id.clone());
        let mut t = self.touched.lock().unwrap();
        for o in all { *t.entry(o).or_default() += 1; }
    }

    /// This app changed something. Modules that share a folder with it look again, and that folder goes in the backup.
    fn tell_partners(self: &Arc<Self>, b: &AppBox, wrote: bool) {
        let id = |n: &str| format!("{}--{}", b.repo_id, repos::slug(n));
        let mine: Vec<String> = b.module.iter().flat_map(|m| rpc::partners(&m.def, true)).map(|n| id(&n)).filter(|o| self.db.get(o).is_ok()).collect();
        let all: std::collections::BTreeSet<String> = self.users_of(b).into_iter().chain(mine.iter().filter(|_| wrote).cloned()).collect();
        if all.is_empty() { return }
        { let mut t = self.touched.lock().unwrap(); for o in all { *t.entry(o).or_default() += 1; } }
        self.changed();
        if wrote { for o in mine { self.sync_later(Some(o)); } }
    }
    fn art_dir(&self, id: &str) -> PathBuf { self.data.join("artwork").join(id) }
    fn key(&self, k: &str) -> Option<String> { self.keys.lock().unwrap().get(k).cloned() }
    fn github(&self) -> GitHub<'_> { GitHub { http: &self.http, token: self.key(GITHUB_KEY) } }

    fn claim(&self, id: &str) -> R<Busy<'_>> {
        if self.running.lock().unwrap().contains(id) { return Err("Close the app first, it's still running.".into()) }
        if !self.busy.lock().unwrap().insert(id.into()) { return Err("OpenClient is already working on this one.".into()) }
        self.changed();
        Ok(Busy(self, id.into()))
    }

    /// Updates the list of what a side repo offers, and the boxes you picked from it. Keeps everything the user set.
    /// `pick`: also make boxes for these.
    async fn sync_manifest(&self, repo: &mut Repo, m: &Manifest, pick: &[String]) -> R<()> {
        let r = &repo.reference();
        let rid = r.id();
        let first = repo.entries.is_empty() && repo.apps.is_empty();
        let offers = offered(r, m);
        if first {
            // Older versions made a box for everything. Leave out what you never used, it's in the browser now.
            for b in self.db.boxes()?.iter().filter(|b| b.repo_id == rid && b.id != rid && b.shortcut.is_none()) {
                let used = b.installed.is_some() || b.favorite || b.played() > 0 || b.module.as_ref().is_some_and(|m| m.enabled || m.changed) || self.dir(&b.id).0.exists();
                if !used { self.db.delete_box(&b.id)?; }
            }
        }
        let old = self.db.boxes()?;
        let here: Vec<&str> = offers.iter().filter(|o| o.here).map(|o| o.id.as_str()).collect();
        // Nothing to choose from? Then don't ask.
        let only = first && here.len() == 1;
        let mut keep = HashSet::new();
        for (e, o) in m.entries.iter().zip(&offers) {
            if !o.here { continue }
            let id = o.id.clone();
            keep.insert(id.clone());
            if !only && !pick.contains(&id) && !old.iter().any(|b| b.id == id) { continue }
            let module = match &e.module {
                None => None,
                Some(def) => {
                    let missing = |p: &str| format!("{p} is missing from the repo.");
                    let code = if def.entry.is_empty() { String::new() } else { self.github().file(r, &def.entry).await?.ok_or_else(|| missing(&def.entry))? };
                    let mut print = installer::sha256(code.as_bytes());
                    let mut files = vec![];
                    for (name, path) in &def.sounds {
                        let data = self.github().bytes(r, path).await?.ok_or_else(|| missing(path))?;
                        if !sounds::playable(&data) { return Err(format!("{path} isn't a .wav or .ogg sound of at most 1 MB.")) }
                        // The sounds count for the fingerprint too, so new ones need a new approval.
                        print = installer::sha256(format!("{print}{name}{}", installer::sha256(&data)).as_bytes());
                        files.push((name.clone(), data));
                    }
                    if !files.is_empty() {
                        let dir = self.data.join("sounds").join(&id);
                        let _ = fs::remove_dir_all(&dir);
                        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
                        for (n, d) in files { fs::write(dir.join(n), d).map_err(|e| e.to_string())?; }
                    }
                    Some((def.clone(), print, code))
                }
            };
            // Only text to read, so it isn't part of what you approve. Can't get it now? Then keep the one we have.
            let changelog = if e.changelog.is_empty() { Some(String::new()) } else { self.github().file(r, &e.changelog).await.ok().map(|t| cut(t.unwrap_or_default(), 100_000)) };
            let apply = |b: &mut AppBox| {
                if let Some(t) = changelog { b.changelog = t; }
                b.kind = e.kind.clone();
                b.name = e.name.clone();
                b.description = e.description.clone();
                let source = e.source.as_ref().and_then(|s| RepoRef::parse(&s.repo).ok());
                b.source = source.as_ref().map(RepoRef::full);
                b.pinned_tag = source.and_then(|s| s.git_ref);
                if let Some(d) = e.source.as_ref().and_then(|s| s.develop_repo.as_ref()).and_then(|d| RepoRef::parse(d).ok()) { b.develop_repo = d.full(); }
                b.feed = e.source.as_ref().and_then(|s| s.feed.clone());
                b.backup = e.backup.clone();
                b.data = e.data.clone();
                b.before = e.before.clone();
                b.shelf = e.shelf.clone();
                b.tiles_shelf = e.tiles_shelf.clone();
                b.asset_match = e.source.as_ref().and_then(|s| s.asset_match.get(&platform_key()).or(s.asset_match.get(OS)).cloned());
                b.look_for(e.steamgriddb.game_name.as_ref().unwrap_or(&e.name));
                if b.sgdb_id.is_none() && !b.no_art { b.sgdb_id = e.steamgriddb.steamgriddb_id; }
                b.module = module.map(|(def, code_sha256, code)| {
                    let was = b.module.take().unwrap_or_default();
                    // New code or new permissions? Then the old approval no longer counts.
                    let enabled = was.enabled && was.code_sha256 == code_sha256 && was.def == def;
                    let changed = was.changed && !enabled || was.enabled && !enabled;
                    Module { def, code, code_sha256, enabled, changed, settings: if was.settings.is_null() { json!({}) } else { was.settings } }
                });
            };
            if old.iter().any(|b| b.id == id) {
                self.db.edit(&id, apply)?;
            } else {
                let mut b = AppBox { id, repo_id: rid.clone(), added_at: now(), ..Default::default() };
                apply(&mut b);
                self.db.insert_box(&b)?;
            }
        }
        // Entries the repo dropped disappear, unless something is installed.
        for b in old.iter().filter(|b| b.repo_id == rid && !keep.contains(&b.id) && b.installed.is_none() && !b.shortcut.as_ref().is_some_and(|s| keep.contains(&s.parent))) {
            self.db.delete_box(&b.id)?;
        }
        repo.title = m.name.clone();
        repo.entries = offers;
        repo.apps = suggested(m);
        self.db.save_repo(repo)?;
        self.join_twins();
        Ok(())
    }

    /// Turns things that a side repo offers into boxes.
    pub async fn pick(self: &Arc<Self>, repo: &str, ids: &[String]) -> R<()> {
        let mut repo = self.db.repos()?.into_iter().find(|r| r.id == repo).ok_or("That repository is gone.")?;
        if let Some(id) = ids.iter().find(|i| !repo.entries.iter().any(|o| o.here && o.id == **i)) { return Err(format!("{id} isn't available here.")) }
        let r = repo.reference();
        let m = self.github().manifest(&r).await?.ok_or("openclient-repo.json is gone from this repo.")?;
        self.sync_manifest(&mut repo, &m, ids).await?;
        for id in ids {
            let b = self.db.get(id)?;
            // No release found now? The next check tries again.
            if b.source.is_some() { if let Ok(rel) = self.github().newest(&b).await { self.db.edit(id, |b| { b.latest = rel; b.checked_at = Some(now()); })?; } }
        }
        self.changed();
        self.art_for(ids.to_vec());
        Ok(())
    }

    /// Looks for covers in the background.
    fn art_for(self: &Arc<Self>, ids: Vec<String>) {
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            // Busy syncing? Wait for that: the backup may bring the artwork that you chose on another computer.
            drop(me.syncing.lock().await);
            for id in ids { if me.db.get(&id).is_ok_and(|b| b.art_src.is_empty() && !b.ask_art) { let _ = me.auto_art(&id).await; } }
        });
    }

    async fn refresh_repo(&self, repo: &mut Repo) -> R<()> {
        if repo.mode != "manifest" { return Ok(()) }
        let r = repo.reference();
        let m = self.github().manifest(&r).await?.ok_or("openclient-repo.json is gone from this repo.")?;
        self.sync_manifest(repo, &m, &[]).await
    }

    /// Asks GitHub for the newest release of every box. Returns one message per problem.
    async fn check(&self, only_repo: Option<&str>) -> R<Vec<String>> {
        let _one_at_a_time = self.checking.lock().await;
        let mut problems = vec![];
        for mut repo in self.db.repos()?.into_iter().filter(|r| r.mode != "local" && only_repo.is_none_or(|o| o == r.id)) {
            let mut error = self.refresh_repo(&mut repo).await.err();
            for b in self.db.boxes()?.into_iter().filter(|b| b.repo_id == repo.id) {
                if b.source.is_none() { continue }
                match self.github().newest(&b).await {
                    Ok(rel) => self.db.edit(&b.id, |b| { b.latest = rel; b.checked_at = Some(now()); })?,
                    Err(e) => error = Some(e),
                }
            }
            if let Some(e) = &error { problems.push(format!("{}: {e}", repo.title)); }
            if repo.error != error {
                repo.error = error;
                self.db.save_repo(&repo)?;
            }
        }
        if only_repo.is_none() {
            self.db.set_setting("last_check", &now().to_string())?;
            // All of them failed? Probably no internet, so this version hasn't really read them yet.
            if problems.len() < self.db.repos()?.len() { self.db.set_setting("last_check_by", &version())?; }
        }
        self.changed();
        Ok(problems)
    }

    /// `library` is where a new app goes. An installed one stays where it is.
    async fn install(&self, id: &str, library: Option<String>) -> R<()> {
        let _busy = self.claim(id)?;
        let b = self.db.get(id)?;
        if b.source.is_none() { return Err("There is nothing to install for this box.".into()) }
        if b.installed.is_none() {
            let lib = library.unwrap_or_else(|| self.default_library());
            // Files from before you uninstalled it move along to the new place.
            let (old, new) = (self.dir(id).0, self.library_path(Some(&lib)).join(id));
            if old != new && old.exists() { tokio::task::spawn_blocking(move || library::move_dir(&old, &new)).await.map_err(|e| e.to_string())??; }
            self.db.edit(id, |b| b.library = Some(lib))?;
        }
        // Say it now, and not after a long download.
        library::writable(&self.library_path(self.db.get(id)?.library.as_deref()))?;
        let rel = self.github().newest(&b).await?.ok_or("This project hasn't published a release yet.")?;
        let asset = repos::file_for(&b, &rel).cloned()
            .ok_or("This release has no download that fits this computer. You can pick a file in Settings.")?;
        self.log(id, format!("Release {}: {}", rel.tag, asset.name));

        let hash = match asset.digest.as_deref().and_then(|d| d.strip_prefix("sha256:")) {
            Some(h) => Some(h.to_string()),
            None => match &b.feed { Some(f) if !f.sums.is_empty() => self.github().feed_sum(f, &rel.tag).await?, _ => self.checksum_file(&rel, &asset.name).await },
        };
        let last = Mutex::new(Instant::now() - Duration::from_secs(1));
        let stage = |s: &str, done: u64, total: u64| {
            // A few updates per second is plenty; thousands would slow the UI down.
            let mut l = last.lock().unwrap();
            if done == total || l.elapsed() > Duration::from_millis(120) {
                *l = Instant::now();
                let _ = self.app.emit("progress", json!({ "id": id, "stage": s, "done": done, "total": total }));
            }
        };
        let part = self.data.join("downloads").join(format!("{id}--{}--{}.part", repos::slug(&rel.tag), repos::slug(&asset.name)));
        let verified = hash.is_some();
        let result = installer::install(&self.http, self.dir(id), part, &asset, hash, &stage).await;
        let _ = self.app.emit("progress", json!({ "id": id, "stage": "", "done": 0, "total": 0 }));
        let sha256 = result.inspect_err(|e| self.log(id, e.clone()))?;
        let executable = self.executables(&b).into_iter().next();
        let inst = Installed { version: rel.tag.clone(), asset: asset.name, sha256, verified, executable, develop: rel.prerelease };
        self.log(id, format!("SHA-256 {} ({})", inst.sha256, if inst.verified { "matches the published hash" } else { "the project didn't publish a hash to compare with" }));
        self.log(id, format!("Installed {}", inst.version));
        self.db.edit(id, |b| {
            b.previous = b.installed.replace(inst);
            b.skipped = None;
            b.latest = Some(rel);
            b.checked_at = Some(now());
            self.fit_installed(b);
        })
    }

    /// A Windows game on Linux needs Proton. Take the best one, unless you chose something yourself.
    fn fit_installed(&self, b: &mut AppBox) {
        if let Some(p) = b.installed.as_ref().and_then(|i| i.executable.clone()).filter(|_| b.paste().is_some()) { own::fit_runner(b, std::path::Path::new(&p)); }
    }

    /// The same as `install`, for a zip that you downloaded yourself. The zip stays where it is.
    pub async fn install_zip(&self, id: &str, zip: &std::path::Path, name: String, version: String, library: Option<String>) -> R<()> {
        let _busy = self.claim(id)?;
        if self.db.get(id)?.installed.is_none() { let lib = library.unwrap_or_else(|| self.default_library()); self.db.edit(id, |b| b.library = Some(lib))?; }
        library::writable(&self.library_path(self.db.get(id)?.library.as_deref()))?;
        let _ = self.app.emit("progress", json!({ "id": id, "stage": "Unpacking", "done": 1, "total": 1 }));
        let (dir, from, n) = (self.dir(id), zip.to_path_buf(), name.clone());
        let done = tokio::task::spawn_blocking(move || { let h = installer::sha256_file(&from)?; dir.install(&from, &n)?; Ok::<_, String>(h) }).await.map_err(|e| e.to_string()).and_then(|r| r);
        let _ = self.app.emit("progress", json!({ "id": id, "stage": "", "done": 0, "total": 0 }));
        let sha256 = done.inspect_err(|e| self.log(id, e.clone()))?;
        let executable = self.executables(&self.db.get(id)?).into_iter().next();
        self.log(id, format!("Installed {version} from a file of yours"));
        self.db.edit(id, |b| {
            b.previous = b.installed.replace(Installed { version: version.clone(), asset: name, sha256, verified: false, executable, develop: false });
            // It's the version that you have now, so don't offer another one until you paste a link.
            b.skipped = b.latest.as_ref().map(|l| l.tag.clone()).filter(|t| *t != version);
            self.fit_installed(b);
        })?;
        self.changed();
        Ok(())
    }

    /// Programs inside an installed app, best guess first.
    fn executables(&self, b: &AppBox) -> Vec<String> {
        let name = b.source.as_deref().and_then(|s| s.split('/').next_back()).unwrap_or(&b.name);
        runner::find_executables(&self.dir(&b.id).current(), name)
    }

    /// Reads a repo link, and refuses one that was added before.
    fn new_repo(&self, input: &str) -> R<RepoRef> {
        let r = RepoRef::parse(input)?;
        if self.db.repos()?.iter().any(|x| x.id == r.id()) { return Err(format!("{} is already added.", r.full())) }
        if r.git_ref.is_none() { if let Some(n) = self.provided_by(&r.full()) { return Err(format!("You already have this one: it's the {n} box.")) } }
        Ok(r)
    }

    /// Older releases have no digest, but many projects upload a checksum file.
    async fn checksum_file(&self, rel: &Release, asset: &str) -> Option<String> {
        let low = asset.to_lowercase();
        for a in &rel.assets {
            let n = a.name.to_lowercase();
            let own = n == format!("{low}.sha256") || n == format!("{low}.sha256sum");
            let shared = n.contains("sha256sum") || n == "checksums.txt" || n == "sha256.txt";
            if (own || shared) && a.size < 1_000_000 {
                if let Ok(r) = self.http.get(&a.url).timeout(Duration::from_secs(20)).send().await {
                    if let Some(h) = r.text().await.ok().and_then(|t| installer::checksum_in(&t, asset)) { return Some(h) }
                }
            }
        }
        None
    }

    async fn update_many(&self, pick: impl Fn(&AppBox) -> bool) -> R<Vec<String>> {
        let mut problems = vec![];
        for b in self.db.boxes()?.into_iter().filter(|b| repos::has_update(b) && pick(b)) {
            // This one needs your browser, and that never opens unasked.
            if b.paste().is_some() { problems.push(format!("{}: open it and press Update, because your browser has to download this one.", b.name)); continue }
            if let Err(e) = self.install(&b.id, None).await { problems.push(format!("{}: {e}", b.name)); }
        }
        Ok(problems)
    }

    /// explicit SteamGridDB id -> the one with exactly this name -> ask you (until then the UI draws its own card).
    async fn auto_art(&self, id: &str) -> R<()> {
        let key = self.key(SGDB_KEY).ok_or(steamgriddb::NO_KEY)?;
        let mut b = self.db.get(id)?;
        let tile = b.shortcut.clone();
        // A tile without a name of its own to look for is the same as its app.
        if let Some(app) = tile.as_ref().filter(|s| s.artwork.is_empty() && b.sgdb_id.is_none()).and_then(|s| self.db.get(&s.parent).ok()) {
            if app.sgdb_id.is_none() { return Ok(()) }
            b.sgdb_id = app.sgdb_id;
        }
        if b.no_art { return Ok(()) }
        let game = match b.sgdb_id {
            Some(g) => Some(g),
            None => {
                let hits = steamgriddb::find(&self.http, &key, &b.sgdb_name).await?;
                // There can be a lot of tiles, so those never ask.
                steamgriddb::sure(&hits, &b.sgdb_name).or(hits.first().filter(|_| tile.is_some()).map(|g| g.id))
            }
        };
        match game {
            Some(g) => self.art_of(id, g).await,
            None if tile.is_some() => Ok(()),
            None => { self.db.edit(id, |b| b.ask_art = b.sgdb_id.is_none() && !b.no_art)?; self.changed(); Ok(()) }
        }
    }

    /// Gets all artwork of this one on SteamGridDB, and remembers that it's this one.
    async fn art_of(&self, id: &str, game: i64) -> R<()> {
        let key = self.key(SGDB_KEY).ok_or(steamgriddb::NO_KEY)?;
        let (mut found, mut none, mut failed) = (vec![], vec![], None);
        for kind in steamgriddb::KINDS {
            // One missing or odd image shouldn't stop the others.
            let Some(img) = steamgriddb::images(&self.http, &key, game, kind).await?.into_iter().next() else { none.push(kind); continue };
            match steamgriddb::fetch(&self.http, &img.url).await { Ok(x) => found.push((kind, x, img.url)), Err(e) => failed = Some(e) }
        }
        if let (true, Some(e)) = (found.is_empty(), failed) { return Err(e) }
        for (kind, x, url) in found { self.set_art(id, kind, &x, url)?; }
        if self.db.get(id)?.sgdb_id != Some(game) { self.drop_art(id, &none)?; }
        self.db.edit(id, |b| b.is_on_sgdb(Some(game)))?;
        self.changed();
        Ok(())
    }

    /// Takes away images that came from SteamGridDB. Your own images stay, and so do ones from an old version that didn't say where they came from.
    fn drop_art(&self, id: &str, kinds: &[&str]) -> R<()> {
        let b = self.db.get(id)?;
        for kind in kinds.iter().filter(|k| b.art_src.get(**k).is_some_and(|s| !s.starts_with("file:"))) { self.clear_art(id, kind)?; }
        Ok(())
    }

    fn clear_art(&self, id: &str, kind: &str) -> R<()> {
        steamgriddb::clear(&self.art_dir(id), kind);
        self.db.edit(id, |b| { b.artwork.remove(kind); b.art_src.remove(kind); })
    }

    /// Asks for a folder and remembers it for this app. False = you closed the window.
    async fn pick_folder(&self, id: &str, name: String, title: String, start: String) -> R<bool> {
        let app = self.app.clone();
        let picked = tokio::task::spawn_blocking(move || { use tauri_plugin_dialog::DialogExt; let d = app.dialog().file().set_title(title); if PathBuf::from(&start).is_dir() { d.set_directory(start) } else { d }.blocking_pick_folder() }).await.map_err(|e| e.to_string())?;
        let Some(p) = picked.and_then(|p| p.into_path().ok()) else { return Ok(false) };
        self.db.edit(id, |b| { b.folders.insert(name, p.to_string_lossy().into_owned()); })?;
        self.changed();
        Ok(true)
    }

    /// Saves an image, and remembers where it came from.
    fn set_art(&self, id: &str, kind: &str, data: &[u8], src: String) -> R<()> {
        let p = steamgriddb::store(&self.art_dir(id), kind, data)?.to_string_lossy().into_owned();
        self.db.edit(id, |b| { b.artwork.insert(kind.into(), p); b.art_src.insert(kind.into(), src.clone()); b.art_here.insert(kind.into(), src); })
    }

    /// Adds a repo and its boxes.
    /// `name`: what to call it, if a list of apps knows better than the name of the repo.
    async fn add(self: &Arc<Self>, input: &str, asset: Option<String>, name: Option<String>, shelf: Option<String>) -> R<()> {
        let r = self.new_repo(input)?;
        let name = name.map(|n| short(&n, 60)).filter(|n| !n.is_empty() && *n != r.name);
        let mut repo = Repo::new(&r, &r.name);
        if let Some(m) = self.github().manifest(&r).await? {
            repo.mode = "manifest".into();
            repo.title = m.name.clone();
            self.db.save_repo(&repo)?;
            if let Err(e) = self.sync_manifest(&mut repo, &m, &[]).await {
                self.db.delete_repo(&repo.id)?;
                return Err(e);
            }
            self.check(Some(&repo.id)).await?;
        } else {
            let rel = self.github().release(&r.full(), r.git_ref.as_deref()).await?.ok_or("This project hasn't published a release yet.")?;
            if let Some(n) = &name { repo.title = n.clone(); }
            self.db.save_repo(&repo)?;
            self.db.insert_box(&AppBox {
                id: repo.id.clone(), repo_id: repo.id.clone(), kind: "app".into(), name: repo.title.clone(),
                source: Some(r.full()), pinned_tag: r.git_ref.clone(),
                asset_match: asset.map(|a| repos::pattern_for(&a, &rel.tag)),
                sgdb_name: name.unwrap_or_else(|| r.name.replace(['-', '_'], " ")),
                latest: Some(rel), checked_at: Some(now()), added_at: now(), own_shelf: shelf,
                ..Default::default()
            })?;
        }
        self.log_repo(&repo, true);
        self.changed();
        self.art_for(self.db.boxes()?.into_iter().filter(|b| b.repo_id == repo.id).map(|b| b.id).collect());
        Ok(())
    }

    /// Is there a newer OpenClient? Copies built from source don't update themselves.
    async fn check_app(&self) -> R<()> {
        let Some(now) = updater::current() else { return Ok(()) };
        let list = self.github().list(updater::REPO).await?.unwrap_or_default();
        *self.app_update.lock().unwrap() = updater::newer(list, &now, updater::kind(), std::env::consts::ARCH, self.test_builds());
        self.changed();
        Ok(())
    }

    /// Reads the chosen menu sounds from disk.
    fn load_sounds(&self) {
        let id = self.db.setting("sound_set").unwrap_or_default();
        let on = self.db.get(&id).ok().and_then(|b| b.module).is_some_and(|m| m.enabled);
        let mut set = sounds::Set::new();
        if on {
            for e in fs::read_dir(self.data.join("sounds").join(&id)).into_iter().flatten().flatten() {
                if let Ok(d) = fs::read(e.path()) { set.insert(e.file_name().to_string_lossy().into_owned(), d.into()); }
            }
        }
        *self.custom_sounds.lock().unwrap() = set;
    }

    /// Starts the app and watches it in the background until it closes.
    /// `tile`: the shortcut it was started from, which then also counts the play time.
    /// First call `begin`, so that you see right away that it's starting.
    fn launch(self: &Arc<Self>, id: &str, extra: &[String], tile: Option<String>) -> R<()> {
        self.launch_now(id, extra, tile.clone()).inspect_err(|_| self.begun(id, tile.as_deref()))
    }

    /// You pressed Launch. Not again until the game is there, or until a minute later.
    fn begin(&self, id: &str, tile: Option<&str>) -> R<()> {
        self.music.stop(); // not through your game
        {
            let mut s = self.starting.lock().unwrap();
            if !s.insert(id.into()) { return Err("It's already starting. Give it a moment.".into()) }
            s.extend(tile.map(str::to_string));
        }
        self.changed();
        Ok(())
    }

    /// It's there, or it didn't work.
    fn begun(&self, id: &str, tile: Option<&str>) {
        { let mut s = self.starting.lock().unwrap(); s.remove(id); if let Some(t) = tile { s.remove(t); } }
        self.changed();
    }

    fn begun_later(self: &Arc<Self>, id: &str, tile: Option<String>, after: Duration) {
        let (me, id) = (self.clone(), id.to_string());
        std::thread::spawn(move || { std::thread::sleep(after); me.begun(&id, tile.as_deref()); });
    }

    /// Something of this app that still runs from before OpenClient closed. None: we can't tell on this system.
    fn left_running(&self, id: &str) -> Option<family::Family> {
        if OS != "linux" { return None }
        let mark = if self.running.lock().unwrap().contains(id) { String::new() } else { self.db.setting(&format!("mark:{id}")).unwrap_or_default() };
        Some(family::Family::left(&mark))
    }

    /// The box whose program is running: for a tile, that's the app it belongs to.
    fn open_game(&self, id: &str) -> R<(String, Arc<Mutex<family::Family>>)> {
        let b = self.db.get(id)?;
        let id = b.shortcut.map_or(b.id, |s| s.parent);
        let f = self.games_open.lock().unwrap().get(&id).ok_or("It isn't open anymore.")?.0.clone();
        Ok((id, f))
    }

    /// What your friends may see of this start.
    fn playing(&self, b: &AppBox, tile: Option<&str>) -> Playing {
        let title = self.titles.lock().unwrap().remove(&b.id);
        // A module started a game that also has a tile on your main page? Then use the picture and the choice of that tile.
        let tile = tile.and_then(|t| self.db.get(t).ok()).or_else(|| title.as_ref().and_then(|t| self.db.boxes().ok()?.into_iter().find(|x| x.name == t.0 && x.shortcut.as_ref().is_some_and(|s| s.parent == b.id))));
        let look = tile.as_ref().unwrap_or(b);
        Playing {
            hidden: b.hide_playing || look.hide_playing,
            name: title.as_ref().map_or(&look.name, |t| &t.0).clone(),
            image: ["icon", "grid"].iter().filter_map(|k| look.art_src.get(*k)).find(|u| u.starts_with("https://") && !u.ends_with(".ico")).cloned(),
            game: if tile.is_some() || title.is_none() { look.sgdb_id } else { None },
            // Not there, or we don't know which one it is? Then your friends don't see a wrong picture either.
            search: if (look.no_art || look.ask_art) && (tile.is_some() || title.is_none()) { String::new() } else { title.map_or(look.sgdb_name.clone(), |t| t.1) },
            tile: tile.map(|t| t.id),
        }
    }

    /// The game is there, so tell Discord. A nicer picture comes a moment later.
    fn show_friends(self: &Arc<Self>, id: &str, p: &Playing, program: u32) {
        if p.hidden { return }
        let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
        self.friends_see.lock().unwrap().add(id, discord::Show { name: p.name.clone(), image: p.image.clone(), since, program });
        self.tell_discord();
        if !self.in_discord() { return }
        let (me, id, game, search) = (self.clone(), id.to_string(), p.game, p.search.clone());
        tauri::async_runtime::spawn(async move {
            let Some(url) = me.square(game, &search).await else { return };
            if me.friends_see.lock().unwrap().picture(&id, since, url) { me.tell_discord(); }
        });
    }

    fn tell_discord(&self) {
        // Keep the lock until it's sent, or an older message could arrive last.
        let open = self.friends_see.lock().unwrap();
        self.discord.show(open.top().filter(|_| self.in_discord()));
    }

    /// The address of a square cover on SteamGridDB, because Discord cuts off a tall one. Remembers what it found.
    async fn square(&self, game: Option<i64>, search: &str) -> Option<String> {
        let name = format!("square:{}", game.map_or(search.to_string(), |g| g.to_string()));
        if let Some(u) = self.db.setting(&name) { return Some(u) }
        let key = self.key(SGDB_KEY)?;
        let game = match game { Some(g) => g, None if search.is_empty() => return None, None => steamgriddb::find(&self.http, &key, search).await.ok()?.first()?.id };
        let url = steamgriddb::images(&self.http, &key, game, "square").await.ok()?.into_iter().next()?.url;
        let _ = self.db.set_setting(&name, &url);
        Some(url)
    }

    /// Closes an app that's still open, nicely if it listens, so it can start again with something else.
    fn close_first(self: &Arc<Self>, id: &str) -> R<()> {
        // From before OpenClient itself restarted.
        if let Some(mut f) = self.left_running(id).filter(|f| f.open()) { f.stop(); }
        let Some(f) = self.games_open.lock().unwrap().get(id).map(|g| g.0.clone()) else { return Ok(()) };
        self.log(id, "Closing it first, because only one can be open");
        let gone = |secs: u64| { let t = Instant::now(); while t.elapsed() < Duration::from_secs(secs) { if !self.running.lock().unwrap().contains(id) { return true } std::thread::sleep(Duration::from_millis(100)); } false };
        f.lock().unwrap().ask_to_close();
        if gone(4) { return Ok(()) }
        if let Some(g) = self.games_open.lock().unwrap().get_mut(id) { g.1 = true; }
        f.lock().unwrap().stop();
        if gone(5) { Ok(()) } else { Err("It's still open, and it doesn't close. Use Force close, and try again.".into()) }
    }

    fn launch_now(self: &Arc<Self>, id: &str, extra: &[String], tile: Option<String>) -> R<()> {
        if self.busy.lock().unwrap().contains(id) { return Err("Wait until the update is finished.".into()) }
        // Its own lock: not two tiles at the same time.
        if !extra.is_empty() && self.db.get(id).is_ok_and(|b| b.data.alone) { self.close_first(id)?; }
        if !self.running.lock().unwrap().insert(id.into()) {
            if extra.is_empty() { return Err("It's already running.".into()) }
            // A module wants something from an app that's already open. Apps like PrismLauncher pass
            // that on to their open window and then close, so there's nothing for us to keep track of.
            if let Some(t) = &tile { let _ = self.db.edit(t, |b| b.last_played = Some(now())); }
            let mut child = runner::launch(&self.db.get(id)?, &self.dir(id).current(), extra)?;
            for out in [child.stdout.take().map(|x| Box::new(x) as Box<dyn std::io::Read + Send>), child.stderr.take().map(|x| Box::new(x) as _)].into_iter().flatten() {
                std::thread::spawn(move || for _ in BufReader::new(out).split(b'\n').map_while(Result::ok) {});
            }
            std::thread::spawn(move || child.wait());
            self.begun_later(id, tile, SETTLE);
            return Ok(());
        }
        if let Ok(b) = self.db.get(id) {
            // With Wine or Proton the game sees other paths than we do.
            if b.settings.runner == "native" && b.is_contained() { for line in find::fill(&b.data.find, &self.place(&b)) { self.log(id, line); } }
        }
        let playing = self.db.get(id).map(|b| self.playing(&b, tile.as_deref())).unwrap_or_default();
        let mut layout = false;
        overlay::game(true);
        self.changed(); // Steam can take a few seconds, so show that something is happening
        let mark = sync::new_id();
        let started = self.db.get(id).and_then(|b| {
            // A module that starts a game in its app, like an emulator, also gives it options.
            let game = !extra.is_empty() || shelves::shelf_of(&b, &self.db.boxes()?, &self.db.repos()?).is_none_or(|s| s == "games");
            let fill = (overlay::by_steam() || gaming_mode()) && whole_screen(&b.settings.window, game);
            // The app's own way is the nicest. It's only for this time, so it changes nothing in your settings.
            let args = if fill { with_fullscreen(&b.data, extra) } else { extra.to_vec() };
            let mut command = self.command_for(&b, &args, fill)?;
            if OS == "linux" { command.env(family::MARK, &mark); let _ = self.db.set_setting(&format!("mark:{id}"), &mark); }
            // A job, like making a game, has no window and needs no controller. And we want to know how it ended.
            let job = self.jobs.lock().unwrap().contains_key(id);
            if let Some(p) = if job { None } else { self.through_steam(&b, tile.as_deref(), &playing, &command)? } { return Ok((b, p, fill)) }
            layout = self.use_layout(&b, tile.as_deref());
            runner::start(&b, command).map(|c| (b, handoff::Playing::Ours(c), fill))
        });
        let (b, mut child, fill) = started.inspect_err(|_| { self.running.lock().unwrap().remove(id); if layout { self.free_layout(); } overlay::game(!self.running.lock().unwrap().is_empty()); self.changed(); })?;
        self.db.edit(id, |b| b.last_played = Some(now()))?;
        self.played_now(id);
        // On a Mac the system starts the app, so there we know it by its place.
        let place = if OS == "macos" { b.own_program().unwrap_or_else(|| self.dir(id).current()).to_string_lossy().into_owned() } else { mark };
        let family = Arc::new(Mutex::new(family::Family::new(child.id(), &place)));
        self.games_open.lock().unwrap().insert(id.into(), (family.clone(), false));
        if let Some(t) = &tile {
            self.running.lock().unwrap().insert(t.clone());
            let _ = self.db.edit(t, |b| b.last_played = Some(now()));
        }
        self.changed();
        self.log(id, format!("Started {}", b.name));
        let steam_pad = runner::only_steam_pad(&b);
        if steam_pad { self.log(id, "It only listens to the controller that Steam makes, so Steam's menu keeps your presses to itself"); }

        // The last lines, for a module that wants to tell why it stopped.
        let last = Arc::new(Mutex::new(std::collections::VecDeque::<String>::new()));
        let work = self.jobs.lock().unwrap().remove(id);
        let job = work.is_some();
        let own_log = work.flatten().map(ended::OwnLog::new);
        let (me, id2, last2) = (self.clone(), id.to_string(), last.clone());
        let said = Arc::new(move |line: &str| {
            let (me, id, last) = (&me, &id2, &last2);
            let line = line.chars().take(500).collect::<String>();
            { let mut l = last.lock().unwrap(); l.push_back(line.clone()); if l.len() > 20 { l.pop_front(); } }
            if let Some((share, what)) = how_far(&line).filter(|_| job) {
                let _ = me.app.emit("progress", json!({ "id": id, "stage": what, "done": share, "total": 1000, "share": true }));
            }
            me.log(id, line);
        });
        for out in child.output() {
            let said = said.clone();
            std::thread::spawn(move || for line in BufReader::new(out).split(b'\n').map_while(Result::ok) { said(&String::from_utf8_lossy(&line)); });
        }
        if !gaming_mode() && !job {
            let (me, id) = (self.clone(), id.to_string());
            screen::follow(self.app.get_webview_window("main"), child.id(), fill, overlay::by_steam(), move |line| me.log(&id, line));
        }
        let (me, id, t) = (self.clone(), id.to_string(), Instant::now());
        std::thread::spawn(move || {
            // Count the seconds, and save them every minute so that a crash or power cut costs you little.
            let (mut unsaved, mut tick, mut watch) = (0f64, Instant::now(), ended::Watch::new());
            let save = |unsaved: &mut f64| {
                let whole = unsaved.floor();
                if whole >= 1.0 { if let Some(t) = &tile { let _ = me.db.edit(t, |b| *b.playtime.entry(me.device.clone()).or_default() += whole as u64); } }
                if whole >= 1.0 && me.db.edit(&id, |b| *b.playtime.entry(me.device.clone()).or_default() += whole as u64).is_ok() { *unsaved -= whole; }
            };
            // A job has no window, so there's nothing to wait for.
            let (mut up, mut own_log) = (job, own_log);
            if job { me.begun(&id, tile.as_deref()); }
            let ok = loop {
                if let Some(ok) = child.ended() { break ok }
                std::thread::sleep(Duration::from_millis(500));
                watch.look();
                for line in own_log.iter_mut().flat_map(|l| l.lines()) { said(&line); }
                {
                    let mut f = family.lock().unwrap();
                    f.look();
                    let now_up = !up && is_up(screen::shown(&f), t.elapsed());
                    let program = if now_up { screen::program(&f) } else { None };
                    drop(f);
                    if now_up { up = true; me.begun(&id, tile.as_deref()); me.show_friends(&id, &playing, program.unwrap_or(child.id())); }
                }
                // A long gap means the computer was asleep. That isn't playing.
                let gap = tick.elapsed().as_secs_f64();
                tick = Instant::now();
                if gap < 10.0 && !job { unsaved += gap; } // a job isn't playing either
                if unsaved >= 60.0 { save(&mut unsaved); }
            };
            if !job { unsaved += tick.elapsed().as_secs_f64().min(1.0); }
            // You played until now, so not only when you started counts. That can be a different day.
            if !job { for i in [Some(&id), tile.as_ref()].into_iter().flatten() { let _ = me.db.edit(i, |b| b.last_played = Some(now())); } }
            save(&mut unsaved);
            me.friends_see.lock().unwrap().remove(&id);
            me.tell_discord();
            let secs = t.elapsed().as_secs();
            let (code, signal) = child.status();
            let mut end = watch.result(code, signal, secs);
            end["steamPad"] = json!(steam_pad);
            std::thread::sleep(Duration::from_millis(100)); // its last words may still be on their way
            for line in own_log.iter_mut().flat_map(|l| l.lines()) { said(&line); }
            end["last"] = json!(*last.lock().unwrap());
            if job { let _ = me.app.emit("progress", json!({ "id": id, "stage": "", "done": 0, "total": 0 })); }
            let forced = me.games_open.lock().unwrap().remove(&id).is_some_and(|g| g.1);
            if forced { end["how"] = json!("stopped"); }
            me.log(&id, if forced { format!("You forced it to close after {secs} s") } else { ended::in_words(&end) });
            me.ends.lock().unwrap().insert(id.clone(), end);
            me.running.lock().unwrap().remove(&id);
            if let Some(t) = &tile { me.running.lock().unwrap().remove(t); }
            // Closed without an error before we saw it? Then it probably passed the work on, and the game is still coming.
            if !up && ok && !forced { me.begun_later(&id, tile.clone(), PATIENCE.saturating_sub(t.elapsed())); } else { me.begun(&id, tile.as_deref()); }
            overlay::game(!me.running.lock().unwrap().is_empty());
            if layout { me.free_layout(); }
            let _ = me.app.emit("ended", json!({ "id": id, "name": b.name, "failed": !ok && !forced && secs < 20, "canRollback": b.can_go_back() }));
            me.changed();
            let quit = me.quit_after.lock().unwrap().take_if(|q| *q == id).is_some();
            if quit && (ok || forced || secs >= 20) {
                // Back to Steam, but first put your saves in the backup.
                let _ = tauri::async_runtime::block_on(me.sync(Some(&id)));
                return me.app.exit(0);
            }
            // Steam likes to jump in after a game. You came from OpenClient, so go back there.
            if overlay::by_steam() && !gaming_mode() { if let Some(w) = me.app.get_webview_window("main") { overlay::in_front(&w, 6); } }
            me.played_now(&id);
            me.sync_later(Some(id));
            me.tell_partners(&b, false);
        });
        Ok(())
    }
}

// ---------------------------------------------------------------- apps you already had, see before.rs

impl Core {
    /// "ask" until you chose something.
    fn old_rule(&self, name: &str) -> String { self.db.setting(name).unwrap_or_else(|| "ask".into()) }

    /// Folders that belong to OpenClient itself.
    fn own_places(&self) -> Vec<PathBuf> { [self.data.clone(), self.usual.clone()].into_iter().chain(self.libraries().into_iter().map(|l| l.path)).collect() }

    /// Stands for the places where a side repo says to look.
    fn places(b: &AppBox) -> String { installer::sha256(serde_json::to_string(&b.before).unwrap_or_default().as_bytes()) }

    /// Looks if this app was already on the computer. Can take a while, so not on the main thread.
    fn look_before(&self, id: &str) -> R<()> {
        let b = self.db.get(id)?;
        if b.before == Default::default() { return Ok(()) }
        let found = before::look(&b.before, &self.place(&b), &self.dir(id).data(), &self.own_places());
        // Nothing there? Then remember where we looked, so it doesn't have to happen again.
        self.db.set_setting(&format!("old_looked:{id}"), &if found.is_empty() { Self::places(&b) } else { String::new() })?;
        if self.old.lock().unwrap().insert(id.into(), found.clone()) != Some(found) { self.changed(); }
        Ok(())
    }

    /// Going through all those files takes a while, so not at every start. By itself this looks once per app, and again
    /// only if its side repo names other places, or if there's something that you haven't answered yet.
    /// `all`: you pressed the button, so look for everything. Returns the names of the apps it looked for.
    fn look_before_all(&self, all: bool) -> Vec<String> {
        let mut names = vec![];
        for b in self.db.boxes().unwrap_or_default().into_iter().filter(|b| b.before != Default::default()) {
            let done = self.db.setting(&format!("old_asked:{}", b.id)).is_some() || self.db.setting(&format!("old_looked:{}", b.id)) == Some(Self::places(&b));
            if !all && (b.installed.is_none() || done) { continue }
            if self.look_before(&b.id).is_ok() { names.push(b.name); }
        }
        names
    }
}

#[tauri::command]
async fn before_look(c: St<'_>, id: String) -> R<()> {
    let me = c.inner().clone();
    tokio::task::spawn_blocking(move || me.look_before(&id)).await.map_err(|e| e.to_string())?
}

/// Looks again for everything. Returns the apps it looked for.
#[tauri::command]
async fn before_scan(c: St<'_>) -> R<Vec<String>> {
    let me = c.inner().clone();
    tokio::task::spawn_blocking(move || me.look_before_all(true)).await.map_err(|e| e.to_string())
}

/// Not now. The button in the app's settings stays.
#[tauri::command]
fn before_later(c: St, id: String) -> R<()> { c.db.set_setting(&format!("old_asked:{id}"), "1")?; c.changed(); Ok(()) }

fn check_rules(same: &str, folder: &str) -> R<()> {
    if ["ask", "newest", "mine"].contains(&same) && ["ask", "bin", "delete", "leave"].contains(&folder) { Ok(()) } else { Err("Unknown choice.".into()) }
}

#[tauri::command]
fn before_rules(c: St, same: String, folder: String) -> R<()> {
    check_rules(&same, &folder)?;
    c.db.set_setting("old_same", &same)?;
    c.db.set_setting("old_folder", &folder)?;
    c.changed();
    Ok(())
}

/// The settings that are different. `redo`: compare with what was kept when you moved it, instead of with the old folder.
#[tauri::command]
async fn before_settings(c: St<'_>, id: String, redo: bool) -> R<Value> {
    let (me, b) = (c.inner().clone(), c.db.get(&id)?);
    tokio::task::spawn_blocking(move || {
        let (at, data) = (me.place(&b), me.dir(&b.id).data());
        let (sure, list) = if redo { before::compare_kept(&b.before, &at, &data, &me.data.join("save-backups").join(&b.id)).ok_or("There are no settings from before.")? } else { (true, before::compare(&b.before, &at, &data, &me.own_places())?) };
        Ok(json!({ "old": sure, "list": list }))
    }).await.map_err(|e| e.to_string())?
}

/// Uses these settings from before. The current ones are kept, so you can go back.
#[tauri::command]
async fn before_redo(c: St<'_>, id: String, take: Vec<settings::Pick>) -> R<()> {
    let _busy = c.claim(&id)?;
    let _one_at_a_time = c.syncing.lock().await;
    let (b, saved) = (c.db.get(&id)?, c.data.join("save-backups").join(&id));
    let n = before::redo(&b.before, &c.place(&b), &c.dir(&id).data(), &saved, &saved.join(format!("settings-{}", now())), &take)?;
    c.log(&id, format!("Changed {n} settings"));
    c.sync_later(Some(id));
    Ok(())
}

/// The app starts with its standard settings again.
#[tauri::command]
async fn before_reset(c: St<'_>, id: String) -> R<()> {
    let _busy = c.claim(&id)?;
    let _one_at_a_time = c.syncing.lock().await;
    let b = c.db.get(&id)?;
    let n = before::reset(&b.before, &c.dir(&id).data(), &c.data.join("save-backups").join(&id).join(format!("settings-{}", now())))?;
    c.log(&id, format!("Put {n} settings files away"));
    c.sync_later(Some(id));
    Ok(())
}

/// `files`: move the saves and settings. `same`: which one wins if both have a file. `folder`: what happens to the old folder.
/// `programs`: what to uninstall. Returns what you should know about it, in a few lines.
#[tauri::command]
async fn before_move(c: St<'_>, id: String, files: bool, same: String, folder: String, programs: Vec<String>, take: Vec<settings::Pick>) -> R<Vec<String>> {
    check_rules("ask", &folder)?;
    let rule = before::Rule::parse(&same).ok_or("Unknown choice.")?;
    let _busy = c.claim(&id)?;
    let _one_at_a_time = c.syncing.lock().await;
    let (me, b) = (c.inner().clone(), c.db.get(&id)?);
    let notes = tokio::task::spawn_blocking(move || -> R<Vec<String>> {
        let (at, data, ours) = (me.place(&b), me.dir(&b.id).data(), me.own_places());
        let saved = me.data.join("save-backups").join(&b.id).join(format!("moved-{}", now()));
        let say = |stage: &str, done: u64, total: u64, note: &str| { let _ = me.app.emit("progress", json!({ "id": b.id, "stage": stage, "done": done, "total": total, "note": note })); };
        let mut notes = vec![];
        if files {
            say("Looking through your old files", 0, 0, "");
            let last = std::cell::Cell::new(std::time::Instant::now());
            let m = before::bring(&b.before, &at, &data, &ours, rule, &take, &saved, &|done, total, note| if done == total || last.get().elapsed().as_millis() > 150 { last.set(std::time::Instant::now()); say("Copying and checking your files", done, total, note) })?;
            // From now on it uses its own folder, or it wouldn't see any of this.
            if !b.is_contained() { me.db.edit(&b.id, |b| { b.contained = None; b.changed_at = now(); })?; }
            me.log(&b.id, format!("Brought {} files from {}", m.files, m.folders.iter().map(|f| f.display().to_string()).collect::<Vec<_>>().join(", ")));
            notes.push(format!("{} file{} moved to OpenClient.", m.files, if m.files == 1 { "" } else { "s" }));
            if m.settings > 0 { notes.push(format!("{} of your old settings came along.", m.settings)); }
            if m.kept > 0 { notes.push(format!("{} file{} in both places. The other version is in {}.", m.kept, if m.kept == 1 { " was" } else { "s were" }, saved.display())); }
        }
        me.db.set_setting(&format!("old_asked:{}", b.id), "1")?;
        let old = me.old.lock().unwrap().get(&b.id).map(|f| f.programs.clone()).unwrap_or_default();
        for p in &programs {
            let name = old.iter().find(|o| o.id == *p).map(|o| o.name.as_str()).unwrap_or("app");
            say(&format!("Uninstalling the old {name}"), 0, 0, "Your files are already safe in OpenClient. This can take a minute");
            match before::uninstall(&b.before, &ours, p) { Ok(name) => { me.log(&b.id, format!("Uninstalled {name}")); notes.push(format!("{name} is uninstalled.")); } Err(e) => notes.push(e) }
        }
        if files {
            if folder != "leave" { say("Cleaning up the old folder", 0, 0, "Checking first that everything came along"); }
            let left = before::clean(&b.before, &at, &data, &ours, &folder, &saved);
            if !left.is_empty() { notes.push(format!("This folder is still there: {}.", left.join(", "))); }
        }
        say("", 0, 0, "");
        me.look_before(&b.id)?;
        Ok(notes)
    }).await.map_err(|e| e.to_string())??;
    c.sync_later(Some(id));
    Ok(notes)
}

// ---------------------------------------------------------------- commands: state

/// The files of a release that OpenClient can unpack, for the UI to choose from.
fn installable(r: &Release) -> Vec<Value> {
    r.assets.iter().filter(|a| repos::supported(&a.name)).map(|a| json!({ "name": a.name, "size": a.size })).collect()
}

/// This OpenClient, like "v0.4.0-test.37".
fn version() -> String { updater::current().unwrap_or_else(|| concat!("v", env!("CARGO_PKG_VERSION"), ", built from source").into()) }

/// Look at all repos when OpenClient starts? Restarting often shouldn't eat up GitHub's hourly limit. But a new
/// OpenClient may understand things in a side repo that the old one skipped, like shelves, so it always reads them once.
fn check_due(seconds_ago: i64, checked_by: Option<&str>, me: &str) -> bool { seconds_ago > 30 * 60 || checked_by != Some(me) }

fn has_files(dir: &std::path::Path, depth: u32) -> bool {
    fs::read_dir(dir).into_iter().flatten().flatten().any(|e| e.file_type().is_ok_and(|t| !t.is_dir() || (depth > 0 && has_files(&e.path(), depth - 1))))
}

#[tauri::command]
fn get_state(c: St) -> R<Value> {
    let (busy, running, starting) = (c.busy.lock().unwrap().clone(), c.running.lock().unwrap().clone(), c.starting.lock().unwrap().clone());
    let copying = c.copying.lock().unwrap().clone();
    let (all, repos) = (c.db.boxes()?, c.db.repos()?);
    let (grouped, collections) = c.shown_collections(&all);
    let boxes: R<Vec<Value>> = all.iter().map(|b| {
        let mut v = serde_json::to_value(b).map_err(|e| e.to_string())?;
        v["collection"] = json!(grouped.of(b));
        v["on_shelf"] = json!(shelves::shelf_of(b, &all, &repos));
        let file = b.latest.as_ref().and_then(|l| repos::file_for(b, l)).map(|a| a.name.clone());
        if let Some(m) = &b.module {
            let have = c.module_keys.lock().unwrap();
            v["secrets"] = json!(m.def.secrets.iter().map(|(n, s)| json!({ "name": n, "title": s.title, "saved": have.contains_key(&Core::secret_id(b, n)) })).collect::<Vec<_>>());
        }
        v["played"] = json!(b.played());
        // Where your own program is. None for a copy from your backup, that's in OpenClient's own folder.
        v["program"] = json!(b.own_program());
        // Is the game itself in OpenClient's folder? And which copy in the backup works here?
        v["inside"] = json!(c.own_inside(b));
        v["saves_inside"] = json!(b.is_own() && ["flash", "proton-prefix"].iter().any(|d| c.dir(&b.id).0.join(d).is_dir()));
        v["program_kind"] = json!(b.program_kind());
        v["copy_here"] = json!(own::copy_for(&b.programs, OS).map(|(from, p)| json!({ "from": from, "by": p.value.by, "size": p.value.size, "kind": p.value.kind, "mine": p.value.device == c.device })));
        let data = c.dir(&b.id).data();
        v["contained"] = json!(b.is_contained());
        v["data_folder"] = json!(data);
        // Did the app really put something there? Not every app listens.
        v["data_used"] = json!(has_files(&data, 5));
        v["has_files"] = json!(c.dir(&b.id).0.exists());
        v["folder"] = json!(b.installed.as_ref().map(|_| c.dir(&b.id).0));
        v["old"] = json!(c.old.lock().unwrap().get(&b.id).filter(|o| !o.is_empty()));
        v["old_redo"] = json!(before::can_redo(&b.before, &c.data.join("save-backups").join(&b.id)));
        v["old_settings"] = json!(!b.before.settings.files.is_empty());
        v["old_asked"] = json!(c.db.setting(&format!("old_asked:{}", b.id)).is_some());
        v["save_folders"] = json!(c.save_folders(b).iter().map(|f| &f.root).collect::<Vec<_>>());
        v["files"] = json!(b.latest.as_ref().map(installable).unwrap_or_default());
        v["has_update"] = json!(repos::has_update(b));
        v["file"] = json!(file);
        v["busy"] = json!(busy.contains(&b.id));
        v["running"] = json!(running.contains(&b.id));
        v["starting"] = json!(starting.contains(&b.id));
        v["waiting"] = json!(c.waiting.lock().unwrap().contains(&b.id));
        v["touched"] = json!(c.touched.lock().unwrap().get(&b.id).copied().unwrap_or(0));
        v["latest_save"] = c.db.setting(&format!("latest_save:{}", b.id)).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        v["copying"] = json!(copying.iter().filter(|(i, _)| *i == b.id).map(|(_, p)| p).collect::<Vec<_>>());
        if let Some(m) = &b.module {
            v["module"].as_object_mut().unwrap().remove("code");
            v["module"]["elsewhere"] = json!(c.module_elsewhere(b));
            v["module"]["explained"] = json!(rpc::explain(&m.def, &c.place(b)));
        }
        Ok(v)
    }).collect();
    Ok(json!({
        "boxes": boxes?, "collections": collections, "repos": repos, "os": OS,
        "keys": { "sgdb": c.key(SGDB_KEY).is_some(), "github": c.key(GITHUB_KEY).is_some() },
        "checkOnStart": c.auto_check(), "discord": c.in_discord(), "links": c.db.setting("links").as_deref() != Some("0"),
        "home": { "path": c.data, "usual": c.data == c.usual },
        "libraries": c.libraries(), "libraryDefault": c.default_library(),
        "syncing": *c.sync_step.lock().unwrap(), "backupLimit": c.backup_limit(), "backupKeys": c.backs_up_keys(), "canResume": cfg!(windows), "containedChoice": c.db.setting("contained_choice").as_deref() == Some("ask"),
        "oldRules": { "same": c.old_rule("old_same"), "folder": c.old_rule("old_folder") },
        "sound": { "on": c.sound_on(), "volume": c.volume(), "set": c.db.setting("sound_set").unwrap_or_default() },
        "steam": { "on": c.in_steam(), "found": steam::found(), "names": (OS == "windows").then(|| c.steam_names()), "layer": (OS == "windows").then(|| c.steam_layer()), "startMenu": startmenu::there() }, "controller": gamepad::there(),
        "backup": { "folder": c.backup_folder().map(|f| if c.on_drive() { drive::PLACE.into() } else { f.to_string_lossy().to_string() }), "google": { "ready": drive::app_id().is_some(), "account": c.db.setting("google_account").filter(|a| !a.is_empty()) }, "last": c.db.setting("last_sync").and_then(|s| serde_json::from_str::<Value>(&s).ok()) },
        "app": {
            "version": version(),
            "tests": c.test_builds(),
            "canUpdate": updater::current().is_some(), "byHand": updater::kind() == updater::Kind::Deb,
            "update": c.app_update.lock().unwrap().as_ref().map(|(r, a)| json!({ "tag": r.tag, "size": a.size, "page": r.page })),
        },
        "lastCheck": c.db.setting("last_check").and_then(|s| s.parse::<i64>().ok()),
    }))
}

#[derive(Deserialize)]
struct Patch {
    settings: Option<BoxSettings>,
    appearance: Option<Appearance>,
    favorite: Option<bool>,
    module_settings: Option<Value>,
    no_backup: Option<bool>,
    hide_playing: Option<bool>,
    contained: Option<bool>,
    shelf: Option<String>,
    save_dirs: Option<std::collections::BTreeMap<String, std::collections::BTreeMap<String, String>>>,
}

#[tauri::command]
fn edit_box(c: St, id: String, patch: Patch) -> R<()> {
    if let Some(s) = &patch.settings {
        shell_words::split(&s.args).map_err(|_| "The launch arguments have an unclosed quote.")?;
        if s.env.keys().any(|k| k.is_empty() || k.contains(['=', '\0'])) { return Err("Environment variables look like NAME=value.".into()) }
    }
    let shelf = patch.shelf.map(|s| shelves::check(&s)).transpose()?;
    let (copy_dir, box_dir) = (c.dir(&id).current(), c.dir(&id).0);
    c.db.edit(&id, |b| {
        if shelf.is_some() { b.own_shelf = shelf }
        if let Some(x) = patch.settings { b.settings = x }
        if let Some(x) = patch.appearance { b.appearance = x }
        if let Some(x) = patch.favorite { b.favorite = x }
        if let Some(x) = patch.no_backup { b.no_backup = x }
        if let Some(x) = patch.hide_playing { b.hide_playing = x }
        if patch.contained.is_some() { b.contained = patch.contained }
        if let Some(mut x) = patch.save_dirs {
            // Your other computers may have another user name, or the program in another place.
            let app = b.own_folder().or_else(|| (b.is_own() && b.installed.is_some()).then(|| copy_dir.clone()));
            for d in x.values_mut() {
                if let Some(p) = d.remove(OS) { let (os, p) = own::remember_saves(b, &p, app.as_deref(), &box_dir); d.insert(os, p); }
            }
            b.save_dirs = x;
        }
        b.changed_at = now();
        if let (Some(x), Some(m)) = (patch.module_settings, &mut b.module) { m.settings = x }
    })?;
    c.changed();
    c.sync_soon();
    Ok(())
}

// ---------------------------------------------------------------- commands: collections, see collections.rs

/// Finds or makes the collection with this name, and puts these games in it.
#[tauri::command]
fn collection_add(c: St, name: String, games: Vec<String>) -> R<String> { let id = c.collection_add(&name, &games)?; c.changed(); c.sync_soon(); Ok(id) }

/// `to`: None = loose on the shelf again.
#[tauri::command]
fn collection_place(c: St, games: Vec<String>, to: Option<String>) -> R<()> { c.collection_place(&games, to.as_deref())?; c.changed(); c.sync_soon(); Ok(()) }

#[tauri::command]
fn collection_change(c: St, id: String, patch: collections::Change) -> R<()> { c.collection_change(&id, patch)?; c.changed(); c.sync_soon(); Ok(()) }

#[tauri::command]
async fn collection_cover(c: St<'_>, id: String, url: Option<String>, path: Option<String>) -> R<()> { c.collection_cover(&id, url, path).await?; c.changed(); c.sync_soon(); Ok(()) }

/// The games themselves stay.
#[tauri::command]
fn collection_remove(c: St, id: String) -> R<()> { c.collection_remove(&id)?; c.changed(); c.sync_soon(); Ok(()) }

/// None on a computer without a battery.
#[tauri::command]
async fn battery() -> Option<battery::Battery> { tokio::task::spawn_blocking(battery::read).await.ok()? }

#[tauri::command]
async fn own_layout(c: St<'_>, id: String, on: bool) -> R<()> { c.own_layout(&id, on).await }

/// For Windows: "yes" if Steam has it in its library, "no" if not, "off" if this system adds it in another way.
#[tauri::command]
fn steam_has(c: St, id: String) -> R<&'static str> {
    if !layouts::by_file() { return Ok("off") }
    Ok(if c.in_steam_list(&c.db.get(&id)?) { "yes" } else { "no" })
}

#[tauri::command]
async fn add_to_steam(c: St<'_>, id: String, restart: bool) -> R<()> { if layouts::by_file() { c.add_to_steam(&id, restart).await } else { c.hand_to_steam(&id).await } }

#[tauri::command]
async fn open_layout(c: St<'_>, id: String) -> R<()> { c.open_layout(&id).await }

#[tauri::command]
fn set_check_on_start(c: St, on: bool) -> R<()> {
    c.db.set_setting("check_on_start", if on { "1" } else { "0" })?;
    c.wake.notify_one();
    c.changed();
    Ok(())
}

#[tauri::command]
async fn set_key(c: St<'_>, which: String, value: String) -> R<String> {
    let name = match which.as_str() { "sgdb" => SGDB_KEY, "github" => GITHUB_KEY, _ => return Err("Unknown key.".into()) };
    let value = value.trim().to_string();
    let (dir, v) = (c.data.clone(), value.clone());
    let place = tokio::task::spawn_blocking(move || secrets::save(&dir, name, &v)).await.map_err(|e| e.to_string())??;
    if value.is_empty() { c.keys.lock().unwrap().remove(name); } else { c.keys.lock().unwrap().insert(name, value); }
    c.key_changed(name);
    c.changed();
    if name == SGDB_KEY && place != "removed" {
        // Fill in covers for the boxes that were added before the key.
        let c = c.inner().clone();
        tauri::async_runtime::spawn(async move {
            for b in c.db.boxes().unwrap_or_default() { if !b.artwork.contains_key("grid") { let _ = c.auto_art(&b.id).await; } }
        });
    }
    Ok(place.into())
}

// ---------------------------------------------------------------- commands: repos

/// Looks at a repo without saving anything, so the UI can show what would be added.
#[tauri::command]
async fn preview_repo(c: St<'_>, input: String) -> R<Value> {
    let r = c.new_repo(&input)?;
    if let Some(m) = c.github().manifest(&r).await? {
        return Ok(json!({ "mode": "manifest", "id": r.id(), "title": m.name, "entries": offered(&r, &m), "apps": suggested(&m).len() }));
    }
    let rel = c.github().release(&r.full(), r.git_ref.as_deref()).await?.ok_or_else(|| match &r.git_ref {
        Some(t) => format!("{} has no release called \"{t}\".", r.full()),
        None => format!("{} has no releases. OpenClient installs release downloads, it doesn't build source code.", r.full()),
    })?;
    let suggested = repos::suggest(&rel.assets).map(|a| a.name.clone());
    let assets = installable(&rel);
    if assets.is_empty() { return Err(format!("Release {} has no file OpenClient can unpack (zip, tar.gz, tar.xz, AppImage or portable exe).", rel.tag)) }
    Ok(json!({ "mode": "bare", "title": r.name, "site": r.host, "tag": rel.tag, "assets": assets, "suggested": suggested, "shelf": shelves::listed(&r.full(), &c.db.repos()?) }))
}

/// Projects on GitLab, Codeberg, and other sites that you already have an app from.
#[tauri::command]
async fn search_sites(c: St<'_>, query: String) -> R<Value> {
    let q = query.trim();
    if q.chars().count() < 2 { return Err("Type at least two letters to search for.".into()) }
    let mut hosts: Vec<String> = sites::SEARCHED.map(String::from).into();
    let yours = c.db.boxes()?.into_iter().filter_map(|b| RepoRef::parse(&b.source?).ok()?.host).chain(c.db.repos()?.into_iter().filter_map(|r| r.host));
    for h in yours { if !hosts.contains(&h) { hosts.push(h); } }
    let (hits, problems) = sites::search(&c.http, hosts, q).await;
    Ok(json!({ "hits": hits, "problems": problems }))
}

/// Search on the site itself, in your browser. For when it doesn't let OpenClient search.
#[tauri::command]
fn open_search(c: St, site: String, query: String) -> R<()> { c.open_web(&sites::search_page(&site, query.trim())?) }

/// The project's own page, for when its site doesn't let OpenClient in.
#[tauri::command]
fn open_page(c: St, input: String) -> R<()> { let r = RepoRef::parse(&input)?; c.open_web(&if r.host.is_some() { r.full() } else { format!("https://github.com/{}", r.full()) }) }

/// What changed in an app you installed, according to the project itself.
#[tauri::command]
async fn release_notes(c: St<'_>, id: String) -> R<Vec<notes::Note>> { notes::of(&c.github(), &c.db.get(&id)?).await }

/// The page of an app you installed, where you can read more.
#[tauri::command]
fn open_project(c: St, id: String) -> R<()> {
    let b = c.db.get(&id)?;
    if let Some(l) = b.latest.as_ref().filter(|l| b.paste().is_some() && l.page.starts_with("https://")) { return c.open_web(&l.page) }
    if let Some(f) = b.feed.as_ref().filter(|f| f.page.starts_with("https://")) { return c.open_web(&f.page) }
    open_page(c, b.source.ok_or("This app has no page.")?)
}

#[tauri::command]
async fn add_repo(c: St<'_>, input: String, asset: Option<String>, name: Option<String>, shelf: Option<String>) -> R<()> {
    c.add(&input, asset, name, shelf.map(|s| shelves::check(&s)).transpose()?).await?;
    c.sync_later(None);
    Ok(())
}

#[tauri::command]
async fn remove_repo(c: St<'_>, id: String, delete_game: Option<bool>) -> R<()> {
    // You moved this game here, or installed it here. It may be your only copy, so never by accident.
    if delete_game != Some(true) && c.db.boxes()?.iter().any(|b| b.repo_id == id && c.own_inside(b) && (b.moved_in || b.own_program().is_some())) { return Err("The game itself is in OpenClient's folder. Say first if it may be deleted too.".into()) }
    // Make sure the newest saves are in the backup before they're deleted here.
    c.sync(None).await?;
    let boxes: Vec<_> = c.db.boxes()?.into_iter().filter(|b| b.repo_id == id).collect();
    let _busy = boxes.iter().map(|b| c.claim(&b.id)).collect::<R<Vec<_>>>()?;
    // Apps from a side repo that you use stay, as normal repos. Only the modules go.
    if boxes.iter().any(|b| b.id != b.repo_id) {
        for b in boxes.iter().filter(|b| b.source.is_some() && c.dir(&b.id).0.exists()) { c.split(b)?; }
    }
    for b in &boxes {
        c.program_forget(b).await?;
        if b.shortcut.is_some() { c.log_pin(&b.id, None); } else if b.id != b.repo_id { c.log_pick(&b.id, false); }
        delete_dirs(&[c.dir(&b.id).0, c.art_dir(&b.id), c.data.join("sounds").join(&b.id)])?;
        for k in ["saves", "synced"] { c.db.set_setting(&format!("{k}:{}", b.id), "")?; }
    }
    if let Some(r) = c.db.repos()?.iter().find(|r| r.id == id) { c.log_repo(r, false); }
    c.db.delete_repo(&id)?;
    c.load_sounds();
    c.sync_later(None);
    Ok(())
}

/// Adds one thing from the module browser.
#[tauri::command]
async fn pick_module(c: St<'_>, repo: String, id: String) -> R<()> {
    c.pick(&repo, std::slice::from_ref(&id)).await?;
    c.log_pick(&id, true);
    c.sync_later(None);
    Ok(())
}

/// Takes it away again. An app that you installed stays, as a normal repo without the module.
#[tauri::command]
async fn unpick_module(c: St<'_>, id: String) -> R<()> {
    let b = c.db.get(&id)?;
    if b.id == b.repo_id || b.shortcut.is_some() { return Err("This one didn't come from the module browser.".into()) }
    let used = c.dir(&id).0.exists();
    // Make sure the newest saves are in the backup before anything moves.
    if used { c.sync(None).await?; }
    let gone: Vec<_> = c.db.boxes()?.into_iter().filter(|x| x.id == id || x.shortcut.as_ref().is_some_and(|s| s.parent == id)).collect();
    let _busy = gone.iter().map(|b| c.claim(&b.id)).collect::<R<Vec<_>>>()?;
    if b.source.is_some() && used { c.split(&b)?; }
    for x in &gone {
        if x.shortcut.is_some() { c.log_pin(&x.id, None); }
        delete_dirs(&[c.dir(&x.id).0, c.art_dir(&x.id), c.data.join("sounds").join(&x.id)])?;
        for k in ["saves", "synced", "module_asked", "module_elsewhere"] { c.db.set_setting(&format!("{k}:{}", x.id), "")?; }
        c.db.delete_box(&x.id)?;
    }
    c.log_pick(&id, false);
    if c.db.setting("sound_set").as_deref() == Some(&id) { c.db.set_setting("sound_set", "")?; }
    c.load_sounds();
    c.changed();
    c.sync_later(None);
    Ok(())
}

/// At most this many bytes, without cutting a line in two.
fn cut(mut text: String, most: usize) -> String {
    if text.len() > most {
        let mut end = most;
        while !text.is_char_boundary(end) { end -= 1; }
        text.truncate(text[..end].rfind('\n').unwrap_or(end));
    }
    text
}

/// The lines for the module browser.
fn offered(r: &RepoRef, m: &Manifest) -> Vec<Offered> {
    m.entries.iter().map(|e| Offered {
        id: format!("{}--{}", r.id(), repos::slug(&e.id)), name: e.name.clone(), module: e.module.is_some(),
        author: if e.author.trim().is_empty() { r.owner.clone() } else { short(&e.author, 40) },
        about: short(if e.summary.trim().is_empty() { &e.description } else { &e.summary }, 60),
        here: e.platforms.is_empty() || e.platforms.iter().any(|p| p == OS),
    }).collect()
}

/// The other repos that a side repo suggests. Lines that aren't a link to a repo are skipped.
fn suggested(m: &Manifest) -> Vec<Suggested> {
    m.apps.iter().take(2000).filter_map(|a| {
        let r = RepoRef::parse(&a.repo).ok()?;
        Some(Suggested {
            repo: r.input(),
            name: if a.name.trim().is_empty() { r.name.clone() } else { short(&a.name, 60) },
            author: if a.author.trim().is_empty() { r.owner.clone() } else { short(&a.author, 40) },
            about: short(&a.summary, 60),
            here: a.platforms.is_empty() || a.platforms.iter().any(|p| p == OS),
            shelf: Some(a.shelf.clone()),
        })
    }).collect()
}

/// Cuts a text off after a whole word, so that it fits.
fn short(text: &str, max: usize) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() <= max { return text }
    let cut: String = text.chars().take(max - 1).collect();
    let cut = if text.chars().nth(max - 1) == Some(' ') { &cut } else { cut.rsplit_once(' ').map_or(cut.as_str(), |(a, _)| a) };
    format!("{}…", cut.trim_end_matches(|c: char| !c.is_alphanumeric()))
}

fn delete_dirs(dirs: &[PathBuf]) -> R<()> {
    for d in dirs { if d.exists() { fs::remove_dir_all(d).map_err(|e| format!("Can't delete {}: {e}", d.display()))?; } }
    Ok(())
}

#[tauri::command]
async fn check_updates(c: St<'_>, repo: Option<String>) -> R<Vec<String>> {
    let r = c.check(repo.as_deref()).await;
    let me = c.inner().clone();
    std::thread::spawn(move || me.look_before_all(false));
    r
}

// ---------------------------------------------------------------- commands: apps

#[tauri::command]
async fn install_box(c: St<'_>, id: String, library: Option<String>) -> R<()> {
    let new = c.db.get(&id)?.installed.is_none();
    if c.db.get(&id)?.paste().is_some() { return c.wait_for_zip(&id, library) }
    c.install(&id, library).await?;
    if new { let (me, id) = (c.inner().clone(), id.clone()); std::thread::spawn(move || me.look_before(&id)); }
    if new { c.sync(Some(&id)).await.map(|_| ()) } else { Ok(()) }
}

/// Turns develop versions on or off for one app. `repo` is where they're published; empty = find out.
#[tauri::command]
async fn set_develop(c: St<'_>, id: String, on: bool, repo: Option<String>) -> R<()> {
    let mut b = c.db.get(&id)?;
    let src = b.source.clone().ok_or("This box has nothing to install.")?;
    b.prerelease = on;
    if on && b.feed.is_none() {
        match repo.as_deref().map(str::trim) {
            Some(r) if !r.is_empty() => {
                let mut to = RepoRef::parse(r)?;
                // Just "owner/repo" means: on the same site as the app itself.
                if to.host.is_none() && !r.to_lowercase().contains("github.com") { to.host = RepoRef::parse(&src)?.host; }
                b.develop_repo = to.full();
            }
            Some(_) => b.develop_repo = c.github().develop_repo(&src).await?,
            None if b.develop_repo.is_empty() => b.develop_repo = c.github().develop_repo(&src).await?,
            None => {}
        }
    }
    let latest = c.github().newest(&b).await?;
    c.db.edit(&id, |x| {
        x.prerelease = on;
        x.develop_repo = b.develop_repo;
        x.latest = latest;
        x.checked_at = Some(now());
        x.changed_at = now();
    })?;
    c.changed();
    Ok(())
}

#[tauri::command]
async fn update_all(c: St<'_>) -> R<Vec<String>> {
    let mut p = c.check(None).await?;
    p.extend(c.update_many(|_| true).await?);
    Ok(p)
}

#[tauri::command]
async fn rollback_box(c: St<'_>, id: String) -> R<()> {
    let _busy = c.claim(&id)?;
    let dir = c.dir(&id);
    tokio::task::spawn_blocking(move || dir.rollback()).await.map_err(|e| e.to_string())??;
    c.db.edit(&id, |b| {
        std::mem::swap(&mut b.installed, &mut b.previous);
        // Otherwise the next update would bring the broken version straight back.
        b.skipped = b.previous.as_ref().map(|p| p.version.clone());
    })?;
    c.log(&id, "Went back to the previous version. The other one is skipped until something newer comes out.");
    Ok(())
}

#[tauri::command]
/// `wipe` also deletes its saves and settings. Otherwise they wait for the next install.
async fn uninstall_box(c: St<'_>, id: String, wipe: bool) -> R<()> {
    if c.db.get(&id)?.is_own() { return c.own_free(&id).await }
    c.sync(Some(&id)).await?;
    let _busy = c.claim(&id)?;
    if wipe { delete_dirs(&[c.dir(&id).0])?; } else { c.dir(&id).uninstall()?; }
    c.db.edit(&id, |b| { b.installed = None; b.previous = None; b.trusted = false; b.settings.executable = None; })
}

/// Returns false when the user still has to confirm that they trust this app.
#[tauri::command]
async fn launch_box(c: St<'_>, id: String, confirmed: bool) -> R<bool> {
    let b = c.db.get(&id)?;
    let tile = b.shortcut.is_some().then(|| id.clone());
    let (app, args) = c.target_of(b)?;
    if !app.trusted {
        if !confirmed { return Ok(false) }
        c.db.edit(&app.id, |b| b.trusted = true)?;
    }
    c.begin(&app.id, tile.as_deref())?;
    c.sync_before_play(&app.id).await;
    c.launch(&app.id, &args, tile)?;
    Ok(true)
}

/// Back to a game that's still open.
#[tauri::command]
async fn resume_box(c: St<'_>, id: String) -> R<()> {
    let f = c.open_game(&id)?.1;
    tokio::task::spawn_blocking(move || {
        let mut f = f.lock().unwrap();
        f.look();
        if screen::resume(&f) { Ok(()) } else { Err("Can't find its window. It may still be starting.".to_string()) }
    }).await.map_err(|e| e.to_string())?
}

/// Stops a game and everything it started, without asking the game. For when it hangs.
#[tauri::command]
async fn force_close(c: St<'_>, id: String) -> R<()> {
    let c = c.inner().clone();
    tokio::task::spawn_blocking(move || {
        let (id, f) = c.open_game(&id)?;
        if let Some(g) = c.games_open.lock().unwrap().get_mut(&id) { g.1 = true; }
        let closed = f.lock().unwrap().stop();
        if closed { return Ok(()) }
        if let Some(g) = c.games_open.lock().unwrap().get_mut(&id) { g.1 = false; }
        Err("It didn't close. It may be running as administrator. Then only the system can close it, like Task Manager.".into())
    }).await.map_err(|e| e.to_string())?
}

/// Adds a program from this computer.
#[tauri::command]
async fn own_add(c: St<'_>, path: String, name: String, shelf: String, saves: Option<String>) -> R<String> {
    let id = c.own_add(&name, Some(&PathBuf::from(path)), Some(shelves::check(&shelf)?), saves)?;
    c.sync_later(None);
    // Get Ruffle for a Flash game now, so you don't have to wait for it when you want to play.
    let (me, game) = (c.inner().clone(), id.clone());
    tauri::async_runtime::spawn(async move { if let Err(e) = me.ready_to_play(&game).await { let _ = me.app.emit("problem", e); } });
    Ok(id)
}

#[tauri::command]
async fn own_locate(c: St<'_>, id: String, path: String) -> R<()> {
    c.own_locate(&id, &PathBuf::from(path))?;
    c.sync_later(Some(id)); // its saves may be waiting in the backup
    Ok(())
}

/// Moves the game into OpenClient's folder. Returns a remark if something is left to do.
#[tauri::command]
async fn own_move_in(c: St<'_>, id: String) -> R<Option<String>> { let r = c.own_move_in(&id).await; c.sync_later(Some(id)); r }
/// And out of it again. Returns where it is now.
#[tauri::command]
async fn own_move_out(c: St<'_>, id: String, folder: String) -> R<String> { let r = c.own_move_out(&id, &PathBuf::from(folder)).await; c.sync_later(Some(id)); r }
/// What belongs to a program that you're about to add, and can it be moved?
#[tauri::command]
fn own_look(path: String) -> Value {
    let p = PathBuf::from(path);
    let dir = own::whole_folder(&p);
    json!({ "kind": own::kind_of(&p), "folder": dir, "broad": dir.as_ref().is_none_or(|d| own::too_broad(d)) })
}

#[tauri::command]
async fn disc_open(c: St<'_>, name: String, path: String) -> R<Value> { c.disc_open(&name, &PathBuf::from(path)).await }
#[tauri::command]
async fn disc_run(c: St<'_>, name: String, program: String) -> R<()> { c.disc_run(&name, &program).await }
#[tauri::command]
async fn disc_close(c: St<'_>, name: String) -> R<()> { let c = c.inner().clone(); tokio::task::spawn_blocking(move || c.disc_close(&name)).await.map_err(|e| e.to_string())? }

#[tauri::command]
async fn program_info(c: St<'_>, id: String) -> R<Value> {
    let (me, b) = (c.inner().clone(), c.db.get(&id)?);
    tokio::task::spawn_blocking(move || me.program_info(&b)).await.map_err(|e| e.to_string())
}
#[tauri::command]
fn program_folder(c: St, id: String, path: String) -> R<()> { c.program_folder(&id, &PathBuf::from(path)) }
#[tauri::command]
async fn program_keep(c: St<'_>, id: String, on: bool) -> R<()> { c.program_keep(&id, on).await }
#[tauri::command]
async fn program_save(c: St<'_>, id: String) -> R<()> { c.program_save(&id, false) }
#[tauri::command]
async fn program_get(c: St<'_>, id: String, library: Option<String>) -> R<()> { c.program_get(&id, library).await }

/// Remembers which release file to use, now and for future versions.
#[tauri::command]
fn choose_file(c: St, id: String, asset: String) -> R<()> {
    c.db.edit(&id, |b| if let Some(l) = &b.latest { b.asset_match = Some(repos::pattern_for(&asset, &l.tag)); b.changed_at = now(); })?;
    c.changed();
    Ok(())
}

/// Where the files of an app are. Looking on a slow drive can take a moment, so not on the main thread.
#[tauri::command]
async fn folders(c: St<'_>, id: String) -> R<Vec<folders::Place>> {
    let c = c.inner().clone();
    tokio::task::spawn_blocking(move || c.folders_of(&id)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn open_folder(c: St<'_>, id: Option<String>, path: PathBuf) -> R<()> {
    let c = c.inner().clone();
    tokio::task::spawn_blocking(move || c.open_place(id.as_deref(), &path)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn launch_options(c: St<'_>, id: String) -> R<Value> {
    Ok(json!({ "executables": c.executables(&c.db.get(&id)?), "runners": runner::runners() }))
}

// ---------------------------------------------------------------- commands: artwork

/// Your answer to "Which one is it?". No game = SteamGridDB doesn't have it.
#[tauri::command]
async fn art_choose(c: St<'_>, id: String, game: Option<i64>) -> R<()> {
    match game {
        Some(g) => c.art_of(&id, g).await?,
        None => { c.drop_art(&id, &steamgriddb::KINDS)?; c.db.edit(&id, |b| b.is_on_sgdb(None))?; }
    }
    c.db.edit(&id, |b| b.changed_at = now())?;
    c.changed();
    c.sync_soon();
    // Tiles without artwork were waiting for this.
    if game.is_some() { c.art_for(c.db.boxes()?.into_iter().filter(|b| b.shortcut.as_ref().is_some_and(|s| s.parent == id && s.artwork.is_empty())).map(|b| b.id).collect()); }
    Ok(())
}

#[tauri::command]
async fn art_search(c: St<'_>, name: String) -> R<Vec<steamgriddb::Game>> {
    steamgriddb::find(&c.http, &c.key(SGDB_KEY).ok_or(steamgriddb::NO_KEY)?, &name).await
}

#[tauri::command]
async fn art_images(c: St<'_>, game: i64, kind: String) -> R<Vec<steamgriddb::Image>> {
    steamgriddb::images(&c.http, &c.key(SGDB_KEY).ok_or(steamgriddb::NO_KEY)?, game, &kind).await
}

/// Uses an image from SteamGridDB (`url`), from this computer (`path`), or removes it (neither).
#[tauri::command]
async fn art_set(c: St<'_>, id: String, kind: String, url: Option<String>, path: Option<String>, game: Option<i64>) -> R<()> {
    c.db.get(&id)?;
    if !steamgriddb::KINDS.contains(&kind.as_str()) { return Err("Unknown artwork type.".into()) }
    match (url, path) {
        (Some(u), _) => c.set_art(&id, &kind, &steamgriddb::fetch(&c.http, &u).await?, u)?,
        (_, Some(p)) => {
            let data = fs::read(p).map_err(|e| format!("Can't open that image: {e}"))?;
            c.set_art(&id, &kind, &data, format!("file:{}", installer::sha256(&data)))?;
        }
        _ => {
            c.clear_art(&id, &kind)?;
        }
    }
    c.db.edit(&id, |b| { if game.is_some() { b.is_on_sgdb(game) } b.changed_at = now(); })?;
    c.changed();
    c.sync_soon();
    Ok(())
}

// ---------------------------------------------------------------- commands: modules

/// `sha256` is the code the user saw on the approval screen. If it changed since, ask again.
#[tauri::command]
fn module_enable(c: St, id: String, on: bool, sha256: String) -> R<()> {
    c.db.edit(&id, |b| match &mut b.module {
        Some(m) if !on || m.code_sha256 == sha256 => { m.enabled = on; m.changed = false; Ok(m.fingerprint()) }
        _ => Err("The module changed in the meantime. Look at it again first.".to_string()),
    })?.and_then(|print| c.db.set_setting(&format!("module_asked:{id}"), &print))?;
    // Turned on a module with sounds? Then you probably want to hear them.
    let has_sounds = c.db.get(&id)?.module.is_some_and(|m| !m.def.sounds.is_empty());
    let current = c.db.setting("sound_set").unwrap_or_default();
    if has_sounds && (on || current == id) { c.db.set_setting("sound_set", if on { &id } else { "" })?; }
    c.load_sounds();
    c.changed();
    c.sync_later(None); // so your other computers can offer it too
    Ok(())
}

/// The answer to "You use these modules on your other computer. Turn them on here too?"
#[tauri::command]
fn modules_like_elsewhere(c: St, ids: Vec<(String, String)>, on: bool) -> R<()> {
    for (id, sha256) in ids {
        let b = c.db.get(&id)?;
        // Only what you really approved on another computer. Anything else gets the full question.
        if c.module_elsewhere(&b).is_empty() { continue }
        if on { module_enable(c.clone(), id, true, sha256)?; } else if let Some(m) = &b.module { c.db.set_setting(&format!("module_asked:{id}"), &m.fingerprint())?; }
    }
    c.changed();
    Ok(())
}

/// Files that are on the list, but in no backup and on none of your computers: take them off the list.
#[tauri::command]
async fn backup_forget_lost(c: St<'_>) -> R<()> {
    c.db.set_setting(backup::FORGET, "1")?;
    c.sync(None).await.map(|_| ())
}

/// Should this computer put its API keys in the backup?
#[tauri::command]
async fn backup_keys(c: St<'_>, on: bool) -> R<()> {
    c.db.set_setting("backup_keys", if on { "1" } else { "" })?;
    c.changed();
    c.sync(None).await.map(|_| ())
}

/// The buttons of the music player.
#[tauri::command]
fn music(c: St, what: String, to: f64) {
    use music::Press;
    c.music.press(match what.as_str() { "toggle" => Press::Toggle, "next" => Press::Next, "back" => Press::Back, "seek" => Press::Seek(if to.is_finite() { to } else { 0.0 }), _ => Press::Stop });
}

/// Only after you said yes to it.
#[tauri::command]
async fn get_ffmpeg(c: St<'_>, id: String) -> R<()> { c.get_ffmpeg(&id).await }

#[tauri::command]
async fn module_rpc(c: St<'_>, id: String, method: String, params: Value) -> R<Value> {
    let b = c.db.get(&id)?;
    let m = b.module.as_ref().ok_or("This box has no module.")?;
    let reply = rpc::handle(m, &c.place(&b), &method, &params)?;
    if (method.starts_with("fs.") && !["fs.list", "fs.readText", "fs.readBytes", "fs.hash", "fs.size", "fs.readInside", "fs.readPacked"].contains(&method.as_str())) || method == "process.tool" {
        c.may_have_changed(&id);
        for n in rpc::partners(&m.def, true) { c.may_have_changed(&format!("{}--{}", b.repo_id, repos::slug(&n))); }
    }
    match reply {
        rpc::Reply::Value(v) => Ok(v),
        rpc::Reply::Fetch(url, body) => c.module_fetch(&b, m, &url, body.as_ref()).await,
        rpc::Reply::ImageUrl(url) => c.module_image(m, &url).await,
        rpc::Reply::Info => Ok(json!({ "os": OS, "running": c.running.lock().unwrap().contains(&id), "installed": b.installed.is_some(), "installing": b.installed.is_none() && c.busy.lock().unwrap().contains(&id), "backup": c.backup_folder().is_some() && !b.no_backup, "packs": true, "copy": true, "roots": true, "make": true, "inside": true, "browse": true, "player": true, "finalName": true, "form": true, "drawers": true, "collections": true, "progress": true, "osEnv": true, "tools": !m.def.tools.is_empty(), "version": b.installed.as_ref().map(|i| i.version.clone()), "left": c.left_running(&id).map(|f| f.open()), "partners": b.module.iter().flat_map(|m| rpc::partners(&m.def, false)).map(|n| {
            let o = c.db.get(&format!("{}--{}", b.repo_id, repos::slug(&n))).ok();
            let running = o.as_ref().is_some_and(|o| c.running.lock().unwrap().contains(&o.id));
            let save = o.as_ref().and_then(|o| c.db.setting(&format!("latest_save:{}", o.id))).and_then(|s| serde_json::from_str::<Value>(&s).ok());
            (n, json!({ "here": o.is_some(), "installed": o.is_some_and(|o| o.installed.is_some()), "running": running, "latestSave": save }))
        }).collect::<serde_json::Map<_, _>>(), "ended": c.ends.lock().unwrap().get(&id), "controller": gamepad::there() })),
        rpc::Reply::Secrets => {
            let have = c.module_keys.lock().unwrap();
            Ok(json!(m.def.secrets.keys().map(|n| (n.clone(), have.contains_key(&Core::secret_id(&b, n)))).collect::<HashMap<_, _>>()))
        }
        rpc::Reply::PickFolder { name, title, start } => {
            c.pick_folder(&id, name, title, start).await.map(|x| json!(x))
        }
        rpc::Reply::Games => { let c = c.inner().clone(); tokio::task::spawn_blocking(move || c.games(&b)).await.map_err(|e| e.to_string())? }
        rpc::Reply::Tool { name, args } => {
            if !b.trusted { return Err("untrusted".into()) }
            if c.running.lock().unwrap().contains(&id) || c.left_running(&id).is_some_and(|f| f.open()) { return Err(format!("Close {} first.", b.name)) }
            // Not while a sync reads the same files.
            let _one_at_a_time = c.syncing.lock().await;
            let (def, dir, cache) = (m.def.tools[&name].clone(), c.dir(&id).current(), c.data.join("tools").join(&id));
            let (code, out, err) = tokio::task::spawn_blocking(move || tools::find(&b, &dir, &def, &cache).and_then(|p| tools::run(&p, &def, &args, Duration::from_secs(120)))).await.map_err(|e| e.to_string())??;
            Ok(json!({ "code": code, "out": out, "err": err }))
        }
        rpc::Reply::Copy { from, to, keep, title, fresh } => {
            if c.running.lock().unwrap().contains(&id) { return Err(format!("Close {} first.", b.name)) }
            // Not while a sync reads the same files.
            let _one_at_a_time = c.syncing.lock().await;
            let old = keep.map(|k| c.data.join("save-backups").join(&id).join(format!("replaced-{}", now())).join(k));
            let (step, app, bid) = (c.stepper(&id, if title.trim().is_empty() { "Copying".into() } else { format!("Copying {}", title.trim()) }), c.app.clone(), id.clone());
            let n = tokio::task::spawn_blocking(move || {
                // A small save is there right away. A bar would only flash.
                let n = swap::swap(&from, &to, old.as_deref(), &|done, all| if all > 4 << 20 { step(done, all) });
                if fresh && n.is_ok() { swap::touch(&to); }
                let _ = app.emit("progress", json!({ "id": bid, "stage": "", "done": 0, "total": 0 }));
                n
            }).await.map_err(|e| e.to_string())??;
            c.sync_later(Some(id));
            c.tell_partners(&b, true);
            Ok(json!(n))
        }
        rpc::Reply::Game { how, path, pack } => { let c = c.inner().clone(); tokio::task::spawn_blocking(move || c.game_copy(&b, &how, &path, pack)).await.map_err(|e| e.to_string())?.map(|_| json!(true)) }
        rpc::Reply::BackupNewest => {
            let mut all = vec![id.clone()];
            all.extend(b.module.iter().flat_map(|m| rpc::partners(&m.def, false)).map(|n| format!("{}--{}", b.repo_id, repos::slug(&n))).filter(|o| c.db.get(o).is_ok()));
            for o in all { c.sync_before_play(&o).await; }
            Ok(json!(true))
        }
        rpc::Reply::BackupItems => items_of(c.inner().clone(), id).await.map(|v| json!(v)),
        rpc::Reply::BackupChoose { item, on } => choose_item(&c, &id, item, on).map(|_| json!(true)),
        rpc::Reply::OpenFolder(p) => open_url(&p.to_string_lossy()).map(|_| json!(true)),
        rpc::Reply::Download(d) => c.module_download(&b, m, d).await,
        rpc::Reply::Play(album) => {
            let (music, app, id) = (c.music.clone(), c.app.clone(), b.id.clone());
            let say = move |mut v: Value| { if v.is_object() { v["box"] = json!(id); } let _ = app.emit("music", v); };
            tokio::task::spawn_blocking(move || music.play(album, say)).await.map_err(|e| e.to_string())??;
            Ok(json!(true))
        }
        rpc::Reply::StopMusic => { c.music.stop(); Ok(json!(true)) }
        rpc::Reply::Audio { root, path, again } => c.audio_import(&b, m, root, path, again).await,
        rpc::Reply::Import(i) => c.module_import(&b, m, i).await,
        rpc::Reply::Files => Ok(c.module_files(&b, m)),
        rpc::Reply::Remove { root, paths } => c.module_remove(&b, m, &root, &paths),
        rpc::Reply::OpenUrl(u) => c.open_web(&u).map(|_| json!(true)),
        rpc::Reply::Spawn(args) => {
            if b.installed.is_none() { return Err(format!("Install {} first.", b.name)) }
            if !b.trusted { return Err("untrusted".into()) } // our page then asks you, see ModuleHost.tsx
            c.begin(&id, None)?;
            if params["progress"] == true {
                let log = params.get("log").filter(|l| l.is_object()).map(|l| rpc::target(m, &c.place(&b), l["root"].as_str().unwrap_or(""), l["path"].as_str().unwrap_or(""))).transpose()?; // may not exist yet
                c.jobs.lock().unwrap().insert(id.clone(), log);
            }
            let text = |k: &str| params[k].as_str().map(|t| short(t, 100)).filter(|t| !t.is_empty());
            if let Some(t) = text("title") { let a = text("artwork").unwrap_or(t.clone()); c.titles.lock().unwrap().insert(id.clone(), (t, a)); }
            let started = c.launch(&id, &args, None);
            c.titles.lock().unwrap().remove(&id);
            c.jobs.lock().unwrap().remove(&id);
            started.map(|_| json!(true))
        }
        rpc::Reply::StopLeft => {
            let c = c.inner().clone();
            tokio::task::spawn_blocking(move || match c.left_running(&id) {
                Some(mut f) => if f.stop() { Ok(json!(true)) } else { Err("It didn't stop. Restart your computer to stop it.".to_string()) },
                None => Err("OpenClient can't find it on this system. Restart your computer to stop it.".into()),
            }).await.map_err(|e| e.to_string())?
        }
        rpc::Reply::Pin { id, shortcut } => c.pin(&b, &id, shortcut),
        rpc::Reply::Pins => {
            let names: Vec<String> = serde_json::from_value(params["ids"].clone()).map_err(|_| "\"ids\" must be a list of texts.")?;
            c.pins(&b, &names)
        }
        rpc::Reply::Script(i) => {
            let s = &m.def.scripts[i];
            let r = c.http.get(&s.url).timeout(Duration::from_secs(30)).send().await.map_err(repos::net)?.error_for_status().map_err(repos::net)?;
            let body = r.bytes().await.map_err(repos::net)?.to_vec();
            let sha256 = installer::sha256(&body);
            if s.sha256.as_ref().is_some_and(|want| !want.eq_ignore_ascii_case(&sha256)) {
                return Err("The script isn't the one this repo expects (its SHA-256 is different), so it was refused.".into());
            }
            let file = c.data.join("scripts").join(format!("{sha256}.sh"));
            let _ = c.app.emit("offer", json!({
                "sha256": sha256, "title": s.title, "from": b.name, "url": s.url, "pinned": s.sha256.is_some(),
                "command": format!("bash {}", file.display()), "content": String::from_utf8_lossy(&body),
            }));
            c.offers.lock().unwrap().insert(sha256.clone(), Offer { body, sha256 });
            Ok(json!(true))
        }
    }
}

/// You said yes to running this app, after a module wanted to start it.
#[tauri::command]
fn trust_box(c: St, id: String) -> R<()> { c.db.edit(&id, |b| b.trusted = true) }

/// Deletes what a module asked for. Our own page only calls this after you confirmed it.
#[tauri::command]
async fn module_delete(c: St<'_>, id: String, root: String, paths: Vec<String>) -> R<()> {
    let b = c.db.get(&id)?;
    let m = b.module.as_ref().ok_or("This box has no module.")?;
    let at = c.place(&b);
    let full = paths.iter().map(|p| rpc::deletable(m, &at, &root, p)).collect::<R<Vec<_>>>()?;
    if full.iter().any(|p| p.is_dir()) && c.running.lock().unwrap().contains(&id) { return Err(format!("Close {} first. It may still be using these files.", b.name)) }
    let app = b.name.clone();
    // Write it down first: the backup has to know that this was on purpose.
    let key = format!("deleted:{id}");
    let mut list: Vec<PathBuf> = c.db.setting(&key).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    list.extend(full.iter().cloned());
    c.db.set_setting(&key, &serde_json::to_string(&list).map_err(|e| e.to_string())?)?;
    tokio::task::spawn_blocking(move || full.iter().try_for_each(|p| {
        if p.is_dir() { fs::remove_dir_all(p) } else { fs::remove_file(p) }.map_err(|e| {
            let name = p.file_name().unwrap_or_default().to_string_lossy();
            // Windows: 5 = no access, 32 and 33 = another program has it open.
            if OS == "windows" && matches!(e.raw_os_error(), Some(5 | 32 | 33)) { format!("Windows won't let go of {name}, because it's still in use. Close the game and {app}, then try again.") }
            else { format!("Couldn't delete {name}: {e}") }
        })
    })).await.map_err(|e| e.to_string())??;
    c.db.edit(&id, |b| for p in &paths {
        for (_, f) in b.fetched.iter_mut().filter(|(_, f)| f.value.root == root && (f.value.path == *p || f.value.path.starts_with(&format!("{p}/")))) { f.value.gone = true; f.time = now(); }
    })?;
    c.sync_later(Some(id));
    Ok(())
}

/// Saves a key that a module may use. An empty value removes it.
#[tauri::command]
async fn set_module_key(c: St<'_>, id: String, name: String, value: String) -> R<()> {
    let b = c.db.get(&id)?;
    if !b.module.as_ref().is_some_and(|m| m.def.secrets.contains_key(&name)) { return Err("This module doesn't use that key.".into()) }
    let (key, dir, v) = (Core::secret_id(&b, &name), c.data.clone(), value.trim().to_string());
    if v.contains(|c: char| c.is_control() || !c.is_ascii()) { return Err("That doesn't look like a key.".into()) }
    { let (key, v) = (key.clone(), v.clone()); tokio::task::spawn_blocking(move || secrets::save(&dir, &key, &v)).await.map_err(|e| e.to_string())??; }
    if v.is_empty() { c.module_keys.lock().unwrap().remove(&key); } else { c.module_keys.lock().unwrap().insert(key.clone(), v); }
    c.key_changed(&key);
    c.changed();
    Ok(())
}

/// Runs exactly the bytes that were shown and hashed, never a fresh download.
#[tauri::command]
fn run_script(c: St, sha256: String) -> R<()> {
    let o = c.offers.lock().unwrap().remove(&sha256).ok_or("Ask for the script again.")?;
    let dir = c.data.join("scripts");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join(format!("{}.sh", o.sha256));
    fs::write(&p, &o.body).map_err(|e| e.to_string())?;
    installer::make_executable(&p); // some installers restart themselves with sudo
    runner::run_in_terminal(&p)
}

/// The page inside a module's sandboxed frame: the bridge below, plus the module's own code.
fn module_page(c: &Core, path: &str) -> Option<String> {
    let b = c.db.get(path.trim_matches('/')).ok()?;
    let m = b.module.filter(|m| m.enabled)?;
    let code = m.code.replace("</script", "<\\/script").replace("<!--", "<\\!--");
    Some(format!("<!doctype html><meta charset=utf-8><script>{}</script><script>{code}\n</script>", include_str!("module_bridge.js")))
}

impl Core {
    /// The app that opens links, if there is one: a browser that you can use with a controller. See `links` in ModuleDef.
    fn link_app(&self) -> Option<AppBox> {
        if self.db.setting("links").as_deref() == Some("0") { return None }
        let mut all: Vec<_> = self.db.boxes().unwrap_or_default().into_iter().filter(|b| b.module.as_ref().is_some_and(|m| !m.def.links.is_empty())).collect();
        all.sort_by_key(|b| b.installed.is_none());
        all.into_iter().next()
    }
    /// Opens a web page. Our own page passes it on to that app, or offers to install it (Links.tsx).
    fn open_web(&self, url: &str) -> R<()> {
        match self.link_app() {
            Some(b) => self.app.emit("open_link", json!({ "url": url, "box": b.id })).map_err(|e| e.to_string()),
            None => open_url(url),
        }
    }
}

/// "In my normal browser": when you don't want that app, or when it isn't ready.
#[tauri::command]
fn open_link(url: String) -> R<()> {
    let u = reqwest::Url::parse(&url).map_err(|_| "That isn't a web address.".to_string())?;
    if !matches!(u.scheme(), "http" | "https") { return Err("That isn't a web address.".into()) }
    open_url(u.as_str())
}

#[tauri::command]
fn set_links(c: St, on: bool) -> R<()> {
    c.db.set_setting("links", if on { "1" } else { "0" })?;
    c.changed();
    Ok(())
}

/// Opens a web page in your normal browser, or a folder in your file manager.
fn open_url(url: &str) -> R<()> {
    for mut c in open::commands(url) {
        runner::clean_env(&mut c);
        c.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        if let Ok(mut child) = c.spawn() { std::thread::spawn(move || child.wait()); return Ok(()) }
    }
    Err("Couldn't open your browser.".into())
}

// ---------------------------------------------------------------- commands: storage

/// The usual folder, and the chosen one that isn't there now. Then OpenClient doesn't really start.
struct Missing(Option<(PathBuf, PathBuf)>);

#[tauri::command]
fn missing_home(m: State<Missing>) -> Option<PathBuf> { m.0.as_ref().map(|x| x.1.clone()) }

/// Tries again, or starts empty in the usual folder. The files on the missing drive aren't touched.
#[tauri::command]
fn missing_home_solve(app: AppHandle, m: State<Missing>, fresh: bool) -> R<()> {
    let Some((usual, gone)) = &m.0 else { return Ok(()) };
    if fresh { home::forget(usual)?; } else if !home::used(gone) { return Err("That folder still isn't there.".into()) }
    home::start_again()?;
    app.exit(0);
    Ok(())
}

/// Moves OpenClient's own files and starts again. No path means the usual folder.
/// Returns false if there already are files of OpenClient. With `existing`, it uses those.
#[tauri::command]
async fn move_home(c: St<'_>, path: Option<String>, existing: bool) -> R<bool> {
    let to = match path { Some(p) => home::from_choice(&PathBuf::from(p))?, None => c.usual.clone() };
    if to == c.data { return Err("They're already in that folder.".into()) }
    if let Some(l) = c.libraries().iter().find(|l| to.starts_with(&l.path)) { return Err(format!("{} is for your apps. Choose a folder outside of it.", l.path.display())) }
    if let Some(s) = sync::cloud_folders().iter().find(|s| to.starts_with(&s.path)) { return Err(format!("That folder is synced by {}, which can damage OpenClient's settings. To have them on more computers, use Settings > Backup.", s.name)) }
    let idle = || if c.busy.lock().unwrap().is_empty() && c.running.lock().unwrap().is_empty() && c.copying.lock().unwrap().is_empty() { Ok(()) } else { Err("Close your apps and wait for downloads to finish first.".to_string()) };
    idle()?;
    let _one_at_a_time = c.syncing.lock().await;
    let old = if home::used(&to) {
        if !existing { return Ok(false) }
        None // keep what's here now, in case you want to go back
    } else {
        let (me, dir) = (c.inner().clone(), to.clone());
        tokio::task::spawn_blocking(move || home::copy(&me.db, &me.data, &dir)).await.map_err(|e| e.to_string())??;
        Some(c.data.clone())
    };
    home::switch(&c.usual, &to, old.as_deref())?;
    home::start_again()?;
    c.app.exit(0);
    Ok(true)
}

#[tauri::command]
async fn library_add(c: St<'_>, path: String) -> R<()> {
    let path = library::from_choice(&PathBuf::from(path))?;
    let mut all = c.libraries();
    if all.iter().any(|l| l.path == path) { return Err("That location is already in the list.".into()) }
    all.push(Library { id: sync::new_id(), path });
    c.save_libraries(&all)?;
    c.changed();
    Ok(())
}

#[tauri::command]
fn library_default(c: St, id: String) -> R<()> {
    if !c.libraries().iter().any(|l| l.id == id) { return Err("That location is gone.".into()) }
    c.db.set_setting("library_default", &id)?;
    c.changed();
    Ok(())
}

/// Only takes it off the list. It has to be empty, so this never deletes anything.
#[tauri::command]
fn library_remove(c: St, id: String) -> R<()> {
    let mut all = c.libraries();
    if id == library::MAIN { return Err("The first location can't be removed.".into()) }
    let used = c.db.boxes()?.iter().filter(|b| c.dir(&b.id).0.exists() && b.library.as_deref() == Some(&id)).count();
    if used > 0 { return Err(format!("There are still {used} apps in it, or saves of apps you uninstalled. Move them first.")) }
    all.retain(|l| l.id != id);
    c.save_libraries(&all)?;
    if c.default_library() == id { c.db.set_setting("library_default", library::MAIN)?; }
    c.changed();
    Ok(())
}

#[tauri::command]
async fn move_box(c: St<'_>, id: String, library: String) -> R<()> {
    let _busy = c.claim(&id)?;
    let to = c.libraries().into_iter().find(|l| l.id == library).ok_or("That location is gone.")?;
    library::writable(&to.path)?;
    let (from, to) = (c.dir(&id).0, to.path.join(&id));
    if from == to { return Ok(()) }
    let _ = c.app.emit("progress", json!({ "id": id, "stage": "Moving", "done": 0, "total": 0, "note": "To another drive this can take a while" }));
    let done = tokio::task::spawn_blocking(move || library::move_dir(&from, &to)).await.map_err(|e| e.to_string())?;
    let _ = c.app.emit("progress", json!({ "id": id, "stage": "", "done": 0, "total": 0 }));
    // Look where it is now: it can be moved and still give an error about the old copy.
    if c.libraries().iter().find(|l| l.id == library).is_some_and(|l| l.path.join(&id).join("current").exists()) { c.db.edit(&id, |b| b.library = Some(library))?; }
    done
}

// ---------------------------------------------------------------- commands: backup

#[tauri::command]
async fn cloud_folders() -> Vec<sync::Suggestion> { tokio::task::spawn_blocking(sync::cloud_folders).await.unwrap_or_default() }

#[tauri::command]
async fn backup_inspect(c: St<'_>, folder: String) -> R<Value> {
    let on_drive = folder == drive::PLACE;
    let dir = if on_drive {
        let _one_at_a_time = c.syncing.lock().await;
        c.drive.pull(&c.device).await?;
        c.drive.local()
    } else { PathBuf::from(folder) };
    let me = c.inner().clone();
    tokio::task::spawn_blocking(move || {
        let mut v = backup::inspect(&dir)?;
        let games = me.cloud_games((!on_drive).then_some(&*dir));
        let apps: HashSet<&String> = games.iter().map(|g| &g.id).collect();
        v["needs"] = json!(apps.iter().map(|id| { let (need, here) = me.games_need(id); (id.to_string(), json!({ "need": need, "here": here })) }).collect::<HashMap<_, _>>());
        v["games"] = json!(games);
        Ok(v)
    }).await.map_err(|e| e.to_string())?
}

/// Apps you chose from the "In your cloud" list. The next sync adds them here.
#[tauri::command]
fn cloud_want(c: St, ids: Vec<String>) -> R<()> { c.want(ids) }

/// Brings one of your own games from the backup to this computer.
#[tauri::command]
async fn cloud_game(c: St<'_>, id: String, path: String) -> R<()> {
    let c = c.inner().clone();
    tokio::task::spawn_blocking(move || {
        if !c.games_need(&id).0.is_empty() { return Err("Set up its app first.".into()) }
        c.game_copy(&c.db.get(&id)?, "get", &path, None)
    }).await.map_err(|e| e.to_string())?
}

/// Where should the games of this app go? The same question as on the app's own page.
#[tauri::command]
async fn cloud_games_folder(c: St<'_>, id: String) -> R<bool> {
    let b = c.db.get(&id)?;
    let (Some(m), Some(g)) = (b.module.as_ref().filter(|m| m.enabled), &b.backup.own_games) else { return Err("Turn on its module first.".into()) };
    let list = m.def.paths.get(&g.folder).and_then(|p| p.get(OS)).cloned().unwrap_or_default();
    let name = list.iter().find_map(|p| p.strip_prefix("{folder:")?.strip_suffix('}')).ok_or("That folder can't be chosen.")?.to_string();
    c.pick_folder(&id, name, format!("Where do you keep your games for {}?", b.name), String::new()).await
}

/// Starts backing up to a folder, and gets what's already there. None = stop; the backup itself stays.
#[tauri::command]
async fn backup_set(c: St<'_>, folder: Option<String>) -> R<()> {
    let old = c.db.setting(backup::SETTING).unwrap_or_default();
    if !old.is_empty() && old != drive::PLACE { c.db.set_setting(backup::OLD_PLACE, &old)?; }
    if folder.as_deref() == Some(drive::PLACE) && old != drive::PLACE {
        {
            let _one_at_a_time = c.syncing.lock().await;
            c.drive.pull(&c.device).await?;
            c.db.set_setting(backup::SETTING, drive::PLACE)?;
            if !old.is_empty() {
                let (me, from) = (c.inner().clone(), PathBuf::from(&old));
                if let Err(e) = tokio::task::spawn_blocking(move || me.import(&from)).await.map_err(|e| e.to_string())? { c.db.set_setting(backup::SETTING, &old)?; return Err(e) }
            }
            c.db.set_setting("last_sync", "")?;
        }
        c.changed();
        if !old.is_empty() { c.games_to_drive(&PathBuf::from(old)); }
        // From here on every sync goes on where the last one stopped, so a hiccup is no reason to go back.
        return c.sync(None).await.map(|_| ())
    }
    c.db.set_setting(backup::SETTING, folder.as_deref().unwrap_or(""))?;
    c.db.set_setting("last_sync", "")?;
    if folder.is_some() {
        if let Err(e) = c.sync(None).await { c.db.set_setting(backup::SETTING, &old)?; c.changed(); return Err(e) }
    }
    c.changed();
    Ok(())
}

/// Everything of one app that you can switch on or off, with its size.
#[tauri::command]
async fn backup_items(c: St<'_>, id: String) -> R<Vec<sync::Item>> { items_of(c.inner().clone(), id).await }

async fn items_of(c: Arc<Core>, id: String) -> R<Vec<sync::Item>> {
    tokio::task::spawn_blocking(move || {
        let b = c.db.get(&id)?;
        let mut v = sync::list_items(&c.save_folders(&b), &b.backup_items, &c.downloads(&b))?;
        v.sort_by_key(|i| std::cmp::Reverse(i.size));
        Ok(v)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn backup_choose(c: St<'_>, id: String, item: String, on: bool) -> R<()> { choose_item(&c, &id, item, on) }

fn choose_item(c: &Arc<Core>, id: &str, item: String, on: bool) -> R<()> {
    c.db.edit(id, |b| { b.backup_items.insert(item.clone(), sync::Timed { time: now(), value: on }); })?;
    // It's answered, so don't show the question again while the sync is still busy.
    if let Some(mut last) = c.db.setting("last_sync").and_then(|s| serde_json::from_str::<Value>(&s).ok()) {
        if let Some(a) = last["ask"].as_array_mut() { a.retain(|a| a["box"] != json!(id) || a["item"]["id"] != json!(item)); }
        c.db.set_setting("last_sync", &last.to_string())?;
    }
    c.changed();
    c.sync_later(None);
    Ok(())
}

/// You read the warning about games in a cloud folder, and want it anyway.
#[tauri::command]
fn agree_own_games(c: St) -> R<()> { c.db.set_setting(games::AGREED, "1") }

#[tauri::command]
fn backup_limit(c: St, mb: u64) -> R<()> { c.db.set_setting("backup_limit", &mb.to_string())?; c.changed(); Ok(()) }

/// For apps you already used before own folders existed: switch them over, or leave them as they are.
#[tauri::command]
fn contained_choice(c: St, switch: bool) -> R<()> {
    if switch { for b in c.db.boxes()? { if b.contained == Some(false) { c.db.edit(&b.id, |b| { b.contained = None; b.changed_at = now(); })?; } } }
    c.db.set_setting("contained_choice", "done")?;
    c.changed();
    Ok(())
}

#[tauri::command]
fn cloud_apps() -> Vec<cloud::App> { cloud::available() }
#[tauri::command]
fn cloud_page(c: St, id: String) -> R<()> { c.open_web(cloud::page(&id)?) }
#[tauri::command]
async fn cloud_install(id: String) -> R<()> { tokio::task::spawn_blocking(move || cloud::install(&id)).await.map_err(|e| e.to_string())? }

/// Opens Google's page, and waits until you signed in there.
#[tauri::command]
async fn google_sign_in(c: St<'_>) -> R<String> {
    if gaming_mode() && !c.link_app().is_some_and(|b| b.installed.is_some()) { return Err("Signing in needs a web browser. Switch to Desktop Mode, sign in there once, and it keeps working in Gaming Mode.".into()) }
    let account = c.drive.sign_in(|page| {
        let _ = c.app.emit("google_page", page); // for the "Copy link" button
        // Our tests have no browser. They ask the pretend Google directly.
        if cfg!(debug_assertions) && std::env::var_os("OPENCLIENT_TEST_NET").is_some() {
            let (http, page) = (c.http.clone(), page.to_string());
            tauri::async_runtime::spawn(async move { let _ = http.get(page).send().await; });
            return Ok(())
        }
        c.open_web(page)
    }).await?;
    if c.db.setting("google_account").is_some_and(|a| a != account) {
        let _one_at_a_time = c.syncing.lock().await;
        c.drive.forget_local(); // that was the backup in your other account
    }
    c.db.set_setting("google_account", &account)?;
    if let Some(w) = c.app.get_webview_window("main") { let _ = w.set_focus(); }
    c.changed();
    Ok(account)
}

#[tauri::command]
fn google_cancel(c: St) { c.drive.cancel(); }

/// Stops syncing and forgets the login on this computer. The backup stays in your Drive.
#[tauri::command]
async fn google_sign_out(c: St<'_>) -> R<()> {
    let _one_at_a_time = c.syncing.lock().await;
    if c.on_drive() { c.db.set_setting(backup::SETTING, "")?; }
    c.db.set_setting("google_account", "")?;
    c.drive.sign_out().await?;
    c.changed();
    Ok(())
}

fn with_fullscreen(d: &model::DataDef, extra: &[String]) -> Vec<String> {
    // Not twice: Firefox, for example, then forgets what comes after it.
    let new = d.fullscreen.iter().filter(|x| !x.starts_with('-') || !extra.contains(x)).cloned();
    if d.args_last { extra.iter().cloned().chain(new).collect() } else { new.chain(extra.iter().cloned()).collect() }
}

/// "progress 0.25 Building the game..." -> (250, "Building the game"). Several programs use these lines to tell how far they are.
fn how_far(line: &str) -> Option<(u64, String)> {
    let (share, what) = line.trim().strip_prefix("progress ")?.split_once(' ')?;
    let share: f64 = share.parse().ok().filter(|s| (0.0..=1.0).contains(s))?;
    let what = what.trim().trim_end_matches(['.', '…']).trim();
    Some(((share * 1000.0).round() as u64, if what.is_empty() { "Working".into() } else { what.chars().take(80).collect() }))
}

/// "Window in Big Picture" in the settings of an app.
fn whole_screen(choice: &str, game: bool) -> bool { choice == "fill" || (choice != "leave" && game) }

/// Steam Deck Gaming Mode runs apps inside "gamescope".
fn gaming_mode() -> bool {
    std::env::var("XDG_CURRENT_DESKTOP").is_ok_and(|v| v.eq_ignore_ascii_case("gamescope")) || std::env::var_os("GAMESCOPE_WAYLAND_DISPLAY").is_some()
}

/// You want to type in a text box. In Gaming Mode there's normally no keyboard, and on the desktop of a
/// Steam Deck there may be one. So there it only opens if you came with a controller (`pad`).
#[tauri::command]
async fn screen_keyboard(place: [i32; 4], lines: bool, pad: bool) {
    let deck = secrets::has_gaming_mode() || (cfg!(debug_assertions) && std::env::var_os("OPENCLIENT_TEST_CONTROLLER").is_some());
    if gaming_mode() || (pad && deck) { let _ = tokio::task::spawn_blocking(move || layouts::keyboard(place, lines)).await; }
}

#[tauri::command]
async fn backup_now(c: St<'_>) -> R<()> { c.sync(None).await.map(|_| ()) }
#[tauri::command]
async fn backup_scan(c: St<'_>) -> R<()> { c.sync_everything().await.map(|_| ()) }

// ---------------------------------------------------------------- commands: sound, OpenClient itself

#[tauri::command]
fn play_sound(c: St, name: String) { if c.sound_on() { c.sounds.play(&name, &c.custom_sounds.lock().unwrap(), c.volume()); } }

#[tauri::command]
fn set_sound(c: St, on: Option<bool>, volume: Option<u8>, set: Option<String>) -> R<()> {
    if let Some(x) = on { c.db.set_setting("sound_on", if x { "1" } else { "0" })?; }
    if let Some(x) = volume { c.db.set_setting("sound_volume", &x.min(100).to_string())?; }
    if let Some(x) = set { c.db.set_setting("sound_set", &x)?; c.load_sounds(); }
    c.changed();
    Ok(())
}

#[tauri::command]
fn remove_shortcut(c: St, id: String) -> R<()> { c.unpin(&id)?; c.sync_later(None); Ok(()) }

/// Also offer test builds of OpenClient itself.
#[tauri::command]
async fn set_test_builds(c: St<'_>, on: bool) -> R<()> {
    c.db.set_setting("test_builds", if on { "1" } else { "0" })?;
    c.changed();
    c.check_app().await
}

/// Adds OpenClient to your Steam library, or takes it out. The setting only changes if that worked.
#[tauri::command]
fn set_in_steam(c: St, on: bool) -> R<()> {
    steam::apply(on)?;
    // The one in the Start menu starts that entry, so it wouldn't work anymore.
    if !on && startmenu::there() && layouts::my_entry().is_none() { let _ = c.set_start_menu(&["me".into()], false); }
    c.db.set_setting("in_steam", if on { "1" } else { "0" })?;
    c.changed();
    Ok(())
}

/// The see-through window where Steam draws its menu. See overlay.rs.
#[tauri::command]
fn set_discord(c: St, on: bool) -> R<()> {
    c.db.set_setting("discord", if on { "1" } else { "0" })?;
    c.tell_discord();
    c.changed();
    Ok(())
}

// async, because looking through a big Steam library can take a moment, and the window shouldn't freeze.
#[tauri::command]
async fn start_menu(c: St<'_>) -> R<serde_json::Value> { c.start_menu() }

#[tauri::command]
async fn set_start_menu(c: St<'_>, ids: Vec<String>, on: bool) -> R<()> {
    let done = c.set_start_menu(&ids, on);
    let told = c.tell_start11();
    if on { c.find_tiles(false); } // also after an error, because a part can have worked
    done.and(told)
}

/// Looks for new pictures for the tiles.
#[tauri::command]
async fn start_tiles(c: St<'_>) -> R<()> { c.find_tiles(true); Ok(()) }

/// `what`: "pictures" lets Start11 show them, "group" puts everything in a group there.
#[tauri::command]
async fn set_start11(c: St<'_>, what: String, on: bool) -> R<()> { c.set_start11(&what, on) }

/// Start11 only looks at its settings when Windows' desktop starts.
#[tauri::command]
async fn restart_desktop() -> R<()> { start11::restart_desktop() }

#[tauri::command]
fn set_steam_names(c: St, on: bool) -> R<()> {
    c.db.set_setting("steam_names", if on { "1" } else { "0" })?;
    c.changed();
    Ok(())
}

#[tauri::command]
fn set_steam_layer(c: St, on: bool) -> R<()> {
    c.db.set_setting("steam_layer", if on { "1" } else { "0" })?;
    c.changed();
    Ok(())
}

#[tauri::command]
async fn app_check(c: St<'_>) -> R<()> { c.check_app().await }

/// Downloads the new OpenClient, puts it in place and starts it.
#[tauri::command]
async fn app_update(c: St<'_>) -> R<()> {
    let (rel, asset) = c.app_update.lock().unwrap().clone().ok_or("OpenClient is already up to date.")?;
    if updater::kind() == updater::Kind::Deb { return c.open_web(&rel.page) }
    let idle = || if c.busy.lock().unwrap().is_empty() && c.running.lock().unwrap().is_empty() { Ok(()) } else { Err("Close your apps and wait for downloads to finish first.".to_string()) };
    idle()?;
    let want = asset.digest.as_deref().and_then(|d| d.strip_prefix("sha256:")).ok_or("GitHub gives no fingerprint for this file, so it can't be checked.")?.to_string();
    let file = c.data.join("downloads").join(repos::slug(&rel.tag)).join(&asset.name);
    installer::download(&c.http, &asset, &file, &|done, total| { let _ = c.app.emit("progress", json!({ "id": "openclient", "stage": "Downloading", "done": done, "total": total })); }).await?;
    if !installer::sha256_file(&file)?.eq_ignore_ascii_case(&want) {
        let _ = fs::remove_file(&file);
        return Err("The download is damaged or was changed: its SHA-256 doesn't match. Nothing was updated.".into());
    }
    idle()?; // you may have started something while it was downloading
    let _ = c.sync(None).await;
    updater::apply(&file, updater::kind())?;
    c.app.exit(0);
    Ok(())
}

// ---------------------------------------------------------------- start

pub fn run() {
    // Steam started us only to start a game for the OpenClient that's already open. See handoff.rs.
    if let Some(code) = overlay::helper().or_else(handoff::helper) { std::process::exit(code) }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_uri_scheme_protocol("ocmod", |ctx, req| {
            let page = ctx.app_handle().try_state::<Arc<Core>>().and_then(|c| module_page(&c, req.uri().path()));
            tauri::http::Response::builder()
                .status(if page.is_some() { 200 } else { 404 })
                .header("Content-Type", "text/html")
                // No network, no images, no frames: only its own script.
                .header("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; sandbox allow-scripts")
                .body(page.unwrap_or_default().into_bytes())
                .unwrap()
        })
        .setup(|app| {
            let h = app.handle().clone();
            let test_dir = if cfg!(debug_assertions) { std::env::var_os("OPENCLIENT_DATA") } else { None };
            let usual = test_dir.map(PathBuf::from).unwrap_or(app.path().data_dir()?.join("openclient"));
            // Use the whole screen there.
            let by_steam = overlay::by_steam();
            if let Some(w) = app.get_webview_window("main").filter(|_| gaming_mode() || by_steam) {
                let _ = w.set_fullscreen(true);
                if by_steam && !gaming_mode() { overlay::in_front(&w, 20); }
            }
            let data = match home::find(&usual) {
                Ok(d) => { app.manage(Missing(None)); d }
                // Starting empty would look as if everything was lost. Explain it instead.
                Err(gone) => { app.manage(Missing(Some((usual, gone)))); gamepad::start(h, None); return Ok(()) }
            };
            fs::create_dir_all(data.join("artwork"))?;
            app.asset_protocol_scope().allow_directory(data.join("artwork"), true)?;
            let db = Db::open(&data.join("openclient.db"))?;
            home::clean(&usual, &data);
            let device = db.setting("device").unwrap_or_else(sync::new_id);
            db.set_setting("device", &device)?;
            let http = reqwest::Client::builder().user_agent(concat!("OpenClient/", env!("CARGO_PKG_VERSION"))).connect_timeout(Duration::from_secs(15)).build()?;
            let core = Arc::new(Core {
                drive: Arc::new(drive::Drive::new(http.clone(), &data)), http,
                app: h.clone(), db, device,
                sounds: sounds::Sounds::start(), music: Default::default(), custom_sounds: Default::default(), app_update: Default::default(), syncing: Default::default(), sync_step: Mutex::new(json!(false)), quit_after: Default::default(), full: Default::default(), ends: Default::default(), touched: Default::default(), jobs: Default::default(), titles: Default::default(), discord: discord::Discord::start(), friends_see: Default::default(),
                data, usual, keys: Default::default(), module_keys: Default::default(), old: Default::default(), copying: Default::default(), copy_turn: Default::default(), changes: Default::default(), busy: Default::default(), running: Default::default(), starting: Default::default(), waiting: Default::default(), keep_browser: Default::default(), games_open: Default::default(),
                offers: Default::default(), checking: Default::default(), wake: Default::default(),
            });
            // First start: choose where apps go. Later starts: use what's in the settings.
            let mut libs = core.libraries();
            let next_to = if cfg!(debug_assertions) { None } else { library::install_dir() };
            if libs.is_empty() {
                let path = library::default_path(next_to, &core.data);
                fs::create_dir_all(&path)?;
                libs.push(Library { id: library::MAIN.into(), path: path.clone() });
                let old = core.data.join("apps");
                if old.is_dir() && !library::adopt_old(&old, &path) {
                    // They're on another drive. Leave them there, as a second location.
                    libs.push(Library { id: "old".into(), path: old });
                    let moved = |b: &AppBox| path.join(&b.id).exists();
                    for b in core.db.boxes()? { if b.installed.is_some() && !moved(&b) { core.db.edit(&b.id, |b| b.library = Some("old".into()))?; } }
                }
                core.save_libraries(&libs)?;
            } else if !libs[0].path.exists() {
                // You moved the OpenClient folder, and the apps came along.
                if let Some(p) = next_to.map(|d| d.join(library::FOLDER)).filter(|p| p.is_dir()) { libs[0].path = p; core.save_libraries(&libs)?; }
            }
            updater::clean();
            // Installers of OpenClient itself. App downloads are loose files here, and those can still be continued.
            for e in fs::read_dir(core.data.join("downloads")).into_iter().flatten().flatten() { if e.path().is_dir() { let _ = fs::remove_dir_all(e.path()); } }
            core.load_sounds();
            for b in core.db.boxes()? { if b.installed.is_some() { core.dir(&b.id).recover(); } }
            // Apps you already played keep using their old folders until you say otherwise,
            // or it would look as if their saves were gone.
            if core.db.setting("contained_choice").is_none() {
                let used: Vec<_> = core.db.boxes()?.into_iter().filter(|b| b.installed.is_some() && b.last_played.is_some() && b.contained.is_none()).collect();
                for b in &used { core.db.edit(&b.id, |b| b.contained = Some(false))?; }
                core.db.set_setting("contained_choice", if used.is_empty() { "done" } else { "ask" })?;
            }
            // You may have moved OpenClient, or switched to another Steam account.
            // A source build stays out of it, or Steam would start that one from then on.
            if !cfg!(debug_assertions) {
                let c = core.clone();
                std::thread::spawn(move || { if c.in_steam() { let _ = steam::apply(true); } c.refresh_start_menu(); });
            }
            core.join_twins();
            app.manage(core.clone());
            handover::clean(&core);

            if core.steam_layer() { if let Some(w) = app.get_webview_window("main") { overlay::start(&w); } }
            gamepad::start(h, Some(&core.data));

            tauri::async_runtime::spawn(async move {
                for name in [SGDB_KEY, GITHUB_KEY] {
                    let dir = core.data.clone();
                    if let Ok(Some(k)) = tokio::task::spawn_blocking(move || secrets::load(&dir, name)).await { core.keys.lock().unwrap().insert(name, k); }
                }
                for b in core.db.boxes().unwrap_or_default() {
                    for n in b.module.iter().flat_map(|m| m.def.secrets.keys()) {
                        let (dir, key) = (core.data.clone(), Core::secret_id(&b, n));
                        let k = key.clone();
                        if let Ok(Some(v)) = tokio::task::spawn_blocking(move || secrets::load(&dir, &k)).await { core.module_keys.lock().unwrap().insert(key, v); }
                    }
                }
                if core.db.setting("google_account").is_some_and(|a| !a.is_empty()) {
                    let me = core.clone();
                    let _ = tokio::task::spawn_blocking(move || me.drive.load_login()).await;
                }
                core.changed();
                core.free_layout(); // left over from when OpenClient closed before the game did
                let args: Vec<String> = std::env::args().collect();
                if let Some(id) = args.iter().position(|a| a == "--play").and_then(|i| args.get(i + 1)) {
                    if let Err(e) = core.play_now(id).await { let _ = core.app.emit("problem", e); }
                }
                let me = core.clone();
                std::thread::spawn(move || me.look_before_all(false));
                // Saves from your other computers can arrive at any moment, so look every 15 minutes.
                let me = core.clone();
                tauri::async_runtime::spawn(async move { loop {
                    let _ = me.sync(None).await;
                    tokio::time::sleep(Duration::from_secs(15 * 60)).await;
                } });
                loop {
                    if core.auto_check() {
                        let last = core.db.setting("last_check").and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
                        if check_due(now() - last, core.db.setting("last_check_by").as_deref(), &version()) { let _ = core.check(None).await; }
                        // The side repos may have just told us where to look.
                        let me = core.clone();
                        std::thread::spawn(move || me.look_before_all(false));
                        let _ = core.check_app().await;
                        let _ = core.update_many(|b| b.settings.auto_update).await;
                    }
                    let _ = tokio::time::timeout(Duration::from_secs(6 * 3600), core.wake.notified()).await;
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_state, battery, screen_keyboard, edit_box, own_layout, open_layout, steam_has, add_to_steam, set_check_on_start, set_key, preview_repo, search_sites, open_search, open_page, release_notes, open_project, add_repo, remove_repo, pick_module, unpick_module, check_updates,
            install_box, update_all, rollback_box, uninstall_box, launch_box, resume_box, force_close, folders, open_folder, own_add, own_locate, own_look, own_move_in, own_move_out, disc_open, disc_run, disc_close, program_info, program_folder, program_keep, program_save, program_get, choose_file, launch_options,
            art_choose, art_search, art_images, art_set, module_enable, module_rpc, get_ffmpeg, music, run_script,
            pasted::paste_link, pasted::paste_file, pasted::stop_waiting, set_develop, before_look, before_scan, before_later, before_rules, before_move, before_settings, before_redo, before_reset, missing_home, missing_home_solve, move_home, library_add, library_default, library_remove, move_box, cloud_folders, cloud_apps, cloud_page, cloud_install, contained_choice, backup_items, backup_choose, backup_limit, backup_inspect, cloud_want, cloud_game, cloud_games_folder, backup_set, backup_scan, backup_now, backup_forget_lost, backup_keys, modules_like_elsewhere, google_sign_in, google_cancel, google_sign_out,
            play_sound, set_sound, remove_shortcut, collection_add, collection_place, collection_change, collection_cover, collection_remove, set_test_builds, set_in_steam, set_steam_layer, start_menu, set_start_menu, start_tiles, set_start11, restart_desktop, set_steam_names, set_discord, set_links, open_link, trust_box, module_delete, set_module_key, agree_own_games, app_check, app_update
        ])
        .build(tauri::generate_context!())
        .expect("OpenClient couldn't start")
        .run(|_, e| if let tauri::RunEvent::Exit = e { handover::stop_all(); });
}

#[cfg(test)]
mod tests {
    use super::{check_due, short, suggested};


    #[test]
    fn knows_when_a_game_is_there() {
        use super::{is_up, Duration};
        let s = Duration::from_secs;
        assert!(!is_up(Some(false), s(30)) && is_up(Some(true), s(1)), "Windows: as soon as there's a window");
        assert!(is_up(Some(false), s(60)), "but never longer than a minute");
        assert!(!is_up(None, s(2)) && is_up(None, s(5)), "elsewhere: when it stays open");
    }

    #[test]
    fn fills_the_screen_in_big_picture() {
        use super::{whole_screen, with_fullscreen};
        assert!(whole_screen("", true) && !whole_screen("", false) && whole_screen("fill", false) && !whole_screen("leave", true));
        let (x, extra) = (|a: &[&str]| a.iter().map(|a| a.to_string()).collect::<Vec<_>>(), ["-e".to_string(), "a.iso".into()]);
        assert_eq!(with_fullscreen(&super::model::DataDef { fullscreen: x(&["-f"]), ..Default::default() }, &extra), x(&["-f", "-e", "a.iso"]));
        assert_eq!(with_fullscreen(&super::model::DataDef { fullscreen: x(&["-f"]), args_last: true, ..Default::default() }, &extra), x(&["-e", "a.iso", "-f"]));
    }

    #[test]
    fn reads_how_far_a_job_is() {
        assert_eq!(super::how_far("progress 0.25 Building game code...").unwrap(), (250, "Building game code".to_string()));
        assert_eq!(super::how_far("progress 1 Ready").unwrap().0, 1000);
        for no in ["progress 1.5 x", "progress NaN x", "progress soon x", "in progress 0.5 x", "progress 0.5", ""] { assert!(super::how_far(no).is_none(), "{no}"); }
    }

    #[test]
    fn a_new_openclient_reads_the_side_repos_again() {
        assert!(!check_due(60, Some("v0.4.0-test.38"), "v0.4.0-test.38"), "restarting often doesn't check again");
        assert!(check_due(60, Some("v0.4.0-test.37"), "v0.4.0-test.38"), "just updated");
        assert!(check_due(60, None, "v0.4.0-test.38"), "coming from a version that didn't write this down");
        assert!(check_due(31 * 60, Some("v0.4.0-test.38"), "v0.4.0-test.38"));
    }

    #[test]
    fn a_list_of_apps_from_a_side_repo() {
        let m = serde_json::from_str(r#"{ "schema_version": 1, "name": "x", "entries": [], "apps": [{ "repo": "https://github.com/me/My-Game" }, { "repo": "not a repo" }, { "repo": "https://codeberg.org/c/d@v2" }, { "repo": "a/b@v1", "name": "B", "author": "Bee", "summary": "Buzz", "platforms": ["beos"] }] }"#).unwrap();
        let l = suggested(&m);
        assert_eq!(l.iter().map(|a| (a.repo.as_str(), a.name.as_str(), a.author.as_str(), a.here)).collect::<Vec<_>>(), [("me/My-Game", "My-Game", "me", true), ("https://codeberg.org/c/d@v2", "d", "c", true), ("a/b@v1", "B", "Bee", false)]);
    }

    #[test]
    fn a_very_long_changelog_stops_after_a_whole_line() {
        use super::cut;
        assert_eq!(cut("- one\n- two".into(), 100), "- one\n- two");
        assert_eq!(cut("- one\n- two".into(), 8), "- one");
        assert_eq!(cut("éé".into(), 3), "é");
    }

    #[test]
    fn one_line_for_the_module_browser() {
        assert_eq!(short("GameCube  and\nWii emulator", 60), "GameCube and Wii emulator");
        let long = short("Minecraft with mods. Make instances, choose versions and loaders, and manage mods", 60);
        assert_eq!(long, "Minecraft with mods. Make instances, choose versions and…");
        assert!(long.chars().count() <= 60);
        assert_eq!(short(&"x".repeat(80), 60).chars().count(), 60);
    }
}
