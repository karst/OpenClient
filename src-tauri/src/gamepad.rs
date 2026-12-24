//! Reads controllers and sends simple button names to the UI.
//! This happens in Rust because the web views on Linux and macOS don't support controllers reliably.

use gilrs::{Axis, Button, EventType, Gilrs};
use serde::Serialize;
use std::{collections::HashMap, io::Write, path::Path, sync::atomic::{AtomicBool, Ordering}, time::{Duration, Instant}};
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

    #[cfg(any(not(windows), test))]
    fn wait(&self, now: Instant) -> Duration { self.held.map_or(Duration::from_millis(500), |h| h.3.saturating_duration_since(now).max(Duration::from_millis(1))) }
}

/// Something that a controller did, whichever way we heard about it.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Did { Press(&'static str), Release(&'static str), Stick(usize, f32), Gone }

impl<P: Copy + Eq + std::hash::Hash> Steps<P> {
    fn take(&mut self, pad: P, did: Did, now: Instant) -> Option<&'static str> {
        match did {
            Did::Press(n) => self.press(pad, false, n, now),
            Did::Release(n) => { self.release(pad, false, Some(n)); None }
            Did::Stick(axis, v) => self.stick(pad, axis, v, now),
            Did::Gone => { self.gone(pad); None }
        }
    }
}

/// Is OpenClient the window you're using? Asking takes a turn of the window itself, which can be busy drawing.
/// So that happens here, on the side, and never makes a button wait.
#[cfg(not(windows))]
fn watch_focus(app: AppHandle) {
    std::thread::spawn(move || loop {
        FOCUSED.store(app.get_webview_window("main").is_some_and(|w| w.is_focused().unwrap_or(false)), Ordering::Relaxed);
        std::thread::sleep(Duration::from_millis(50));
    });
}
#[cfg(not(windows))]
static FOCUSED: AtomicBool = AtomicBool::new(false);

/// The last presses, in "controller.log" next to the database. It starts empty every time, and only has the names of
/// buttons in it. If a press gets lost, this shows where: did it never arrive here, or did we ignore it?
struct Log { file: Option<std::fs::File>, lines: u32, start: Instant }
impl Log {
    fn new(dir: Option<&Path>) -> Self { Log { file: dir.and_then(|d| std::fs::File::create(d.join("controller.log")).ok()), lines: 0, start: Instant::now() } }
    fn add(&mut self, text: std::fmt::Arguments) {
        if self.lines >= 5000 { return }
        self.lines += 1;
        if let Some(f) = &mut self.file { let _ = writeln!(f, "{:9.3} {text}", self.start.elapsed().as_secs_f64()); }
    }
}

fn style_of(vendor: Option<u16>, name: &str) -> &'static str { if vendor == Some(0x054c) || name.to_lowercase().contains("dualsense") { "playstation" } else { "xbox" } }

fn read(ev: &gilrs::Event) -> Option<Did> {
    Some(match ev.event {
        EventType::ButtonPressed(b, _) => Did::Press(name(b)?),
        EventType::ButtonReleased(b, _) => Did::Release(name(b)?),
        EventType::AxisChanged(Axis::LeftStickX, v, _) => Did::Stick(0, v),
        EventType::AxisChanged(Axis::LeftStickY, v, _) => Did::Stick(1, v),
        EventType::Disconnected => Did::Gone,
        _ => return None,
    })
}

#[cfg(not(windows))]
pub fn start(app: AppHandle, dir: Option<&Path>) {
    let mut log = Log::new(dir);
    std::thread::spawn(move || {
        let mut g = match Gilrs::new() { Ok(g) => g, Err(e) => { log.add(format_args!("no controller support: {e}")); return } };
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
                if let Some(n) = read(&ev).and_then(|d| steps.take(ev.id, d, Instant::now())) {
                    let pad = g.gamepad(ev.id);
                    style = style_of(pad.vendor_id(), pad.name());
                    log.add(format_args!("{n}{}", if focused { "" } else { " (ignored, OpenClient isn't in front)" }));
                    send(n, style);
                }
                next = g.next_event();
            }
            if !focused { steps.held = None; }
            if let Some(n) = steps.repeat(Instant::now()) { send(n, style); }
        }
    });
}

