//! Your own music for a module, like a song for a ride in a game. You pick files, and they become Ogg Vorbis.
//!
//! FFmpeg does the converting. It's a separate, free program that OpenClient doesn't come with. If it isn't on this
//! computer, OpenClient asks if it may download it. A file that already is Ogg Vorbis is only copied.

use crate::{installer, model::*, modnet, repos, rpc, runner, sync::Timed, Core, R};
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs, io::{BufRead, BufReader, Read}, path::{Path, PathBuf}, process::{Command, Stdio}, sync::Mutex};
use tauri::Emitter;
use tauri_plugin_dialog::DialogExt;

const TYPES: [&str; 15] = ["ogg", "oga", "opus", "mp3", "m4a", "aac", "flac", "wav", "wma", "aif", "aiff", "mka", "mp4", "mkv", "webm"];
/// Builds of FFmpeg for Windows and Linux. The FFmpeg project itself links to them on its download page.
const BUILDS: &str = "BtbN/FFmpeg-Builds";
const NAME: &str = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };

/// What you picked while FFmpeg wasn't there yet, so you don't have to pick it again.
static PICKED: Mutex<BTreeMap<String, Vec<PathBuf>>> = Mutex::new(BTreeMap::new());

fn command(program: &Path) -> Command {
    let mut c = Command::new(program);
    runner::clean_env(&mut c);
    c.stdin(Stdio::null());
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; c.creation_flags(0x0800_0000); }
    c
}

/// The options for making Ogg Vorbis with this FFmpeg. None = it doesn't start, or can't make it at all.
fn encoder(program: &Path) -> Option<&'static [&'static str]> {
    let out = command(program).args(["-hide_banner", "-encoders"]).stderr(Stdio::null()).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let has = |n: &str| text.lines().any(|l| l.split_whitespace().nth(1) == Some(n));
    // The second one is FFmpeg's own. It sounds a bit less good, but some versions only have that.
    if has("libvorbis") { Some(&["-c:a", "libvorbis", "-q:a", "5"]) } else if has("vorbis") { Some(&["-c:a", "vorbis", "-strict", "-2", "-b:a", "192k"]) } else { None }
}

/// The one that OpenClient downloaded goes first, then the usual places.
fn find(ours: &Path) -> Option<(PathBuf, &'static [&'static str])> {
    let path = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default();
    // A Mac app doesn't get the folder of Homebrew in its PATH.
    let more = ["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin", "/opt/homebrew/opt/ffmpeg-full/bin"].map(PathBuf::from);
    [ours.to_path_buf()].into_iter().chain(path).chain(more).map(|d| d.join(NAME)).filter(|p| p.is_absolute() && p.is_file()).find_map(|p| encoder(&p).map(|e| (p, e)))
}

/// Ogg is only the wrapping. The game needs Vorbis in it, and not Opus or something else.
fn is_vorbis(p: &Path) -> bool {
    let mut d = vec![];
    let _ = fs::File::open(p).map(|f| f.take(200).read_to_end(&mut d));
    d.starts_with(b"OggS") && d.windows(7).any(|w| w == b"\x01vorbis")
}

/// "  Duration: 00:03:12.34, start: ..." -> thousandths of a second
fn length(line: &str) -> Option<u64> {
    let t = line.trim().strip_prefix("Duration: ")?.split(',').next()?;
    let p: Vec<f64> = t.split(':').map(|x| x.parse().ok()).collect::<Option<_>>()?;
    if p.len() == 3 { Some(((p[0] * 3600.0 + p[1] * 60.0 + p[2]) * 1000.0) as u64) } else { None }
}

fn convert(program: &Path, how: &[&str], from: &Path, to: &Path, step: &dyn Fn(u64, u64)) -> R<()> {
    let mut child = command(program).args(["-hide_banner", "-nostdin", "-y", "-i"]).arg(from)
        // Only the sound: no cover, no tags. The game mixes at this speed.
        .args(["-map", "0:a:0", "-map_metadata", "-1", "-ac", "2", "-ar", "44100"]).args(how).args(["-f", "ogg", "-progress", "pipe:1"]).arg(to)
        .stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| format!("Can't start FFmpeg: {e}"))?;
    let (all, said) = (std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0)), child.stderr.take().unwrap());
    let total = all.clone();
    // It says the length and any problems in one place, and how far it is in another. Read both at once.
    let words = std::thread::spawn(move || {
        let mut last = String::new();
        for l in BufReader::new(said).split(b'\n').map_while(Result::ok) {
            let l = String::from_utf8_lossy(&l).trim().to_string();
            if let Some(n) = length(&l) { total.store(n, std::sync::atomic::Ordering::Relaxed); }
            if !l.is_empty() { last = l; }
        }
        last
    });
    for l in BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok) {
        let all = all.load(std::sync::atomic::Ordering::Relaxed);
        if let Some(us) = l.strip_prefix("out_time_us=").and_then(|t| t.trim().parse::<u64>().ok()) { if all > 0 { step((us / 1000).min(all), all); } }
    }
    let ok = child.wait().map_err(|e| e.to_string())?.success();
    let last = words.join().unwrap_or_default();
    if ok && is_vorbis(to) { return Ok(()) }
    let _ = fs::remove_file(to);
    let name = from.file_name().unwrap_or_default().to_string_lossy();
    Err(format!("FFmpeg can't convert {name}: {}", last.chars().take(200).collect::<String>()))
}

