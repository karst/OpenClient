//! Talks to GitHub: understands repo links, reads manifests and releases,
//! and works out which release file belongs to this computer. Repos on other sites are passed on to sites.rs.

use crate::model::*;
use regex::{Regex, RegexBuilder};
use reqwest::{Client, StatusCode};
use serde::Deserialize;

type R<T> = Result<T, String>;

/// Debug builds may point at a fake GitHub for tests. Release builds always use the real one.
fn base(var: &str, real: &str) -> String {
    if cfg!(debug_assertions) {
        if let Ok(v) = std::env::var(var) {
            return v;
        }
    }
    real.into()
}

#[derive(Clone, Debug, PartialEq)]
pub struct RepoRef {
    /// Like "codeberg.org". None = GitHub.
    pub host: Option<String>,
    /// On GitLab this can be more than one folder, like "group/part".
    pub owner: String,
    pub name: String,
    pub git_ref: Option<String>,
}

impl RepoRef {
    /// Accepts "owner/repo", "owner/repo@tag" and the links people copy from a browser. Without a site it's GitHub.
    pub fn parse(input: &str) -> R<Self> {
        let bad = || "That doesn't look like a repo. Use a link to the project, or owner/repo for GitHub.".to_string();
        let s = input.trim();
        let low = s.to_lowercase();
        let mut path = low.starts_with("git@github.com:").then(|| &s["git@github.com:".len()..]);
        let mut host = None;
        if path.is_none() {
            let rest = ["https://", "http://"].iter().find_map(|p| low.starts_with(p).then(|| &s[p.len()..]));
            let first = rest.unwrap_or(s).split('/').next().unwrap_or("");
            // Names of people on GitHub have no dots, so "codeberg.org/someone/game" is a link without https.
            if rest.is_some() || (first.contains('.') && rest.unwrap_or(s).split('/').filter(|p| !p.is_empty()).count() > 2) {
                let h = first.to_lowercase();
                path = Some(rest.unwrap_or(s)[first.len()..].trim_start_matches('/'));
                if !["github.com", "www.github.com"].contains(&h.as_str()) { host = Some(h); }
            }
        }
        let path = path.unwrap_or(s);
        if path.contains("://") || host.as_deref().is_some_and(|h| !good_host(h)) { return Err(bad()) }
        let path = path.split(['?', '#']).next().unwrap_or("").trim_matches('/');
        // A branch may contain slashes, so take everything after the "@".
        let (path, at) = path.split_once('@').map_or((path, None), |(p, r)| (p, Some(r)));
        let parts: Vec<&str> = path.split('/').collect();
        // Where the name of the project ends and the page inside it starts. GitLab puts "-" there.
        const PAGES: [&str; 14] = ["releases", "src", "tree", "blob", "raw", "issues", "pulls", "wiki", "commits", "tags", "branches", "actions", "packages", "activity"];
        let end = match (&host, parts.iter().position(|p| *p == "-")) {
            (Some(_), Some(n)) => n,
            (Some(_), None) => parts.iter().skip(2).position(|p| PAGES.contains(p)).map_or(parts.len(), |n| n + 2),
            (None, _) => 2,
        };
        if end < 2 || parts.len() < 2 { return Err(bad()) }
        let (owner, name) = (parts[..end - 1].join("/"), parts[end - 1]);
        let name = name.strip_suffix(".git").unwrap_or(name);
        let page = parts[end..].join("/");
        let page = page.strip_prefix("-/").unwrap_or(&page);
        let in_link = ["tree/", "releases/tag/", "src/branch/", "src/tag/"].iter().find_map(|p| page.strip_prefix(p))
            .or_else(|| page.strip_prefix("releases/").filter(|r| host.is_some() && !r.contains('/') && *r != "latest"));
        let git_ref = at.or(in_link);
        let ok = |s: &str| !s.is_empty() && s != "." && s != ".." && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
        let ok_ref = git_ref.is_none_or(|r| {
            !r.is_empty() && !r.contains("..") && r.chars().all(|c| c.is_ascii_alphanumeric() || "-_./+".contains(c))
        });
        if !owner.split('/').all(ok) || !ok(name) || !ok_ref {
            return Err(bad());
        }
        Ok(Self { host, owner, name: name.into(), git_ref: git_ref.map(Into::into) })
    }

    /// The names of people on GitHub have no "_", so "git_" can never be one of those.
    pub fn id(&self) -> String {
        let id = format!("{}--{}", slug(&self.owner), slug(&self.name));
        match &self.host { None => id, Some(h) => format!("git_{}_{id}", slug(h)) }
    }
    /// "owner/repo" for GitHub, and the whole link for other sites. `parse` understands both.
    pub fn full(&self) -> String {
        let path = format!("{}/{}", self.owner, self.name);
        match &self.host { None => path, Some(h) => format!("{}/{path}", crate::sites::web(h)) }
    }
    pub fn site(&self) -> &str { self.host.as_deref().unwrap_or("GitHub") }
    /// The same, with the version it should stay on: "owner/repo@v1".
    pub fn input(&self) -> String { format!("{}{}", self.full(), self.git_ref.as_ref().map(|g| format!("@{g}")).unwrap_or_default()) }
}

/// "codeberg.org" or "git.example.org:3000"
pub fn good_host(h: &str) -> bool {
    let (name, port) = h.split_once(':').map_or((h, None), |(n, p)| (n, Some(p)));
    name.contains('.') && name.split('.').all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        && port.is_none_or(|p| p.parse::<u16>().is_ok_and(|p| p > 0))
}

/// Ids become folder names, so only keep characters that are safe on every system.
pub fn slug(s: &str) -> String {
    s.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' }).collect()
}

pub struct GitHub<'a> {
    pub http: &'a Client,
    pub token: Option<String>,
}

