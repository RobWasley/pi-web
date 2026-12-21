// Read-only viewer (live bridge session, or any session file). The server
// serves /api/sessions/view as a pure disk read (parse + project, no session
// object) — so watching the live Telegram session (or anything else) can't
// contaminate it: there is no second writer, by construction. Polls while open
// so the transcript follows the bridge as it works.
import { $, el, svgIcon, messagesEl, emptyHint, fmtTime } from "./dom.js";
import { app } from "./store.js";
import { api } from "./api.js";
import { addMessage, groupToolWall } from "./transcript.js";
import { scroll, forceBottom } from "./scroll.js";
import { applyState } from "./apply.js";

export function viewerExit() {
  if (!app.viewerMode) return;
  clearInterval(app.viewerMode.timer);
  app.viewerMode = null;
  document.body.classList.remove("viewer-mode");
  document.querySelector("#viewer-banner")?.remove();
  api("/api/state").then((st) => { if (!app.viewerMode) applyState(st); }).catch(() => {});
}

export async function openViewer(s) {
  viewerExit();
  app.viewerMode = { path: s.path, timer: null };
  document.body.classList.add("viewer-mode");
  const main = document.querySelector("#main");
  const banner = el("div", null); banner.id = "viewer-banner";
  const vt = el("span", "viewer-title");
  vt.appendChild(svgIcon("eye"));
  vt.appendChild(document.createTextNode(` Read-only — ${s.name || s.firstMessage || "session"}`));
  banner.appendChild(vt);
  banner.appendChild(el("span", "viewer-note", "live Telegram session · follows along every 4s"));
  const close = el("button", null, "✕ close");
  close.onclick = viewerExit;
  banner.appendChild(close);
  main.insertBefore(banner, document.querySelector("#chat"));
  await refreshViewer();
  if (app.viewerMode) app.viewerMode.timer = setInterval(refreshViewer, 4000);
}

async function refreshViewer() {
  if (!app.viewerMode) return;
  const path = app.viewerMode.path;
  let v;
  try {
    v = await api(`/api/sessions/view?path=${encodeURIComponent(path)}`);
  } catch (e) {
    if (app.viewerMode && app.viewerMode.path === path && /404|missing/i.test(e.message)) {
      bannerNote("session file is gone (retention sweep?) — closing view");
      setTimeout(viewerExit, 1500);
    }
    return;
  }
  if (!app.viewerMode || app.viewerMode.path !== path) return; // exited while fetching
  const banner = document.querySelector("#viewer-banner");
  if (banner) {
    const title = banner.querySelector(".viewer-title");
    if (title && v.name) {
      title.textContent = "";
      title.appendChild(svgIcon("eye"));
      title.appendChild(document.createTextNode(` Read-only — ${v.name}`));
    }
    bannerNote(`follows along every 4s · updated ${fmtTime(new Date(v.modified).toISOString())}`);
  }
  messagesEl.innerHTML = "";
  const msgs = v.messages ?? [];
  if (!msgs.length) {
    messagesEl.appendChild(el("div", "no-matches", "Empty session"));
  } else {
    for (const m of msgs) {
      if (m.role === "user" || m.role === "assistant") addMessage(m.role, m.content, m);
    }
    groupToolWall();
    if (scroll.atBottom) forceBottom();
  }
  emptyHint.classList.add("hidden");
}

function bannerNote(text) {
  const note = document.querySelector("#viewer-banner .viewer-note");
  if (note) note.textContent = text;
}
