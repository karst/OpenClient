// The one place where the UI talks to Rust. Each function here matches a #[tauri::command] in src-tauri/src/lib.rs.
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

type Asset = { name: string; size: number };
export type Settings = { args: string; env: Record<string, string>; cwd: string; auto_update: boolean; runner: string; executable: string | null; /** From Steam's Big Picture on Windows. "" = automatic */ window: string };
export type Appearance = { tint: string | null; radius: number; show_badges: boolean; /** Only for tiles that a module added. */ show_title: boolean };
export type ArtKind = "grid" | "hero" | "logo" | "icon";
type Installed = { version: string; asset: string; sha256: string; verified: boolean; executable: string | null; develop: boolean };
type ModuleInfo = {
  def: { permissions: string[]; settings_schema: unknown; sounds: Record<string, string>; launch?: string; /** The action for a link, if this app is a browser. */ links?: string };
  code_sha256: string;
  enabled: boolean;
  changed: boolean;
  settings: Record<string, unknown>;
  explained: { id: string; title: string; details: string[] }[];
  /** Names of your other computers where you turned on exactly this module. */
  elsewhere: string[];
};
export type ShelfId = "games" | "media" | "apps";
/** One setting of an app. No key = a whole section, no section either = the whole file. */
export type SettingPick = { file: string; section: string; key: string };
export type Diff = SettingPick & { title: string; now: string | null; other: string | null };
export type LatestSave = { time: number; device: string | null } | null;
export type Box = {
  id: string; repo_id: string; kind: string; name: string; description: string; source: string | null; feed: { hosts: string[]; page: string; develop_url: string; /** You paste the link of every new version. */ paste?: unknown } | null; copying: string[];
  sgdb_name: string; sgdb_id: number | null; /** You said that SteamGridDB doesn't have it. */ no_art: boolean; /** We don't know which one it is there, so we ask. */ ask_art: boolean;
  latest: { tag: string } | null; file: string | null; files: Asset[];
  installed: Installed | null; previous: Installed | null; skipped: string | null;
  library: string | null; folder: string | null; played: number; prerelease: boolean; develop_repo: string; pinned_tag: string | null;
  /** This app was on the computer before, outside of OpenClient. */
  old: { folders: string[]; files: number; size: number; both: number; new: number; settings: number; programs: { id: string; name: string; version: string; how: "silent" | "ask" | "hand" }[] } | null; old_asked: boolean;
  /** Can you still choose from the settings of a move you did? And does this app have settings we can compare? */
  old_redo: boolean; old_settings: boolean;
  own_layout: boolean; contained: boolean; data_folder: string; data_used: boolean; has_files: boolean;
  secrets?: { name: string; title: string; saved: boolean }[];
  shortcut: { parent: string; key: string; title: string; subtitle: string } | null;
  /** Goes up when another app changed a folder that this one shares. */
  touched?: number;
  no_backup: boolean; /** Friends don't see that you play this. */ hide_playing: boolean; save_dirs: Record<string, Record<string, string>>; save_folders: string[];
  favorite: boolean; added_at: number; last_played: number | null;
  settings: Settings; appearance: Appearance; artwork: Partial<Record<ArtKind, string>>; module: ModuleInfo | null;
  has_update: boolean; busy: boolean; running: boolean;
  /** From the backup, as of the last sync. device null = made by an older OpenClient, which didn't say. */
  latest_save: LatestSave;
  /** The text of the module's CHANGELOG.md. "" = it has none. */
  changelog: string;
  /** You pressed Launch, and we don't see the game yet. */
  starting: boolean;
  /** Your browser is downloading it, and OpenClient installs it as soon as it's complete. */
  waiting: boolean;
  /** Only for a program that you added yourself (kind "own"): its full path. null = not here yet, or it's a copy from the backup. */
  program: string | null; keeps_program: number | null;
  /** The game itself is in OpenClient's folder. `moved_in`: and it's the original, not a copy from the backup. */
  inside: boolean; moved_in: boolean; /** Its saves are in OpenClient's folder too, like those of a Flash game. */ saves_inside: boolean; program_kind: "" | "windows" | "flash";
  /** The copy of the whole program in the backup that works on this computer. It can come from another system. */
  copy_here: { from: string; by: string; size: number; kind: string; mine: boolean } | null;
  /** system -> the copy of the whole program in the backup. No device = it's gone. */
  programs: Record<string, { time: number; value: { device: string; by: string; size: number } }>;
  /** Where it goes on the main page. null = nobody knows, so we ask. */
  on_shelf: ShelfId | null;
  /** The id of the collection it's in. */
  collection: string | null;
};
/** One cover for several games, see src-tauri/src/collections.rs. `auto`: a module made it, and nobody changed it yet. `cover` null = made of the covers in it. */
export type Collection = { id: string; name: string; shelf: ShelfId | null; cover: string | null; order: string[]; auto: boolean };
/** Where an app is downloaded from, in plain words. */
export const origin = (b: Box) => b.feed ? b.feed.hosts[0] : b.source ? place(b.source) : "this computer";
/** "owner/repo" is on GitHub, other sites have a whole link: "https://codeberg.org/owner/repo". */
export const place = (repo: string) => (repo.includes("://") ? repo.split("://")[1] : `github.com/${repo}`);
export const site = (repo: string) => place(repo).split("/")[0];
/** How a repo is written everywhere: as above, with the version it stays on. */
export const fullName = (r: Pick<Repo, "host" | "owner" | "name" | "git_ref">) => `${r.host ? `https://${r.host}/` : ""}${r.owner}/${r.name}${r.git_ref ? `@${r.git_ref}` : ""}`;
/** Did you add this program yourself, from this computer? */
export const isOwn = (b: Box) => b.kind === "own";
export type ProgramInfo = { keeps: boolean; backup: boolean; size?: number; files?: number; folder?: string; problem?: string; copy?: { by: string; mine: boolean; size: number; time: number; there: boolean } };
/** An unpacked disc. `installed`: where an installer puts a game, if that's a special place. */
export type Disc = { folder: string; installed: string | null; programs: { path: string; setup: boolean }[] };
/** A site that didn't let OpenClient search. */
export type SiteProblem = { site: string; text: string };
/** A project found on a Git site. `repo` is the whole link. */
export type Hit = { repo: string; name: string; author: string; about: string; stars: number };
export type Repo = { id: string; /** null = GitHub */ host: string | null; owner: string; name: string; git_ref: string | null; mode: string; title: string; error: string | null; entries: Offered[]; apps: Suggested[] };
/** Another repo that a side repo suggests. */
export type Suggested = { repo: string; name: string; author: string; about: string; here: boolean };
/** One line in the module browser. `id` is the box that it becomes. */
export type Offered = { id: string; name: string; author: string; about: string; module: boolean; here: boolean };
export type State = { boxes: Box[]; collections: Collection[]; repos: Repo[]; os: string; keys: { sgdb: boolean; github: boolean }; checkOnStart: boolean; /** Show what you play in Discord. */ discord: boolean; /** Open links with a browser from a module, if there is one. */ links: boolean; lastCheck: number | null;
  syncing: SyncStep; backupLimit: number; backupKeys: boolean; containedChoice: boolean;
  /** Can OpenClient bring an open game back to the front on this system? */
  canResume: boolean; oldRules: { same: "ask" | "newest" | "mine"; folder: "ask" | "bin" | "delete" | "leave" };
  /** OpenClient's own files: settings and covers. */
  home: { path: string; usual: boolean };
  libraries: { id: string; path: string }[]; libraryDefault: string;
  sound: { on: boolean; volume: number; set: string };
  steam: { on: boolean; found: boolean; /** Room for Steam's menu over OpenClient. Only on Windows. */ layer: boolean | null; /** Steam starts games with their own entry, so friends see the name. Only on Windows. */ names: boolean | null; /** Is there a Windows Start menu here? */ startMenu: boolean };
  /** Is there a controller, or is this a Steam Deck? */
  controller: boolean;
  /** folder is DRIVE when it goes to your Google account. */
  backup: { folder: string | null; last: SyncStatus | null; google: { ready: boolean; account: string | null } };
  app: { version: string; tests: boolean; canUpdate: boolean; byHand: boolean; update: { tag: string; size: number; page: string } | null };
};
type SyncStatus = { time: number; error?: string; up?: number; down?: number; conflicts?: string[]; waiting?: number; lost?: string[]; skipped?: string[]; ask?: Ask[] };
export type Item = { id: string; title: string; size: number; files: number; on: boolean | null };
export type Ask = { box: string; name: string; item: Item };
export type Backup = { found: boolean; repos?: number; apps?: { id: string; name: string; playtime: number; installed: boolean; latest_save?: LatestSave; /** A program that isn't from a Git site. */ own: boolean; /** Size of the copy that works here, if there is one. */ program: number | null; program_from?: string | null; saves: number; size: number }[]; devices?: { name: string; os: string; time: number }[];
  /** Your own games in the backup, and per app what has to happen before they can come here. */
  games?: { box: string; path: string; size: number }[]; needs?: Record<string, { need: "" | "app" | "module" | "folder"; here: string[] }> };
