//! Shows in Discord what you play, with its name and picture. That's called "rich presence".
//!
//! The Discord app on your computer listens to a "pipe": a file that two programs use to talk to each other. We send it
//! small messages: two numbers (the kind of message and its length), and then text in JSON. No login is needed.
//! We only connect while something is open. When it closes, we hang up, and Discord shows nothing.

use serde_json::{json, Value};
use std::{io::{self, ErrorKind, Read, Write}, sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender}, time::{Duration, Instant}};

/// OpenClient's number at Discord. It isn't a secret: it only says which app is talking.
const APP: &str = "1586186804091031574";
/// Discord isn't open, or was closed? Then look again after this long.
const AGAIN: Duration = Duration::from_secs(15);

const HELLO: u32 = 0;
const MESSAGE: u32 = 1;
const BYE: u32 = 2;
const PING: u32 = 3;
const PONG: u32 = 4;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Show {
    pub name: String,
    /// The address of a picture on the web. Discord can't see files on your computer.
    pub image: Option<String>,
    /// When it started, in milliseconds since 1970.
    pub since: i64,
    /// The number of its program, so that Discord knows which one it is.
    pub program: u32,
}

/// Everything that's open now. The last one is what your friends see.
#[derive(Default)]
pub struct Open(Vec<(String, Show)>);
impl Open {
    pub fn add(&mut self, id: &str, s: Show) { self.remove(id); self.0.push((id.into(), s)); }
    pub fn remove(&mut self, id: &str) { self.0.retain(|x| x.0 != id); }
    /// The picture was found a bit later. False = it's closed already.
    pub fn picture(&mut self, id: &str, since: i64, url: String) -> bool {
        self.0.iter_mut().find(|x| x.0 == id && x.1.since == since).map(|x| x.1.image = Some(url)).is_some()
    }
    pub fn top(&self) -> Option<Show> { self.0.last().map(|x| x.1.clone()) }
}

/// Runs in the background, so that OpenClient never has to wait for Discord.
pub struct Discord(Sender<Option<Show>>);
impl Discord {
    pub fn start() -> Self { Self::with(connect, AGAIN) }
    fn with<P: Pipe>(connect: impl Fn() -> Option<P> + Send + 'static, again: Duration) -> Self {
        let (tx, rx) = channel();
        std::thread::spawn(move || work(rx, connect, again));
        Discord(tx)
    }
    /// None = show nothing.
    pub fn show(&self, s: Option<Show>) { let _ = self.0.send(s); }
}

fn work<P: Pipe>(rx: Receiver<Option<Show>>, connect: impl Fn() -> Option<P>, again: Duration) {
    let (mut want, mut line, mut tried): (Option<Show>, Option<Line<P>>, Option<Instant>) = (None, None, None);
    loop {
        // Nothing to show? Then there's nothing to do until something starts.
        let news = if want.is_none() { rx.recv().map_err(|_| RecvTimeoutError::Disconnected) } else { rx.recv_timeout(Duration::from_secs(1).min(again)) };
        let mut new = false;
        match news {
            Ok(s) => { new = s != want; want = s; }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }
        let Some(show) = &want else {
            if let Some(mut l) = line.take() { let _ = l.set(None); let _ = l.send(BYE, &json!({})); }
            tried = None;
            continue;
        };
        // Is Discord still there?
        if line.as_mut().is_some_and(|l| l.listen().is_err()) { line = None; }
        if line.is_none() && tried.is_none_or(|t| t.elapsed() >= again) {
            tried = Some(Instant::now());
            line = connect().and_then(|p| Line::open(p).ok());
            new = line.is_some();
        }
        if new && line.as_mut().is_some_and(|l| l.set(Some(show)).is_err()) { line = None; }
    }
}

