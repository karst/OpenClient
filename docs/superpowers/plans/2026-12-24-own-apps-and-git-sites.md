# Own apps, other Git sites and a wider app browser: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Install from Forgejo, Gitea and GitLab, add programs that aren't on Git to the library and the backup, and search Git sites from the app browser.

**Architecture:** `RepoRef` gets a host. `GitHub`'s functions pass repos of other hosts to the new `sites.rs`, which answers with the same `Release`. An own app is a normal box of kind `own`, whose `installed.executable` is a full path on this computer. Copies of whole programs are one zip per system in `programs/<id>/<os>.zip`, made by `programs.rs`.

**Tech stack:** Rust (Tauri 2), React, TypeScript. No new packages.

**Spec:** `docs/superpowers/specs/2026-12-24-own-apps-and-git-sites-design.md`

## Global constraints

- `owner/repo` without a site means GitHub. Stored GitHub sources and ids don't change.
- The GitHub token only goes to GitHub. Other sites and their downloads: https only.
- Never work around a bot blocker. Same user agent as always.
- Never delete or change a program outside OpenClient's own folders.
- The place of a program is never synced.
- Plain, short texts in the UI. Everything reachable by keyboard and controller.

## Review focus

1. A backup written by this version, read by build 48: unknown fields and `local:` repos are skipped without breaking the sync.
2. A program in a shared folder such as Downloads: the whole-program switch refuses it.
3. Restoring a program with old saves in it: file dates survive, so newer saves from the backup win.
4. A GitLab release link called "Windows build", without a file type: the name comes from the link itself.
5. A site that answers with a web page instead of data: a clear message, not a JSON error.

### Task 1: other Git sites
**Files:** create `src-tauri/src/sites.rs`; modify `repos.rs`, `model.rs`, `lib.rs`, `backup.rs`, `twins.rs`, `RepoDrawer.tsx`, `api.ts`
**Produces:** `RepoRef { host: Option<String>, owner, name, git_ref }`, `RepoRef::{parse, id, full, site}`, `Repo::reference() -> RepoRef`, `sites::{releases, tagged, latest, bytes}`
- [ ] Tests first: links per site, ids with `git_`, and a small fake server for Forgejo and GitLab (newest, tag, no releases, blocked, no token sent)
- [ ] Implement, run `cargo test`, commit

### Task 2: own apps
**Files:** create `src-tauri/src/own.rs`, `src/components/OwnApp.tsx`; modify `runner.rs`, `lib.rs`, `backup.rs`, `rpc.rs`, UI
**Produces:** `own::{id_of, root_of, too_broad, portable}`, commands `own_add`, `own_locate`
- [ ] Tests first: ids, roots, too broad folders, `~/` and `{app}/` paths, launching by full path, and refusing a full path for a normal app
- [ ] Implement, run all tests, commit

### Task 3: whole program in the backup
**Files:** create `src-tauri/src/programs.rs`; modify `sync.rs` (`BoxEntry.programs`), `model.rs`, `backup.rs`, `lib.rs`, `Cloud.tsx`, `OwnApp.tsx`
**Produces:** commands `program_info`, `program_keep`, `program_save`, `program_get`
- [ ] Tests first: zip and unzip keep dates, links and the executable flag; no path escapes; only a changed program file makes a new copy; the newest owner wins
- [ ] Implement, run all tests, commit

### Task 4: the app browser
**Files:** modify `sites.rs` (`search`), `lib.rs` (`search_sites`), `Modules.tsx`, schema and docs
- [ ] Tests first: results of both kinds of sites, projects without releases left out, one broken site doesn't hide the other
- [ ] Implement, run all tests, commit

### Task 5: finish
- [ ] README, `how-it-works.md`, `side-repos.md`
- [ ] Look at every new screen in a browser with made-up data
- [ ] Fetch, check for other chats' work, push, check the number and contents of the new build
