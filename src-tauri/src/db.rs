//! SQLite storage. Each box is saved as one JSON document, so adding a field later
//! doesn't need a database migration: missing fields simply get their default value.

use crate::model::{AppBox, Repo};
use rusqlite::{params, Connection, OptionalExtension};
use std::{path::Path, sync::Mutex};

pub struct Db(Mutex<Connection>);
type R<T> = Result<T, String>;

fn e(err: impl std::fmt::Display) -> String {
    format!("Database problem: {err}")
}

impl Db {
    pub fn open(path: &Path) -> R<Self> {
        let c = Connection::open(path).map_err(e)?;
        c.execute_batch(
            "PRAGMA foreign_keys = ON;
             PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS repos (id TEXT PRIMARY KEY, data TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS boxes (
                 id TEXT PRIMARY KEY,
                 repo_id TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
                 data TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
        )
        .map_err(e)?;
        Ok(Self(Mutex::new(c)))
    }

    /// Writes a complete copy to a new file, also while OpenClient is using this one.
    pub fn copy_to(&self, file: &Path) -> R<()> {
        self.0.lock().unwrap().execute("VACUUM INTO ?1", [file.to_string_lossy()]).map(|_| ()).map_err(e)
    }

    pub fn repos(&self) -> R<Vec<Repo>> {
        self.rows("SELECT data FROM repos ORDER BY rowid")
    }

    pub fn boxes(&self) -> R<Vec<AppBox>> {
        self.rows("SELECT data FROM boxes ORDER BY rowid")
    }

    fn rows<T: serde::de::DeserializeOwned>(&self, sql: &str) -> R<Vec<T>> {
        let c = self.0.lock().unwrap();
        let mut st = c.prepare(sql).map_err(e)?;
        let rows = st.query_map([], |r| r.get::<_, String>(0)).map_err(e)?;
        rows.map(|r| serde_json::from_str(&r.map_err(e)?).map_err(e)).collect()
    }

    pub fn get(&self, id: &str) -> R<AppBox> {
        Self::get_in(&self.0.lock().unwrap(), id)?.ok_or_else(|| "That box no longer exists.".into())
    }

    fn get_in(c: &Connection, id: &str) -> R<Option<AppBox>> {
        let s: Option<String> = c
            .query_row("SELECT data FROM boxes WHERE id = ?1", [id], |r| r.get(0))
            .optional()
            .map_err(e)?;
        s.map(|s| serde_json::from_str(&s).map_err(e)).transpose()
    }

    /// Read, change and save one box while holding the lock, so that two tasks
    /// (say, a download and a settings change) can't overwrite each other's work.
    pub fn edit<T>(&self, id: &str, change: impl FnOnce(&mut AppBox) -> T) -> R<T> {
        let c = self.0.lock().unwrap();
        let mut b = Self::get_in(&c, id)?.ok_or("That box no longer exists.")?;
        let out = change(&mut b);
        c.execute("UPDATE boxes SET data = ?2 WHERE id = ?1", params![id, serde_json::to_string(&b).map_err(e)?])
            .map_err(e)?;
        Ok(out)
    }

    pub fn save_repo(&self, repo: &Repo) -> R<()> {
        self.0.lock().unwrap().execute(
            "INSERT INTO repos (id, data) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET data = ?2",
            params![repo.id, serde_json::to_string(repo).map_err(e)?],
        ).map_err(e)?;
        Ok(())
    }

    pub fn insert_box(&self, b: &AppBox) -> R<()> {
        self.0.lock().unwrap().execute(
            "INSERT INTO boxes (id, repo_id, data) VALUES (?1, ?2, ?3)",
            params![b.id, b.repo_id, serde_json::to_string(b).map_err(e)?],
        ).map_err(e)?;
        Ok(())
    }

    pub fn delete_box(&self, id: &str) -> R<()> {
        self.0.lock().unwrap().execute("DELETE FROM boxes WHERE id = ?1", [id]).map_err(e)?;
        Ok(())
    }

    /// Also deletes the repo's boxes (ON DELETE CASCADE).
    pub fn delete_repo(&self, id: &str) -> R<()> {
        self.0.lock().unwrap().execute("DELETE FROM repos WHERE id = ?1", [id]).map_err(e)?;
        Ok(())
    }

    pub fn setting(&self, key: &str) -> Option<String> {
        self.0.lock().unwrap()
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0))
            .optional().ok().flatten()
    }

    pub fn set_setting(&self, key: &str, value: &str) -> R<()> {
        self.0.lock().unwrap().execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2",
            [key, value],
        ).map_err(e)?;
        Ok(())
    }
}
