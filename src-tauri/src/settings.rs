//! Compares two versions of a settings file (.ini or .cfg), one setting at a time.
//! Used when you move in an app that you already had: OpenClient's settings stay, except the ones you pick.

use crate::{model::SettingsDef, sync::glob};
use regex::Regex;
use serde::{Deserialize, Serialize};

/// Up to this many settings are shown one by one if the other version has no such file at all.
const FEW: usize = 25;

/// One setting. No key = the whole section. No section either = the whole file.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Pick { pub file: String, pub section: String, pub key: String }

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Diff {
    #[serde(flatten)]
    pub pick: Pick,
    /// In plain words, if the side repo has a name for it.
    pub title: String,
    /// None = not set, so the app uses its standard.
    pub now: Option<String>,
    pub other: Option<String>,
}

struct Rules { ignore: Vec<Regex>, together: Vec<Regex> }
impl Rules { fn new(d: &SettingsDef) -> Self { Rules { ignore: d.ignore.iter().map(|g| glob(g)).collect(), together: d.together.iter().map(|g| glob(g)).collect() } } }

/// The sections in order. Lines before the first [section] are in one without a name.
fn sections(text: &str) -> Vec<(String, Vec<&str>)> {
    let mut out = vec![(String::new(), vec![])];
    for l in text.trim_start_matches('\u{feff}').lines() {
        match l.trim().strip_prefix('[').and_then(|r| r.strip_suffix(']')) {
            Some(name) => out.push((name.to_string(), vec![])),
            None => out.last_mut().unwrap().1.push(l),
        }
    }
    out
}

fn setting(l: &str) -> Option<(&str, &str)> {
    let l = l.trim();
    if l.starts_with(['#', ';']) { return None }
    l.split_once('=').map(|(k, v)| (k.trim(), v.trim())).filter(|(k, _)| !k.is_empty())
}

fn all<'a>(text: &'a str, section: &str) -> Vec<(&'a str, &'a str)> {
    sections(text).into_iter().filter(|(n, _)| n == section).flat_map(|(_, l)| l).filter_map(setting).collect()
}
fn get<'a>(list: &[(&'a str, &'a str)], key: &str) -> Option<&'a str> { list.iter().find(|(k, _)| k.eq_ignore_ascii_case(key)).map(|x| x.1) }
fn alike(a: &str, b: &str) -> bool { a == b || (a.eq_ignore_ascii_case(b) && ["true", "false"].contains(&a.to_ascii_lowercase().as_str())) }

/// Passwords and login codes aren't shown on the screen.
fn shown(key: &str, v: &str) -> String {
    let k = key.to_ascii_lowercase();
    if !v.is_empty() && ["token", "password", "secret", "apikey"].iter().any(|s| k.contains(s)) { return "hidden".into() }
    if v.is_empty() { return "empty".into() }
    if v.chars().count() > 120 { format!("{}...", v.chars().take(120).collect::<String>()) } else { v.into() }
}

/// What's different. `now` is what the app uses at this moment; None if it has no such file.
/// `gone`: also list what's only in `now`, so picking the other version removes it.
pub fn diff(d: &SettingsDef, file: &str, now: Option<&str>, other: &str, gone: bool) -> Vec<Diff> {
    let r = Rules::new(d);
    let together = r.together.iter().any(|g| g.is_match(file));
    let text = now.unwrap_or_default();
    let mut names: Vec<String> = vec![];
    for (n, _) in sections(other).into_iter().chain(if gone { sections(text) } else { vec![] }) { if !names.contains(&n) { names.push(n); } }
    let mut out = vec![];
    for section in names {
        let wanted = |(k, _): &(&str, &str)| !r.ignore.iter().any(|g| g.is_match(&format!("{section}/{k}")));
        let (a, b): (Vec<_>, Vec<_>) = (all(text, &section).into_iter().filter(wanted).collect(), all(other, &section).into_iter().filter(wanted).collect());
        let mut keys: Vec<&str> = b.iter().map(|x| x.0).collect();
        if gone { keys.extend(a.iter().map(|x| x.0).filter(|k| get(&b, k).is_none())); }
        let new: Vec<&str> = keys.into_iter().filter(|k| match (get(&a, k), get(&b, k)) { (Some(x), Some(y)) => !alike(x, y), (x, y) => x.is_some() != y.is_some() }).collect();
        if new.is_empty() { continue }
        let count = |n: usize| (n > 0).then(|| format!("{n} setting{}", if n == 1 { "" } else { "s" }));
        let pick = |key: &str| Pick { file: file.into(), section: section.clone(), key: key.into() };
        if together { out.push(Diff { pick: pick(""), title: d.names.get(&section).cloned().unwrap_or_else(|| section.clone()), now: count(a.len()), other: count(b.len()) }); continue }
        out.extend(new.into_iter().map(|k| Diff { pick: pick(k), title: d.names.get(&format!("{section}/{k}")).cloned().unwrap_or_default(), now: get(&a, k).map(|v| shown(k, v)), other: get(&b, k).map(|v| shown(k, v)) }));
    }
    // The app never made this file here. A long list of everything that's in the other one helps nobody.
    if now.is_none() && !together && out.len() > FEW {
        return vec![Diff { pick: Pick { file: file.into(), ..Default::default() }, title: String::new(), now: None, other: Some(format!("{} settings", out.len())) }];
    }
    out
}

