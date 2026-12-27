"use strict";
// What our own parts look like: on websites (pad.js) and around the windows of other extensions (api/window.js).
var OCStyle = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .ring { position: fixed; border: 3px solid #fff; border-radius: 8px; box-shadow: 0 0 0 3px #1a9fff, 0 0 22px 4px #1a9fff99; }
    .dot { position: fixed; width: 26px; height: 26px; margin: -13px 0 0 -13px; border-radius: 50%; border: 3px solid #fff; background: #1a9fffcc; box-shadow: 0 0 10px #000a; }
    .pill, .toast, .panel { position: fixed; color: #eef3f8; font: 600 16px/1.3 "Figtree", "Segoe UI", system-ui, sans-serif; background: #171d26f2; border: 1px solid #2e3947; }
    .pill { right: 24px; bottom: 20px; display: flex; gap: 18px; padding: 9px 16px; border-radius: 99px; }
    .live { pointer-events: auto; cursor: default; user-select: none; } .pill.live span { cursor: pointer; } .pill.live span:hover, .live .item:hover { color: #fff; } .live .item:not(.on):hover { background: #232c38; }
    .pill.top { bottom: auto; top: 20px; }
    .toast { left: 50%; bottom: 90px; transform: translateX(-50%); max-width: 80vw; padding: 12px 22px; border-radius: 8px; text-align: center; white-space: pre-line; }
    b { display: inline-grid; place-items: center; min-width: 24px; height: 24px; margin-right: 7px; padding: 0 6px; border-radius: 99px; background: #eef3f8; color: #0b1017; font-size: 13px; }
    .panel { border-radius: 12px; box-shadow: 0 14px 60px #000b; }
    .menu { left: 40px; top: 50%; transform: translateY(-50%); width: min(460px, 86vw); max-height: 88vh; overflow: hidden; padding: 14px; }
    .menu h2 { margin: 6px 12px 10px; font-size: 21px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .item { padding: 11px 14px; border-radius: 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .item small { color: #9aa9ba; font-weight: 400; margin-left: 8px; }
    .head { padding: 12px 14px 4px; color: #9aa9ba; font-size: 14px; }
    .on { background: #1a9fff; color: #fff; } .on small { color: #fff; }
    .keys { left: 50%; bottom: 76px; transform: translateX(-50%); width: min(880px, 94vw); padding: 16px; }
    .line { display: flex; gap: 7px; margin-top: 7px; }
    .key { flex: 1 1 0; padding: 11px 0; border-radius: 6px; background: #232c38; text-align: center; font-size: 19px; }
    .key.space { flex-grow: 4; } .key.done, .key.paste { flex-grow: 1.7; } .key.on { background: #1a9fff; }
    .field { min-height: 46px; padding: 10px 16px; border-radius: 6px; background: #0b1017; border: 1px solid #2e3947; font-size: 19px; font-weight: 400; overflow: hidden; white-space: pre; direction: ltr; }
    .field i { color: #9aa9ba; }
    .hold { position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%); width: 320px; padding: 18px 22px; text-align: center; }
    .bar { height: 8px; margin-top: 12px; border-radius: 9px; background: #232c38; overflow: hidden; } .bar div { height: 100%; background: #1a9fff; }`;
