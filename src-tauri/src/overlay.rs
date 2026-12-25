//! OpenClient as a part of Steam's Big Picture, on Windows.
//!
//! Steam draws its overlay (the menu behind the Steam button) inside the picture of a game: every time the game shows a
//! new picture, Steam adds its menu to it. OpenClient's picture is made by the web view, in other programs where Steam
//! doesn't look. So we lay a see-through window over ours, and show an empty picture there again and again. Steam draws on that.
//! It lets the mouse through, until Steam's menu is open. We notice that by looking if there's something in our empty picture.
//!
//! That window is a small program of its own ("--steam-layer"). Steam remembers which programs have room for its menu, for
//! as long as they run. With a game open there would be two: you'd see the menu of the game, but your buttons would go to
//! the one behind it. So the small program closes when a game starts, and comes back when you do.

/// Were we started by Steam? It gives its games a number, and on Windows it also loads a file into them.
pub fn by_steam() -> bool {
    ["SteamGameId", "SteamOverlayGameId"].iter().any(|k| std::env::var(k).is_ok_and(|v| !v.is_empty() && v != "0")) || loaded()
}

/// Is a game open? Then Steam's menu belongs in the picture of the game, and not also in ours behind it.
static GAME: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub fn game(open: bool) { GAME.store(open, std::sync::atomic::Ordering::Relaxed); }

#[cfg(not(windows))]
pub fn loaded() -> bool { false }
#[cfg(not(windows))]
pub fn in_front(w: &tauri::WebviewWindow, _seconds: u64) { let _ = w.set_focus(); }
#[cfg(not(windows))]
pub fn start(_w: &tauri::WebviewWindow) {}
#[cfg(not(windows))]
pub fn helper() -> Option<i32> { None }

#[cfg(windows)]
pub use windows_only::*;

#[cfg(windows)]
mod windows_only {
    use std::{ffi::c_void, mem::zeroed, process::{Child, Command, Stdio}, time::{Duration, Instant}};
    use windows::{
        core::{w, Result, PCWSTR, PWSTR},
        Win32::{
            Foundation::{CloseHandle, COLORREF, HMODULE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
            Graphics::{Direct3D::{D3D_DRIVER_TYPE, D3D_DRIVER_TYPE_HARDWARE}, Direct3D11::*, Dwm::DwmExtendFrameIntoClientArea, Dxgi::{Common::*, *}, Gdi::ClientToScreen},
            System::{LibraryLoader::GetModuleHandleW, Threading::{AttachThreadInput, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION}},
            UI::{Controls::MARGINS, HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2}, WindowsAndMessaging::*},
        },
    };

    /// Did Steam load its overlay into this program?
    pub fn loaded() -> bool { unsafe { GetModuleHandleW(w!("gameoverlayrenderer64.dll")).is_ok() } }

    pub fn process_of(h: HWND) -> u32 { let mut id = 0; unsafe { GetWindowThreadProcessId(h, Some(&mut id)) }; id }

