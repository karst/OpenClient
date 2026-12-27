//! SteamGridDB client and the artwork folder on disk.

use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use std::{fs, path::{Path, PathBuf}, time::Duration};

type R<T> = Result<T, String>;
pub const KINDS: [&str; 4] = ["grid", "hero", "logo", "icon"];
pub const NO_KEY: &str = "Add your SteamGridDB API key in the Gear menu first.";

#[derive(Clone, Serialize, Deserialize)]
pub struct Game { pub id: i64, pub name: String }

#[derive(Clone, Serialize, Deserialize)]
pub struct Image { pub id: i64, pub url: String, pub thumb: String }

#[derive(Deserialize)]
struct Reply<T> { data: T }

async fn get<T: serde::de::DeserializeOwned>(http: &Client, key: &str, path: &[&str], query: &[(&str, &str)]) -> R<Vec<T>> {
    let mut base = "https://www.steamgriddb.com/api/v2".to_string();
    if cfg!(debug_assertions) {
        if let Ok(v) = std::env::var("OPENCLIENT_SGDB_API") { base = v }
    }
    let mut url = reqwest::Url::parse(&base).map_err(|e| e.to_string())?;
    // Adding the parts one by one makes sure that names like "Half-Life / 2?" are encoded.
    url.path_segments_mut().map_err(|_| "Bad address")?.extend(path);
    let res = http.get(url).query(query).bearer_auth(key).timeout(Duration::from_secs(20)).send().await.map_err(crate::repos::net)?;
    match res.status() {
        StatusCode::NOT_FOUND => Ok(vec![]),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err("SteamGridDB rejected your API key. Check it in the Gear menu.".into()),
        s if !s.is_success() => Err(format!("SteamGridDB answered with error {s}.")),
        _ => res.json::<Reply<Vec<T>>>().await.map(|r| r.data).map_err(crate::repos::net),
    }
}

async fn search(http: &Client, key: &str, name: &str) -> R<Vec<Game>> {
    get(http, key, &["search", "autocomplete", name], &[]).await
}

/// Everything that could be this app, the best match first.
pub async fn find(http: &Client, key: &str, name: &str) -> R<Vec<Game>> {
    let mut hits = search(http, key, name).await?;
    let spaced = spaced(name);
    if hits.is_empty() && spaced != name { hits = search(http, key, &spaced).await?; }
    Ok(ranked(hits, name))
}

/// "Prism Launcher" and "PrismLauncher" are the same name.
fn plain(name: &str) -> String { name.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect() }

/// The same name first, then names that start with it, then the rest. Otherwise SteamGridDB's own order stays.
fn ranked(mut hits: Vec<Game>, name: &str) -> Vec<Game> {
    let want = plain(name);
    hits.sort_by_key(|g| { let n = plain(&g.name); if n == want { 0 } else if n.starts_with(&want) { 1 } else if n.contains(&want) { 2 } else { 3 } });
    hits
}

/// The one with the same name, if there's exactly one. Otherwise we have to ask.
pub fn sure(hits: &[Game], name: &str) -> Option<i64> {
    let want = plain(name);
    let mut same = hits.iter().filter(|g| !want.is_empty() && plain(&g.name) == want);
    match (same.next(), same.next()) { (Some(g), None) => Some(g.id), _ => None }
}

pub async fn images(http: &Client, key: &str, game: i64, kind: &str) -> R<Vec<Image>> {
    let part = match kind { "grid" | "square" => "grids", "hero" => "heroes", "logo" => "logos", "icon" => "icons", _ => return Err("Unknown artwork type.".into()) };
    let mut q = vec![("types", "static"), ("nsfw", "false")];
    if kind == "grid" { q.push(("dimensions", "600x900")) }
    if kind == "square" { q.push(("dimensions", "512x512,1024x1024")) } // only for Discord
    get(http, key, &[part, "game", &game.to_string()], &q).await
}

/// Square covers or icons for a game that Steam sells. SteamGridDB knows Steam's own numbers, so there's nothing to guess.
pub async fn steam_images(http: &Client, key: &str, steam_id: &str, kind: &str) -> R<Vec<Image>> {
    let mut q = vec![("types", "static"), ("nsfw", "false")];
    if kind == "square" { q.push(("dimensions", "512x512,1024x1024")) }
    get(http, key, &[if kind == "icon" { "icons" } else { "grids" }, "steam", steam_id], &q).await
}

