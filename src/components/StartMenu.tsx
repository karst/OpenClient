// The page where you choose what goes in the Windows Start menu. startmenu.rs does the work.
import { useEffect, useState } from "react";
import { api, type StartMenu } from "../api";
import { attempt, toast } from "../state/store";
import { Btn, Confirm, Row, Toggle } from "./ui";

export function StartMenuTab({ found }: { found: boolean }) {
  const [menu, setMenu] = useState<StartMenu | null>(null), [find, setFind] = useState(""), [busy, setBusy] = useState(false), [all, setAll] = useState<boolean | null>(null), [restart, setRestart] = useState(false);
  const look = async () => { const m = await attempt(api.startMenu()); if (m) setMenu(m); };
  useEffect(() => { look(); }, []);
  // Pictures come in one by one, in the background.
  const looking = !!menu?.looking;
  useEffect(() => { if (!looking) return; const t = setInterval(look, 2000); return () => clearInterval(t); }, [looking]);
  const change = async (ids: string[], on: boolean) => {
    if (busy) return;
    setBusy(true);
    const ok = await attempt(api.setStartMenu(ids, on).then(() => true));
    await look(); // also after an error, because a part can have worked
    setBusy(false);
    if (ok && ids.length > 1) toast(on ? `Added ${ids.length} games to the Start menu` : `Took ${ids.length} games out of the Start menu`);
  };
  const start11 = async (what: "pictures" | "group", on: boolean) => { await attempt(api.setStart11(what, on)); look(); };
  if (!found) return <p className="text-dim">Steam wasn't found on this computer. Log in to Steam once, then come back.</p>;
  if (!menu) return <p className="text-dim">Looking through your Steam library...</p>;
  const words = find.trim().toLowerCase(), games = menu.games.filter((g) => g.name.toLowerCase().includes(words));
  const off = games.filter((g) => !g.on), on = games.filter((g) => g.on);
  return (
    <>
      <p className="mb-2 text-sm text-dim">What you turn on here gets a place in the list of apps in Start, and starts through Steam. If Steam is closed, it opens first. Want it on the first page? Right-click it in that list and choose Pin to Start. Windows doesn't let OpenClient do that for you.</p>
      {menu.behind && <p className="mb-2 text-sm text-warn">Restart Steam once. Until then, it can't start what was just added to it.</p>}
      <Row title="OpenClient" hint="Starts OpenClient through Steam, with Steam's menu and controller buttons. In Start it's called OpenClient (Steam), because the normal one is there too. This also turns on Show in Steam."><Toggle first label="OpenClient in the Start menu" on={menu.me} onChange={(x) => change(["me"], x)} /></Row>
      <Row title="Pictures for tiles" hint={menu.key ? "OpenClient looks for a square cover on SteamGridDB, and else uses the one from Steam." : "Now they come from Steam. For better ones, add a SteamGridDB API key under Repositories."}>
        <Btn disabled={menu.looking || !(menu.me || menu.games.some((g) => g.on))} onClick={async () => { await attempt(api.startTiles()); setTimeout(look, 500); }}>{menu.looking ? "Looking..." : "Look again"}</Btn>
      </Row>
      {menu.start11 && <>
        <h3 className="mt-7 mb-2 text-lg font-bold">Start11</h3>
        {menu.start11.restart && <Row title="Start11 needs a fresh start" hint="It only sees the changes when Windows' desktop restarts. That takes a few seconds. Don't change tiles in Start11 before that, or it can undo them."><Btn kind="main" onClick={() => setRestart(true)}>Restart the desktop</Btn></Row>}
        {menu.start11.group !== null && <Row title="Put everything in a group" hint="Makes a group called Steam in Start11, or uses the one you have. Games you turn on or off here come and go. Tiles that you move, resize or take out in Start11 stay that way."><Toggle label="Put everything in a group in Start11" on={menu.start11.group} onChange={(x) => start11("group", x)} /></Row>}
        <Row title="Show pictures on the tiles" hint="A picture that you chose yourself in Start11 stays."><Toggle label="Show pictures on the tiles in Start11" on={menu.start11.pictures} onChange={(x) => start11("pictures", x)} /></Row>
      </>}
      <h3 className="mt-7 mb-2 text-lg font-bold">Your Steam library</h3>
      <p className="mb-3 text-sm text-dim">Games that are installed, and games that you added to Steam yourself. In Start they're together in the folder Steam library.</p>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <input data-f className="field min-w-0 flex-1" type="text" aria-label="Search your Steam library" placeholder="Search" spellCheck={false} value={find} onChange={(e) => setFind(e.target.value)} />
        <Btn disabled={busy || !off.length} onClick={() => setAll(true)}>{words ? "Add these" : "Add all"}</Btn>
        <Btn disabled={busy || !on.length} onClick={() => setAll(false)}>{words ? "Remove these" : "Remove all"}</Btn>
      </div>
      {games.length === 0 && <p className="text-dim">{words ? "Nothing found." : "No games yet. Install one in Steam, then come back."}</p>}
      {games.map((g) => <Row key={g.id} title={g.name} hint={g.gone ? "Not in your Steam library anymore" : g.added ? "Added to Steam by you" : undefined}><Toggle label={`${g.name} in the Start menu`} on={g.on} onChange={(x) => change([g.id], x)} /></Row>)}
      {restart && (
        <Confirm title="Restart Windows' desktop?" yes="Restart" onClose={() => setRestart(false)} onYes={async () => { await attempt(api.restartDesktop()); setTimeout(look, 4000); }}>
          <p>The taskbar and Start disappear for a moment, and open folder windows close. If you're copying files in Windows, wait until that's done. Your programs stay open.</p>
        </Confirm>
      )}
      {all !== null && (
        <Confirm title={all ? `Add ${off.length} to the Start menu?` : `Take ${on.length} out of the Start menu?`} yes={all ? "Add" : "Remove"} onClose={() => setAll(null)} onYes={() => change((all ? off : on).map((g) => g.id), all)}>
          <p>{all ? "They get their own folder there, so your other programs stay easy to find." : "The games themselves stay in Steam."}</p>
        </Confirm>
      )}
    </>
  );
}
