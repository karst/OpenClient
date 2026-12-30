//! One app, one box. You may have added PrismLauncher yourself, and later a side repo with a module
//! for PrismLauncher. This puts the two together: the module's box takes over everything from yours.

use crate::{installer, model::*, repos::RepoRef, Core, R};
use std::{fs, path::Path};

/// Is `own` a plain repo box for the same app as `module`, a box from a side repo?
fn same_app(own: &AppBox, module: &AppBox) -> bool {
    let plain = own.id == own.repo_id && own.module.is_none() && own.pinned_tag.is_none(); // a pinned version was a deliberate choice
    plain && module.id != module.repo_id && module.pinned_tag.is_none()
        && matches!((&own.source, &module.source), (Some(a), Some(b)) if a.eq_ignore_ascii_case(b))
}

/// Copies everything that's yours. What the side repo decides (name, rules, module) stays.
fn take_over(own: &AppBox, m: &mut AppBox) {
    if own.installed.is_some() {
        m.installed = own.installed.clone();
        m.previous = own.previous.clone();
        m.skipped = own.skipped.clone();
        m.library = own.library.clone();
        m.settings = own.settings.clone();
    }
    m.trusted |= own.trusted;
    m.favorite |= own.favorite;
    m.prerelease |= own.prerelease;
    if m.develop_repo.is_empty() { m.develop_repo = own.develop_repo.clone(); }
    m.no_backup |= own.no_backup;
    m.hide_playing |= own.hide_playing;
    m.contained = m.contained.or(own.contained);
    if m.own_shelf.is_none() { m.own_shelf = own.own_shelf.clone(); }
    m.appearance = own.appearance.clone();
    if own.sgdb_id.is_some() || own.no_art { m.is_on_sgdb(own.sgdb_id); }
    m.added_at = own.added_at;
    m.last_played = m.last_played.max(own.last_played);
    // The highest and not the sum: your other computers do this too, and nothing may be counted twice.
    for (d, s) in &own.playtime { let x = m.playtime.entry(d.clone()).or_default(); *x = (*x).max(*s); }
    for (k, v) in &own.save_dirs { m.save_dirs.entry(k.clone()).or_insert_with(|| v.clone()); }
    m.changed_at = now();
}

fn has_own_files(dir: &installer::BoxDir) -> bool {
    crate::has_files(&dir.data(), 8) || dir.current().is_dir() && !installer::user_files(&dir.current(), &dir.list("current")).is_empty()
}

impl Core {
    /// Is this repo's app already here through a side repo? Returns the name of that box.
    pub fn provided_by(&self, repo: &str) -> Option<String> {
        self.db.boxes().ok()?.into_iter().find(|b| b.id != b.repo_id && b.source.as_deref().is_some_and(|s| s.eq_ignore_ascii_case(repo))).map(|b| b.name)
    }

    pub fn join_twins(&self) {
        let boxes = self.db.boxes().unwrap_or_default();
        for m in &boxes {
            for own in boxes.iter().filter(|o| same_app(o, m)) {
                if let Err(e) = self.join(own, m) { self.log(&m.id, format!("Couldn't merge the two {} boxes: {e}", m.name)); }
            }
        }
    }

    /// The opposite: a side repo goes away, but its app stays, as a repo of your own.
    pub fn split(&self, m: &AppBox) -> R<()> {
        let r = RepoRef::parse(m.source.as_deref().ok_or("There is no app to keep.")?)?;
        let repo = Repo { git_ref: m.pinned_tag.clone(), ..Repo::new(&r, &r.name) };
        let own = AppBox { id: repo.id.clone(), repo_id: repo.id.clone(), kind: "app".into(), module: None, artwork: Default::default(), ..m.clone() };
        // "data" and "backup" stay in it: without those the app would look for its saves somewhere else.
        let (from, to) = (self.dir(&m.id).0, self.library_path(m.library.as_deref()).join(&own.id));
        if self.db.get(&own.id).is_ok() || to.exists() { return Err(format!("There is already a {} of your own.", m.name)) }
        self.db.save_repo(&repo)?;
        self.db.insert_box(&own)?;
        if from.exists() {
            if let Err(e) = fs::rename(&from, &to) { self.db.delete_repo(&repo.id)?; return Err(format!("Can't keep {}: {e}. Is it still running?", m.name)) }
        }
        self.copy_art(m, &own)?;
        self.collection_follows(&m.id, &own.id);
        self.log_repo(&repo, true);
        Ok(())
    }

