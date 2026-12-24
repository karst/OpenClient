//! Reads controllers and sends simple button names to the UI.
//! This happens in Rust because the web views on Linux and macOS don't support controllers reliably.

use gilrs::{Axis, Button, EventType, Gilrs};
use serde::Serialize;
use std::{collections::HashMap, sync::atomic::{AtomicBool, Ordering}, time::{Duration, Instant}};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Serialize)]
struct Pad { button: &'static str, style: &'static str }

static CONNECTED: AtomicBool = AtomicBool::new(false);
/// Is there a controller? A Steam Deck always has one, also when Steam keeps it to itself.
pub fn there() -> bool {
    CONNECTED.load(Ordering::Relaxed) || crate::secrets::has_gaming_mode() || (cfg!(debug_assertions) && std::env::var_os("OPENCLIENT_TEST_CONTROLLER").is_some())
}

const FIRST_REPEAT: Duration = Duration::from_millis(380);
const NEXT_REPEAT: Duration = Duration::from_millis(110);
/// Windows can show one controller twice: as itself, and as the Xbox controller that Steam makes of it.
const TWICE: Duration = Duration::from_millis(60);

/// Turns what the controllers do into steps for the UI. `P` is which controller it is.
/// It has no clock and no controller of its own, so the tests can play every situation.
struct Steps<P> {
    /// The direction you're holding: who does that, with the stick or not, and when the next step is due.
    held: Option<(P, bool, &'static str, Instant)>,
    /// The left stick of each controller. One that lies still must not undo what another one does.
    sticks: HashMap<P, ([f32; 2], Option<&'static str>)>,
    last: Option<(P, &'static str, Instant)>,
}

impl<P: Copy + Eq + std::hash::Hash> Steps<P> {
    fn new() -> Self { Steps { held: None, sticks: HashMap::new(), last: None } }

    fn press(&mut self, pad: P, stick: bool, n: &'static str, now: Instant) -> Option<&'static str> {
        if self.last.is_some_and(|(p, l, at)| p != pad && l == n && now - at < TWICE) { return None }
        self.last = Some((pad, n, now));
        if direction(n) { self.held = Some((pad, stick, n, now + FIRST_REPEAT)); }
        Some(n)
    }

    fn release(&mut self, pad: P, stick: bool, n: Option<&'static str>) {
        if self.held.is_some_and(|(p, s, h, _)| p == pad && s == stick && n.is_none_or(|n| n == h)) { self.held = None; }
    }

    fn stick(&mut self, pad: P, axis: usize, v: f32, now: Instant) -> Option<&'static str> {
        let (at, was) = self.sticks.entry(pad).or_default();
        at[axis] = v;
        let is = stick_dir(*at, *was);
        if is == *was { return None }
        *was = is;
        self.release(pad, true, None);
        is.and_then(|n| self.press(pad, true, n, now))
    }

    fn gone(&mut self, pad: P) {
        self.sticks.remove(&pad);
        if self.held.is_some_and(|h| h.0 == pad) { self.held = None; }
    }

    /// The next step of a direction you hold, if it's time for that.
    fn repeat(&mut self, now: Instant) -> Option<&'static str> {
        let (_, _, n, at) = self.held.as_mut()?;
        if now < *at { return None }
        // Count from when it was due, not from now, or every step comes a bit later than the one before.
        *at += NEXT_REPEAT;
        if *at < now { *at = now + NEXT_REPEAT; } // the computer was busy: don't catch up with a jump
        Some(n)
    }

    fn wait(&self, now: Instant) -> Duration { self.held.map_or(Duration::from_millis(500), |h| h.3.saturating_duration_since(now).max(Duration::from_millis(1))) }
}

/// Is OpenClient the window you're using? Asking takes a turn of the window itself, which can be busy drawing.
/// So that happens here, on the side, and never makes a button wait.
fn watch_focus(app: AppHandle) {
    std::thread::spawn(move || loop {
        FOCUSED.store(app.get_webview_window("main").is_some_and(|w| w.is_focused().unwrap_or(false)), Ordering::Relaxed);
        std::thread::sleep(Duration::from_millis(50));
    });
}
static FOCUSED: AtomicBool = AtomicBool::new(false);

pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let mut g = match Gilrs::new() { Ok(g) => g, Err(e) => { eprintln!("No controller support: {e}"); return } };
        watch_focus(app.clone());
        let mut steps = Steps::new();
        let mut style = "xbox";
        loop {
            let there = g.gamepads().next().is_some();
            if CONNECTED.swap(there, Ordering::Relaxed) != there { let _ = app.emit("changed", ()); }
            // Wakes up when a controller does something, or when a held direction is due for its next step.
            let mut next = g.next_event_blocking(Some(steps.wait(Instant::now())));
            // While you play a game, its button presses must not control the launcher behind it.
            let focused = FOCUSED.load(Ordering::Relaxed);
            let send = |button, style| { if focused { let _ = app.emit("pad", Pad { button, style }); } };
            // A stick sends hundreds of tiny changes per second. Handle everything that's waiting, or it piles up.
            while let Some(ev) = next {
                let now = Instant::now();
                let step = match ev.event {
                    EventType::ButtonPressed(b, _) => name(b).and_then(|n| steps.press(ev.id, false, n, now)),
                    EventType::ButtonReleased(b, _) => { if let Some(n) = name(b) { steps.release(ev.id, false, Some(n)); } None }
                    EventType::AxisChanged(Axis::LeftStickX, v, _) => steps.stick(ev.id, 0, v, now),
                    EventType::AxisChanged(Axis::LeftStickY, v, _) => steps.stick(ev.id, 1, v, now),
                    EventType::Disconnected => { steps.gone(ev.id); None }
                    _ => None,
                };
                if let Some(n) = step {
                    let pad = g.gamepad(ev.id);
                    style = if pad.vendor_id() == Some(0x054c) || pad.name().to_lowercase().contains("dualsense") { "playstation" } else { "xbox" };
                    send(n, style);
                }
                next = g.next_event();
            }
            if !focused { steps.held = None; }
            if let Some(n) = steps.repeat(Instant::now()) { send(n, style); }
        }
    });
}

