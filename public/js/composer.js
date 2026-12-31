// Composer: textarea + send/steer/queue/stop buttons, @hint and slash-command
// pickers, prompt history, attachments (paperclip / paste / drag-drop), and
// the send → /api/prompt path.
import { $, el, withIcon, input, sendBtn, steerBtn, queueBtn, stopBtn } from "./dom.js";
import { app } from "./store.js";
import { api } from "./api.js";
import { scrollDown } from "./scroll.js";
import { updateSendArea, refreshBusyVerb } from "./busy.js";
import { addMessage, addErrorWithRetry, showNotice } from "./transcript.js";
import { runCompact } from "./stats.js";
import { setModelByName, setThinkingByName } from "./chips.js";
import { viewerExit } from "./viewer.js";
import { gameMessageSent } from "./game.js";
import { sndSend, sndError } from "./sound.js";
import { resync } from "./apply.js";

export function autoresize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 200) + "px";
}

// Touch keyboards have no Shift key: Enter always makes a newline there and
// sending happens via the send button. Require BOTH coarse-pointer and no-hover
// so touch-enabled laptops / headless browsers (pointer:fine, hover:none) keep
// Enter-to-send; only true phones/tablets match both.
const COARSE = matchMedia("(hover: none)").matches && matchMedia("(pointer: coarse)").matches;

// Prompt history recall: ↑/↓ on an empty composer walks recent sends.
const PROMPT_HISTORY_KEY = "piweb-prompt-history";
let promptHistory = [];
try { promptHistory = JSON.parse(localStorage.getItem(PROMPT_HISTORY_KEY) || "[]"); } catch {}
let histIdx = -1;
function pushPromptHistory(text) {
  if (!text || promptHistory[promptHistory.length - 1] === text) return;
  promptHistory.push(text);
  if (promptHistory.length > 30) promptHistory = promptHistory.slice(-30);
  try { localStorage.setItem(PROMPT_HISTORY_KEY, JSON.stringify(promptHistory)); } catch {}
}

// ---------- @hint autocomplete ----------
// @docs/@web are aliases for MCP servers; any server in mcp.json also works
// under its raw name. Resolution lives server-side (the hint extension in
// server.mjs injects the source-priority steer via before_agent_start); this
// is just the picker.
let hintTokens = [];
const hintMenu = $("#hint-menu");
let hintIdx = 0;
let hintMatches = [];
let slashMatches = [];   // slash-command picker shares the hint menu

function hintPartialAtCaret() {
  const before = input.value.slice(0, input.selectionStart ?? input.value.length);
  const m = before.match(/(^|\s)@([A-Za-z0-9_-]*)$/);
  return m ? m[2].toLowerCase() : null; // null = no token being typed
}
function renderHintItems() {
  hintMenu.innerHTML = "";
  hintMatches.forEach((t, i) => {
    const item = el("div", "hint-item" + (i === hintIdx ? " active" : ""));
    item.appendChild(el("span", "hint-token" + (t.raw ? " raw" : ""), "@" + t.token));
    item.appendChild(el("span", "hint-desc", t.desc));
    // mousedown (not click) so the textarea keeps focus
    item.onmousedown = (ev) => { ev.preventDefault(); hintIdx = i; pickHint(); };
    hintMenu.appendChild(item);
  });
}
function renderSlashItems() {
  hintMenu.innerHTML = "";
  slashMatches.forEach((c, i) => {
    const item = el("div", "hint-item" + (i === hintIdx ? " active" : ""));
    item.appendChild(el("span", "hint-token", c.cmd));
    item.appendChild(el("span", "hint-desc", c.desc));
    item.onmousedown = (ev) => { ev.preventDefault(); hintIdx = i; pickHint(); };
    hintMenu.appendChild(item);
  });
}
function updateHintMenu() {
  // The slash-command picker takes priority while the whole value is "/word"
  const sp = /^\/[A-Za-z]*$/.test(input.value) ? input.value.slice(1).toLowerCase() : null;
  if (sp !== null) {
    slashMatches = COMMANDS.filter((c) => c.cmd.slice(1).startsWith(sp));
    if (slashMatches.length) {
      hintIdx = Math.min(hintIdx, slashMatches.length - 1);
      renderSlashItems();
      hintMenu.classList.remove("hidden");
      return;
    }
    hideHintMenu();
    return;
  }
  const partial = hintPartialAtCaret();
  if (partial === null || !hintTokens.length) { hideHintMenu(); return; }
  hintMatches = hintTokens.filter((t) => t.token.startsWith(partial));
  if (!hintMatches.length) { hideHintMenu(); return; }
  hintIdx = Math.min(hintIdx, hintMatches.length - 1);
  renderHintItems();
  hintMenu.classList.remove("hidden");
}
export function hideHintMenu() { hintMenu.classList.add("hidden"); hintMatches = []; slashMatches = []; hintIdx = 0; }
function pickHint() {
  if (slashMatches.length) {
    const c = slashMatches[hintIdx];
    if (!c) { hideHintMenu(); return; }
    input.value = c.cmd + " ";
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    hideHintMenu();
    autoresize();
    return;
  }
  const t = hintMatches[hintIdx];
  if (!t) { hideHintMenu(); return; }
  const pos = input.selectionStart ?? input.value.length;
  const stripped = input.value.slice(0, pos).replace(/@[A-Za-z0-9_-]*$/, "");
  input.value = stripped + "@" + t.token + " " + input.value.slice(pos);
  const caret = stripped.length + t.token.length + 2;
  input.focus();
  input.setSelectionRange(caret, caret);
  hideHintMenu();
  autoresize();
}