/// `own_name`: Discord lets us choose the name. Otherwise it says "OpenClient", and the name goes on the line below.
fn activity(s: &Show, own_name: bool) -> Value {
    let name = fit(&s.name);
    let mut a = json!({ "type": 0, "name": name, "state": "via OpenClient", "timestamps": { "start": s.since }, "instance": false });
    if !own_name { a["details"] = json!(name); a["status_display_type"] = json!(2); }
    if let Some(i) = s.image.as_ref().filter(|i| i.starts_with("https://") && i.len() <= 256) { a["assets"] = json!({ "large_image": i, "large_text": name }); }
    a
}

/// Discord wants 2 to 128 characters.
fn fit(name: &str) -> String {
    let clean: String = name.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let mut s: String = clean.trim().chars().take(120).collect();
    while s.chars().count() < 2 { s.push('\u{200b}'); } // a character that you can't see
    s
}

// ---------------------------------------------------------------- the conversation

/// A pipe that never makes us wait: if there's nothing to read, `read` says WouldBlock.
trait Pipe: Read + Write {}

struct Line<P> { pipe: P, got: Vec<u8>, count: u64, own_name: bool, /** What we said last was about this program. */ program: Option<u32> }

impl<P: Pipe> Line<P> {
    fn open(pipe: P) -> io::Result<Self> {
        let mut l = Line { pipe, got: vec![], count: 0, own_name: true, program: None };
        l.send(HELLO, &json!({ "v": 1, "client_id": APP }))?;
        l.answer(|v| v["evt"] == "READY")?;
        Ok(l)
    }

    fn set(&mut self, s: Option<&Show>) -> io::Result<()> {
        // Discord keeps a list per program. So first take back what we said about another one.
        if let Some(old) = self.program.take_if(|p| s.is_none_or(|s| s.program != *p)) { self.ask(old, None)?; }
        let Some(s) = s else { return Ok(()) };
        self.program = Some(s.program);
        let said = self.ask(s.program, Some(s))?;
        if !self.own_name { return Ok(()) }
        if said["evt"] != "ERROR" && said["data"]["name"].as_str() == Some(&fit(&s.name)) { return Ok(()) }
        self.own_name = false;
        self.ask(s.program, Some(s)).map(|_| ())
    }

    fn ask(&mut self, program: u32, s: Option<&Show>) -> io::Result<Value> {
        self.count += 1;
        let id = self.count.to_string();
        self.send(MESSAGE, &json!({ "cmd": "SET_ACTIVITY", "nonce": id, "args": { "pid": program, "activity": s.map(|s| activity(s, self.own_name)) } }))?;
        self.answer(|v| v["nonce"] == id.as_str())
    }

    fn send(&mut self, kind: u32, v: &Value) -> io::Result<()> {
        let text = v.to_string();
        let mut m = [kind.to_le_bytes(), (text.len() as u32).to_le_bytes()].concat();
        m.extend(text.bytes());
        self.pipe.write_all(&m)?; // in one go, because on Windows every write is a message
        self.pipe.flush()
    }

    fn answer(&mut self, right: impl Fn(&Value) -> bool) -> io::Result<Value> {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(5) {
            match self.next()? {
                Some(v) if right(&v) => return Ok(v),
                Some(_) => {}
                None => std::thread::sleep(Duration::from_millis(20)),
            }
        }
        Err(ErrorKind::TimedOut.into())
    }

    /// Reads what Discord said by itself. An error = it hung up.
    fn listen(&mut self) -> io::Result<()> { while self.next()?.is_some() {} Ok(()) }

    fn next(&mut self) -> io::Result<Option<Value>> {
        loop {
            if self.got.len() >= 8 {
                let n = |i: usize| u32::from_le_bytes(self.got[i..i + 4].try_into().unwrap());
                let (kind, size) = (n(0), n(4) as usize);
                if size > 1 << 20 { return Err(ErrorKind::InvalidData.into()) }
                if self.got.len() >= 8 + size {
                    let v = serde_json::from_slice(&self.got[8..8 + size]).unwrap_or(Value::Null);
                    self.got.drain(..8 + size);
                    match kind {
                        BYE => return Err(ErrorKind::ConnectionAborted.into()),
                        PING => self.send(PONG, &v)?,
                        _ => return Ok(Some(v)),
                    }
                    continue;
                }
            }
            let mut buf = [0; 4096];
            match self.pipe.read(&mut buf) {
                Ok(0) => return Err(ErrorKind::UnexpectedEof.into()),
                Ok(n) => self.got.extend(&buf[..n]),
                Err(e) if e.kind() == ErrorKind::WouldBlock => return Ok(None),
                Err(e) if e.kind() == ErrorKind::Interrupted => {}
                Err(e) => return Err(e),
            }
        }
    }
}

