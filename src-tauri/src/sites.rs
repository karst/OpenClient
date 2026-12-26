//! Git sites other than GitHub, like Codeberg, GitLab, or a server that a project runs itself.
//! There are two kinds: Forgejo and Gitea speak one language, and GitLab another. Both are translated here
//! to the same `Release` that GitHub gives, so the rest of OpenClient doesn't notice the difference.
//!
//! Some sites have a filter against bots. OpenClient always says who it is and never works around such a filter.

use crate::{model::*, notes::Note, repos::{net, ApiRelease, RepoRef}, R};
use reqwest::{Client, StatusCode};
use serde::{de::DeserializeOwned, Deserialize};
use std::{collections::HashMap, sync::{LazyLock, Mutex}, time::{Duration, Instant}};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind { Forgejo, GitLab }

/// What we found out about each site. Only until OpenClient closes: a project can move its server to other software.
static KINDS: LazyLock<Mutex<HashMap<String, Kind>>> = LazyLock::new(|| Mutex::new([("codeberg.org", Kind::Forgejo), ("gitea.com", Kind::Forgejo), ("gitlab.com", Kind::GitLab)].map(|(h, k)| (h.to_string(), k)).into()));

/// Always https. Only debug builds may talk to a test server on this computer.
fn local(host: &str) -> bool { cfg!(debug_assertions) && host.starts_with("127.0.0.1:") }
pub fn web(host: &str) -> String { format!("{}://{host}", if local(host) { "http" } else { "https" }) }

fn enc(s: &str) -> String {
    s.bytes().map(|c| if c.is_ascii_alphanumeric() || b"-_.~".contains(&c) { (c as char).to_string() } else { format!("%{c:02X}") }).collect()
}

fn blocked(host: &str) -> String {
    format!("{host} doesn't let OpenClient in. It probably has a filter against bots, and OpenClient doesn't work around those. You can still download the project from its own page.")
}

struct Answer { status: StatusCode, html: bool, body: reqwest::Response }

async fn get(http: &Client, url: &str) -> R<Answer> {
    let body = http.get(url).header("Accept", "application/json, */*;q=0.5").timeout(Duration::from_secs(20)).send().await.map_err(net)?;
    let html = body.headers().get("content-type").and_then(|v| v.to_str().ok()).is_some_and(|t| t.starts_with("text/html"));
    Ok(Answer { status: body.status(), html, body })
}

/// None = it isn't there.
async fn json<T: DeserializeOwned>(http: &Client, host: &str, url: &str) -> R<Option<T>> { read(host, get(http, url).await?).await }

async fn read<T: DeserializeOwned>(host: &str, a: Answer) -> R<Option<T>> {
    match a.status {
        StatusCode::NOT_FOUND => Ok(None),
        StatusCode::TOO_MANY_REQUESTS => Err(format!("{host} asks to slow down. Try again later.")),
        // A web page where data should be: that's a filter, or a page to sign in.
        s if a.html || (s == StatusCode::SERVICE_UNAVAILABLE) => Err(blocked(host)),
        StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED => Err(format!("{host} doesn't show this to visitors. OpenClient only works with public projects there.")),
        s if !s.is_success() => Err(format!("{host} answered with error {s}.")),
        _ => a.body.json().await.map(Some).map_err(|_| format!("{host} sent something that OpenClient doesn't understand.")),
    }
}

async fn kind(http: &Client, host: &str) -> R<Kind> {
    if let Some(k) = KINDS.lock().unwrap().get(host) { return Ok(*k) }
    let shut = |a: &Answer| [403, 429, 503].contains(&a.status.as_u16());
    let forgejo = get(http, &format!("{}/api/v1/version", web(host))).await?;
    let mut refused = shut(&forgejo);
    let mut found = None;
    if forgejo.status.is_success() && !forgejo.html && forgejo.body.json::<serde_json::Value>().await.is_ok_and(|v| v["version"].is_string()) { found = Some(Kind::Forgejo); }
    if found.is_none() {
        let gitlab = get(http, &format!("{}/api/v4/projects?per_page=1&simple=true", web(host))).await?;
        refused |= shut(&gitlab);
        if gitlab.status.is_success() && !gitlab.html && gitlab.body.json::<serde_json::Value>().await.is_ok_and(|v| v.is_array()) { found = Some(Kind::GitLab); }
    }
    let k = found.ok_or_else(|| if refused { blocked(host) } else { format!("OpenClient doesn't know what kind of site {host} is. It works with GitHub, GitLab, Forgejo (like Codeberg) and Gitea.") })?;
    KINDS.lock().unwrap().insert(host.into(), k);
    Ok(k)
}

