//! Updates OpenClient itself. It looks at OpenClient's own GitHub releases, downloads the file for
//! this computer, checks its fingerprint against the one GitHub reports, and puts it in place.

use crate::model::{Asset, Release, OS};
use std::{fs, path::{Path, PathBuf}, process::Command};

type R<T> = Result<T, String>;
pub const REPO: &str = "karst/OpenClient";

/// (major, minor, patch, build). A normal release counts as newer than all its test builds.
type Version = (u32, u32, u32, u32);

/// "v0.2.0", "v0.2.0-dev.31" (from main) or "v0.2.0-test.32" (from another branch).
/// Both kinds share one counter, so the higher number is always the newer build.
pub fn parse(tag: &str) -> Option<Version> {
    let (nums, build) = match tag.strip_prefix('v')?.split_once("-dev.").or(tag[1..].split_once("-test.")) { Some((n, b)) => (n, b.parse().ok()?), None => (&tag[1..], u32::MAX) };
    let mut n = nums.split('.').map(|x| x.parse::<u32>().ok());
    let v = (n.next()??, n.next()??, n.next()??, build);
    n.next().is_none().then_some(v)
}

/// The build number, filled in by GitHub when it builds OpenClient. None = built from source.
pub fn current() -> Option<String> {
    let build = option_env!("OPENCLIENT_BUILD").map(str::to_string)
        .or_else(|| if cfg!(debug_assertions) { std::env::var("OPENCLIENT_BUILD").ok() } else { None })?;
    let tag = if build == "release" { format!("v{}", env!("CARGO_PKG_VERSION")) } else { format!("v{}-{}{build}", env!("CARGO_PKG_VERSION"), if build.contains('.') { "" } else { "dev." }) };
    parse(&tag).map(|_| tag)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind { Setup, Portable, AppImage, Tar, Deb, Dmg }

/// How was this copy of OpenClient installed? That decides which file we need.
pub fn kind() -> Kind {
    match OS {
        "windows" => {
            // The installer always leaves an uninstaller next to the program.
            let installed = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.join("uninstall.exe").exists())).unwrap_or(false);
            if installed { Kind::Setup } else { Kind::Portable }
        }
        "macos" => Kind::Dmg,
        _ if std::env::var_os("APPIMAGE").is_some() => Kind::AppImage,
        _ if std::env::current_exe().is_ok_and(|p| !by_system(&p)) => Kind::Tar,
        _ => Kind::Deb,
    }
}

/// Folders that belong to the system's own package manager. That one does the updates there.
fn by_system(exe: &Path) -> bool { ["/usr", "/opt", "/nix", "/gnu", "/app", "/snap"].iter().any(|d| exe.starts_with(d)) }

fn file_for(assets: &[Asset], kind: Kind, arch: &str) -> Option<Asset> {
    let end = match kind { Kind::Setup => "-setup.exe", Kind::Portable => "-portable.exe", Kind::AppImage => ".appimage", Kind::Tar => ".tar.gz", Kind::Deb => ".deb", Kind::Dmg => ".dmg" };
    let cpu: &[&str] = if arch == "aarch64" { &["aarch64", "arm64"] } else { &["x64", "amd64", "x86_64"] };
    assets.iter().find(|a| { let n = a.name.to_lowercase(); n.ends_with(end) && cpu.iter().any(|c| n.contains(c)) }).cloned()
}

/// The newest release that is newer than `now` and has a file for this computer.
/// `tests`: also look at test builds of unfinished work.
pub fn newer(releases: Vec<Release>, now: &str, kind: Kind, arch: &str, tests: bool) -> Option<(Release, Asset)> {
    let mine = parse(now)?;
    releases.into_iter().filter(|r| tests || !r.tag.contains("-test."))
        .filter_map(|r| Some((parse(&r.tag)?, file_for(&r.assets, kind, arch)?, r)))
        .filter(|(v, ..)| *v > mine).max_by_key(|x| x.0).map(|(_, a, r)| (r, a))
}

/// Puts the downloaded file in place and starts it. After this, OpenClient has to close.
pub fn apply(file: &Path, kind: Kind) -> R<()> {
    let e = |e: std::io::Error| format!("Couldn't put the new version in place: {e}");
    match kind {
        // /P shows only a progress bar, /R starts OpenClient again, /UPDATE keeps your shortcuts.
        Kind::Setup => { Command::new(file).args(["/P", "/R", "/UPDATE"]).spawn().map_err(e)?; }
        Kind::Portable => {
            let exe = std::env::current_exe().map_err(e)?;
            swap(file, &exe)?;
            Command::new(&exe).spawn().map_err(e)?;
        }
        // Only the program is replaced. Your apps can be in the same folder.
        Kind::Tar => {
            let exe = std::env::current_exe().map_err(e)?;
            let out = file.with_extension("unpacked");
            let _ = fs::remove_dir_all(&out);
            fs::create_dir_all(&out).map_err(e)?;
            crate::installer::extract(file, "openclient.tar.gz", &out)?;
            let done = swap(&out.join("OpenClient/openclient"), &exe);
            let _ = fs::remove_dir_all(&out);
            done?;
            Command::new(&exe).spawn().map_err(e)?;
        }
        Kind::AppImage => {
            let me = PathBuf::from(std::env::var_os("APPIMAGE").ok_or("Can't find the AppImage.")?);
            swap(file, &me)?;
            let mut c = Command::new(&me);
            crate::runner::clean_env(&mut c);
            c.spawn().map_err(e)?;
        }
        Kind::Dmg => {
            let exe = std::env::current_exe().map_err(e)?;
            let app = exe.ancestors().find(|p| p.extension().is_some_and(|x| x == "app")).ok_or("Can't find OpenClient.app.")?.to_path_buf();
            let mount = file.with_extension("mounted");
            fs::create_dir_all(&mount).map_err(e)?;
            run(Command::new("hdiutil").args(["attach", "-nobrowse", "-readonly", "-mountpoint"]).arg(&mount).arg(file))?;
            let fresh = app.with_extension("new");
            let _ = fs::remove_dir_all(&fresh);
            let copied = run(Command::new("ditto").arg(mount.join("OpenClient.app")).arg(&fresh));
            let _ = run(Command::new("hdiutil").arg("detach").arg(&mount));
            copied?;
            let old = app.with_extension("old");
            let _ = fs::remove_dir_all(&old);
            fs::rename(&app, &old).map_err(e)?;
            if let Err(x) = fs::rename(&fresh, &app) { let _ = fs::rename(&old, &app); return Err(e(x)) }
            Command::new("open").arg("-n").arg(&app).spawn().map_err(e)?;
        }
        Kind::Deb => return Err("This copy was installed as a system package. Download the new .deb from the release page.".into()),
    }
    Ok(())
}