export type Preview =
  | { mode: "manifest"; id: string; title: string; entries: Offered[]; apps: number }
  | { mode: "bare"; title: string; /** null = GitHub */ site: string | null; tag: string; assets: Asset[]; suggested: string | null; shelf: ShelfId | null };
export type Game = { id: number; name: string };
export type Image = { id: number; url: string; thumb: string };
export type Offer = { sha256: string; title: string; from: string; url: string; pinned: boolean; command: string; content: string };

/** What the sync is doing. done and total are bytes. */
export type SyncStep = false | { step: "look" } | { step: "check"; name: string } | { step: "up" | "down"; files: number; done: number; total: number };

/** What a project wrote about one release. `yours` = the version you have. */
export type Note = { tag: string; date: string; prerelease: boolean; text: string; yours: boolean };

export type Battery = { percent: number; charging: boolean };

export const DRIVE = "gdrive:";

/** `behind`: Steam has to restart before it knows the newest games. `added`: you added it to Steam yourself. `gone`: not in Steam anymore. */
export interface StartMenu {
  me: boolean; behind: boolean; /** Still finding pictures for the tiles. */ looking: boolean; /** null = no Start11 here. `group`: null = this style of Start11 has no groups. `restart`: Start11 sees the changes after the desktop restarts. */
  start11: { pictures: boolean; group: boolean | null; restart: boolean } | null; /** Is there a SteamGridDB key? */ key: boolean;
  games: { id: string; name: string; added: boolean; on: boolean; gone: boolean }[];
}