impl Core {
    fn ffmpeg_dir(&self) -> PathBuf { self.data.join("tools").join("ffmpeg") }

    /// You pick songs, and they land in the module's folder as .ogg. `again`: use the ones from just before.
    pub async fn audio_import(&self, b: &AppBox, m: &Module, root: String, path: String, again: bool) -> R<Value> {
        let before = PICKED.lock().unwrap().remove(&b.id);
        let picked = match before.filter(|_| again) {
            Some(p) => p,
            None => {
                let app = self.app.clone();
                let Some(p) = tokio::task::spawn_blocking(move || app.dialog().file().add_filter("Music", &TYPES).blocking_pick_files()).await.map_err(|e| e.to_string())? else { return Ok(Value::Null) };
                p.into_iter().filter_map(|p| p.into_path().ok()).take(30).collect::<Vec<_>>()
            }
        };
        let ours = self.ffmpeg_dir();
        let (list, ffmpeg) = tokio::task::spawn_blocking(move || {
            let need = picked.iter().any(|p| !is_vorbis(p));
            (picked, if need { Some(find(&ours)) } else { None })
        }).await.map_err(|e| e.to_string())?;
        if matches!(ffmpeg, Some(None)) {
            PICKED.lock().unwrap().insert(b.id.clone(), list);
            return Err("no-ffmpeg".into()); // our page then asks you, see ModuleHost.tsx
        }
        let (ffmpeg, at, app, id, all) = (ffmpeg.flatten(), self.place(b), self.app.clone(), b.id.clone(), list.len());
        let mut jobs = vec![];
        for (i, from) in list.into_iter().enumerate() {
            let title = from.file_stem().unwrap_or_default().to_string_lossy().into_owned();
            let rel = format!("{path}/{}-{i}.ogg", now());
            jobs.push((from, rpc::target(m, &at, &root, &rel)?, rel, title));
        }
        let (rels, r2) = (jobs.iter().map(|j| j.2.clone()).collect::<Vec<_>>(), root.clone());
        let out = tokio::task::spawn_blocking(move || {
            let run = || -> R<Vec<Value>> {
                let mut done = vec![];
                for (i, (from, to, rel, title)) in jobs.iter().enumerate() {
                    let stage = if all > 1 { format!("Converting song {} of {all}", i + 1) } else { "Converting".into() };
                    let say = |n: u64, of: u64| { let _ = app.emit("progress", json!({ "id": id, "stage": stage, "done": n, "total": of, "share": true, "note": title })); };
                    fs::create_dir_all(to.parent().ok_or("Strange path.")?).map_err(|e| e.to_string())?;
                    match &ffmpeg {
                        Some((program, how)) if !is_vorbis(from) => { say(0, 0); convert(program, how, from, to, &say)? }
                        _ => { fs::copy(from, to).map_err(|e| format!("Can't copy {title}: {e}"))?; }
                    }
                    // Like a download: it's only half of something, so it stays out of the backup and the module may remove it.
                    done.push(json!({ "path": rel, "title": title, "size": fs::metadata(to).map(|m| m.len()).unwrap_or(0) }));
                }
                Ok(done)
            };
            let r = run();
            let _ = app.emit("progress", json!({ "id": id, "stage": "", "done": 0, "total": 0 }));
            r
        }).await.map_err(|e| e.to_string())?;
        let time = now();
        // Also when one failed: the ones before it are there.
        let here = rels.into_iter().filter(|p| rpc::target(m, &self.place(b), &r2, p).is_ok_and(|p| p.is_file())).collect::<Vec<_>>();
        self.db.edit(&b.id, |b| for path in here { b.fetched.insert(format!("{r2}/{path}"), Timed { time, value: Fetched { root: r2.clone(), path, ..Default::default() } }); })?;
        Ok(json!(out?))
    }

