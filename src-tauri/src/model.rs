//! The shapes of the data that travels between SQLite, Rust and the React UI.
//! `#[derive(Serialize, Deserialize)]` lets serde turn a struct into JSON and back for us.

use crate::sync::Timed;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// A repository the user added with the Gear drawer.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Repo {
    pub id: String,
    /// Which site it's on. None = GitHub.
    #[serde(default)]
    pub host: Option<String>,
    pub owner: String,
    pub name: String,
    pub git_ref: Option<String>,
    /// "manifest" when the repo has an openclient-repo.json, "local" for a program of your own, otherwise "bare".
    pub mode: String,
    pub title: String,
    pub error: Option<String>,
    /// Everything a side repo offers. Only what you pick becomes a box.
    #[serde(default)]
    pub entries: Vec<Offered>,
    /// Other repos that a side repo suggests. Adding one is the same as pasting its link.
    #[serde(default)]
    pub apps: Vec<Suggested>,
}

impl Repo {
    /// A new one, for the UI to fill in further.
    pub fn new(r: &crate::repos::RepoRef, title: &str) -> Self {
        Self { id: r.id(), host: r.host.clone(), owner: r.owner.clone(), name: r.name.clone(), git_ref: r.git_ref.clone(), mode: "bare".into(), title: title.into(), error: None, entries: vec![], apps: vec![] }
    }
    pub fn reference(&self) -> crate::repos::RepoRef {
        crate::repos::RepoRef { host: self.host.clone(), owner: self.owner.clone(), name: self.name.clone(), git_ref: self.git_ref.clone() }
    }
}

/// An app or game in the browser. OpenClient has no list of its own, these come from side repos.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Suggested {
    /// "owner/repo" or a whole link, maybe with "@version" behind it
    pub repo: String,
    pub name: String,
    pub author: String,
    pub about: String,
    pub here: bool,
    /// Where it goes on the main page, see shelves.rs. Empty = the list doesn't say.
    /// None = this list is from before there were shelves, and hasn't been refreshed yet.
    pub shelf: Option<String>,
}

/// One line in the module browser.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Offered {
    /// The id of the box that it becomes.
    pub id: String,
    pub name: String,
    pub author: String,
    /// At most 60 characters.
    pub about: String,
    pub module: bool,
    /// Does it work on this system?
    pub here: bool,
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
    /// A test version, such as a beta, snapshot or nightly.
    #[serde(default)]
    pub prerelease: bool,
    /// When it was published, like "2026-12-21T20:15:00Z". Text in this form sorts by date.
    #[serde(default)]
    pub date: String,
}

/// What is unpacked on disk for a box.
#[derive(Default, Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Installed {
    pub version: String,
    pub asset: String,
    pub sha256: String,
    /// True when the hash was compared with one that the project published.
    pub verified: bool,
    pub executable: Option<String>,
    /// A develop version, from before you switched back to normal releases.
    #[serde(default)]
    pub develop: bool,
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
    /// From Steam's Big Picture on Windows. "" = games fill the screen, "fill" = always, "leave" = never. See screen.rs.
    pub window: String,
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
            window: String::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Appearance {
    pub tint: Option<String>,
    pub radius: u8,
    pub show_badges: bool,
    /// Write the name on the cover of a tile. Not needed if the cover already has it.
    pub show_title: bool,
}

impl Default for Appearance {
    fn default() -> Self {
        Self { tint: None, radius: 6, show_badges: true, show_title: true }
    }
}

