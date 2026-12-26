//! Whole songs, like the music of a ride that a module shows. One player for all of OpenClient.
//! It runs in a thread of its own, so the music goes on while you look at something else.
//! `src/components/Player.tsx` shows it, and sends the buttons back.

use serde_json::{json, Value};
use std::{fs, io::{Cursor, Read}, path::PathBuf, sync::{mpsc, Mutex}, thread::JoinHandle, time::Duration};

const MOST: u64 = 100 << 20;

#[derive(Debug, PartialEq, Clone)]
pub struct Song { pub file: PathBuf, /** A song in a zip, like the .parkobj files of OpenRCT2. */ pub name: Option<String>, pub title: String, pub by: String }
/// `item`: the module's own name for it, so it knows which line is playing.
#[derive(Debug, PartialEq, Clone)]
pub struct Album { pub item: String, pub title: String, pub songs: Vec<Song>, pub at: usize }

#[derive(Debug, PartialEq)]
pub enum Press { Toggle, Next, Back, /** 0 to 1. */ Seek(f64), Stop, /** Another album starts, so don't say that it's over. */ Replace }

type Decoder = rodio::Decoder<Cursor<Vec<u8>>>;

impl Song {
    fn read(&self) -> Result<Vec<u8>, String> {
        let gone = |e: std::io::Error| format!("Can't open {}: {e}", self.title);
        let f = fs::File::open(&self.file).map_err(gone)?;
        let mut d = vec![];
        match &self.name {
            None => f.take(MOST + 1).read_to_end(&mut d).map_err(gone)?,
            Some(n) => zip::ZipArchive::new(f).map_err(|_| "That isn't a zip.")?.by_name(n).map_err(|_| "That song isn't in there.")?.take(MOST + 1).read_to_end(&mut d).map_err(gone)?,
        };
        if d.len() as u64 > MOST { return Err("That song is too large.".into()) }
        Ok(d)
    }
    fn open(&self) -> Result<Decoder, String> {
        let d = self.read()?;
        let n = d.len() as u64;
        // With the length known, the player can also tell how long the song is, and jump in it.
        rodio::Decoder::builder().with_data(Cursor::new(d)).with_byte_len(n).with_seekable(true).build().map_err(|_| format!("OpenClient can't play {}.", self.title))
    }
}

#[derive(Default)]
pub struct Music(Mutex<Option<(mpsc::Sender<Press>, JoinHandle<()>)>>);

impl Music {
    pub fn press(&self, p: Press) { if let Some((tx, _)) = &*self.0.lock().unwrap() { let _ = tx.send(p); } }
    pub fn stop(&self) { self.press(Press::Stop); }

    /// `say` gets what the player should show, or null when it's over. Comes back once the first song plays.
    pub fn play(&self, album: Album, say: impl Fn(Value) + Send + 'static) -> Result<(), String> {
        let mut now = self.0.lock().unwrap();
        if let Some((tx, old)) = now.take() { let _ = tx.send(Press::Replace); let _ = old.join(); }
        let (tx, rx) = mpsc::channel();
        let (ready, started) = mpsc::channel();
        let run = std::thread::spawn(move || {
            let r = run(&album, &rx, &say, &ready);
            if r != Ended::Replaced { say(Value::Null); }
            if let Ended::Failed(e) = r { let _ = ready.send(Err(e)); }
        });
        *now = Some((tx, run));
        started.recv().map_err(|_| "The music stopped right away.".to_string())?
    }
}

#[derive(PartialEq)]
enum Ended { Over, Replaced, Failed(String) }

/// Which song comes after this button. None = the music is over.
fn next(p: &Press, n: usize, of: usize, played: Duration) -> Option<usize> {
    match p {
        Press::Back => Some(if played > Duration::from_secs(3) { n } else { n.saturating_sub(1) }), // like every player: first back to the start
        _ => (n + 1 < of).then_some(n + 1),
    }
}

