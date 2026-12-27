// Every link in OpenClient comes by here. Is there a module for a browser, then that one opens it. Not installed yet?
// Then we offer that first. Rust decides if there is such a browser (open_web in lib.rs).
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "../api";
import { tell } from "../modules/ModuleHost";
import { attempt, set, toast, useStore } from "../state/store";
import { Btn, Dialog } from "./ui";

export function Links() {
  const { data, moduleUi } = useStore();
  /** The link that still has to open. `waits`: you chose to install the browser first. */
  const [link, setLink] = useState<{ url: string; box: string; waits?: boolean } | null>(null);
  useEffect(() => { const off = listen<{ url: string; box: string }>("open_link", (e) => setLink(e.payload)); return () => void off.then((f) => f()); }, []);
  const box = data?.boxes.find((b) => b.id === link?.box), installed = !!box?.installed && !box.busy;
  const ready = installed && !!box.module?.enabled && !!moduleUi[box.id], off = installed && !box.module?.enabled;
  const normal = (url: string) => { setLink(null); void attempt(api.openLink(url)); };
  useEffect(() => {
    if (!link) return;
    if (ready) { tell(link.box, "action", { id: box!.module!.def.links, value: link.url }); setLink(null); }
    else if (off) { toast(`${box!.name} is turned off, so this opens in your normal browser. Look at Review modules, or turn it on in Settings > Modules.`, false, 8000); normal(link.url); }
  }, [link, ready, off]); // eslint-disable-line react-hooks/exhaustive-deps
  // Installing takes a while. After ten minutes you don't expect that page anymore.
  useEffect(() => { if (!link?.waits) return; const t = setTimeout(() => setLink(null), 600_000); return () => clearTimeout(t); }, [link]);
  if (!link || !box || box.installed || box.busy || link.waits) return null;
  return (
    <Dialog title={`Open links with ${box.name}?`} onClose={() => setLink(null)} foot={<>
      <Btn onClick={() => { void attempt(api.setLinks(false)); normal(link.url); }}>Always my normal browser</Btn>
      <Btn onClick={() => normal(link.url)}>My normal browser, only now</Btn>
      <Btn kind="main" data-first onClick={() => { setLink({ ...link, waits: true }); set({ install: box.id }); }}>Install {box.name}</Btn>
    </>}>
      <p className="text-dim">You can use this browser completely with a controller. It isn't on this computer yet. Install it, and the page opens by itself when it's ready.</p>
      <p className="text-sm break-all text-dim">{link.url}</p>
    </Dialog>
  );
}
