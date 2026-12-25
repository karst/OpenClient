//! Lets Steam start a game for us, on Windows.
//!
//! Steam sees everything that OpenClient starts as a part of OpenClient: its menu says "OpenClient", and "Exit game" closes
//! both. If a game has its own entry in Steam's library, there's a nicer way:
//!
//!   1. We write down how to start the game, in a small file: the ticket.
//!   2. We ask Steam to start the entry of the game. That entry starts OpenClient with "--play <game>".
//!   3. That second OpenClient sees the ticket. It opens no window, starts the game, and waits until you're done.
//!   4. We see which program it became, and keep an eye on it as if we started it ourselves.
//!
//! Now the game belongs to its own entry: with its name, its controller layout, and an "Exit game" that leaves us open.
//! If Steam doesn't do it in time, we take the ticket back and start the game ourselves.

use crate::R;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs::{self, File}, io::Read, path::{Path, PathBuf}, process::{Child, Command, Stdio}, sync::{atomic::{AtomicBool, Ordering}, Arc}, time::{Duration, Instant, SystemTime}};

/// How long Steam gets to start it. Normally that takes a few seconds.
const PATIENCE: Duration = Duration::from_secs(20);
/// A ticket that's older than this is left over from something that went wrong.
const FRESH: Duration = Duration::from_secs(120);
/// Steam didn't do it once. Then don't make you wait again until OpenClient restarts.
static GAVE_UP: AtomicBool = AtomicBool::new(false);

fn testing() -> bool { cfg!(debug_assertions) && std::env::var_os("OPENCLIENT_TEST_HANDOFF").is_some() }
pub fn possible() -> bool { (cfg!(windows) || testing()) && !GAVE_UP.load(Ordering::Relaxed) }
/// The ticket for a game without its own entry. Then Steam starts the entry of OpenClient, which has no "--play".
pub const OURS: &str = "_openclient";

#[derive(Serialize, Deserialize)]
struct Ticket { program: String, args: Vec<String>, env: BTreeMap<String, Option<String>>, dir: Option<String> }

impl Ticket {
    /// None: something in it isn't normal text, so it can't go in the file.
    fn of(c: &Command) -> Option<Self> {
        let s = |x: &std::ffi::OsStr| x.to_str().map(str::to_string);
        Some(Ticket {
            program: s(c.get_program())?, args: c.get_args().map(s).collect::<Option<_>>()?, dir: match c.get_current_dir() { Some(d) => Some(s(d.as_os_str())?), None => None },
            env: c.get_envs().map(|(k, v)| Some((s(k)?, match v { Some(v) => Some(s(v)?), None => None }))).collect::<Option<_>>()?,
        })
    }
    fn command(&self) -> Command {
        let mut c = Command::new(&self.program);
        c.args(&self.args);
        for (k, v) in &self.env { match v { Some(v) => c.env(k, v), None => c.env_remove(k) }; }
        if let Some(d) = &self.dir { c.current_dir(d); }
        c
    }
}

/// The files for one game: ".json" is the ticket, ".taken" the same one once it's in use, ".gone" if we took it back.
struct Desk(PathBuf, String);
impl Desk {
    fn new(usual: &Path, id: &str) -> Self { Desk(usual.join("steam-start"), id.into()) }
    fn file(&self, end: &str) -> PathBuf { self.0.join(format!("{}.{end}", self.1)) }
    fn fresh(&self, end: &str) -> bool { fs::metadata(self.file(end)).and_then(|m| m.modified()).is_ok_and(|t| SystemTime::now().duration_since(t).unwrap_or_default() < FRESH) }
    fn clean(&self) { for e in ["json", "taken", "gone", "pid", "end", "log", "new"] { let _ = fs::remove_file(self.file(e)); } }
    /// In one go, so nobody can read half a file.
    fn put(&self, end: &str, text: &str) -> std::io::Result<()> { let new = self.file("new"); fs::write(&new, text)?; fs::rename(new, self.file(end)) }
}

// ---------------------------------------------------------------- the second OpenClient, that Steam started

/// Is there a ticket for us? Then do that, and nothing else. Returns the exit code.
pub fn helper() -> Option<i32> {
    if !cfg!(windows) && !testing() { return None }
    let args: Vec<String> = std::env::args().collect();
    let id = ticket_for(&args)?;
    let test = if cfg!(debug_assertions) { std::env::var_os("OPENCLIENT_DATA").map(PathBuf::from) } else { None };
    serve(&Desk::new(&test.or_else(|| dirs::data_dir().map(|d| d.join("openclient")))?, id))
}

fn ticket_for(args: &[String]) -> Option<&str> {
    match args.iter().position(|a| a == "--play") { Some(i) => args.get(i + 1).map(String::as_str).filter(|id| crate::sync::safe(id)), None => Some(OURS) }
}