/// Forgejo and Gitea use the same shape.
#[derive(Deserialize)]
pub struct ApiRelease {
    tag_name: String,
    #[serde(default)]
    html_url: String,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    published_at: Option<String>,
    /// What the project wrote about it.
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    assets: Vec<ApiAsset>,
}
#[derive(Deserialize)]
struct ApiAsset {
    name: String,
    browser_download_url: String,
    size: u64,
    digest: Option<String>,
}

impl From<ApiRelease> for Release {
    fn from(r: ApiRelease) -> Self {
        Release {
            tag: r.tag_name,
            page: r.html_url,
            prerelease: r.prerelease,
            date: r.published_at.unwrap_or_default(),
            assets: r.assets.into_iter()
                .map(|a| Asset { name: a.name, url: a.browser_download_url, size: a.size, digest: a.digest })
                .collect(),
        }
    }
}

impl From<ApiRelease> for crate::notes::Note {
    fn from(r: ApiRelease) -> Self {
        Self { tag: r.tag_name, date: r.published_at.unwrap_or_default(), prerelease: r.prerelease, text: crate::cut(r.body.unwrap_or_default(), 20_000), yours: false }
    }
}

impl GitHub<'_> {
    async fn api<T: serde::de::DeserializeOwned>(&self, path: &str) -> R<Option<T>> {
        let mut req = self.http
            .get(format!("{}{path}", base("OPENCLIENT_GITHUB_API", "https://api.github.com")))
            .header("Accept", "application/vnd.github+json")
            .timeout(std::time::Duration::from_secs(20));
        if let Some(t) = &self.token {
            req = req.bearer_auth(t);
        }
        let res = req.send().await.map_err(net)?;
        match res.status() {
            StatusCode::NOT_FOUND => Ok(None),
            StatusCode::UNAUTHORIZED => Err("GitHub rejected your token. Check it in the Gear menu.".into()),
            StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS => Err(
                "GitHub's hourly limit is used up (60 checks without a token). Try again later, or add a GitHub token in the Gear menu.".into(),
            ),
            s if !s.is_success() => Err(format!("GitHub answered with error {s}.")),
            _ => res.json().await.map(Some).map_err(net),
        }
    }

    /// The newest release (or the pinned one). None = the repo has no releases.
    pub async fn release(&self, repo: &str, tag: Option<&str>) -> R<Option<Release>> {
        let r = RepoRef::parse(repo)?;
        if r.host.is_some() { return match tag { Some(t) => crate::sites::tagged(self.http, &r, t).await, None => crate::sites::latest(self.http, &r).await } }
        if let Some(t) = tag {
            return Ok(self.api::<ApiRelease>(&format!("/repos/{repo}/releases/tags/{t}")).await?.map(Into::into));
        }
        if let Some(r) = self.api::<ApiRelease>(&format!("/repos/{repo}/releases/latest")).await? {
            return Ok(Some(r.into()));
        }
        // "latest" skips pre-releases. Some projects only ever publish those.
        let all = self.api::<Vec<ApiRelease>>(&format!("/repos/{repo}/releases?per_page=5")).await?;
        match all {
            None => Err(format!("GitHub can't find {repo}. Is the link right, and the repo public?")),
            Some(v) => Ok(v.into_iter().find(|r| !r.draft).map(Into::into)),
        }
    }

    /// All recent releases, also the test versions, newest first. None = the repo doesn't exist.
    pub async fn list(&self, repo: &str) -> R<Option<Vec<Release>>> {
        let r = RepoRef::parse(repo)?;
        if r.host.is_some() { return crate::sites::releases(self.http, &r).await }
        let all = self.api::<Vec<ApiRelease>>(&format!("/repos/{repo}/releases?per_page=30")).await?;
        Ok(all.map(|v| {
            let mut v: Vec<Release> = v.into_iter().filter(|r| !r.draft).map(Into::into).collect();
            v.sort_by(|a, b| b.date.cmp(&a.date));
            v
        }))
    }

    /// What the project wrote about its recent releases, newest first.
    pub async fn notes(&self, repo: &str) -> R<Vec<crate::notes::Note>> {
        let r = RepoRef::parse(repo)?;
        if r.host.is_some() { return crate::sites::notes(self.http, &r).await }
        let all = self.api::<Vec<ApiRelease>>(&format!("/repos/{repo}/releases?per_page=30")).await?.ok_or_else(|| format!("GitHub can't find {repo}."))?;
        let mut all: Vec<crate::notes::Note> = all.into_iter().filter(|r| !r.draft).map(Into::into).collect();
        all.sort_by(|a, b| b.date.cmp(&a.date));
        Ok(all)
    }

    /// The version this box should have, depending on whether it follows develop versions.
    pub async fn newest(&self, b: &AppBox) -> R<Option<Release>> {
        if let Some(p) = b.paste() { return crate::pasted::newest(b, p).map(Some) }
        if let Some(f) = &b.feed { return self.from_feed(f, b.prerelease).await.map(Some) }
        let Some(src) = &b.source else { return Ok(None) };
        if !b.prerelease || b.pinned_tag.is_some() { return self.release(src, b.pinned_tag.as_deref()).await }
        let mut all = self.list(src).await?.ok_or_else(|| format!("Can't find {src}."))?;
        if !b.develop_repo.is_empty() {
            let more = self.list(&b.develop_repo).await?.ok_or_else(|| format!("Can't find {}, the repo for develop versions.", b.develop_repo))?;
            all.extend(more.into_iter().map(|r| Release { prerelease: true, ..r }));
            all.sort_by(|a, b| b.date.cmp(&a.date));
        }
        // The very newest build may still be uploading its files. Then take the one before it.
        let ready = all.iter().position(|r| file_for(b, r).is_some()).unwrap_or(0);
        Ok(all.into_iter().nth(ready))
    }

    /// The newest version according to the project's own website.
    async fn from_feed(&self, f: &Feed, develop: bool) -> R<Release> {
        let develop = develop && !f.develop_url.is_empty();
        let u = reqwest::Url::parse(if develop { &f.develop_url } else { &f.url }).map_err(|_| "The address for new versions is wrong.")?;
        let host = u.host_str().unwrap_or("The site").to_string();
        let r = self.http.get(crate::modnet::route(&u)).timeout(std::time::Duration::from_secs(20)).send().await.map_err(net)?;
        if !r.status().is_success() { return Err(format!("{host} answered with error {}.", r.status())) }
        let v = r.json().await.map_err(|_| format!("{host} sent something that OpenClient doesn't understand."))?;
        read_feed(f, &v, develop)
    }

    /// The published hash of a file from a website, if that has a list of them. An error if the list can't be read:
    /// then we don't install something without checking it.
    pub async fn feed_sum(&self, f: &Feed, version: &str) -> R<Option<String>> {
        let Some(l) = f.links.get(&platform_key()).filter(|_| !f.sums.is_empty()) else { return Ok(None) };
        let (u, file) = (allowed(f, &fill(&f.sums, version)).ok_or("The address of the checksums is wrong.")?, fill(&l.url, version));
        let r = self.http.get(crate::modnet::route(&u)).timeout(std::time::Duration::from_secs(30)).send().await.map_err(net)?.error_for_status().map_err(net)?;
        sum_for(&r.text().await.map_err(net)?, &file).map(Some).ok_or_else(|| "The project's list of checksums doesn't have this file, so nothing was installed.".into())
    }

    /// Finds out where a project publishes its develop versions: in the same repo (empty text),
    /// or in a sister repo such as OpenRCT2-binaries.
    pub async fn develop_repo(&self, src: &str) -> R<String> {
        if self.list(src).await?.is_some_and(|v| v.iter().any(|r| r.prerelease)) { return Ok(String::new()) }
        for end in ["-binaries", "-nightly", "-nightlies", "-snapshots", "-builds"] {
            let name = format!("{src}{end}");
            if self.list(&name).await?.is_some_and(|v| !v.is_empty()) { return Ok(name) }
        }
        Err(format!("{src} has no develop versions among its releases. If the project keeps them in another repo, fill that in below the switch."))
    }

    /// Reads one file from the repo. None = the file isn't there.
    pub async fn file(&self, r: &RepoRef, path: &str) -> R<Option<String>> {
        Ok(self.bytes(r, path).await?.map(|b| String::from_utf8_lossy(&b).into_owned()))
    }

    pub async fn bytes(&self, r: &RepoRef, path: &str) -> R<Option<Vec<u8>>> {
        if r.host.is_some() { return crate::sites::bytes(self.http, r, path).await }
        let url = format!("{}/{}/{}/{path}",
            base("OPENCLIENT_GITHUB_RAW", "https://raw.githubusercontent.com"), r.full(), r.git_ref.as_deref().unwrap_or("HEAD"));
        let res = self.http.get(url).timeout(std::time::Duration::from_secs(20)).send().await.map_err(net)?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let data = res.error_for_status().map_err(net)?.bytes().await.map_err(net)?;
        if data.len() > 2_000_000 {
            return Err(format!("{path} is too large."));
        }
        Ok(Some(data.to_vec()))
    }

    pub async fn manifest(&self, r: &RepoRef) -> R<Option<Manifest>> {
        let Some(text) = self.file(r, "openclient-repo.json").await? else { return Ok(None) };
        parse_manifest(&text).map(Some)
    }
}

