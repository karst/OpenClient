//! Finds and starts programs: directly, through Wine, or through Proton.

use crate::model::{AppBox, DataDef, OS};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
};

type R<T> = Result<T, String>;

#[derive(Serialize)]
pub struct Runner { pub id: String, pub name: String }

/// Everything that can start a program on this computer.
pub fn runners() -> Vec<Runner> {
    let mut v = vec![Runner { id: "native".into(), name: "Native".into() }];
    if OS != "linux" { return v }
    if on_path("wine").is_some() {
        v.push(Runner { id: "wine".into(), name: "Wine".into() });
    }
    for steam in steam_dirs() {
        for dir in ["steamapps/common", "compatibilitytools.d"] {
            for e in fs::read_dir(steam.join(dir)).into_iter().flatten().flatten() {
                let script = e.path().join("proton");
                if script.is_file() {
                    let id = fs::canonicalize(&script).unwrap_or(script).to_string_lossy().into_owned();
                    if !v.iter().any(|r| r.id == id) {
                        v.push(Runner { id, name: e.file_name().to_string_lossy().into_owned() });
                    }
                }
            }
        }
    }
    v
}

/// The best one for a Windows program: Proton Experimental, or else the newest Proton, or else Wine.
pub fn for_windows(all: Vec<Runner>) -> Option<String> {
    let rank = |r: &Runner| {
        let n: Vec<u64> = r.name.split(|c: char| !c.is_ascii_digit()).filter_map(|n| n.parse().ok()).collect();
        (r.id != "wine", r.name.starts_with("Proton") && r.name.contains("Experimental"), r.name.starts_with("Proton "), n)
    };
    all.into_iter().filter(|r| r.id != "native").max_by_key(rank).map(|r| r.id)
}

pub fn steam_dirs() -> Vec<PathBuf> {
    let Some(h) = std::env::var_os("HOME").map(PathBuf::from) else { return vec![] };
    [".local/share/Steam", ".steam/steam", ".var/app/com.valvesoftware.Steam/.local/share/Steam"]
        .iter().map(|p| h.join(p)).filter(|p| p.is_dir()).collect()
}

pub fn on_path(name: &str) -> Option<PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH")?).map(|d| d.join(name)).find(|p| p.is_file())
}

/// Programs inside an unpacked app, best guess first.
pub fn find_executables(root: &Path, repo_name: &str) -> Vec<String> {
    fn walk(root: &Path, dir: &Path, depth: i32, want: &str, out: &mut Vec<(i32, String)>) {
        if depth > 5 { return }
        for e in fs::read_dir(dir).into_iter().flatten().flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_lowercase();
            let bundle = OS == "macos" && name.ends_with(".app");
            if e.file_type().is_ok_and(|t| t.is_dir()) && !bundle {
                walk(root, &p, depth + 1, want, out);
                continue;
            }
            let exe = name.ends_with(".exe");
            if !(bundle || name.ends_with(".appimage") || exe || (OS != "windows" && is_unix_program(&p, &name))) { continue }
            let mut s = 20 - depth * 2;
            let plain: String = name.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
            if plain.starts_with(want) { s += 10 } else if plain.contains(want) { s += 6 }
            if ["unins", "crash", "setup", "redist", "updater", "helper"].iter().any(|x| name.contains(x)) { s -= 30 }
            if exe && OS != "windows" { s -= 15 } // only useful with Wine or Proton
            if let Ok(rel) = p.strip_prefix(root) {
                out.push((s, rel.to_string_lossy().replace('\\', "/")));
            }
        }
    }
    let want: String = repo_name.to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let mut v = vec![];
    walk(root, root, 0, &want, &mut v);
    v.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    v.into_iter().map(|x| x.1).take(50).collect()
}

