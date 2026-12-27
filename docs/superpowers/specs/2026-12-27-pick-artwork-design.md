# Which one is it? Choosing the right artwork

Karst approved this on 27 December 2026.

**Why.** OpenClient took the first search result of SteamGridDB, whatever it was called. "Firefox" got the pictures of
Firefox Reality. SteamGridDB is mostly about games, so for apps this goes wrong often.

**Approaches.** Always ask (never wrong, but a popup for every app), only ask when unsure (Karst's choice), or only sort the
results better without asking (still guesses, so it doesn't solve it).

**What happens**

- *Sure* = exactly one result has the same name as the app. Capitals, spaces and punctuation don't count: "PrismLauncher" is
  "Prism Launcher". Then its artwork is used without asking. A `steamgriddb_id` from a side repo also counts as sure.
- Anything else, also no results: the popup "Which one is it?" opens as soon as the other windows are closed. One app at a
  time. The best match is selected.
- Choosing one downloads its cover, banner, logo and icon. *None of these* keeps the default box: nothing asks or guesses
  again, and Discord gets no picture either. *Ask me later* asks again at the next start.
- *Find artwork* on the Appearance tab always opens the same popup, so a choice can be changed.
- The choice goes along in the backup. The open question doesn't: each computer finds that out itself.
- Tiles that a module made never ask, because there can be many. They follow their app, or take the best match for the name
  that the module gives.
- Apps that were already there keep their artwork.

**Plan**

1. `steamgriddb.rs`: `ranked`, `sure`, `find`, with tests.
2. `model.rs`, `sync.rs`, `backup.rs`, `twins.rs`: `no_art` (synced) and `ask_art` (only here), with tests.
3. `lib.rs`: `auto_art` asks instead of guessing, new command `art_choose`, and Discord doesn't guess.
4. `WhichOne.tsx`, `App.tsx`, `Appearance.tsx`: the popup.
5. Try it with a pretend SteamGridDB, also with only the keyboard. Changelog and docs.