fn fill(s: &str, version: &str) -> String { s.replace("{version}", version) }

/// A changed or hacked website still can't send you to another one.
fn allowed(f: &Feed, url: &str) -> Option<reqwest::Url> {
    reqwest::Url::parse(url).ok().filter(|u| u.scheme() == "https" && f.hosts.iter().any(|h| u.host_str() == Some(h)))
}

/// Finds a file in a list with lines like "<hash>  win64/en-US/App Setup 1.0.exe". The path is the end of the address.
fn sum_for(list: &str, url: &str) -> Option<String> {
    let url = url.replace("%20", " ");
    list.lines().filter_map(|l| l.split_once("  ")).find(|(h, p)| h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit()) && url.ends_with(&format!("/{}", p.trim()))).map(|(h, _)| h.to_lowercase())
}

fn read_feed(f: &Feed, v: &serde_json::Value, develop: bool) -> R<Release> {
    let text = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let tag = text(&f.version);
    if tag.is_empty() || tag.len() > 60 { return Err("The website doesn't say what the newest version is.".into()) }
    if !f.links.is_empty() {
        // The version becomes a part of an address, so it can only be a version.
        if !tag.chars().all(|c| c.is_ascii_alphanumeric() || ".-_".contains(c)) || tag.contains("..") { return Err("The website gives a strange version.".into()) }
        let assets = f.links.get(&platform_key()).into_iter().filter_map(|l| Some(Asset { name: fill(&l.name, &tag), url: crate::modnet::route(&allowed(f, &fill(&l.url, &tag))?), size: 0, digest: None })).collect();
        return Ok(Release { tag, page: f.page.clone(), assets, prerelease: develop, date: text(&f.date) });
    }
    let assets = v.get(&f.files).and_then(|x| x.as_array()).into_iter().flatten().filter_map(|x| {
        let u = allowed(f, x.get(&f.file_url)?.as_str()?)?;
        let name = u.path_segments()?.next_back().filter(|n| !n.is_empty() && !n.contains('%'))?.to_string();
        Some(Asset { name, url: crate::modnet::route(&u), size: 0, digest: None })
    }).collect();
    Ok(Release { tag, page: f.page.clone(), assets, prerelease: develop, date: text(&f.date) })
}

pub fn net(e: reqwest::Error) -> String {
    if e.is_connect() || e.is_timeout() {
        "Can't reach the internet, or the server isn't answering.".into()
    } else {
        format!("Network problem: {}", e.without_url())
    }
}