fn direction(n: &str) -> bool { ["up", "down", "left", "right"].contains(&n) }

/// `was` is where the stick pointed before. Letting go of that takes a clear movement, or a thumb that
/// trembles around the border would count as pushing the stick again and again.
fn stick_dir([x, y]: [f32; 2], was: Option<&'static str>) -> Option<&'static str> {
    let far = x.abs().max(y.abs());
    if far < if was.is_some() { 0.4 } else { 0.6 } { return None }
    let sideways = match was { Some("left" | "right") => x.abs() * 1.4 > y.abs(), Some(_) => x.abs() > y.abs() * 1.4, None => x.abs() > y.abs() };
    Some(if sideways { if x > 0.0 { "right" } else { "left" } } else if y > 0.0 { "up" } else { "down" })
}

fn name(b: Button) -> Option<&'static str> {
    Some(match b {
        Button::DPadUp => "up", Button::DPadDown => "down", Button::DPadLeft => "left", Button::DPadRight => "right",
        Button::South => "a", Button::East => "b", Button::West => "x", Button::North => "y",
        Button::LeftTrigger => "lb", Button::RightTrigger => "rb", Button::RightTrigger2 => "rt",
        Button::Start => "start", Button::Select => "select",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const fn ms(n: u64) -> Duration { Duration::from_millis(n) }

    #[test]
    fn holding_a_direction_goes_at_an_even_pace() {
        let (t, mut s, mut at) = (Instant::now(), Steps::new(), vec![]);
        assert_eq!(s.stick(1, 0, 1.0, t), Some("right"));
        // The loop wakes up at odd moments, and the stick trembles all the time.
        for i in 1..1000 { let now = t + ms(i); if i % 7 == 0 { assert_eq!(s.stick(1, 0, 0.9 + (i % 3) as f32 / 50.0, now), None); if s.repeat(now).is_some() { at.push(i); } } }
        assert_eq!(at, [385, 490, 602, 714, 826, 931]);
    }

    #[test]
    fn a_trembling_thumb_is_one_push() {
        let (t, mut s) = (Instant::now(), Steps::new());
        let n = (0..100).filter(|i| s.stick(1, 0, if i % 2 == 0 { 0.62 } else { 0.55 }, t + ms(*i)).is_some()).count();
        assert_eq!(n, 1, "around the border");
        let mut s = Steps::new();
        s.stick(1, 0, 0.7, t);
        let n = (0..100).filter(|i| s.stick(1, 1, if i % 2 == 0 { 0.75 } else { 0.65 }, t + ms(*i)).is_some()).count();
        assert_eq!(n, 0, "around the diagonal");
        assert_eq!(s.stick(1, 0, 0.1, t + ms(200)), Some("up"));
    }

    #[test]
    fn one_controller_that_shows_up_twice() {
        let (t, mut s) = (Instant::now(), Steps::new());
        assert_eq!(s.press(1, false, "a", t), Some("a"));
        assert_eq!(s.press(2, false, "a", t + ms(9)), None, "the same press");
        assert_eq!(s.press(1, false, "a", t + ms(50)), Some("a"), "pressing fast yourself does count");
        assert_eq!(s.stick(1, 0, 1.0, t + ms(300)), Some("right"));
        assert_eq!(s.stick(2, 0, 0.01, t + ms(310)), None);
        assert_eq!(s.repeat(t + ms(700)), Some("right"), "one that lies still doesn't stop the other");
        s.gone(1);
        assert_eq!(s.repeat(t + ms(2000)), None);
    }

    #[test]
    fn letting_go_stops() {
        let (t, mut s) = (Instant::now(), Steps::new());
        s.press(1, false, "down", t);
        s.release(1, false, Some("up"));
        assert_eq!(s.repeat(t + ms(400)), Some("down"));
        s.release(1, false, Some("down"));
        assert_eq!(s.repeat(t + ms(900)), None);
        assert_eq!(s.wait(t), ms(500));
    }
}
