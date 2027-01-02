//! Games that get a new download link for every version, shared in a post. You paste that link here.
//! The version is in the name of the file. Only for MediaFire, because every site hides its download in another way.

use crate::{handover, model::*, repos::{self, net}, Core, St, R};
use regex::Regex;
use reqwest::Url;
use std::{fs, path::{Path, PathBuf}, sync::Arc, time::{Duration, Instant}};
use serde_json::json;
use tauri::Emitter;

impl AppBox { pub fn paste(&self) -> Option<&Paste> { self.feed.as_ref()?.paste.as_ref() } }

/// "%C3%A9" -> "é". Names on MediaFire can be packed twice, so do it twice.
fn plain(s: &str) -> String {
    let once = |s: &str| {
        let (b, mut out, mut i) = (s.as_bytes(), vec![], 0);
        while i < b.len() {
            match b.get(i + 1..i + 3).filter(|_| b[i] == b'%').and_then(|h| u8::from_str_radix(std::str::from_utf8(h).ok()?, 16).ok()) {
                Some(x) => { out.push(x); i += 3; }
                None => { out.push(b[i]); i += 1; }
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    };
    once(&once(s)).replace(['+', ' '], "_")
}

fn is_mediafire(u: &Url) -> bool { u.scheme() == "https" && matches!(u.host_str(), Some("www.mediafire.com" | "mediafire.com")) }

/// The first link in what you pasted. It may be a whole post.
pub fn link_in(text: &str) -> R<Url> {
    let found = text.split_whitespace().find(|w| ["mediafire.com/", "//t.co/", "x.com/", "twitter.com/"].iter().any(|s| w.contains(s)))
        .ok_or("There's no MediaFire link in that text.")?;
    if found.contains('…') || found.ends_with("...") { return Err("X shortened that link. On the post, right-click the link (or hold it) and copy the link itself.".into()) }
    let full = match found.split_once("://") { Some((_, r)) => format!("https://{r}"), None => format!("https://{found}") };
    let u = Url::parse(&full).map_err(|_| "That link isn't complete.")?;
    if is_mediafire(&u) || u.host_str() == Some("t.co") { return Ok(u) }
    if matches!(u.host_str(), Some("x.com" | "www.x.com" | "twitter.com" | "www.twitter.com")) { return Err("That's the link of the post. Copy the MediaFire link that's in the post.".into()) }
    Err("That isn't a MediaFire link.".into())
}

fn fits(p: &Paste, name: &str) -> bool { repos::matcher(&p.file).is_ok_and(|r| r.is_match(name)) }

/// A link becomes a version: "…/file/ar98/Game_New_Version_0.2.zip/file" is version 0.2.
pub fn release(p: &Paste, link: &str) -> R<Release> {
    let u = Url::parse(link).ok().filter(is_mediafire).ok_or("That isn't a MediaFire link.")?;
    let parts: Vec<&str> = u.path_segments().into_iter().flatten().collect();
    let (key, name) = match parts.as_slice() {
        ["file", key, name, ..] if !key.is_empty() && key.chars().all(|c| c.is_ascii_alphanumeric()) && !name.is_empty() && *name != "file" => (*key, plain(name)),
        _ => return Err("That link isn't complete: the name of the file is missing. Copy the whole link.".into()),
    };
    if !fits(p, &name) || name.contains(['/', '\\']) { return Err(format!("That link is for another file: {name}")) }
    let tag = Regex::new(r"\d+(\.\d+)*").unwrap().find_iter(&name).last().map(|m| m.as_str().to_string()).ok_or("There's no version number in the name of that file.")?;
    // Without everything that isn't needed to find the file.
    let url = format!("https://www.mediafire.com/file/{key}/{}/file", parts[2]);
    Ok(Release { tag, page: url.clone(), assets: vec![Asset { name, url, size: 0, digest: None }], prerelease: false, date: String::new() })
}

/// The version of the link that you pasted, or else of the first one from the side repo.
pub fn newest(b: &AppBox, p: &Paste) -> R<Release> {
    b.pasted.as_deref().and_then(|l| release(p, l).ok()).map_or_else(|| release(p, &p.start), Ok)
}

/// The version of a zip that a browser downloaded, and its normal name. None = it's another file.
fn zip_name(p: &Paste, file: &Path) -> Option<(String, String)> {
    let name = plain(&file.file_name()?.to_string_lossy());
    // Browsers add " (1)" when you download something twice.
    let name = Regex::new(r"_?\(\d+\)(\.zip)$").unwrap().replace(&name, "$1").into_owned();
    if !fits(p, &name) { return None }
    let tag = Regex::new(r"\d+(\.\d+)*").unwrap().find_iter(&name).last()?.as_str().to_string();
    Some((tag, name))
}

/// Is this version in the folder, and complete? The list of files is at the very end of a zip, so half a zip can't be opened.
fn downloaded(p: &Paste, dir: &Path, tag: &str) -> Option<PathBuf> {
    let mut all: Vec<_> = fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).filter(|f| zip_name(p, f).is_some_and(|(t, _)| t == tag)).collect();
    all.sort_by_key(|f| std::cmp::Reverse(fs::metadata(f).and_then(|m| m.modified()).ok()));
    all.into_iter().find(|f| fs::File::open(f).is_ok_and(|f| zip::ZipArchive::new(f).is_ok_and(|z| !z.is_empty())))
}

fn downloads() -> Option<PathBuf> { dirs::download_dir().or_else(|| Some(dirs::home_dir()?.join("Downloads"))) }

const PATIENCE: Duration = Duration::from_secs(3 * 3600);

impl Core {
    /// Installs it. For the first time on this computer, your saves come along from the backup.
    async fn zip_in(self: &Arc<Self>, id: &str, zip: &Path, name: String, tag: String, library: Option<String>) -> R<()> {
        let new = self.db.get(id)?.installed.is_none();
        self.install_zip(id, zip, name, tag, library).await?;
        if new { self.sync(Some(id)).await?; }
        Ok(())
    }

    /// MediaFire only lets browsers in. So you press Download there, and we take the zip as soon as it's complete.
    pub fn wait_for_zip(self: &Arc<Self>, id: &str, library: Option<String>) -> R<()> {
        let b = self.db.get(id)?;
        if self.running.lock().unwrap().contains(id) { return Err("Close the app first, it's still running.".into()) }
        let (p, rel) = (paste_of(&b)?, b.latest.clone().ok_or("Paste a link first.")?);
        if !self.waiting.lock().unwrap().insert(id.into()) { return Ok(()) }
        self.changed();
        let (me, id) = (self.clone(), id.to_string());
        tauri::async_runtime::spawn(async move {
            let work = handover::work_dir(&me, &id);
            let result = me.zip_from_browser(&id, &p, &rel, &work, library).await;
            me.waiting.lock().unwrap().remove(&id);
            let _ = me.app.emit("progress", json!({ "id": id, "stage": "", "done": 0, "total": 0 }));
            // Windows can hold on to a file for a moment after its program stopped.
            for _ in 0..10 { if fs::remove_dir_all(&work).is_ok() || !work.exists() { break } tokio::time::sleep(Duration::from_millis(300)).await; }
            if let Err(e) = result { me.log(&id, e.clone()); let _ = me.app.emit("problem", e); }
            me.changed();
        });
        Ok(())
    }

    async fn zip_from_browser(self: &Arc<Self>, id: &str, p: &Paste, rel: &Release, work: &Path, library: Option<String>) -> R<()> {
        let (since, into, home) = (Instant::now(), work.join("file"), downloads());
        let look = |dir: Option<PathBuf>| { let (p, tag) = (p.clone(), rel.tag.clone()); async move { tokio::task::spawn_blocking(move || downloaded(&p, &dir?, &tag)).await.ok().flatten() } };
        // You may have it already. That zip is yours, so it stays.
        if let Some(f) = look(home.clone()).await { return self.take_zip(id, p, &f, rel, library).await }
        let key = Url::parse(&rel.page).ok().and_then(|u| u.path_segments()?.nth(1).map(String::from)).unwrap_or_default();
        let ask = if self.keep_browser.lock().unwrap().contains(id) { None } else { self.ask_browser(&key) };
        self.open_web(&rel.page)?;
        let mut behind: Option<handover::Behind> = None;
        // Stopped, or you pasted another link in the meantime? Then this one is over.
        while self.waiting.lock().unwrap().contains(id) && self.db.get(id).is_ok_and(|b| b.latest.as_ref().is_some_and(|l| l.tag == rel.tag)) {
            if let Some(b) = behind.as_mut() {
                if let Some(f) = look(Some(into.clone())).await {
                    drop(behind.take()); // closes that browser, so the file is free
                    self.log(id, "The download is ready");
                    return self.take_zip(id, p, &f, rel, library).await;
                }
                match b.look() {
                    Some((done, total)) => { let _ = self.app.emit("progress", json!({ "id": id, "stage": "Downloading", "done": done, "total": total })); }
                    None => {
                        self.keep_browser.lock().unwrap().insert(id.into());
                        return Err("The download stopped. Press the button again. This time the browser stays open: leave it open until the download is ready.".into());
                    }
                }
            } else {
                // Another browser, or a version of ours that can't pass it on. It wasn't there before, so clean it up.
                if let Some(f) = look(home.clone()).await {
                    self.take_zip(id, p, &f, rel, library).await?;
                    let _ = fs::remove_file(&f);
                    return Ok(());
                }
                if let Some((a, f)) = ask.as_ref().and_then(|a| Some((a, a.found()?))) {
                    self.log(id, "You started the download, so the browser can close. It goes on here");
                    behind = Some(self.go_on_behind(a, &f, work)?);
                    self.changed();
                } else if since.elapsed() > PATIENCE { return Err("The download didn't come. Press the button again, or use \"Choose the zip\".".into()) }
            }
            tokio::time::sleep(Duration::from_millis(if behind.is_some() { 500 } else { 1000 })).await;
        }
        Ok(())
    }

    async fn take_zip(self: &Arc<Self>, id: &str, p: &Paste, f: &Path, rel: &Release, library: Option<String>) -> R<()> {
        self.waiting.lock().unwrap().remove(id);
        let name = zip_name(p, f).map(|x| x.1).unwrap_or_default();
        self.zip_in(id, f, name, rel.tag.clone(), library).await?;
        self.keep_browser.lock().unwrap().remove(id);
        Ok(())
    }
}

#[tauri::command]
pub fn stop_waiting(c: St, id: String) { c.waiting.lock().unwrap().remove(&id); c.changed(); }

/// X turns every link into one of t.co, and that one only says where to go.
async fn follow(u: Url) -> R<Url> {
    if is_mediafire(&u) { return Ok(u) }
    let http = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(20)).build().map_err(|e| e.to_string())?;
    let r = http.get(crate::modnet::route(&u)).send().await.map_err(net)?;
    r.headers().get("location").and_then(|l| l.to_str().ok()).and_then(|l| Url::parse(l).ok()).filter(is_mediafire)
        .ok_or_else(|| "That link doesn't go to MediaFire. Open it in your browser, and copy the address from there.".into())
}

