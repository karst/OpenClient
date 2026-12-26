//! Menu sounds. They play from Rust and not from the web page, because web views often stay
//! silent until you click with a mouse, and with a controller you never do.

use std::{collections::HashMap, io::Cursor, sync::{atomic::{AtomicU64, Ordering}, mpsc, Arc}, time::Duration};

/// The sounds that come with OpenClient. `include_bytes!` puts the files inside the program itself.
const DEFAULTS: [(&str, &[u8]); 8] = [
    ("move", include_bytes!("../sounds/move.wav")),
    ("select", include_bytes!("../sounds/select.wav")),
    ("back", include_bytes!("../sounds/back.wav")),
    ("tab", include_bytes!("../sounds/tab.wav")),
    ("toggle", include_bytes!("../sounds/toggle.wav")),
    ("launch", include_bytes!("../sounds/launch.wav")),
    ("done", include_bytes!("../sounds/done.wav")),
    ("error", include_bytes!("../sounds/error.wav")),
];
pub const MAX_BYTES: usize = 1_000_000;
/// sound name -> the file's contents
pub type Set = HashMap<String, Arc<[u8]>>;

pub fn known(name: &str) -> bool { DEFAULTS.iter().any(|d| d.0 == name) }

/// Can we play this? Checked before a module's sound is accepted.
pub fn playable(bytes: &[u8]) -> bool {
    bytes.len() <= MAX_BYTES && rodio::Decoder::new(Cursor::new(bytes.to_vec())).is_ok()
}

/// The sound to play: the module's own if it has one, otherwise ours.
fn pick(name: &str, custom: &Set) -> Option<Arc<[u8]>> {
    custom.get(name).cloned().or_else(|| DEFAULTS.iter().find(|d| d.0 == name).map(|d| Arc::from(d.1)))
}

pub struct Sounds(mpsc::Sender<(Arc<[u8]>, f32)>);

impl Sounds {
    pub fn start() -> Self {
        let (tx, rx) = mpsc::channel::<(Arc<[u8]>, f32)>();
        std::thread::spawn(move || {
            while let Ok(mut next) = rx.recv() {
                // No speakers? Then stay quiet, a launcher shouldn't complain about that.
                let Ok(mut out) = rodio::DeviceSinkBuilder::open_default_sink() else { continue };
                out.log_on_drop(false);
                loop {
                    if let Ok(p) = rodio::play(out.mixer(), Cursor::new(next.0)) {
                        p.set_volume(next.1);
                        p.detach(); // let it finish by itself, also when the next one starts
                    }
                    // Close the speakers after a few quiet seconds. An open one can keep a laptop from going to sleep.
                    match rx.recv_timeout(Duration::from_secs(5)) { Ok(n) => next = n, Err(_) => break }
                }
            }
        });
        Self(tx)
    }

    /// `volume` goes from 0 to 100.
    pub fn play(&self, name: &str, custom: &Set, volume: u8) {
        if let Some(b) = pick(name, custom) { let _ = self.0.send((b, f32::from(volume.min(100)) / 100.0)); }
    }
}

/// A whole song, like the music of a ride that a module shows. One at a time.
#[derive(Default)]
pub struct Music(AtomicU64);

impl Music {
    pub fn stop(&self) { self.0.fetch_add(1, Ordering::SeqCst); }

    /// Comes back when the song is over (true), or when it was stopped or another one started (false).
    pub fn play(&self, bytes: Vec<u8>) -> Result<bool, String> {
        let mine = self.0.fetch_add(1, Ordering::SeqCst) + 1;
        let song = Cursor::new(bytes);
        rodio::Decoder::new(song.clone()).map_err(|_| "OpenClient can't play this kind of music.")?;
        let mut out = rodio::DeviceSinkBuilder::open_default_sink().map_err(|_| "No speakers or headphones found.")?;
        out.log_on_drop(false);
        let p = rodio::play(out.mixer(), song).map_err(|_| "OpenClient can't play this kind of music.")?;
        p.set_volume(0.7);
        while !p.empty() {
            if self.0.load(Ordering::SeqCst) != mine { p.stop(); return Ok(false) }
            std::thread::sleep(Duration::from_millis(60));
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_default_sound_plays_and_a_module_can_replace_one() {
        for (name, bytes) in DEFAULTS { assert!(playable(bytes), "{name}"); }
        assert!(!playable(b"not a sound"));
        let custom = Set::from([("move".to_string(), Arc::from(&b"mine"[..]))]);
        assert_eq!(&*pick("move", &custom).unwrap(), b"mine");
        assert_eq!(&*pick("back", &custom).unwrap(), DEFAULTS[2].1);
        assert!(pick("explosion", &custom).is_none());
    }
}
