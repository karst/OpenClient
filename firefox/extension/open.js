"use strict";
// A tile with one website starts here: open.html#url=<address>&name=<name>. We remember that it's locked to that site, and go there.
(async () => {
  const said = new URLSearchParams(location.hash.slice(1)), url = said.get("url"), name = said.get("name");
  if (!/^https?:\/\//.test(url ?? "")) { document.getElementById("text").textContent = "This tile has no address. Add the website again in OpenClient."; return; }
  document.getElementById("text").textContent = `Opening ${name || new URL(url).host}…`;
  await browser.runtime.sendMessage({ job: "lock", home: url, name: name || new URL(url).host });
  location.replace(url);
})();