/// One tile in the grid.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AppBox {
    pub id: String,
    pub repo_id: String,
    /// "app", "integration", "module", or "own" for a program that you added yourself, see own.rs.
    pub kind: String,
    pub name: String,
    pub description: String,
    /// The repo whose releases we install: "owner/name", or a whole link if it isn't on GitHub. None = nothing to install.
    pub source: Option<String>,
    /// Where the project publishes its versions, if that isn't GitHub.
    pub feed: Option<Feed>,
    /// The link of the newest version, if this app needs you to paste it. See pasted.rs.
    pub pasted: Option<String>,
    /// Folders that you chose yourself, on this computer: name -> path.
    pub folders: BTreeMap<String, String>,
    /// Release tag to stay on. None = follow the newest release.
    pub pinned_tag: Option<String>,
    /// Regex that selects the right release file for this computer.
    pub asset_match: Option<String>,
    pub sgdb_name: String,
    pub sgdb_id: Option<i64>,
    /// The name `sgdb_id` belongs to. Unknown for boxes from before 0.4.0.
    pub sgdb_for: Option<String>,
    /// You said that SteamGridDB doesn't have this one, so it keeps the box that we draw.
    pub no_art: bool,
    /// We couldn't tell which one it is on SteamGridDB, so we still have to ask. Only for this computer.
    pub ask_art: bool,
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
    /// Where each image came from: "https://..." or "file:<sha256>.<type>" for your own.
    pub art_src: BTreeMap<String, String>,
    /// Which of those the files on this disk really are. Not the same? Then another computer chose
    /// a new image, and it still has to be downloaded here.
    pub art_here: BTreeMap<String, String>,
    pub module: Option<Module>,

    /// Which storage location it's in. None = the main one.
    pub library: Option<String>,
    /// computer -> seconds played there
    pub playtime: BTreeMap<String, u64>,
    /// Also offer betas, snapshots and nightlies.
    pub prerelease: bool,
    /// Some projects publish those in another repo ("owner/name"). Empty = the same repo.
    pub develop_repo: String,
    /// Don't back up this app's saves.
    pub no_backup: bool,
    /// Don't show your friends that you play this, see discord.rs.
    pub hide_playing: bool,
    /// Save folders the user added: name -> system -> path
    pub save_dirs: BTreeMap<String, BTreeMap<String, String>>,
    /// Save folders and rules from the repo's manifest.
    pub backup: BackupDef,
    /// Files that the module downloaded: "folder/path" -> where from
    pub fetched: BTreeMap<String, Timed<Fetched>>,
    /// Use its own controller layout from Steam, see layouts.rs. Only for this computer.
    pub own_layout: bool,
    /// Keep the app's files in its own folder? None = yes, the normal choice.
    pub contained: Option<bool>,
    /// How this app can be told to do that, from the manifest.
    pub data: DataDef,
    /// Where it is if you had it before OpenClient, from the manifest.
    pub before: BeforeDef,
    /// What goes in the backup: "folder/world" -> yes or no. Missing = not decided yet.
    pub backup_items: BTreeMap<String, Timed<bool>>,
    /// The shelf that the side repo gives this app, and the one for its tiles. Empty = it doesn't say.
    pub shelf: String,
    pub tiles_shelf: String,
    /// The shelf you chose yourself. Always wins.
    pub own_shelf: Option<String>,
    /// What changed in the module, from the side repo: the text of its CHANGELOG.md.
    pub changelog: String,
    /// Set for a tile that a module added: it starts another box with extra options.
    pub shortcut: Option<Shortcut>,
    /// Only for your own programs, on this computer: the folder of the whole program, if you chose another one than usual.
    pub program_dir: Option<String>,
    /// Only for your own programs, on this computer: you moved the original into OpenClient's folder, so it may be the only one. See moving.rs.
    pub moved_in: bool,
    /// This computer keeps a copy of the whole program in the backup, since this moment. See programs.rs.
    pub keeps_program: Option<i64>,
    /// system -> the copy in the backup
    pub programs: BTreeMap<String, Timed<ProgramCopy>>,
    /// When the settings last changed, so that sync knows which computer has the newest ones.
    pub changed_at: i64,
}

/// A whole program in the backup. No `device` = there was one, but it's gone.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProgramCopy {
    pub device: String,
    /// The name of that computer.
    pub by: String,
    pub size: u64,
    pub sha: String,
    /// Changes when the program itself changes.
    pub print: String,
    /// What it needs to start: "windows", "flash", or "" for the system it was made on. See `kind_of` in own.rs.
    pub kind: String,
}

/// A file that a module downloaded. It can be downloaded again, so backups skip it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Fetched {
    pub root: String,
    pub path: String,
    pub url: String,
    pub sha256: String,
    /// A note from the module to itself, so it knows how to get this file again.
    #[serde(rename = "ref")]
    pub reference: Value,
    pub gone: bool,
}

/// OpenClient adds the key as `header` to requests for `hosts`, and to nothing else.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SecretDef { pub title: String, pub header: String, pub hosts: Vec<String> }

/// A tile on the main page for something inside another app, like one Minecraft instance.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Shortcut { pub parent: String, /** What the module itself calls it. */ pub key: String, pub title: String, pub subtitle: String,
    /** The series it belongs to, see collections.rs. Keep it in front of `args`: then `Timed::merge` prefers it over the same tile from an older OpenClient. */
    #[serde(skip_serializing_if = "String::is_empty")] pub collection: String,
    pub args: Vec<String>,
    /** What to look for on SteamGridDB. Empty = the same as the app itself. */ pub artwork: String }

