//! Games on a disc image: .iso, or .cue with .bin. OpenClient unpacks the disc and runs its installer. Then you say where the game went.
//!
//! It reads the disc itself, instead of asking the system to mount it. That works the same everywhere, and needs no
//! administrator. A disc has two lists of files: the old one with names like GAME~1.EXE, and often a newer one (Joliet)
//! with the full names.
//!
//! Copy protection stays what it is. A game that only starts with its real disc doesn't start from here either.

use crate::{model::*, own, runner, sync::safe, Core, R};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, io::{Read, Seek, SeekFrom, Write}, path::{Path, PathBuf}, sync::Arc};

const BLOCK: u64 = 2048;
const MOST: usize = 100_000;

/// A disc is a row of blocks. In an .iso those are 2048 bytes. A .bin also has the disc's own error correction around each one.
struct Disc { file: fs::File, size: u64, step: u64, skip: u64 }

impl Disc {
    fn open(path: &Path) -> R<Disc> {
        let bad = |e: std::io::Error| format!("Can't read {}: {e}", path.display());
        let mut file = fs::File::open(path).map_err(bad)?;
        let size = file.metadata().map_err(bad)?.len();
        let mut start = [0u8; 16];
        file.read_exact(&mut start).map_err(|_| "This file is too small for a disc.")?;
        let raw = start[0] == 0 && start[11] == 0 && start[1..11].iter().all(|b| *b == 0xff);
        let (step, skip) = match (raw, start[15]) { (true, 2) => (2352, 24), (true, _) => (2352, 16), _ => (BLOCK, 0) };
        Ok(Disc { file, size, step, skip })
    }
    fn block(&mut self, n: u64) -> R<Vec<u8>> {
        let mut b = vec![0; BLOCK as usize];
        let at = n.checked_mul(self.step).and_then(|x| x.checked_add(self.skip)).ok_or("The disc image is damaged.")?;
        self.file.seek(SeekFrom::Start(at)).and_then(|_| self.file.read_exact(&mut b)).map_err(|_| "The disc image is damaged, or a part of it is missing.")?;
        Ok(b)
    }
}

struct Item { rel: String, parts: Vec<(u64, u64)>, dir: bool }

fn number(b: &[u8], at: usize) -> u64 { u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]]) as u64 }

/// "SETUP.EXE;1" -> "SETUP.EXE"
fn name_of(raw: &[u8], wide: bool) -> String {
    let s = if wide { String::from_utf16_lossy(&raw.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect::<Vec<_>>()) } else { raw.iter().map(|b| *b as char).collect() };
    let s = match s.rsplit_once(';') { Some((n, v)) if v.chars().all(|c| c.is_ascii_digit()) => n.to_string(), _ => s };
    s.trim_end_matches(['.', ' ']).to_string()
}

/// The records of one folder on the disc.
fn folder(d: &mut Disc, at: u64, size: u64, up: &str, wide: bool) -> R<Vec<Item>> {
    if size > 64 << 20 { return Err("The disc image is damaged.".into()) }
    let mut out: Vec<Item> = vec![];
    let mut more = false;
    for n in 0..size.div_ceil(BLOCK) {
        let b = d.block(at + n)?;
        let mut i = 0;
        while i < b.len() && b[i] != 0 {
            let len = b[i] as usize;
            if len < 34 || i + len > b.len() || 33 + b[i + 32] as usize > len { return Err("The disc image is damaged.".into()) }
            let (r, long) = (&b[i..i + len], b[i + 32] as usize);
            i += len;
            let raw = &r[33..33 + long];
            if raw == [0] || raw == [1] { continue } // the folder itself, and the one above it
            let (part, flags) = ((number(r, 2) + r[1] as u64, number(r, 10)), r[25]);
            // A very large file has more than one record.
            if more { if let Some(l) = out.last_mut() { l.parts.push(part); } } else {
                let rel = format!("{up}{}", name_of(raw, wide));
                if !safe(&rel) || rel.chars().any(|c| c.is_control() || "<>\"|?*".contains(c)) { return Err(format!("There is a file with a strange name on this disc: {rel:?}")) }
                out.push(Item { rel, parts: vec![part], dir: flags & 2 != 0 });
            }
            more = flags & 0x80 != 0;
        }
    }
    Ok(out)
}

