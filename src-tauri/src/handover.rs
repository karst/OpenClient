//! A download that you started in OpenClient's own browser, and that goes on without its window.
//!
//! Some sites only let browsers in. So you press Download in the browser of a module. That browser tells us which file
//! it is, and closes. Then the same browser downloads it, without a window and in a folder of ours, and we show how far
//! it is. It stays a real browser, and the site sees it as one. Nothing here clicks on a page or gets past a check:
//! that part is always yours.

use crate::{family::{Family, MARK}, modnet::route, model::*, now, repos, runner, Core, R};
use serde::Deserialize;
use std::{fs, path::{Path, PathBuf}, process::Stdio, sync::{Arc, Mutex}, time::{Duration, Instant}};

/// What the browser answers.
#[derive(Deserialize)]
pub struct Found { pub url: String, #[serde(default)] pub total: u64, pub at: i64 }

/// What we asked the browser to look for.
pub struct Ask { app: AppBox, dir: PathBuf, start: String, key: String, at: i64 }
impl Ask {
    fn question(&self) -> PathBuf { self.dir.join("download.json") }
    fn answer(&self) -> PathBuf { self.dir.join("download-found.json") }
    /// You pressed Download, and the browser closed.
    pub fn found(&self) -> Option<Found> {
        let f: Found = serde_json::from_slice(&fs::read(self.answer()).ok()?).ok()?;
        (f.at == self.at && self.fits(&f.url)).then_some(f)
    }
    /// The answer comes from a file, so look again if it's really the file that we wanted.
    fn fits(&self, url: &str) -> bool {
        reqwest::Url::parse(url).is_ok() && url.strip_prefix(&self.start).is_some_and(|rest| {
            let digits = rest.chars().take_while(char::is_ascii_digit).count();
            digits > 0 && rest[digits..].starts_with(".mediafire.com/") && rest.contains(&format!("/{}/", self.key))
        })
    }
}
impl Drop for Ask { fn drop(&mut self) { let _ = fs::remove_file(self.question()); let _ = fs::remove_file(self.answer()); } }

/// The browser without a window. It stops when we let go of it.
pub struct Behind { family: Arc<Mutex<Family>>, dir: PathBuf, total: u64, seen: u64, moved: Instant }
impl Drop for Behind { fn drop(&mut self) { self.family.lock().unwrap().stop(); OPEN.lock().unwrap().retain(|f| !Arc::ptr_eq(f, &self.family)); } }
/// So none of them stays behind when OpenClient closes.
static OPEN: Mutex<Vec<Arc<Mutex<Family>>>> = Mutex::new(vec![]);
pub fn stop_all() { for f in OPEN.lock().unwrap().drain(..) { if let Ok(mut f) = f.try_lock() { f.stop(); } } }

/// Without growing for this long, something is wrong.
const STUCK: Duration = Duration::from_secs(90);

fn biggest(dir: &Path) -> u64 { fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| e.metadata().ok()).filter(|m| m.is_file()).map(|m| m.len()).max().unwrap_or(0) }

impl Behind {
    /// How much is there, and how much it will be. None = it stopped.
    pub fn look(&mut self) -> Option<(u64, u64)> {
        let n = biggest(&self.dir);
        if n != self.seen { self.seen = n; self.moved = Instant::now(); }
        if self.moved.elapsed() > STUCK { return None }
        Some((n, self.total.max(n)))
    }
}

/// "{to}" in a file with settings: the folder, written the way JavaScript wants it.
fn settings(text: &str, to: &Path) -> String { text.replace("\"{to}\"", &serde_json::to_string(&to.to_string_lossy()).unwrap_or_default()) }

impl Core {
    /// Asks the browser of a module to pass on this download. None = there is no such browser, so yours does everything.
    pub fn ask_browser(&self, key: &str) -> Option<Ask> {
        let app = self.link_app().filter(|b| b.installed.is_some() && b.module.as_ref().is_some_and(|m| m.enabled && !m.def.download.args.is_empty()))?;
        let dir = self.dir(&app.id).data().join("OpenClient");
        let https = reqwest::Url::parse("https://download/").ok()?;
        let a = Ask { start: route(&https).trim_end_matches('/').into(), key: key.into(), at: now(), dir, app };
        let _ = fs::remove_file(a.answer());
        fs::create_dir_all(&a.dir).ok()?;
        fs::write(a.question(), serde_json::json!({ "start": a.start, "key": a.key, "at": a.at }).to_string()).ok()?;
        Some(a)
    }

