"use strict";
// A tile with one website starts here: open.html#<address>|<name>. We remember that it's locked to that site, and go there.
(async () => {
  const [url, name] = location.hash.slice(1).split("|").map(decodeURIComponent);
  if (!/^https?:\/\//.test(url ?? "")) { document.getElementById("text").textContent = "This tile has no address. Add the website again in OpenClient."; return; }
  document.getElementById("text").textContent = `Opening ${name || new URL(url).host}…`;
  await browser.runtime.sendMessage({ job: "lock", home: url, name: name || new URL(url).host });
  location.replace(url);
})();
