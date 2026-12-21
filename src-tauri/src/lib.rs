//! The heart of the backend. Every function marked `#[tauri::command]` can be called from
//! the React side with `invoke("name", { ... })`. They return `Result`: Ok = data, Err = message for the user.

mod db;
mod gamepad;
mod installer;
mod model;
mod repos;
mod rpc;
mod runner;
mod secrets;
mod steamgriddb;

use db::Db;
use installer::BoxDir;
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

struct Core {
    app: AppHandle,
    db: Db,
    http: reqwest::Client,
    data: PathBuf,
    keys: Mutex<HashMap<&'static str, String>>,
    /// Boxes that are being installed, updated or removed right now.
    busy: Mutex<HashSet<String>>,
    running: Mutex<HashSet<String>>,
    offers: Mutex<HashMap<String, Offer>>,
    checking: tokio::sync::Mutex<()>,
    /// Wakes the background check early when its setting changes.
    wake: tokio::sync::Notify,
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

    fn auto_check(&self) -> bool { self.db.setting("check_on_start").as_deref() != Some("0") }
    fn dir(&self, id: &str) -> BoxDir { BoxDir(self.data.join("apps").join(id)) }
    fn art_dir(&self, id: &str) -> PathBuf { self.data.join("artwork").join(id) }
    fn key(&self, k: &str) -> Option<String> { self.keys.lock().unwrap().get(k).cloned() }
    fn github(&self) -> GitHub<'_> { GitHub { http: &self.http, token: self.key(GITHUB_KEY) } }