// ---------------------------------------------------------------- finding the pipe

#[cfg(unix)]
impl Pipe for std::os::unix::net::UnixStream {}

#[cfg(unix)]
fn connect() -> Option<std::os::unix::net::UnixStream> {
    let dirs = ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"].iter().filter_map(std::env::var_os).map(Into::into).chain([std::path::PathBuf::from("/tmp")]).collect::<Vec<_>>();
    find(&dirs)
}

#[cfg(unix)]
fn find(dirs: &[std::path::PathBuf]) -> Option<std::os::unix::net::UnixStream> {
    // Discord from Flatpak or Snap has a folder of its own in there.
    let own = ["", "app/com.discordapp.Discord", "app/com.discordapp.DiscordCanary", "app/dev.vencord.Vesktop", "snap.discord"];
    dirs.iter().flat_map(|d| own.iter().map(move |o| d.join(o))).flat_map(|d| (0..10).map(move |n| d.join(format!("discord-ipc-{n}"))))
        .find_map(|p| std::os::unix::net::UnixStream::connect(p).ok()).filter(|s| s.set_nonblocking(true).is_ok())
}

#[cfg(windows)]
struct WindowsPipe(std::fs::File);
#[cfg(windows)]
impl Pipe for WindowsPipe {}
#[cfg(windows)]
impl Write for WindowsPipe {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> { self.0.write(b) }
    fn flush(&mut self) -> io::Result<()> { Ok(()) } // on a pipe, Windows would wait here until Discord read everything
}
#[cfg(windows)]
impl Read for WindowsPipe {
    fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{Foundation::HANDLE, System::Pipes::PeekNamedPipe};
        // Reading an empty pipe waits forever. So first look if there's something in it.
        let mut there = 0u32;
        unsafe { PeekNamedPipe(HANDLE(self.0.as_raw_handle()), None, 0, None, Some(&mut there), None) }.map_err(|_| io::Error::from(ErrorKind::BrokenPipe))?;
        if there == 0 { return Err(ErrorKind::WouldBlock.into()) }
        self.0.read(b)
    }
}
#[cfg(windows)]
fn connect() -> Option<WindowsPipe> { find("discord-ipc-") }
#[cfg(windows)]
fn find(name: &str) -> Option<WindowsPipe> { (0..10).find_map(|n| std::fs::OpenOptions::new().read(true).write(true).open(format!(r"\\.\pipe\{name}{n}")).ok()).map(WindowsPipe) }

#[cfg(test)]
mod tests {
    use super::*;

    fn show(name: &str) -> Show { Show { name: name.into(), image: Some("https://cdn2.steamgriddb.com/grid/a.png".into()), since: 1_700_000_000_000, program: 42 } }

    #[test]
    fn the_last_one_shows_and_then_the_one_before() {
        let mut o = Open::default();
        o.add("a", show("A"));
        o.add("b", show("B"));
        assert_eq!(o.top().unwrap().name, "B");
        o.remove("b");
        assert_eq!(o.top().unwrap().name, "A");
        assert!(o.picture("a", 1_700_000_000_000, "https://x/y.png".into()) && !o.picture("a", 5, "https://x/z.png".into()), "not for an older start");
        assert_eq!(o.top().unwrap().image.unwrap(), "https://x/y.png");
        o.remove("a");
        assert!(o.top().is_none());
    }

