//! A tiny program that starts one Steam game, for the Windows Start menu. OpenClient carries it inside itself.
//!
//! Start (and Start11) looks for the picture of a tile next to the program that the tile starts. So every game needs a
//! program of its own. This one reads its own file name: "440.exe" opens steam://rungameid/440, and Steam does the rest.
#![windows_subsystem = "windows"] // no black window

#[link(name = "shell32")]
extern "system" { fn ShellExecuteW(window: isize, verb: *const u16, file: *const u16, args: *const u16, dir: *const u16, show: i32) -> isize; }

fn main() {
    let Some(number) = std::env::current_exe().ok().and_then(|p| Some(p.file_stem()?.to_str()?.to_string())) else { return };
    if number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) { return }
    let link: Vec<u16> = format!("steam://rungameid/{number}\0").encode_utf16().collect();
    unsafe { ShellExecuteW(0, std::ptr::null(), link.as_ptr(), std::ptr::null(), std::ptr::null(), 1); }
}