/// Everything on the disc, folders first.
fn list(d: &mut Disc) -> R<Vec<Item>> {
    let mut best: Option<(u64, u64, bool)> = None;
    for n in 16..80 {
        let Ok(b) = d.block(n) else { break };
        if &b[1..6] != b"CD001" { break }
        let root = (number(&b, 158) + b[157] as u64, number(&b, 166));
        match b[0] {
            1 if best.is_none() => best = Some((root.0, root.1, false)),
            2 if b[88] == 0x25 && [0x40, 0x43, 0x45].contains(&b[90]) => best = Some((root.0, root.1, true)),
            255 => break,
            _ => {}
        }
    }
    let (at, size, wide) = match best {
        Some(b) => b,
        None if (16..32).any(|n| d.block(n).is_ok_and(|b| b[1..6].starts_with(b"NSR0") || &b[1..6] == b"BEA01")) => return Err("This is a newer kind of disc (UDF) that OpenClient can't read yet. On Windows, double-click it to open it. Install the game from there, and then add the game itself here.".into()),
        None => return Err("OpenClient can't find files on this. It may be a disc for a console, or a kind of image that it doesn't know. An .iso or .cue file of a computer game works.".into()),
    };
    let (mut todo, mut seen, mut out) = (vec![(at, size, String::new())], HashSet::new(), vec![]);
    while let Some((at, size, up)) = todo.pop() {
        if !seen.insert(at) || up.matches('/').count() > 24 { return Err("The disc image is damaged.".into()) }
        for i in folder(d, at, size, &up, wide)? {
            if i.dir { todo.push((i.parts[0].0, i.parts[0].1, format!("{}/", i.rel))); }
            out.push(i);
            if out.len() > MOST { return Err("There are too many files on this disc.".into()) }
        }
    }
    Ok(out)
}

/// The .cue says in which file the disc itself is.
fn image_of(path: &Path) -> R<PathBuf> {
    if !path.extension().is_some_and(|e| e.eq_ignore_ascii_case("cue")) { return Ok(path.into()) }
    let text = String::from_utf8_lossy(&fs::read(path).map_err(|e| format!("Can't read {}: {e}", path.display()))?).into_owned();
    let line = text.lines().map(str::trim).find(|l| l.get(..5).is_some_and(|s| s.eq_ignore_ascii_case("FILE "))).ok_or("This .cue file doesn't say where the disc is.")?;
    let name = if let Some(q) = line.split('"').nth(1) { q } else { line[5..].rsplit_once(' ').map_or("", |x| x.0).trim() };
    let name = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let p = path.with_file_name(name);
    if name.is_empty() || !p.is_file() { return Err(format!("The .cue file belongs to \"{name}\", and that isn't next to it.")) }
    Ok(p)
}

/// Unpacks the whole disc into a new folder.
fn unpack(path: &Path, to: &Path, step: &dyn Fn(u64, u64)) -> R<()> {
    let mut d = Disc::open(&image_of(path)?)?;
    let all = list(&mut d)?;
    let total: u64 = all.iter().filter(|i| !i.dir).flat_map(|i| &i.parts).map(|p| p.1).sum();
    // Some discs lie about their size, as a kind of copy protection. That would fill your drive.
    if total > d.size.saturating_mul(2) { return Err("This disc says that it's much bigger than it is. That's a kind of copy protection, so OpenClient can't unpack it.".into()) }
    let write = |p: &Path, e: std::io::Error| match e.raw_os_error() { Some(28 | 112) => "There isn't enough space left on that drive.".to_string(), _ => format!("Can't write {}: {e}", p.display()) };
    let mut done = 0;
    for i in &all {
        let p = to.join(&i.rel);
        if i.dir { fs::create_dir_all(&p).map_err(|e| write(&p, e))?; continue }
        fs::create_dir_all(p.parent().ok_or("Strange path.")?).map_err(|e| write(&p, e))?;
        let mut out = std::io::BufWriter::new(fs::File::create(&p).map_err(|e| write(&p, e))?);
        for (at, size) in &i.parts {
            for n in 0..size.div_ceil(BLOCK) {
                let b = d.block(at + n)?;
                let have = (size - n * BLOCK).min(BLOCK);
                out.write_all(&b[..have as usize]).map_err(|e| write(&p, e))?;
                done += have;
                if n % 512 == 0 { step(done, total.max(1)); }
            }
        }
        out.flush().map_err(|e| write(&p, e))?;
    }
    Ok(())
}

