# Making a side repo

Put an `openclient-repo.json` in the root of a public GitHub repo. Anyone can then add it with the gear menu.
Add `"$schema"` with the address of [openclient-repo.schema.json](../schemas/openclient-repo.schema.json) and your editor will help you fill it in.

Each entry becomes a box. `source` says what to install, and `module` adds its own screens. Both are optional.

## Modules

A module is one JavaScript file. It runs in a sealed frame: no internet, no files, no access to OpenClient's page.
It can't draw by itself. It describes what it wants, and OpenClient draws that in its own style, so it works with a controller right away.

```js
openclient.render({
  badge: "3 mods",                                // on the card
  actions: [{ id: "sync", label: "Sync mods" }],  // a button in the top bar
  tabs: [{ id: "mods", title: "Mods", blocks: [
    { type: "heading", text: "Your mods" },
    { type: "text", text: "Pick one to start." },
    { type: "list", id: "play", items: [{ id: "a", title: "Mod A", subtitle: "1.0", action: "Play" }] },
    { type: "toggle", id: "beta", label: "Beta versions", value: false },
    { type: "progress", label: "Syncing", value: 0.4 },
    { type: "button", id: "refresh", label: "Refresh" },
  ] }],
});

openclient.on("action", ({ id, item, value }) => { /* a button, list item or toggle was used */ });
openclient.on("refresh", () => { /* settings changed, or the app was installed, started or closed */ });
```

## What a module can ask for

`await openclient.call(name, options)`

| Request | Permission | Result |
|---|---|---|
| `settings.get` | none | Values from the form that `settings_schema` describes |
| `system.info` | none | `{ os }` |
| `fs.list { root, path }` | `fs:<root>_read` | `[{ name, dir }]`, or `null` if the folder doesn't exist |
| `fs.readText { root, path }` | `fs:<root>_read` | The file's text, up to 1 MB |
| `process.launch { args }` | `process:spawn` | Starts this box's own app |
| `steamos.deckyStatus` | `steamos:decky:status` | `{ supported, installed, version }` |
| `steamos.offerScript { id }` | `steamos:scripts` | Shows a declared script to the user, who decides |

Folders and scripts must be listed under `paths` and `scripts` in the manifest, so the user sees them before saying yes.
If the code, permissions, folders or scripts change, the module turns off until the user approves it again.
