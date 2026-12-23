// Instead of the main page, when the folder with OpenClient's own files isn't there. Like a drive that isn't connected.
import { useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "../api";
import { Layer, useInput } from "../input/input";
import { Btn, Confirm } from "./ui";

export function Missing({ path }: { path: string }) {
  useInput();
  const [error, setError] = useState(""), [sure, setSure] = useState(false);
  const solve = (fresh: boolean) => { setError(""); api.missingHomeSolve(fresh).catch((e) => setError(String(e))); };
  return (
    <>
      <Layer on={() => {}} className="grid h-full place-content-center justify-items-center gap-4 p-8 text-center">
        <h1 className="text-3xl font-extrabold">OpenClient can't find its files</h1>
        <p className="max-w-lg text-dim">You keep your settings and covers in the folder below, but it isn't there now. If it's on a USB drive, SD card or other drive, connect that and try again.</p>
        <p className="max-w-lg rounded bg-raised/60 px-4 py-2 break-all">{path}</p>
        <div className="flex flex-wrap justify-center gap-3">
          <Btn kind="main" data-first onClick={() => solve(false)}>Try again</Btn>
          <Btn onClick={() => setSure(true)}>Start empty</Btn>
          <Btn onClick={() => getCurrentWindow().close()}>Close OpenClient</Btn>
        </div>
        <p role="status" className="min-h-6 text-warn">{error}</p>
      </Layer>
      {sure && (
        <Confirm title="Start empty?" yes="Start empty" onClose={() => setSure(false)} onYes={() => solve(true)}>
          <p>OpenClient starts as if it's new. You can restore a backup, if you have one.</p>
          <p>Your old files aren't deleted. Find the drive later? Choose that folder again in Settings &gt; Storage.</p>
        </Confirm>
      )}
    </>
  );
}