fn paste_of(b: &AppBox) -> R<Paste> { Ok(b.paste().ok_or("This app doesn't use pasted links.")?.clone()) }

/// You pasted a link. Gives the version that it's for.
#[tauri::command]
pub async fn paste_link(c: St<'_>, id: String, text: String) -> R<String> {
    let p = paste_of(&c.db.get(&id)?)?;
    let rel = release(&p, follow(link_in(&text)?).await?.as_str())?;
    let tag = rel.tag.clone();
    c.db.edit(&id, |b| {
        b.pasted = Some(rel.page.clone());
        b.skipped = None; // you asked for this one yourself
        b.latest = Some(rel);
        b.checked_at = Some(now());
        b.changed_at = now();
    })?;
    c.changed();
    Ok(tag)
}

/// You downloaded the zip in your browser.
#[tauri::command]
pub async fn paste_file(c: St<'_>, id: String, path: String) -> R<String> {
    let p = paste_of(&c.db.get(&id)?)?;
    let path = PathBuf::from(path);
    let (tag, name) = zip_name(&p, &path).filter(|_| path.is_file()).ok_or("That's another file. It should have the name that it has on MediaFire.")?;
    c.waiting.lock().unwrap().remove(&id);
    c.zip_in(&id, &path, name, tag.clone(), None).await?;
    Ok(tag)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paste() -> Paste {
        Paste { file: r"^Pok(e|é)mon_Unbreakable_Ties.*\.zip$".into(), start: "https://www.mediafire.com/file/ar98pfbvf5pjat3/Pokemon_Unbreakable_Ties_New_Version_0.2.zip/file".into() }
    }

    #[test]
    fn reads_the_version_from_a_link() {
        let p = paste();
        let tag = |l: &str| release(&p, l).map(|r| r.tag);
        assert_eq!(tag(&p.start).unwrap(), "0.2");
        let r = release(&p, "https://www.mediafire.com/file/2t6mseoctnxl83o/Pokemon+Unbreakable+Ties+New+Version+0.1.zip/file?x=1").unwrap();
        assert_eq!((r.tag.as_str(), r.assets[0].name.as_str()), ("0.1", "Pokemon_Unbreakable_Ties_New_Version_0.1.zip"));
        assert!(!r.page.contains("x=1"));
        assert_eq!(tag("https://www.mediafire.com/file/rnt7aeuqysi7f6x/Pokemon_Unbreakable_Ties_4.9.1_%2528ENG%2529.zip/file").unwrap(), "4.9.1");
        for bad in ["https://www.mediafire.com/file/abc/Other_Game_1.0.zip/file", "https://www.mediafire.com/file/abc/file", "https://www.mediafire.com/file/abc",
            "https://evil.com/file/abc/Pokemon_Unbreakable_Ties_1.zip/file", "http://www.mediafire.com/file/abc/Pokemon_Unbreakable_Ties_1.zip/file",
            "https://www.mediafire.com/file/abc/Pokemon_Unbreakable_Ties_1.exe/file", "https://www.mediafire.com/file/abc/Pokemon_Unbreakable_Ties.zip/file"] { assert!(tag(bad).is_err(), "{bad}"); }
    }

    #[test]
    fn finds_the_link_in_what_you_paste() {
        assert_eq!(link_in("New Version: 0.3\n\nhttps://www.mediafire.com/file/a/b.zip/file thanks").unwrap().as_str(), "https://www.mediafire.com/file/a/b.zip/file");
        assert_eq!(link_in(" mediafire.com/file/a/b.zip/file ").unwrap().scheme(), "https");
        assert_eq!(link_in("https://t.co/jwxEaQ2xIi").unwrap().host_str(), Some("t.co"));
        assert!(link_in("mediafire.com/file/ar98pfbvf…").unwrap_err().contains("shortened"));
        assert!(link_in("https://x.com/PkmnUnbreakTies/status/2139104156413530540?s=20").unwrap_err().contains("post"));
        for bad in ["", "hello", "https://notmediafire.com/file/a/b.zip"] { assert!(link_in(bad).is_err(), "{bad}"); }
    }

    #[test]
    fn your_own_link_goes_first() {
        let p = paste();
        let mut b = AppBox::default();
        assert_eq!(newest(&b, &p).unwrap().tag, "0.2");
        b.pasted = Some("https://www.mediafire.com/file/zzz/Pokemon_Unbreakable_Ties_New_Version_0.10.zip/file".into());
        assert_eq!(newest(&b, &p).unwrap().tag, "0.10");
        b.pasted = Some("https://evil.com/x".into()); // from a damaged backup
        assert_eq!(newest(&b, &p).unwrap().tag, "0.2");
    }

    #[test]
    fn takes_a_zip_only_when_it_is_complete() {
        use std::io::Write;
        let (p, t) = (paste(), tempfile::tempdir().unwrap());
        let mut z = zip::ZipWriter::new(std::io::Cursor::new(vec![]));
        z.start_file("Game.exe", zip::write::SimpleFileOptions::default()).unwrap();
        z.write_all(&[7; 5000]).unwrap();
        let all = z.finish().unwrap().into_inner();
        let put = |n: &str, d: &[u8]| fs::write(t.path().join(n), d).unwrap();
        put("Pokemon Unbreakable Ties New Version 0.1.zip", &all);
        put("Other Game 0.2.zip", &all);
        put("Pokemon Unbreakable Ties New Version 0.2.zip.part", &all);
        put("Pokemon Unbreakable Ties New Version 0.2.zip", b""); // Firefox keeps the place free like this
        assert_eq!(downloaded(&p, t.path(), "0.2"), None);
        put("Pokemon Unbreakable Ties New Version 0.2 (1).zip", &all[..all.len() - 30]);
        assert_eq!(downloaded(&p, t.path(), "0.2"), None, "half");
        put("Pokemon Unbreakable Ties New Version 0.2 (1).zip", &all);
        let f = downloaded(&p, t.path(), "0.2").unwrap();
        assert_eq!(zip_name(&p, &f).unwrap(), ("0.2".into(), "Pokemon_Unbreakable_Ties_New_Version_0.2.zip".into()));
        assert_eq!(downloaded(&p, &t.path().join("none"), "0.2"), None);
    }
}