pub fn parse_manifest(text: &str) -> R<Manifest> {
    let m: Manifest = serde_json::from_str(text).map_err(|e| format!("openclient-repo.json has a mistake: {e}"))?;
    if m.schema_version != 1 {
        return Err(format!("This repo needs a newer OpenClient (schema version {}).", m.schema_version));
    }
    let mut seen = std::collections::HashSet::new();
    for e in &m.entries {
        if e.id.is_empty() || !seen.insert(slug(&e.id)) {
            return Err(format!("openclient-repo.json: entry id \"{}\" is empty or used twice.", e.id));
        }
        if !["app", "integration", "module"].contains(&e.kind.as_str()) {
            return Err(format!("openclient-repo.json: unknown kind \"{}\".", e.kind));
        }
        if let Some(s) = &e.source {
            match (s.kind.as_str(), &s.feed) {
                ("github_release", None) => {}
                ("web_release", Some(f)) => {
                    let https = |u: &str| reqwest::Url::parse(u).is_ok_and(|u| u.scheme() == "https" && u.host_str().is_some_and(|h| h.contains('.')));
                    if !https(&f.url) || !(f.develop_url.is_empty() || https(&f.develop_url)) || !https(&f.page) || f.hosts.is_empty() || f.version.is_empty() || (f.links.is_empty() && (f.files.is_empty() || f.file_url.is_empty())) || f.links.values().any(|l| l.name.is_empty() || l.name.contains(['/', '\\']) || allowed(f, &fill(&l.url, "1")).is_none()) {
                        return Err("openclient-repo.json: \"feed\" needs https addresses, hosts, version, and files with file_url or links.".into());
                    }
                    if let Some(p) = &f.paste { matcher(&p.file)?; crate::pasted::release(p, &p.start).map_err(|e| format!("openclient-repo.json: \"paste\" has a wrong link to start with. {e}"))?; }
                }
                _ => return Err(format!("openclient-repo.json: unknown source type \"{}\".", s.kind)),
            }
            RepoRef::parse(&s.repo)?;
            if let Some(d) = &s.develop_repo { RepoRef::parse(d)?; }
            for p in s.asset_match.values() {
                matcher(p)?;
            }
        }
        let inside = |p: &str| !p.is_empty() && !p.starts_with('/') && !p.contains("..") && !p.contains([':', '?', '#', '\\']);
        if !e.changelog.is_empty() && !inside(&e.changelog) {
            return Err("openclient-repo.json: \"changelog\" must be a file inside the repo.".into());
        }
        if let Some(d) = &e.module {
            // A module that only brings sounds doesn't need any code.
            if !inside(&d.entry) && !(d.entry.is_empty() && !d.sounds.is_empty()) {
                return Err("openclient-repo.json: \"entry\" must be a file inside the repo.".into());
            }
            for (n, s) in &d.secrets {
                let plain = |x: &str| !x.is_empty() && x.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
                // A key may only go to sites that the module is allowed to use anyway.
                if !plain(n) || !plain(&s.header) || s.title.is_empty() || s.hosts.is_empty() || s.hosts.iter().any(|h| !d.permissions.contains(&format!("net:{h}"))) {
                    return Err(format!("openclient-repo.json: secret \"{n}\" needs a title, a header, and hosts that are in the permissions."));
                }
            }
            if let Some(f) = d.folders.iter().find(|f| f.title.trim().is_empty() || !d.paths.contains_key(&f.root) || !(f.path.is_empty() || inside(&f.path))) {
                return Err(format!("openclient-repo.json: the folder \"{}\" needs a title, one of the paths, and a path inside it.", f.title));
            }
            if let Some((n, _)) = d.sounds.iter().find(|(n, p)| !crate::sounds::known(n) || !inside(p)) {
                return Err(format!("openclient-repo.json: sound \"{n}\" is unknown, or its file isn't inside the repo."));
            }
            for p in &d.permissions {
                crate::rpc::check_permission_name(p, d)?;
            }
            if d.scripts.iter().any(|s| !s.url.starts_with("https://")) {
                return Err("openclient-repo.json: script links must use https.".into());
            }
        }
    }
    Ok(m)
}

pub fn matcher(pattern: &str) -> R<Regex> {
    RegexBuilder::new(pattern).case_insensitive(true).size_limit(1 << 20).build()
        .map_err(|_| format!("\"{pattern}\" is not a valid file pattern."))
}

pub fn supported(name: &str) -> bool {
    let n = name.to_lowercase();
    [".zip", ".tar.gz", ".tgz", ".tar.xz", ".txz", ".7z", ".appimage"].iter().any(|x| n.ends_with(x))
        || (n.ends_with(".exe") && !["setup", "install"].iter().any(|x| n.contains(x)))
}

/// How well a file fits this computer. 0 = not usable here.
pub fn score(name: &str, os: &str, arch: &str) -> i32 {
    let n = name.to_lowercase();
    if !supported(&n) || ["symbols", "debug", "source", "-src", "pdb"].iter().any(|j| n.contains(j)) {
        return 0;
    }
    // Compare whole words, so that "darwin" isn't mistaken for "win".
    let words: Vec<&str> = n.split(|c: char| !c.is_ascii_alphanumeric()).collect();
    let has = |xs: &[&str]| words.iter().any(|w| xs.iter().any(|x| w.starts_with(x)));
    let win = has(&["win"]) || n.ends_with(".exe");
    let mac = has(&["mac", "osx", "darwin"]);
    let linux = has(&["linux", "ubuntu", "steamdeck", "steamos"]) || n.ends_with(".appimage");
    let fits = match os { "windows" => win, "macos" => mac, _ => linux };
    if (win || mac || linux) && !fits {
        return 0;
    }
    let mut s = if fits { 20 } else { 1 };

    let arm = ["arm64", "aarch64"].iter().any(|x| n.contains(x));
    let other_arm = !arm && has(&["arm", "armv7", "armhf"]);
    let x64 = ["x64", "amd64", "x86_64", "x86-64", "win64", "linux64"].iter().any(|x| n.contains(x));
    let x86 = !x64 && has(&["x86", "i386", "i686", "win32", "linux32"]);
    if other_arm {
        return 0;
    }
    if arch == "aarch64" {
        if arm { s += 6 } else if x64 || x86 {
            if os == "linux" { return 0 }
            s -= 2; // Windows and macOS can translate x86 programs
        }
    } else if arm { return 0 } else if x64 { s += 6 } else if x86 { s -= 3 }

    if n.contains("universal") { s += 4 }
    if n.ends_with(".appimage") { s += 3 }
    if n.contains("portable") { s += 2 }
    if n.ends_with(".7z") { s -= 1 } // the same thing as .zip is simpler to unpack
    s.max(1)
}