#[derive(Deserialize)]
struct LabRelease {
    tag_name: String,
    #[serde(default)]
    released_at: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    upcoming_release: bool,
    #[serde(default)]
    assets: LabAssets,
    #[serde(default, rename = "_links")]
    links: LabSelf,
}
#[derive(Default, Deserialize)]
struct LabAssets { #[serde(default)] links: Vec<LabLink> }
#[derive(Default, Deserialize)]
struct LabSelf { #[serde(default, rename = "self")] page: String }
#[derive(Deserialize)]
struct LabLink { name: String, url: String, #[serde(default)] direct_asset_url: Option<String> }

/// On GitLab a download can be called "Windows version". Then the link itself tells what the file is called.
fn lab_asset(l: LabLink) -> Asset {
    let last = |u: &str| u.split(['?', '#']).next().and_then(|u| u.rsplit('/').next()).unwrap_or("").to_string();
    let url = l.direct_asset_url.filter(|u| !u.is_empty()).unwrap_or_else(|| l.url.clone());
    let name = [l.name.clone(), last(&url), last(&l.url)].into_iter().find(|n| crate::repos::supported(n)).unwrap_or(l.name);
    // Names become file names, so nothing that looks like a path.
    Asset { name: name.replace(['/', '\\'], "-"), url, size: 0, digest: None }
}

impl From<LabRelease> for Release {
    fn from(r: LabRelease) -> Self {
        Release { tag: r.tag_name, page: r.links.page, prerelease: false, date: r.released_at.unwrap_or_default(), assets: r.assets.links.into_iter().map(lab_asset).collect() }
    }
}

impl From<LabRelease> for Note {
    fn from(r: LabRelease) -> Self {
        Note { tag: r.tag_name, date: r.released_at.unwrap_or_default(), prerelease: false, text: crate::cut(r.description.unwrap_or_default(), 20_000), yours: false }
    }
}

/// Downloads have to be https too.
fn secure(mut r: Release) -> Release {
    r.assets.retain(|a| a.url.starts_with("https://") || a.url.strip_prefix("http://").and_then(|u| u.split('/').next()).is_some_and(local));
    r
}

fn project(r: &RepoRef, k: Kind) -> (String, String) {
    let host = r.host.clone().unwrap_or_default();
    let at = match k {
        Kind::Forgejo => format!("{}/api/v1/repos/{}/{}", web(&host), r.owner, r.name),
        Kind::GitLab => format!("{}/api/v4/projects/{}", web(&host), enc(&format!("{}/{}", r.owner, r.name))),
    };
    (host, at)
}

/// Recent releases, in the shape that the caller wants. None = the project doesn't exist.
async fn list<T: From<ApiRelease> + From<LabRelease>>(http: &Client, r: &RepoRef) -> R<Option<Vec<T>>> {
    let k = kind(http, r.site()).await?;
    let (host, at) = project(r, k);
    Ok(match k {
        Kind::Forgejo => json::<Vec<ApiRelease>>(http, &host, &format!("{at}/releases?limit=30")).await?
            .map(|v| v.into_iter().filter(|r| !r.draft).map(Into::into).collect()),
        Kind::GitLab => json::<Vec<LabRelease>>(http, &host, &format!("{at}/releases?per_page=30")).await?
            .map(|v| v.into_iter().filter(|r| !r.upcoming_release).map(Into::into).collect()),
    })
}

/// Recent releases, newest first. None = the project doesn't exist.
pub async fn releases(http: &Client, r: &RepoRef) -> R<Option<Vec<Release>>> {
    let Some(mut all) = list::<Release>(http, r).await? else { return Ok(None) };
    all.sort_by(|a, b| b.date.cmp(&a.date));
    Ok(Some(all.into_iter().map(secure).collect()))
}

/// What the project wrote about those releases.
pub async fn notes(http: &Client, r: &RepoRef) -> R<Vec<Note>> {
    let mut all = list::<Note>(http, r).await?.ok_or_else(|| format!("{} can't find {}/{}.", r.site(), r.owner, r.name))?;
    all.sort_by(|a, b| b.date.cmp(&a.date));
    Ok(all)
}

/// One release by its tag. None = there is no such release.
pub async fn tagged(http: &Client, r: &RepoRef, tag: &str) -> R<Option<Release>> {
    let k = kind(http, r.site()).await?;
    let (host, at) = project(r, k);
    Ok(match k {
        Kind::Forgejo => json::<ApiRelease>(http, &host, &format!("{at}/releases/tags/{}", enc(tag))).await?.map(Into::into),
        Kind::GitLab => json::<LabRelease>(http, &host, &format!("{at}/releases/{}", enc(tag))).await?.map(Into::into),
    }.map(secure))
}

/// The newest normal release, or the newest test version if there is nothing else. None = no releases at all.
pub async fn latest(http: &Client, r: &RepoRef) -> R<Option<Release>> {
    let all = releases(http, r).await?.ok_or_else(|| format!("{} can't find {}/{}. Is the link right, and the project public?", r.site(), r.owner, r.name))?;
    let normal = all.iter().position(|r| !r.prerelease).unwrap_or(0);
    Ok(all.into_iter().nth(normal))
}

/// One file from the project. None = it isn't there.
pub async fn bytes(http: &Client, r: &RepoRef, path: &str) -> R<Option<Vec<u8>>> {
    let k = kind(http, r.site()).await?;
    let (host, at) = project(r, k);
    let url = match (k, &r.git_ref) {
        (Kind::Forgejo, None) => format!("{at}/raw/{path}"),
        (Kind::Forgejo, Some(g)) => format!("{at}/raw/{path}?ref={}", enc(g)),
        (Kind::GitLab, g) => format!("{at}/repository/files/{}/raw?ref={}", enc(path), enc(g.as_deref().unwrap_or("HEAD"))),
    };
    let a = get(http, &url).await?;
    if a.status == StatusCode::NOT_FOUND { return Ok(None) }
    if a.html || [403, 429, 503].contains(&a.status.as_u16()) { return Err(blocked(&host)) }
    if !a.status.is_success() { return Err(format!("{host} answered with error {}.", a.status)) }
    let data = a.body.bytes().await.map_err(net)?;
    if data.len() > 2_000_000 { return Err(format!("{path} is too large.")) }
    Ok(Some(data.to_vec()))
}

// ---------------------------------------------------------------- searching

/// Searched always. Sites that you already have an app from are added to these.
pub const SEARCHED: [&str; 2] = ["codeberg.org", "gitlab.com"];

/// A project that was found.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Hit { pub repo: String, pub name: String, pub author: String, pub about: String, pub stars: u64 }

#[derive(Deserialize)]
struct Found { #[serde(default)] data: Vec<TeaRepo> }
#[derive(Deserialize)]
struct TeaRepo {
    full_name: String,
    #[serde(default)] description: Option<String>,
    #[serde(default)] stars_count: u64,
    #[serde(default)] release_counter: Option<u64>,
    #[serde(default)] archived: bool,
    #[serde(default)] private: bool,
}
#[derive(Deserialize)]
struct LabRepo { path_with_namespace: String, #[serde(default)] description: Option<String>, #[serde(default)] star_count: u64 }

/// Sites that asked us to stop searching for a while, and until when.
static RESTING: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Default::default);
type Remembered = HashMap<(String, String), (Instant, Vec<Hit>)>;
/// What was just found, by site and words. Searching for the same thing again then doesn't ask the site again.
static REMEMBERED: LazyLock<Mutex<Remembered>> = LazyLock::new(Default::default);
const REMEMBER: Duration = Duration::from_secs(600);

/// A site that didn't answer.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Problem { pub site: String, pub text: String }

fn resting(host: &str) -> Option<String> {
    let left = RESTING.lock().unwrap().get(host)?.checked_duration_since(Instant::now())?;
    let n = left.as_secs().div_ceil(60).max(1);
    Some(format!("{host} doesn't allow more searches from visitors without an account right now. OpenClient can ask again in about {n} minute{}.", if n == 1 { "" } else { "s" }))
}

/// The site said "too many". It often tells how many seconds to wait. If not, five minutes is polite.
fn rest(host: &str, a: &Answer) -> String {
    let secs = a.body.headers().get("retry-after").and_then(|v| v.to_str().ok()?.trim().parse().ok()).unwrap_or(300u64).clamp(30, 3600);
    RESTING.lock().unwrap().insert(host.into(), Instant::now() + Duration::from_secs(secs));
    resting(host).unwrap_or_default()
}

/// The page where you can search on the site itself.
pub fn search_page(host: &str, query: &str) -> R<String> {
    if !crate::repos::good_host(host) { return Err("That isn't a site.".into()) }
    let gitlab = KINDS.lock().unwrap().get(host) == Some(&Kind::GitLab);
    Ok(format!("{}/{}{}", web(host), if gitlab { "explore/projects?name=" } else { "explore/repos?q=" }, enc(query)))
}

/// One site, unless it needs rest or we still know the answer.
async fn search_calmly(http: &Client, host: &str, query: &str) -> R<Vec<Hit>> {
    let key = (host.to_string(), query.to_lowercase());
    if let Some((at, hits)) = REMEMBERED.lock().unwrap().get(&key) { if at.elapsed() < REMEMBER { return Ok(hits.clone()) } }
    if let Some(e) = resting(host) { return Err(e) }
    let hits = search_one(http, host, query).await?;
    let mut all = REMEMBERED.lock().unwrap();
    all.retain(|_, (at, _)| at.elapsed() < REMEMBER);
    all.insert(key, (Instant::now(), hits.clone()));
    Ok(hits)
}

/// Projects on one site that published something. Whether it runs on this computer only shows once you add it.
async fn search_one(http: &Client, host: &str, query: &str) -> R<Vec<Hit>> {
    let hit = |path: &str, about: Option<String>, stars| {
        let r = RepoRef::parse(&format!("{}/{path}", web(host))).ok()?;
        Some(Hit { repo: r.full(), name: r.name.clone(), author: r.owner.clone(), about: crate::short(&about.unwrap_or_default(), 60), stars })
    };
    let (at, q) = (web(host), enc(query));
    match kind(http, host).await? {
        Kind::Forgejo => {
            let url = format!("{at}/api/v1/repos/search?q={q}&includeDesc=true&archived=false&limit=30");
            let mut a = get(http, &format!("{url}&sort=stars&order=desc")).await?;
            // Older versions can't sort by stars. Only then ask again: any other "no" is really a no.
            if a.status == StatusCode::UNPROCESSABLE_ENTITY { a = get(http, &url).await?; }
            if a.status == StatusCode::TOO_MANY_REQUESTS { return Err(rest(host, &a)) }
            let found = read::<Found>(host, a).await?;
            Ok(found.map(|f| f.data).unwrap_or_default().into_iter().filter(|r| r.release_counter != Some(0) && !r.archived && !r.private).filter_map(|r| hit(&r.full_name, r.description, r.stars_count)).collect())
        }
        Kind::GitLab => {
            let a = get(http, &format!("{at}/api/v4/projects?search={q}&simple=true&archived=false&visibility=public&order_by=star_count&sort=desc&per_page=20")).await?;
            if a.status == StatusCode::TOO_MANY_REQUESTS { return Err(rest(host, &a)) }
            let list = read::<Vec<LabRepo>>(host, a).await?.unwrap_or_default();
            // GitLab doesn't say in this list which projects have downloads, so ask that per project, all at the same time.
            let mut jobs = tokio::task::JoinSet::new();
            for h in list.into_iter().filter_map(|r| hit(&r.path_with_namespace, r.description, r.star_count)) {
                let http = http.clone();
                jobs.spawn(async move { let r = RepoRef::parse(&h.repo).ok()?; releases(&http, &r).await.ok()??.iter().any(|r| !r.assets.is_empty()).then_some(h) });
            }
            let mut out = vec![];
            while let Some(j) = jobs.join_next().await { if let Ok(Some(h)) = j { out.push(h); } }
            Ok(out)
        }
    }
}

/// Searches all sites at the same time. Returns what was found, and the sites that didn't answer.
pub async fn search(http: &Client, hosts: Vec<String>, query: &str) -> (Vec<Hit>, Vec<Problem>) {
    let mut jobs = tokio::task::JoinSet::new();
    for h in hosts { let (http, q) = (http.clone(), query.to_string()); jobs.spawn(async move { search_calmly(&http, &h, &q).await.map_err(|e| Problem { text: if e.contains(&h) { e } else { format!("{h}: {e}") }, site: h }) }); }
    let (mut hits, mut problems) = (vec![], vec![]);
    while let Some(j) = jobs.join_next().await { match j { Ok(Ok(h)) => hits.extend(h), Ok(Err(e)) => problems.push(e), Err(_) => {} } }
    let q = query.to_lowercase();
    // Names that match go first, and then the ones that most people like.
    hits.sort_by_key(|h| (!h.name.to_lowercase().contains(&q), std::cmp::Reverse(h.stars), h.repo.clone()));
    problems.sort_by(|a, b| a.site.cmp(&b.site));
    (hits, problems)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::{io::{Read, Write}, sync::Arc};

    /// A tiny web server. Every answer is a status, a kind of content, and a text. It remembers what was asked.
    pub fn serve(answer: impl Fn(&str, &str) -> (u16, &'static str, String) + Send + Sync + 'static) -> (String, Arc<Mutex<Vec<String>>>) {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let host = l.local_addr().unwrap().to_string();
        let (asked, me, answer) = (Arc::new(Mutex::new(vec![])), host.clone(), Arc::new(answer));
        let log = asked.clone();
        std::thread::spawn(move || for s in l.incoming().flatten() {
            let (log, me, answer) = (log.clone(), me.clone(), answer.clone());
            std::thread::spawn(move || {
                let (mut s, mut buf, mut got) = (s, [0; 4096], String::new());
                while !got.contains("\r\n\r\n") { match s.read(&mut buf) { Ok(n) if n > 0 => got += &String::from_utf8_lossy(&buf[..n]), _ => return } }
                let path = got.split(' ').nth(1).unwrap_or("").to_string();
                log.lock().unwrap().push(got);
                let (code, kind, text) = answer(&path, &me);
                let _ = write!(s, "HTTP/1.1 {code} X\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len());
            });
        });
        (host, asked)
    }

    pub const J: &str = "application/json";
    pub fn no() -> (u16, &'static str, String) { (404, J, "{}".into()) }
    fn at(host: &str, path: &str) -> RepoRef { RepoRef::parse(&format!("http://{host}/{path}")).unwrap() }

    #[tokio::test]
    async fn reads_a_forgejo_site() {
        let (host, asked) = serve(|p, me| {
            let rel = |tag: &str, pre: bool, day: u8| format!(r#"{{"tag_name":"{tag}","html_url":"https://x/{tag}","prerelease":{pre},"draft":false,"published_at":"2026-12-0{day}T10:00:00Z","assets":[{{"name":"app-{tag}-linux-x64.tar.gz","size":5,"browser_download_url":"http://{me}/dl/{tag}"}},{{"name":"odd.zip","size":5,"browser_download_url":"http://evil.org/odd.zip"}}]}}"#);
            match p {
                "/api/v1/version" => (200, J, r#"{"version":"15.0.1+gitea-1.22.0"}"#.into()),
                "/api/v1/repos/projects/Game/releases?limit=30" => (200, J, format!("[{},{}]", rel("2.0-beta", true, 9), rel("1.4", false, 5))),
                "/api/v1/repos/projects/Game/releases/tags/1.3" => (200, J, rel("1.3", false, 1)),
                "/api/v1/repos/projects/Empty/releases?limit=30" => (200, J, "[]".into()),
                "/api/v1/repos/projects/Game/raw/openclient-repo.json?ref=dev%2Fone" => (200, "text/plain", "hello".into()),
                _ => no(),
            }
        });
        let http = Client::builder().user_agent("OpenClient/test").build().unwrap();
        let game = at(&host, "projects/Game");
        let new = latest(&http, &game).await.unwrap().unwrap();
        assert_eq!((new.tag.as_str(), new.assets.len()), ("1.4", 1), "not the beta, and no download without https");
        assert_eq!(releases(&http, &game).await.unwrap().unwrap()[0].tag, "2.0-beta");
        assert_eq!(tagged(&http, &game, "1.3").await.unwrap().unwrap().tag, "1.3");
        assert!(tagged(&http, &game, "9").await.unwrap().is_none());
        assert!(latest(&http, &at(&host, "projects/Empty")).await.unwrap().is_none());
        assert!(latest(&http, &at(&host, "projects/Gone")).await.unwrap_err().contains("can't find projects/Gone"));
        assert_eq!(bytes(&http, &at(&host, "projects/Game@dev/one"), "openclient-repo.json").await.unwrap().unwrap(), b"hello");
        assert!(bytes(&http, &game, "openclient-repo.json").await.unwrap().is_none());

        // The same through the door that the rest of OpenClient uses. Your GitHub token stays home.
        let git = crate::repos::GitHub { http: &http, token: Some("ghp_secret".into()) };
        assert_eq!(git.release(&game.full(), None).await.unwrap().unwrap().tag, "1.4");
        assert_eq!(git.list(&game.full()).await.unwrap().unwrap().len(), 2);
        assert!(git.manifest(&game).await.unwrap().is_none());
        let asked = asked.lock().unwrap();
        assert!(asked.iter().all(|a| !a.contains("ghp_secret") && !a.to_lowercase().contains("authorization")));
        assert!(asked.iter().all(|a| a.contains("OpenClient/test")), "we always say who we are");
        assert_eq!(asked.iter().filter(|a| a.contains("/api/v1/version")).count(), 1, "asks what kind of site it is only once");
    }

    #[tokio::test]
    async fn reads_a_gitlab_site() {
        let (host, _) = serve(|p, me| match p {
            // GitLab sends you to a page to sign in for addresses that it doesn't know.
            "/api/v1/version" => (200, "text/html; charset=utf-8", "<html>Sign in</html>".into()),
            "/api/v4/projects?per_page=1&simple=true" => (200, J, r#"[{"id":1}]"#.into()),
            "/api/v4/projects/group%2Fsub%2Fgame/releases?per_page=30" => (200, J, format!(r#"[
                {{"tag_name":"v3","released_at":"2027-01-01T00:00:00Z","upcoming_release":true,"assets":{{"links":[]}}}},
                {{"tag_name":"v2","released_at":"2026-12-01T00:00:00Z","_links":{{"self":"https://x/v2"}},"assets":{{"count":2,"sources":[],"links":[
                    {{"name":"Windows build","url":"http://{me}/files/game-win-x64.zip","direct_asset_url":"http://{me}/-/releases/v2/downloads/win"}},
                    {{"name":"game-linux.AppImage","url":"http://{me}/files/1"}}]}}}}]"#)),
            "/api/v4/projects/group%2Fsub%2Fgame/repository/files/openclient-repo.json/raw?ref=HEAD" => (200, "text/plain", "x".into()),
            _ => no(),
        });
        let http = Client::new();
        let r = at(&host, "group/sub/game");
        let new = latest(&http, &r).await.unwrap().unwrap();
        assert_eq!((new.tag.as_str(), new.page.as_str()), ("v2", "https://x/v2"), "v3 isn't out yet");
        assert_eq!(new.assets.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["game-win-x64.zip", "game-linux.AppImage"]);
        assert!(new.assets[0].url.ends_with("/downloads/win"));
        assert_eq!(bytes(&http, &r, "openclient-repo.json").await.unwrap().unwrap(), b"x");
    }

    #[tokio::test]
    async fn searches_more_than_one_site() {
        let (tea, _) = serve(|p, _| match p {
            "/api/v1/version" => (200, J, r#"{"version":"1.20"}"#.into()),
            // An older one, that doesn't know how to sort by stars.
            "/api/v1/repos/search?q=space%20game&includeDesc=true&archived=false&limit=30" => (200, J, r#"{"ok":true,"data":[
                {"full_name":"me/other","description":"A space game","stars_count":90,"release_counter":3},
                {"full_name":"me/space-game-src","stars_count":5,"release_counter":0},
                {"full_name":"me/Space Game","stars_count":5,"release_counter":1}]}"#.into()),
            _ => (422, J, "{}".into()),
        });
        let (lab, _) = serve(|p, me| match p {
            "/api/v4/projects?per_page=1&simple=true" => (200, J, "[]".into()),
            p if p.starts_with("/api/v4/projects?search=space%20game&") => (200, J, r#"[{"path_with_namespace":"g/p/has","star_count":7,"description":null},{"path_with_namespace":"g/none","star_count":70}]"#.into()),
            "/api/v4/projects/g%2Fp%2Fhas/releases?per_page=30" => (200, J, format!(r#"[{{"tag_name":"1","assets":{{"links":[{{"name":"a.zip","url":"http://{me}/a.zip"}}]}}}}]"#)),
            "/api/v4/projects/g%2Fnone/releases?per_page=30" => (200, J, r#"[{"tag_name":"1","assets":{"links":[]}}]"#.into()),
            _ => no(),
        });
        let (shut, _) = serve(|_, _| (403, "text/html", "no".into()));
        let (hits, problems) = search(&Client::new(), vec![tea.clone(), lab.clone(), shut.clone()], "space game").await;
        assert_eq!(hits.iter().map(|h| (h.name.as_str(), h.author.as_str(), h.stars)).collect::<Vec<_>>(), [("other", "me", 90), ("has", "g/p", 7)]);
        assert_eq!(hits[0].repo, format!("http://{tea}/me/other"));
        assert!(problems.len() == 1 && problems[0].site == shut, "one closed door doesn't hide the rest: {problems:?}");
    }

    #[tokio::test]
    async fn gives_a_site_rest_when_it_asks() {
        let (host, asked) = serve(|p, _| match p {
            "/api/v1/version" => (200, J, r#"{"version":"15"}"#.into()),
            p if p.contains("q=good") => (200, J, r#"{"data":[{"full_name":"a/good","release_counter":1}]}"#.into()),
            _ => (429, "text/html", "Too many requests".into()),
        });
        let http = Client::new();
        let searches = || asked.lock().unwrap().iter().filter(|a| a.contains("/repos/search")).count();
        let look = async |q: &str| search(&http, vec![host.clone()], q).await;
        assert_eq!(look("good").await.0.len(), 1);
        assert_eq!(look("Good").await.0.len(), 1);
        assert_eq!(searches(), 1, "the same words don't ask the site again");
        let (hits, problems) = look("other").await;
        assert!(hits.is_empty() && problems[0].text.contains("about 5 minutes"), "{problems:?}");
        assert_eq!(searches(), 2, "a no is not a reason to ask again right away");
        assert_eq!(look("third").await.1.len(), 1);
        assert_eq!(searches(), 2, "and not for other words either");
        assert_eq!(look("good").await.0.len(), 1, "what we already know still shows");
        assert_eq!(search_page("codeberg.org", "my game").unwrap(), "https://codeberg.org/explore/repos?q=my%20game");
        assert_eq!(search_page("gitlab.com", "a&b").unwrap(), "https://gitlab.com/explore/projects?name=a%26b");
        assert!(search_page("evil/..", "x").is_err());
    }

    #[tokio::test]
    async fn says_it_when_a_site_blocks_us() {
        let http = Client::new();
        let (host, _) = serve(|_, _| (403, "text/html", "<title>Access Denied</title>".into()));
        let e = latest(&http, &at(&host, "a/b")).await.unwrap_err();
        assert!(e.contains(&host) && e.contains("filter against bots"), "{e}");
        let (host, _) = serve(|_, _| (200, "text/html", "<h1>My cat</h1>".into()));
        assert!(latest(&http, &at(&host, "a/b")).await.unwrap_err().contains("doesn't know what kind of site"));
        // The filter can also start later, on a site we already know.
        let (host, _) = serve(|p, _| if p == "/api/v1/version" { (200, J, r#"{"version":"1"}"#.into()) } else { (200, "text/html", "<p>Making sure you're not a bot</p>".into()) });
        assert!(latest(&http, &at(&host, "a/b")).await.unwrap_err().contains("filter against bots"));
        assert!(bytes(&http, &at(&host, "a/b"), "x").await.is_err());
    }
}
