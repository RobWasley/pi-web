// SSE event stream: live streaming render (text/thinking deltas, tool
// execution), queue + compaction events, and the session-switch broadcasts.
import { $, el, withIcon, scheduleRender, messagesEl, emptyHint } from "./dom.js";
import { app, viewSettings } from "./store.js";
import { api, clientId } from "./api.js";
import { renderMarkdown } from "./markdown.js";
import { sndError } from "./sound.js";
import { setBusy } from "./busy.js";
import { addMessage, addErrorWithRetry, addBlockExpand, renderCompactionNote, groupToolWall, applyTailScroll, syncUserEntryIds } from "./transcript.js";
import { fmtTokens } from "./dom.js";
import { fetchStats } from "./stats.js";
import { renderQueue } from "./composer.js";
import { runFinishedNotify } from "./notify.js";
import { scrollDown } from "./scroll.js";
import { applyState, resync } from "./apply.js";
import { todoEvent, hideTodosOnSettle } from "./todos.js";
import { gameTurnSettled, gameToolDone } from "./game.js";
import { petEvent } from "./pet.js";
import { setActivity, backgroundDone } from "./activity.js";
import { toast } from "./toast.js";
import { currentTitle } from "./chips.js";
import { renderSidebar } from "./sidebar.js";

function startLiveAssistant() {
  app.live = {
    msgEl: el("div", "msg assistant live"),
    textEl: null,
    thinkingEl: null,
    toolEls: {},
  };
  messagesEl.appendChild(app.live.msgEl);
  emptyHint.classList.add("hidden");
  scrollDown();
}

function ensureTextEl() {
  if (!app.live.textEl) {
    app.live.textEl = el("div", "markdown");
    app.live.msgEl.appendChild(app.live.textEl);
  }
  return app.live.textEl;
}

