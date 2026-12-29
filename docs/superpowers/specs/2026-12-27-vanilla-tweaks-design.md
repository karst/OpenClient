# Vanilla Tweaks in the PrismLauncher module

Asked and approved by Karst on 27 December 2026.

**Why:** choose Vanilla Tweaks for an instance with a controller, without visiting the site and moving zips by hand.

**What you see:** a *Vanilla Tweaks* tab on each instance of OpenClient's own PrismLauncher, with the subtabs Resource Packs, Data Packs and Crafting Tweaks.

- The version follows the instance: 1.21.4 uses their list for 1.21. Test versions of the game have none.
- Not supported: no tab. Only some kinds for that version: only those subtabs.
- The site can't be reached: no tab, unless something was made. Then you see what's in it, the worlds, and *Remove it*.
- Data packs and crafting tweaks go in the worlds you choose. *Also in worlds that I make later* adds them the next time OpenClient looks at the instance with the game closed.
- The resource pack is turned on in `options.txt` once after a download. Turning it off in the game stays.

- Boxes with the site's own icons, like on the site (asked by Karst later the same day): choose one to switch it on or off. The box you're on shows its explanation, with in red what it doesn't work with. Its larger picture loads after a moment. Since 29 December 2026 (asked by Karst) all categories are drawers with a chevron on one long page, instead of a menu. They start open, and smaller categories are drawers in the big one.

**The site:** its terms allow use in other projects, with credit. `robots.txt` asks robots to skip the folders with lists and downloads. So: lists only when an instance opens, kept for half a day; only the pictures that you can see; packs only after *Download*. Never in a batch, and never around a block.

**Approaches**

1. Talk to the site like its own page does (chosen). New versions of Minecraft work by themselves.
2. Keep copies of the tweaks ourselves. Not allowed by their terms, and always behind.
3. Open the site in a browser and import the zip. No controller, and nothing is automatic.

**How:** `net.fetch` gets `form`, because the site expects fields and not JSON. `fs.download` with `unpack: ["zip"]` takes the data packs out of the zip around them. `form: true` in `system.info` tells that a build has both. Choices are in `<instance>/vanilla-tweaks.json` (in the backup). Data packs wait in `<instance>/.vanilla-tweaks` and are copied to the worlds, so they go along with the backup of a world. Deleting them from a world always asks first.
