//! How did a program end? A game that stops all of a sudden often can't write down why itself. The system does know: it
//! tells which "signal" ended the program, and on Linux it counts how often it stopped something because the memory was full.

use serde_json::{json, Value};

pub struct Watch { stopped: Option<u64>, lowest: Option<u64>, looks: u32 }

impl Watch {
    pub fn new() -> Self { Watch { stopped: stopped_for_memory(), lowest: free_mb(), looks: 0 } }
    /// Called twice a second while the game is open. Looks once in two seconds.
    pub fn look(&mut self) {
        self.looks += 1;
        if self.looks % 4 == 0 { self.lowest = self.lowest.zip(free_mb()).map(|(a, b)| a.min(b)); }
    }
    /// `code` and `signal`: what the system says. Nothing, when Steam closed the game for us.
    pub fn result(&self, code: Option<i32>, signal: Option<i32>, secs: u64) -> Value {
        let memory = stopped_for_memory().zip(self.stopped).is_some_and(|(now, then)| now > then);
        json!({ "how": how(code, signal, memory), "code": code, "signal": signal, "secs": secs, "lowest": self.lowest, "time": crate::model::now() })
    }
}

/// Some programs write to a file of their own when there's no terminal, and nothing to us. This reads along.
pub struct OwnLog { path: std::path::PathBuf, since: std::time::SystemTime, at: u64, rest: Vec<u8> }

impl OwnLog {
    pub fn new(path: std::path::PathBuf) -> Self { OwnLog { path, since: std::time::SystemTime::now() - std::time::Duration::from_millis(50), at: 0, rest: vec![] } }
    /// The new lines since the last time.
    pub fn lines(&mut self) -> Vec<String> {
        use std::io::{Read, Seek, SeekFrom};
        let Ok(mut f) = std::fs::File::open(&self.path) else { return vec![] };
        let Ok(m) = f.metadata() else { return vec![] };
        // Still the one of last time.
        if !m.modified().is_ok_and(|t| t >= self.since) { return vec![] }
        // It started a new one.
        if m.len() < self.at { self.at = 0; self.rest.clear(); }
        let mut new = vec![];
        if f.seek(SeekFrom::Start(self.at)).is_err() || f.take(1 << 20).read_to_end(&mut new).is_err() { return vec![] }
        self.at += new.len() as u64;
        self.rest.extend(new);
        let Some(end) = self.rest.iter().rposition(|b| *b == b'\n') else { return vec![] };
        let done: Vec<u8> = self.rest.drain(..=end).collect();
        String::from_utf8_lossy(&done).lines().map(str::to_string).collect()
    }
}

/// "ok", "memory" (the system stopped it because there was none left), "crash", "stopped" (from outside, like Steam's menu) or "error".
fn how(code: Option<i32>, signal: Option<i32>, memory: bool) -> &'static str {
    // A start script passes on the signal of its program as 128 and the number of it.
    let signal = signal.or(code.filter(|c| (129..=159).contains(c)).map(|c| c - 128));
    match (code, signal) {
        (Some(0), _) | (None, None) => "ok",
        (_, Some(9)) if memory => "memory",
        (_, Some(4 | 5 | 6 | 7 | 8 | 11)) => "crash",
        (_, Some(_)) => "stopped",
        // On Windows a crash is a number that starts with 0xC0.
        (Some(c), _) if (c as u32) >> 24 == 0xC0 => "crash",
        _ => "error",
    }
}

pub fn in_words(v: &Value) -> String {
    let what = match v["how"].as_str().unwrap_or("") { "memory" => ": the memory was full", "crash" => ": it crashed", "stopped" => ": something stopped it", "error" => " with an error", _ => "" };
    let nr = v["signal"].as_i64().map(|s| format!(" (signal {s})")).or(v["code"].as_i64().filter(|c| *c != 0).map(|c| format!(" ({c})"))).unwrap_or_default();
    let low = v["lowest"].as_u64().map(|m| format!(". Lowest free memory: {m} MB")).unwrap_or_default();
    format!("Closed after {} s{what}{nr}{low}", v["secs"])
}

fn number(text: &str, name: &str) -> Option<u64> { text.lines().find_map(|l| l.strip_prefix(name))?.split_whitespace().next()?.parse().ok() }
fn stopped_for_memory() -> Option<u64> { number(&std::fs::read_to_string("/proc/vmstat").ok()?, "oom_kill ") }
fn free_mb() -> Option<u64> { number(&std::fs::read_to_string("/proc/meminfo").ok()?, "MemAvailable:").map(|kb| kb / 1024) }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_how_a_program_ended() {
        assert_eq!(how(Some(0), None, false), "ok");
        assert_eq!(how(None, Some(11), false), "crash");
        assert_eq!(how(Some(139), None, false), "crash", "through a start script");
        assert_eq!(how(None, Some(9), true), "memory");
        assert_eq!(how(None, Some(9), false), "stopped");
        assert_eq!(how(Some(143), None, false), "stopped");
        assert_eq!(how(Some(1), None, false), "error");
        assert_eq!(how(Some(0xC0000005u32 as i32), None, false), "crash", "Windows");
        assert_eq!(how(None, None, false), "ok", "Steam closed it");
        assert_eq!(number("MemTotal: 5 kB\nMemAvailable:   2048 kB\n", "MemAvailable:"), Some(2048));
        assert_eq!(in_words(&json!({ "how": "crash", "signal": 11, "code": null, "secs": 128, "lowest": 900 })), "Closed after 128 s: it crashed (signal 11). Lowest free memory: 900 MB");
        assert_eq!(in_words(&json!({ "how": "ok", "signal": null, "code": 0, "secs": 5, "lowest": null })), "Closed after 5 s");
    }

    #[test]
    fn reads_along_in_the_log_of_a_program() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("own.log");
        std::fs::write(&p, "from last time\n").unwrap();
        std::fs::File::options().write(true).open(&p).unwrap().set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(60)).unwrap();
        let mut l = OwnLog::new(p.clone());
        assert!(l.lines().is_empty(), "an old one doesn't count");
        std::fs::write(&p, "one\ntw").unwrap();
        assert_eq!(l.lines(), ["one"]);
        std::fs::write(&p, "one\ntwo\nthree\n").unwrap();
        assert_eq!(l.lines(), ["two", "three"]);
        std::fs::write(&p, "new\n").unwrap();
        assert_eq!(l.lines(), ["new"], "started again");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn asks_the_system() {
        use std::{os::unix::process::ExitStatusExt, process::Command};
        let mut w = Watch::new();
        for _ in 0..4 { w.look(); }
        assert!(w.lowest.unwrap() > 0 && w.stopped.is_some());
        let s = Command::new("sh").args(["-c", "kill -SEGV $$"]).status().unwrap();
        assert_eq!(w.result(s.code(), s.signal(), 1)["how"], "crash");
    }
}