/// A real program (ELF / Mach-O) or a start script. Some zips lose the "executable" flag,
/// so look at the first bytes of the file instead.
fn is_unix_program(p: &Path, name: &str) -> bool {
    use std::io::Read;
    if name.contains(".so") || name.ends_with(".dylib") || name.ends_with(".o") { return false }
    let mut b = [0u8; 4];
    let Ok(mut f) = fs::File::open(p) else { return false };
    if f.read_exact(&mut b).is_err() { return false }
    let elf = &b == b"\x7fELF";
    let mach = [[0xcf, 0xfa, 0xed, 0xfe], [0xca, 0xfe, 0xba, 0xbe]].contains(&b) && !name.ends_with(".class");
    let script = &b[..2] == b"#!" && (name.ends_with(".sh") || !name.contains('.'));
    elf || mach || script
}

/// Joins a path from settings or a manifest to a folder, without letting it leave that folder.
pub fn inside(root: &Path, rel: &str) -> R<PathBuf> {
    // "canonicalize" gives the real location, after following ".." and links.
    let real_root = fs::canonicalize(root).map_err(|_| "That folder doesn't exist.".to_string())?;
    let real = fs::canonicalize(root.join(rel)).map_err(|_| format!("Can't find \"{rel}\"."))?;
    // Return the ordinary path: on Windows the real one starts with \\?\, which some games can't handle.
    if real.starts_with(&real_root) { Ok(root.join(rel)) } else { Err("That path is outside the allowed folder.".into()) }
}

pub fn launch(b: &AppBox, dir: &Path, extra_args: &[String]) -> R<Child> { start(b, command(b, dir, extra_args)?) }

pub fn start(b: &AppBox, mut c: Command) -> R<Child> { c.spawn().map_err(|e| format!("Couldn't start {}: {e}", b.name)) }

/// Steam's own switch. See https://github.com/ValveSoftware/steam-for-linux/issues/13921
const STEAM_LAYER: &str = "DISABLE_VK_LAYER_VALVE_steam_overlay_1";

