//! Which programs belong to a game: the one we started, and everything that one started. A launcher often starts the real
//! game and then closes itself, so this looks again and again and remembers what it saw.

use std::{collections::HashMap, time::{Duration, Instant}};

/// Linux: a word that we give the game along. Everything it starts gets it too, also what Wine and Proton start in a
/// roundabout way.
pub const MARK: &str = "OPENCLIENT_GAME";
/// A game may open a web page, or ask Steam something. Those aren't the game, so never close or resize them.
const OTHERS: [&str; 13] = ["chrome", "chromium", "msedge", "firefox", "firefox-bin", "brave", "opera", "vivaldi", "vivaldi-bin", "zen", "steam", "steamwebhelper", "openclient"];

fn other(name: &str) -> bool { let n = name.to_lowercase(); OTHERS.contains(&n.strip_suffix(".exe").unwrap_or(&n)) }

/// `birth` tells two programs apart that got the same number after each other.
struct Program { id: u32, parent: u32, name: String, birth: u64, marked: bool }
struct Member { seen: Instant, birth: Option<u64> }
/// `mark`: the word on Linux. On a Mac: the place of the app, because the system starts it there and not we.
pub struct Family { members: HashMap<u32, Member>, mark: String }

impl Family {
    pub fn new(program: u32, mark: &str) -> Self { Family { members: HashMap::from([(program, Member { seen: Instant::now(), birth: None })]), mark: mark.into() } }
    /// What was started before OpenClient itself closed. Only works with a mark, so not on Windows.
    pub fn left(mark: &str) -> Self { let mut f = Family { members: HashMap::new(), mark: mark.into() }; if !mark.is_empty() { f.look(); } f }
    pub fn open(&self) -> bool { self.members.values().any(|m| m.birth.is_some()) }
    pub fn has(&self, id: u32) -> bool { self.members.contains_key(&id) }
    #[cfg(windows)]
    pub fn is_empty(&self) -> bool { self.members.is_empty() }

    pub fn look(&mut self) { if let Some(all) = programs(&self.mark) { self.update(all); } }

    fn update(&mut self, mut all: Vec<Program>) {
        let me = std::process::id();
        all.retain(|p| p.id > 4 && p.id != me);
        let now = Instant::now();
        for p in &all {
            let Some(m) = self.members.get_mut(&p.id) else { continue };
            if m.birth.is_some_and(|b| b != p.birth) { self.members.remove(&p.id); continue } // another program with an old number
            *m = Member { seen: now, birth: Some(p.birth) };
        }
        loop {
            // Did you open a browser yourself? Then what it starts of itself does belong to it: on Windows, Firefox is two programs.
            let own = |p: &Program| all.iter().any(|q| q.id == p.parent && self.has(q.id) && q.name.eq_ignore_ascii_case(&p.name));
            let new: Vec<(u32, u64)> = all.iter().filter(|p| !self.has(p.id) && (p.marked || self.has(p.parent)) && (!other(&p.name) || own(p))).map(|p| (p.id, p.birth)).collect();
            if new.is_empty() { break }
            self.members.extend(new.into_iter().map(|(id, b)| (id, Member { seen: now, birth: Some(b) })));
        }
        // Forget a closed program, but not right away: its game may just be starting.
        self.members.retain(|_, m| m.seen.elapsed() < Duration::from_secs(10));
    }

    /// Asks them to close, so they can save what they need. A program that hangs doesn't listen to this.
    pub fn ask_to_close(&mut self) {
        self.look();
        for id in self.members.iter().filter(|(_, m)| m.birth.is_some()).map(|x| *x.0) {
            #[cfg(unix)]
            let _ = std::process::Command::new("kill").args(["-TERM", &id.to_string()]).stderr(std::process::Stdio::null()).status();
            // Without /F, Windows only closes its windows.
            #[cfg(windows)]
            { use std::os::windows::process::CommandExt; let _ = std::process::Command::new("taskkill").args(["/PID", &id.to_string()]).creation_flags(0x0800_0000).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status(); }
        }
    }

    /// Stops all of them, right now. They may start each other again, so it looks a few times. False = something stayed open.
    pub fn stop(&mut self) -> bool {
        for _ in 0..10 {
            let start = Instant::now();
            self.look();
            let open: Vec<u32> = self.members.iter().filter(|(_, m)| m.birth.is_some() && m.seen >= start).map(|x| *x.0).collect();
            if open.is_empty() { return true }
            kill(&open);
            std::thread::sleep(Duration::from_millis(200));
        }
        false
    }
}

#[cfg(target_os = "linux")]
fn programs(mark: &str) -> Option<Vec<Program>> {
    let word = format!("{MARK}={mark}").into_bytes();
    Some(std::fs::read_dir("/proc").ok()?.flatten().filter_map(|e| {
        let id = e.file_name().to_str()?.parse().ok()?;
        let stat = String::from_utf8_lossy(&std::fs::read(e.path().join("stat")).ok()?).into_owned();
        // "123 (a name) S 1 ...": the name can have spaces and brackets in it.
        let (name, rest) = (stat[stat.find('(')? + 1..stat.rfind(')')?].to_string(), stat[stat.rfind(')')? + 1..].split_whitespace().collect::<Vec<_>>());
        if matches!(rest.first()?, &"Z" | &"X") { return None }
        let marked = !mark.is_empty() && std::fs::read(e.path().join("environ")).is_ok_and(|v| v.split(|b| *b == 0).any(|x| x == word));
        Some(Program { id, parent: rest.get(1)?.parse().ok()?, name, birth: rest.get(19)?.parse().ok()?, marked })
    }).collect())
}

