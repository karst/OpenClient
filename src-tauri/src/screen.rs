//! Games that you start from Steam's Big Picture, on Windows: over the whole screen, and in front.
//!
//! Many games open in a window. That's no use on a TV. We wait for the game's window, take off its title bar and edges, and
//! make it as big as the screen. That's called "borderless". The game itself doesn't know the difference, and it's what
//! many games do when you choose "borderless windowed" in their settings. A game that already fills the screen is left alone.
//! Windows also doesn't like it when a program jumps in front of another one, so sometimes a game opens behind Big Picture.

/// `fill`: also make it borderless. Otherwise only bring it to the front. Goes on until the program and everything it started are closed.
#[cfg(not(windows))]
pub fn follow(_w: Option<tauri::WebviewWindow>, _program: u32, _fill: bool, _steam: bool, _say: impl Fn(String) + Send + 'static) {}
#[cfg(not(windows))]
pub fn shown(_family: &crate::family::Family) -> Option<bool> { None }
#[cfg(not(windows))]
pub fn program(_family: &crate::family::Family) -> Option<u32> { None }
#[cfg(not(windows))]
pub fn resume(_family: &crate::family::Family) -> bool { false }

#[cfg(windows)]
pub use windows_only::{follow, program, resume, shown};

#[cfg(windows)]
mod windows_only {
    use crate::{family::Family, overlay::{is_steam, process_of}};
    use std::{collections::HashMap, ffi::c_void, mem::size_of, time::{Duration, Instant}};
    use windows::{
        core::BOOL,
        Win32::{
            Foundation::{HWND, LPARAM, RECT},
            Graphics::{Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED}, Gdi::{GetMonitorInfoW, MonitorFromWindow, HMONITOR, MONITORINFO, MONITOR_DEFAULTTONEAREST}},
            System::Threading::{AttachThreadInput, GetCurrentThreadId},
            UI::WindowsAndMessaging::*,
        },
    };

    /// `steam`: Steam is there too, and likes to jump in. Without it, only OpenClient itself steps aside for the game.
    pub fn follow(w: Option<tauri::WebviewWindow>, program: u32, fill: bool, steam: bool, say: impl Fn(String) + Send + 'static) {
        let main = w.filter(|w| w.is_visible().unwrap_or(false)).and_then(|w| w.hwnd().ok()).map_or(0, |h| h.0 as isize);
        std::thread::spawn(move || {
            // The screen that Big Picture is on. A game may open on another one.
            let h = if main != 0 { HWND(main as *mut c_void) } else { unsafe { GetForegroundWindow() } };
            watch(unsafe { MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST) }, program, fill, steam, say);
        });
    }

    /// The biggest window that could be a game. `hidden`: also one that you put away, like when you go to OpenClient.
    fn window(family: &Family, hidden: bool) -> Option<HWND> {
        struct Look<'a> { family: &'a Family, hidden: bool, best: Option<(i64, HWND)> }
        unsafe extern "system" fn each(h: HWND, l: LPARAM) -> BOOL {
            unsafe {
                let look = &mut *(l.0 as *mut Look);
                if look.family.has(process_of(h)) && could_be_a_game(h, look.hidden) {
                    let (mut p, mut r) = (WINDOWPLACEMENT { length: size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() }, rect(h));
                    // A window that was put away is tiny. What counts is how large it was.
                    if IsIconic(h).as_bool() && GetWindowPlacement(h, &mut p).is_ok() { r = p.rcNormalPosition; }
                    let size = (r.right - r.left) as i64 * (r.bottom - r.top) as i64;
                    if look.best.is_none_or(|b| size > b.0) { look.best = Some((size, h)); }
                }
            }
            true.into()
        }
        let mut look = Look { family, hidden, best: None };
        let _ = unsafe { EnumWindows(Some(each), LPARAM(&mut look as *mut _ as isize)) };
        look.best.map(|x| x.1)
    }

    /// Can you see the game already? None: this system doesn't tell.
    pub fn shown(family: &Family) -> Option<bool> { Some(window(family, true).is_some()) }

    /// The number of the program with the game's window. A launcher has another one than the game itself.
    pub fn program(family: &Family) -> Option<u32> { window(family, true).map(process_of) }

    /// Back to the game. False = it has no window.
    pub fn resume(family: &Family) -> bool {
        let Some(h) = window(family, true) else { return false };
        // A game that was put away first has to open its window again. That can take a moment, so keep trying.
        for _ in 0..15 {
            unsafe {
                if IsIconic(h).as_bool() { let _ = ShowWindowAsync(h, SW_RESTORE); }
                else if GetForegroundWindow() == h { break }
                else if !IsHungAppWindow(h).as_bool() { to_front(h); }
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        true
    }

    fn rect(h: HWND) -> RECT { let mut r = RECT::default(); let _ = unsafe { GetWindowRect(h, &mut r) }; r }
    fn style(h: HWND) -> u32 { unsafe { GetWindowLongPtrW(h, GWL_STYLE) as u32 } }
    fn screen(m: HMONITOR) -> RECT {
        let mut i = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        let _ = unsafe { GetMonitorInfoW(m, &mut i) };
        i.rcMonitor
    }
    fn fills(h: HWND) -> bool {
        let (r, s) = (rect(h), screen(unsafe { MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST) }));
        style(h) & WS_CAPTION.0 != WS_CAPTION.0 && r.left <= s.left && r.top <= s.top && r.right >= s.right && r.bottom >= s.bottom
    }
    /// Not a question, a text window, a tooltip or something you can't see.
    fn could_be_a_game(h: HWND, hidden: bool) -> bool {
        unsafe {
            if !IsWindowVisible(h).as_bool() || (!hidden && IsIconic(h).as_bool()) || GetWindow(h, GW_OWNER).is_ok_and(|o| !o.is_invalid()) { return false }
            if GetWindowLongPtrW(h, GWL_EXSTYLE) as u32 & (WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0) != 0 { return false }
            let mut cloaked = 0u32;
            if DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut c_void, 4).is_ok() && cloaked != 0 { return false }
            let mut name = [0u16; 64];
            let n = GetClassNameW(h, &mut name).max(0) as usize;
            let name = String::from_utf16_lossy(&name[..n]);
            !["#32770", "ConsoleWindowClass", "PseudoConsoleWindow"].contains(&name.as_str())
        }
    }
    /// A small window that can't change its size is often a question before the game, like which resolution you want.
    fn may_grow(h: HWND) -> bool {
        let (r, s) = (rect(h), style(h));
        let (wide, high) = (r.right - r.left, r.bottom - r.top);
        s & WS_CAPTION.0 == WS_CAPTION.0 && (wide >= 640 && high >= 400 || s & WS_THICKFRAME.0 != 0 && wide >= 200 && high >= 150)
    }

    fn borderless(h: HWND, m: HMONITOR) {
        unsafe {
            if IsZoomed(h).as_bool() { let _ = ShowWindow(h, SW_RESTORE); }
            let edges = WS_CAPTION.0 | WS_THICKFRAME.0 | WS_SYSMENU.0 | WS_MINIMIZEBOX.0 | WS_MAXIMIZEBOX.0;
            SetWindowLongPtrW(h, GWL_STYLE, (style(h) & !edges | WS_POPUP.0) as isize);
            let more = WS_EX_DLGMODALFRAME.0 | WS_EX_WINDOWEDGE.0 | WS_EX_CLIENTEDGE.0 | WS_EX_STATICEDGE.0;
            SetWindowLongPtrW(h, GWL_EXSTYLE, GetWindowLongPtrW(h, GWL_EXSTYLE) & !(more as isize));
            let s = screen(m);
            let _ = SetWindowPos(h, Some(HWND_TOP), s.left, s.top, s.right - s.left, s.bottom - s.top, SWP_FRAMECHANGED | SWP_NOOWNERZORDER | SWP_ASYNCWINDOWPOS);
        }
    }

    fn to_front(h: HWND) {
        unsafe {
            // Being "always on top" for a moment puts it above the rest.
            for z in [HWND_TOPMOST, HWND_NOTOPMOST] { let _ = SetWindowPos(h, Some(z), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS); }
            // Windows only lets the program in front pass that on. So we join it for a moment.
            let (me, front) = (GetCurrentThreadId(), GetWindowThreadProcessId(GetForegroundWindow(), None));
            let joined = front != 0 && front != me && AttachThreadInput(me, front, true).as_bool();
            let _ = SetForegroundWindow(h);
            if joined { let _ = AttachThreadInput(me, front, false); }
        }
    }

    struct Seen { since: Instant, at: RECT, tries: u8, calm: u8 }

    pub(super) fn watch(m: HMONITOR, program: u32, fill: bool, steam: bool, say: impl Fn(String)) {
        let (start, mut family, mut seen) = (Instant::now(), Family::new(program, ""), HashMap::<isize, Seen>::new());
        while !family.is_empty() {
            // Some games take long to start, and some launchers start one much later.
            std::thread::sleep(Duration::from_millis(if start.elapsed() < Duration::from_secs(120) || seen.values().any(|s| s.since.elapsed() < Duration::from_secs(30)) { 300 } else { 1500 }));
            family.look();
            let Some(h) = window(&family, false) else { continue };
            if unsafe { IsHungAppWindow(h).as_bool() } { continue } // busy with loading
            let at = rect(h);
            let s = seen.entry(h.0 as isize).or_insert(Seen { since: Instant::now(), at: RECT::default(), tries: 0, calm: 0 });
            // Only in the beginning. If you make it a window again later on, that's what you want.
            if s.since.elapsed() > Duration::from_secs(25) { continue }
            let still = s.at == at;
            s.at = at;
            // Many games change their own size a few times when they start. So try again, but don't fight with it.
            if fill && still && s.tries < 5 && !fills(h) && may_grow(h) {
                s.tries += 1;
                borderless(h, m);
                if s.tries == 1 { say(format!("Its window was {} x {}. Made it fill the screen, without edges", at.right - at.left, at.bottom - at.top)); }
            }
            let front = unsafe { GetForegroundWindow() };
            if family.has(process_of(front)) { s.calm += 1; s.calm = s.calm.min(10); }
            // From Windows itself: it can open while OpenClient keeps the focus, and then doesn't hear your buttons. Once it had it, it's up to you.
            else if !steam { if s.calm < 3 && (front.is_invalid() || process_of(front) == std::process::id()) { to_front(h); } }
            // Once it was in front for a while, only push Steam and ourselves away. Another program is something you opened.
            else if s.calm < 10 && (s.calm < 3 || front.is_invalid() || is_steam(front) || process_of(front) == std::process::id()) { to_front(h); }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::{os::windows::process::CommandExt, process::{Child, Command}, sync::Arc};

        /// A pretend game. "cmd" starts it, like a launcher does.
        fn game(code: &str) -> Child {
            let script = std::env::temp_dir().join(format!("game-{}.ps1", code.len()));
            std::fs::write(&script, format!("Add-Type -AssemblyName System.Windows.Forms\n$f = New-Object Windows.Forms.Form\n$f.StartPosition='Manual'\n$f.Text='Game'\n$f.Left=60; $f.Top=50; $f.Width=800; $f.Height=600\n{code}\n[Windows.Forms.Application]::Run($f)\n")).unwrap();
            Command::new("cmd").args(["/c", "powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"]).arg(&script).creation_flags(0x08000000).spawn().unwrap()
        }
        /// Watches for a while, and tells how the window ended up.
        fn run(code: &str, fill: bool, secs: u64) -> (bool, RECT, bool, usize) {
            let mut c = game(code);
            let (id, said) = (c.id(), Arc::new(std::sync::Mutex::new(vec![])));
            let m = unsafe { MonitorFromWindow(GetForegroundWindow(), MONITOR_DEFAULTTONEAREST) }.0 as isize;
            let t = { let said = said.clone(); std::thread::spawn(move || watch(HMONITOR(m as *mut c_void), id, fill, true, |x| said.lock().unwrap().push(x))) };
            std::thread::sleep(Duration::from_secs(secs));
            let mut f = Family::new(id, "");
            f.look();
            let h = window(&f, false).expect("a window");
            let front = unsafe { GetForegroundWindow() };
            let out = (fills(h), rect(h), f.has(process_of(front)), said.lock().unwrap().len());
            println!("{code:?} fill {fill}: fills {}, {:?}, in front {}, said {:?}", out.0, out.1, out.2, said.lock().unwrap());
            assert!(f.stop());
            let _ = c.wait();
            t.join().unwrap(); // stops by itself
            out
        }

        #[test]
        #[ignore = "opens windows, so only by hand"]
        fn screen_window_becomes_borderless() {
            let s = screen(unsafe { MonitorFromWindow(GetForegroundWindow(), MONITOR_DEFAULTTONEAREST) });
            println!("screen {s:?}");
            let r = run("", true, 14);
            assert!(r.0 && r.1 == s, "over the whole screen"); assert!(r.2, "in front"); assert_eq!(r.3, 1);
            assert!(run("$f.FormBorderStyle='FixedSingle'; $f.MaximizeBox=$false", true, 14).0, "also if you can't change its size");
            assert!(run("$f.WindowState='Maximized'", true, 14).0, "also if it's maximized");
            assert!(run("$t = New-Object Windows.Forms.Timer; $t.Interval=2500; $t.Add_Tick({ $t.Stop(); $f.FormBorderStyle='Sizable'; $f.SetBounds(90,90,900,500) }); $t.Start()", true, 18).0, "a game that sets its own size a bit later");
        }
        #[test]
        #[ignore = "opens windows, so only by hand"]
        fn screen_comes_to_the_front() {
            let open = |code: &str| { 
                let (c, start) = (game(code), Instant::now());
                let mut f = Family::new(c.id(), "");
                loop {
                    f.look();
                    if let Some(h) = window(&f, false) { std::thread::sleep(Duration::from_secs(1)); return (h, f, c) }
                    assert!(start.elapsed() < Duration::from_secs(60), "a window");
                    std::thread::sleep(Duration::from_millis(300));
                }
            };
            let a = open("$f.Text='The game'");
            let b = open("$f.FormBorderStyle='None'; $f.WindowState='Maximized'; $f.Text='Like Big Picture'");
            for h in [a.0, b.0, a.0, b.0, a.0] {
                to_front(h);
                std::thread::sleep(Duration::from_millis(400));
                let front = unsafe { GetForegroundWindow() };
                println!("in front: {}", front == h);
                assert!(front == h);
            }
            // The same for a game that you put away, or that is behind OpenClient.
            let mut a = a;
            unsafe { let _ = ShowWindow(a.0, SW_MINIMIZE); }
            std::thread::sleep(Duration::from_millis(600));
            a.1.look();
            assert!(window(&a.1, false).is_none() && shown(&a.1) == Some(true));
            assert!(resume(&a.1));
            println!("resumed: in front {}, put away {}", unsafe { GetForegroundWindow() } == a.0, unsafe { IsIconic(a.0) }.as_bool());
            assert!(unsafe { GetForegroundWindow() } == a.0 && !unsafe { IsIconic(a.0) }.as_bool(), "back in front");
            let mut b = b;
            assert!(a.1.stop() && b.1.stop());
        }
        #[test]
        #[ignore = "opens windows, so only by hand"]
        fn screen_leaves_other_windows_alone() {
            let r = run("", false, 12);
            assert!(!r.0 && r.1.right - r.1.left == 800, "only to the front"); assert!(r.2);
            let r = run("$f.FormBorderStyle='FixedDialog'; $f.Width=420; $f.Height=260", true, 12);
            assert!(!r.0 && r.3 == 0, "a small question before the game");
            let r = run("$f.FormBorderStyle='None'; $f.WindowState='Maximized'", true, 12);
            assert!(r.0 && r.3 == 0, "it already fills the screen");
        }
    }
}