export const api = {
  state: () => invoke<State>("get_state"),
  screenKeyboard: (place: [number, number, number, number], lines: boolean, pad: boolean) => invoke<void>("screen_keyboard", { place, lines, pad }),
  battery: () => invoke<Battery | null>("battery"),
  edit: (id: string, patch: { settings?: Settings; appearance?: Appearance; favorite?: boolean; module_settings?: unknown; no_backup?: boolean; hide_playing?: boolean; contained?: boolean; shelf?: ShelfId; save_dirs?: Box["save_dirs"] }) => invoke<void>("edit_box", { id, patch }),
  /** "off": this system doesn't need our help for this. */
  steamHas: (id: string) => invoke<"yes" | "no" | "off">("steam_has", { id }),
  addToSteam: (id: string, restart: boolean) => invoke<void>("add_to_steam", { id, restart }),
  openLayout: (id: string) => invoke<void>("open_layout", { id }),
  ownLayout: (id: string, on: boolean) => invoke<void>("own_layout", { id, on }),
  setCheckOnStart: (on: boolean) => invoke<void>("set_check_on_start", { on }),
  setKey: (which: "sgdb" | "github", value: string) => invoke<string>("set_key", { which, value }),
  preview: (input: string) => invoke<Preview>("preview_repo", { input }),
  searchSites: (query: string) => invoke<{ hits: Hit[]; problems: SiteProblem[] }>("search_sites", { query }),
  openSearch: (site: string, query: string) => invoke<void>("open_search", { site, query }),
  ownAdd: (path: string, name: string, shelf: ShelfId, saves: string | null) => invoke<string>("own_add", { path, name, shelf, saves }),
  ownLocate: (id: string, path: string) => invoke<void>("own_locate", { id, path }),
  /** What belongs to a program? `broad`: its folder also holds other things. */
  ownLook: (path: string) => invoke<{ kind: Box["program_kind"]; folder: string | null; broad: boolean }>("own_look", { path }),
  /** Returns a remark if something is left for you to do. */
  ownMoveIn: (id: string) => invoke<string | null>("own_move_in", { id }),
  ownMoveOut: (id: string, folder: string) => invoke<string>("own_move_out", { id, folder }),
  discOpen: (name: string, path: string) => invoke<Disc>("disc_open", { name, path }),
  discRun: (name: string, program: string) => invoke<void>("disc_run", { name, program }),
  discClose: (name: string) => invoke<void>("disc_close", { name }),
  programInfo: (id: string) => invoke<ProgramInfo>("program_info", { id }),
  folders: (id: string) => invoke<{ title: string; hint: string; path: string }[]>("folders", { id }),
  /** null = a folder of OpenClient itself. */
  openFolder: (id: string | null, path: string) => invoke<void>("open_folder", { id, path }),
  programFolder: (id: string, path: string) => invoke<void>("program_folder", { id, path }),
  programKeep: (id: string, on: boolean) => invoke<void>("program_keep", { id, on }),
  programSave: (id: string) => invoke<void>("program_save", { id }),
  programGet: (id: string, library?: string) => invoke<void>("program_get", { id, library }),
  releaseNotes: (id: string) => invoke<Note[]>("release_notes", { id }),
  openProject: (id: string) => invoke<void>("open_project", { id }),
  openPage: (input: string) => invoke<void>("open_page", { input }),
  add: (input: string, asset?: string, name?: string, shelf?: ShelfId) => invoke<void>("add_repo", { input, asset, name, shelf }),
  pickModule: (repo: string, id: string) => invoke<void>("pick_module", { repo, id }),
  unpickModule: (id: string) => invoke<void>("unpick_module", { id }),
  /** `deleteGame`: also if the game itself is in OpenClient's folder. */
  removeRepo: (id: string, deleteGame = false) => invoke<void>("remove_repo", { id, deleteGame }),
  check: (repo?: string) => invoke<string[]>("check_updates", { repo }),
  updateAll: () => invoke<string[]>("update_all"),
  install: (id: string, library?: string) => invoke<void>("install_box", { id, library }),
  pasteLink: (id: string, text: string) => invoke<string>("paste_link", { id, text }),
  stopWaiting: (id: string) => invoke<void>("stop_waiting", { id }),
  pasteFile: (id: string, path: string) => invoke<string>("paste_file", { id, path }),
  setDevelop: (id: string, on: boolean, repo?: string) => invoke<void>("set_develop", { id, on, repo }),
  move: (id: string, library: string) => invoke<void>("move_box", { id, library }),
  missingHome: () => invoke<string | null>("missing_home"),
  missingHomeSolve: (fresh: boolean) => invoke<void>("missing_home_solve", { fresh }),
  moveHome: (path: string | null, existing: boolean) => invoke<boolean>("move_home", { path, existing }),
  libraryAdd: (path: string) => invoke<void>("library_add", { path }),
  libraryDefault: (id: string) => invoke<void>("library_default", { id }),
  libraryRemove: (id: string) => invoke<void>("library_remove", { id }),
  cloudFolders: () => invoke<{ name: string; path: string }[]>("cloud_folders"),
  cloudApps: () => invoke<{ id: string; name: string; direct: boolean }[]>("cloud_apps"),
  cloudPage: (id: string) => invoke<void>("cloud_page", { id }),
  cloudInstall: (id: string) => invoke<void>("cloud_install", { id }),
  beforeLook: (id: string) => invoke<void>("before_look", { id }),
  beforeScan: () => invoke<string[]>("before_scan"),
  beforeLater: (id: string) => invoke<void>("before_later", { id }),
  beforeRules: (same: string, folder: string) => invoke<void>("before_rules", { same, folder }),
  beforeMove: (id: string, files: boolean, same: string, folder: string, programs: string[], take: SettingPick[]) => invoke<string[]>("before_move", { id, files, same, folder, programs, take }),
  beforeSettings: (id: string, redo: boolean) => invoke<{ old: boolean; list: Diff[] }>("before_settings", { id, redo }),
  beforeRedo: (id: string, take: SettingPick[]) => invoke<void>("before_redo", { id, take }),
  beforeReset: (id: string) => invoke<void>("before_reset", { id }),
  containedChoice: (change: boolean) => invoke<void>("contained_choice", { switch: change }),
  backupItems: (id: string) => invoke<Item[]>("backup_items", { id }),
  backupChoose: (id: string, item: string, on: boolean) => invoke<void>("backup_choose", { id, item, on }),
  backupLimit: (mb: number) => invoke<void>("backup_limit", { mb }),
  backupInspect: (folder: string) => invoke<Backup>("backup_inspect", { folder }),
  cloudWant: (ids: string[]) => invoke<void>("cloud_want", { ids }),
  cloudGame: (id: string, path: string) => invoke<void>("cloud_game", { id, path }),
  cloudGamesFolder: (id: string) => invoke<boolean>("cloud_games_folder", { id }),
  backupSet: (folder: string | null) => invoke<void>("backup_set", { folder }),
  backupForgetLost: () => invoke<void>("backup_forget_lost"),
  backupKeys: (on: boolean) => invoke<void>("backup_keys", { on }),
  modulesLikeElsewhere: (ids: [string, string][], on: boolean) => invoke<void>("modules_like_elsewhere", { ids, on }),
  backupNow: () => invoke<void>("backup_now"),
  backupScan: () => invoke<void>("backup_scan"),
  googleSignIn: () => invoke<string>("google_sign_in"),
  googleCancel: () => invoke<void>("google_cancel"),
  googleSignOut: () => invoke<void>("google_sign_out"),
  playSound: (name: string) => invoke<void>("play_sound", { name }),
  setSound: (patch: { on?: boolean; volume?: number; set?: string }) => invoke<void>("set_sound", patch),
  moduleDelete: (id: string, root: string, paths: string[]) => invoke<void>("module_delete", { id, root, paths }),
  setModuleKey: (id: string, name: string, value: string) => invoke<void>("set_module_key", { id, name, value }),
  agreeOwnGames: () => invoke<void>("agree_own_games"),
  trust: (id: string) => invoke<void>("trust_box", { id }),
  removeShortcut: (id: string) => invoke<void>("remove_shortcut", { id }),
  /** Finds or makes the collection with this name. Gives its id. */
  collectionAdd: (name: string, games: string[]) => invoke<string>("collection_add", { name, games }),
  /** null = loose on the shelf. */
  collectionPlace: (games: string[], to: string | null) => invoke<void>("collection_place", { games, to }),
  collectionChange: (id: string, patch: { name?: string; shelf?: ShelfId; order?: string[] }) => invoke<void>("collection_change", { id, patch }),
  collectionCover: (id: string, from: { url?: string; path?: string }) => invoke<void>("collection_cover", { id, ...from }),
  collectionRemove: (id: string) => invoke<void>("collection_remove", { id }),
  setTestBuilds: (on: boolean) => invoke<void>("set_test_builds", { on }),
  /** In your normal browser. */
  openLink: (url: string) => invoke<void>("open_link", { url }),
  setLinks: (on: boolean) => invoke<void>("set_links", { on }),
  setDiscord: (on: boolean) => invoke<void>("set_discord", { on }),
  setSteamNames: (on: boolean) => invoke<void>("set_steam_names", { on }),
  startMenu: () => invoke<StartMenu>("start_menu"),
  /** "me" is OpenClient itself. */
  startTiles: () => invoke<void>("start_tiles"),
  setStart11: (what: "pictures" | "group", on: boolean) => invoke<void>("set_start11", { what, on }),
  restartDesktop: () => invoke<void>("restart_desktop"),
  setStartMenu: (ids: string[], on: boolean) => invoke<void>("set_start_menu", { ids, on }),
  setSteamLayer: (on: boolean) => invoke<void>("set_steam_layer", { on }),
  setInSteam: (on: boolean) => invoke<void>("set_in_steam", { on }),
  appCheck: () => invoke<void>("app_check"),
  appUpdate: () => invoke<void>("app_update"),
  rollback: (id: string) => invoke<void>("rollback_box", { id }),
  uninstall: (id: string, wipe: boolean) => invoke<void>("uninstall_box", { id, wipe }),
  launch: (id: string, confirmed: boolean) => invoke<boolean>("launch_box", { id, confirmed }),
  resume: (id: string) => invoke<void>("resume_box", { id }),
  forceClose: (id: string) => invoke<void>("force_close", { id }),
  chooseFile: (id: string, asset: string) => invoke<void>("choose_file", { id, asset }),
  launchOptions: (id: string) => invoke<{ executables: string[]; runners: { id: string; name: string }[] }>("launch_options", { id }),
  /** Which one it is on SteamGridDB. null = it isn't there. */
  artChoose: (id: string, game: number | null) => invoke<void>("art_choose", { id, game }),
  artSearch: (name: string) => invoke<Game[]>("art_search", { name }),
  artImages: (game: number, kind: ArtKind) => invoke<Image[]>("art_images", { game, kind }),
  artSet: (id: string, kind: ArtKind, from: { url?: string; path?: string; game?: number }) => invoke<void>("art_set", { id, kind, ...from }),
  moduleEnable: (id: string, on: boolean, sha256: string) => invoke<void>("module_enable", { id, on, sha256 }),
  music: (what: string, to: number) => invoke<void>("music", { what, to }),
  getFfmpeg: (id: string) => invoke<void>("get_ffmpeg", { id }),
  moduleRpc: (id: string, method: string, params: unknown) => invoke<unknown>("module_rpc", { id, method, params }),
  runScript: (sha256: string) => invoke<void>("run_script", { sha256 }),
};

/** A module that isn't about an app, like a sound set. It lives in the settings and not in your library. */
export const standalone = (b: Box) => !!b.module && !b.source;

export const fileUrl = (path: string) => convertFileSrc(path);
export const moduleUrl = (id: string) => convertFileSrc(id, "ocmod");