fn run(album: &Album, rx: &mpsc::Receiver<Press>, say: &impl Fn(Value), ready: &mpsc::Sender<Result<(), String>>) -> Ended {
    use rodio::Source;
    let mut out = match rodio::DeviceSinkBuilder::open_default_sink() { Ok(o) => o, Err(_) => return Ended::Failed("No speakers or headphones found.".into()) };
    out.log_on_drop(false);
    let mut n = album.at.min(album.songs.len().saturating_sub(1));
    loop {
        let Some(song) = album.songs.get(n) else { return Ended::Over };
        let sound = match song.open() { Ok(s) => s, Err(e) => return Ended::Failed(e) };
        let length = sound.total_duration().unwrap_or_default();
        let p = rodio::Player::connect_new(out.mixer());
        p.set_volume(0.7);
        p.append(sound);
        let _ = ready.send(Ok(()));
        let tell = || say(json!({ "item": album.item, "album": album.title, "title": song.title, "by": song.by, "n": n, "of": album.songs.len(), "paused": p.is_paused(), "at": p.get_pos().as_secs_f64(), "length": length.as_secs_f64() }));
        tell();
        let mut quiet = 0;
        n = loop {
            let press = match rx.recv_timeout(Duration::from_millis(50)) { Ok(x) => Some(x), Err(mpsc::RecvTimeoutError::Timeout) => None, Err(_) => return Ended::Replaced };
            match press {
                Some(Press::Stop) => { p.stop(); return Ended::Over }
                Some(Press::Replace) => { p.stop(); return Ended::Replaced }
                Some(Press::Toggle) => { if p.is_paused() { p.play() } else { p.pause() } tell(); }
                Some(Press::Seek(to)) => { let _ = p.try_seek(length.mul_f64(to.clamp(0.0, 0.999))); tell(); }
                Some(b @ (Press::Next | Press::Back)) => { let to = next(&b, n, album.songs.len(), p.get_pos()); p.stop(); match to { Some(x) => break x, None => return Ended::Over } }
                None if p.empty() => match next(&Press::Next, n, album.songs.len(), Duration::ZERO) { Some(x) => break x, None => return Ended::Over },
                // Twice a second is enough for a time bar.
                None => { quiet += 1; if quiet >= 10 { quiet = 0; if !p.is_paused() { tell(); } } }
            }
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rodio::Source;

    /// Two seconds of a tone.
    fn wav() -> Vec<u8> {
        let mut w = b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data".to_vec();
        w.extend(32000u32.to_le_bytes());
        for i in 0..16000 { w.extend((((i as f64 * 0.3).sin() * 9000.0) as i16).to_le_bytes()); }
        let size = (w.len() as u32 - 8).to_le_bytes();
        w[4..8].copy_from_slice(&size);
        w
    }

    #[test]
    fn opens_a_song_from_a_file_and_from_a_zip() {
        use std::io::Write;
        let t = tempfile::tempdir().unwrap();
        let (a, b) = (t.path().join("a.wav"), t.path().join("b.zip"));
        fs::write(&a, wav()).unwrap();
        let mut z = zip::ZipWriter::new(fs::File::create(&b).unwrap());
        z.start_file("music/0.wav", zip::write::SimpleFileOptions::default()).unwrap(); z.write_all(&wav()).unwrap(); z.finish().unwrap();
        let song = |file: &PathBuf, name: Option<&str>| Song { file: file.clone(), name: name.map(Into::into), title: "Tone".into(), by: String::new() };
        for s in [song(&a, None), song(&b, Some("music/0.wav"))] {
            let mut d = s.open().unwrap();
            assert_eq!(d.total_duration().unwrap().as_secs(), 2);
            d.try_seek(Duration::from_millis(1500)).unwrap();
            assert!(d.count() < 5000, "it jumped close to the end");
        }
        assert!(song(&b, Some("gone")).open().is_err());
        assert!(song(&b, None).open().err().unwrap().contains("Tone"));
    }

    #[test]
    fn next_and_back() {
        let s = Duration::from_secs;
        assert_eq!(next(&Press::Next, 0, 3, s(9)), Some(1));
        assert_eq!(next(&Press::Next, 2, 3, s(9)), None);
        assert_eq!(next(&Press::Back, 2, 3, s(1)), Some(1));
        assert_eq!(next(&Press::Back, 2, 3, s(9)), Some(2));
        assert_eq!(next(&Press::Back, 0, 3, s(1)), Some(0));
    }
}
