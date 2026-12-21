//! The shapes of the data that travels between SQLite, Rust and the React UI.
//! `#[derive(Serialize, Deserialize)]` lets serde turn a struct into JSON and back for us.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// A GitHub repository the user added with the Gear drawer.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Repo {
    pub id: String,
    pub owner: String,
    pub name: String,
    pub git_ref: Option<String>,
    /// "manifest" when the repo has an openclient-repo.json, otherwise "bare".
    pub mode: String,
    pub title: String,
    pub error: Option<String>,
}

/// One downloadable file of a GitHub release.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Asset {
    pub name: String,
    pub url: String,
    pub size: u64,
    /// GitHub reports "sha256:<hex>" for files uploaded since mid-2025.
    pub digest: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Release {
    pub tag: String,
    pub page: String,
    pub assets: Vec<Asset>,
}

/// What is unpacked on disk for a box.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Installed {
    pub version: String,
    pub asset: String,
    pub sha256: String,
    /// True when the hash was compared with one that the project published.
    pub verified: bool,
    pub executable: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct BoxSettings {
    pub args: String,
    pub env: BTreeMap<String, String>,
    pub cwd: String,
    pub auto_update: bool,
    /// "native", "wine", or the full path of a `proton` script.
    pub runner: String,
    /// Overrides the executable that OpenClient guessed.
    pub executable: Option<String>,
}

impl Default for BoxSettings {
    fn default() -> Self {
        Self {
            args: String::new(),
            env: BTreeMap::new(),
            cwd: String::new(),
            auto_update: false,
            runner: "native".into(),
            executable: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Appearance {
    pub tint: Option<String>,
    pub radius: u8,
    pub show_badges: bool,
}

impl Default for Appearance {
    fn default() -> Self {
        Self { tint: None, radius: 6, show_badges: true }
    }
}

/// One tile in the grid.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AppBox {
    pub id: String,
    pub repo_id: String,
    /// "app", "integration" or "module".
    pub kind: String,
    pub name: String,
    pub description: String,
    /// "owner/name" of the repo whose releases we install. None = nothing to install.
    pub source: Option<String>,
    /// Release tag to stay on. None = follow the newest release.
    pub pinned_tag: Option<String>,
    /// Regex that selects the right release file for this computer.
    pub asset_match: Option<String>,
    pub sgdb_name: String,
    pub sgdb_id: Option<i64>,
    pub latest: Option<Release>,
    pub checked_at: Option<i64>,
    pub installed: Option<Installed>,
    pub previous: Option<Installed>,
    /// The version the user went back from. It isn't offered again; a newer one is.
    pub skipped: Option<String>,
    /// The user agreed to run this app at least once.
    pub trusted: bool,
    pub favorite: bool,
    pub added_at: i64,
    pub last_played: Option<i64>,
    pub settings: BoxSettings,
    pub appearance: Appearance,
    /// grid / hero / logo / icon -> file on disk
    pub artwork: BTreeMap<String, String>,
    pub module: Option<Module>,
}

impl AppBox {
    /// Is there an older version to fall back on? Not if the kept one is the one the user went back from.
    pub fn can_go_back(&self) -> bool {
        self.previous.as_ref().is_some_and(|p| self.skipped.as_ref() != Some(&p.version))
    }
}

/// A UI extension that came with a manifest repo.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Module {
    pub def: ModuleDef,
    /// The downloaded JavaScript. Never sent to the UI, only to the sandboxed frame.
    pub code: String,
    pub code_sha256: String,
    /// Turned on by the user, for exactly this code and these permissions.
    pub enabled: bool,
    pub settings: Value,
}

/// The "module" part of openclient-repo.json.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ModuleDef {
    pub entry: String,
    pub permissions: Vec<String>,
    /// Folders the module may ask to read: name -> platform -> list of paths.
    pub paths: BTreeMap<String, BTreeMap<String, Vec<String>>>,
    pub scripts: Vec<ScriptDef>,
    pub settings_schema: Option<Value>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ScriptDef {
    pub id: String,
    pub title: String,
    pub url: String,
    pub sha256: Option<String>,
}

/// openclient-repo.json
#[derive(Clone, Debug, Deserialize)]
pub struct Manifest {
    pub schema_version: u32,
    pub name: String,
    pub entries: Vec<ManifestEntry>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ManifestEntry {
    pub id: String,
    pub kind: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// "linux", "windows", "macos". Empty = everywhere.
    #[serde(default)]
    pub platforms: Vec<String>,
    #[serde(default)]
    pub steamgriddb: SgdbHint,
    pub source: Option<Source>,
    pub module: Option<ModuleDef>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct SgdbHint {
    pub game_name: Option<String>,
    pub steamgriddb_id: Option<i64>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Source {
    #[serde(rename = "type")]
    pub kind: String,
    pub repo: String,
    #[serde(default)]
    pub asset_match: BTreeMap<String, String>,
}

/// "linux", "windows" or "macos"
pub const OS: &str = std::env::consts::OS;

/// The key used in `asset_match`, e.g. "linux_x86_64".
pub fn platform_key() -> String {
    format!("{OS}_{}", std::env::consts::ARCH)
}

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}