fn serve(desk: &Desk) -> Option<i32> {
    if desk.fresh("gone") && (desk.1 != OURS || crate::overlay::by_steam()) { let _ = fs::remove_file(desk.file("gone")); return Some(0) } // too late, the game is already open
    if !desk.fresh("json") { return None } // you chose the game in Steam itself
    // Only one can win this: we take the ticket, or the other OpenClient takes it back.
    fs::rename(desk.file("json"), desk.file("taken")).ok()?;
    let t: Ticket = serde_json::from_str(&fs::read_to_string(desk.file("taken")).ok()?).ok()?;
    let mut c = t.command();
    c.stdin(Stdio::null());
    if let Ok(log) = File::create(desk.file("log")) { if let Ok(two) = log.try_clone() { c.stdout(log).stderr(two); } }
    let mut child = match c.spawn() { Ok(c) => c, Err(e) => { let _ = desk.put("pid", &format!("Couldn't start {}: {e}", t.program)); return Some(1) } };
    let _ = desk.put("pid", &child.id().to_string());
    let ok = child.wait().is_ok_and(|s| s.success());
    let _ = desk.put("end", if ok { "ok" } else { "error" });
    Some(!ok as i32)
}

// ---------------------------------------------------------------- the OpenClient that you see

/// A game that's open, whoever started it.
pub enum Playing { Ours(Child), Steams { id: u32, eye: Eye, desk: PathBuf, log: PathBuf, over: Arc<AtomicBool> } }

impl Playing {
    pub fn id(&self) -> u32 { match self { Playing::Ours(c) => c.id(), Playing::Steams { id, .. } => *id } }
    /// What it writes, for the log.
    pub fn output(&mut self) -> Vec<Box<dyn Read + Send>> {
        match self {
            Playing::Ours(c) => [c.stdout.take().map(|x| Box::new(x) as Box<dyn Read + Send>), c.stderr.take().map(|x| Box::new(x) as _)].into_iter().flatten().collect(),
            Playing::Steams { log, over, .. } => File::open(log).map(|f| Box::new(Tail(f, over.clone())) as Box<dyn Read + Send>).into_iter().collect(),
        }
    }
    /// After it ended: the number and signal that the system gives. Steam doesn't tell us for its own.
    pub fn status(&mut self) -> (Option<i32>, Option<i32>) {
        let Playing::Ours(c) = self else { return (None, None) };
        let Ok(Some(s)) = c.try_wait() else { return (None, None) };
        #[cfg(unix)]
        let signal = std::os::unix::process::ExitStatusExt::signal(&s);
        #[cfg(not(unix))]
        let signal = None;
        (s.code(), signal)
    }
    /// None: still open. Otherwise if it ended well.
    pub fn ended(&mut self) -> Option<bool> {
        match self {
            Playing::Ours(c) => match c.try_wait() { Ok(Some(s)) => Some(s.success()), Err(_) => Some(false), Ok(None) => None },
            Playing::Steams { eye, desk, over, .. } => {
                if eye.open() { return None }
                over.store(true, Ordering::Relaxed);
                // "Exit game" in Steam's menu also closes our helper. Then nobody wrote how it ended, and that's fine.
                std::thread::sleep(Duration::from_millis(300));
                Some(fs::read_to_string(&*desk).map_or(true, |t| t.trim() == "ok"))
            }
        }
    }
}

/// Reads a file that another program is still writing.
struct Tail(File, Arc<AtomicBool>);
impl Read for Tail {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        loop {
            let over = self.1.load(Ordering::Relaxed);
            let n = self.0.read(buf)?;
            if n > 0 || over { return Ok(n) }
            std::thread::sleep(Duration::from_millis(300));
        }
    }
}

/// Watches a program that isn't ours.
#[cfg(windows)]
pub struct Eye(isize);
#[cfg(windows)]
impl Eye {
    fn on(id: u32) -> Self { Eye(unsafe { windows::Win32::System::Threading::OpenProcess(windows::Win32::System::Threading::PROCESS_SYNCHRONIZE, false, id) }.map_or(0, |h| h.0 as isize)) }
    fn open(&self) -> bool { self.0 != 0 && unsafe { windows::Win32::System::Threading::WaitForSingleObject(windows::Win32::Foundation::HANDLE(self.0 as *mut _), 0) } == windows::Win32::Foundation::WAIT_TIMEOUT }
}
#[cfg(windows)]
impl Drop for Eye { fn drop(&mut self) { if self.0 != 0 { unsafe { let _ = windows::Win32::Foundation::CloseHandle(windows::Win32::Foundation::HANDLE(self.0 as *mut _)); } } } }
#[cfg(not(windows))]
pub struct Eye(u32);
#[cfg(not(windows))]
impl Eye {
    fn on(id: u32) -> Self { Eye(id) }
    fn open(&self) -> bool { fs::read_to_string(format!("/proc/{}/stat", self.0)).is_ok_and(|s| !s.rsplit(')').next().unwrap_or("").trim_start().starts_with('Z')) }
}