    #[test]
    fn what_discord_gets() {
        let a = activity(&show("Pokémon Scarlet"), true);
        assert_eq!((a["name"].as_str(), a["state"].as_str(), a.get("details")), (Some("Pokémon Scarlet"), Some("via OpenClient"), None));
        assert_eq!(a["assets"]["large_image"], "https://cdn2.steamgriddb.com/grid/a.png");
        assert_eq!(activity(&show("X"), false)["details"], fit("X"));
        let own = Show { image: Some("file:abc.png".into()), ..show("Mine") };
        assert!(activity(&own, true).get("assets").is_none(), "a picture from this computer stays here");
        assert_eq!((fit("Q").chars().count(), fit(&"x".repeat(500)).chars().count(), fit(" a\nb ").as_str()), (2, 120, "a b"));
    }

    #[cfg(unix)]
    mod pretend {
        use super::*;
        use std::{os::unix::net::{UnixListener, UnixStream}, path::Path};

        fn get(s: &mut UnixStream) -> Option<(u32, Value)> {
            let mut h = [0; 8];
            s.read_exact(&mut h).ok()?;
            let mut b = vec![0; u32::from_le_bytes(h[4..].try_into().unwrap()) as usize];
            s.read_exact(&mut b).ok()?;
            Some((u32::from_le_bytes(h[..4].try_into().unwrap()), serde_json::from_slice(&b).unwrap()))
        }
        fn put(s: &mut UnixStream, kind: u32, v: Value) { let t = v.to_string(); s.write_all(&[&kind.to_le_bytes()[..], &(t.len() as u32).to_le_bytes(), t.as_bytes()].concat()).unwrap(); }
        /// A pretend Discord. `names`: does it let us choose the name?
        fn answer(s: &mut UnixStream, names: bool) -> Option<Value> {
            let (kind, v) = get(s)?;
            if kind != MESSAGE { return None }
            let mut data = v["args"]["activity"].clone();
            if !names && !data.is_null() { data["name"] = json!("OpenClient"); }
            put(s, MESSAGE, json!({ "cmd": "SET_ACTIVITY", "nonce": v["nonce"], "data": data }));
            Some(v["args"].clone())
        }
        fn hello(l: &UnixListener) -> UnixStream {
            let mut s = l.accept().unwrap().0;
            s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
            assert_eq!(get(&mut s).unwrap(), (HELLO, json!({ "v": 1, "client_id": APP })));
            put(&mut s, MESSAGE, json!({ "cmd": "DISPATCH", "evt": "READY", "data": {} }));
            s
        }
        fn start(dir: &Path) -> Discord { let d = vec![dir.to_path_buf()]; Discord::with(move || find(&d), Duration::from_millis(200)) }

        #[test]
        fn shows_a_game_and_hangs_up_when_it_closes() {
            let t = tempfile::tempdir().unwrap();
            let l = UnixListener::bind(t.path().join("discord-ipc-0")).unwrap();
            let d = start(t.path());
            l.set_nonblocking(true).unwrap();
            std::thread::sleep(Duration::from_millis(500));
            assert!(l.accept().is_err(), "nothing open, so we don't even connect");
            l.set_nonblocking(false).unwrap();
            d.show(Some(show("Kart")));
            let mut s = hello(&l);
            let a = answer(&mut s, true).unwrap();
            assert_eq!((a["activity"]["name"].as_str(), a["pid"].as_u64()), (Some("Kart"), Some(42)));
            put(&mut s, PING, json!({ "x": 1 }));
            assert_eq!(get(&mut s).unwrap(), (PONG, json!({ "x": 1 })));
            d.show(Some(Show { program: 43, ..show("Golf") }));
            let a = answer(&mut s, true).unwrap();
            assert!(a["activity"].is_null() && a["pid"] == 42, "first the old one goes away");
            assert_eq!(answer(&mut s, true).unwrap()["activity"]["name"], "Golf");
            d.show(None);
            let a = answer(&mut s, true).unwrap();
            assert!(a["activity"].is_null() && a["pid"] == 43);
            assert_eq!(get(&mut s).unwrap().0, BYE);
            assert!(get(&mut s).is_none(), "hung up");
        }

