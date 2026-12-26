// The page where you choose what goes in the Windows Start menu. startmenu.rs does the work.
import { useEffect, useState } from "react";
import { api, type StartMenu } from "../api";
import { attempt, toast } from "../state/store";
import { Btn, Confirm, Row, Toggle } from "./ui";

export function StartMenuTab({ found }: { found: boolean }) {
  const [menu, setMenu] = useState<StartMenu | null>(null), [find, setFind] = useState(""), [busy, setBusy] = useState(false), [all, setAll] = useState<boolean | null>(null);
  const look = async () => { const m = await attempt(api.startMenu()); if (m) setMenu(m); };
  useEffect(() => { look(); }, []);
  const change = async (ids: string[], on: boolean) => {
    if (busy) return;
    setBusy(true);
    const ok = await attempt(api.setStartMenu(ids, on).then(() => true));
    await look(); // also after an error, because a part can have worked
    setBusy(false);
    if (ok && ids.length > 1) toast(on ? `Added ${ids.length} games to the Start menu` : `Took ${ids.length} games out of the Start menu`);
  };
  if (!found) return <p className="text-dim">Steam wasn't found on this computer. Log in to Steam once, then come back.</p>;
  if (!menu) return <p className="text-dim">Looking through your Steam library...</p>;
  const words = find.trim().toLowerCase(), games = menu.games.filter((g) => g.name.toLowerCase().includes(words));
  const off = games.filter((g) => !g.on), on = games.filter((g) => g.on);
  return (
    <>
      <p className="mb-2 text-sm text-dim">What you turn on here gets a place in the list of apps in Start, and starts through Steam. If Steam is closed, it opens first. Want it on the first page? Right-click it in that list and choose Pin to Start. Windows doesn't let OpenClient do that for you.</p>
      {menu.behind && <p className="mb-2 text-sm text-warn">Restart Steam once. Until then, it can't start what was just added to it.</p>}
      <Row title="OpenClient" hint="Starts OpenClient through Steam, with Steam's menu and controller buttons. This also turns on Show in Steam."><Toggle first label="OpenClient in the Start menu" on={menu.me} onChange={(x) => change(["me"], x)} /></Row>
      <h3 className="mt-7 mb-2 text-lg font-bold">Your Steam library</h3>
      <p className="mb-3 text-sm text-dim">Games that are installed, and games that you added to Steam yourself. In Start they're together in the folder Steam library.</p>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <input data-f className="field min-w-0 flex-1" type="text" aria-label="Search your Steam library" placeholder="Search" spellCheck={false} value={find} onChange={(e) => setFind(e.target.value)} />
        <Btn disabled={busy || !off.length} onClick={() => setAll(true)}>{words ? "Add these" : "Add all"}</Btn>
        <Btn disabled={busy || !on.length} onClick={() => setAll(false)}>{words ? "Remove these" : "Remove all"}</Btn>
      </div>
      {games.length === 0 && <p className="text-dim">{words ? "Nothing found." : "No games yet. Install one in Steam, then come back."}</p>}
      {games.map((g) => <Row key={g.id} title={g.name} hint={g.gone ? "Not in your Steam library anymore" : g.added ? "Added to Steam by you" : undefined}><Toggle label={`${g.name} in the Start menu`} on={g.on} onChange={(x) => change([g.id], x)} /></Row>)}
      {all !== null && (
        <Confirm title={all ? `Add ${off.length} to the Start menu?` : `Take ${on.length} out of the Start menu?`} yes={all ? "Add" : "Remove"} onClose={() => setAll(null)} onYes={() => change((all ? off : on).map((g) => g.id), all)}>
          <p>{all ? "They get their own folder there, so your other programs stay easy to find." : "The games themselves stay in Steam."}</p>
        </Confirm>
      )}
    </>
  );
}
