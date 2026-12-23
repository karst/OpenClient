//! Reads controllers and sends simple button names to the UI.
//! This happens in Rust because the web views on Linux and macOS don't support controllers reliably.

use gilrs::{Axis, Button, EventType, Gilrs};
use serde::Serialize;
use std::{sync::atomic::{AtomicBool, Ordering}, time::{Duration, Instant}};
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

pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let mut g = match Gilrs::new() { Ok(g) => g, Err(e) => { eprintln!("No controller support: {e}"); return } };
        let mut held: Option<(&'static str, Instant)> = None;
        let mut stick = [0f32; 2];
        let mut style = "xbox";
        loop {
            let there = g.gamepads().next().is_some();
            if CONNECTED.swap(there, Ordering::Relaxed) != there { let _ = app.emit("changed", ()); }
            // Wakes up for a button, or every 30 ms to repeat a held direction.
            let ev = g.next_event_blocking(Some(Duration::from_millis(if held.is_some() { 30 } else { 500 })));
            // While you play a game, its button presses must not control the launcher behind it.
            let focused = app.get_webview_window("main").is_some_and(|w| w.is_focused().unwrap_or(false));
            if !focused { held = None; }
            let send = |button, style| { if focused { let _ = app.emit("pad", Pad { button, style }); } };

            if let Some(ev) = ev {
                let pad = g.gamepad(ev.id);
                style = if pad.vendor_id() == Some(0x054c) || pad.name().to_lowercase().contains("dualsense") { "playstation" } else { "xbox" };
                match ev.event {
                    EventType::ButtonPressed(b, _) => if let Some(n) = name(b) {
                        send(n, style);
                        if direction(n) { held = Some((n, Instant::now() + FIRST_REPEAT)); }
                    },
                    EventType::ButtonReleased(b, _) => if held.is_some_and(|h| Some(h.0) == name(b)) { held = None; },
                    EventType::AxisChanged(a, v, _) => {
                        let was = stick_dir(stick);
                        match a { Axis::LeftStickX => stick[0] = v, Axis::LeftStickY => stick[1] = v, _ => continue }
                        let is = stick_dir(stick);
                        if is != was {
                            held = is.map(|n| { send(n, style); (n, Instant::now() + FIRST_REPEAT) });
                        }
                    }
                    EventType::Disconnected => { held = None; stick = [0.0; 2]; }
                    _ => {}
                }
            }
            if let Some((n, at)) = held {
                if Instant::now() >= at { send(n, style); held = Some((n, Instant::now() + NEXT_REPEAT)); }
            }
        }
    });
}

fn direction(n: &str) -> bool { ["up", "down", "left", "right"].contains(&n) }

fn stick_dir([x, y]: [f32; 2]) -> Option<&'static str> {
    if x.abs().max(y.abs()) < 0.6 { return None }
    Some(if x.abs() > y.abs() { if x > 0.0 { "right" } else { "left" } } else if y > 0.0 { "up" } else { "down" })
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
