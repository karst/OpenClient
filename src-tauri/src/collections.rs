//! Collections: one cover on the main page for several games, like all parts of a series.
//! A module can group its own tiles, and you can do it by hand. What you do by hand always wins.

use crate::{installer, model::*, repos::slug, shelves, steamgriddb, sync::Timed, Core, R};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, path::PathBuf, sync::Mutex};

const SETTING: &str = "collections";
/// id -> which cover the file on this disk is. Only for this computer.
const COVERS: &str = "collection_covers";
/// Changing the list is reading, changing and writing. One at a time, or the sync could undo what you just did.
static ONE: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Collection {
    pub name: String,
    /// The shelf you chose. None = where most of its games are.
    pub shelf: Option<String>,
    /// "https://..." or "file:<sha256>", like the artwork of an app. Empty = made of the covers in it.
    pub cover: String,
    /// The order you chose. Games that aren't in here come after it.
    pub order: Vec<String>,
    /// Removed. We keep that, or a module would bring it back.
    pub gone: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Collections {
    pub all: BTreeMap<String, Timed<Collection>>,
    /// game -> its collection. Empty = you want it loose. Missing = the module decides.
    pub games: BTreeMap<String, Timed<String>>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Shown { pub id: String, pub name: String, pub shelf: Option<String>, pub cover: Option<String>, pub order: Vec<String>, /** Nobody touched it yet: a module made it. */ pub auto: bool }

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Here { src: String, path: String }

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Change { pub name: Option<String>, pub shelf: Option<String>, pub order: Option<Vec<String>> }

fn tidy(name: &str) -> String { name.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(100).collect() }

/// The same name gives the same id on every computer.
fn id_for(name: &str) -> String {
    let name = tidy(name).to_lowercase();
    let short: String = slug(&name).chars().take(40).collect();
    format!("c--{short}-{}", &installer::sha256(name.as_bytes())[..8])
}

/// It becomes the name of a folder, and it can come from another computer.
fn safe(id: &str) -> bool { id.starts_with("c--") && id.len() < 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || "-_".contains(c)) }

fn put<T>(slot: &mut Timed<T>, value: T) { *slot = Timed { time: now().max(slot.time + 1), value } }

impl Collections {
    pub fn merge(&mut self, other: &Self) {
        for (k, v) in other.all.iter().filter(|(k, _)| safe(k)) { self.all.entry(k.clone()).or_default().merge(v); }
        for (k, v) in &other.games { self.games.entry(k.clone()).or_default().merge(v); }
    }

    fn there(&self, id: &str) -> Option<&Collection> { self.all.get(id).map(|c| &c.value).filter(|c| !c.gone) }

    /// The collection that this game is in.
    pub fn of(&self, b: &AppBox) -> Option<String> {
        if let Some(yours) = self.games.get(&b.id) { return Some(yours.value.clone()).filter(|id| self.there(id).is_some()) }
        let id = id_for(b.shortcut.as_ref().map(|s| tidy(&s.collection)).filter(|n| !n.is_empty())?.as_str());
        (!self.all.get(&id).is_some_and(|c| c.value.gone)).then_some(id)
    }

    pub fn shown(&self, boxes: &[AppBox]) -> Vec<Shown> {
        let mut out: BTreeMap<String, Shown> = self.all.iter().filter(|(_, c)| !c.value.gone)
            .map(|(id, c)| (id.clone(), Shown { id: id.clone(), name: c.value.name.clone(), shelf: c.value.shelf.clone(), order: c.value.order.clone(), ..Default::default() })).collect();
        for b in boxes {
            let (Some(id), Some(s)) = (self.of(b), &b.shortcut) else { continue };
            out.entry(id.clone()).or_insert_with(|| Shown { id, name: tidy(&s.collection), auto: true, ..Default::default() });
        }
        out.into_values().collect()
    }

    /// Finds or makes a collection with this name.
    fn add(&mut self, name: &str, boxes: &[AppBox]) -> R<String> {
        let name = tidy(name);
        if name.is_empty() { return Err("Give the collection a name.".into()) }
        if let Some(c) = self.shown(boxes).into_iter().find(|c| c.name.to_lowercase() == name.to_lowercase()) { self.keep(&c.id, boxes)?; return Ok(c.id) }
        // One that you renamed still has the id of its old name.
        let id = std::iter::once(id_for(&name)).chain((2..).map(|n| id_for(&format!("{name} {n}")))).find(|id| self.there(id).is_none()).unwrap();
        put(self.all.entry(id.clone()).or_default(), Collection { name, ..Default::default() });
        Ok(id)
    }

    /// Makes one from a module yours, so that it can be changed.
    fn keep(&mut self, id: &str, boxes: &[AppBox]) -> R<()> {
        if self.there(id).is_some() { return Ok(()) }
        let c = self.shown(boxes).into_iter().find(|c| c.id == id).ok_or("That collection isn't there anymore.")?;
        put(self.all.entry(id.into()).or_default(), Collection { name: c.name, ..Default::default() });
        Ok(())
    }

    fn place(&mut self, games: &[String], to: Option<&str>, boxes: &[AppBox]) -> R<()> {
        if let Some(id) = to { self.keep(id, boxes)?; }
        for g in games.iter().filter(|g| boxes.iter().any(|b| b.id == **g)) { put(self.games.entry(g.clone()).or_default(), to.unwrap_or("").to_string()); }
        Ok(())
    }

    fn change(&mut self, id: &str, x: Change, boxes: &[AppBox]) -> R<()> {
        self.keep(id, boxes)?;
        let mut c = self.all[id].value.clone();
        if let Some(n) = x.name {
            let n = tidy(&n);
            if n.is_empty() { return Err("Give the collection a name.".into()) }
            if self.shown(boxes).iter().any(|o| o.id != id && o.name.to_lowercase() == n.to_lowercase()) { return Err(format!("There is already a collection called \"{n}\".")) }
            c.name = n;
        }
        if let Some(s) = x.shelf { c.shelf = Some(shelves::check(&s)?); }
        if let Some(o) = x.order { c.order = o; }
        put(self.all.get_mut(id).unwrap(), c);
        Ok(())
    }

    fn remove(&mut self, id: &str, boxes: &[AppBox]) -> R<()> {
        self.keep(id, boxes)?;
        // Say it per game too: a new collection with this name shouldn't pull them in again.
        let inside: Vec<String> = boxes.iter().filter(|b| self.of(b).as_deref() == Some(id)).map(|b| b.id.clone()).collect();
        self.place(&inside, None, boxes)?;
        put(self.all.get_mut(id).unwrap(), Collection { gone: true, ..Default::default() });
        Ok(())
    }

    /// An app got another id, because it joined the same app from a module.
    fn follow(&mut self, from: &str, to: &str) -> bool {
        let Some(c) = self.games.get(from).map(|t| t.value.clone()) else { return false };
        if self.games.contains_key(to) { return false }
        put(self.games.entry(to.into()).or_default(), c.clone());
        if let Some(t) = self.all.get_mut(&c).filter(|t| t.value.order.iter().any(|g| g == from)) {
            let mut v = t.value.clone();
            for g in v.order.iter_mut().filter(|g| *g == from) { *g = to.into(); }
            put(t, v);
        }
        true
    }
}

impl Core {
    pub fn collections(&self) -> Collections { self.db.setting(SETTING).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default() }

    fn change_collections<T>(&self, how: impl FnOnce(&mut Collections, &[AppBox]) -> R<T>) -> R<T> {
        let _one = ONE.lock().unwrap();
        let (mut c, boxes) = (self.collections(), self.db.boxes()?);
        let out = how(&mut c, &boxes)?;
        self.db.set_setting(SETTING, &serde_json::to_string(&c).map_err(|e| e.to_string())?)?;
        Ok(out)
    }

    /// Puts what's in the backup together with what's here. Returns the result.
    pub fn sync_collections(&self, there: &Collections) -> R<Collections> { self.change_collections(|c, _| { c.merge(there); Ok(c.clone()) }) }

    pub fn collection_follows(&self, from: &str, to: &str) { let _ = self.change_collections(|c, _| Ok(c.follow(from, to))); }

    /// For the UI, with the covers that are on this disk.
    pub fn shown_collections(&self, boxes: &[AppBox]) -> (Collections, Vec<Shown>) {
        let (c, here) = (self.collections(), self.covers_here());
        let mut shown = c.shown(boxes);
        for s in &mut shown {
            if c.all.get(&s.id).is_some_and(|c| !c.value.cover.is_empty()) { s.cover = here.get(&s.id).map(|h| h.path.clone()); }
        }
        (c, shown)
    }

    fn covers_here(&self) -> BTreeMap<String, Here> { self.db.setting(COVERS).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default() }

    /// The file of this cover, if it's on this disk.
    pub fn cover_file(&self, id: &str, src: &str) -> Option<PathBuf> { self.covers_here().get(id).filter(|h| h.src == src).map(|h| PathBuf::from(&h.path)).filter(|p| p.is_file()) }

    pub fn save_cover(&self, id: &str, data: &[u8], src: &str) -> R<()> {
        if !safe(id) { return Err("Unknown collection.".into()) }
        let _one = ONE.lock().unwrap();
        let path = steamgriddb::store(&self.art_dir(id), "grid", data)?.to_string_lossy().into_owned();
        let mut here = self.covers_here();
        here.insert(id.into(), Here { src: src.into(), path });
        self.db.set_setting(COVERS, &serde_json::to_string(&here).map_err(|e| e.to_string())?)
    }

    pub fn collection_add(&self, name: &str, games: &[String]) -> R<String> {
        self.change_collections(|c, boxes| { let id = c.add(name, boxes)?; c.place(games, Some(&id), boxes)?; Ok(id) })
    }
    pub fn collection_place(&self, games: &[String], to: Option<&str>) -> R<()> { self.change_collections(|c, boxes| c.place(games, to, boxes)) }
    pub fn collection_change(&self, id: &str, x: Change) -> R<()> { self.change_collections(|c, boxes| c.change(id, x, boxes)) }

    pub fn collection_remove(&self, id: &str) -> R<()> {
        self.change_collections(|c, boxes| c.remove(id, boxes))?;
        if safe(id) { let _ = fs::remove_dir_all(self.art_dir(id)); }
        Ok(())
    }

    /// A picture from SteamGridDB (`url`), from this computer (`path`), or the covers of the games again (neither).
    pub async fn collection_cover(&self, id: &str, url: Option<String>, path: Option<String>) -> R<()> {
        let (data, src) = match (url, path) {
            (Some(u), _) => (steamgriddb::fetch(&self.http, &u).await?, u),
            (_, Some(p)) => { let d = fs::read(p).map_err(|e| format!("Can't open that image: {e}"))?; let src = format!("file:{}", installer::sha256(&d)); (d, src) }
            _ => (vec![], String::new()),
        };
        if !src.is_empty() { self.save_cover(id, &data, &src)?; }
        self.change_collections(|c, boxes| { c.keep(id, boxes)?; let t = c.all.get_mut(id).unwrap(); let v = Collection { cover: src, ..t.value.clone() }; put(t, v); Ok(()) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game(id: &str, collection: &str) -> AppBox { AppBox { id: id.into(), shortcut: Some(Shortcut { collection: collection.into(), ..Default::default() }), ..Default::default() } }
    fn app(id: &str) -> AppBox { AppBox { id: id.into(), ..Default::default() } }
    fn ids(l: &[&str]) -> Vec<String> { l.iter().map(|s| s.to_string()).collect() }
    fn names(c: &Collections, b: &[AppBox]) -> Vec<String> { c.shown(b).into_iter().map(|s| s.name).collect() }

    #[test]
    fn a_module_groups_its_series_and_you_can_change_that() {
        let boxes = [game("red", "Phantom Mansion"), game("blue", "phantom  mansion"), game("kart", ""), app("rct")];
        let mut c = Collections::default();
        let id = c.of(&boxes[0]).unwrap();
        assert_eq!(c.of(&boxes[1]), Some(id.clone()), "capitals and spaces don't matter");
        assert!(c.of(&boxes[2]).is_none() && c.of(&boxes[3]).is_none());
        assert_eq!(names(&c, &boxes), ["Phantom Mansion"]);
        c.place(&ids(&["red"]), None, &boxes).unwrap();
        c.place(&ids(&["rct"]), Some(&id), &boxes).unwrap();
        assert!(c.of(&boxes[0]).is_none(), "you took it out");
        assert_eq!(c.of(&boxes[3]), Some(id.clone()));
        assert_eq!(c.of(&boxes[1]), Some(id), "the rest still follows the module");
    }

    #[test]
    fn what_you_remove_stays_away() {
        let boxes = [game("red", "Phantom Mansion"), app("rct")];
        let mut c = Collections::default();
        let id = c.of(&boxes[0]).unwrap();
        c.place(&ids(&["rct"]), Some(&id), &boxes).unwrap();
        c.remove(&id, &boxes).unwrap();
        assert!(names(&c, &boxes).is_empty());
        assert!(c.of(&game("new part", "Phantom Mansion")).is_none(), "also when the module adds another part");
        let again = c.add("Phantom Mansion", &boxes).unwrap();
        assert!(boxes.iter().all(|b| c.of(b).is_none()), "a new one starts empty");
        assert_eq!(names(&c, &boxes), ["Phantom Mansion"]);
        assert!(c.place(&[], Some("c--nothing"), &boxes).is_err());
        c.place(&ids(&["rct"]), Some(&again), &boxes).unwrap();
        assert_eq!(c.of(&boxes[1]), Some(again));
    }

    #[test]
    fn names_stay_apart() {
        let boxes = [app("a"), app("b")];
        let mut c = Collections::default();
        let first = c.add(" Flash ", &boxes).unwrap();
        assert_eq!(c.add("flash", &boxes).unwrap(), first, "the same one");
        c.change(&first, Change { name: Some("Old flash".into()), ..Default::default() }, &boxes).unwrap();
        let second = c.add("Flash", &boxes).unwrap();
        assert_ne!(first, second, "a renamed one doesn't come back under its old name");
        assert!(c.change(&second, Change { name: Some("old FLASH".into()), ..Default::default() }, &boxes).is_err());
        assert!(c.add("  ", &boxes).is_err() && c.change(&first, Change { shelf: Some("attic".into()), ..Default::default() }, &boxes).is_err());
        assert!(safe(&first) && safe(&id_for("ファントム / ..")), "a name in any language gives a safe folder");
    }

    #[test]
    fn a_renamed_series_keeps_its_games() {
        let boxes = [game("red", "Phantom Mansion")];
        let mut c = Collections::default();
        let id = c.of(&boxes[0]).unwrap();
        c.change(&id, Change { name: Some("Mansions".into()), order: Some(ids(&["red"])), ..Default::default() }, &boxes).unwrap();
        assert_eq!(c.of(&game("blue", "Phantom Mansion")), Some(id));
        assert_eq!(names(&c, &boxes), ["Mansions"]);
    }

    #[test]
    fn two_computers_end_up_the_same() {
        let boxes = [game("red", "Phantom Mansion"), app("rct")];
        let (mut pc, mut deck) = (Collections::default(), Collections::default());
        let a = pc.add("Parks", &boxes).unwrap();
        pc.place(&ids(&["rct"]), Some(&a), &boxes).unwrap();
        let b = deck.of(&boxes[0]).unwrap();
        deck.remove(&b, &boxes).unwrap();
        let (x, y) = (pc.clone(), deck.clone());
        pc.merge(&y);
        deck.merge(&x);
        assert_eq!(pc, deck);
        assert_eq!(pc.of(&boxes[1]), Some(a));
        assert!(pc.of(&boxes[0]).is_none());
        pc.merge(&Collections::default());
        assert_eq!(pc, deck, "an older OpenClient without collections changes nothing");
        let bad = Collections { all: [("c--../../home".to_string(), Timed { time: i64::MAX, value: Collection::default() })].into(), ..Default::default() };
        pc.merge(&bad);
        assert_eq!(pc, deck, "not a safe folder name");
    }

    #[test]
    fn an_app_that_joins_its_module_stays_in_its_collection() {
        let boxes = [app("own"), app("module")];
        let mut c = Collections::default();
        let id = c.add("Mine", &boxes).unwrap();
        c.place(&ids(&["own"]), Some(&id), &boxes).unwrap();
        c.change(&id, Change { order: Some(ids(&["x", "own"])), ..Default::default() }, &boxes).unwrap();
        assert!(c.follow("own", "module"));
        assert_eq!(c.of(&boxes[1]), Some(id.clone()));
        assert_eq!(c.all[&id].value.order, ["x", "module"]);
        assert!(!c.follow("other", "module"));
    }
}
