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

pub async fn search(http: &Client, key: &str, name: &str) -> R<Vec<Game>> {
    get(http, key, &["search", "autocomplete", name], &[]).await
}

pub async fn images(http: &Client, key: &str, game: i64, kind: &str) -> R<Vec<Image>> {
    let part = match kind { "grid" | "square" => "grids", "hero" => "heroes", "logo" => "logos", "icon" => "icons", _ => return Err("Unknown artwork type.".into()) };
    let mut q = vec![("types", "static"), ("nsfw", "false")];
    if kind == "grid" { q.push(("dimensions", "600x900")) }
    if kind == "square" { q.push(("dimensions", "512x512,1024x1024")) } // only for Discord
    get(http, key, &[part, "game", &game.to_string()], &q).await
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
