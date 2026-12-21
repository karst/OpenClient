// Runs before the module's own code, inside the sandboxed frame.
// A module can only do two things: ask OpenClient something (call) and describe what to show (render).
(() => {
  const waiting = new Map(), listeners = {};
  let n = 0;
  window.openclient = Object.freeze({
    call: (method, params = {}) => new Promise((ok, fail) => {
      waiting.set(++n, { ok, fail });
      parent.postMessage({ type: "rpc", id: n, method, params }, "*");
    }),
    render: (ui) => parent.postMessage({ type: "render", ui }, "*"),
    on: (event, fn) => { (listeners[event] ||= []).push(fn); },
  });
  addEventListener("message", (e) => {
    if (e.source !== parent) return;
    const m = e.data;
    if (m.type === "reply") {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (w) m.error ? w.fail(new Error(m.error)) : w.ok(m.value);
    } else if (m.type === "event") (listeners[m.event] || []).forEach((fn) => fn(m.data));
  });
  const oops = (e) => parent.postMessage({ type: "error", message: String(e?.message || e) }, "*");
  addEventListener("error", (e) => oops(e.error || e.message));
  addEventListener("unhandledrejection", (e) => oops(e.reason));
})();
