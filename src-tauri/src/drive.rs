//! The backup in your own Google Drive, without Google's app. That app doesn't exist for Linux, so not on a Steam Deck.
//!
//! sync.rs keeps working with a folder: <data>/google-drive/OpenClient Backup. This file keeps that folder and your
//! Drive the same. `pull` looks what's in your Drive and gets the lists of your computers. `push` sends what's new.
//! Saves themselves are downloaded when they're needed, and removed from that folder once they're safely in your Drive.
//!
//! OpenClient asks for one permission: "drive.file". With it Google only shows us files that OpenClient made itself.
//! There's no server of ours in between: this computer talks to Google directly.
//!
//! In your Drive:   OpenClient Cloud Backup / devices, files, games

use crate::{installer, modnet, repos::net, secrets};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{header, Method, RequestBuilder, Response, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::{Read, Seek, SeekFrom, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    sync::{atomic::{AtomicU64, Ordering}, Arc, Mutex},
    time::{Duration, Instant},
};

type R<T> = Result<T, String>;

/// What the backup setting says instead of a folder.
pub const PLACE: &str = "gdrive:";
const SECRET: &str = "OPENCLIENT_GOOGLE_LOGIN";
const SCOPE: &str = "https://www.googleapis.com/auth/drive.file";
const FOLDER: &str = "OpenClient Cloud Backup";
const API: &str = "https://www.googleapis.com/drive/v3";
const UPLOAD: &str = "https://www.googleapis.com/upload/drive/v3/files";
const TOKEN: &str = "https://oauth2.googleapis.com/token";
const FIELDS: &str = "id,size,modifiedTime,sha256Checksum";
/// Larger files go up in pieces, so a bad connection doesn't mean starting over.
const SMALL: u64 = 4 << 20;
const PIECE: u64 = 8 << 20;
const AT_ONCE: usize = 6;
/// Part of the error for a file that isn't what Google said it would be.
const DAMAGED: &str = "arrived damaged";

/// OpenClient's own ID at Google. It isn't in the source code, because Google doesn't allow that for open-source projects.
/// The official builds get it from a GitHub secret. If you build OpenClient yourself, set these two for `npm run tauri build`.
pub fn app_id() -> Option<(String, String)> {
    let get = |built: Option<&str>, name: &str| built.map(str::to_string).or_else(|| if cfg!(debug_assertions) { std::env::var(name).ok() } else { None }).filter(|s| !s.trim().is_empty()).map(|s| s.trim().to_string());
    Some((get(option_env!("OPENCLIENT_GOOGLE_ID"), "OPENCLIENT_GOOGLE_ID")?, get(option_env!("OPENCLIENT_GOOGLE_SECRET"), "OPENCLIENT_GOOGLE_SECRET")?))
}

/// One file in your Drive.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Entry { pub id: String, pub size: u64, pub sha: String, pub time: i64 }

/// What's in your Drive. Paths look like "files/<fingerprint>", "devices/<computer>.json" and "games/<app>/<game>".
/// Two computers can make the same file at the same moment, so a path can have more than one.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Index { folders: BTreeMap<String, String>, files: BTreeMap<String, Vec<Entry>> }

impl Index {
    pub fn get(&self, path: &str) -> Option<&Entry> { self.files.get(path)?.iter().max_by_key(|e| e.time) }
    pub fn list(&self) -> impl Iterator<Item = (&String, &Entry)> { self.files.iter().filter_map(|(p, v)| Some((p, v.last()?))) }
}

struct Pass { key: String, until: Instant }

pub struct Drive {
    http: reqwest::Client,
    data: PathBuf,
    /// The proof that you signed in. None = not signed in.
    login: Mutex<Option<String>>,
    /// Google swaps that proof for a key that works for an hour.
    pass: tokio::sync::Mutex<Option<Pass>>,
    index: Mutex<Index>,
    /// Added while `pull` was busy looking, so it can't have seen these.
    fresh: Mutex<Vec<(String, Entry)>>,
    making_folder: tokio::sync::Mutex<()>,
    unused: Mutex<Vec<String>>,
    /// Goes up when you sign in again or cancel, so an older attempt stops waiting.
    attempt: AtomicU64,
}

fn read_index(files: &[Value]) -> Index {
    let mut x = Index::default();
    let kind = |f: &Value| f["appProperties"]["openclient"].as_str().map(str::to_string);
    let mut names: BTreeMap<&str, String> = BTreeMap::new();
    for f in files {
        let (Some(id), Some(k)) = (f["id"].as_str(), kind(f)) else { continue };
        names.insert(id, k.clone());
        // Two computers may both have made one. All of them count, and new files go in the first by name.
        x.folders.entry(k).and_modify(|e| if id < e.as_str() { *e = id.into() }).or_insert(id.into());
    }
    for f in files {
        let Some(folder) = f["parents"].as_array().into_iter().flatten().filter_map(|p| names.get(p.as_str()?)).next() else { continue };
        let (Some(name), Some(e)) = (f["name"].as_str(), entry(f)) else { continue };
        if folder == "root" || kind(f).is_some() { continue }
        x.files.entry(format!("{folder}/{name}")).or_default().push(e);
    }
    x
}

fn entry(f: &Value) -> Option<Entry> {
    Some(Entry { id: f["id"].as_str()?.into(), size: f["size"].as_str().and_then(|s| s.parse().ok()).unwrap_or(0), sha: f["sha256Checksum"].as_str().unwrap_or("").into(), time: seconds(f["modifiedTime"].as_str().unwrap_or("")) })
}

/// "2026-12-23T10:20:30.123Z" -> seconds since 1970. Google always gives the time in UTC.
fn seconds(t: &str) -> i64 {
    let n: Vec<i64> = t.split(|c: char| !c.is_ascii_digit()).take(6).filter_map(|s| s.parse().ok()).collect();
    let [y, m, d, h, min, s] = n[..] else { return 0 };
    // Counting years from March puts the leap day at the end, which keeps this short.
    let (y, m) = if m > 2 { (y, m - 3) } else { (y - 1, m + 9) };
    let days = 365 * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + d - 1 - 719468;
    days * 86400 + h * 3600 + min * 60 + s
}

fn random() -> R<String> {
    let mut b = [0; 32];
    getrandom::fill(&mut b).map_err(|e| format!("Can't make a random number: {e}"))?;
    Ok(URL_SAFE_NO_PAD.encode(b))
}

fn is_sha(s: &str) -> bool { s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()) }