/// Do we play through Steam, and did Steam make its controller? Without that one, the real buttons have to keep working.
pub fn only_steam_pad(b: &AppBox) -> bool {
    OS == "linux" && b.data.only_steam_pad && (crate::overlay::by_steam() || crate::gaming_mode()) && std::fs::read_to_string("/proc/bus/input/devices").is_ok_and(|t| has_steam_pad(&t))
}
fn has_steam_pad(devices: &str) -> bool { devices.lines().any(|l| l.contains("Vendor=28de Product=11ff")) }
/// For SDL, which most games use for controllers: take Steam's controller, and leave the real buttons of the Deck alone.
/// Steam mostly asks this itself. `ignored` is its own list, and that stays.
fn pad_env(ignored: Option<String>) -> [(&'static str, String); 3] {
    let deck = "0x28de/0x1205";
    let list = match ignored.filter(|l| !l.trim().is_empty()) { Some(l) if l.to_lowercase().contains(deck) => l, Some(l) => format!("{},{deck}", l.trim_end_matches(',')), None => deck.into() };
    [("SDL_GAMECONTROLLER_ALLOW_STEAM_VIRTUAL_GAMEPAD", "1".into()), ("SDL_JOYSTICK_HIDAPI_STEAMDECK", "0".into()), ("SDL_GAMECONTROLLER_IGNORE_DEVICES", list)]
}

/// How to start an app: which program, with which options, and where it keeps its files.
pub fn command(b: &AppBox, dir: &Path, extra_args: &[String]) -> R<Command> {
    let inst = b.installed.as_ref().ok_or("This app isn't installed yet.")?;
    // For your own programs only the place on this computer counts. The other setting may come from the backup.
    let chosen = if b.is_own() { None } else { b.settings.executable.as_ref() };
    let rel = chosen.or(inst.executable.as_ref())
        .ok_or("OpenClient couldn't find a program to start. Pick one in Settings > Program.")?;
    let exe = match b.own_program() {
        Some(p) => { crate::Core::own_there(b)?; crate::own::allow_start(&p); p }
        None => { let p = inside(dir, rel)?; crate::installer::make_executable(&p); p }
    };

    let runner = b.settings.runner.as_str();
    let mut cmd = match runner {
        "native" if OS == "macos" && exe.extension().is_some_and(|e| e == "app") => {
            let mut c = Command::new("open");
            c.arg("-W").arg(&exe).arg("--args");
            c
        }
        "native" => {
            if OS == "linux" && crate::own::kind_of(&exe) == "windows" && runners().len() == 1 {
                return Err("This is a Windows program, and there is no Proton or Wine on this computer yet. In Steam's library, search for Proton Experimental and install it. Then try again.".into());
            }
            if OS != "windows" && exe.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe")) {
                return Err("This is a Windows program. Choose Proton or Wine in Settings > Runner.".into());
            }
            Command::new(&exe)
        }
        "wine" => { let mut c = Command::new("wine"); c.arg(&exe); c }
        proton => {
            if !runners().iter().any(|r| r.id == proton) {
                return Err("That Proton version is gone. Choose another one in Settings > Runner.".into());
            }
            let prefix = dir.parent().unwrap_or(dir).join("proton-prefix");
            fs::create_dir_all(&prefix).map_err(|e| e.to_string())?;
            let mut c = Command::new(proton);
            c.arg("run").arg(&exe).env("STEAM_COMPAT_DATA_PATH", prefix);
            if let Some(s) = steam_dirs().first() { c.env("STEAM_COMPAT_CLIENT_INSTALL_PATH", s); }
            c
        }
    };
    clean_env(&mut cmd);
    // Where the app should keep its files. Sits next to "current", see installer.rs.
    let data = dir.parent().unwrap_or(dir).join("data");
    let fill = |s: &str| s.replace("{data}", &data.to_string_lossy());
    if b.is_contained() || b.settings.args.contains("{data}") { fs::create_dir_all(&data).map_err(|e| format!("Can't make {}: {e}", data.display()))?; }
    let own: Vec<String> = if b.is_contained() { b.data.args.iter().map(|a| fill(a)).collect() } else { vec![] };
    if !b.data.args_last { cmd.args(&own); } else { cmd.args(extra_args); }
    if b.is_contained() {
        cmd.envs(b.data.env.iter().map(|(k, v)| (k, fill(v))));
        cmd.envs(b.data.os_env.get(OS).into_iter().flatten().map(|(k, v)| (k, fill(v))));
        // No instructions from a side repo? Then try the ways that most apps listen to.
        if b.data == (DataDef { fullscreen: b.data.fullscreen.clone(), no_steam_layer: b.data.no_steam_layer, only_steam_pad: b.data.only_steam_pad, through_steam: b.data.through_steam, ..Default::default() }) { for (k, v) in own_folders(OS, runner, &data) { let _ = fs::create_dir_all(&v); cmd.env(k, v); } }
    }
    if b.is_contained() { put_files(&b.data, exe.parent().unwrap_or(dir))?; }
    if OS == "linux" && b.data.no_steam_layer { cmd.env(STEAM_LAYER, "1"); }
    if only_steam_pad(b) { cmd.envs(pad_env(std::env::var("SDL_GAMECONTROLLER_IGNORE_DEVICES").ok())); }
    let args = shell_words::split(&b.settings.args).map_err(|_| "The launch arguments have an unclosed quote.".to_string())?;
    cmd.args(args.iter().map(|a| fill(a))).envs(&b.settings.env);
    // Your own choice in Settings > Environment variables goes first. 0 = do load it.
    if b.settings.env.get(STEAM_LAYER).is_some_and(|v| v.trim() == "0") { cmd.env_remove(STEAM_LAYER); }
    // Some apps, like OpenRCT2, only accept options after the file they should open.
    if !b.data.args_last { cmd.args(extra_args); } else { cmd.args(&own); }
    let cwd = if b.settings.cwd.trim().is_empty() {
        exe.parent().unwrap_or(dir).to_path_buf()
    } else {
        PathBuf::from(b.settings.cwd.trim())
    };
    if !cwd.is_dir() { return Err(format!("The working folder {} doesn't exist.", cwd.display())) }
    cmd.current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    Ok(cmd)
}