    /// `work` is a folder only for this download. The file comes in `work/file`.
    pub fn go_on_behind(&self, a: &Ask, f: &Found, work: &Path) -> R<Behind> {
        let def = a.app.module.as_ref().map(|m| m.def.download.clone()).unwrap_or_default();
        let (to, profile) = (work.join("file"), work.join("profile"));
        let bad = |e: std::io::Error| format!("Can't write in {}: {e}", work.display());
        let _ = fs::remove_dir_all(work);
        for d in [&to, &profile] { fs::create_dir_all(d).map_err(bad)?; }
        for (name, text) in &def.files {
            if !crate::sync::safe(name) || crate::rpc::is_program(name) || name.contains(['/', '\\']) { return Err(format!("openclient-repo.json: \"{name}\" can't be used for the browser.")) }
            fs::write(profile.join(name), settings(text, &to)).map_err(bad)?;
        }
        // The same program, but with a fresh profile, so you can use the browser yourself in the meantime.
        let mut b = a.app.clone();
        b.data.args = def.args.iter().map(|x| x.replace("{profile}", &profile.to_string_lossy())).collect();
        b.settings.args.clear();
        let mark = crate::sync::new_id();
        let mut cmd = runner::command(&b, &self.dir(&b.id).current(), std::slice::from_ref(&f.url))?;
        cmd.env(MARK, &mark).stdout(Stdio::null()).stderr(Stdio::null());
        let mut child = runner::start(&b, cmd)?;
        let family = Arc::new(Mutex::new(Family::new(child.id(), &mark)));
        OPEN.lock().unwrap().push(family.clone());
        std::thread::spawn(move || child.wait());
        Ok(Behind { family, dir: to, total: f.total, seen: 0, moved: Instant::now() })
    }
}

/// What stayed behind when OpenClient closed during a download. Half a file is of no use, and can be big.
pub fn clean(c: &Core) {
    for e in fs::read_dir(c.data.join("downloads")).into_iter().flatten().flatten() {
        if e.file_name().to_string_lossy().ends_with("--browser") && e.file_type().is_ok_and(|t| t.is_dir()) { let _ = fs::remove_dir_all(e.path()); }
    }
    if let Some(b) = c.link_app() { for n in ["download.json", "download-found.json"] { let _ = fs::remove_file(c.dir(&b.id).data().join("OpenClient").join(n)); } }
}

/// The folder for the download of one app, next to where OpenClient's own downloads go.
pub fn work_dir(c: &Core, id: &str) -> PathBuf { c.data.join("downloads").join(format!("{}--browser", repos::slug(id))) }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_goes_on_with_the_file_that_we_asked_for() {
        let t = tempfile::tempdir().unwrap();
        let a = Ask { app: AppBox::default(), dir: t.path().into(), start: "https://download".into(), key: "ar98".into(), at: 7 };
        let say = |url: &str, at: i64| { fs::write(a.answer(), serde_json::json!({ "url": url, "total": 5, "at": at }).to_string()).unwrap(); a.found().is_some() };
        assert!(a.found().is_none());
        assert!(say("https://download2439.mediafire.com/xx/ar98/Game+0.2.zip", 7));
        assert!(!say("https://download2439.mediafire.com/xx/ar98/Game+0.2.zip", 6), "an old answer");
        for bad in ["https://download2439.mediafire.com/xx/other/Game.zip", "https://download2439.evil.com/xx/ar98/Game.zip", "https://download.mediafire.com/xx/ar98/Game.zip", "https://download1.mediafire.com.evil.com/ar98/x", "file:///ar98/x", "--version"] { assert!(!say(bad, 7), "{bad}"); }
        let q = a.question(); fs::write(&q, "{}").unwrap();
        drop(a);
        assert!(!q.exists(), "cleans up");
    }

    #[test]
    fn writes_a_windows_folder_for_javascript() {
        assert_eq!(settings(r#"user_pref("dir", "{to}");"#, Path::new(r"C:\Users\é\x")), r#"user_pref("dir", "C:\\Users\\é\\x");"#);
    }

    #[test]
    fn sees_when_nothing_comes_anymore() {
        let t = tempfile::tempdir().unwrap();
        let mut b = Behind { family: Arc::new(Mutex::new(Family::left(""))), dir: t.path().into(), total: 100, seen: 0, moved: Instant::now() };
        fs::write(t.path().join("a.zip"), "").unwrap();
        fs::write(t.path().join("x.zip.part"), [0; 40]).unwrap();
        assert_eq!(b.look(), Some((40, 100)));
        b.moved = Instant::now().checked_sub(STUCK * 2).unwrap_or(b.moved);
        fs::write(t.path().join("x.zip.part"), [0; 120]).unwrap();
        assert_eq!(b.look(), Some((120, 120)));
    }
}
