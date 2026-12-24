// Puts a game or app in your Steam library. Only for Windows: on Linux, Steam can add it by itself while it's open.
import { useEffect, useState } from "react";
import { api, type Box } from "../api";
import { attempt, toast, useStore } from "../state/store";
import { Bar, Btn, Dialog, Row } from "./ui";

/** Asks first, because Steam has to restart. `onAdded` runs once Steam knows the game. */
export function AddToSteam({ box, onClose, onAdded }: { box: Box; onClose: () => void; onAdded?: () => void }) {
  const { progress } = useStore();
  const [busy, setBusy] = useState(false);
  const add = async (restart: boolean) => {
    setBusy(true);
    const ok = await attempt(api.addToSteam(box.id, restart).then(() => true));
    setBusy(false);
    if (!ok) return;
    onClose();
    if (restart && onAdded) onAdded();
    else toast(restart ? `${box.name} is in your Steam library now.` : `Added. You'll see ${box.name} in Steam after you restart it.`);
  };
  if (busy) return (
    <Dialog title={progress.steam?.stage || "One moment..."} onClose={() => {}}>
      <p className="text-dim">Steam closes and opens again by itself. This can take a minute.</p>
      <Bar p={progress.steam} stage="" />
      <button data-f data-first type="button" className="sr-only">Working</button>
    </Dialog>
  );
  return (
    <Dialog title={`Add ${box.name} to Steam?`} onClose={onClose} foot={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn onClick={() => add(false)}>Restart Steam later</Btn>
      <Btn kind="main" data-first onClick={() => add(true)}>Add and restart Steam</Btn>
    </>}>
      <p className="text-dim">It gets its own place in your Steam library, with its cover, and its own controller buttons. Steam starts it through OpenClient, so your saves and play time keep working.</p>
      <p className="text-dim">Steam only sees new games after a restart. Downloads in Steam pause for a moment and then go on. Is Steam closed now? Then nothing needs to restart.</p>
    </Dialog>
  );
}

/** The row in an app's settings. Doesn't show where Steam isn't there, or on systems that do this in another way. */
export function SteamRow({ box }: { box: Box }) {
  const found = useStore().data!.steam.found;
  const [state, setState] = useState<"yes" | "no" | "off">("off"), [open, setOpen] = useState(false);
  const look = () => { api.steamHas(box.id).then(setState, () => {}); };
  useEffect(look, [box.id]);
  if (state === "off" || !found) return null;
  return (
    <>
      <Row title="In your Steam library" hint={state === "yes" ? "It's in Steam. To take it out, right-click it in your Steam library" : "Adds it as a non-Steam game, with its cover"}>
        {state === "yes" ? <span className="text-dim">Added</span> : <Btn disabled={box.busy} onClick={() => setOpen(true)}>Add to Steam</Btn>}
      </Row>
      {open && <AddToSteam box={box} onClose={() => { setOpen(false); look(); }} />}
    </>
  );
}
