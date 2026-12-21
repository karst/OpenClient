// Runs every enabled module in its own invisible, locked-down frame.
// sandbox="allow-scripts" means: it may run code, but can't touch our page, storage or windows.
import { useEffect, useRef } from "react";
import { api, moduleUrl, type Box } from "../api";
import { set, toast } from "../state/store";
import { cleanUi } from "./ui";

const frames = new Map<string, HTMLIFrameElement>();

/** Tells a module that something happened, e.g. the user pressed one of its buttons. */
export function tell(id: string, event: string, data?: unknown) {
  frames.get(id)?.contentWindow?.postMessage({ type: "event", event, data }, "*");
}

export function ModuleHost({ boxes }: { boxes: Box[] }) {
  return <>{boxes.filter((b) => b.module?.enabled).map((b) => <Frame key={b.id + b.module!.code_sha256} box={b} />)}</>;
}

function Frame({ box }: { box: Box }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const { id, name } = box;
  useEffect(() => {
    const frame = ref.current!;
    frames.set(id, frame);
    const receive = async (e: MessageEvent) => {
      // The sender decides which module this is. A module can't pretend to be another one.
      if (e.source !== frame.contentWindow) return;
      const m = e.data;
      if (m?.type === "render") set((s) => ({ moduleUi: { ...s.moduleUi, [id]: cleanUi(m.ui) } }));
      else if (m?.type === "error") toast(`${name}: ${String(m.message).slice(0, 300)}`, true);
      else if (m?.type === "rpc") {
        const reply = await api.moduleRpc(id, String(m.method), m.params ?? {}).then((value) => ({ value }), (error) => ({ error: String(error) }));
        frame.contentWindow?.postMessage({ type: "reply", id: m.id, ...reply }, "*");
      }
    };
    addEventListener("message", receive);
    frame.src = moduleUrl(id); // load only after we're listening
    return () => {
      removeEventListener("message", receive);
      frames.delete(id);
      set((s) => { const { [id]: _, ...moduleUi } = s.moduleUi; return { moduleUi }; });
    };
  }, [id, name]);
  // Let the module react when its settings or the installed app change.
  const signal = JSON.stringify([box.module!.settings, box.installed?.version, box.running]);
  const first = useRef(true);
  useEffect(() => { if (first.current) first.current = false; else tell(id, "refresh"); }, [id, signal]);
  return <iframe ref={ref} sandbox="allow-scripts" title={name} aria-hidden tabIndex={-1} className="absolute size-0 border-0" />;
}