fn run(c: &mut Command) -> R<()> {
    let o = c.output().map_err(|e| e.to_string())?;
    if o.status.success() { Ok(()) } else { Err(format!("Couldn't open the new version: {}", String::from_utf8_lossy(&o.stderr).trim())) }
}

/// Windows doesn't let you overwrite a running program, but it does let you rename it.
fn swap(new: &Path, target: &Path) -> R<()> {
    let e = |e: std::io::Error| format!("Couldn't replace {}: {e}", target.display());
    let (fresh, old) = (beside(target, "new"), beside(target, "old"));
    fs::copy(new, &fresh).map_err(e)?; // the download may be on another drive, and a rename can't cross drives
    crate::installer::make_executable(&fresh);
    let _ = fs::remove_file(&old);
    fs::rename(target, &old).map_err(e)?;
    if let Err(x) = fs::rename(&fresh, target) { let _ = fs::rename(&old, target); return Err(e(x)) }
    Ok(())
}

fn beside(p: &Path, end: &str) -> PathBuf { let mut s = p.as_os_str().to_owned(); s.push(format!(".{end}")); s.into() }

/// Deletes what the last update left behind.
pub fn clean() {
    let me = std::env::var_os("APPIMAGE").map(PathBuf::from).or_else(|| std::env::current_exe().ok());
    let Some(me) = me else { return };
    let _ = fs::remove_file(beside(&me, "old"));
    if OS == "macos" { if let Some(app) = me.ancestors().find(|p| p.extension().is_some_and(|x| x == "app")) { let _ = fs::remove_dir_all(app.with_extension("old")); } }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rel(tag: &str, files: &[&str]) -> Release {
        let assets = files.iter().map(|n| Asset { name: n.to_string(), url: String::new(), size: 1, digest: None }).collect();
        Release { tag: tag.into(), page: String::new(), assets, prerelease: true, date: String::new() }
    }

    #[test]
    fn finds_the_next_version_for_this_computer() {
        let all = ["OpenClient_0.2.0_x64-setup.exe", "OpenClient_x64-portable.exe", "OpenClient_0.2.0_amd64.AppImage", "OpenClient_0.2.0_amd64.tar.gz"];
        let list = || vec![rel("v0.2.0-dev.9", &all), rel("v0.2.0-dev.12", &all), rel("v0.2.0-test.40", &all), rel("v0.2.0-dev.13", &all[2..])];
        let got = |now, k| newer(list(), now, k, "x86_64", false).map(|(r, a)| (r.tag, a.name));
        assert_eq!(got("v0.2.0-dev.9", Kind::Setup), Some(("v0.2.0-dev.12".into(), all[0].into())), "13 has no Windows file yet");
        assert_eq!(got("v0.2.0-dev.9", Kind::AppImage).unwrap().0, "v0.2.0-dev.13");
        assert_eq!(got("v0.2.0-dev.9", Kind::Tar).unwrap().1, all[3]);
        assert_eq!(got("v0.2.0-dev.12", Kind::Portable), None);
        assert_eq!(got("v0.2.0", Kind::Portable), None, "a normal release is newer than its test builds");
        assert_eq!(got("v0.1.0-dev.99", Kind::Dmg), None);
        let test = |now| newer(list(), now, Kind::Setup, "x86_64", true).map(|(r, _)| r.tag);
        assert_eq!(test("v0.2.0-dev.12").as_deref(), Some("v0.2.0-test.40"));
        assert_eq!(test("v0.2.0-test.40"), None);
        assert_eq!(newer(vec![rel("v0.2.0-dev.41", &all)], "v0.2.0-test.40", Kind::Setup, "x86_64", false).unwrap().0.tag, "v0.2.0-dev.41", "back to normal builds");
    }

    #[test]
    fn leaves_system_folders_alone() {
        assert!(by_system(Path::new("/usr/bin/openclient")) && by_system(Path::new("/opt/openclient/openclient")));
        assert!(!by_system(Path::new("/home/deck/OpenClient/openclient")) && !by_system(Path::new("/home/usr/openclient")));
    }

    #[test]
    fn replaces_the_program_and_keeps_the_old_one() {
        let t = tempfile::tempdir().unwrap();
        let (app, new) = (t.path().join("OpenClient.AppImage"), t.path().join("dl"));
        fs::write(&app, "one").unwrap();
        fs::write(&new, "two").unwrap();
        swap(&new, &app).unwrap();
        assert_eq!(fs::read_to_string(&app).unwrap(), "two");
        assert_eq!(fs::read_to_string(beside(&app, "old")).unwrap(), "one");
    }
}