// ---------- slash commands ----------
// Everything here runs against existing endpoints — no new server surface.
const COMMANDS = [
  { cmd: "/new", desc: "Start a new session" },
  { cmd: "/compact", desc: "Summarise older context now" },
  { cmd: "/model", desc: "Switch model — /model <name>, or bare to open the picker" },
  { cmd: "/thinking", desc: "Set thinking level — /thinking off|minimal|low|medium|high|xhigh|max" },
  { cmd: "/help", desc: "List these commands" },
];

function runCommand(cmd, arg) {
  switch (cmd) {
    case "/new":
      viewerExit();
      api("/api/sessions/new", { method: "POST" }).catch((e) => showNotice(`New session failed: ${e.message}`));
      break;
    case "/compact":
      if (app.isBusy) { showNotice("Pi is busy — /compact waits for the run to finish"); break; }
      runCompact();
      break;
    case "/model":
      if (arg) setModelByName(arg); else $("#model-chip").click();
      break;
    case "/thinking":
      if (arg) setThinkingByName(arg); else $("#thinking-chip").click();
      break;
    case "/help":
      showNotice(COMMANDS.map((c) => `${c.cmd} — ${c.desc}`).join("\n"));
      break;
  }
}

// ---------- sending ----------
// Shared by send() and the retry button. Caveat: if the failed run already
// recorded the user message server-side, a retry can leave a duplicate in the
// transcript; the next full state render reflects whatever really landed.
export async function doPrompt(text, images, mode = "steer") {
  app.lastPrompt = { text, images: images.map((a) => ({ mimeType: a.mimeType, dataBase64: a.dataBase64 })) };
  // Queue mirroring uses the LOCAL busy flag, not the server's response flag:
  // the response can arrive after the queued run's agent_start via SSE (fast
  // local models finish in ~2s), and a chip pushed after its own pop never
  // drains. The mirror is synced on the same SSE stream, so ordering holds —
  // hence the chip is pushed synchronously, BEFORE the await.
  const willQueue = app.isBusy;
  window.dispatchEvent(new CustomEvent("piweb-sent", { detail: willQueue ? mode : "send" }));
  if (willQueue) { app.queuedPrompts.push({ text, mode }); renderQueue(); }
  try {
    await api("/api/prompt", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, images, mode, sessionId: app.state?.sessionId }),
    });
  } catch (e) {
    if (willQueue) { app.queuedPrompts.shift(); renderQueue(); } // never queued; drop the chip
    if (e.body?.conflict === "stale") {
      await resync();
      addErrorWithRetry("Not sent: a different chat was open by then. This is the one open now; retry to send it here.");
    } else addErrorWithRetry(e.message);
    sndError();
  }
}

export async function send(mode = "steer") {
  hideHintMenu();
  const text = input.value.trim();
  if (!text && !app.pendingAttachments.length) return;
  // Slash commands run locally instead of being sent to the model; unknown
  // "/..." text falls through and sends as an ordinary message.
  if (text.startsWith("/") && !app.pendingAttachments.length) {
    const [cmd, ...rest] = text.split(/\s+/);
    if (COMMANDS.some((c) => c.cmd === cmd.toLowerCase())) {
      input.value = "";
      autoresize();
      updateSendArea();
      runCommand(cmd.toLowerCase(), rest.join(" "));
      return;
    }
  }
  pushPromptHistory(text);
  histIdx = -1;
  let full = text;
  if (app.pendingAttachments.length) {
    const lines = app.pendingAttachments.map((a) => `- ${a.path}`).join("\n");
    full += (full ? "\n\n" : "") + `Attached files (read them with your tools):\n${lines}`;
  }
  const images = app.pendingAttachments.filter((a) => a.mimeType?.startsWith("image/"));
  const userBlocks = [{ type: "text", text: full }];
  for (const a of images) userBlocks.push({ type: "image", mimeType: a.mimeType, data: a.dataBase64 });
  input.value = "";
  autoresize();
  addMessage("user", userBlocks, { ts: new Date().toISOString() });
  scrollDown(true);
  app.pendingAttachments = [];
  renderAttachments();
  updateSendArea();
  gameMessageSent(text);
  sndSend();
  await doPrompt(full, images, mode);
}

