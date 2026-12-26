"use strict";
const ask = (job, more = {}) => browser.runtime.sendMessage({ job, ...more });
document.getElementById("search").addEventListener("submit", (e) => { e.preventDefault(); ask("go", { text: document.getElementById("text").value }); });
ask("places").then(({ mine, marks }) => {
  for (const [id, list] of [["mine", mine], ["marks", marks]]) {
    const box = document.getElementById(id);
    box.hidden = !list.length;
    box.querySelector(".tiles").append(...list.map((x) => {
      const a = document.createElement("a");
      a.href = x.url; a.textContent = x.title;
      const where = document.createElement("small");
      where.textContent = new URL(x.url).host.replace(/^www\./, "");
      a.append(where);
      return a;
    }));
  }
});
