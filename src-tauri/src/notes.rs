//! What changed in the apps you installed: the text that a project writes with each release.
//! Only read when you open an app in Settings > Changelog > Apps, because GitHub allows 60 questions per hour.

use crate::{model::AppBox, repos::GitHub, R};
use serde::Serialize;
use std::{collections::HashMap, sync::{LazyLock, Mutex}, time::{Duration, Instant}};

/// One release, with what the project wrote about it.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Note {
    pub tag: String,
    pub date: String,
    pub prerelease: bool,
    pub text: String,
    /// The version you have.
    pub yours: bool,
}

const SHOWN: usize = 10;
const REMEMBER: Duration = Duration::from_secs(1800);
type Remembered = HashMap<String, (Instant, Vec<Note>)>;
/// By repo, until OpenClient closes. Opening the same app again then doesn't ask again.
static REMEMBERED: LazyLock<Mutex<Remembered>> = LazyLock::new(Default::default);

async fn of_repo(git: &GitHub<'_>, repo: &str) -> R<Vec<Note>> {
    if let Some((at, n)) = REMEMBERED.lock().unwrap().get(repo) { if at.elapsed() < REMEMBER { return Ok(n.clone()) } }
    let notes = git.notes(repo).await?;
    REMEMBERED.lock().unwrap().insert(repo.into(), (Instant::now(), notes.clone()));
    Ok(notes)
}

/// The newest releases of this app that say something. Empty = the project doesn't write anything there.
pub async fn of(git: &GitHub<'_>, b: &AppBox) -> R<Vec<Note>> {
    let Some(src) = &b.source else { return Ok(vec![]) };
    let mut all = of_repo(git, src).await?;
    if b.prerelease && !b.develop_repo.is_empty() {
        all.extend(of_repo(git, &b.develop_repo).await?.into_iter().map(|n| Note { prerelease: true, ..n }));
        all.sort_by(|x, y| y.date.cmp(&x.date));
    }
    Ok(pick(all, b.installed.as_ref().map(|i| i.version.as_str()), b.prerelease))
}

/// Leaves out test versions, unless you follow those, have one, or there's nothing else.
/// Your own version is always in it, also if ten newer ones came out.
fn pick(mut all: Vec<Note>, yours: Option<&str>, develop: bool) -> Vec<Note> {
    for n in &mut all { n.yours = yours == Some(n.tag.as_str()); }
    let any = develop || all.iter().all(|n| n.prerelease);
    let mut left = SHOWN;
    all.retain(|n| {
        if n.text.trim().is_empty() || !(any || !n.prerelease || n.yours) { return false }
        let room = left > 0;
        left = left.saturating_sub(1);
        room || n.yours
    });
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sites::tests::{no, serve, J};

    fn n(tag: &str, prerelease: bool, text: &str) -> Note { Note { tag: tag.into(), prerelease, text: text.into(), ..Default::default() } }
    fn tags(v: &[Note]) -> Vec<&str> { v.iter().map(|n| n.tag.as_str()).collect() }

    #[test]
    fn shows_the_versions_that_matter_to_you() {
        let all = vec![n("3-beta", true, "x"), n("2", false, "x"), n("1", false, " \n"), n("0-beta", true, "x")];
        assert_eq!(tags(&pick(all.clone(), Some("2"), false)), ["2"], "no test versions, and none without a text");
        assert_eq!(tags(&pick(all.clone(), Some("0-beta"), false)), ["2", "0-beta"], "but always the one you have");
        assert_eq!(tags(&pick(all, Some("2"), true)), ["3-beta", "2", "0-beta"]);
        assert_eq!(tags(&pick(vec![n("1-beta", true, "x")], None, false)), ["1-beta"], "there is nothing else");
        let many: Vec<Note> = (0..30).rev().map(|i| n(&i.to_string(), false, "x")).collect();
        let got = pick(many, Some("3"), false);
        assert_eq!((got.len(), got[10].tag.as_str(), got[10].yours), (11, "3", true));
    }

    #[tokio::test]
    async fn reads_what_a_project_wrote() {
        let (host, asked) = serve(|p, _| match p {
            "/api/v1/version" => (200, J, r#"{"version":"15.0"}"#.into()),
            "/api/v1/repos/me/game/releases?limit=30" => (200, J, r###"[
                {"tag_name":"v1","published_at":"2026-12-01T00:00:00Z","body":"First"},
                {"tag_name":"v2","published_at":"2026-12-05T00:00:00Z","body":"## New\n- Maps"},
                {"tag_name":"v3","draft":true,"body":"Secret"},
                {"tag_name":"v0","published_at":"2026-11-01T00:00:00Z","body":null}]"###.into()),
            _ => no(),
        });
        let http = reqwest::Client::new();
        let git = GitHub { http: &http, token: None };
        let b = AppBox { source: Some(format!("http://{host}/me/game")), ..Default::default() };
        let got = of(&git, &b).await.unwrap();
        assert_eq!(tags(&got), ["v2", "v1"]);
        assert_eq!(got[0].text, "## New\n- Maps");
        let before = asked.lock().unwrap().len();
        of(&git, &b).await.unwrap();
        assert_eq!(asked.lock().unwrap().len(), before, "the second time it still knows");
        assert!(of(&git, &AppBox::default()).await.unwrap().is_empty(), "your own program has no project");
    }

    #[tokio::test]
    async fn reads_gitlab_too() {
        let (host, _) = serve(|p, _| match p {
            "/api/v4/projects?per_page=1&simple=true" => (200, J, r#"[{"id":1}]"#.into()),
            "/api/v4/projects/me%2Fgame/releases?per_page=30" => (200, J, r#"[{"tag_name":"v9","released_at":"2027-01-01T00:00:00Z","upcoming_release":true,"description":"Later"},{"tag_name":"v2","released_at":"2026-12-01T00:00:00Z","description":"Better"}]"#.into()),
            _ => no(),
        });
        let http = reqwest::Client::new();
        let b = AppBox { source: Some(format!("http://{host}/me/game")), ..Default::default() };
        let got = of(&GitHub { http: &http, token: None }, &b).await.unwrap();
        assert_eq!((tags(&got), got[0].text.as_str()), (vec!["v2"], "Better"));
    }
}