/// Settings that an app only reads next to its own program, like the policies of Firefox.
fn put_files(d: &DataDef, dir: &Path) -> R<()> {
    for (path, text) in &d.files {
        if !crate::sync::safe(path) || crate::rpc::is_program(path) || crate::sync::escapes(dir, &dir.join(path)) { return Err(format!("openclient-repo.json: \"{path}\" can't be put next to the program.")) }
        let to = dir.join(path);
        if fs::read_to_string(&to).is_ok_and(|t| t == *text) { continue }
        fs::create_dir_all(to.parent().unwrap_or(dir)).and_then(|_| fs::write(&to, text)).map_err(|e| format!("Can't write {}: {e}", to.display()))?;
    }
    Ok(())
}

/// Environment variables that tell an app where its folders are. Not every app looks at them:
/// on Windows many ask the system instead, and on a Mac there is no such thing.
fn own_folders(os: &str, runner: &str, data: &Path) -> Vec<(&'static str, PathBuf)> {
    match (os, runner) {
        (_, "wine") => vec![("WINEPREFIX", data.join("wine"))],
        ("linux", "native") => vec![("XDG_DATA_HOME", data.join("share")), ("XDG_CONFIG_HOME", data.join("config")), ("XDG_STATE_HOME", data.join("state")), ("XDG_CACHE_HOME", data.join("cache"))],
        ("windows", _) => vec![("APPDATA", data.join("AppData").join("Roaming")), ("LOCALAPPDATA", data.join("AppData").join("Local"))],
        _ => vec![], // Proton already gives every app its own folder
    }
}

/// An AppImage puts /usr/share in front of the list of places with apps, while it's also further on in that list.
/// On a Steam Deck the system then finds its own "Firefox", which only opens Discover, before the one you installed.
/// So when a folder is in there twice, only the last one counts.
fn original_order(dirs: Vec<&str>) -> Vec<&str> {
    let name = |d: &str| d.trim_end_matches('/').to_string();
    dirs.iter().enumerate().filter(|(i, d)| !dirs[i + 1..].iter().any(|later| name(later) == name(d))).map(|(_, d)| *d).collect()
}

/// When OpenClient itself runs as an AppImage, it carries its own libraries.
/// Games must not inherit those, or they may crash.
pub fn clean_env(cmd: &mut Command) {
    let Some(appdir) = std::env::var_os("APPDIR").map(|s| s.to_string_lossy().into_owned()) else { return };
    for (k, v) in std::env::vars() {
        if v.contains(&appdir) {
            let mut rest: Vec<&str> = v.split(':').filter(|p| !p.is_empty() && !p.contains(&appdir)).collect();
            if k == "XDG_DATA_DIRS" { rest = original_order(rest); }
            if rest.is_empty() { cmd.env_remove(k); } else { cmd.env(k, rest.join(":")); }
        }
    }
    for k in ["APPDIR", "APPIMAGE", "ARGV0", "OWD"] { cmd.env_remove(k); }
}

