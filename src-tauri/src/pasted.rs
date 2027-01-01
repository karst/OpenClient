//! Games that get a new download link for every version, shared in a post. You paste that link here.
//! The version is in the name of the file. Only for MediaFire, because every site hides its download in another way.

use crate::{model::*, repos::{self, net}, St, R};
use regex::Regex;
use reqwest::Url;
use std::time::Duration;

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

/// The real download on MediaFire's page. None = it isn't there in the normal way, and then we leave it at that.
fn on_page(html: &str, key: &str, p: &Paste) -> Option<String> {
    Regex::new(r#"https://download\d+\.mediafire\.com/[^"'<>\s]+"#).unwrap().find_iter(html).map(|m| m.as_str().replace("&amp;", "&")).find(|l| {
        // The page decides what the file is really called, and not the link that you pasted.
        Url::parse(l).ok().is_some_and(|u| u.path_segments().is_some_and(|s| { let s: Vec<_> = s.collect(); s.contains(&key) && s.last().is_some_and(|n| fits(p, &plain(n))) }))
    })
}

/// Opens the page of one file, because you want to install it.
pub async fn direct(http: &reqwest::Client, p: &Paste, page: &str) -> R<String> {
    let u = Url::parse(page).ok().filter(is_mediafire).ok_or("That isn't a MediaFire link.")?;
    let key = u.path_segments().and_then(|mut s| s.nth(1)).unwrap_or("").to_string();
    let r = http.get(crate::modnet::route(&u)).timeout(Duration::from_secs(30)).send().await.map_err(net)?;
    if r.status() == reqwest::StatusCode::NOT_FOUND { return Err("This file isn't on MediaFire anymore. Paste the link of a newer version.".into()) }
    if !r.status().is_success() { return Err(format!("MediaFire answered with error {}. Try again later, or download it in your browser and use \"Choose the zip\".", r.status())) }
    let html = r.text().await.map_err(net)?;
    let l = on_page(&html, &key, p).ok_or("OpenClient can't find the download on MediaFire's page. Download it in your browser, and then use \"Choose the zip\" under \"New version\".")?;
    Ok(crate::modnet::route(&Url::parse(&l).map_err(|_| "MediaFire gave a strange link.")?))
}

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
    let path = std::path::PathBuf::from(path);
    let name = plain(&path.file_name().unwrap_or_default().to_string_lossy());
    // Browsers add " (1)" when you download something twice.
    let name = Regex::new(r"_?\(\d+\)(\.zip)$").unwrap().replace(&name, "$1").into_owned();
    if !path.is_file() || !fits(&p, &name) { return Err(format!("That's another file: {name}")) }
    let tag = Regex::new(r"\d+(\.\d+)*").unwrap().find_iter(&name).last().map(|m| m.as_str().to_string()).ok_or("There's no version number in the name of that file.")?;
    c.install_zip(&id, &path, name, tag.clone()).await?;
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
    fn only_takes_the_right_download_from_the_page() {
        let p = paste();
        let good = "https://download2439.mediafire.com/a2b-_x/ar98pfbvf5pjat3/Pokemon+Unbreakable+Ties+New+Version+0.2.zip";
        let page = |l: &str| format!(r#"<a href="https://ads.example/x.exe">Download</a><a id="downloadButton" href="{l}">Download (1.14GB)</a>"#);
        assert_eq!(on_page(&page(good), "ar98pfbvf5pjat3", &p).as_deref(), Some(good));
        for bad in ["https://download2439.mediafire.com/a/other/Pokemon+Unbreakable+Ties+0.2.zip", "https://download1.mediafire.com/a/ar98pfbvf5pjat3/virus.zip", "https://download1.mediafire.com.evil.com/a/ar98pfbvf5pjat3/Pokemon+Unbreakable+Ties+0.2.zip", "#"] {
            assert_eq!(on_page(&page(bad), "ar98pfbvf5pjat3", &p), None, "{bad}");
        }
    }
}