/// Installers first, the ones at the top of the disc before others.
fn programs(root: &Path) -> Vec<(String, bool)> {
    let setup = |p: &str| { let n = p.rsplit('/').next().unwrap_or(p).to_lowercase(); ["setup", "install", "autorun"].iter().any(|x| n.starts_with(x)) };
    let mut v: Vec<_> = runner::find_executables(root, "").into_iter().filter(|p| own::kind_of(Path::new(p)) == "windows").map(|p| { let s = setup(&p); (p, s) }).collect();
    v.sort_by_key(|(p, s)| (!s, p.matches('/').count(), p.to_lowercase()));
    v
}

/// Programs for Windows 3.1 have "NE" where newer ones have "PE". Windows itself stopped starting those.
fn is_16_bit(p: &Path) -> bool {
    let read = || -> std::io::Result<bool> {
        let mut f = fs::File::open(p)?;
        let mut b = [0u8; 64];
        f.read_exact(&mut b)?;
        if &b[..2] != b"MZ" { return Ok(false) }
        f.seek(SeekFrom::Start(number(&b, 60)))?;
        let mut m = [0u8; 2];
        f.read_exact(&mut m)?;
        Ok(&m == b"NE")
    };
    read().unwrap_or(false)
}

/// Starts it and waits. On Windows through "start", because only that lets Windows ask for an administrator.
fn run(b: &AppBox, dir: &Path, program: &Path) -> R<()> {
    #[cfg(windows)]
    let mut child = {
        use std::os::windows::process::CommandExt;
        let _ = (b, dir);
        let mut c = std::process::Command::new("cmd");
        c.current_dir(program.parent().ok_or("Strange path.")?);
        // "start" leaves the window of a .bat open when it's done, so then we would wait forever. Those can do without.
        if program.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe")) { c.raw_arg(format!("/D /S /C \"start \"\" /WAIT \"{}\"\"", program.display())).creation_flags(0x0800_0000); }
        else { c.raw_arg(format!("/D /S /C \"\"{}\"\"", program.display())); }
        c.spawn().map_err(|e| format!("Can't start the installer: {e}"))?
    };
    #[cfg(not(windows))]
    let mut child = {
        let _ = program;
        let mut c = runner::command(b, &dir.join("current"), &[])?;
        c.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        runner::start(b, c)?
    };
    child.wait().map(|_| ()).map_err(|e| e.to_string()) // an installer that you cancel also gives an error
}

impl Core {
    fn disc_dir(&self, id: &str) -> PathBuf { self.dir(id).0.join("disc") }

    /// Unpacks the disc. Returns what you can start on it.
    pub async fn disc_open(self: &Arc<Self>, name: &str, path: &Path) -> R<Value> {
        let name = crate::short(name, 60);
        if name.is_empty() { return Err("Give it a name first.".into()) }
        let id = own::id_of(&name);
        if self.db.repos()?.iter().any(|r| r.id == id) { return Err(format!("You already have an app called {name}. Choose another name.")) }
        let _busy = self.claim(&id)?;
        crate::library::writable(&self.library_path(None))?;
        let (me, from, to) = (self.clone(), path.to_path_buf(), self.disc_dir(&id));
        let dir = to.clone();
        let found = tokio::task::spawn_blocking(move || -> R<Vec<(String, bool)>> {
            let _ = fs::remove_dir_all(&to);
            let step = me.stepper("disc", "Unpacking the disc".into());
            let r = unpack(&from, &to, &step);
            step(0, 0);
            if r.is_err() { let _ = fs::remove_dir_all(&to); let _ = fs::remove_dir(to.parent().unwrap_or(&to)); }
            r.map(|_| programs(&to))
        }).await.map_err(|e| e.to_string())??;
        // Where an installer puts a game: on Linux that's in the pretend Windows of this game.
        let inside = (OS == "linux").then(|| self.dir(&id).0.join("proton-prefix/pfx/drive_c"));
        Ok(json!({ "folder": dir, "installed": inside, "programs": found.iter().map(|(p, s)| json!({ "path": p, "setup": s })).collect::<Vec<_>>() }))
    }