    /// Copies artwork that the other box doesn't have yet.
    fn copy_art(&self, from: &AppBox, to: &AppBox) -> R<()> {
        let dir = self.art_dir(&to.id);
        let mut art = vec![];
        for (kind, p) in &from.artwork {
            if to.artwork.contains_key(kind) { continue }
            let Some(name) = Path::new(p).file_name() else { continue };
            if fs::create_dir_all(&dir).and_then(|_| fs::copy(p, dir.join(name))).is_ok() { art.push((kind.clone(), dir.join(name))); }
        }
        self.db.edit(&to.id, |b| for (kind, p) in art {
            if let Some(src) = from.art_src.get(&kind) { b.art_src.insert(kind.clone(), src.clone()); }
            if let Some(src) = from.art_here.get(&kind) { b.art_here.insert(kind.clone(), src.clone()); }
            b.artwork.insert(kind, p.to_string_lossy().into_owned());
        })
    }

    fn join(&self, own: &AppBox, m: &AppBox) -> R<()> {
        let _busy = (self.claim(&own.id)?, self.claim(&m.id)?);
        let (from, to) = (self.dir(&own.id), self.dir(&m.id));
        if own.installed.is_some() {
            // Both installed? Only ever set one aside if there's nothing of yours in it.
            if m.installed.is_some() && has_own_files(&to) {
                if has_own_files(&from) { return Err("both have files of their own. Uninstall the one you don't use.".into()) }
                // Yours is the empty one, so keep the module's install.
                let mut rest = own.clone();
                rest.installed = None;
                self.finish(&rest, m)?;
                let _ = fs::remove_dir_all(from.0);
                return Ok(());
            }
            let place = self.library_path(own.library.as_deref()).join(&m.id);
            let aside = to.0.with_extension("aside");
            if to.0.exists() {
                let _ = fs::remove_dir_all(&aside);
                fs::rename(&to.0, &aside).map_err(|e| e.to_string())?;
            }
            // Same location, so this is one quick rename.
            if let Err(e) = fs::rename(&from.0, &place) { let _ = fs::rename(&aside, &to.0); return Err(e.to_string()) }
            if let Err(e) = self.finish(own, m) {
                let _ = fs::rename(&place, &from.0);
                let _ = fs::rename(&aside, &to.0);
                return Err(e);
            }
            let _ = fs::remove_dir_all(aside);
            return Ok(());
        }
        self.finish(own, m)
    }

    fn finish(&self, own: &AppBox, m: &AppBox) -> R<()> {
        // Your artwork, unless you already chose some for the module's box.
        let old_art = self.art_dir(&own.id);
        self.copy_art(own, m)?;
        self.db.edit(&m.id, |b| take_over(own, b))?;
        self.collection_follows(&own.id, &m.id);
        if let Some(r) = self.db.repos()?.iter().find(|r| r.id == own.repo_id) { self.log_repo(r, false); }
        self.db.delete_repo(&own.repo_id)?;
        let _ = fs::remove_dir_all(old_art);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn b(id: &str, repo: &str, source: &str) -> AppBox { AppBox { id: id.into(), repo_id: repo.into(), source: Some(source.into()), ..Default::default() } }

    #[test]
    fn finds_only_real_twins() {
        let module = b("me--mods--prism", "me--mods", "Prism/Prism");
        let own = b("prism--prism", "prism--prism", "prism/prism");
        assert!(same_app(&own, &module) && !same_app(&module, &own));
        assert!(!same_app(&b("a--b", "a--b", "a/b"), &module));
        assert!(!same_app(&AppBox { pinned_tag: Some("v1".into()), ..own }, &module));
        assert!(!same_app(&module.clone(), &AppBox { id: "x--y--prism".into(), repo_id: "x--y".into(), ..module }), "two side repos may both have it");
    }

    #[test]
    fn keeps_what_is_yours() {
        let mut own = b("p", "p", "p/p");
        own.playtime = [("pc".to_string(), 500), ("deck".into(), 20)].into();
        own.favorite = true;
        own.settings.args = "--big".into();
        own.own_shelf = Some("media".into());
        own.installed = Some(Installed { version: "1".into(), asset: String::new(), sha256: String::new(), verified: true, executable: None, develop: false });
        let mut m = AppBox { name: "Module".into(), playtime: [("pc".to_string(), 60)].into(), ..b("m--p", "m", "p/p") };
        take_over(&own, &mut m);
        assert_eq!(m.own_shelf.as_deref(), Some("media"));
        assert_eq!((m.played(), m.favorite, m.settings.args.as_str(), m.name.as_str(), m.installed.is_some()), (520, true, "--big", "Module", true));
    }
}