/// Windows has two ways to read controllers. The new one knows every controller, but only works while the focus is in a
/// window of the program itself. OpenClient's page is drawn by another program, the web view, so presses got lost there.
/// The old one, XInput, doesn't care about focus, and it's what Steam uses for every controller it handles. So that one goes
/// first, and the new one is only for controllers without Steam that XInput doesn't know, like those of a PlayStation.
#[cfg(windows)]
pub fn start(app: AppHandle, dir: Option<&Path>) {
    use windows::Win32::UI::{Input::XboxController::{XInputGetState, XINPUT_STATE}, WindowsAndMessaging::GetForegroundWindow};
    let mut log = Log::new(dir);
    std::thread::spawn(move || {
        let main = app.get_webview_window("main").and_then(|w| w.hwnd().ok()).map(|h| h.0 as isize);
        let mut other = Gilrs::new().inspect_err(|e| log.add(format_args!("only XInput: {e}"))).ok();
        let mut steps: Steps<(bool, usize)> = Steps::new();
        let (mut style, mut was, mut look) = ("xbox", [None::<Xbox>; 4], Instant::now());
        let mut in_front = false;
        loop {
            let mut did = vec![];
            // Asking for a controller that isn't there is slow, so only look for new ones every second.
            let all = Instant::now() >= look;
            if all { look = Instant::now() + Duration::from_secs(1); }
            for (i, was) in was.iter_mut().enumerate() {
                if was.is_none() && !all { continue }
                let mut x = XINPUT_STATE::default();
                let is = (unsafe { XInputGetState(i as u32, &mut x) } == 0).then(|| Xbox { buttons: x.Gamepad.wButtons.0, right: x.Gamepad.bRightTrigger, stick: [x.Gamepad.sThumbLX, x.Gamepad.sThumbLY] });
                if is.is_some() != was.is_some() { log.add(format_args!("XInput {i} {}", if is.is_some() { "connected" } else { "gone" })); }
                did.extend(changes(was.unwrap_or_default(), is).into_iter().map(|d| ((true, i), d, "xbox")));
                *was = is;
            }
            let xinput = was.iter().any(Option::is_some);
            while let Some((g, ev)) = other.as_mut().and_then(|g| g.next_event().map(|ev| (g, ev))) {
                let Some(d) = read(&ev) else { continue };
                if xinput && d != Did::Gone { if let Did::Press(n) = d { log.add(format_args!("  the other way also saw {n}")); } continue }
                let pad = g.gamepad(ev.id);
                did.push(((false, ev.id.into()), d, style_of(pad.vendor_id(), pad.name())));
            }
            let there = xinput || other.as_ref().is_some_and(|g| g.gamepads().next().is_some());
            if CONNECTED.swap(there, Ordering::Relaxed) != there { let _ = app.emit("changed", ()); }

            // While you play a game or use Steam's menu, your presses must not control the launcher behind it.
            let front = unsafe { GetForegroundWindow() };
            let focused = main == Some(front.0 as isize);
            if focused != in_front { in_front = focused; log.add(format_args!("OpenClient is {}", if focused { "in front" } else { crate::overlay::who(front) })); }
            let send = |button, style| { if focused { let _ = app.emit("pad", Pad { button, style }); } };
            for (id, d, kind) in did {
                if let Some(n) = steps.take(id, d, Instant::now()) {
                    style = kind;
                    log.add(format_args!("{n}{}", if focused { "" } else { " (ignored, OpenClient isn't in front)" }));
                    send(n, style);
                }
            }
            if !focused { steps.held = None; }
            if let Some(n) = steps.repeat(Instant::now()) { send(n, style); }
            std::thread::sleep(Duration::from_millis(if there { 8 } else { 100 }));
        }
    });
}

/// What XInput tells about a controller, and what changed since the last time.
#[cfg(any(windows, test))]
#[derive(Clone, Copy, Default, PartialEq)]
struct Xbox { buttons: u16, right: u8, stick: [i16; 2] }

#[cfg(any(windows, test))]
fn changes(was: Xbox, is: Option<Xbox>) -> Vec<Did> {
    const NAMES: [(u16, &str); 12] = [(1, "up"), (2, "down"), (4, "left"), (8, "right"), (0x10, "start"), (0x20, "select"), (0x100, "lb"), (0x200, "rb"), (0x1000, "a"), (0x2000, "b"), (0x4000, "x"), (0x8000, "y")];
    let Some(is) = is else { return if was == Xbox::default() { vec![] } else { vec![Did::Gone] } };
    let mut v: Vec<Did> = NAMES.iter().filter(|(bit, _)| (was.buttons ^ is.buttons) & bit != 0).map(|(bit, n)| if is.buttons & bit != 0 { Did::Press(n) } else { Did::Release(n) }).collect();
    // A trigger isn't on or off, but somewhere in between.
    match (was.right > 127, is.right > 127) { (false, true) => v.push(Did::Press("rt")), (true, false) => v.push(Did::Release("rt")), _ => {} }
    for i in 0..2 { if was.stick[i] != is.stick[i] { v.push(Did::Stick(i, is.stick[i] as f32 / 32767.0)); } }
    v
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
    fn reading_an_xbox_controller() {
        let none = Xbox::default();
        assert_eq!(changes(none, Some(Xbox { buttons: 0x1001, right: 200, stick: [0, 32767] })), [Did::Press("up"), Did::Press("a"), Did::Press("rt"), Did::Stick(1, 1.0)]);
        assert_eq!(changes(Xbox { buttons: 0x1001, right: 200, stick: [0, 0] }, Some(Xbox { buttons: 0x1000, right: 90, stick: [0, 0] })), [Did::Release("up"), Did::Release("rt")]);
        assert_eq!(changes(Xbox { buttons: 1, ..none }, None), [Did::Gone]);
        assert!(changes(none, Some(none)).is_empty() && changes(none, None).is_empty());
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
