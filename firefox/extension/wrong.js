"use strict";
const url = new URLSearchParams(location.search).get("u") ?? "";
const host = (() => { try { return new URL(url).host; } catch { return "The website"; } })();
document.getElementById("text").textContent = `${host} doesn't answer. Check your internet connection${/^http:/.test(url) ? ", and if your own server is on" : ""}.`;
document.getElementById("again").addEventListener("click", () => { if (/^https?:/.test(url)) location.replace(url); });
