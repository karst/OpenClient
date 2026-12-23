//! API keys. They go in the system keyring (Windows Credential Manager, macOS Keychain, KWallet/GNOME Keyring).
//! Gaming Mode on a Steam Deck has no keyring, while Desktop Mode does. What you fill in there should work in both,
//! so on such systems we always use a file only you can read.

use std::{fs, path::{Path, PathBuf}, sync::mpsc, time::Duration};

fn file(dir: &Path, name: &str) -> PathBuf { dir.join(format!("{name}.key")) }

pub fn has_gaming_mode() -> bool {
    cfg!(target_os = "linux") && fs::read_to_string("/etc/os-release").is_ok_and(|t| ["steamos", "bazzite", "chimeraos"].iter().any(|n| t.to_lowercase().contains(n)))
}

/// A keyring can hang while it waits for a password prompt nobody sees, so give up after a few seconds.
fn with_timeout<T: Send + 'static>(f: impl FnOnce() -> Option<T> + Send + 'static) -> Option<T> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || { let _ = tx.send(f()); });
    rx.recv_timeout(Duration::from_secs(4)).ok().flatten()
}

pub fn load(dir: &Path, name: &str) -> Option<String> {
    if let Ok(v) = std::env::var(name) { if !v.is_empty() { return Some(v) } }
    if let Ok(v) = fs::read_to_string(file(dir, name)) { return Some(v.trim().into()) }
    let entry = name.to_string();
    let found = with_timeout(move || keyring::Entry::new("OpenClient", &entry).ok()?.get_password().ok());
    // Saved in Desktop Mode by an older OpenClient. From now on Gaming Mode can find it too.
    if let Some(v) = found.as_ref().filter(|_| has_gaming_mode()) { let _ = write_private(&file(dir, name), v); }
    found
}

/// Returns where the key was saved: "keyring" or "file". An empty value deletes the key.
pub fn save(dir: &Path, name: &str, value: &str) -> Result<&'static str, String> {
    let _ = fs::remove_file(file(dir, name));
    let entry = name.to_string();
    if value.is_empty() {
        with_timeout(move || keyring::Entry::new("OpenClient", &entry).ok()?.delete_credential().ok());
        return Ok("removed");
    }
    let v = value.to_string();
    let stored = if has_gaming_mode() { None } else { with_timeout(move || {
        let e = keyring::Entry::new("OpenClient", &entry).ok()?;
        e.set_password(&v).ok()?;
        (e.get_password().ok()? == v).then_some(())
    }) };
    if stored.is_some() { return Ok("keyring") }
    write_private(&file(dir, name), value).map_err(|e| format!("Can't save the key: {e}"))?;
    Ok("file")
}

fn write_private(p: &Path, v: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut o = fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)]
    { use std::os::unix::fs::OpenOptionsExt; o.mode(0o600); }
    o.open(p)?.write_all(v.as_bytes())
}