#[cfg(target_os = "macos")]
fn programs(mark: &str) -> Option<Vec<Program>> {
    let out = std::process::Command::new("ps").args(["-axww", "-o", "pid=,ppid=,lstart=,command="]).env("LC_ALL", "C").output().ok()?;
    // "123 1 Fri Dec 25 15:05:01 2026 /Applications/Game.app/..."
    Some(String::from_utf8_lossy(&out.stdout).lines().filter_map(|l| {
        let mut parts = l.split_whitespace();
        let (id, parent) = (parts.next()?.parse().ok()?, parts.next()?.parse().ok()?);
        let born: Vec<&str> = parts.by_ref().take(5).collect();
        let command = parts.collect::<Vec<_>>().join(" ");
        let birth = born.join(" ").bytes().fold(7u64, |h, b| h.wrapping_mul(31).wrapping_add(b as u64));
        let name = command.split(" -").next()?.rsplit('/').next()?.to_string();
        Some(Program { id, parent, name, birth, marked: !mark.is_empty() && command.starts_with(mark) })
    }).collect())
}

#[cfg(windows)]
fn programs(_mark: &str) -> Option<Vec<Program>> {
    use windows::Win32::{Foundation::CloseHandle, System::Diagnostics::ToolHelp::*};
    unsafe {
        let all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let (mut p, mut list) = (PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() }, vec![]);
        let mut more = Process32FirstW(all, &mut p).is_ok();
        while more {
            let name = String::from_utf16_lossy(&p.szExeFile).split('\0').next().unwrap_or("").to_string();
            // On Windows the parent never changes, so that's enough to tell them apart.
            list.push(Program { id: p.th32ProcessID, parent: p.th32ParentProcessID, name, birth: p.th32ParentProcessID as u64, marked: false });
            more = Process32NextW(all, &mut p).is_ok();
        }
        let _ = CloseHandle(all);
        Some(list)
    }
}

#[cfg(unix)]
fn kill(ids: &[u32]) {
    let _ = std::process::Command::new("sh").args(["-c", "kill -9 \"$@\" 2>/dev/null", "sh"]).args(ids.iter().map(u32::to_string)).status();
}
#[cfg(windows)]
fn kill(ids: &[u32]) {
    use windows::Win32::{Foundation::CloseHandle, System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE}};
    for id in ids { unsafe { if let Ok(h) = OpenProcess(PROCESS_TERMINATE, false, *id) { let _ = TerminateProcess(h, 1); let _ = CloseHandle(h); } } }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(id: u32, parent: u32, name: &str, birth: u64) -> Program { Program { id, parent, name: name.into(), birth, marked: false } }

    #[test]
    fn follows_a_launcher_to_its_game_and_leaves_others_alone() {
        let mut f = Family::new(100, "");
        f.update(vec![p(100, 1, "launcher", 1), p(101, 100, "game", 2), p(102, 101, "Firefox.exe", 3), p(103, 102, "tab", 4), p(200, 1, "other", 5)]);
        assert!(f.has(101) && !f.has(102) && !f.has(103) && !f.has(200));
        f.update(vec![p(101, 1, "game", 2), p(104, 101, "helper", 6)]);
        assert!(f.has(101) && f.has(104), "the launcher closed, the game is still ours");
        f.update(vec![p(101, 1, "something else", 9)]);
        assert!(!f.has(101), "another program got the same number");
    }

    #[test]
    fn a_browser_that_you_opened_yourself() {
        let mut f = Family::new(100, "");
        f.update(vec![p(100, 1, "firefox.exe", 1), p(101, 100, "Firefox.exe", 2), p(102, 101, "firefox.exe", 3), p(103, 101, "steam.exe", 4), p(200, 1, "firefox.exe", 5)]);
        assert!(f.has(101) && f.has(102), "the window is in the second program");
        assert!(!f.has(103) && !f.has(200), "your normal Firefox stays out of it");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn stops_everything_a_game_started() {
        use std::process::Command;
        // Like Wine does: the real game is started in a roundabout way, so it no longer belongs to what we started.
        let mut c = Command::new("sh").args(["-c", "(setsid sleep 71 &) ; sleep 72; true"]).env(MARK, "test-stop").spawn().unwrap();
        let mut other = Command::new("sleep").arg("73").spawn().unwrap();
        std::thread::sleep(Duration::from_millis(400));
        let mut f = Family::new(c.id(), "test-stop");
        f.look();
        assert_eq!(f.members.len(), 3);
        assert!(f.stop());
        assert!(!c.wait().unwrap().success());
        assert!(other.try_wait().unwrap().is_none(), "something else stays open");
        let _ = other.kill();
        let _ = other.wait();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn finds_what_was_left_running() {
        let mut c = std::process::Command::new("sleep").arg("74").env(MARK, "test-left").spawn().unwrap();
        std::thread::sleep(Duration::from_millis(200));
        assert!(!Family::left("").open() && !Family::left("test-nobody").open());
        let mut f = Family::left("test-left");
        assert!(f.open() && f.stop());
        assert!(!c.wait().unwrap().success());
        assert!(!Family::left("test-left").open());
    }

    #[cfg(windows)]
    #[test]
    fn stops_everything_a_game_started() {
        use std::process::{Command, Stdio};
        let mut c = Command::new("cmd").args(["/c", "ping -n 60 127.0.0.1 >nul & echo x"]).stdout(Stdio::null()).spawn().unwrap();
        std::thread::sleep(Duration::from_secs(2));
        let mut f = Family::new(c.id(), "");
        f.look();
        assert!(f.members.len() >= 2, "cmd and ping");
        assert!(f.stop());
        assert!(!c.wait().unwrap().success());
    }
}