    fn claim(&self, id: &str) -> R<Busy<'_>> {
        if self.running.lock().unwrap().contains(id) { return Err("Close the app first, it's still running.".into()) }
        if !self.busy.lock().unwrap().insert(id.into()) { return Err("OpenClient is already working on this one.".into()) }
        self.changed();
        Ok(Busy(self, id.into()))
    }

    /// Adds the boxes of a manifest, or updates them while keeping everything the user set.
    async fn sync_manifest(&self, r: &RepoRef, m: &Manifest) -> R<()> {
        let rid = r.id();
        let old = self.db.boxes()?;
        let mut keep = HashSet::new();
        for e in &m.entries {
            if !e.platforms.is_empty() && !e.platforms.iter().any(|p| p == OS) { continue }
            let id = format!("{rid}--{}", repos::slug(&e.id));
            keep.insert(id.clone());
            let module = match &e.module {
                None => None,
                Some(def) => {
                    let code = self.github().file(r, &def.entry).await?.ok_or_else(|| format!("{} is missing from the repo.", def.entry))?;
                    Some((def.clone(), installer::sha256(code.as_bytes()), code))
                }
            };
            let apply = |b: &mut AppBox| {
                b.kind = e.kind.clone();
                b.name = e.name.clone();
                b.description = e.description.clone();
                let source = e.source.as_ref().and_then(|s| RepoRef::parse(&s.repo).ok());
                b.source = source.as_ref().map(RepoRef::full);
                b.pinned_tag = source.and_then(|s| s.git_ref);
                b.asset_match = e.source.as_ref().and_then(|s| s.asset_match.get(&platform_key()).or(s.asset_match.get(OS)).cloned());
                b.sgdb_name = e.steamgriddb.game_name.clone().unwrap_or(e.name.clone());
                if b.sgdb_id.is_none() { b.sgdb_id = e.steamgriddb.steamgriddb_id; }
                b.module = module.map(|(def, code_sha256, code)| {
                    let was = b.module.take().unwrap_or_default();
                    // New code or new permissions? Then the old approval no longer counts.
                    let enabled = was.enabled && was.code_sha256 == code_sha256 && was.def == def;
                    Module { def, code, code_sha256, enabled, settings: if was.settings.is_null() { json!({}) } else { was.settings } }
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
        for b in old.iter().filter(|b| b.repo_id == rid && !keep.contains(&b.id) && b.installed.is_none()) {
            self.db.delete_box(&b.id)?;
        }
        Ok(())
    }

    async fn refresh_repo(&self, repo: &Repo) -> R<()> {
        if repo.mode != "manifest" { return Ok(()) }
        let r = RepoRef { owner: repo.owner.clone(), name: repo.name.clone(), git_ref: repo.git_ref.clone() };
        let m = self.github().manifest(&r).await?.ok_or("openclient-repo.json is gone from this repo.")?;
        self.sync_manifest(&r, &m).await
    }

    /// Asks GitHub for the newest release of every box. Returns one message per problem.
    async fn check(&self, only_repo: Option<&str>) -> R<Vec<String>> {
        let _one_at_a_time = self.checking.lock().await;
        let mut problems = vec![];
        for mut repo in self.db.repos()?.into_iter().filter(|r| only_repo.is_none_or(|o| o == r.id)) {
            let mut error = self.refresh_repo(&repo).await.err();
            for b in self.db.boxes()?.into_iter().filter(|b| b.repo_id == repo.id) {
                let Some(src) = &b.source else { continue };
                match self.github().release(src, b.pinned_tag.as_deref()).await {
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
        if only_repo.is_none() { self.db.set_setting("last_check", &now().to_string())?; }
        self.changed();
        Ok(problems)
    }

    async fn install(&self, id: &str) -> R<()> {
        let _busy = self.claim(id)?;
        let b = self.db.get(id)?;
        let src = b.source.clone().ok_or("There is nothing to install for this box.")?;
        let rel = self.github().release(&src, b.pinned_tag.as_deref()).await?.ok_or("This project hasn't published a release yet.")?;
        let asset = repos::choose(&rel.assets, b.asset_match.as_deref()).cloned()
            .ok_or("This release has no download that fits this computer. You can pick a file in Settings.")?;
        self.log(id, format!("Release {}: {}", rel.tag, asset.name));

        let hash = match asset.digest.as_deref().and_then(|d| d.strip_prefix("sha256:")) {
            Some(h) => Some(h.to_string()),
            None => self.checksum_file(&rel, &asset.name).await,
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
        let inst = Installed { version: rel.tag.clone(), asset: asset.name, sha256, verified, executable };
        self.log(id, format!("SHA-256 {} ({})", inst.sha256, if inst.verified { "matches the published hash" } else { "the project didn't publish a hash to compare with" }));
        self.log(id, format!("Installed {}", inst.version));
        self.db.edit(id, |b| {
            b.previous = b.installed.replace(inst);
            b.skipped = None;
            b.latest = Some(rel);
            b.checked_at = Some(now());
        })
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
            if let Err(e) = self.install(&b.id).await { problems.push(format!("{}: {e}", b.name)); }
        }
        Ok(problems)
    }

    /// explicit SteamGridDB id -> search by name -> nothing (the UI then draws its own card).
    async fn auto_art(&self, id: &str) -> R<()> {
        let key = self.key(SGDB_KEY).ok_or(steamgriddb::NO_KEY)?;
        let b = self.db.get(id)?;
        let game = match b.sgdb_id {
            Some(g) => g,
            None => {
                let hits = steamgriddb::search(&self.http, &key, &b.sgdb_name).await?;
                hits.first().ok_or_else(|| format!("SteamGridDB has nothing for \"{}\".", b.sgdb_name))?.id
            }
        };
        let mut found = vec![];
        for kind in steamgriddb::KINDS {
            // One missing or odd image shouldn't stop the others.
            let Some(img) = steamgriddb::images(&self.http, &key, game, kind).await?.into_iter().next() else { continue };
            if let Ok(p) = steamgriddb::fetch(&self.http, &img.url).await.and_then(|x| steamgriddb::store(&self.art_dir(id), kind, &x)) {
                found.push((kind.to_string(), p.to_string_lossy().into_owned()));
            }
        }
        self.db.edit(id, |b| { b.sgdb_id = Some(game); b.artwork.extend(found); })?;
        self.changed();
        Ok(())
    }

    /// Starts the app and watches it in the background until it closes.
    fn launch(self: &Arc<Self>, id: &str, extra: &[String]) -> R<()> {
        if self.busy.lock().unwrap().contains(id) { return Err("Wait until the update is finished.".into()) }
        if !self.running.lock().unwrap().insert(id.into()) { return Err("It's already running.".into()) }
        let started = self.db.get(id).and_then(|b| runner::launch(&b, &self.dir(id).current(), extra).map(|c| (b, c)));
        let (b, mut child) = started.inspect_err(|_| { self.running.lock().unwrap().remove(id); })?;
        self.db.edit(id, |b| b.last_played = Some(now()))?;
        self.changed();
        self.log(id, format!("Started {}", b.name));

        for out in [child.stdout.take().map(|x| Box::new(x) as Box<dyn std::io::Read + Send>), child.stderr.take().map(|x| Box::new(x) as _)].into_iter().flatten() {
            let (me, id) = (self.clone(), id.to_string());
            std::thread::spawn(move || for line in BufReader::new(out).split(b'\n').map_while(Result::ok) {
                me.log(&id, String::from_utf8_lossy(&line).chars().take(500).collect::<String>());
            });
        }
        let (me, id, t) = (self.clone(), id.to_string(), Instant::now());
        std::thread::spawn(move || {
            let ok = child.wait().is_ok_and(|s| s.success());
            me.running.lock().unwrap().remove(&id);
            let secs = t.elapsed().as_secs();
            me.log(&id, format!("Closed after {secs} s{}", if ok { "" } else { " with an error" }));
            let _ = me.app.emit("ended", json!({ "id": id, "name": b.name, "failed": !ok && secs < 20, "canRollback": b.can_go_back() }));
            me.changed();
        });
        Ok(())
    }
}

// ---------------------------------------------------------------- commands: state

/// The files of a release that OpenClient can unpack, for the UI to choose from.
fn installable(r: &Release) -> Vec<Value> {
    r.assets.iter().filter(|a| repos::supported(&a.name)).map(|a| json!({ "name": a.name, "size": a.size })).collect()
}

#[tauri::command]
fn get_state(c: St) -> R<Value> {
    let (busy, running) = (c.busy.lock().unwrap().clone(), c.running.lock().unwrap().clone());
    let boxes: R<Vec<Value>> = c.db.boxes()?.into_iter().map(|b| {
        let mut v = serde_json::to_value(&b).map_err(|e| e.to_string())?;
        let file = b.latest.as_ref().and_then(|l| repos::choose(&l.assets, b.asset_match.as_deref())).map(|a| a.name.clone());
        v["files"] = json!(b.latest.as_ref().map(installable).unwrap_or_default());
        v["has_update"] = json!(repos::has_update(&b));
        v["file"] = json!(file);
        v["busy"] = json!(busy.contains(&b.id));
        v["running"] = json!(running.contains(&b.id));
        if let Some(m) = &b.module {
            v["module"].as_object_mut().unwrap().remove("code");
            v["module"]["explained"] = json!(rpc::explain(&m.def, &c.dir(&b.id).current()));
        }
        Ok(v)
    }).collect();
    Ok(json!({
        "boxes": boxes?, "repos": c.db.repos()?, "os": OS,
        "keys": { "sgdb": c.key(SGDB_KEY).is_some(), "github": c.key(GITHUB_KEY).is_some() },
        "checkOnStart": c.auto_check(),
        "lastCheck": c.db.setting("last_check").and_then(|s| s.parse::<i64>().ok()),
    }))
}

#[derive(Deserialize)]
struct Patch {
    settings: Option<BoxSettings>,
    appearance: Option<Appearance>,
    favorite: Option<bool>,
    module_settings: Option<Value>,
}

#[tauri::command]
fn edit_box(c: St, id: String, patch: Patch) -> R<()> {
    if let Some(s) = &patch.settings {
        shell_words::split(&s.args).map_err(|_| "The launch arguments have an unclosed quote.")?;
        if s.env.keys().any(|k| k.is_empty() || k.contains(['=', '\0'])) { return Err("Environment variables look like NAME=value.".into()) }
    }
    c.db.edit(&id, |b| {
        if let Some(x) = patch.settings { b.settings = x }
        if let Some(x) = patch.appearance { b.appearance = x }
        if let Some(x) = patch.favorite { b.favorite = x }
        if let (Some(x), Some(m)) = (patch.module_settings, &mut b.module) { m.settings = x }
    })?;
    c.changed();
    Ok(())
}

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
        let entries: Vec<Value> = m.entries.iter().map(|e| json!({
            "name": e.name, "kind": e.kind, "description": e.description,
            "here": e.platforms.is_empty() || e.platforms.iter().any(|p| p == OS),
        })).collect();
        return Ok(json!({ "mode": "manifest", "title": m.name, "entries": entries }));
    }
    let rel = c.github().release(&r.full(), r.git_ref.as_deref()).await?.ok_or_else(|| match &r.git_ref {
        Some(t) => format!("{} has no release called \"{t}\".", r.full()),
        None => format!("{} has no releases. OpenClient installs release downloads, it doesn't build source code.", r.full()),
    })?;
    let suggested = repos::suggest(&rel.assets).map(|a| a.name.clone());
    let assets = installable(&rel);
    if assets.is_empty() { return Err(format!("Release {} has no file OpenClient can unpack (zip, tar.gz, tar.xz, AppImage or portable exe).", rel.tag)) }
    Ok(json!({ "mode": "bare", "title": r.name, "tag": rel.tag, "assets": assets, "suggested": suggested }))
}

#[tauri::command]
async fn add_repo(c: St<'_>, input: String, asset: Option<String>) -> R<()> {
    let r = c.new_repo(&input)?;
    let mut repo = Repo { id: r.id(), owner: r.owner.clone(), name: r.name.clone(), git_ref: r.git_ref.clone(), mode: "bare".into(), title: r.name.clone(), error: None };

    if let Some(m) = c.github().manifest(&r).await? {
        repo.mode = "manifest".into();
        repo.title = m.name.clone();
        c.db.save_repo(&repo)?;
        if let Err(e) = c.sync_manifest(&r, &m).await {
            c.db.delete_repo(&repo.id)?;
            return Err(e);
        }
        c.check(Some(&repo.id)).await?;
    } else {
        let rel = c.github().release(&r.full(), r.git_ref.as_deref()).await?.ok_or("This project hasn't published a release yet.")?;
        c.db.save_repo(&repo)?;
        c.db.insert_box(&AppBox {
            id: repo.id.clone(), repo_id: repo.id.clone(), kind: "app".into(), name: r.name.clone(),
            source: Some(r.full()), pinned_tag: r.git_ref.clone(),
            asset_match: asset.map(|a| repos::pattern_for(&a, &rel.tag)),
            sgdb_name: r.name.replace(['-', '_'], " "),
            latest: Some(rel), checked_at: Some(now()), added_at: now(),
            ..Default::default()
        })?;
    }
    c.changed();
    let c = c.inner().clone();
    tauri::async_runtime::spawn(async move {
        for b in c.db.boxes().unwrap_or_default().iter().filter(|b| b.repo_id == repo.id) { let _ = c.auto_art(&b.id).await; }
    });
    Ok(())
}

#[tauri::command]
async fn remove_repo(c: St<'_>, id: String) -> R<()> {
    let boxes: Vec<_> = c.db.boxes()?.into_iter().filter(|b| b.repo_id == id).collect();
    let _busy = boxes.iter().map(|b| c.claim(&b.id)).collect::<R<Vec<_>>>()?;
    for b in &boxes { delete_dirs(&[c.dir(&b.id).0, c.art_dir(&b.id)])?; }
    c.db.delete_repo(&id)
}

fn delete_dirs(dirs: &[PathBuf]) -> R<()> {
    for d in dirs { if d.exists() { fs::remove_dir_all(d).map_err(|e| format!("Can't delete {}: {e}", d.display()))?; } }
    Ok(())
}

#[tauri::command]
async fn check_updates(c: St<'_>, repo: Option<String>) -> R<Vec<String>> { c.check(repo.as_deref()).await }

// ---------------------------------------------------------------- commands: apps

#[tauri::command]
async fn install_box(c: St<'_>, id: String) -> R<()> { c.install(&id).await }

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
async fn uninstall_box(c: St<'_>, id: String) -> R<()> {
    let _busy = c.claim(&id)?;
    delete_dirs(&[c.dir(&id).0])?;
    c.db.edit(&id, |b| { b.installed = None; b.previous = None; b.trusted = false; b.settings.executable = None; })
}

/// Returns false when the user still has to confirm that they trust this app.
#[tauri::command]
async fn launch_box(c: St<'_>, id: String, confirmed: bool) -> R<bool> {
    if !c.db.get(&id)?.trusted {
        if !confirmed { return Ok(false) }
        c.db.edit(&id, |b| b.trusted = true)?;
    }
    c.launch(&id, &[])?;
    Ok(true)
}

/// Remembers which release file to use, now and for future versions.
#[tauri::command]
fn choose_file(c: St, id: String, asset: String) -> R<()> {
    c.db.edit(&id, |b| if let Some(l) = &b.latest { b.asset_match = Some(repos::pattern_for(&asset, &l.tag)) })?;
    c.changed();
    Ok(())
}

#[tauri::command]
async fn launch_options(c: St<'_>, id: String) -> R<Value> {
    Ok(json!({ "executables": c.executables(&c.db.get(&id)?), "runners": runner::runners() }))
}

// ---------------------------------------------------------------- commands: artwork

#[tauri::command]
async fn art_auto(c: St<'_>, id: String) -> R<()> { c.auto_art(&id).await }

#[tauri::command]
async fn art_search(c: St<'_>, name: String) -> R<Vec<steamgriddb::Game>> {
    steamgriddb::search(&c.http, &c.key(SGDB_KEY).ok_or(steamgriddb::NO_KEY)?, &name).await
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
    let bytes = match (url, path) {
        (Some(u), _) => Some(steamgriddb::fetch(&c.http, &u).await?),
        (_, Some(p)) => Some(fs::read(p).map_err(|e| format!("Can't open that image: {e}"))?),
        _ => None,
    };
    let saved = match bytes {
        Some(b) => Some(steamgriddb::store(&c.art_dir(&id), &kind, &b)?.to_string_lossy().into_owned()),
        None => { steamgriddb::clear(&c.art_dir(&id), &kind); None }
    };
    c.db.edit(&id, |b| {
        match saved { Some(p) => { b.artwork.insert(kind, p); } None => { b.artwork.remove(&kind); } }
        if game.is_some() { b.sgdb_id = game }
    })?;
    c.changed();
    Ok(())
}

// ---------------------------------------------------------------- commands: modules

/// `sha256` is the code the user saw on the approval screen. If it changed since, ask again.
#[tauri::command]
fn module_enable(c: St, id: String, on: bool, sha256: String) -> R<()> {
    c.db.edit(&id, |b| match &mut b.module {
        Some(m) if !on || m.code_sha256 == sha256 => { m.enabled = on; Ok(()) }
        _ => Err("The module changed in the meantime. Look at it again first.".to_string()),
    })??;
    c.changed();
    Ok(())
}

#[tauri::command]
async fn module_rpc(c: St<'_>, id: String, method: String, params: Value) -> R<Value> {
    let b = c.db.get(&id)?;
    let m = b.module.as_ref().ok_or("This box has no module.")?;
    match rpc::handle(m, &c.dir(&id).current(), &method, &params)? {
        rpc::Reply::Value(v) => Ok(v),
        rpc::Reply::Spawn(args) => {
            if !b.trusted { return Err("Launch the app yourself once first.".into()) }
            c.launch(&id, &args).map(|_| json!(true))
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

// ---------------------------------------------------------------- start

pub fn run() {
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
            let data = test_dir.map(PathBuf::from).unwrap_or(app.path().data_dir()?.join("openclient"));
            fs::create_dir_all(data.join("artwork"))?;
            app.asset_protocol_scope().allow_directory(data.join("artwork"), true)?;
            let core = Arc::new(Core {
                app: h.clone(),
                db: Db::open(&data.join("openclient.db"))?,
                http: reqwest::Client::builder().user_agent(concat!("OpenClient/", env!("CARGO_PKG_VERSION")))
                    .connect_timeout(Duration::from_secs(15)).build()?,
                data, keys: Default::default(), busy: Default::default(), running: Default::default(),
                offers: Default::default(), checking: Default::default(), wake: Default::default(),
            });
            for b in core.db.boxes()? { if b.installed.is_some() { core.dir(&b.id).recover(); } }
            app.manage(core.clone());

            // Steam Deck Gaming Mode runs apps inside "gamescope": use the whole screen there.
            if std::env::var("XDG_CURRENT_DESKTOP").is_ok_and(|v| v.eq_ignore_ascii_case("gamescope")) || std::env::var_os("GAMESCOPE_WAYLAND_DISPLAY").is_some() {
                if let Some(w) = app.get_webview_window("main") { let _ = w.set_fullscreen(true); }
            }
            gamepad::start(h);

            tauri::async_runtime::spawn(async move {
                for name in [SGDB_KEY, GITHUB_KEY] {
                    let dir = core.data.clone();
                    if let Ok(Some(k)) = tokio::task::spawn_blocking(move || secrets::load(&dir, name)).await { core.keys.lock().unwrap().insert(name, k); }
                }
                core.changed();
                loop {
                    if core.auto_check() {
                        // Restarting often shouldn't eat up GitHub's hourly limit.
                        let last = core.db.setting("last_check").and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
                        if now() - last > 30 * 60 { let _ = core.check(None).await; }
                        let _ = core.update_many(|b| b.settings.auto_update).await;
                    }
                    let _ = tokio::time::timeout(Duration::from_secs(6 * 3600), core.wake.notified()).await;
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_state, edit_box, set_check_on_start, set_key, preview_repo, add_repo, remove_repo, check_updates,
            install_box, update_all, rollback_box, uninstall_box, launch_box, choose_file, launch_options,
            art_auto, art_search, art_images, art_set, module_enable, module_rpc, run_script
        ])
        .run(tauri::generate_context!())
        .expect("OpenClient couldn't start");
}
