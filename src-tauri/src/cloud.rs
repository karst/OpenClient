//! Getting the desktop app of a cloud service. OpenClient doesn't contain or copy any of them:
//! it opens the maker's own download page, or asks winget (part of Windows) to install the official version.

use crate::{model::OS, runner, R};
use serde::Serialize;

struct Service { id: &'static str, name: &'static str, winget: &'static str, windows: &'static str, macos: &'static str, linux: &'static str }

/// An empty link means: there is no official app for that system.
const SERVICES: [Service; 4] = [
    Service { id: "gdrive", name: "Google Drive", winget: "Google.GoogleDrive", windows: "https://www.google.com/drive/download/", macos: "https://www.google.com/drive/download/", linux: "" },
    Service { id: "dropbox", name: "Dropbox", winget: "Dropbox.Dropbox", windows: "https://www.dropbox.com/install", macos: "https://www.dropbox.com/install", linux: "https://www.dropbox.com/install-linux" },
    Service { id: "onedrive", name: "OneDrive", winget: "Microsoft.OneDrive", windows: "https://www.microsoft.com/microsoft-365/onedrive/download", macos: "https://www.microsoft.com/microsoft-365/onedrive/download", linux: "" },
    Service { id: "nextcloud", name: "Nextcloud", winget: "Nextcloud.NextcloudDesktop", windows: "https://nextcloud.com/install/", macos: "https://nextcloud.com/install/", linux: "https://nextcloud.com/install/" },
];

impl Service {
    fn page(&self, os: &str) -> &'static str { match os { "windows" => self.windows, "macos" => self.macos, _ => self.linux } }
}

#[derive(Serialize)]
pub struct App { id: &'static str, name: &'static str, /** Can it be installed with one click? */ direct: bool }

pub fn available() -> Vec<App> {
    let direct = OS == "windows" && winget().is_some();
    SERVICES.iter().filter(|s| !s.page(OS).is_empty()).map(|s| App { id: s.id, name: s.name, direct }).collect()
}

fn winget() -> Option<std::path::PathBuf> {
    runner::on_path("winget.exe").or_else(|| dirs::data_local_dir().map(|d| d.join("Microsoft/WindowsApps/winget.exe")).filter(|p| p.symlink_metadata().is_ok()))
}

pub fn page(id: &str) -> R<&'static str> {
    SERVICES.iter().find(|s| s.id == id).map(|s| s.page(OS)).filter(|p| !p.is_empty()).ok_or("There is no official app for this system.".into())
}

/// Runs winget in a window of its own, so you see what happens and can answer its questions
/// (such as accepting the maker's terms). Waits until it's done.
pub fn install(id: &str) -> R<()> {
    let s = SERVICES.iter().find(|s| s.id == id).ok_or("Unknown service.")?;
    let mut c = std::process::Command::new(winget().ok_or("Windows' own installer (winget) isn't available here. Use the download page.")?);
    c.args(["install", "--exact", "--id", s.winget, "--source", "winget"]);
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; c.creation_flags(0x10); } // CREATE_NEW_CONSOLE
    let ok = c.status().map_err(|e| format!("Couldn't start the installer: {e}"))?.success();
    if ok { Ok(()) } else { Err(format!("{} wasn't installed. You can also use its download page.", s.name)) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_link_is_safe_and_linux_only_gets_what_exists() {
        for s in &SERVICES { for os in ["windows", "macos", "linux"] { let p = s.page(os); assert!(p.is_empty() || p.starts_with("https://"), "{} {os}", s.id); } }
        assert_eq!(SERVICES.iter().filter(|s| !s.page("linux").is_empty()).map(|s| s.name).collect::<Vec<_>>(), ["Dropbox", "Nextcloud"]);
    }
}