/// What went wrong, in words that help.
fn explain(status: StatusCode, body: &str) -> String {
    let v: Value = serde_json::from_str(body).unwrap_or_default();
    let why = v["error"]["errors"][0]["reason"].as_str().or(v["error"].as_str()).unwrap_or("");
    match why {
        "storageQuotaExceeded" | "quotaExceeded" => "Your Google Drive is full. Free up some space there, and OpenClient goes on by itself.".into(),
        "accessNotConfigured" => "The Google Drive API isn't switched on for this OpenClient's app ID.".into(),
        "insufficientPermissions" | "insufficientFilePermissions" => "OpenClient may not use your Google Drive. Allow it on Google's page. Please sign in again.".into(),
        "invalid_grant" => "Google signed you out. Your backup is still there. Please sign in again.".into(),
        _ => format!("Google Drive says: {} ({})", v["error"]["message"].as_str().or(v["error_description"].as_str()).unwrap_or(if why.is_empty() { "something went wrong" } else { why }), status.as_u16()),
    }
}

fn busy(status: StatusCode, body: &str) -> bool {
    status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS || (status == StatusCode::FORBIDDEN && (body.contains("ateLimitExceeded")))
}

async fn wait(attempt: u32) { tokio::time::sleep(Duration::from_millis(if cfg!(debug_assertions) { 50 } else { 800 } << attempt)).await }

fn url(s: &str) -> R<String> { Ok(modnet::route(&Url::parse(s).map_err(|e| e.to_string())?)) }

