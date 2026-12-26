// Puts the extension in the module: module.js + extension/ -> index.js. Run it after every change: node firefox/make.mjs
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
const here = new URL(".", import.meta.url), at = (p) => new URL(p, here);
const files = {}, sites = [];
const walk = (dir) => { for (const e of readdirSync(at(`extension/${dir}`), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) e.isDirectory() ? walk(`${dir}${e.name}/`) : dir === "sites/" ? sites.push(JSON.parse(readFileSync(at(`extension/${dir}${e.name}`), "utf8"))) : (files[dir + e.name] = readFileSync(at(`extension/${dir}${e.name}`), "utf8").replace(/\r\n/g, "\n")); };
walk("");
writeFileSync(at("index.js"), `// Made by make.mjs from module.js and the folder "extension". Change those, and not this file.\n${readFileSync(at("module.js"), "utf8")}
// ------------------------------------------------------------------ the extension, see the folder "extension"
const SITES = ${JSON.stringify(sites, null, 2)};
const FILES = ${JSON.stringify(files, null, 2)};

refresh();
`);