// Opened a session mid-reply: draw what's been written so far, then the live
// events carry on from there.
export function resumeLive(partial) {
  if (!partial) return;
  startLiveAssistant();
  const text = (partial.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("");
  if (!text) return;
  const t = ensureTextEl();
  t.dataset.buf = text;
  renderMarkdown(t, text);
}

const toolBody = (id) => app.live?.toolEls?.[id] ?? messagesEl.querySelector(`[data-call="${CSS.escape(id)}"]`);

// With tail on, pin every open block's scroll container to its newest output
// (see applyTailScroll); d0Open = the block's details element is open
function d0Open(body) {
  const d = body.closest("details");
  return !!d && d.open;
}

export function handleEvent(ev) {   // exported for the regression suite
  if (app.viewerMode) return; // live events belong to the real session, not the viewer
  if (!ev || !ev.type) return;
  petEvent(ev); // the pet watches every event, whatever this switch does with it
  switch (ev.type) {
    case "agent_start":
      setBusy(true);
      app.runStart = performance.now();
      app.lastTTFT = null;
      break;
    case "agent_settled": {
      const dur = app.runStart != null ? performance.now() - app.runStart : 0;
      setBusy(false);
      app.live = null;
      app.runStart = null;
      // The SDK delivers queued follow-ups INSIDE one start→settled window
      // (verified via event probe 2026-12-09: one agent_start covers q1+q2),
      // and settled means "no queued continuations" — so the mirror is empty now
      app.queuedPrompts = [];
      renderQueue();
      fetchStats(); // context usage + compaction count change after a run
      hideTodosOnSettle(); // dismiss the stale todos widget once the run ends
      gameTurnSettled(); // gamification: +XP for a settled turn
      syncUserEntryIds(); // give the just-sent user bubble its edit button
      if (app.notifyEnabled && dur > 3000) runFinishedNotify();
      break;
    }
    case "message_start":
      if (ev.message?.role === "assistant") startLiveAssistant();
      break;
    case "message_update": {
      const ae = ev.assistantMessageEvent;
      if (!ae) break;
      if (!app.live) startLiveAssistant();
      if (ae.type === "text_delta") {
        if (app.runStart != null && app.lastTTFT == null) app.lastTTFT = performance.now() - app.runStart;
        const t = ensureTextEl();
        t.dataset.buf = (t.dataset.buf || "") + ae.delta;
        scheduleRender(() => renderMarkdown(t, t.dataset.buf));
        scrollDown();
      } else if (ae.type === "thinking_delta") {
        if (!app.live.thinkingEl) {
          app.live.thinkingEl = el("details", "block thinking");
          if (viewSettings.expandThink) app.live.thinkingEl.open = true;
          const ts = el("summary");
          withIcon(ts, "bulb", "Thinking");
          const tok = el("span", "think-tok");
          tok.title = "Estimated tokens in this thinking block (~4 chars/token)";
          ts.appendChild(tok);
          app.live.thinkingEl.appendChild(ts);
          addBlockExpand(app.live.thinkingEl);
          app.live.thinkingEl.appendChild(el("div", "body"));
          app.live.msgEl.prepend(app.live.thinkingEl);
          app.live.thinkingChars = 0;
        }
        app.live.thinkingChars += ae.delta.length;
        app.live.thinkingEl.querySelector(".think-tok").textContent = `~${fmtTokens(Math.ceil(app.live.thinkingChars / 4))} tok`;
        app.live.thinkingEl.querySelector(".body").textContent += ae.delta;
        if (viewSettings.tail && app.live.thinkingEl.open) {
          const b = app.live.thinkingEl.querySelector(".body");
          b.scrollTop = b.scrollHeight;
        }
        scrollDown();
      }
      break;
    }
    case "message_end":
      // Authoritative render replaces any live approximation
      if (ev.message?.role === "assistant" && app.live) {
        const meta = { usage: ev.message.usage, durationMs: ev.message.durationMs ?? null };
        if (app.lastTTFT != null) { meta.ttft = app.lastTTFT; app.lastTTFT = null; } // TTFT belongs to the run's first reply
        const wrap = addMessage("assistant", ev.message.content, meta);
        app.live.msgEl.replaceWith(wrap);
        groupToolWall();
        applyTailScroll();
        app.live = null;
      }
      break;
    case "tool_execution_start": {
      if (!app.live) startLiveAssistant();
      const d = el("details", "block tool");
      if (viewSettings.expandTools) d.open = true;
      const ts = el("summary");
      withIcon(ts, "wrench", ev.toolName);
      d.appendChild(ts);
      addBlockExpand(d);
      const body = el("div", "body");
      const args = typeof ev.args === "string" ? ev.args : JSON.stringify(ev.args ?? {}, null, 2);
      body.appendChild(el("div", "details-args running", args.length > 1500 ? args.slice(0, 1500) + "…" : args));
      body.appendChild(el("div", "result running", "running"));
      d.appendChild(body);
      app.live.msgEl.appendChild(d);
      app.live.toolEls[ev.toolCallId] = body;
      scrollDown();
      break;
    }
    case "tool_execution_update": {
      const body = toolBody(ev.toolCallId);
      if (!body) break;
      const r = body.querySelector(".result");
      if (r && ev.partialResult !== undefined) {
        const text = typeof ev.partialResult === "string" ? ev.partialResult
          : (ev.partialResult?.output ?? JSON.stringify(ev.partialResult));
        r.textContent = String(text).slice(-2000);
        if (viewSettings.tail && d0Open(body)) body.scrollTop = body.scrollHeight;
        scrollDown();
      }
      break;
    }
    case "tool_execution_end": {
      todoEvent(ev); // todo tool also feeds the sticky widget above the composer
      gameToolDone(); // gamification: +XP per completed tool call
      const body = toolBody(ev.toolCallId);
      if (!body) break;
      body.querySelectorAll(".running").forEach((n) => n.classList.remove("running"));
      const r = body.querySelector(".result");
      if (r) {
        const text = typeof ev.result === "string" ? ev.result
          : (ev.result?.output ?? JSON.stringify(ev.result, null, 2) ?? "");
        r.textContent = (ev.isError ? "ERROR: " : "") + String(text).slice(0, 4000);
        if (ev.isError) body.closest("details").classList.add("is-error");
        if (viewSettings.tail && d0Open(body)) body.scrollTop = body.scrollHeight;
      }
      scrollDown();
      break;
    }
    case "queue_update":
      // Authoritative queue state from the SDK (fired on enqueue AND delivery):
      // replaces the optimistic mirror wholesale. Steering messages are pending
      // injection at the next turn boundary; followUps wait for the run to end.
      app.queuedPrompts = [
        ...(ev.steering ?? []).map((t) => ({ text: t, mode: "steer" })),
        ...(ev.followUp ?? []).map((t) => ({ text: t, mode: "queue" })),
      ];
      renderQueue();
      break;
    case "compaction_start":
      app.compactionNote = { status: "compacting" };
      renderCompactionNote();
      scrollDown();
      break;
    case "compaction_end":
      if (ev.aborted) { app.compactionNote = null; renderCompactionNote(); }
      else {
        const r = ev.result ?? {};
        app.compactionNote = { status: "compacted", before: r.tokensBefore ?? null, after: r.estimatedTokensAfter ?? null };
        renderCompactionNote();
        fetchStats(); // context usage dropped — refresh the bar
      }
      break;
    case "error":
      addErrorWithRetry(ev.message || "error");
      sndError();
      break;
  }
}

// ---------- SSE ----------
// Tells the server this page is awake, so a sleeping device doesn't keep a
// session to itself. If the server had let go of us, catch up.
async function ping() {
  try {
    const r = await api("/api/ping", { method: "POST" });
    if (!r.ok || r.sessionId !== app.state?.sessionId) resync();
  } catch { /* offline */ }
}

export function connectSSE() {
  setInterval(ping, 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) ping(); });
  const es = new EventSource(`/api/events?cid=${encodeURIComponent(clientId)}`);
  let opened = false;
  es.onopen = () => {
    if (!opened) { opened = true; return; }
    // Reconnected after a drop or server restart: resync so the tab isn't stale
    resync();
  };
  es.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === "event") handleEvent(msg.event);
    else if (msg.type === "activity") setActivity(msg.activity);
    else if (msg.type === "background") backgroundDone(msg);
    else if (msg.type === "sessions" && app.state) {
      app.state.sessions = msg.sessions;
      app.state.sessionName = msg.sessionName;
      if (!app.viewerMode) { renderSidebar(); $("#session-title").textContent = currentTitle(); }
    }
    else if (msg.type === "switched") {
      if (msg.state?.sessionId !== app.state?.sessionId) app.compactionNote = null; // real session switch
      app.live = null;
      app.queuedPrompts = []; // the new session's queue is unknown; drop the local mirror
      renderQueue();
      applyState(msg.state);
      if (msg.notice) toast(msg.notice, { ms: 15000 });
      // Edit & resend: server branches the tree, then carries the new user text
      if (msg.branchUser) {
        addMessage("user", [{ type: "text", text: msg.branchUser }], { ts: new Date().toISOString() });
        scrollDown(true);
      }
    }
    else if (msg.type === "error") handleEvent({ type: "error", message: msg.message });
  };
  es.onerror = () => { /* EventSource auto-reconnects (retry: 2000) */ };
}