// Queued follow-ups: messages sent while a run is in flight sit in the SDK's
// follow-up queue, invisible until delivered. This is a client-side mirror —
// the authoritative version arrives via the SDK's queue_update event.
export function renderQueue() {
  const wrap = $("#queue-wrap");
  wrap.innerHTML = "";
  wrap.classList.toggle("hidden", !app.queuedPrompts.length);
  for (const q of app.queuedPrompts) {
    const chip = el("span", "chip queued");
    chip.title = q.mode === "steer" ? "Steering — joins the current run at the next turn boundary" : "Queued — delivered when the run finishes";
    withIcon(chip, q.mode === "steer" ? "steer" : "queue", q.text.length > 60 ? q.text.slice(0, 60) + "…" : q.text);
    wrap.appendChild(chip);
  }
  refreshBusyVerb();
}

// ---------- attachments ----------
function renderAttachments() {
  const wrap = $("#attachments");
  wrap.innerHTML = "";
  wrap.classList.toggle("hidden", !app.pendingAttachments.length);
  app.pendingAttachments.forEach((a, i) => {
    const chip = el("span", "chip");
    withIcon(chip, "file", `${a.name} (${Math.round(a.size / 1024)}KB)`);
    const x = el("button", null, "×");
    x.onclick = () => { app.pendingAttachments.splice(i, 1); renderAttachments(); };
    chip.appendChild(x);
    wrap.appendChild(chip);
  });
  updateSendArea();
}

// Shared by the paperclip, clipboard paste, and drag & drop
async function handleFiles(fileList) {
  for (const file of fileList) {
    if (file.size > 50 * 1024 * 1024) { alert(`${file.name} is over 50MB`); continue; }
    const dataBase64 = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result.split(",")[1]);
      r.onerror = rej;
      r.readAsDataURL(file);
    });
    try {
      const up = await api("/api/upload", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: file.name, mimeType: file.type, dataBase64 }),
      });
      app.pendingAttachments.push({ name: file.name, path: up.path, mimeType: up.mimeType, size: up.size, dataBase64 });
    } catch (err) { alert(`Upload failed: ${err.message}`); }
  }
  renderAttachments();
}

// ---------- wiring ----------
export function initComposer() {
  input.addEventListener("input", () => { autoresize(); updateSendArea(); hintIdx = 0; updateHintMenu(); });

  input.addEventListener("keydown", (e) => {
    const menuOpen = !hintMenu.classList.contains("hidden");
    if (menuOpen) {
      const n = slashMatches.length || hintMatches.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        hintIdx = (hintIdx + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
        if (slashMatches.length) renderSlashItems(); else renderHintItems();
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); pickHint(); return; }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); hideHintMenu(); return; }
    }
    if (e.key === "Enter" && !e.shiftKey && !COARSE) { e.preventDefault(); send(); return; }
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !input.value && promptHistory.length) {
      e.preventDefault();
      if (e.key === "ArrowUp") histIdx = histIdx <= 0 ? 0 : histIdx - 1;
      else histIdx = histIdx <= 0 ? -1 : histIdx + 1;
      input.value = histIdx === -1 ? "" : promptHistory[histIdx];
      autoresize();
    }
  });

  if (COARSE) {
    const note = $("#composer-note");
    note.textContent = "";
    note.appendChild(document.createTextNode("Send with the send button · "));
    note.appendChild(el("code", null, "@"));
    note.appendChild(document.createTextNode(" prioritises a source · "));
    note.appendChild(el("code", null, "/"));
    note.appendChild(document.createTextNode(" for commands"));
  }

  sendBtn.onclick = () => send();
  steerBtn.onclick = () => send("steer");
  queueBtn.onclick = () => send("queue");
  stopBtn.onclick = () => {
    window.dispatchEvent(new CustomEvent("piweb-stop"));
    api("/api/stop", { method: "POST" });
  };

  $("#attach-btn").onclick = () => $("#file-input").click();
  $("#file-input").onchange = (e) => {
    handleFiles([...e.target.files]);
    e.target.value = "";
  };

  // Paste (e.g. a screenshot) goes straight into the composer
  document.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length) return;
    e.preventDefault();
    handleFiles(files);
  });

  // Drag & drop anywhere on the page
  for (const evt of ["dragenter", "dragover"]) {
    window.addEventListener(evt, (e) => { e.preventDefault(); document.body.classList.add("dragover"); });
  }
  window.addEventListener("dragleave", (e) => {
    if (e.relatedTarget) return; // still inside the window
    document.body.classList.remove("dragover");
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    document.body.classList.remove("dragover");
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) handleFiles(files);
  });

  // Clicking anywhere else closes the hint menu
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#hint-menu")) hideHintMenu();
  });

  api("/api/hints").then((r) => { hintTokens = r.tokens; }).catch(() => {});

  updateSendArea();
}
