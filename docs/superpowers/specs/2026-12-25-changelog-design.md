# Changelog in the settings

Asked and approved by Karst on 25 December 2026.

**Why:** new builds come fast, from several chats. Karst wants to see in the app itself what changed.

**What:** a *Changelog* tab in the settings with two subtabs. *OpenClient* lists the changes of the app by date, newest first. *Modules* has a block for each module you have.

**Approaches**

- Written lists (chosen): plain sentences in a `CHANGELOG.md`. Works offline and fits the version you have. Every change needs a line.
- From GitHub's commit messages: no work, but needs internet, uses the hourly limit, and shows technical lines.

**How**

- The app's text is built in. A module's file is named by `changelog` in its entry, and is read with the rest of the side repo. Older builds ignore that field.
- A module's changelog isn't part of its fingerprint, so a new one never asks for a new approval. It's shown as plain text.
- Can't be read now? Then the last one stays, and the module still works.
- Up and down scroll the text while a subtab has the focus (`data-read`), because there's nothing else to go to.
- `merge=union` keeps the lines of all branches.

**Not in it:** changelogs of the apps themselves, and a "new since last time" mark.