pub fn suggest(assets: &[Asset]) -> Option<&Asset> {
    let mut best: Option<(&Asset, i32)> = None;
    for a in assets {
        let s = score(&a.name, OS, std::env::consts::ARCH);
        if s > best.map_or(0, |b| b.1) {
            best = Some((a, s));
        }
    }
    best.map(|b| b.0)
}

/// The file to install for a box: the saved pattern decides, otherwise we guess.
pub fn choose<'a>(assets: &'a [Asset], pattern: Option<&str>) -> Option<&'a Asset> {
    match pattern {
        None => suggest(assets),
        Some(p) => {
            let re = matcher(p).ok()?;
            let hits: Vec<&Asset> = assets.iter().filter(|a| supported(&a.name) && re.is_match(&a.name)).collect();
            // A loose pattern such as "AppImage" can match several CPUs: take the best fit.
            hits.iter().copied().max_by_key(|a| score(&a.name, OS, std::env::consts::ARCH))
        }
    }
}

/// The file to install from a release for this box.
pub fn file_for<'a>(b: &AppBox, r: &'a Release) -> Option<&'a Asset> {
    // Develop versions are sometimes named differently, so then guess instead of giving up.
    choose(&r.assets, b.asset_match.as_deref()).or_else(|| if b.prerelease { suggest(&r.assets) } else { None })
}

/// Turns the file the user picked into a pattern that also matches the next version:
/// "Game-1.2.3-linux.zip" (tag v1.2.3) -> "^Game-.*-linux\.zip$"
pub fn pattern_for(asset: &str, tag: &str) -> String {
    let marker = "\u{1}";
    let bare = tag.trim_start_matches(['v', 'V']);
    let mut s = asset.to_string();
    if bare.chars().any(|c| c.is_ascii_digit()) && bare.len() > 1 {
        s = s.replace(tag, marker).replace(bare, marker);
    }
    let s = Regex::new(r"v?\d+(\.\d+)+").unwrap().replace_all(&s, marker).to_string();
    format!("^{}$", regex::escape(&s).replace(marker, ".*"))
}

fn numbers(v: &str) -> Option<Vec<u64>> {
    let v = v.trim_start_matches(['v', 'V']);
    let out: Result<Vec<u64>, _> = v.split('.').map(str::parse).collect();
    let mut out = out.ok()?;
    while out.last() == Some(&0) { out.pop(); } // 1.2.0 equals 1.2
    Some(out)
}

