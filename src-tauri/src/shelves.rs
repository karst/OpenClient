//! Which shelf of the main page something belongs on.
//! The names and their order on the screen are in src/state/shelves.ts.

use crate::{model::*, R};

const SHELVES: [&str; 3] = ["games", "media", "apps"];

/// The shelf with this name. A side repo may use one that this version doesn't know yet.
fn known(name: &str) -> Option<&'static str> { SHELVES.into_iter().find(|s| *s == name) }

/// For names that the UI sends.
pub fn check(name: &str) -> R<String> { known(name).map(str::to_string).ok_or_else(|| format!("There is no shelf called \"{name}\".")) }

/// Is this repo ("owner/name") in the list of one of your side repos? Then that says where it goes.
pub fn listed(repo: &str, repos: &[Repo]) -> Option<&'static str> {
    let name = |a: &Suggested| a.repo.split('@').next().is_some_and(|r| r.eq_ignore_ascii_case(repo));
    repos.iter().flat_map(|r| &r.apps).filter(|a| name(a)).find_map(|a| match &a.shelf {
        Some(s) => known(s),
        None => Some("games"), // for now. Asking you would be silly, the next refresh will tell.
    })
}

/// None = nobody knows, so OpenClient has to ask you.
pub fn shelf_of(b: &AppBox, boxes: &[AppBox], repos: &[Repo]) -> Option<&'static str> {
    if let Some(own) = b.own_shelf.as_deref().and_then(known) { return Some(own) }
    if let Some(s) = &b.shortcut {
        // Something inside an app, like one Minecraft instance. Nearly always a game.
        return boxes.iter().find(|p| p.id == s.parent).and_then(|p| known(&p.tiles_shelf)).or(Some("games"));
    }
    known(&b.shelf)
        .or_else(|| listed(b.source.as_deref()?, repos))
        .or((b.id != b.repo_id).then_some("apps")) // from a side repo that doesn't say
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(id: &str, repo: &str, source: &str) -> AppBox { AppBox { id: id.into(), repo_id: repo.into(), source: Some(source.into()), ..Default::default() } }
    fn list(apps: &[(&str, &str)]) -> Vec<Repo> {
        let apps = apps.iter().map(|(r, s)| Suggested { repo: r.to_string(), shelf: Some(s.to_string()), ..Default::default() }).collect();
        vec![Repo { id: "m".into(), host: None, owner: "me".into(), name: "mods".into(), git_ref: None, mode: "manifest".into(), title: String::new(), error: None, entries: vec![], apps }]
    }

    #[test]
    fn tiles_go_where_the_module_says_and_the_app_itself_somewhere_else() {
        let dolphin = AppBox { shelf: "apps".into(), tiles_shelf: "games".into(), ..app("m--dolphin", "m", "d/d") };
        let player = AppBox { shelf: "media".into(), tiles_shelf: "media".into(), ..app("m--player", "m", "p/p") };
        let tile = |parent: &str| AppBox { id: "t".into(), repo_id: "m".into(), shortcut: Some(Shortcut { parent: parent.into(), ..Default::default() }), ..Default::default() };
        let all = [dolphin.clone(), player];
        assert_eq!(shelf_of(&dolphin, &all, &[]), Some("apps"));
        assert_eq!(shelf_of(&tile("m--dolphin"), &all, &[]), Some("games"));
        assert_eq!(shelf_of(&tile("m--player"), &all, &[]), Some("media"));
        assert_eq!(shelf_of(&tile("gone"), &all, &[]), Some("games"));
    }

    #[test]
    fn a_repo_of_your_own_uses_the_list_and_otherwise_asks() {
        let repos = list(&[("Big/Kart", "games"), ("a/b@v1", "apps"), ("x/y", "")]);
        assert_eq!(shelf_of(&app("big--kart", "big--kart", "big/kart"), &[], &repos), Some("games"));
        assert_eq!(listed("a/b", &repos), Some("apps"), "a version in the list doesn't matter");
        assert_eq!(shelf_of(&app("x--y", "x--y", "x/y"), &[], &repos), None, "the list doesn't say");
        assert_eq!(shelf_of(&app("q--q", "q--q", "q/q"), &[], &repos), None);
    }

    #[test]
    fn a_list_from_before_the_shelves_doesnt_lead_to_questions() {
        let mut repos = list(&[("x/y", "")]);
        repos[0].apps = serde_json::from_str(r#"[{"repo":"x/y","name":"Y"}]"#).unwrap();
        assert_eq!(shelf_of(&app("x--y", "x--y", "x/y"), &[], &repos), Some("games"));
    }

    #[test]
    fn your_own_choice_wins() {
        let b = AppBox { shelf: "apps".into(), own_shelf: Some("games".into()), ..app("m--x", "m", "x/x") };
        assert_eq!(shelf_of(&b, &[], &list(&[("x/x", "media")])), Some("games"));
    }

    #[test]
    fn a_shelf_from_the_future_is_ignored() {
        let b = AppBox { shelf: "holograms".into(), own_shelf: Some("music".into()), ..app("m--x", "m", "x/x") };
        assert_eq!(shelf_of(&b, &[], &[]), Some("apps"));
        assert!(check("music").is_err() && check("media").is_ok());
    }
}