/// Asks Steam to start it. None: Steam didn't, so do it yourself.
pub fn through_steam(usual: &Path, id: &str, c: &Command, ask: impl FnOnce() -> R<()>) -> R<Option<Playing>> { hand_over(&Desk::new(usual, id), c, ask, PATIENCE) }

fn hand_over(desk: &Desk, c: &Command, ask: impl FnOnce() -> R<()>, patience: Duration) -> R<Option<Playing>> {
    let Some(t) = Ticket::of(c) else { return Ok(None) };
    desk.clean();
    let text = serde_json::to_string(&t).map_err(|e| e.to_string())?;
    if fs::create_dir_all(&desk.0).and_then(|_| desk.put("json", &text)).is_err() { return Ok(None) }
    let start = Instant::now();
    if ask().is_ok() {
        while start.elapsed() < patience && desk.file("json").exists() { std::thread::sleep(Duration::from_millis(100)); }
    }
    if fs::rename(desk.file("json"), desk.file("gone")).is_ok() {
        // The time of a file doesn't change with its name, so write it again: Steam may still come later.
        let _ = desk.put("gone", "");
        GAVE_UP.store(true, Ordering::Relaxed);
        return Ok(None)
    }
    // It's being started. That's quick, but a virus scanner can look at it first.
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(30) {
        if let Ok(text) = fs::read_to_string(desk.file("pid")) {
            let Ok(id) = text.trim().parse() else { return Err(text) };
            return Ok(Some(Playing::Steams { id, eye: Eye::on(id), desk: desk.file("end"), log: desk.file("log"), over: Default::default() }))
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("Steam started it, but nothing opened.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn say(what: &str) -> Command {
        let mut c = if cfg!(windows) { let mut c = Command::new("cmd"); c.args(["/c", &format!("echo %WHO% {what}& ping -n 2 127.0.0.1 >nul& exit 3")]); c } else { let mut c = Command::new("sh"); c.args(["-c", &format!("echo $WHO {what}; sleep 1; exit 3")]); c };
        c.env("WHO", "me").env_remove("NOTHING");
        c
    }

    #[test]
    fn steam_starts_it_and_we_watch() {
        let t = tempfile::tempdir().unwrap();
        let desk = Desk::new(t.path(), "a--b");
        let (dir, mut helper) = (t.path().to_path_buf(), None);
        let mut p = hand_over(&desk, say("hello").current_dir(t.path()), || { helper = Some(std::thread::spawn(move || serve(&Desk::new(&dir, "a--b")))); Ok(()) }, Duration::from_secs(10)).unwrap().expect("through Steam");
        assert!(p.id() > 0);
        assert_eq!(p.ended(), None, "still open");
        let mut out = p.output();
        let read = std::thread::spawn(move || { let mut s = String::new(); out.remove(0).read_to_string(&mut s).unwrap(); s });
        let start = Instant::now();
        let ok = loop { if let Some(ok) = p.ended() { break ok } assert!(start.elapsed() < Duration::from_secs(20)); std::thread::sleep(Duration::from_millis(50)); };
        assert!(!ok, "it said there was an error");
        assert_eq!(read.join().unwrap().trim(), "me hello");
        assert_eq!(helper.unwrap().join().unwrap(), Some(1));
        assert_eq!(serve(&desk), None, "a ticket works only once");
    }

    #[test]
    fn finds_the_right_ticket() {
        let f = |a: &[&str]| ticket_for(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>()).map(str::to_string);
        assert_eq!(f(&["OpenClient.exe"]).as_deref(), Some(OURS));
        assert_eq!(f(&["OpenClient.exe", "--play", "a--b"]).as_deref(), Some("a--b"));
        assert_eq!((f(&["OpenClient.exe", "--play"]), f(&["OpenClient.exe", "--play", "../x"])), (None, None));
    }

    #[test]
    fn steam_is_too_late_or_cannot_start_it() {
        let t = tempfile::tempdir().unwrap();
        let desk = Desk::new(t.path(), "x");
        assert!(hand_over(&desk, &say("x"), || Ok(()), Duration::from_millis(300)).unwrap().is_none());
        assert_eq!(serve(&desk), Some(0), "doesn't start it a second time");
        assert_eq!(serve(&desk), None, "but later on, it opens like normal");
        let dir = t.path().to_path_buf();
        let e = hand_over(&desk, &Command::new("/not/there"), || { std::thread::spawn(move || serve(&Desk::new(&dir, "x"))); Ok(()) }, Duration::from_secs(10)).err().unwrap();
        assert!(e.starts_with("Couldn't start"), "{e}");
    }
}