        #[test]
        fn a_discord_that_keeps_its_own_name_gets_the_game_on_the_next_line() {
            let t = tempfile::tempdir().unwrap();
            let l = UnixListener::bind(t.path().join("discord-ipc-3")).unwrap();
            let d = start(t.path());
            d.show(Some(show("Kart")));
            let mut s = hello(&l);
            assert!(answer(&mut s, false).unwrap()["activity"].get("details").is_none());
            assert_eq!(answer(&mut s, false).unwrap()["activity"]["details"], "Kart");
            d.show(Some(show("Golf")));
            assert_eq!(answer(&mut s, false).unwrap()["activity"]["details"], "Golf", "it remembers that");
        }

        #[test]
        fn discord_opens_later_or_starts_again() {
            let t = tempfile::tempdir().unwrap();
            let own = t.path().join("app/com.discordapp.Discord");
            std::fs::create_dir_all(&own).unwrap();
            let d = start(t.path());
            d.show(Some(show("Kart")));
            std::thread::sleep(Duration::from_millis(400));
            for _ in 0..2 {
                let l = UnixListener::bind(own.join("discord-ipc-0")).unwrap();
                let mut s = hello(&l);
                assert_eq!(answer(&mut s, true).unwrap()["activity"]["name"], "Kart");
                drop((s, l));
                std::fs::remove_file(own.join("discord-ipc-0")).unwrap();
            }
        }
    }

    /// The real kind of pipe that Discord has on Windows.
    #[cfg(windows)]
    #[test]
    fn talks_through_a_windows_pipe() {
        use tokio::{io::{AsyncReadExt, AsyncWriteExt}, net::windows::named_pipe::{NamedPipeServer, ServerOptions}};
        async fn get(s: &mut NamedPipeServer) -> Option<(u32, Value)> {
            let mut h = [0; 8];
            s.read_exact(&mut h).await.ok()?;
            let mut b = vec![0; u32::from_le_bytes(h[4..].try_into().unwrap()) as usize];
            s.read_exact(&mut b).await.ok()?;
            Some((u32::from_le_bytes(h[..4].try_into().unwrap()), serde_json::from_slice(&b).unwrap()))
        }
        async fn put(s: &mut NamedPipeServer, v: Value) { let t = v.to_string(); s.write_all(&[&MESSAGE.to_le_bytes()[..], &(t.len() as u32).to_le_bytes(), t.as_bytes()].concat()).await.unwrap(); }
        let talk = async {
            let mut s = ServerOptions::new().create(r"\\.\pipe\openclient-test-0").unwrap();
            let d = Discord::with(|| find("openclient-test-"), Duration::from_millis(200));
            d.show(Some(show("Kart")));
            s.connect().await.unwrap();
            assert_eq!(get(&mut s).await.unwrap().0, HELLO);
            tokio::time::sleep(Duration::from_millis(300)).await; // a slow Discord
            put(&mut s, json!({ "evt": "READY" })).await;
            let v = get(&mut s).await.unwrap().1;
            assert_eq!(v["args"]["activity"]["name"], "Kart");
            put(&mut s, json!({ "nonce": v["nonce"], "data": v["args"]["activity"] })).await;
            tokio::time::sleep(Duration::from_millis(1500)).await; // nothing to say, and it doesn't hang
            d.show(None);
            let v = get(&mut s).await.unwrap().1;
            assert!(v["args"]["activity"].is_null());
            put(&mut s, json!({ "nonce": v["nonce"], "data": null })).await;
            assert_eq!(get(&mut s).await.unwrap().0, BYE);
            assert!(get(&mut s).await.is_none(), "hung up");
        };
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async { tokio::time::timeout(Duration::from_secs(20), talk).await.expect("it didn't hang") });
    }
}
