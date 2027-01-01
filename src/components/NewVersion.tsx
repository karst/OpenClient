import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, type Box } from "../api";
import { attempt, toast } from "../state/store";
import { Btn, Dialog } from "./ui";

/** For a game that gets a new download link for every version, see src-tauri/src/pasted.rs. */
export function NewVersion({ box, onClose }: { box: Box; onClose: () => void }) {
  const [text, setText] = useState(""), [busy, setBusy] = useState(false);
  const use = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    const v = await attempt(api.pasteLink(box.id, text));
    setBusy(false);
    if (!v) return;
    toast(box.installed?.version === v ? `You already have version ${v}.` : `Found version ${v}. Press ${box.installed ? "Update" : "Install"} to get it.`);
    onClose();
  };
  const pick = async () => {
    const path = await open({ title: `Choose the zip of ${box.name}`, filters: [{ name: "Zip", extensions: ["zip"] }] });
    if (typeof path !== "string") return;
    onClose(); // the progress shows in the window behind this one
    const v = await attempt(api.pasteFile(box.id, path));
    if (v) toast(`${box.name} ${v} is installed.`);
  };
  return (
    <Dialog title={`New version of ${box.name}`} onClose={onClose}>
      <p>Copy the MediaFire link from the maker's post, and paste it here.</p>
      <input data-f data-first className="field" aria-label="MediaFire link" placeholder="https://www.mediafire.com/file/..." value={text} spellCheck={false}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && use()} />
      <p className="text-sm text-dim">Only use links from the maker. Anyone can put a file on MediaFire, and OpenClient can't see who did.</p>
      <div className="flex flex-wrap gap-3">
        <Btn kind="main" disabled={!text.trim() || busy} onClick={use}>{busy ? "Looking..." : "Use this link"}</Btn>
        <Btn onClick={() => attempt(api.openProject(box.id))}>Open MediaFire</Btn>
        <Btn disabled={box.running || box.busy} onClick={pick}>Choose the zip</Btn>
      </div>
      <p className="text-sm text-dim">Doesn't the download work? <b>Open MediaFire</b> opens the page of version {box.latest?.tag ?? "1"} in your browser. Download it there, and then use <b>Choose the zip</b>.</p>
    </Dialog>
  );
}