/// The "data" part of openclient-repo.json. {data} is the app's own data folder.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DataDef {
    pub args: Vec<String>, pub env: BTreeMap<String, String>,
    /// system -> values that differ there, like a shorter folder on Windows, where a path can have 259 characters.
    pub os_env: BTreeMap<String, BTreeMap<String, String>>,
    /// Put `args` after everything else, for apps that want a file to open first.
    pub args_last: bool,
    /// Options that make a game fill the screen, for when you play from Steam's Big Picture or Gaming Mode.
    pub fullscreen: Vec<String>,
    /// On Linux Steam puts its own layer between a game and the graphics chip, for its menu. Since December 2026 some
    /// programs crash in there. True: this app starts without it. In Gaming Mode Steam's menu doesn't need it.
    pub no_steam_layer: bool,
    /// On a Steam Deck a program can read the buttons directly, around Steam. Then your presses still go to the game while
    /// Steam's menu is open. True: when you play through Steam, this app only sees the controller that Steam makes.
    pub only_steam_pad: bool,
    /// On Windows Steam turns a controller into a keyboard, until it starts a game itself. True: Steam starts this app,
    /// also when you opened OpenClient without Steam. That needs OpenClient or the app in Steam's library.
    pub through_steam: bool,
    pub find: Vec<FindDef>,
    /// Small settings files that must be next to the program itself: path -> text.
    pub files: BTreeMap<String, String>,
    /// Only one can be open. Do you open a tile while it's open? Then close it first, and start it again with that tile.
    pub alone: bool,
}

/// The "before" part of openclient-repo.json: where to find this app if it was already on the computer.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct BeforeDef {
    /// system -> folders with saves and settings. The same layout as {data}.
    pub folders: BTreeMap<String, Vec<FromTo>>,
    /// Not worth moving, like "Cache/**".
    pub skip: Vec<String>,
    /// Files to compare one setting at a time, see settings.rs
    pub settings: SettingsDef,
    /// system -> what it's called when it's installed, see before.rs
    pub programs: BTreeMap<String, Vec<String>>,
}

/// Which settings to ask about when an old app moves in. Always .ini or .cfg files.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SettingsDef {
    /// Inside {data}, like "Config/*.ini"
    pub files: Vec<String>,
    /// "Section/Key" of settings that never come along, like the size of a window.
    pub ignore: Vec<String>,
    /// Files where a whole section is one choice, like the buttons of one controller.
    pub together: Vec<String>,
    /// "Section/Key" -> what it is in plain words
    pub names: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct FromTo { pub from: String, /** A folder inside {data}. Empty = {data} itself. */ pub to: String }

/// Files of another game that this app needs, and the setting in the app's own .ini file for where they are.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct FindDef {
    pub title: String,
    /// Sets of files that must all be in the folder, best set first.
    pub has: Vec<Vec<String>>,
    /// The settings file, inside {data}.
    pub file: String,
    pub section: String,
    pub key: String,
    /// system -> older copies of the same settings file
    pub before: BTreeMap<String, Vec<String>>,
    /// system -> more folders to look in. Steam and GOG are always searched.
    pub folders: BTreeMap<String, Vec<String>>,
}

/// One kind of thing to choose separately in the backup, like every world.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ItemDef {
    pub title: String,
    /// The folder of one item, like "*/saves/*".
    #[serde(rename = "match")]
    pub pattern: String,
}

/// Downloads that the app keeps a list of, in a folder next to them. What's on such a list can be downloaded
/// again. What isn't, you added yourself, and that belongs in the backup.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ByHand {
    /// Like "*/mods/*.jar"
    #[serde(rename = "match")]
    pub pattern: String,
    /// The folder with the lists, like ".index".
    pub lists: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct OwnGames {
    /// One of the module's "paths".
    pub folder: String,
    /// Like "**/*.iso"
    pub include: Vec<String>,
}

/// The "backup" part of openclient-repo.json.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct BackupDef {
    /// name -> system -> list of paths. The first one that exists is used.
    pub folders: BTreeMap<String, BTreeMap<String, Vec<String>>>,
    /// Only files that match one of these. Empty = everything.
    pub include: Vec<String>,
    pub exclude: Vec<String>,
    pub items: Vec<ItemDef>,
    pub by_hand: Vec<ByHand>,
    /// Games that you own. Never copied by themselves, see games.rs.
    pub own_games: Option<OwnGames>,
    /// Leave out the app's own folder.
    pub skip_app_folder: bool,
}

impl AppBox {
    /// Does this computer already show the image that was chosen?
    pub fn shows_art(&self, kind: &str, src: &str) -> bool {
        self.art_here.get(kind).is_some_and(|s| s == src) && self.artwork.get(kind).is_some_and(|p| std::path::Path::new(p).exists())
    }
    pub fn is_contained(&self) -> bool { self.contained.unwrap_or(true) }
    /// Changes what we look for on SteamGridDB. Images that are already there stay.
    pub fn look_for(&mut self, name: &str) {
        if self.sgdb_for.as_deref() != Some(name) { self.sgdb_id = None; self.sgdb_for = Some(name.into()); }
        self.sgdb_name = name.into();
    }
    /// You answered which one it is on SteamGridDB. None = it isn't there.
    pub fn is_on_sgdb(&mut self, game: Option<i64>) {
        self.sgdb_id = game;
        self.no_art = game.is_none();
        self.ask_art = false;
    }
    pub fn played(&self) -> u64 { self.playtime.values().sum() }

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
    /// It was on, but turned off because something changed. Waiting for a new approval.
    pub changed: bool,
    pub settings: Value,
}