    /// Downloads FFmpeg, after you said yes. `id`: the app whose page shows the progress bar.
    pub async fn get_ffmpeg(&self, id: &str) -> R<()> {
        let system = match (OS, std::env::consts::ARCH) {
            ("windows", "aarch64") => "winarm64", ("windows", _) => "win64", ("linux", "aarch64") => "linuxarm64", ("linux", _) => "linux64",
            _ => return Err("Install FFmpeg with Homebrew: open Terminal and type  brew install ffmpeg  Then try again.".into()),
        };
        let say = |stage: &str, done: u64, total: u64| { let _ = self.app.emit("progress", json!({ "id": id, "stage": stage, "done": done, "total": total, "note": "FFmpeg" })); };
        let run = async {
            say("Looking for FFmpeg", 0, 0);
            let rel = self.github().release(BUILDS, Some("latest")).await?.ok_or("GitHub has no download of FFmpeg right now. Try again later.")?;
            let asset = pick(&rel.assets, system).ok_or("There is no FFmpeg for this computer.")?.clone();
            let mut want = asset.digest.as_deref().and_then(|d| d.strip_prefix("sha256:")).map(str::to_string);
            if want.is_none() {
                // The makers also put a list of fingerprints next to it.
                if let Some(l) = rel.assets.iter().find(|a| a.name == "checksums.sha256") {
                    let text = self.http.get(&l.url).timeout(std::time::Duration::from_secs(30)).send().await.map_err(repos::net)?.text().await.map_err(repos::net)?;
                    want = installer::checksum_in(&text, &asset.name);
                }
            }
            let want = want.ok_or("There is no fingerprint for FFmpeg, so it can't be checked.")?;
            // This release gets new files every day. The fingerprint in the name keeps a half download from mixing with a newer one.
            let temp = self.data.join("downloads").join(format!("ffmpeg-{}", want.chars().filter(char::is_ascii_alphanumeric).take(16).collect::<String>()));
            let file = temp.join("download");
            installer::download(&self.http, &asset, &file, &|done, total| say("Downloading", done, total)).await?;
            say("Unpacking", 0, 0);
            let to = self.ffmpeg_dir();
            tokio::task::spawn_blocking(move || {
                let r = unpack(&file, &asset.name, &want, &temp, &to);
                let _ = fs::remove_dir_all(&temp);
                r
            }).await.map_err(|e| e.to_string())?
        };
        let r = run.await;
        say("", 0, 0);
        r
    }
}

/// The newest build in one file, under the license without the extra rules of the GPL.
fn pick<'a>(all: &'a [Asset], system: &str) -> Option<&'a Asset> {
    all.iter().find(|a| [".zip", ".tar.xz"].iter().any(|t| a.name == format!("ffmpeg-master-latest-{system}-lgpl{t}")))
}

fn unpack(file: &Path, name: &str, want: &str, temp: &Path, to: &Path) -> R<()> {
    if !installer::sha256_file(file)?.eq_ignore_ascii_case(want) { return Err("The download of FFmpeg is damaged or was changed: its SHA-256 doesn't match.".into()) }
    let all = temp.join("all");
    installer::extract(file, name, &all)?;
    // One folder with the version in its name, and the program in "bin" in there.
    let found = fs::read_dir(&all).map_err(|e| e.to_string())?.flatten().map(|d| d.path().join("bin").join(NAME)).find(|p| p.is_file()).ok_or("FFmpeg isn't in this download.")?;
    fs::create_dir_all(to).map_err(|e| e.to_string())?;
    let new = to.join(NAME);
    let _ = fs::remove_file(&new);
    fs::rename(&found, &new).or_else(|_| fs::copy(&found, &new).map(|_| ())).map_err(|e| format!("Can't save FFmpeg: {e}"))?;
    installer::make_executable(&new);
    encoder(&new).map(|_| ()).ok_or("FFmpeg was downloaded, but it doesn't start on this computer.".into())
}

