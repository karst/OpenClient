//! Small helper programs that come with an app, like one that reads and changes its saves.
//!
//! A module can use one if its side repo names it, and always with the options that are in there first. So a helper that
//! can do ten things only gets to do the one that you allowed. It's part of the app itself: nothing extra is downloaded.

use crate::{model::*, runner, R};
use std::{fs, io::Read, path::{Path, PathBuf}, process::{Command, Stdio}, time::{Duration, Instant}};

const MOST: u64 = 32 << 20;

/// The helper, next to the program. An AppImage is one file with everything inside, so there we take the helper out once.
/// `cache`: a folder for that, for this app.
pub fn find(b: &AppBox, dir: &Path, tool: &ToolDef, cache: &Path) -> R<PathBuf> {
    let rel = tool.paths.get(OS).ok_or("This doesn't work on this system.")?;
    if !crate::sync::safe(rel) { return Err("That path is outside the allowed folder.".into()) }
    let inst = b.installed.as_ref().ok_or("This app isn't installed yet.")?;
    let exe = runner::inside(dir, b.settings.executable.as_ref().or(inst.executable.as_ref()).ok_or("OpenClient couldn't find a program to start.")?)?;
    let packed = exe.extension().is_some_and(|e| e.eq_ignore_ascii_case("appimage"));
    if !packed { return runner::inside(exe.parent().unwrap_or(dir), rel).map_err(|_| format!("{} has no {rel} in this version.", b.name)) }
    let name: String = inst.sha256.chars().chain(inst.version.chars()).filter(|c| c.is_ascii_alphanumeric()).take(40).collect();
    let home = cache.join(if name.is_empty() { "now" } else { &name });
    let out = home.join("squashfs-root").join(rel);
    if !out.is_file() {
        let _ = fs::remove_dir_all(cache); // also the one of an older version
        fs::create_dir_all(&home).map_err(|e| e.to_string())?;
        let mut c = Command::new(&exe);
        runner::clean_env(&mut c);
        c.args(["--appimage-extract", rel]).current_dir(&home).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        let ok = c.status().map_err(|e| format!("Can't open {}: {e}", b.name))?.success();
        if !ok || !out.is_file() { let _ = fs::remove_dir_all(cache); return Err(format!("{} has no {rel} in this version.", b.name)) }
    }
    runner::inside(&home, &format!("squashfs-root/{rel}"))
}

/// Runs it without a window, and gives back what it said. Stops it when it takes too long.
pub fn run(program: &Path, tool: &ToolDef, args: &[String], patience: Duration) -> R<(Option<i32>, String, String)> {
    let mut c = Command::new(program);
    runner::clean_env(&mut c);
    c.args(&tool.args).args(args).envs(&tool.env).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; c.creation_flags(0x0800_0000); }
    let mut child = c.spawn().map_err(|e| format!("Can't start the helper: {e}"))?;
    // Both at once: a full pipe would make it wait forever.
    fn all(r: impl Read + Send + 'static) -> std::thread::JoinHandle<String> { std::thread::spawn(move || { let mut d = vec![]; let _ = r.take(MOST).read_to_end(&mut d); String::from_utf8_lossy(&d).into_owned() }) }
    let (out, err) = (all(child.stdout.take().unwrap()), all(child.stderr.take().unwrap()));
    let start = Instant::now();
    let code = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? { break s.code() }
        if start.elapsed() > patience { let _ = child.kill(); let _ = child.wait(); return Err("The helper took too long, so OpenClient stopped it.".into()) }
        std::thread::sleep(Duration::from_millis(30));
    };
    Ok((code, out.join().unwrap_or_default(), err.join().unwrap_or_default()))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn script(p: PathBuf, text: &str) { fs::create_dir_all(p.parent().unwrap()).unwrap(); fs::write(&p, format!("#!/bin/sh\n{text}\n")).unwrap(); fs::set_permissions(p, fs::Permissions::from_mode(0o755)).unwrap(); }
    fn app(exe: &str) -> AppBox { AppBox { name: "Game".into(), installed: Some(Installed { version: "1".into(), executable: Some(exe.into()), ..Default::default() }), ..Default::default() } }
    fn tool(rel: &str) -> ToolDef { ToolDef { args: vec!["--saves".into()], paths: [(OS.to_string(), rel.to_string())].into(), ..Default::default() } }

    #[test]
    fn runs_the_helper_with_its_fixed_option_first() {
        let t = tempfile::tempdir().unwrap();
        script(t.path().join("game"), "exit 0");
        script(t.path().join("tool/help"), "echo \"$@\"; echo oops >&2; exit 3");
        let d = tool("tool/help");
        let p = find(&app("game"), t.path(), &d, &t.path().join("cache")).unwrap();
        assert_eq!(run(&p, &d, &["a b".into()], Duration::from_secs(5)).unwrap(), (Some(3), "--saves a b\n".into(), "oops\n".into()));
        assert!(find(&app("game"), t.path(), &tool("../x"), t.path()).is_err() && find(&app("game"), t.path(), &tool("gone"), t.path()).is_err());
        script(t.path().join("slow"), "exec sleep 20");
        assert!(run(&t.path().join("slow"), &d, &[], Duration::from_millis(200)).unwrap_err().contains("too long"));
    }

    #[test]
    fn takes_it_out_of_an_appimage_only_once() {
        let t = tempfile::tempdir().unwrap();
        let count = t.path().join("count");
        script(t.path().join("Game.AppImage"), &format!("[ \"$1\" = --appimage-extract ] || exit 9; echo x >> '{}'; mkdir -p squashfs-root/usr/bin; printf '#!/bin/sh\\necho hi' > squashfs-root/$2; chmod +x squashfs-root/$2", count.display()));
        let (cache, d) = (t.path().join("cache"), tool("usr/bin/help"));
        for _ in 0..2 { let p = find(&app("Game.AppImage"), t.path(), &d, &cache).unwrap(); assert_eq!(run(&p, &d, &[], Duration::from_secs(5)).unwrap().1, "hi\n"); }
        assert_eq!(fs::read_to_string(count).unwrap().lines().count(), 1);
    }
}