/// Looks at the first bytes, because a file name can lie about what's inside.
fn image_type(b: &[u8]) -> Option<&'static str> {
    match b {
        [0x89, b'P', b'N', b'G', ..] => Some("png"),
        [0xff, 0xd8, 0xff, ..] => Some("jpg"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("webp"),
        [0, 0, 1, 0, ..] => Some("ico"),
        _ => None,
    }
}

/// Saves an image as `<dir>/<kind>-<number>.<type>`. The number changes each time,
/// so the UI never shows an old picture from its cache.
pub fn store(dir: &Path, kind: &str, bytes: &[u8]) -> R<PathBuf> {
    if !KINDS.contains(&kind) { return Err("Unknown artwork type.".into()) }
    let ext = image_type(bytes).ok_or("That isn't a PNG, JPG, WebP or ICO image.")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    clear(dir, kind);
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let p = dir.join(format!("{kind}-{stamp}.{ext}"));
    fs::write(&p, bytes).map_err(|e| format!("Can't save the artwork: {e}"))?;
    Ok(p)
}

pub fn clear(dir: &Path, kind: &str) {
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        if e.file_name().to_string_lossy().starts_with(&format!("{kind}-")) { let _ = fs::remove_file(e.path()); }
    }
}

/// "PrismLauncher" -> "Prism Launcher". Repos often leave out the spaces.
pub fn spaced(name: &str) -> String {
    let (mut out, mut small) = (String::new(), false);
    for c in name.chars() {
        if small && c.is_uppercase() { out.push(' '); }
        small = c.is_lowercase();
        out.push(c);
    }
    out
}

pub async fn fetch(http: &Client, url: &str) -> R<Vec<u8>> {
    let host = reqwest::Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
    if !(host.ends_with(".steamgriddb.com") || (cfg!(debug_assertions) && host == "127.0.0.1")) {
        return Err("Artwork must come from SteamGridDB.".into());
    }
    let r = http.get(url).timeout(Duration::from_secs(60)).send().await.map_err(crate::repos::net)?.error_for_status().map_err(crate::repos::net)?;
    if r.content_length().unwrap_or(0) > 40_000_000 { return Err("That image is too large.".into()) }
    r.bytes().await.map(|b| b.to_vec()).map_err(crate::repos::net)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn puts_spaces_between_words() {
        assert_eq!(["PrismLauncher", "OpenRCT2", "Minecraft", "Prism Launcher"].map(spaced), ["Prism Launcher", "Open RCT2", "Minecraft", "Prism Launcher"]);
    }
    #[test]
    fn only_takes_the_one_with_the_same_name() {
        let games = |names: &[&str]| names.iter().enumerate().map(|(i, n)| Game { id: i as i64 + 1, name: n.to_string() }).collect::<Vec<_>>();
        assert_eq!(sure(&games(&["Firefox Reality", "Firefox Browser"]), "Firefox"), None, "this is what went wrong");
        assert_eq!(sure(&games(&["Firefox Reality", "Firefox"]), "firefox"), Some(2));
        assert_eq!(sure(&games(&["Prism Launcher"]), "PrismLauncher"), Some(1));
        assert_eq!(sure(&games(&["Doom", "DOOM"]), "Doom"), None, "two with the same name, so we can't know");
        assert_eq!(sure(&games(&["!!!"]), "???"), None);
        assert_eq!(sure(&[], "Firefox"), None);
    }
    #[test]
    fn puts_the_best_match_first() {
        let hits = ["Mozilla Firefox", "Firefox Reality", "Fire", "Firefox"].map(|n| Game { id: 0, name: n.into() }).to_vec();
        assert_eq!(ranked(hits, "firefox").iter().map(|g| g.name.as_str()).collect::<Vec<_>>(), ["Firefox", "Firefox Reality", "Mozilla Firefox", "Fire"]);
    }
    #[test]
    fn stores_only_real_images() {
        let t = tempfile::tempdir().unwrap();
        assert!(store(t.path(), "grid", b"<html>").is_err());
        assert!(store(t.path(), "../x", b"\x89PNG....").is_err());
        store(t.path(), "grid", b"\x89PNG....").unwrap();
        std::thread::sleep(Duration::from_millis(3));
        store(t.path(), "grid", b"\xff\xd8\xff...").unwrap();
        assert_eq!(fs::read_dir(t.path()).unwrap().count(), 1, "the old image is replaced");
    }
}