pub fn has_update(b: &AppBox) -> bool {
    let (Some(i), Some(l)) = (&b.installed, &b.latest) else { return false };
    let Some(asset) = file_for(b, l) else { return false };
    if b.skipped.as_deref() == Some(l.tag.as_str()) {
        return false;
    }
    if i.version == l.tag {
        // Rolling tags like "nightly" keep their name, so compare the file itself.
        return asset.digest.as_deref().and_then(|d| d.strip_prefix("sha256:")).is_some_and(|d| !d.eq_ignore_ascii_case(&i.sha256));
    }
    // You pasted this one yourself, so it's what you want, whatever its number is.
    if b.paste().is_some() { return true }
    // Switched back from develop to normal releases: offer the normal one, even if its number is lower.
    if i.develop && !b.prerelease { return true }
    // Plain text would say 1.10 < 1.9, so compare numbers whenever both tags are numbers.
    match (numbers(&i.version), numbers(&l.tag)) {
        (Some(a), Some(b2)) if b.pinned_tag.is_none() => b2 > a,
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a(n: &str) -> Asset {
        Asset { name: n.into(), url: String::new(), size: 1, digest: None }
    }

    #[test]
    fn reads_versions_from_a_website() {
        let f = Feed { hosts: vec!["dl.game.org".into()], page: "https://game.org".into(), version: "shortrev".into(), date: "date".into(), files: "artifacts".into(), file_url: "url".into(), ..Default::default() };
        let v = serde_json::json!({ "shortrev": "2609b", "date": "2026-11-08", "artifacts": [
            { "url": "https://dl.game.org/releases/game-x64.7z" }, { "url": "https://evil.org/game-x64.7z" }, { "url": "http://dl.game.org/x.7z" }, { "system": "?" }] });
        let r = read_feed(&f, &v, false).unwrap();
        assert_eq!((r.tag.as_str(), r.assets.len(), r.assets[0].name.as_str()), ("2609b", 1, "game-x64.7z"));
        assert!(read_feed(&f, &serde_json::json!({}), false).is_err());
    }

    #[test]
    fn makes_the_address_when_a_website_only_tells_the_version() {
        let link = Link { url: "https://dl.game.org/{version}/App%20Setup%20{version}.exe".into(), name: "app-{version}.7z".into() };
        let f = Feed { hosts: vec!["dl.game.org".into()], version: "LONG".into(), links: [(platform_key(), link)].into(), ..Default::default() };
        let r = read_feed(&f, &serde_json::json!({ "LONG": "140.7.0esr" }), false).unwrap();
        // Another test sends addresses to a pretend server, so only look at the end.
        assert!(r.assets[0].name == "app-140.7.0esr.7z" && r.assets[0].url.ends_with("dl.game.org/140.7.0esr/App%20Setup%20140.7.0esr.exe"), "{:?}", r.assets[0]);
        for bad in ["../x", "1/2", "1?x", "1..2"] { assert!(read_feed(&f, &serde_json::json!({ "LONG": bad }), false).is_err(), "{bad}"); }
        let evil = Feed { hosts: vec!["other.org".into()], ..f };
        assert!(read_feed(&evil, &serde_json::json!({ "LONG": "1" }), false).unwrap().assets.is_empty());
        let (a, b) = ("a".repeat(64), "B".repeat(64));
        let list = format!("{a}  win32/App Setup 1.0.exe\n{b}  win64/App Setup 1.0.exe\n");
        assert_eq!(sum_for(&list, "https://x.org/1.0/win64/App%20Setup%201.0.exe"), Some("b".repeat(64)));
        assert_eq!(sum_for(&list, "https://x.org/1.0/mac/App%20Setup%201.0.exe"), None);
    }

    /// Not part of the normal tests, because it needs the internet. OPENCLIENT_TEST_ENTRY: an entry of a side repo, as a file.
    /// OPENCLIENT_TEST_TO: where to install it.
    #[tokio::test]
    #[ignore]
    async fn installs_from_a_real_website() {
        let text = std::fs::read_to_string(std::env::var("OPENCLIENT_TEST_ENTRY").unwrap()).unwrap();
        let m = parse_manifest(&text).unwrap();
        let f = m.entries.iter().find_map(|e| e.source.as_ref()?.feed.clone().filter(|f| !f.links.is_empty())).unwrap();
        let http = Client::new();
        let gh = GitHub { http: &http, token: None };
        let r = gh.from_feed(&f, false).await.unwrap();
        let sum = gh.feed_sum(&f, &r.tag).await.unwrap();
        println!("{} {} {:?}", r.tag, r.assets[0].url, sum);
        let to = std::path::PathBuf::from(std::env::var("OPENCLIENT_TEST_TO").unwrap());
        crate::installer::install(&http, crate::installer::BoxDir(to.clone()), to.join("x.part"), &r.assets[0], sum, &|_, _, _| {}).await.unwrap();
        println!("{:?}", &crate::runner::find_executables(&to.join("current"), "firefox")[..2]);
    }

    /// Also not a normal test. Does what a module asked for (OPENCLIENT_TEST_CALLS: a list of { method, params }) in the app
    /// from the test above, and writes down how OpenClient would start it with the options in OPENCLIENT_TEST_ARGS.
    #[test]
    #[ignore]
    fn does_what_a_module_asks() {
        let var = |n: &str| std::env::var(n).unwrap();
        let m = parse_manifest(&std::fs::read_to_string(var("OPENCLIENT_TEST_ENTRY")).unwrap()).unwrap();
        let e = m.entries.into_iter().find(|e| e.module.is_some()).unwrap();
        let dir = crate::installer::BoxDir(std::path::PathBuf::from(var("OPENCLIENT_TEST_TO")));
        let module = Module { def: e.module.unwrap(), enabled: true, ..Default::default() };
        let at = crate::rpc::Place { app: dir.current(), data: Some(dir.data()), ..Default::default() };
        let calls: Vec<serde_json::Value> = serde_json::from_str(&std::fs::read_to_string(var("OPENCLIENT_TEST_CALLS")).unwrap()).unwrap();
        for c in calls { crate::rpc::handle(&module, &at, c["method"].as_str().unwrap(), &c["params"]).unwrap_or_else(|e| panic!("{}: {e}", c["method"])); }
        let program = crate::runner::find_executables(&dir.current(), "firefox")[0].clone();
        let b = AppBox { data: e.data, installed: Some(Installed { executable: Some(program), ..Default::default() }), settings: BoxSettings { runner: "native".into(), ..Default::default() }, ..Default::default() };
        let args: Vec<String> = serde_json::from_str(&var("OPENCLIENT_TEST_ARGS")).unwrap();
        let c = crate::runner::command(&b, &dir.current(), &args).unwrap();
        let text = |x: &std::ffi::OsStr| x.to_string_lossy().into_owned();
        let env: std::collections::BTreeMap<_, _> = c.get_envs().map(|(k, v)| (text(k), v.map(text))).collect();
        std::fs::write(dir.0.join("start.json"), serde_json::json!({ "program": text(c.get_program()), "args": c.get_args().map(text).collect::<Vec<_>>(), "dir": c.get_current_dir(), "env": env }).to_string()).unwrap();
    }

    #[test]
    fn reads_repo_links() {
        for s in ["PrismLauncher/PrismLauncher", "https://github.com/PrismLauncher/PrismLauncher", "github.com/PrismLauncher/PrismLauncher.git",
                  " https://github.com/PrismLauncher/PrismLauncher/releases ", "https://github.com/PrismLauncher/PrismLauncher?tab=readme"] {
            let r = RepoRef::parse(s).unwrap();
            assert_eq!((r.full().as_str(), r.git_ref), ("PrismLauncher/PrismLauncher", None), "{s}");
        }
        assert_eq!(RepoRef::parse("a/b@feature/x").unwrap().git_ref.as_deref(), Some("feature/x"));
        assert_eq!(RepoRef::parse("https://github.com/a/b/tree/dev/one").unwrap().git_ref.as_deref(), Some("dev/one"));
        assert_eq!(RepoRef::parse("https://github.com/a/b/releases/tag/v1").unwrap().git_ref.as_deref(), Some("v1"));
        for s in ["", "abc", "../..", "a/..", "a/b@../../x", "a b/c"] {
            assert!(RepoRef::parse(s).is_err(), "{s}");
        }
    }

    #[test]
    fn reads_links_of_other_sites() {
        let read = |s: &str| { let r = RepoRef::parse(s).unwrap_or_else(|e| panic!("{s}: {e}")); (r.full(), r.git_ref) };
        for (s, full, at) in [
            ("https://git.ryujinx.app/projects/Ryubing", "https://git.ryujinx.app/projects/Ryubing", None),
            ("https://Codeberg.org/dnkl/foot/releases", "https://codeberg.org/dnkl/foot", None),
            ("codeberg.org/dnkl/foot.git", "https://codeberg.org/dnkl/foot", None),
            ("http://codeberg.org/dnkl/foot", "https://codeberg.org/dnkl/foot", None),
            ("https://codeberg.org/a/b/releases/tag/v1.2", "https://codeberg.org/a/b", Some("v1.2")),
            ("https://codeberg.org/a/b/src/branch/dev/one", "https://codeberg.org/a/b", Some("dev/one")),
            ("https://codeberg.org/a/b@v3", "https://codeberg.org/a/b", Some("v3")),
            ("https://gitlab.com/group/part/game", "https://gitlab.com/group/part/game", None),
            ("https://gitlab.com/group/part/game/-/releases", "https://gitlab.com/group/part/game", None),
            ("https://gitlab.com/group/part/game/-/releases/v2?x=1", "https://gitlab.com/group/part/game", Some("v2")),
            ("https://gitlab.com/a/b/-/tree/main", "https://gitlab.com/a/b", Some("main")),
            ("https://git.example.org:3000/a/b", "https://git.example.org:3000/a/b", None),
        ] {
            assert_eq!(read(s), (full.to_string(), at.map(str::to_string)), "{s}");
            assert_eq!(read(full).0, full, "what we store can be read back");
        }
        for s in ["https://codeberg.org/a", "https://localhost/a/b", "https://me:pw@codeberg.org/a/b", "https://codeberg.org/a/../b", "https://co deberg.org/a/b", "ftp://codeberg.org/a/b", "https://x.org:99999/a/b", "local:My Game"] {
            assert!(RepoRef::parse(s).is_err(), "{s}");
        }
        let id = |s: &str| RepoRef::parse(s).unwrap().id();
        assert_eq!(id("Big/Kart"), "big--kart", "what's stored now stays the same");
        assert_eq!(id("https://codeberg.org/Big/Kart"), "git_codeberg-org_big--kart");
        assert!(!crate::sync::belongs(&id("https://codeberg.org/Big/Kart"), &id("git-codeberg-org/Big")));
    }

    #[test]
    fn a_changelog_is_a_file_inside_the_repo() {
        let read = |path: &str| parse_manifest(&serde_json::json!({ "schema_version": 1, "name": "x", "entries": [{ "id": "a", "kind": "module", "name": "A", "changelog": path }] }).to_string());
        assert_eq!(read("a/CHANGELOG.md").unwrap().entries[0].changelog, "a/CHANGELOG.md");
        for p in ["../x.md", "/etc/passwd", "https://evil.org/x", "a?b"] { assert!(read(p).is_err(), "{p}"); }
        let none = parse_manifest(r#"{ "schema_version": 1, "name": "x", "entries": [{ "id": "a", "kind": "module", "name": "A" }] }"#).unwrap();
        assert_eq!(none.entries[0].changelog, "");
    }

    #[test]
    fn picks_dolphins_files() {
        // The real names. Windows only has .7z, and that has to count as something we can install.
        let all = ["universal.dmg", "x64.AppImage", "x86_64.flatpak", "arm64.AppImage", "arm64.7z", "x64.7z"].map(|n| a(&format!("dolphin-2609b-{n}")));
        assert_eq!(choose(&all, Some("-x64\\.7z$")).map(|x| x.name.as_str()), Some("dolphin-2609b-x64.7z"));
        assert_eq!(choose(&all, Some("-arm64\\.7z$")).map(|x| x.name.as_str()), Some("dolphin-2609b-arm64.7z"));
        assert!(score("dolphin-2609b-x64.7z", "windows", "x86_64") > score("dolphin-2609b-arm64.7z", "windows", "x86_64"));
        assert!(score("App-win-x64.zip", "windows", "x86_64") > score("App-win-x64.7z", "windows", "x86_64"));
    }

    #[test]
    fn picks_the_right_file() {
        let names = ["App-1.0-Windows-x64.zip", "App-1.0-Windows-arm64.zip", "App-1.0-darwin-universal.zip",
                     "App-1.0-linux-x86_64.AppImage", "App-1.0-linux-aarch64.AppImage", "App-1.0-linux-x86_64.tar.gz",
                     "App-1.0-Windows-Setup.exe", "App-1.0-source.tar.gz", "App-1.0-linux-x86_64.AppImage.zsync"];
        let best = |os, arch| names.iter().max_by_key(|n| score(n, os, arch)).unwrap().to_string();
        assert_eq!(best("windows", "x86_64"), names[0]);
        assert_eq!(best("windows", "aarch64"), names[1]);
        assert_eq!(best("macos", "aarch64"), names[2]);
        assert_eq!(best("linux", "x86_64"), names[3]);
        assert_eq!(best("linux", "aarch64"), names[4]);
        assert_eq!(score(names[2], "windows", "x86_64"), 0);
    }

    #[test]
    fn picks_the_right_file_of_real_projects() {
        let best = |names: &str, os| names.split(' ').max_by_key(|n| score(n, os, "x86_64")).unwrap().to_string();
        for (names, win, linux) in [
            ("SuperTuxKart-1.5-installer-x86_64.exe SuperTuxKart-1.5-linux-arm64.tar.gz SuperTuxKart-1.5-linux-x86.tar.gz SuperTuxKart-1.5-linux-x86_64.tar.gz SuperTuxKart-1.5-mac-signed.zip SuperTuxKart-1.5-src.tar.gz SuperTuxKart-1.5-switch.zip SuperTuxKart-1.5-win.zip SuperTuxKart-1.5.apk", "SuperTuxKart-1.5-win.zip", "SuperTuxKart-1.5-linux-x86_64.tar.gz"),
            ("Endless-Sky-v0.11.4.dmg EndlessSky-v0.11.4-win64-setup.exe EndlessSky-win32-v0.11.4.zip EndlessSky-win64-v0.11.4.zip Endless_Sky-v0.11.4-x86_64.AppImage", "EndlessSky-win64-v0.11.4.zip", "Endless_Sky-v0.11.4-x86_64.AppImage"),
            ("devilutionx-3ds.cia devilutionx-linux-aarch64.tar.xz devilutionx-linux-x86_64.appimage devilutionx-linux-x86_64.tar.xz devilutionx-miyoo-mini-miniui.zip devilutionx-src.tar.xz devilutionx-windows-i386.zip devilutionx-windows-x86_64.zip devilutionx-windows-xp-32bit.zip devilutionx-xbox.zip", "devilutionx-windows-x86_64.zip", "devilutionx-linux-x86_64.appimage"),
            ("fheroes2_android.zip fheroes2_macos_x86-64_SDL2.zip fheroes2_psv.zip fheroes2_switch.zip fheroes2_ubuntu_arm64_SDL2.zip fheroes2_ubuntu_x86-64_SDL2.zip fheroes2_windows_x64_SDL2.zip fheroes2_windows_x64_SDL2_installer.exe fheroes2_windows_x86_SDL2.zip", "fheroes2_windows_x64_SDL2.zip", "fheroes2_ubuntu_x86-64_SDL2.zip"),
            ("linuxFilesForJar.zip Unciv-Linux64.zip Unciv-signed.apk Unciv-Windows64.zip Unciv.jar Unciv.msi UncivServer.jar", "Unciv-Windows64.zip", "Unciv-Linux64.zip"),
            ("dosbox-staging-linux-x86_64-v0.83.1.tar.xz dosbox-staging-macOS-v0.83.1.dmg dosbox-staging-windows-x64-v0.83.1-setup.exe dosbox-staging-windows-x64-v0.83.1.zip", "dosbox-staging-windows-x64-v0.83.1.zip", "dosbox-staging-linux-x86_64-v0.83.1.tar.xz"),
            ("melonDS-1.1-appimage-aarch64.zip melonDS-1.1-appimage-x86_64.zip melonDS-1.1-freebsd-x86_64.zip melonDS-1.1-macOS-universal.zip melonDS-1.1-ubuntu-aarch64.zip melonDS-1.1-ubuntu-x86_64.zip melonDS-1.1-windows-aarch64.zip melonDS-1.1-windows-x86_64.zip", "melonDS-1.1-windows-x86_64.zip", "melonDS-1.1-ubuntu-x86_64.zip"),
        ] {
            assert_eq!(best(names, "windows"), win);
            assert_eq!(best(names, "linux"), linux);
        }
    }

    #[test]
    fn pattern_survives_a_new_version() {
        let p = pattern_for("Game-1.2.3-linux-x86_64.zip", "v1.2.3");
        let next = [a("Game-1.3.0-linux-x86_64.zip"), a("Game-1.3.0-win-x64.zip")];
        assert_eq!(choose(&next, Some(&p)).unwrap().name, next[0].name);
        assert_eq!(pattern_for("tool.zip", "v2"), "^tool\\.zip$");
    }

    #[test]
    fn compares_versions() {
        let b = |i: &str, l: &str, digest: Option<&str>| AppBox {
            installed: Some(Installed { version: i.into(), asset: String::new(), sha256: "aa".into(), verified: true, executable: None, develop: false }),
            latest: Some(Release { tag: l.into(), page: String::new(), prerelease: false, date: String::new(), assets: vec![Asset { digest: digest.map(Into::into), ..a("x.zip") }] }),
            asset_match: Some("zip".into()),
            ..Default::default()
        };
        assert!(has_update(&b("v1.9.0", "v1.10.0", None)));
        assert!(!has_update(&b("v1.10", "v1.9", None)));
        assert!(!has_update(&b("1.2", "v1.2.0", None)));
        assert!(has_update(&b("nightly-1", "nightly-2", None)));
        assert!(has_update(&b("nightly", "nightly", Some("sha256:bb"))));
        assert!(!has_update(&b("nightly", "nightly", Some("sha256:AA"))));
        let mut dev = b("v2.0", "v1.9", None);
        dev.installed.as_mut().unwrap().develop = true;
        assert!(has_update(&dev), "back to normal releases");
        dev.prerelease = true;
        assert!(!has_update(&dev));
        let gone_back = |l: &str| AppBox { skipped: Some("v2".into()), ..b("v1", l, None) };
        assert!(!has_update(&gone_back("v2")) && has_update(&gone_back("v3")));
    }

    #[test]
    fn never_goes_back_to_the_broken_version() {
        let kept = Installed { version: "v2".into(), asset: String::new(), sha256: String::new(), verified: true, executable: None, develop: false };
        let mut b = AppBox::default();
        assert!(!b.can_go_back());
        b.previous = Some(kept);
        assert!(b.can_go_back());
        b.skipped = Some("v2".into());
        assert!(!b.can_go_back());
    }

    #[test]
    fn rejects_bad_manifests() {
        let m = |entry: &str, perm: &str| format!(r#"{{"schema_version":1,"id":"x","name":"X","entries":[{{"id":"a","kind":"module","name":"A","module":{{"entry":"{entry}","permissions":["{perm}"]}}}}]}}"#);
        assert!(parse_manifest(&m("ui/index.js", "process:spawn")).is_ok());
        assert!(parse_manifest(&m("../../x.js", "process:spawn")).is_err());
        assert!(parse_manifest(&m("ui/index.js", "fs:everything")).is_err());
        assert!(parse_manifest(r#"{"schema_version":2,"id":"x","name":"X","entries":[]}"#).is_err());
    }
}
