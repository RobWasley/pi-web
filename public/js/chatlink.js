// Chat ↔ companion link. Two directions, both cosmetic to the chat itself:
//   chat → him   he looks up while you type, carries your message to the desk,
//                and his run state is reconciled with the server's on every
//                state load (a reload mid-run, a dropped connection)
//   him → chat   the status tag on his strip: what Pi is doing right now and
//                for how long (the companion hides the #busy-status line, so
//                this is its replacement), then "done" with a way to the reply
// The chat modules only dispatch window events (piweb-sent, piweb-stop,
// piweb-state); nothing in them waits on the companion.
import { $, el, input, fmtDuration } from "./dom.js";
import { app } from "./store.js";
import { scroll, forceBottom } from "./scroll.js";
import { companionActive, companionWork, petListen, petMail, petStopped, petSync } from "./pet.js";

let tag = null;
let run = null;    // { session, t0 } while busy; t0 null when we joined mid-run
let done = null;   // { text, until } after it settles

// mcp__server__tool → tool; plus the one argument that says what it's about
function describe(name, args) {
  const short = String(name || "tool").split("__").pop();
  let a = args;
  if (typeof a === "string") { try { a = JSON.parse(a); } catch { a = { command: a }; } }
  const hint = ["command", "path", "file_path", "pattern", "query", "url"].map((k) => a?.[k]).find((v) => typeof v === "string" && v);
  const line = (hint || "").trim().split("\n")[0];
  return line ? `${short}: ${line}` : short;
}

function activity() {
  const w = companionWork();
  if (app.compactionNote?.status === "compacting") return "tidying up the context";
  if (w?.tool) return describe(w.tool, w.args) + (w.count > 1 ? ` (+${w.count - 1})` : "");
  if (w?.writing) return app.live?.textEl ? "writing the reply" : "thinking";
  return "thinking";
}

function update() {
  if (!tag || app.viewerMode || !companionActive()) return;
  const session = app.state?.sessionId;
  if (app.isBusy) {
    if (!run || run.session !== session) run = { session, t0: null };
    if (app.runStart != null) run.t0 = app.runStart;
    done = null;
    const waiting = app.queuedPrompts.length;
    show("working", activity(),
      [run.t0 != null ? fmtDuration(performance.now() - run.t0) : "", waiting ? `${waiting} waiting` : ""].filter(Boolean).join(" · "),
      "Show this step in the chat");
    return;
  }
  if (run) {
    const { t0 } = run;
    if (run.session === session) {
      const how = companionWork()?.outcome || "done";
      done = { how, took: t0 != null ? ` in ${fmtDuration(performance.now() - t0)}` : "", until: Date.now() + 6000 };
    }
    run = null;
  }
  if (done) {
    // stays up until you're actually looking at the reply
    const unseen = !scroll.atBottom || document.hidden;
    if (unseen) done.until = Date.now() + 3000;
    if (Date.now() < done.until) {
      const text = { done: "✓ done", stopped: "■ stopped", failed: "✗ hit an error" }[done.how] + (done.how === "done" ? done.took : "");
      show(done.how, text, unseen ? "read it ↓" : "", "Jump to the latest message");
      return;
    }
    done = null;
  }
  tag.classList.remove("show");
  tag.tabIndex = -1;
}

function show(kind, text, extra, title) {
  const [t, x] = tag.children;
  if (t.textContent !== text) t.textContent = text;
  if (x.textContent !== extra) x.textContent = extra;
  tag.dataset.kind = kind;
  if (tag.title !== title) tag.title = title;
  tag.classList.add("show");
  tag.tabIndex = 0;
}

// The tag points at what it's talking about: open the running tool's block, or
// go to the newest text.
function jump() {
  const id = app.isBusy ? companionWork()?.id : null;
  const block = id && app.live?.toolEls?.[id]?.closest("details");
  if (!block) { forceBottom(); return; }
  block.open = true;
  block.scrollIntoView({ block: "center", behavior: "smooth" });
}

export function initChatLink() {
  const stage = $(".pet-stage");
  if (!stage) return;
  tag = el("button");
  tag.id = "pet-status";
  tag.type = "button";
  tag.append(el("span", "pet-status-text"), el("span", "pet-status-extra"));
  tag.onclick = jump;
  stage.appendChild(tag);
  input.addEventListener("input", () => { if (input.value) petListen(); });
  window.addEventListener("piweb-sent", (e) => petMail(e.detail));
  window.addEventListener("piweb-stop", petStopped);
  window.addEventListener("piweb-state", () => { petSync(Boolean(app.state?.busy), app.state?.sessionId); update(); });
  window.addEventListener("piweb-busy", update);   // so even the shortest run is noticed
  setInterval(update, 300);
}