impl Drive {
    pub fn new(http: reqwest::Client, data: &Path) -> Self {
        let index = fs::read_to_string(data.join("google-drive/index.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        Self { http, data: data.into(), login: Default::default(), pass: Default::default(), index: Mutex::new(index), fresh: Default::default(), making_folder: Default::default(), unused: Default::default(), attempt: Default::default() }
    }

    /// The folder on this computer that looks like a backup folder to the rest of OpenClient.
    pub fn local(&self) -> PathBuf { self.data.join("google-drive") }
    fn inside(&self, path: &str) -> PathBuf { self.local().join(crate::sync::FOLDER).join(path) }
    pub fn load_login(&self) { if let Some(l) = secrets::load(&self.data, SECRET) { *self.login.lock().unwrap() = Some(l) } }
    pub fn index(&self) -> Index { self.index.lock().unwrap().clone() }
    pub fn has(&self, sha: &str, size: u64) -> bool { self.index.lock().unwrap().files.get(&format!("files/{sha}")).is_some_and(|v| v.iter().any(|e| e.size == size)) }

    fn remember(&self) { let _ = fs::create_dir_all(self.local()).and_then(|_| fs::write(self.local().join("index.json"), serde_json::to_vec(&*self.index.lock().unwrap()).unwrap_or_default())); }
    pub fn forget_local(&self) {
        *self.index.lock().unwrap() = Index::default();
        let _ = fs::remove_dir_all(self.local());
    }

    // ------------------------------------------------------------ signing in

    pub fn cancel(&self) { self.attempt.fetch_add(1, Ordering::SeqCst); }

    /// Opens Google's page in your browser and waits for you. The password goes to Google, never through OpenClient.
    /// Returns your e-mail address, so you can see which account it is.
    pub async fn sign_in(self: &Arc<Self>, open: impl FnOnce(&str) -> R<()>) -> R<String> {
        let (id, secret) = app_id().ok_or("This build of OpenClient has no Google app ID.")?;
        self.cancel();
        let turn = self.attempt.load(Ordering::SeqCst);
        // Google sends the browser back to this address. It only exists on this computer, and only while we wait.
        let door = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("Can't wait for Google's answer: {e}"))?;
        let back = format!("http://127.0.0.1:{}", door.local_addr().map_err(|e| e.to_string())?.port());
        // PKCE: we send Google the fingerprint of a random word first, and the word itself later.
        // So whoever steals the answer on its way back can't do anything with it.
        let (word, state) = (random()?, random()?);
        let print = URL_SAFE_NO_PAD.encode(<sha2::Sha256 as sha2::Digest>::digest(word.as_bytes()));
        let page = Url::parse_with_params("https://accounts.google.com/o/oauth2/v2/auth", [
            ("client_id", id.as_str()), ("redirect_uri", &back), ("response_type", "code"), ("scope", SCOPE), ("state", &state),
            ("code_challenge", &print), ("code_challenge_method", "S256"), ("access_type", "offline"), ("prompt", "consent"),
        ]).map_err(|e| e.to_string())?;
        open(&modnet::route(&page))?;
        let me = self.clone();
        let code = tokio::task::spawn_blocking(move || listen(&door, &state, &|| me.attempt.load(Ordering::SeqCst) != turn)).await.map_err(|e| e.to_string())??;
        let v = self.token(&[("client_id", &id), ("client_secret", &secret), ("code", &code), ("code_verifier", &word), ("redirect_uri", &back), ("grant_type", "authorization_code")]).await?;
        if !v["scope"].as_str().unwrap_or("").split(' ').any(|s| s == SCOPE) { return Err("You're signed in, but OpenClient may not use Google Drive yet. Try again and allow it.".into()) }
        let login = v["refresh_token"].as_str().ok_or("Google's answer was incomplete. Try again.")?.to_string();
        let old = self.login.lock().unwrap().replace(login.clone());
        *self.pass.lock().await = Some(pass(&v)?);
        let account = async { Ok::<_, String>(self.call(Method::GET, &format!("{API}/about?fields=user(emailAddress)"), |r| r).await?.json::<Value>().await.map_err(net)?["user"]["emailAddress"].as_str().unwrap_or("Google account").to_string()) }.await;
        if let Err(e) = account { *self.login.lock().unwrap() = old; *self.pass.lock().await = None; return Err(e) }
        let dir = self.data.clone();
        tokio::task::spawn_blocking(move || secrets::save(&dir, SECRET, &login)).await.map_err(|e| e.to_string())??;
        account
    }

    pub async fn sign_out(&self) -> R<()> {
        self.cancel();
        *self.login.lock().unwrap() = None;
        *self.pass.lock().await = None;
        let dir = self.data.clone();
        tokio::task::spawn_blocking(move || secrets::save(&dir, SECRET, "")).await.map_err(|e| e.to_string())??;
        self.forget_local();
        Ok(())
    }

    async fn token(&self, form: &[(&str, &str)]) -> R<Value> {
        for n in 0.. {
            let r = match self.http.post(url(TOKEN)?).form(form).timeout(Duration::from_secs(30)).send().await {
                Ok(r) => r,
                Err(_) if n < 2 => { wait(n).await; continue }
                Err(e) => return Err(net(e)),
            };
            let (status, body) = (r.status(), r.text().await.map_err(net)?);
            if status.is_success() { return serde_json::from_str(&body).map_err(|_| "Google gave a strange answer.".into()) }
            if n >= 3 || !busy(status, &body) { return Err(explain(status, &body)) }
            wait(n).await;
        }
        unreachable!()
    }

    async fn key(&self) -> R<String> {
        let mut p = self.pass.lock().await;
        if let Some(p) = p.as_ref().filter(|p| p.until > Instant::now()) { return Ok(p.key.clone()) }
        let login = self.login.lock().unwrap().clone().ok_or("You aren't signed in to Google on this computer. Please sign in again.")?;
        let (id, secret) = app_id().ok_or("This build of OpenClient has no Google app ID.")?;
        let new = pass(&self.token(&[("client_id", &id), ("client_secret", &secret), ("refresh_token", &login), ("grant_type", "refresh_token")]).await?)?;
        let key = new.key.clone();
        *p = Some(new);
        Ok(key)
    }

    // ------------------------------------------------------------ talking to Drive

    /// Asks Google something. Tries again if the connection drops or Google says we're too fast.
    async fn call(&self, how: Method, to: &str, fill: impl Fn(RequestBuilder) -> RequestBuilder) -> R<Response> {
        let to = url(to)?;
        let (mut renewed, mut drops) = (false, 0);
        for n in 0.. {
            let q = fill(self.http.request(how.clone(), &to).timeout(Duration::from_secs(120))).bearer_auth(self.key().await?);
            let r = match q.send().await {
                Ok(r) => r,
                Err(_) if drops < 2 => { drops += 1; wait(drops).await; continue }
                Err(e) => return Err(net(e)),
            };
            let status = r.status();
            if status.is_success() { return Ok(r) }
            let body = r.text().await.unwrap_or_default();
            if status == StatusCode::UNAUTHORIZED && !renewed { renewed = true; *self.pass.lock().await = None; continue }
            if n >= 6 || !busy(status, &body) { return Err(explain(status, &body)) }
            wait(n).await;
        }
        unreachable!()
    }

    /// Looks what's in your Drive, and gets the lists of your computers.
    pub async fn pull(self: &Arc<Self>, me: &str) -> R<()> {
        self.fresh.lock().unwrap().clear();
        let (mut all, mut next) = (vec![], String::new());
        loop {
            let q = Url::parse_with_params(&format!("{API}/files"), [("q", "trashed = false"), ("spaces", "drive"), ("pageSize", "1000"), ("pageToken", &next), ("fields", &format!("nextPageToken,files({FIELDS},name,parents,appProperties)"))]).map_err(|e| e.to_string())?;
            let v: Value = self.call(Method::GET, q.as_str(), |r| r).await?.json().await.map_err(net)?;
            // Without this list we'd think that your whole backup is gone.
            all.extend(v["files"].as_array().ok_or("Google Drive gave a strange answer.")?.iter().cloned());
            match v["nextPageToken"].as_str() { Some(t) if !t.is_empty() => next = t.into(), _ => break }
        }
        let mut x = read_index(&all);
        for (path, e) in self.fresh.lock().unwrap().drain(..) {
            let v = x.files.entry(path).or_default();
            if !v.iter().any(|o| o.id == e.id) { v.push(e); }
        }
        *self.index.lock().unwrap() = x.clone();
        self.remember();
        for (path, _) in x.files.range("devices/".to_string()..).take_while(|(p, _)| p.starts_with("devices/")) {
            let (name, e) = (&path[8..], x.get(path).unwrap());
            if !name.ends_with(".json") || name.contains(['/', '\\']) { continue }
            let to = self.inside(path);
            // Only this computer writes its own list, so the one here is never older.
            if to.exists() && (name.strip_suffix(".json") == Some(me) || installer::sha256_file(&to)? == e.sha) { continue }
            match self.download(e, &to, &|_, _| {}).await {
                // We still have an older list of that computer. Go on with that one, the next sync tries again.
                Err(why) if why.contains(DAMAGED) && to.exists() => {}
                r => r?,
            }
        }
        Ok(())
    }

    /// Sends what's new. First the saves and only then this computer's list, so no list ever mentions a save that isn't there.
    pub async fn push(self: &Arc<Self>, note: &(dyn Fn(Left) + Sync)) -> R<()> {
        let mut new = vec![];
        for d in fs::read_dir(self.inside("files")).into_iter().flatten().flatten() {
            for f in fs::read_dir(d.path()).into_iter().flatten().flatten() {
                let name = f.file_name().to_string_lossy().to_string();
                let size = f.metadata().map_or(0, |m| m.len());
                if is_sha(&name) && !self.has(&name, size) { new.push(((format!("files/{name}"), f.path()), size)); }
            }
        }
        let me = self.clone();
        each(new, note, move |(path, from), meter| { let me = me.clone(); async move { me.upload(&path, &from, &meter.file()).await } }).await?;
        for f in fs::read_dir(self.inside("devices")).into_iter().flatten().flatten() {
            let name = f.file_name().to_string_lossy().to_string();
            if !name.ends_with(".json") { continue }
            let path = format!("devices/{name}");
            let there = self.index.lock().unwrap().get(&path).map(|e| e.sha.clone());
            if there.as_deref() != Some(&installer::sha256_file(&f.path())?) { self.upload(&path, &f.path(), &|_, _| {}).await?; }
        }
        // They're all in your Drive now, so they don't need to take up space here as well.
        let _ = fs::remove_dir_all(self.inside("files"));
        let unused = std::mem::take(&mut *self.unused.lock().unwrap());
        for path in unused { self.trash(&path).await?; }
        self.remember();
        Ok(())
    }

    /// Gets many saves at the same time. That's a lot faster than one by one. `need`: fingerprint and size.
    pub async fn fetch(self: &Arc<Self>, need: HashSet<String>, note: &(dyn Fn(Left) + Sync)) -> R<()> {
        let list: Vec<((Entry, PathBuf), u64)> = need.into_iter().filter(|s| is_sha(s)).filter_map(|s| {
            let to = self.inside(&format!("files/{}/{s}", &s[..2]));
            if to.exists() { return None }
            let e = self.index.lock().unwrap().get(&format!("files/{s}"))?.clone();
            let size = e.size;
            Some(((e, to), size))
        }).collect();
        let me = self.clone();
        each(list, note, move |(e, to), meter| { let me = me.clone(); async move {
            // One bad save shouldn't stop all the others. `sync_files` tries it again, and says which app it belongs to.
            match me.download(&e, &to, &meter.file()).await { Err(why) if why.contains(DAMAGED) => Ok(()), r => r }
        } }).await
    }

    /// The same for one save, from ordinary code that can wait. False = it isn't in your Drive.
    pub fn fetch_now(&self, sha: &str, to: &Path) -> R<bool> {
        let Some(e) = self.index.lock().unwrap().get(&format!("files/{sha}")).cloned() else { return Ok(false) };
        tauri::async_runtime::block_on(self.download(&e, to, &|_, _| {}))?;
        Ok(true)
    }

    /// Saves that no computer has used for a while, out of `used`. They go to the trash of your Drive at the next `push`.
    pub fn clean(&self, used: &HashSet<&str>, older_than: i64) {
        *self.unused.lock().unwrap() = self.index.lock().unwrap().files.iter().filter(|(p, v)| p.strip_prefix("files/").is_some_and(|s| is_sha(s) && !used.contains(s)) && v.iter().all(|e| e.time < older_than)).map(|(p, _)| p.clone()).collect();
    }

    /// Google keeps things in the trash for 30 days, so a mistake can be undone there.
    pub async fn trash(&self, path: &str) -> R<()> {
        let all = self.index.lock().unwrap().files.get(path).cloned().unwrap_or_default();
        for e in all {
            match self.call(Method::PATCH, &format!("{API}/files/{}?fields=id", e.id), |r| r.json(&json!({ "trashed": true }))).await {
                Err(x) if !x.ends_with("(404)") => return Err(x),
                _ => {}
            }
        }
        self.index.lock().unwrap().files.remove(path);
        self.fresh.lock().unwrap().retain(|(p, _)| p != path);
        self.remember();
        Ok(())
    }

    async fn folder(&self, kind: &str) -> R<String> {
        let _one_at_a_time = self.making_folder.lock().await;
        let known = |k: &str| self.index.lock().unwrap().folders.get(k).cloned();
        if let Some(id) = known(kind) { return Ok(id) }
        let mut parent = known("root");
        for k in ["root", kind] {
            if k == "root" && parent.is_some() { continue }
            let mut about = json!({ "name": if k == "root" { FOLDER } else { k }, "mimeType": "application/vnd.google-apps.folder", "appProperties": { "openclient": k } });
            if let Some(p) = &parent { about["parents"] = json!([p]); }
            let v: Value = self.call(Method::POST, &format!("{API}/files?fields=id"), |r| r.json(&about)).await?.json().await.map_err(net)?;
            let id = v["id"].as_str().ok_or("Google Drive gave a strange answer.")?.to_string();
            self.index.lock().unwrap().folders.insert(k.into(), id.clone());
            parent = Some(id);
        }
        Ok(parent.unwrap())
    }

    /// Puts a file in your Drive, or replaces the one that's there.
    pub async fn upload(&self, path: &str, from: &Path, step: &(dyn Fn(u64, u64) + Sync)) -> R<()> {
        let bad = |e: std::io::Error| format!("Can't read {}: {e}", from.display());
        let (kind, name) = path.split_once('/').ok_or("Strange path.")?;
        let old = self.index.lock().unwrap().get(path).cloned();
        let about = match &old { Some(_) => json!({}), None => json!({ "name": name, "parents": [self.folder(kind).await?] }) };
        let (how, at) = match &old { Some(e) => (Method::PATCH, format!("{UPLOAD}/{}", e.id)), None => (Method::POST, UPLOAD.to_string()) };
        let size = fs::metadata(from).map_err(bad)?.len();
        let v = if size <= SMALL {
            let data = fs::read(from).map_err(bad)?;
            let line = format!("openclient-{}", random()?);
            let mut body = format!("--{line}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{about}\r\n--{line}\r\nContent-Type: application/octet-stream\r\n\r\n").into_bytes();
            body.extend(&data);
            body.extend(format!("\r\n--{line}--\r\n").bytes());
            let kind = format!("multipart/related; boundary={line}");
            self.call(how, &format!("{at}?uploadType=multipart&fields={FIELDS}"), |r| r.header(header::CONTENT_TYPE, &kind).body(body.clone())).await?.json::<Value>().await.map_err(net)?
        } else {
            self.upload_large(how, &at, &about, from, size, step).await?
        };
        step(size, size);
        let e = entry(&v).ok_or("Google Drive gave a strange answer.")?;
        // A save is named after its fingerprint, so we can tell whether it arrived whole.
        if kind == "files" && !e.sha.is_empty() && e.sha != name {
            let _ = self.call(Method::PATCH, &format!("{API}/files/{}?fields=id", e.id), |r| r.json(&json!({ "trashed": true }))).await;
            return Err("A save was damaged on its way to Google Drive. The next sync tries again.".into());
        }
        let mut x = self.index.lock().unwrap();
        let v = x.files.entry(path.into()).or_default();
        v.retain(|o| o.id != e.id);
        v.push(e.clone());
        drop(x);
        self.fresh.lock().unwrap().push((path.into(), e));
        Ok(())
    }

    async fn upload_large(&self, how: Method, at: &str, about: &Value, from: &Path, size: u64, step: &(dyn Fn(u64, u64) + Sync)) -> R<Value> {
        let bad = |e: std::io::Error| format!("Can't read {}: {e}", from.display());
        let r = self.call(how, &format!("{at}?uploadType=resumable&fields={FIELDS}"), |r| r.header("X-Upload-Content-Length", size).header("X-Upload-Content-Type", "application/octet-stream").json(about)).await?;
        let to = r.headers().get(header::LOCATION).and_then(|l| l.to_str().ok()).and_then(|l| Url::parse(l).ok()).ok_or("Google Drive gave a strange answer.")?;
        if !(cfg!(debug_assertions) || to.scheme() == "https" && to.host_str().is_some_and(|h| h == "www.googleapis.com" || h.ends_with(".googleapis.com"))) { return Err("Google Drive gave a strange answer.".into()) }
        let mut file = fs::File::open(from).map_err(bad)?;
        let (mut at, mut fails, mut ask) = (0, 0, false);
        loop {
            step(at, size);
            let q = self.http.put(to.clone()).timeout(Duration::from_secs(600));
            let q = if ask { q.header(header::CONTENT_RANGE, format!("bytes */{size}")).header(header::CONTENT_LENGTH, 0) } else {
                let mut piece = vec![0; PIECE.min(size - at) as usize];
                file.seek(SeekFrom::Start(at)).and_then(|_| file.read_exact(&mut piece)).map_err(bad)?;
                q.header(header::CONTENT_RANGE, format!("bytes {at}-{}/{size}", at + piece.len() as u64 - 1)).body(piece)
            };
            let why = match q.send().await {
                Ok(r) if r.status().is_success() => { step(size, size); return r.json().await.map_err(net) }
                Ok(r) if r.status().as_u16() == 308 => {
                    // Google tells how much it really has. Go on from there.
                    let got = r.headers().get(header::RANGE).and_then(|h| h.to_str().ok()?.rsplit('-').next()?.parse::<u64>().ok()).map_or(0, |n| n + 1);
                    if got > at { fails = 0; }
                    if got >= size { return Err("Google Drive gave a strange answer.".into()) }
                    if got > at || ask { ask = false; at = got; continue }
                    "it takes nothing in".to_string()
                }
                Ok(r) => { let s = r.status(); let t = r.text().await.unwrap_or_default(); if !busy(s, &t) { return Err(explain(s, &t)) } explain(s, &t) }
                Err(e) => net(e),
            };
            fails += 1;
            if fails > 6 { return Err(why) }
            ask = true;
            wait(fails).await;
        }
    }

    /// Gets a file. Another computer may have replaced it since we looked, because every sync writes a new list.
    /// Then it isn't damaged, only newer: ask Google again what it should be, and get that.
    pub async fn download(&self, e: &Entry, to: &Path, step: &(dyn Fn(u64, u64) + Sync)) -> R<()> {
        let mut e = e.clone();
        for n in 0.. {
            let Err(why) = self.download_as(&e, to, step).await else { return Ok(()) };
            if n >= 3 { return Err(why) }
            let Ok(r) = self.call(Method::GET, &format!("{API}/files/{}?fields={FIELDS}", e.id), |r| r).await else { return Err(why) };
            let Some(now) = r.json::<Value>().await.ok().and_then(|v| entry(&v)) else { return Err(why) };
            if now.sha == e.sha && !why.contains(DAMAGED) { return Err(why) }
            e = now;
            wait(n).await;
        }
        unreachable!()
    }

    /// Goes on where it was if the connection drops. The file only gets its real name when it's whole.
    async fn download_as(&self, e: &Entry, to: &Path, step: &(dyn Fn(u64, u64) + Sync)) -> R<()> {
        let bad = |e: std::io::Error| match e.raw_os_error() {
            Some(28 | 112) => "There isn't enough space left on that drive.".to_string(),
            _ => format!("Can't write {}: {e}", to.display()),
        };
        fs::create_dir_all(to.parent().ok_or("Strange path.")?).map_err(bad)?;
        let mut name = to.as_os_str().to_owned();
        name.push(".openclient-tmp");
        let tmp = PathBuf::from(name);
        let result = async {
            let mut out = fs::File::create(&tmp).map_err(bad)?;
            let (mut have, mut fails) = (0, 0);
            while have < e.size || (e.size == 0 && fails == 0) {
                if e.size == 0 { break }
                let range = format!("bytes={have}-");
                let mut r = self.call(Method::GET, &format!("{API}/files/{}?alt=media", e.id), |q| if have > 0 { q.header(header::RANGE, &range) } else { q }.timeout(Duration::from_secs(24 * 3600))).await?;
                if have > 0 && r.status() != StatusCode::PARTIAL_CONTENT { have = 0; out.set_len(0).and_then(|_| out.rewind()).map_err(bad)?; }
                let before = have;
                while let Ok(Ok(Some(b))) = tokio::time::timeout(Duration::from_secs(60), r.chunk()).await {
                    out.write_all(&b).map_err(bad)?;
                    have += b.len() as u64;
                    step(have, e.size);
                }
                if have < e.size {
                    fails = if have > before { 1 } else { fails + 1 };
                    if fails > 4 { return Err("The connection with Google Drive keeps dropping.".to_string()) }
                    wait(fails).await;
                }
            }
            out.sync_all().map_err(bad)?;
            drop(out);
            if !e.sha.is_empty() && installer::sha256_file(&tmp)? != e.sha { return Err(format!("{} {DAMAGED} from Google Drive. The next sync tries again.", to.file_name().unwrap_or_default().to_string_lossy())) }
            fs::rename(&tmp, to).map_err(bad)
        }.await;
        if result.is_err() { let _ = fs::remove_file(&tmp); }
        result
    }
}

fn pass(v: &Value) -> R<Pass> {
    // A minute early, so it can't run out halfway through a question.
    Ok(Pass { key: v["access_token"].as_str().ok_or("Google's answer was incomplete. Try again.")?.into(), until: Instant::now() + Duration::from_secs(v["expires_in"].as_u64().unwrap_or(3600).saturating_sub(60)) })
}

/// How far a pile of files is, for the text next to the sync icon.
pub struct Left { pub files: usize, pub done: u64, pub total: u64 }

/// Counts the bytes of all files together. A file that has to start over counts back.
#[derive(Default)]
struct Meter(AtomicU64);
impl Meter {
    fn file(self: &Arc<Self>) -> impl Fn(u64, u64) + Send + Sync + 'static {
        let (all, last) = (self.clone(), AtomicU64::new(0));
        move |done, _| { let before = last.swap(done, Ordering::Relaxed); all.0.fetch_add(done.wrapping_sub(before), Ordering::Relaxed); }
    }
}