    /// Is this window one of Steam's own, like Big Picture?
    pub fn is_steam(h: HWND) -> bool {
        unsafe {
            let Ok(p) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process_of(h)) else { return false };
            let (mut path, mut n) = ([0u16; 1024], 1024u32);
            let ok = QueryFullProcessImageNameW(p, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut n).is_ok();
            let _ = CloseHandle(p);
            let path = String::from_utf16_lossy(&path[..n as usize]).to_lowercase();
            ok && ["steam.exe", "steamwebhelper.exe"].iter().any(|x| path.ends_with(&format!("\\{x}")))
        }
    }

    /// For the log of controller presses. It never names another program.
    pub fn who(h: HWND) -> &'static str { if h.is_invalid() { "behind nothing: no window has the focus" } else if process_of(h) == std::process::id() { "behind another window of its own" } else if is_steam(h) { "behind Steam" } else { "behind another program" } }

    /// Puts OpenClient in front of Steam. Big Picture takes a moment to step aside and may push itself in front again, so
    /// this keeps looking for a while. It only ever pushes Steam away, never a game or another program.
    pub fn in_front(w: &tauri::WebviewWindow, seconds: u64) {
        let w = w.clone();
        std::thread::spawn(move || {
            let Ok(main) = w.hwnd().map(|h| h.0 as isize) else { return };
            let (start, mut good) = (Instant::now(), 0);
            while start.elapsed() < Duration::from_secs(seconds) && good < 10 {
                let (main, front) = (HWND(main as *mut c_void), unsafe { GetForegroundWindow() });
                if !front.is_invalid() && process_of(front) == std::process::id() { good += 1; }
                else if front.is_invalid() || is_steam(front) {
                    good = 0;
                    unsafe {
                        if IsIconic(main).as_bool() { let _ = ShowWindow(main, SW_RESTORE); }
                        // Windows doesn't let a program take the front just like that. Being "always on top" for a moment does work.
                        for z in [HWND_TOPMOST, HWND_NOTOPMOST] { let _ = SetWindowPos(main, Some(z), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS); }
                    }
                    let _ = w.set_focus();
                } else { return } // a game, or something you opened yourself
                std::thread::sleep(Duration::from_millis(300));
            }
        });
    }

    pub fn start(w: &tauri::WebviewWindow) {
        if !loaded() { return }
        let Ok(main) = w.hwnd().map(|h| h.0 as isize) else { return };
        std::thread::spawn(move || unsafe {
            let main = HWND(main as *mut c_void);
            let (mut layer, mut left, mut tries) = (None::<Child>, false, 0);
            while IsWindow(Some(main)).as_bool() {
                // From the moment you start a game, until it closes or you come back here.
                let (game, front) = (super::GAME.load(std::sync::atomic::Ordering::Relaxed), GetForegroundWindow() == main);
                left = game && (left || !front);
                if game && !(left && front) {
                    if let Some(mut c) = layer.take() { let _ = c.kill(); let _ = c.wait(); }
                } else if layer.as_mut().is_none_or(|c| !matches!(c.try_wait(), Ok(None))) {
                    // If it can't work on this computer, it closes right away. Don't keep trying.
                    if layer.is_some() { tries += 1; }
                    if tries > 3 { return }
                    let me = std::env::current_exe().unwrap_or_default();
                    layer = Command::new(me).args(["--steam-layer", &(main.0 as isize).to_string()]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().ok();
                    if layer.is_none() { return }
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            if let Some(mut c) = layer { let _ = c.kill(); let _ = c.wait(); }
        });
    }

    /// Are we that small program? Then this goes on until OpenClient closes.
    pub fn helper() -> Option<i32> {
        let args: Vec<String> = std::env::args().collect();
        let main: isize = args.iter().position(|a| a == "--steam-layer").and_then(|i| args.get(i + 1))?.parse().ok()?;
        if !loaded() { return Some(2) }
        Some(layer(HWND(main as *mut c_void), D3D_DRIVER_TYPE_HARDWARE, |_, _| {}).is_err() as i32)
    }

    fn layer(main: HWND, driver: D3D_DRIVER_TYPE, draw: impl Fn(&ID3D11DeviceContext, &ID3D11RenderTargetView)) -> Result<()> {
        unsafe {
            // Count in real dots, like OpenClient does. Otherwise it's too small on a screen where everything is enlarged.
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            Layer::new(main, driver)?.run(draw)
        }
    }

    /// Windows only lets the program in front pass that on. These two windows belong together, so join it for a moment.
    unsafe fn give_focus(h: HWND) {
        if SetForegroundWindow(h).as_bool() && GetForegroundWindow() == h { return }
        let (me, front) = (GetCurrentThreadId(), GetWindowThreadProcessId(GetForegroundWindow(), None));
        let joined = front != 0 && front != me && AttachThreadInput(me, front, true).as_bool();
        let _ = SetForegroundWindow(h);
        if joined { let _ = AttachThreadInput(me, front, false); }
    }

    const ACROSS: u32 = 16;
    const DOWN: u32 = 9;
    /// A small message in a corner isn't the menu. The menu covers much more.
    const MENU: usize = (ACROSS * DOWN) as usize * 15 / 100;

    unsafe extern "system" fn events(h: HWND, m: u32, a: WPARAM, b: LPARAM) -> LRESULT { DefWindowProcW(h, m, a, b) }

    pub(super) struct Layer { main: HWND, pub(super) own: HWND, device: ID3D11Device, gpu: ID3D11DeviceContext, chain: IDXGISwapChain, look: ID3D11Texture2D, at: RECT, pub(super) open: bool }

    impl Layer {
        pub(super) unsafe fn new(main: HWND, driver: D3D_DRIVER_TYPE) -> Result<Self> {
            let class: PCWSTR = w!("OpenClientSteamLayer");
            let me = GetModuleHandleW(None)?;
            RegisterClassW(&WNDCLASSW { lpfnWndProc: Some(events), hInstance: me.into(), lpszClassName: class, ..zeroed() }); // a second time fails, and that's fine
            // Belongs to the main window, so it's always just above it.
            let own = CreateWindowExW(WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, class, w!("OpenClient"), WS_POPUP, 0, 0, 16, 16, Some(main), None, Some(me.into()), None)?;
            SetLayeredWindowAttributes(own, COLORREF(0), 255, LWA_ALPHA)?;
            // Now Windows also uses how see-through each dot is.
            DwmExtendFrameIntoClientArea(own, &MARGINS { cxLeftWidth: -1, cxRightWidth: -1, cyTopHeight: -1, cyBottomHeight: -1 })?;
            let desc = DXGI_SWAP_CHAIN_DESC {
                BufferDesc: DXGI_MODE_DESC { Width: 16, Height: 16, Format: DXGI_FORMAT_B8G8R8A8_UNORM, ..Default::default() },
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT, BufferCount: 1,
                OutputWindow: own, Windowed: true.into(), SwapEffect: DXGI_SWAP_EFFECT_SEQUENTIAL, Flags: 0, // "sequential" keeps the picture, so we can look at it afterwards
            };
            let (mut chain, mut device, mut gpu) = (None, None, None);
            let made = D3D11CreateDeviceAndSwapChain(None, driver, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION, Some(&desc), Some(&mut chain), Some(&mut device), None, Some(&mut gpu));
            if let Err(e) = made { let _ = DestroyWindow(own); return Err(e) }
            let (chain, device, gpu): (IDXGISwapChain, ID3D11Device, ID3D11DeviceContext) = (chain.unwrap(), device.unwrap(), gpu.unwrap());
            let mut look = None;
            device.CreateTexture2D(&D3D11_TEXTURE2D_DESC {
                Width: ACROSS, Height: DOWN, MipLevels: 1, ArraySize: 1, Format: DXGI_FORMAT_B8G8R8A8_UNORM, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_STAGING, BindFlags: 0, CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32, MiscFlags: 0,
            }, None, Some(&mut look))?;
            Ok(Layer { main, own, device, gpu, chain, look: look.unwrap(), at: RECT::default(), open: false })
        }

        unsafe fn run(&mut self, draw: impl Fn(&ID3D11DeviceContext, &ID3D11RenderTargetView)) -> Result<()> {
            let mut m = MSG::default();
            loop {
                while PeekMessageW(&mut m, None, 0, 0, PM_REMOVE).as_bool() {
                    if m.message == WM_QUIT { return Ok(()) }
                    let _ = TranslateMessage(&m);
                    DispatchMessageW(&m);
                }
                if !IsWindow(Some(self.main)).as_bool() || !IsWindow(Some(self.own)).as_bool() { return Ok(()) }
                self.follow()?;
                self.picture(&draw)?;
                let front = GetForegroundWindow();
                // Steam may bring this window to the front when you choose "Resume". It's the other one you need.
                if !self.open && front == self.own { give_focus(self.main); }
                let ours = front == self.main || front == self.own;
                std::thread::sleep(Duration::from_millis(if self.open { 1 } else if ours { 33 } else { 250 }));
            }
        }

        /// Stays exactly over the main window.
        pub(super) unsafe fn follow(&mut self) -> Result<()> {
            let show = IsWindowVisible(self.main).as_bool() && !IsIconic(self.main).as_bool();
            if show != IsWindowVisible(self.own).as_bool() { let _ = ShowWindow(self.own, if show { SW_SHOWNOACTIVATE } else { SW_HIDE }); }
            if !show { return Ok(()) }
            let (mut r, mut p) = (RECT::default(), POINT::default());
            GetClientRect(self.main, &mut r)?;
            let _ = ClientToScreen(self.main, &mut p);
            let at = RECT { left: p.x, top: p.y, right: p.x + r.right, bottom: p.y + r.bottom };
            if at == self.at || r.right < 1 || r.bottom < 1 { return Ok(()) }
            SetWindowPos(self.own, None, p.x, p.y, r.right, r.bottom, SWP_NOZORDER | SWP_NOACTIVATE)?;
            if (at.right - at.left, at.bottom - at.top) != (self.at.right - self.at.left, self.at.bottom - self.at.top) {
                self.gpu.ClearState();
                self.chain.ResizeBuffers(1, r.right as u32, r.bottom as u32, DXGI_FORMAT_UNKNOWN, DXGI_SWAP_CHAIN_FLAG(0))?;
            }
            self.at = at;
            Ok(())
        }

        /// Shows an empty picture, and looks at what Steam made of it. The test uses `draw` to play Steam.
        pub(super) unsafe fn picture(&mut self, draw: impl Fn(&ID3D11DeviceContext, &ID3D11RenderTargetView)) -> Result<()> {
            let (wide, high) = ((self.at.right - self.at.left) as u32, (self.at.bottom - self.at.top) as u32);
            if wide == 0 || high == 0 { return Ok(()) }
            let back: ID3D11Texture2D = self.chain.GetBuffer(0)?;
            let mut target = None;
            self.device.CreateRenderTargetView(&back, None, Some(&mut target))?;
            let target = target.unwrap();
            self.gpu.ClearRenderTargetView(&target, &[0.0; 4]);
            draw(&self.gpu, &target);
            self.chain.Present(self.open as u32, DXGI_PRESENT(0)).ok()?;

            for y in 0..DOWN { for x in 0..ACROSS {
                let (l, t) = ((x * 2 + 1) * wide / (ACROSS * 2), (y * 2 + 1) * high / (DOWN * 2));
                self.gpu.CopySubresourceRegion(&self.look, 0, x, y, 0, &back, 0, Some(&D3D11_BOX { left: l, top: t, front: 0, right: l + 1, bottom: t + 1, back: 1 }));
            } }
            let mut m = D3D11_MAPPED_SUBRESOURCE::default();
            self.gpu.Map(&self.look, 0, D3D11_MAP_READ, 0, Some(&mut m))?;
            let filled = (0..DOWN).map(|y| std::slice::from_raw_parts((m.pData as *const u8).add((y * m.RowPitch) as usize) as *const u32, ACROSS as usize).iter().filter(|c| **c != 0).count()).sum::<usize>();
            self.gpu.Unmap(&self.look, 0);

            let open = filled > MENU;
            if open != self.open { self.open = open; self.switch(); }
            Ok(())
        }

        /// With Steam's menu open, the mouse and keyboard are for the menu. Afterwards they're for OpenClient again.
        unsafe fn switch(&self) {
            let style = GetWindowLongPtrW(self.own, GWL_EXSTYLE);
            let through = (WS_EX_TRANSPARENT.0 | WS_EX_NOACTIVATE.0) as isize;
            SetWindowLongPtrW(self.own, GWL_EXSTYLE, if self.open { style & !through } else { style | through });
            let front = GetForegroundWindow();
            if self.open && front == self.main { give_focus(self.own); }
            if !self.open && front == self.own { give_focus(self.main); }
        }
    }

    impl Drop for Layer { fn drop(&mut self) { unsafe { let _ = DestroyWindow(self.own); } } }

    #[cfg(test)]
    mod tests {
        use super::*;
        use windows::Win32::Graphics::{Direct3D::D3D_DRIVER_TYPE_WARP, Gdi::{CreateSolidBrush, GetDC, GetPixel, ReleaseDC, UpdateWindow}};

        unsafe fn pump() { let mut m = MSG::default(); for _ in 0..20 { while PeekMessageW(&mut m, None, 0, 0, PM_REMOVE).as_bool() { DispatchMessageW(&m); } std::thread::sleep(Duration::from_millis(15)); } }
        unsafe fn color() -> u32 { let d = GetDC(None); let c = GetPixel(d, 300, 300).0; ReleaseDC(None, d); c }

        #[test]
        fn see_through_until_steam_draws() { unsafe {
            let me = GetModuleHandleW(None).unwrap();
            RegisterClassW(&WNDCLASSW { lpfnWndProc: Some(events), hInstance: me.into(), lpszClassName: w!("OpenClientTest"), hbrBackground: CreateSolidBrush(COLORREF(0x00ff00)), ..zeroed() });
            let main = CreateWindowExW(WS_EX_TOPMOST, w!("OpenClientTest"), w!("x"), WS_POPUP | WS_VISIBLE, 100, 100, 600, 500, None, None, Some(me.into()), None).unwrap();
            let _ = UpdateWindow(main);
            let _ = SetForegroundWindow(main);
            pump();
            let screen = color() == 0x00ff00;
            println!("a real screen: {screen}, in front: {}", GetForegroundWindow() == main);
            let mut l = Layer::new(main, D3D_DRIVER_TYPE_WARP).unwrap();
            l.follow().unwrap();
            let point = POINT { x: 300, y: 300 };
            for _ in 0..5 { l.picture(|_, _| {}).unwrap(); pump(); }
            println!("empty: {:06x}, mouse goes to main: {}", color(), WindowFromPoint(point) == main);
            assert!(!l.open);
            if screen { assert_eq!(color(), 0x00ff00, "you see OpenClient through it"); assert_eq!(WindowFromPoint(point), main); }

            for _ in 0..5 { l.picture(|c, t| c.ClearRenderTargetView(t, &[0.5, 0.0, 0.0, 0.5])).unwrap(); pump(); }
            println!("Steam's menu: {:06x}, mouse goes to the layer: {}, in front: {}", color(), WindowFromPoint(point) == l.own, GetForegroundWindow() == l.own);
            assert!(l.open);
            if screen { assert!(color() & 0xff > 0x60 && (color() >> 8 & 0xff) > 0x60, "a red haze over green"); assert_eq!(WindowFromPoint(point), l.own); }

            l.picture(|_, _| {}).unwrap(); pump();
            println!("closed again: {:06x}, in front: {}", color(), GetForegroundWindow() == main);
            assert!(!l.open);
            if screen { assert_eq!(WindowFromPoint(point), main); }
            SetWindowPos(main, None, 50, 50, 800, 550, SWP_NOZORDER).unwrap();
            l.follow().unwrap(); l.picture(|_, _| {}).unwrap();
            let mut r = RECT::default(); GetWindowRect(l.own, &mut r).unwrap();
            assert_eq!((r.left, r.top, r.right, r.bottom), (50, 50, 850, 600));
            drop(l);
            let _ = DestroyWindow(main);
        } }

        /// The other program in the test below.
        #[test]
        #[ignore]
        fn the_small_program() {
            let Ok(main) = std::env::var("LAYER_TEST") else { return };
            let start = Instant::now();
            // Pretends that Steam's menu is open from the 3rd to the 6th second.
            let _ = layer(HWND(main.parse::<isize>().unwrap() as *mut c_void), D3D_DRIVER_TYPE_WARP, |c, t| if (3..6).contains(&start.elapsed().as_secs()) { unsafe { c.ClearRenderTargetView(t, &[0.5, 0.0, 0.0, 0.5]) } });
        }

        #[test]
        fn as_a_program_of_its_own() { unsafe {
            let me = GetModuleHandleW(None).unwrap();
            RegisterClassW(&WNDCLASSW { lpfnWndProc: Some(events), hInstance: me.into(), lpszClassName: w!("OpenClientTest2"), hbrBackground: CreateSolidBrush(COLORREF(0x00ff00)), ..zeroed() });
            let main = CreateWindowExW(WS_EX_TOPMOST, w!("OpenClientTest2"), w!("x"), WS_POPUP | WS_VISIBLE, 100, 100, 600, 500, None, None, Some(me.into()), None).unwrap();
            let _ = UpdateWindow(main);
            give_focus(main);
            pump();
            let screen = color() == 0x00ff00 && GetForegroundWindow() == main;
            let mut c = Command::new(std::env::current_exe().unwrap()).args(["--ignored", "--exact", "overlay::windows_only::tests::the_small_program"]).env("LAYER_TEST", (main.0 as isize).to_string()).stdout(Stdio::null()).spawn().unwrap();
            let (start, mut seen) = (Instant::now(), vec![]);
            while start.elapsed() < Duration::from_secs(9) {
                pump();
                let f = GetForegroundWindow();
                let now = (color(), if f == main { "main" } else if process_of(f) != std::process::id() && !f.is_invalid() { "layer" } else { "?" });
                if seen.last() != Some(&now) { println!("{:.1} s: {:06x}, in front: {}", start.elapsed().as_secs_f32(), now.0, now.1); seen.push(now); }
            }
            assert!(c.try_wait().unwrap().is_none(), "stays open");
            if screen {
                assert!(seen.iter().any(|s| s.0 != 0x00ff00 && s.1 == "layer"), "the menu gets the keyboard");
                assert_eq!(seen.last(), Some(&(0x00ff00, "main")), "and gives it back");
            }
            let _ = DestroyWindow(main);
            let start = Instant::now();
            while c.try_wait().unwrap().is_none() { assert!(start.elapsed() < Duration::from_secs(5), "closes together with OpenClient"); pump(); }
        } }

        #[test]
        fn this_test_isnt_steam() { assert!(!loaded()); assert!(!is_steam(unsafe { GetForegroundWindow() })); }
    }
}
