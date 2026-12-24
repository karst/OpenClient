# Your own apps, other Git sites, and a wider app browser

**Why:** Karst wants apps that aren't on Git in OpenClient's backup too, and wants apps from other Git sites than GitHub, like Ryubing on `git.ryujinx.app`.

**What Karst chose (24 December 2026)**
- Choose per app: saves by default, with a switch for the whole program folder.
- App browser: hand-picked lists first, with live search below.

Everything marked *(our call)* below is a proposal that Karst can still change.
Base: `cloud-pick` (build 48). Three parts, built and tested in this order, on the branch `own-apps`.

## Part 1: other Git sites

- Paste a full https link. Without a site in front, `owner/repo` still means GitHub.
- Supported: GitHub, Forgejo and Gitea (`/api/v1`), and GitLab (`/api/v4`, also with groups inside groups).
- For an unknown site, OpenClient asks its API what it is, and remembers the answer until it closes. A project can move its server to other software.
- Installing, updating, going back, develop versions, side repos and checksum files work the same everywhere.
- The GitHub token only goes to GitHub. Only https. Each app shows its site.
- If a site blocks OpenClient, say so with its name and a button to open the page. Never work around a bot blocker, and never pretend to be a browser.

How: `RepoRef` gets a `host`. `source` stays `owner/repo` for GitHub, and is the full link for other sites, so everything that is stored now stays valid. Ids for other sites start with `git_<host>_`. GitHub names can't contain `_`, so they can never clash with existing ids or with `belongs()`.

## Part 2: your own apps

- Settings > Repositories gets "Add an app from this computer": pick the program, check the name, choose a shelf, and choose a save folder (can be skipped and done later).
- It becomes a normal tile: cover, play time, Launch, arguments, Wine or Proton, and backup. No version, Install, Update or develop switch.
- Removing the tile never deletes the program or its saves outside OpenClient. The confirmation says so.
- The place of the program is different on every computer, so it is never synced. Save folders inside your home folder are stored as `~/...`, so another user name doesn't matter. *(our call)*
- On another computer it waits in "In your cloud". Choosing it asks where the program is. Its saves then come back.
- Two apps with the same name are the same app, also on different computers. Adding the second one on the same computer is refused. *(our call)*

**Whole program folder** (off by default)
- The switch first shows the folder and its size, and warns about cloud space and about copyright, like for your own games now.
- Only the computer where you switched it on writes the program to the backup. Other computers only download it when you ask, into `OpenClientApps`. So a file deleted on one computer never disappears from the program on another. *(our call)*
- Very broad folders (home, a whole drive, Program Files itself) are refused.
- Programs with an installer may not start when copied to another computer. The switch says so.
- The program is only copied while it isn't running. A new copy is only made when a program file changed, not after every new save or log.

How: the database wants every box to belong to a repo, so an own app gets a `Repo` with mode `local` that is never checked or refreshed. The program's place is a new field on `AppBox`, left out of `Shared` and `PerOs`. `runner::launch` uses it instead of the installed folder. Copying the program follows `games.rs`, because the normal save sync leaves out programs on purpose. Deleting code (`delete_dirs`) only ever gets OpenClient's own folders.

## Part 3: the app browser

- "Apps and games" keeps the hand-picked lists on top, now with the site of each app.
- Below it: "Search on Git sites". It searches when you press Enter, on Codeberg, GitLab.com, and other sites you already have an app from. *(our call)*
- Each result shows name, maker, short description, stars and site. Projects without downloads are left out. Add looks for a download first, and says it clearly if there is none for this computer.
- One site that fails doesn't hide the results of the others.
- Lists in side repos may use full links. Older versions of OpenClient simply skip those lines. Full links in `entries[].source` would make older versions reject the whole list, so the docs advise against those for now.

## Not in this version

- Finding save folders automatically.
- Private repos and logging in on other Git sites.
- Searching GitHub itself.

## Approaches

1. **One reader per kind of site, behind the same functions (chosen).** The rest of OpenClient doesn't notice where a release comes from.
2. **Let side repos describe each site** with the existing `feed`. No new code, but every app needs handwork and pasting a link wouldn't work.
3. **Copy releases with git itself.** Works everywhere, but git doesn't hold the release downloads.

For own apps: a separate list next to the boxes was considered, but then covers, play time, shelves and backup would all have to be built twice.

## Tests

- Links of every kind of site, wrong links, groups inside groups, ids that can't clash.
- A fake Forgejo and a fake GitLab: newest version, test versions, no releases, blocked, and no GitHub token sent.
- Own apps: launching, removing keeps the program, a second computer with another user name, an older OpenClient that reads the new backup.
- Whole program: only the owner writes, a deletion doesn't travel, too broad folders are refused.
- Existing backups and libraries keep working without changes.
- By hand: Karst adds Ryubing in a test build, because its bot blocker refused the test from Claude's server.