    /// Runs a program from the disc, and comes back when it's closed.
    pub async fn disc_run(self: &Arc<Self>, name: &str, program: &str) -> R<()> {
        let id = own::id_of(&crate::short(name, 60));
        if !safe(program) { return Err("Strange path.".into()) }
        let p = runner::inside(&self.disc_dir(&id), program)?;
        if OS == "windows" && is_16_bit(&p) { return Err("This program was made for Windows 3.1, and Windows can't start those anymore. Sometimes there's another one on the disc. On a Steam Deck it may work.".into()) }
        let _busy = self.claim(&id)?;
        let mut b = AppBox { id: id.clone(), kind: own::KIND.into(), name: name.into(), contained: Some(false), installed: Some(Installed { version: String::new(), asset: String::new(), sha256: String::new(), verified: false, executable: Some(p.to_string_lossy().into_owned()), develop: false }), ..Default::default() };
        own::fit_runner(&mut b, &p);
        let dir = self.dir(&id).0;
        tokio::task::spawn_blocking(move || run(&b, &dir, &p)).await.map_err(|e| e.to_string())?
    }

    /// The unpacked disc isn't needed anymore. Without a tile, the pretend Windows goes too.
    pub fn disc_close(&self, name: &str) -> R<()> {
        let id = own::id_of(&crate::short(name, 60));
        let _busy = self.claim(&id)?;
        let b = self.db.get(&id).ok();
        if b.as_ref().and_then(|b| b.own_program()).is_some_and(|p| p.starts_with(self.disc_dir(&id))) { return Ok(()) } // it plays from there
        let gone = if b.is_some() { self.disc_dir(&id) } else { self.dir(&id).0 };
        if gone.exists() { fs::remove_dir_all(&gone).map_err(|e| format!("Can't delete {}: {e}", gone.display()))?; }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tiny disc: SETUP.EXE, and DATA with BIG.DAT in it. `wide`: also with a Joliet list, which has long names.
    fn disc(wide: bool) -> Vec<u8> {
        let mut d = vec![0u8; 40 * 2048];
        let rec = |at: u32, size: u32, dir: bool, name: &[u8]| {
            let mut r = vec![0u8; 33];
            r[2..6].copy_from_slice(&at.to_le_bytes());
            r[10..14].copy_from_slice(&size.to_le_bytes());
            r[25] = if dir { 2 } else { 0 };
            r[32] = name.len() as u8;
            r.extend(name);
            if r.len() % 2 == 1 { r.push(0); }
            r[0] = r.len() as u8;
            r
        };
        let u = |s: &str| s.encode_utf16().flat_map(|c| c.to_be_bytes()).collect::<Vec<_>>();
        let mut put = |n: usize, b: &[u8]| d[n * 2048..n * 2048 + b.len()].copy_from_slice(b);
        let mut volume = |n: usize, kind: u8, root: u32| {
            let mut v = vec![0u8; 2048];
            v[0] = kind;
            v[1..6].copy_from_slice(b"CD001");
            if kind == 2 { v[88..91].copy_from_slice(b"%/E"); }
            let r = rec(root, 2048, true, &[0]);
            v[156..156 + r.len()].copy_from_slice(&r);
            put(n, &v);
        };
        volume(16, 1, 20);
        if wide { volume(17, 2, 22); volume(18, 255, 0); } else { volume(17, 255, 0); }
        let dots = |at| [rec(at, 2048, true, &[0]), rec(20, 2048, true, &[1])].concat();
        put(20, &[dots(20), rec(30, 5, false, b"SETUP.EXE;1"), rec(21, 2048, true, b"DATA")].concat());
        put(21, &[dots(21), rec(31, 3000, false, b"BIG.DAT;1")].concat());
        put(22, &[dots(22), rec(30, 5, false, &u("Setup My Game.exe;1")), rec(23, 2048, true, &u("Data"))].concat());
        put(23, &[dots(23), rec(31, 3000, false, &u("Big file.dat;1"))].concat());
        put(30, b"setup");
        put(31, &[7u8; 3000]);
        d
    }
    fn raw(iso: &[u8]) -> Vec<u8> {
        iso.chunks(2048).flat_map(|b| { let mut s = vec![0u8]; s.extend([0xff; 10]); s.extend([0, 0, 0, 0, 1]); s.extend(b); s.extend([0; 288]); s }).collect()
    }
    fn open(bytes: &[u8]) -> (tempfile::TempDir, PathBuf, R<()>) {
        let t = tempfile::tempdir().unwrap();
        fs::write(t.path().join("a.iso"), bytes).unwrap();
        let to = t.path().join("out");
        let r = unpack(&t.path().join("a.iso"), &to, &|_, _| {});
        (t, to, r)
    }

    #[test]
    fn unpacks_a_disc() {
        let (_t, to, r) = open(&disc(false));
        r.unwrap();
        assert_eq!(fs::read(to.join("SETUP.EXE")).unwrap(), b"setup");
        assert_eq!(fs::read(to.join("DATA/BIG.DAT")).unwrap(), [7u8; 3000]);
        assert_eq!(programs(&to), [("SETUP.EXE".to_string(), true)]);
    }

    #[test]
    fn prefers_the_long_names() {
        let (_t, to, r) = open(&disc(true));
        r.unwrap();
        assert!(to.join("Setup My Game.exe").is_file() && to.join("Data/Big file.dat").is_file() && !to.join("SETUP.EXE").exists());
    }

    #[test]
    fn reads_a_cue_with_its_bin() {
        let t = tempfile::tempdir().unwrap();
        fs::write(t.path().join("My Game.bin"), raw(&disc(true))).unwrap();
        fs::write(t.path().join("x.cue"), "FILE \"C:\\Rips\\My Game.bin\" BINARY\r\n  TRACK 01 MODE1/2352\r\n").unwrap();
        unpack(&t.path().join("x.cue"), &t.path().join("out"), &|_, _| {}).unwrap();
        assert_eq!(fs::read(t.path().join("out/Data/Big file.dat")).unwrap(), [7u8; 3000]);
        fs::write(t.path().join("y.cue"), "FILE \"gone.bin\" BINARY").unwrap();
        assert!(unpack(&t.path().join("y.cue"), &t.path().join("out2"), &|_, _| {}).unwrap_err().contains("gone.bin"));
    }

    #[test]
    fn a_damaged_or_nasty_disc_does_nothing_strange() {
        let good = disc(false);
        assert!(open(&good[..25 * 2048]).2.is_err(), "cut off");
        assert!(open(&vec![0; 40 * 2048]).2.unwrap_err().contains("can't find files"));
        let change = |find: &[u8], to: &[u8]| { let mut d = good.clone(); let i = d.windows(find.len()).position(|w| w == find).unwrap(); d[i..i + to.len()].copy_from_slice(to); open(&d) };
        let (t, _, r) = change(b"SETUP.EXE;1", b"../evil.exe");
        assert!(r.is_err() && !t.path().join("evil.exe").exists());
        // A folder that contains itself
        let mut d = good.clone();
        let i = d.windows(4).position(|w| w == b"DATA").unwrap() - 33;
        d[i + 2..i + 6].copy_from_slice(&20u32.to_le_bytes());
        assert!(open(&d).2.unwrap_err().contains("damaged"));
        // A file that says it's 4 GB
        let mut d = good.clone();
        let i = d.windows(5).position(|w| w == b"SETUP").unwrap() - 33;
        d[i + 10..i + 14].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(open(&d).2.unwrap_err().contains("copy protection"));
        // Every byte of the lists changed, one at a time: an error is fine, a crash or a file elsewhere isn't.
        for i in (16 * 2048..16 * 2048 + 200).chain(20 * 2048..20 * 2048 + 200) { let mut d = good.clone(); d[i] ^= 0xff; let _ = open(&d); }
    }

    #[cfg(windows)]
    #[test]
    fn waits_for_an_installer_with_a_difficult_name() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("Setup & Go (1).bat");
        fs::write(&p, "@ping -n 3 127.0.0.1 >nul\r\n@echo done> here.txt\r\n").unwrap();
        run(&AppBox::default(), t.path(), &p).unwrap();
        assert!(t.path().join("here.txt").exists(), "started in its own folder, and we waited for it");
        // A real program: this one only says a name and stops. In the folder of a disc with a difficult name too.
        let dir = t.path().join("Disc & Co (2)");
        fs::create_dir(&dir).unwrap();
        let p = dir.join("Setup & Go (1).exe");
        fs::copy(Path::new(&std::env::var_os("SystemRoot").unwrap()).join("System32/hostname.exe"), &p).unwrap();
        run(&AppBox::default(), t.path(), &p).unwrap();
    }

    #[test]
    fn knows_programs_that_windows_cant_start_anymore() {
        let t = tempfile::tempdir().unwrap();
        for (mark, old) in [(b"NE", true), (b"PE", false)] {
            let mut b = vec![0u8; 70];
            b[..2].copy_from_slice(b"MZ");
            b[60] = 64;
            b[64..66].copy_from_slice(mark);
            fs::write(t.path().join("a.exe"), b).unwrap();
            assert_eq!(is_16_bit(&t.path().join("a.exe")), old);
        }
    }
}