/// Hands a script to a visible terminal, where the user sees what it does and types their own password.
pub fn run_in_terminal(script: &Path) -> R<()> {
    let wrapped = r#"bash "$1"; echo; read -rp "Finished. Press Enter to close. " _"#;
    for (term, flags) in [("konsole", &["-e"][..]), ("gnome-terminal", &["--"][..]), ("xfce4-terminal", &["-x"][..]), ("xterm", &["-e"][..])] {
        if let Some(p) = on_path(term) {
            let mut c = Command::new(p);
            clean_env(&mut c);
            c.args(flags).args(["bash", "-c", wrapped, "openclient"]).arg(script);
            return c.spawn().map(|_| ()).map_err(|e| format!("Couldn't open a terminal: {e}"));
        }
    }
    Err("No terminal program was found, so the script wasn't run.".into())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn a_game_only_sees_the_controller_of_steam() {
        assert!(has_steam_pad("I: Bus=0003 Vendor=28de Product=11ff Version=0001\nN: Name=\"Microsoft X-Box 360 pad 0\"\n"));
        assert!(!has_steam_pad("I: Bus=0003 Vendor=28de Product=1205 Version=0111\nN: Name=\"Valve Software Steam Deck Controller\"\n"));
        let list = |x: Option<&str>| pad_env(x.map(str::to_string))[2].1.clone();
        assert_eq!(list(None), "0x28de/0x1205");
        assert_eq!(list(Some("0x045e/0x028e,")), "0x045e/0x028e,0x28de/0x1205");
        assert_eq!(list(Some("0x28DE/0x1205,0x1/0x2")), "0x28DE/0x1205,0x1/0x2");
    }

    #[test]
    fn finds_your_own_browser_before_the_systems_placeholder() {
        assert_eq!(original_order(vec!["/usr/share", "/home/deck/.local/share/flatpak/exports/share", "/var/lib/flatpak/exports/share", "/usr/local/share", "/usr/share/"]),
            ["/home/deck/.local/share/flatpak/exports/share", "/var/lib/flatpak/exports/share", "/usr/local/share", "/usr/share/"]);
        assert_eq!(original_order(vec!["/usr/share"]), ["/usr/share"]);
    }

    #[test]
    fn starts_dolphin_and_not_its_tools() {
        let t = tempfile::tempdir().unwrap();
        fs::create_dir_all(t.path().join("Dolphin-x64")).unwrap();
        for f in ["DSPTool.exe", "Dolphin.exe", "DolphinTool.exe", "Updater.exe"] { fs::write(t.path().join("Dolphin-x64").join(f), "MZ").unwrap(); }
        assert_eq!(find_executables(t.path(), "dolphin")[0], "Dolphin-x64/Dolphin.exe");
    }

    #[test]
    fn finds_the_main_program() {
        let t = tempfile::tempdir().unwrap();
        for (n, c) in [("bin/OpenRCT2", "#!/bin/sh\n"), ("unins000", "#!/bin/sh\n"), ("readme.txt", "hello"), ("lib/libx.so", "\x7fELF"), ("helper.sh", "#!/bin/sh\n")] {
            let p = t.path().join(n);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, c).unwrap();
        }
        assert_eq!(find_executables(t.path(), "OpenRCT2")[0], "bin/OpenRCT2");
        assert!(!find_executables(t.path(), "OpenRCT2").iter().any(|x| x.contains("libx") || x.contains("readme")));
    }

    #[test]
    fn apps_start_with_their_own_folder() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().join("current");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("game"), "#!/bin/sh\necho \"$XDG_CONFIG_HOME|$*\"\n").unwrap();
        let mut b = AppBox { installed: Some(crate::model::Installed { version: "1".into(), asset: String::new(), sha256: String::new(), verified: true, executable: Some("game".into()), develop: false }), ..Default::default() };
        let run = |b: &AppBox| String::from_utf8(launch(b, &dir, &["--last".into()]).unwrap().wait_with_output().unwrap().stdout).unwrap().trim().to_string();
        let data = t.path().join("data").display().to_string();
        assert_eq!(run(&b), format!("{data}/config|--last"));
        b.data.args = vec!["--dir={data}".into()];
        b.settings.args = "--big".into();
        assert!(run(&b).ends_with(&format!("|--dir={data} --big --last")) && !run(&b).starts_with(&data));
        b.contained = Some(false);
        assert!(run(&b).ends_with("|--big --last"));
    }

    #[test]
    fn settings_next_to_the_program() {
        let t = tempfile::tempdir().unwrap();
        let d = |p: &str| DataDef { files: [(p.to_string(), "{}".to_string())].into(), ..Default::default() };
        put_files(&d("distribution/policies.json"), t.path()).unwrap();
        assert_eq!(fs::read_to_string(t.path().join("distribution/policies.json")).unwrap(), "{}");
        for bad in ["../x.json", "run.sh", "/etc/x"] { assert!(put_files(&d(bad), t.path()).is_err(), "{bad}"); }
    }

    #[test]
    fn paths_stay_inside() {
        let t = tempfile::tempdir().unwrap();
        fs::create_dir(t.path().join("in")).unwrap();
        fs::write(t.path().join("secret"), "").unwrap();
        std::os::unix::fs::symlink(t.path().join("secret"), t.path().join("in/link")).unwrap();
        let root = t.path().join("in");
        assert!(inside(&root, "").is_ok());
        for bad in ["../secret", "/etc/passwd", "link"] { assert!(inside(&root, bad).is_err(), "{bad}"); }
    }
}