/// Does something for every file (what, size), a few at a time. Stops at the first error.
async fn each<T, F>(list: Vec<(T, u64)>, note: &(dyn Fn(Left) + Sync), job: impl Fn(T, Arc<Meter>) -> F) -> R<()> where F: std::future::Future<Output = R<()>> + Send + 'static {
    let (total, mut files) = (list.iter().map(|(_, n)| n).sum::<u64>(), list.len());
    if files == 0 { return Ok(()) }
    let (meter, mut list) = (Arc::new(Meter::default()), list.into_iter());
    let mut busy = tokio::task::JoinSet::new();
    for (x, _) in list.by_ref().take(AT_ONCE) { busy.spawn(job(x, meter.clone())); }
    // Large files take a while, so also say how far we are when none of them is done yet.
    let mut tick = tokio::time::interval(Duration::from_millis(300));
    loop {
        tokio::select! {
            r = busy.join_next() => {
                let Some(r) = r else { return Ok(()) };
                r.map_err(|e| e.to_string())??;
                files -= 1;
                if let Some((x, _)) = list.next() { busy.spawn(job(x, meter.clone())); }
            }
            _ = tick.tick() => note(Left { files, done: meter.0.load(Ordering::Relaxed).min(total), total }),
        }
    }
}

/// Waits until the browser comes back with Google's answer, at most 5 minutes.
fn listen(door: &TcpListener, state: &str, stopped: &dyn Fn() -> bool) -> R<String> {
    door.set_nonblocking(true).map_err(|e| e.to_string())?;
    let end = Instant::now() + Duration::from_secs(300);
    while Instant::now() < end {
        if stopped() { return Err("Signing in was cancelled.".into()) }
        let Ok((mut s, _)) = door.accept() else { std::thread::sleep(Duration::from_millis(100)); continue };
        let _ = s.set_nonblocking(false);
        let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
        let (mut buf, mut n) = ([0; 8192], 0);
        while n < buf.len() && !buf[..n].windows(4).any(|w| w == b"\r\n\r\n") { match s.read(&mut buf[n..]) { Ok(m) if m > 0 => n += m, _ => break } }
        let answer = String::from_utf8_lossy(&buf[..n]).lines().next().and_then(|l| Url::parse(&format!("http://127.0.0.1{}", l.split(' ').nth(1)?)).ok());
        let get = |k: &str| answer.as_ref().and_then(|u| u.query_pairs().find(|(a, _)| a == k).map(|(_, v)| v.to_string()));
        // Anything that doesn't know our random word isn't Google's answer.
        let ours = get("state").as_deref() == Some(state);
        let (code, no) = (get("code").filter(|_| ours), ours && get("error").is_some());
        let text = if code.is_some() { "You're signed in. You can close this page and go back to OpenClient." } else if no { "OpenClient isn't connected to your Google Drive. You can close this page." } else { "Nothing to see here." };
        let page = format!("<!doctype html><meta charset=utf-8><title>OpenClient</title><body style=\"font:20px sans-serif;background:#171d25;color:#fff;display:grid;place-content:center;height:90vh\"><p>{text}</p>");
        let _ = write!(s, "HTTP/1.1 {}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}", if ours { "200 OK" } else { "404 Not Found" }, page.len());
        if let Some(c) = code { return Ok(c) }
        if no { return Err("Google Drive wasn't connected, because you didn't allow it.".into()) }
    }
    Err("It took too long. Try signing in again.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_what_is_where_in_your_drive() {
        let dir = |id: &str, k: &str, p: &str| json!({ "id": id, "name": k, "parents": [p], "appProperties": { "openclient": k } });
        let file = |id: &str, name: &str, p: &str, t: &str| json!({ "id": id, "name": name, "parents": [p], "size": "5", "sha256Checksum": "ab", "modifiedTime": t });
        // Two computers started at the same moment, so there are two of some folders.
        let x = read_index(&[dir("r1", "root", "my"), dir("r2", "root", "my"), dir("f2", "files", "r2"), dir("f1", "files", "r1"), dir("d", "devices", "r1"),
            file("1", "aa", "f1", "2026-01-01T00:00:00.000Z"), file("2", "bb", "f2", "2026-01-01T00:00:00.000Z"),
            file("3", "x.json", "d", "2026-01-02T00:00:00.000Z"), file("4", "x.json", "d", "2026-01-03T00:00:00.000Z"), file("5", "loose.txt", "my", "2026-01-03T00:00:00.000Z")]);
        assert_eq!(x.folders["files"], "f1");
        assert_eq!(x.files.keys().collect::<Vec<_>>(), ["devices/x.json", "files/aa", "files/bb"]);
        assert_eq!(x.get("devices/x.json").unwrap().id, "4");
    }

    #[test]
    fn reads_googles_dates() {
        assert_eq!(seconds("1970-01-01T00:00:00.000Z"), 0);
        assert_eq!(seconds("2024-02-29T12:30:05.250Z"), 1709209805);
        assert_eq!(seconds("2026-12-23T00:00:00Z"), 1797984000);
        assert_eq!(seconds("nonsense"), 0);
    }

    /// A pretend Google Drive with files: id, what's in it, and the fingerprint that Google tells about it.
    fn pretend_google(files: Vec<(&'static str, &'static str, String)>, list: Value) -> String {
        let door = TcpListener::bind("127.0.0.1:0").unwrap();
        let at = format!("http://{}", door.local_addr().unwrap());
        std::thread::spawn(move || for s in door.incoming() {
            let (mut s, mut buf, mut n) = (s.unwrap(), [0; 8192], 0);
            while !buf[..n].windows(4).any(|w| w == b"\r\n\r\n") { match s.read(&mut buf[n..]) { Ok(m) if m > 0 => n += m, _ => break } }
            let q = String::from_utf8_lossy(&buf[..n]).to_lowercase();
            let path = q.split(' ').nth(1).unwrap_or("").to_string();
            let from: usize = q.split("range: bytes=").nth(1).and_then(|r| r.split('-').next()?.parse().ok()).unwrap_or(0);
            let (status, body) = match files.iter().find(|(id, ..)| path.contains(&format!("/files/{id}?"))) {
                None => ("200 OK", list.to_string()),
                Some((id, text, sha)) if !path.contains("alt=media") => ("200 OK", json!({ "id": id, "size": text.len().to_string(), "sha256Checksum": sha }).to_string()),
                Some((_, text, _)) if from > 0 && from >= text.len() => ("416 Range Not Satisfiable", "{}".into()),
                Some((_, text, _)) => (if from > 0 { "206 Partial Content" } else { "200 OK" }, text[from..].to_string()),
            };
            let _ = write!(s, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        });
        at
    }

    #[tokio::test]
    async fn another_computer_replaces_its_list_while_we_look() {
        let sha = |t: &str| installer::sha256(t.as_bytes());
        let dir = |id: &str, k: &str, p: &str| json!({ "id": id, "name": k, "parents": [p], "appProperties": { "openclient": k } });
        let old = "the list as it was";
        let file = |id: &str, name: &str| json!({ "id": id, "name": name, "parents": ["d"], "size": old.len().to_string(), "sha256Checksum": sha(old), "modifiedTime": "2026-12-25T00:00:00Z" });
        // What Drive told us is already old: "longer" and "shorter" have just been replaced. "bad" never arrives whole.
        let list = json!({ "files": [dir("r", "root", "my"), dir("d", "devices", "r"), file("longer", "longer.json"), file("shorter", "shorter.json"), file("bad", "bad.json")] });
        let net = pretend_google(vec![("longer", "the list as it is now, a bit longer", sha("the list as it is now, a bit longer")), ("shorter", "short", sha("short")), ("bad", "something else entirely", sha("x"))], list);
        std::env::set_var("OPENCLIENT_TEST_NET", net);
        let t = tempfile::tempdir().unwrap();
        let d = Arc::new(Drive::new(reqwest::Client::new(), t.path()));
        *d.pass.lock().await = Some(Pass { key: "k".into(), until: Instant::now() + Duration::from_secs(600) });
        let was = d.inside("devices/bad.json");
        fs::create_dir_all(was.parent().unwrap()).unwrap();
        fs::write(&was, "from last time").unwrap();
        d.pull("me").await.unwrap();
        assert_eq!(fs::read_to_string(d.inside("devices/longer.json")).unwrap(), "the list as it is now, a bit longer");
        assert_eq!(fs::read_to_string(d.inside("devices/shorter.json")).unwrap(), "short");
        assert_eq!(fs::read_to_string(&was).unwrap(), "from last time", "keep using what we had");
        // Without an older list we'd miss what that computer needs, so then stop.
        fs::remove_file(&was).unwrap();
        assert!(d.pull("me").await.unwrap_err().contains("bad.json arrived damaged"));
        // One bad save doesn't stop all the others.
        let (a, b) = ("a".repeat(64), "b".repeat(64));
        let e = |id: &str, size, sha| vec![Entry { id: id.into(), size, sha, time: 1 }];
        d.index.lock().unwrap().files = [(format!("files/{a}"), e("bad", 5, sha("x"))), (format!("files/{b}"), e("shorter", 5, sha("short")))].into();
        d.fetch([a.clone(), b.clone()].into(), &|_| {}).await.unwrap();
        assert!(!d.inside(&format!("files/aa/{a}")).exists() && d.inside(&format!("files/bb/{b}")).exists());
    }

    #[test]
    fn only_googles_own_answer_counts() {
        let door = TcpListener::bind("127.0.0.1:0").unwrap();
        let at = door.local_addr().unwrap();
        let t = std::thread::spawn(move || listen(&door, "word", &|| false));
        let ask = |p: &str| { let mut s = std::net::TcpStream::connect(at).unwrap(); write!(s, "GET {p} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap(); let mut o = String::new(); s.read_to_string(&mut o).unwrap(); o };
        assert!(ask("/favicon.ico").starts_with("HTTP/1.1 404"));
        assert!(ask("/?state=wrong&code=evil").starts_with("HTTP/1.1 404"));
        assert!(ask("/?state=word&code=4%2F0abc").contains("signed in"));
        assert_eq!(t.join().unwrap().unwrap(), "4/0abc");
        let door = TcpListener::bind("127.0.0.1:0").unwrap();
        assert!(listen(&door, "word", &|| true).unwrap_err().contains("cancelled"));
    }
}
