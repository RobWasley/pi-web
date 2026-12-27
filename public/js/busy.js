// Busy state: the topbar dot, the whimsical working-status verb, the elapsed
// tick, and the send-area button visibility (send vs stop/steer/queue).
import { $, input, sendBtn, stopBtn, steerBtn, queueBtn } from "./dom.js";
import { app } from "./store.js";

// Working status verb: a bread-and-toast pun gerund — the pet is a loaf, so the
// app muses in bakery terms (same pool feeds the bread's thought bubble). Most
// double as working metaphors: kneading ≈ "needin'", proofing ≈ proving, rising
// ≈ rising to the occasion, loafing ≈ loafing around. Rotates every few seconds,
// never twice in a row.
export const BUSY_VERBS = ["Kneading", "Proofing", "Rising", "Toasting", "Whisking",
  "Fermenting", "Glazing", "Scoring", "Buttering", "Loafing", "Baking", "Crumbling"];
let busyVerbTimer = null;
let busyTickTimer = null;
let lastBusyVerb = -1;

// Elapsed run time next to the verb; app.runStart is null when we reconnected
// mid-run, in which case we simply show nothing rather than a wrong number.
function updateBusyElapsed() {
  const e = $("#busy-elapsed");
  e.textContent = app.runStart != null ? `· ${Math.round((performance.now() - app.runStart) / 1000)}s` : "";
}

function rotateBusyVerb() {
  let i;
  do { i = Math.floor(Math.random() * BUSY_VERBS.length); } while (i === lastBusyVerb);
  lastBusyVerb = i;
  const v = $("#busy-verb");
  v.textContent = BUSY_VERBS[i];
  v.classList.remove("verb-in"); void v.offsetWidth; v.classList.add("verb-in");
}

function setBusyStatus(b) {
  const st = $("#busy-status");
  clearInterval(busyVerbTimer); busyVerbTimer = null;
  clearInterval(busyTickTimer); busyTickTimer = null;
  st.classList.toggle("hidden", !b);
  if (b) refreshBusyVerb();
  else $("#busy-elapsed").textContent = "";
}

// Whimsy verb + elapsed tick, except while a steer is pending: then the line
// says "Steering" plainly — that's the informative state, whimsy resumes after.
export function refreshBusyVerb() {
  if (!app.isBusy) return;
  clearInterval(busyVerbTimer); busyVerbTimer = null;
  clearInterval(busyTickTimer); busyTickTimer = null;
  if (app.queuedPrompts.some((q) => q.mode === "steer")) {
    $("#busy-verb").textContent = "Steering";
    $("#busy-elapsed").textContent = "";
    return;
  }
  rotateBusyVerb();
  busyVerbTimer = setInterval(rotateBusyVerb, 2800);
  updateBusyElapsed();
  busyTickTimer = setInterval(updateBusyElapsed, 1000);
}

export function setBusy(b) {
  app.isBusy = b;
  $("#busy-dot").classList.toggle("hidden", !b);
  setBusyStatus(b);
  updateSendArea();
}

// Send-area buttons. Idle: just Send. Busy: Stop always, plus Steer/Queue once
// there's something to send (typed text or an attachment). Enter steers.
export function updateSendArea() {
  const hasContent = !!(input.value.trim() || app.pendingAttachments.length);
  sendBtn.classList.toggle("hidden", app.isBusy);
  stopBtn.classList.toggle("hidden", !app.isBusy);
  steerBtn.classList.toggle("hidden", !app.isBusy || !hasContent);
  queueBtn.classList.toggle("hidden", !app.isBusy || !hasContent);
}
