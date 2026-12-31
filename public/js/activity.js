// What the other sessions are up to. The server says which ones are running and
// which finished while you were elsewhere; the sidebar marks them, and a note
// (plus the usual run-finished notification) takes you to one that's done.
import { app } from "./store.js";
import { api } from "./api.js";
import { toast } from "./toast.js";
import { runFinishedNotify } from "./notify.js";
import { renderSidebar } from "./sidebar.js";
import { viewerExit } from "./viewer.js";
import { petPost } from "./pet.js";
import { fmtDuration } from "./dom.js";

// Every way into a session goes through here. If it's open on another device,
// ask, then take it over: a run in progress comes along with it.
export async function openSession(path, { force = false } = {}) {
  viewerExit();
  try {
    await api("/api/sessions/open", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, force }),
    });
  } catch (e) {
    if (e.body?.conflict === "holder" && !force) {
      if (confirm(`This session is open on another device${e.body.holder?.busy ? ", with a run in progress" : ""}.\n\nMove it here? ${e.body.holder?.busy ? "The run keeps going, and the" : "The"} other device gets a new session.`)) return openSession(path, { force: true });
      return;
    }
    toast(`Couldn't open that session: ${e.message}`, { kind: "error" });
  }
}

export function setActivity(activity) {
  if (!app.state || !activity) return;
  app.state.activity = activity;
  if (!app.viewerMode) renderSidebar();
}

export function backgroundDone(ev) {
  const name = ev.name.length > 60 ? ev.name.slice(0, 60) + "…" : ev.name;
  toast(ev.status === "error" ? `“${name}” hit an error` : `“${name}” finished${ev.ms > 1000 ? ` in ${fmtDuration(ev.ms)}` : ""}`,
    { kind: ev.status, action: "open", onAction: () => openSession(ev.path), ms: 20000 });
  if (app.notifyEnabled) runFinishedNotify(ev.name);
  petPost();
}