/// `now` with the picked settings of `other`. Everything else, also comments and the order, stays as it is.
pub fn merge(now: &str, other: &str, file: &str, picks: &[Pick]) -> String {
    let picks: Vec<&Pick> = picks.iter().filter(|p| p.file == file).collect();
    if picks.iter().any(|p| p.section.is_empty() && p.key.is_empty()) && sections(now).iter().all(|(_, l)| l.iter().all(|x| x.trim().is_empty())) { return other.into() }
    if picks.is_empty() { return now.into() }
    let end = if now.contains("\r\n") || (now.is_empty() && other.contains("\r\n")) { "\r\n" } else { "\n" };
    let mut out: Vec<(String, Vec<String>)> = sections(now).into_iter().map(|(n, l)| (n, l.into_iter().map(String::from).collect())).collect();
    for p in picks {
        let lines: Vec<&str> = sections(other).into_iter().filter(|(n, _)| *n == p.section).flat_map(|(_, l)| l).collect();
        let at = match out.iter().position(|(n, _)| *n == p.section) { Some(i) => i, None => { out.push((p.section.clone(), vec![])); out.len() - 1 } };
        let mine = &mut out[at].1;
        if p.key.is_empty() { *mine = lines.into_iter().map(String::from).collect(); continue }
        let is = |l: &str| setting(l).is_some_and(|(k, _)| k.eq_ignore_ascii_case(&p.key));
        let new = lines.into_iter().find(|l| is(l)).map(String::from);
        match (mine.iter().position(|l| is(l)), new) {
            (Some(i), Some(l)) => mine[i] = l,
            (Some(i), None) => { mine.remove(i); }
            (None, Some(l)) => { let i = mine.iter().rposition(|l| !l.trim().is_empty()).map_or(0, |i| i + 1); mine.insert(i, l); }
            (None, None) => {}
        }
    }
    let mut text = vec![];
    for (n, l) in out { if !n.is_empty() { text.push(format!("[{n}]")); } text.extend(l); }
    if text.iter().all(|l| l.trim().is_empty()) { return String::new() }
    text.join(end) + end
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: &str = "; mine\r\n[Core]\r\nGFXBackend = Vulkan\r\nCPUThread = True\r\n\r\n[Paths]\r\nNAND = /new\r\n";
    const OLD: &str = "[Core]\nGFXBackend = OGL\nCPUThread = true\nSlotA = 8\n[Analytics]\nID = 123\n[Extra]\nApiToken = abc\n[Paths]\nNAND = /old\n";
    fn def() -> SettingsDef { SettingsDef { ignore: vec!["Analytics/*".into()], together: vec!["Config/Pad*.ini".into()], names: [("Core/GFXBackend".to_string(), "Graphics".to_string())].into(), ..Default::default() } }
    fn pick(s: &str, k: &str) -> Pick { Pick { file: "a.ini".into(), section: s.into(), key: k.into() } }

    #[test]
    fn lists_only_what_is_different() {
        let d = diff(&def(), "a.ini", Some(NOW), OLD, false);
        let short: Vec<_> = d.iter().map(|d| (d.pick.key.as_str(), d.now.as_deref(), d.other.as_deref())).collect();
        assert_eq!(short, [("GFXBackend", Some("Vulkan"), Some("OGL")), ("SlotA", None, Some("8")), ("ApiToken", None, Some("hidden")), ("NAND", Some("/new"), Some("/old"))]);
        assert_eq!(d[0].title, "Graphics");
        assert!(diff(&def(), "a.ini", Some(OLD), OLD, true).is_empty());
        // The other way round: what the old app added can be taken out again.
        let d = diff(&def(), "a.ini", Some(OLD), NOW, true);
        assert!(d.iter().any(|d| d.pick.key == "SlotA" && d.other.is_none()));
        assert!(!merge(OLD, NOW, "a.ini", &[pick("Core", "SlotA")]).contains("SlotA"));
    }

    #[test]
    fn changes_only_what_you_picked() {
        assert_eq!(merge(NOW, OLD, "a.ini", &[]), NOW);
        assert_eq!(merge(NOW, OLD, "a.ini", &[pick("Core", "SlotA"), pick("Core", "GFXBackend"), pick("Extra", "ApiToken")]),
            "; mine\r\n[Core]\r\nGFXBackend = OGL\r\nCPUThread = True\r\nSlotA = 8\r\n\r\n[Paths]\r\nNAND = /new\r\n[Extra]\r\nApiToken = abc\r\n");
        assert_eq!(merge(NOW, OLD, "b.ini", &[pick("Core", "SlotA")]), NOW, "another file");
        assert_eq!(merge("", OLD, "a.ini", &[]), "");
        assert_eq!(merge("", OLD, "a.ini", &[pick("Core", "SlotA")]), "[Core]\nSlotA = 8\n");
    }

    #[test]
    fn some_things_belong_together() {
        let (a, b) = ("[Pad1]\nA = x\n[Pad2]\nA = z\n", "[Pad1]\nA = y\nB = q\n[Pad2]\nA = z\n");
        let d = diff(&def(), "Config/Pad.ini", Some(a), b, false);
        assert_eq!((d.len(), d[0].title.as_str(), d[0].other.as_deref()), (1, "Pad1", Some("2 settings")));
        assert_eq!(merge(a, b, "Config/Pad.ini", &[d[0].pick.clone()]), b);
        // A long file that the app doesn't have here is one question.
        let long: String = std::iter::once("[S]\n".to_string()).chain((0..40).map(|i| format!("k{i} = 1\n"))).collect();
        let d = diff(&def(), "a.ini", None, &long, false);
        assert_eq!((d.len(), d[0].other.as_deref()), (1, Some("40 settings")));
        assert_eq!(merge("", &long, "a.ini", &[d[0].pick.clone()]), long);
        assert_eq!(diff(&def(), "a.ini", Some(""), &long, false).len(), 40);
    }
}
