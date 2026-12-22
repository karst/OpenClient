//! Tiles on the main page that a module added, like one Minecraft instance. They look and work like
//! any other box (artwork, favorite, play time), but start another app with extra options.

use crate::{model::*, repos::slug, rpc, Core, R};
use serde_json::{json, Value};
use std::sync::Arc;

/// Different names can look the same after cleaning them up, so add a bit of the fingerprint.
fn tile_id(parent: &str, id: &str) -> String {
    let short: String = slug(id).chars().take(40).collect();
    format!("{parent}--pin--{short}-{}", &crate::installer::sha256(id.as_bytes())[..8])
}

pub fn tile(id: &str, parent: &AppBox, s: &Shortcut) -> AppBox {
    let (sgdb_name, sgdb_id) = if s.artwork.is_empty() { (parent.sgdb_name.clone(), parent.sgdb_id) } else { (s.artwork.clone(), None) };
    AppBox {
        id: id.into(), repo_id: parent.repo_id.clone(), kind: "shortcut".into(), name: s.title.clone(), description: s.subtitle.clone(),
        sgdb_for: Some(sgdb_name.clone()), sgdb_name, sgdb_id, appearance: Appearance { tint: None, ..parent.appearance.clone() },
        shortcut: Some(s.clone()), added_at: now(), ..Default::default()
    }
}

impl Core {
    pub fn pin(self: &Arc<Self>, parent: &AppBox, id: &str, shortcut: Option<Shortcut>) -> R<Value> {
        let id = tile_id(&parent.id, id);
        let exists = self.db.get(&id).is_ok();
        match shortcut {
            Some(s) => {
                let s = Shortcut { parent: parent.id.clone(), ..s };
                if exists { self.db.edit(&id, |b| { b.name = s.title.clone(); b.description = s.subtitle.clone(); b.shortcut = Some(s.clone()); if !s.artwork.is_empty() { b.look_for(&s.artwork); } })?; }
                else { self.db.insert_box(&tile(&id, parent, &s))?; }
                self.log_pin(&id, Some(s));
                if !exists { let me = self.clone(); tauri::async_runtime::spawn(async move { let _ = me.auto_art(&id).await; }); }
            }
            None if exists => self.unpin(&id)?,
            None => {}
        }
        self.changed();
        Ok(json!(true))
    }

    pub fn unpin(&self, id: &str) -> R<()> {
        if self.db.get(id)?.shortcut.is_none() { return Err("That isn't a shortcut.".into()) }
        self.db.delete_box(id)?;
        let _ = std::fs::remove_dir_all(self.art_dir(id));
        self.log_pin(id, None);
        self.changed();
        Ok(())
    }

    /// Which of these names have a tile? Modules know them by their own names.
    pub fn pins(&self, parent: &AppBox, names: &[String]) -> R<Value> {
        let boxes = self.db.boxes()?;
        Ok(json!(names.iter().filter(|n| { let id = tile_id(&parent.id, n); boxes.iter().any(|b| b.id == id) }).collect::<Vec<_>>()))
    }

    /// The box to start, and the options to start it with.
    pub fn target_of(&self, b: AppBox) -> R<(AppBox, Vec<String>)> {
        let Some(s) = b.shortcut else { return Ok((b, vec![])) };
        let parent = self.db.get(&s.parent)?;
        if parent.installed.is_none() { return Err(format!("Install {} first.", parent.name)) }
        let m = parent.module.as_ref().filter(|m| m.enabled).ok_or_else(|| format!("Turn on the {} module in the Modules tab of the settings first.", parent.name))?;
        let mut args = s.args;
        rpc::fill_args(m, &self.place(&parent), &mut args);
        Ok((parent, args))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_tile_can_look_for_other_artwork_than_its_app() {
        let app = AppBox { id: "prism".into(), sgdb_name: "PrismLauncher".into(), sgdb_id: Some(7), ..Default::default() };
        let t = tile("t", &app, &Shortcut { artwork: "Minecraft".into(), ..Default::default() });
        assert_eq!((t.sgdb_name.as_str(), t.sgdb_id), ("Minecraft", None));
        let t = tile("t", &app, &Shortcut::default());
        assert_eq!((t.sgdb_name.as_str(), t.sgdb_id), ("PrismLauncher", Some(7)));
    }
    #[test]
    fn a_new_search_name_forgets_the_old_game() {
        let mut b = AppBox { sgdb_name: "Minecraft".into(), sgdb_for: Some("Minecraft".into()), sgdb_id: Some(7), ..Default::default() };
        b.look_for("Minecraft");
        assert_eq!(b.sgdb_id, Some(7));
        b.look_for("PrismLauncher");
        assert_eq!((b.sgdb_name.as_str(), b.sgdb_id), ("PrismLauncher", None));
        // An older OpenClient already took over the new name, but kept the old game.
        let mut b = AppBox { sgdb_name: "PrismLauncher".into(), sgdb_id: Some(7), ..Default::default() };
        b.look_for("PrismLauncher");
        assert_eq!(b.sgdb_id, None);
        b.sgdb_id = Some(8); // chosen since
        b.look_for("PrismLauncher");
        assert_eq!(b.sgdb_id, Some(8));
    }
    #[test]
    fn every_name_gets_its_own_tile() {
        assert_ne!(tile_id("p", "My Pack!"), tile_id("p", "My Pack?"));
        assert_eq!(tile_id("p", "My Pack!"), tile_id("p", "My Pack!"));
        assert!(tile_id("p", "../../x").chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
    }
}