impl Module {
    /// Stands for exactly this code with exactly these permissions. The same on every computer.
    pub fn fingerprint(&self) -> String {
        crate::installer::sha256(format!("{}\n{}", self.code_sha256, serde_json::to_string(&self.def).unwrap_or_default()).as_bytes())
    }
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
    /// Keys the user fills in, like for a website's API. The module can use them but never sees them.
    pub secrets: BTreeMap<String, SecretDef>,
    /// Replaces menu sounds: name -> .wav or .ogg file in the repo
    pub sounds: BTreeMap<String, String>,
    /// The Launch button sends this action to the module, which then starts the app itself. Empty = just start it.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub launch: String,
    /// For a browser: OpenClient sends the address of a link to the module with this action, instead of using your normal browser.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub links: String,
    /// For a browser: how it downloads something without a window. See handover.rs.
    #[serde(skip_serializing_if = "DownloadDef::is_empty")]
    pub download: DownloadDef,
    /// Folders for the Folders tab, with a name that people understand. `root` is one of `paths`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<FolderDef>,
    /// Helper programs that come with the app. See tools.rs.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub tools: BTreeMap<String, ToolDef>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DownloadDef {
    /// Instead of `data.args`. "{profile}" is an empty folder for this download. The address comes last.
    pub args: Vec<String>,
    /// Files for that folder: name -> text. "{to}" between quotes is the folder for the download.
    pub files: BTreeMap<String, String>,
}
impl DownloadDef { fn is_empty(&self) -> bool { self.args.is_empty() && self.files.is_empty() } }

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ToolDef {
    /// What it does, for the screen where you allow it: "Change your saves".
    pub title: String,
    /// These always go first, so the module can't use it for anything else.
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    /// system -> where it is, next to the app's program or inside its AppImage
    pub paths: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct FolderDef { pub title: String, pub root: String, /** Inside that folder. Empty = the folder itself. */ pub path: String }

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
    /// A list of other repos to choose from.
    #[serde(default)]
    pub apps: Vec<AppHint>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct AppHint { pub repo: String, pub name: String, pub author: String, pub summary: String, pub platforms: Vec<String>, pub shelf: String }

#[derive(Clone, Debug, Deserialize)]
pub struct ManifestEntry {
    pub id: String,
    pub kind: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// One short line for the module browser.
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub author: String,
    /// A file in the repo with what changed, like "my-game/CHANGELOG.md".
    #[serde(default)]
    pub changelog: String,
    /// "linux", "windows", "macos". Empty = everywhere.
    #[serde(default)]
    pub platforms: Vec<String>,
    /// "games", "media" or "apps": where this app goes, and where its tiles go.
    #[serde(default)]
    pub shelf: String,
    #[serde(default)]
    pub tiles_shelf: String,
    #[serde(default)]
    pub steamgriddb: SgdbHint,
    pub source: Option<Source>,
    pub module: Option<ModuleDef>,
    #[serde(default)]
    pub backup: BackupDef,
    #[serde(default)]
    pub data: DataDef,
    #[serde(default)]
    pub before: BeforeDef,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct SgdbHint {
    pub game_name: Option<String>,
    pub steamgriddb_id: Option<i64>,
}

/// A project's own website that tells in JSON what the newest version is.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Feed {
    pub url: String,
    pub develop_url: String,
    /// Downloads may only come from these sites.
    pub hosts: Vec<String>,
    /// The page to show people.
    pub page: String,
    /// What the parts are called in the JSON.
    pub version: String,
    pub date: String,
    pub files: String,
    pub file_url: String,
    /// For a page that only tells the version: the address of the file for each system, like "windows_x86_64".
    pub links: BTreeMap<String, Link>,
    /// A list with the SHA-256 of every file of that version.
    pub sums: String,
    /// Every version has its own link, and you paste it. See pasted.rs.
    pub paste: Option<Paste>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Paste {
    /// A pattern for the name of the file, with _ for spaces. Anything else is refused.
    pub file: String,
    /// The link to begin with.
    pub start: String,
}

/// "{version}" in here becomes the newest version.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Link {
    pub url: String,
    /// What to call the file. An installer that is really a 7z can be unpacked if its name here ends with .7z.
    pub name: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Source {
    #[serde(rename = "type")]
    pub kind: String,
    pub repo: String,
    #[serde(default)]
    pub asset_match: BTreeMap<String, String>,
    /// Where develop versions are published, if that's another repo.
    #[serde(default)]
    pub develop_repo: Option<String>,
    #[serde(default)]
    pub feed: Option<Feed>,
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