/// Makes a zip from texts, bytes and files that the module may read. That's what a .parkobj of OpenRCT2 is.
pub fn pack(files: Vec<(String, Vec<u8>)>, to: &Path) -> R<()> {
    use std::io::Write;
    let bad = |e: &dyn std::fmt::Display| format!("Can't make this file: {e}");
    let mut z = zip::ZipWriter::new(std::io::Cursor::new(vec![]));
    for (name, data) in files {
        let how = if name.ends_with(".ogg") || name.ends_with(".png") { zip::CompressionMethod::Stored } else { zip::CompressionMethod::Deflated };
        z.start_file(name, zip::write::SimpleFileOptions::default().compression_method(how)).map_err(|e| bad(&e))?;
        z.write_all(&data).map_err(|e| bad(&e))?;
    }
    modnet::write(to, z.finish().map_err(|e| bad(&e))?.get_ref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_ffmpeg_says() {
        assert_eq!(length("  Duration: 00:03:12.34, start: 0.000000, bitrate: 128 kb/s"), Some(192_340));
        assert_eq!(length("  Duration: N/A, bitrate: N/A"), None);
        assert_eq!(length("Stream #0:0: Audio"), None);
    }

    #[test]
    fn knows_vorbis_from_other_ogg() {
        let t = tempfile::tempdir().unwrap();
        let put = |n: &str, d: &[u8]| { let p = t.path().join(n); fs::write(&p, d).unwrap(); p };
        assert!(is_vorbis(&put("a.ogg", b"OggS\0\x02........\x01vorbis....")));
        assert!(!is_vorbis(&put("b.ogg", b"OggS\0\x02........OpusHead....")) && !is_vorbis(&put("c.mp3", b"ID3")) && !is_vorbis(&t.path().join("gone")));
    }

    #[test]
    fn picks_the_right_ffmpeg() {
        let all: Vec<_> = ["ffmpeg-master-latest-win64-gpl.zip", "ffmpeg-master-latest-win64-lgpl-shared.zip", "ffmpeg-master-latest-win64-lgpl.zip", "ffmpeg-master-latest-linux64-lgpl.tar.xz"].iter().map(|n| Asset { name: n.to_string(), url: String::new(), size: 0, digest: None }).collect();
        assert_eq!(pick(&all, "win64").unwrap().name, "ffmpeg-master-latest-win64-lgpl.zip");
        assert_eq!(pick(&all, "linux64").unwrap().name, "ffmpeg-master-latest-linux64-lgpl.tar.xz");
        assert!(pick(&all, "winarm64").is_none());
    }

    /// Only where FFmpeg is installed. Makes a second of sound and converts it for real.
    #[test]
    fn converts_for_real() {
        let t = tempfile::tempdir().unwrap();
        let Some((program, how)) = find(&t.path().join("none")) else { return };
        let mut wav = b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data".to_vec();
        wav.extend(32000u32.to_le_bytes());
        for i in 0..16000 { wav.extend((((i as f64 * 0.3).sin() * 9000.0) as i16).to_le_bytes()); }
        let size = (wav.len() as u32 - 8).to_le_bytes();
        wav[4..8].copy_from_slice(&size);
        let (from, to) = (t.path().join("my song.wav"), t.path().join("out.ogg"));
        fs::write(&from, wav).unwrap();
        let seen = std::cell::Cell::new((0, 0));
        convert(&program, how, &from, &to, &|a, b| seen.set((a, b))).unwrap();
        assert!(is_vorbis(&to));
        assert_eq!(seen.get().1, 2000);
        fs::write(&from, "no music").unwrap();
        assert!(convert(&program, how, &from, &to, &|_, _| {}).unwrap_err().contains("my song.wav"));
        assert!(!to.exists());
    }

    #[cfg(unix)]
    #[test]
    fn keeps_only_the_program_of_a_download() {
        use std::io::Write;
        let t = tempfile::tempdir().unwrap();
        let (temp, to, file) = (t.path().join("temp"), t.path().join("tools/ffmpeg"), t.path().join("dl"));
        let mut z = zip::ZipWriter::new(fs::File::create(&file).unwrap());
        for (n, c) in [("ffmpeg-1/LICENSE.txt", ""), ("ffmpeg-1/bin/ffmpeg", "#!/bin/sh\necho ' A....D libvorbis  libvorbis'")] { z.start_file(n, zip::write::SimpleFileOptions::default()).unwrap(); z.write_all(c.as_bytes()).unwrap(); }
        z.finish().unwrap();
        assert!(unpack(&file, "a.zip", "00", &temp, &to).unwrap_err().contains("SHA-256"));
        unpack(&file, "a.zip", &installer::sha256_file(&file).unwrap(), &temp, &to).unwrap();
        assert_eq!(find(&to).unwrap().0, to.join("ffmpeg"));
        assert_eq!(fs::read_dir(&to).unwrap().count(), 1);
    }
}
