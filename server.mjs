// Pi Web — LAN-only ChatGPT-style front end for Pi (pi-coding-agent SDK, in-process)
// Deliberately boring: Express 5, no build step. live.mjs = open sessions, guard.mjs = who may call.
import express from "express";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync, statSync, readdirSync } from "node:fs";
import { join, basename, dirname, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { getCfg, saveCfg, sanitizeForApi, writeTelegramSidecar, setSdkDir, mcpSelection, CONFIG_PATH } from "./config.mjs";
import { guard, hostAllowed } from "./guard.mjs";
import { LiveSession, allLive, liveFor, inTurn, claimChildren } from "./live.mjs";
import { getTelemetry } from "./telemetry.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKSPACE = process.env.WORKSPACE || homedir();
const PORT = Number(process.env.PORT || 8091);
const UPLOAD_DIR = join(WORKSPACE, ".uploads");
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

// Agent dir honours PI_CODING_AGENT_DIR like the rest of pi
const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
const RESULT_TRUNCATE = 4000;

// Resolve the SDK from the current managed pi install (survives upgrades)
const require = createRequire(import.meta.url);
let version;
let sdk;
let sdkPkgDir;
try {
  version = readFileSync(join(AGENT_DIR, "install", "current-version"), "utf8").trim();
  sdkPkgDir = join(AGENT_DIR, "install", "releases", version, "node_modules", "@earendil-works", "pi-coding-agent");
  sdk = require(sdkPkgDir);
} catch (e) {
  console.error(`pi-web: could not load the pi SDK from ${AGENT_DIR}/install (${e.message})`);
  console.error("pi-web needs a working pi install on this machine (pi CLI, authenticated, at least one model configured).");
  process.exit(1);
}
const { createAgentSession, SessionManager, parseSessionEntries, buildSessionProjection } = sdk;

// Settings: one YAML file (~/.pi/agent/piweb.yaml), editable from the settings
// page. yaml ships in the SDK's node_modules — no new dependency for pi-web.
setSdkDir(sdkPkgDir);

// MCP server filtering (settings page): loadMcpConfig isn't root-exported, but
// a deep file import works. Fallback: no filtering if the import fails.
let loadMcpConfigFn = null;
try {
  ({ loadMcpConfig: loadMcpConfigFn } = await import(pathToFileURL(join(sdkPkgDir, "dist", "extensions", "mcp", "config.js")).href));
} catch { /* filtering disabled */ }

// MCP + codemode for SDK sessions: the CLI loads these as built-in extensions, SDK sessions opt in.
// createMcpExtension reads ~/.pi/agent/mcp.json like the CLI does; bindExtensions emits
// session_start, which connects the servers (crw, ha_mcp, docsearch) in the background.
// The settings page can restrict which servers web sessions load (mcp.servers);
// the bridge session loads neither MCP nor codemode — it gets the Telegram
// extension instead (additionalExtensionPaths; the SDK's loader handles the TS
// file and its @sinclair/typebox / @mariozechner/* virtual modules).
function makeMcpExtension() {
  const selected = mcpSelection(getCfg());                 // null = every server
  if (!selected) return sdk.createMcpExtension();
  if (!loadMcpConfigFn) { console.warn("pi-web: can't filter MCP servers with this pi version; loading none"); return null; }
  const allowed = new Set(selected);
  return sdk.createMcpExtension({
    loadConfig: (ctx) => {
      const loaded = loadMcpConfigFn({ agentDir: sdk.getAgentDir(), cwd: ctx.cwd, projectTrusted: true });
      return { ...loaded, servers: loaded.servers.filter((s) => allowed.has(s.name)) };
    },
  });
}

async function makeSession(sessionManager, opts = {}) {
  const cfg = getCfg();
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd: WORKSPACE,
    agentDir: sdk.getAgentDir(),
    ...(opts.bridge
      ? { additionalExtensionPaths: [join(__dirname, "telegram", "extension.ts")] }
      : {
          extensionFactories: [
            sdk.createCodemodeExtension({ mode: "on" }),
            makeMcpExtension(),
            createHintExtension(),
          ].filter(Boolean),
        }),
  });
  await resourceLoader.reload();
  const { session: s } = await createAgentSession({ resourceLoader, sessionManager, cwd: WORKSPACE });
  if (!opts.bridge && !s.sessionManager.getEntries().some((x) => x.type === "message" && x.message?.role === "user")) {
    // Settings-page defaults, for new sessions only: one with a conversation in it
    // keeps the model it was using (setting it would also write to the file)
    const modelSpec = String(cfg.defaults.model ?? "").trim();
    if (modelSpec && s.modelRuntime) {
      const slash = modelSpec.indexOf("/");
      const model = slash > 0
        ? s.modelRuntime.getModel(modelSpec.slice(0, slash), modelSpec.slice(slash + 1))
        : undefined;
      if (model) await s.setModel(model);
      else console.warn(`pi-web: defaults.model "${modelSpec}" not found — ignoring`);
    }
    const level = String(cfg.defaults.thinkingLevel ?? "").trim();
    if (level) s.setThinkingLevel(level);
  }
  if (opts.bridge) {
    // Host-side command-context actions. Without these the SDK defaults
    // ctx.newSession/switchSession/fork/navigateTree/reload/waitForIdle to
    // silent no-ops — Telegram /new and /resume (which dispatch wrapper
    // commands that call them) did nothing. Mirrors what the TUI's
    // runtimeHost binds (interactive-mode.js commandContextActions).
    await s.bindExtensions({
      commandContextActions: {
        waitForIdle: () => s.waitForIdle(),
        newSession: async () => bridgeSwap(() => SessionManager.create(WORKSPACE, TELEGRAM_SESSION_DIR)),
        switchSession: async (path) => bridgeSwap(() => SessionManager.open(path, TELEGRAM_SESSION_DIR)),
        fork: async () => ({ cancelled: true }),
        navigateTree: async () => ({ cancelled: true }),
        reload: async () => {},
      },
    });
  } else {
    await s.bindExtensions({});
  }
  return s;
}

// ---- @hint tokens (source-priority mentions) ----
// Aliases come from the settings page (piweb.yaml hints.aliases); any server
// configured in mcp.json also works under its raw name, so a growing MCP stack
// needs no code change here.
const HINT_DESCRIPTIONS = {
  docsearch: "hardware/appliance manuals, datasheets, service guides",
  crw: "live web search, page reading, scraping",
  "ha-mcp": "Home Assistant devices, entities, energy",
};
function hintAliases() {
  const a = getCfg().hints.aliases;
  return a && Object.keys(a).length ? a : { docs: "docsearch", web: "crw" };
}
function mcpServerNames() {
  try { return Object.keys(JSON.parse(readFileSync(join(AGENT_DIR, "mcp.json"), "utf8")).mcpServers ?? {}); }
  catch { return []; }
}
function resolveHintToken(tok) {
  const t = String(tok).toLowerCase();
  const servers = mcpServerNames();
  const aliases = hintAliases();
  const target = aliases[t] ?? (servers.includes(t) ? t : null);
  return target && servers.includes(target) ? target : null;
}
function hintTokens() {
  const servers = mcpServerNames();
  const out = [];
  for (const [alias, target] of Object.entries(hintAliases()))
    if (servers.includes(target))
      out.push({ token: alias, server: target, desc: HINT_DESCRIPTIONS[target] ?? "MCP server tools" });
  for (const s of servers)
    out.push({ token: s, server: s, desc: HINT_DESCRIPTIONS[s] ?? "MCP server tools", raw: true });
  return out;
}

// before_agent_start: when the prompt carries @docs/@web/@ha (or a raw server
// name), append a source-priority instruction for this run only. The user's
// message is left untouched in the transcript — the steer lives in the system
// prompt, where the model actually obeys it. Soft steer, not a tool gate.
function createHintExtension() {
  return (pi) => {
    pi.on("before_agent_start", (event) => {
      if (typeof event.prompt !== "string") return;
      const found = [];
      for (const m of event.prompt.matchAll(/(^|\s)@([A-Za-z0-9_-]+)/g)) {
        const server = resolveHintToken(m[2]);
        if (server && !found.includes(server)) found.push(server);
      }
      if (!found.length) return;
      console.log(`pi-web: @hint -> ${found.join(", ")}`);
      const lines = found.map((s) => {
        const alias = Object.entries(hintAliases()).find(([, target]) => target === s)?.[0];
        return `- @${alias ?? s} maps to the **${s}** MCP server (${HINT_DESCRIPTIONS[s] ?? "MCP server tools"}). Treat its tools as the primary source for this request.`;
      });
      return {
        systemPrompt: event.systemPrompt +
          "\n\n## Source-priority hint (user @-mention)\n" + lines.join("\n") +
          "\nSearch the source rather than judging it by inventory or filenames alone — " +
          "filenames are model numbers, not topics, so a keyword missing from a filename says " +
          "nothing about the content. If a first search finds nothing, try different terms " +
          "(synonyms, model numbers, broader concepts) before falling back to general knowledge " +
          "or another source. Other tools remain available — use judgement if the request " +
          "genuinely needs a different source.",
      };
    });
  };
}

const SESSIONS_ROOT = join(AGENT_DIR, "sessions");

// Open-session ledger: which session files interactive (non-bridge) clients
// currently hold. The Telegram bridge's /resume reads it and refuses to switch
// onto a session a web tab has open — the two-writers-on-one-JSONL hazard,
// closed from the other direction (the open endpoint already refuses the
// bridge's live path).
const OPEN_LEDGER_PATH = join(AGENT_DIR, "piweb-open.json");
function writeOpenLedger() {
  const out = {};
  for (const l of allLive()) if (l.path && !l.client?.bridge) out[l.path] = l.owner;
  try { writeFileSync(OPEN_LEDGER_PATH, JSON.stringify(out, null, 2)); } catch { /* best effort */ }
}

// The session each browser last had open, so it gets the same one back after an
// idle spell or a restart instead of whichever happens to be newest.
const LAST_PATH = join(AGENT_DIR, "piweb-last.json");
let lastOpen = {};
try { lastOpen = JSON.parse(readFileSync(LAST_PATH, "utf8")) ?? {}; } catch { /* first run */ }
function rememberOpen(cid, path) {
  if (!path || lastOpen[cid] === path) return;
  delete lastOpen[cid];                                    // re-insert as the newest
  lastOpen = Object.fromEntries([...Object.entries(lastOpen), [cid, path]].slice(-50));
  try { writeFileSync(LAST_PATH, JSON.stringify(lastOpen, null, 2)); } catch { /* best effort */ }
}

// --- Telegram bridge (in-tree extension) ------------------------------------
// The bridge is one reserved client entry in `clients`, created eagerly at boot
// when telegram is enabled in piweb.yaml. It holds its own SDK session with the
// Telegram extension loaded; sessions live in a dedicated subdirectory so the
// workspace list stays clean. One process = one getUpdates poller, and the
// bridge session can never be double-opened from the web UI (the old tmux/CLI
// setup could only guess at that via file mtimes — see the 2026-12-09 incident).
const BRIDGE_CID = "__telegram_bridge__";
const TELEGRAM_SESSION_DIR = join(SESSIONS_ROOT, "telegram");
let bridgeEntry = null;

function bridgeSessionPath() {
  return bridgeEntry?.session?.sessionFile ?? null;
}

async function startBridge() {
  const cfg = getCfg();
  if (bridgeEntry || !cfg.telegram.enabled || !String(cfg.telegram.botToken ?? "").trim()) return;
  writeTelegramSidecar(cfg);
  const e = newClient(BRIDGE_CID, { bridge: true });
  clients.set(BRIDGE_CID, e);
  try {
    // Continue the bridge's most recent session (empty dir → fresh file, which
    // is the clean-slate behaviour); custom sessionDir keeps telegram sessions
    // out of the default workspace list.
    const mgr = SessionManager.continueRecent(WORKSPACE, TELEGRAM_SESSION_DIR);
    await showNew(e, () => mgr, { bridge: true });
    bridgeEntry = e;
    console.log(`pi-web: telegram bridge started (${e.session.sessionFile})`);
  } catch (err) {
    console.error(`pi-web: telegram bridge failed to start: ${err?.stack?.split("\n")[0] ?? err}`);
    await e.live?.close();
    clients.delete(BRIDGE_CID);
  }
}

// Replace the bridge session (Telegram /new, /resume). Order mirrors the SDK
// runtime's teardown: abort → session_shutdown (the extension stops its
// Telegram poller there) → dispose → build the replacement, whose session_start
// auto-connects a fresh poller. Two concurrent getUpdates pollers on one bot
// token would 409-conflict, so the old poller must be stopped before the new
// session is created.
async function quietBridge(session, reason) {
  try { await session?.abort(); } catch { /* nothing to abort */ }
  try {
    const runner = session?.extensionRunner;
    if (runner?.hasHandlers?.("session_shutdown")) await runner.emit({ type: "session_shutdown", reason });
  } catch { /* best effort */ }
}
async function bridgeSwap(mgrFactory) {
  const e = bridgeEntry;
  if (!e) throw new Error("bridge entry missing");
  await quietBridge(e.session, "new");
  const before = e.live;
  await showNew(e, mgrFactory, { bridge: true });
  before?.close();
  broadcast(e, { type: "switched", state: await statePayload(e) });
  console.log(`pi-web: telegram bridge session replaced (${e.live.path})`);
  return { cancelled: false };
}

async function stopBridge() {
  const e = bridgeEntry;
  if (!e) return;
  bridgeEntry = null;
  await quietBridge(e.session, "quit");   // a poller left running would throw once its session is gone
  await e.live?.close();
  clients.delete(BRIDGE_CID);
  console.log("pi-web: telegram bridge stopped");
}

// --- clients ------------------------------------------------------------------
// Every browser is one client, identified by an X-Client-Id header (or ?cid= for
// SSE). The client generates the id into localStorage, shared across tabs of the
// same browser, so tabs share a session; separate devices get separate ones. A
// client shows exactly one LiveSession (live.mjs) and may own others that are
// still running in the background. Sessions open lazily on first request, so
// booting the server opens no session files at all.
const clients = new Map(); // cid -> client
const newClient = (cid, extra) => ({
  cid, live: null, sse: new Set(), lastSeen: Date.now(), ready: null, ...extra,
  get session() { return this.live?.session ?? null; },
  get busy() { return this.live?.busy ?? false; },
});

const cidOf = (req) => {
  const raw = req.headers["x-client-id"] || req.query.cid || "default";
  return String(raw).replace(/[^\w.-]/g, "").slice(0, 64) || "default";
};

function broadcast(e, obj) {
  const line = `data: ${JSON.stringify(obj)}\n\n`;
  for (const res of e.sse) {
    try { res.write(line); } catch { /* client gone; reaped on close */ }
  }
}
const broadcastAll = (make) => { for (const e of clients.values()) if (e.sse.size) broadcast(e, make(e)); };

// Pages ping once a minute while awake. A phone that went to sleep leaves its
// connection looking open for ages, so the ping is what counts as "there".
const AWAKE_MS = 3 * 60 * 1000;
const isThere = (e) => e.sse.size > 0 && Date.now() - e.lastSeen < AWAKE_MS;

// Runs that ended while their owner was looking at something else: cid -> id -> status
const unread = new Map();
const activityFor = (e) => ({
  running: allLive().filter((l) => l.busy && l.session).map((l) => l.session.sessionId),
  finished: Object.fromEntries(unread.get(e.cid) ?? []),
});
const announceActivity = () => broadcastAll((e) => ({ type: "activity", activity: activityFor(e) }));

function onSessionEvent(live, event) {
  if (live.client) broadcast(live.client, { type: "event", event: slim(event) });
  if (event.type === "agent_start") announceActivity();
  if (event.type === "agent_settled") {
    announceActivity();
    settleBackground(live);
  }
}
// a beat, in case it is picked up or prompted again in the same breath
const settleBackground = (live) => { if (!live.client) setTimeout(() => inTurn(() => finishBackground(live)), 200); };

// The SDK repeats the whole message so far with every token, and the whole
// transcript at the end of a run. The page only needs what's new.
function slim(event) {
  if (event.type === "message_update") {
    const { type, contentIndex, delta } = event.assistantMessageEvent ?? {};
    return { type: event.type, assistantMessageEvent: { type, contentIndex, delta } };
  }
  if (event.type === "agent_end" || event.type === "turn_end") return { type: event.type };
  return event;
}

// Start a run and see it through, whoever is watching by the time it ends.
function startPrompt(live, text, opts) {
  const run = live.during((s) => s.prompt(text, opts));
  run.catch((err) => {
    console.error(`pi-web: [${live.owner.slice(0, 8)}] prompt run failed: ${err?.stack?.split("\n")[0] ?? err}`);
    if (live.client) broadcast(live.client, { type: "error", message: String(err) });
  }).finally(() => settleBackground(live));
  return run;
}

async function finishBackground(live) {
  if (live.client || live.active || live.closed) return;
  const { sessionId: id } = live.session, path = live.path, status = live.failed ? "error" : "done";
  const name = live.session.sessionManager.getSessionName() || firstUserText(live.session);
  await live.close();
  writeOpenLedger();
  if (!unread.has(live.owner)) unread.set(live.owner, new Map());
  unread.get(live.owner).set(id, status);
  console.log(`pi-web: background run finished (${status}) ${path}`);
  const e = clients.get(live.owner);
  if (e) broadcast(e, { type: "background", id, path, name, status, ms: Date.now() - (live.runStartedAt ?? Date.now()) });
  announceActivity();
}

function firstUserText(s) {
  const c = s.messages.find((m) => m.role === "user")?.content;
  const text = typeof c === "string" ? c : (c ?? []).find((x) => x.type === "text")?.text;
  return (text ?? "").slice(0, 120) || "Untitled session";
}

// Put a client in front of a live session.
function show(e, live) {
  live.client = e;
  live.owner = e.cid;
  e.live = live;
  if (e.bridge) return;
  if (live.session) unread.get(e.cid)?.delete(live.session.sessionId);
  rememberOpen(e.cid, live.path);
  writeOpenLedger();
}

async function showNew(e, mgrFactory, opts) {
  claimChildren();                       // before a newer session could be blamed for them
  const live = new LiveSession(e.cid);
  try { live.bind(await makeSession(mgrFactory(), opts), onSessionEvent); }
  catch (err) { await live.close(); throw err; }
  show(e, live);
  return live;
}

// Whatever this client was showing: leave it running, or close it.
async function leave(live) {
  if (!live || live.closed) return;
  live.client = null;
  if (live.active) { console.log(`pi-web: run carries on in the background ${live.path}`); return; }
  await live.close();
}

async function announceSwitch(e, extra) {
  broadcast(e, { type: "switched", state: await statePayload(e), ...extra });
  announceActivity();
}

// Switch a client to a new session. Callers hold inTurn().
async function switchToNew(e, mgrFactory, extra) {
  const before = e.live;
  await showNew(e, mgrFactory);
  if (before !== e.live) await leave(before);
  writeOpenLedger();
  await announceSwitch(e, extra);
}

const heldError = (h) => Object.assign(new Error("session is open in another client"), {
  status: 409, body: { conflict: "holder", holder: { connected: isThere(h.client), busy: h.busy } } });

// The session a client had was taken or deleted: give it a new one, or if that
// fails (or nobody's there) forget the client, so its next request starts clean.
async function moveOff(e, notice) {
  e.live = null;
  try {
    if (e.sse.size) return await switchToNew(e, () => SessionManager.create(WORKSPACE), notice && { notice });
  } catch (err) { console.error(`pi-web: couldn't open a new session: ${err}`); }
  clients.delete(e.cid);
  for (const res of e.sse) res.end();
}

// Switch a client to a session file, taking over the live session if there is one.
async function switchToPath(e, path, { force = false } = {}) {
  if (e.live?.path === path) return announceSwitch(e);
  const held = liveFor(path);
  if (!held) return switchToNew(e, () => SessionManager.open(path));
  const from = held.client;
  if (from && isThere(from) && !force) throw heldError(held);
  const before = e.live;
  show(e, held);
  await leave(before);
  if (from) await moveOff(from, "This session was opened on another device, so here's a new one.");
  writeOpenLedger();
  await announceSwitch(e);
}

// First session for a client: the one it had last time, else the newest, but only
// when no one else holds it and (for the newest) it wasn't written in the last
// GUARD_SEC, which suggests a terminal is using it. Otherwise start fresh.
async function initialSessionManager(cid) {
  // 60s, not 30: someone in the terminal thinking between prompts leaves gaps over
  // 30s (observed 2026-12-09). Best effort: pi has no session lock to check.
  const GUARD_SEC = 60;
  try {
    const last = lastOpen[cid];
    if (last && existsSync(last) && !liveFor(last)) return SessionManager.open(last);
    const infos = await SessionManager.list(WORKSPACE);
    const newest = infos.reduce((a, b) => (!a || new Date(b.modified) > new Date(a.modified) ? b : a), null);
    const ageSec = newest ? (Date.now() - new Date(newest.modified).getTime()) / 1000 : Infinity;
    if (newest && ageSec < GUARD_SEC) {
      console.log(`pi-web: newest session was written ${Math.round(ageSec)}s ago (active TUI?) — starting fresh`);
      return SessionManager.create(WORKSPACE);
    }
    if (newest && !liveFor(newest.path)) return SessionManager.open(newest.path);
  } catch { /* fall through */ }
  return SessionManager.create(WORKSPACE);
}

async function getEntry(cid) {
  if (cid === BRIDGE_CID) throw Object.assign(new Error("reserved client id"), { status: 403 });
  let e = clients.get(cid);
  if (!e) {
    e = newClient(cid);
    clients.set(cid, e);
    // everyone asking meanwhile waits for the same session
    e.ready = inTurn(async () => {
      const own = allLive().find((l) => !l.client && l.owner === cid && l.path === lastOpen[cid]);
      if (own) { show(e, own); return; }                   // came back to a run still going
      const mgr = await initialSessionManager(cid);
      await showNew(e, () => mgr);
      console.log(`pi-web: client ${cid.slice(0, 8)} → ${e.live.path}`);
    });
    e.ready.catch(() => { if (clients.get(cid) === e) clients.delete(cid); });
  }
  e.lastSeen = Date.now();
  await e.ready;
  return e;
}

const sendError = (res, err) => {
  if (!res.headersSent) res.status(err.status ?? 500).json({ error: err.status ? err.message : String(err), ...err.body });
};

// A session path from a client: resolved, and really inside the sessions folder.
function sessionPath(p) {
  if (typeof p !== "string") return null;
  const full = resolve(p);
  return full.startsWith(SESSIONS_ROOT + sep) && full.endsWith(".jsonl") ? full : null;
}

function truncate(text, n = RESULT_TRUNCATE) {
  if (typeof text !== "string") return text;
  return text.length > n ? text.slice(0, n) + `\n… [truncated ${text.length - n} chars]` : text;
}

// Serialise a transcript message for the browser: plain JSON, images stripped,
// tool results truncated.
function serMessage(m) {
  const out = { role: m.role };
  if (m.role === "user") {
    const cap = (getCfg().uploads.imageCapMB ?? 2) * 1024 * 1024;
    out.content = (m.content || []).map((c) => {
      if (c.type === "image") {
        // Keep image data for rendering (capped); older/huge ones become a note
        return c.data && c.data.length < cap
          ? { type: "image", mimeType: c.mimeType, data: c.data }
          : { type: "image", note: "[image]" };
      }
      return { type: c.type, text: c.text };
    });
  } else if (m.role === "assistant") {
    out.content = (m.content || []).map((c) => {
      if (c.type === "text") return { type: "text", text: c.text };
      if (c.type === "thinking") return { type: "thinking", thinking: truncate(c.thinking, 2000), redacted: !!c.redacted };
      if (c.type === "toolCall") return { type: "toolCall", id: c.id, name: c.name, arguments: c.arguments };
      return { type: c.type };
    });
    out.usage = m.usage ? {
      input: m.usage.input, output: m.usage.output,
      cacheRead: m.usage.cacheRead ?? 0, totalTokens: m.usage.totalTokens,
    } : null;
    out.durationMs = m.durationMs ?? null;
  } else if (m.role === "toolResult") {
    out.toolCallId = m.toolCallId;
    out.toolName = m.toolName;
    out.isError = !!m.isError;
    // todo tool: pass the list state through so the client can render the
    // sticky todos widget (extensions/todo.ts stores it in tool result details)
    if (m.toolName === "todo" && m.details && Array.isArray(m.details.todos)) {
      out.details = { todos: m.details.todos, nextId: m.details.nextId };
    }
    out.content = (m.content || []).map((c) =>
      c.type === "text" ? { type: "text", text: truncate(c.text) } : { type: c.type, note: "[non-text]" },
    );
  }
  return out;
}

async function sessionList() {
  const [web, tg] = await Promise.all([
    SessionManager.list(WORKSPACE),
    SessionManager.list(WORKSPACE, TELEGRAM_SESSION_DIR).catch(() => []),
  ]);
  const map = (i, telegram) => ({
    path: i.path,
    id: i.id,
    name: i.name || null,
    telegram,
    firstMessage: (i.firstMessage || "").slice(0, 120),
    modified: i.modified,
    messageCount: i.messageCount,
  });
  return [...web.map((i) => map(i, false)), ...tg.map((i) => map(i, true))];
}

// Entry ids + timestamps of the user messages visible on the current branch, in order.
// Used by edit-and-resend (navigateTree needs the entry id) and by the client's
// per-message time display; the projection is what session.messages is built
// from, so the lists align.
function userInfo(s) {
  const out = [];
  try {
    const proj = s.sessionManager.buildSessionProjection();
    for (const e of proj.entries) {
      if (e.messages.some((m) => m.role === "user")) {
        out.push({ id: e.sourceEntry.id, ts: e.sourceEntry.timestamp ?? null });
      }
    }
  } catch { /* no entry info available; edit-and-resend will be disabled */ }
  return out;
}

// Changes when the page's own files do, so an open tab can tell it's out of date
const newest = (dir) => Math.max(...readdirSync(dir, { withFileTypes: true }).map((f) => f.isDirectory() ? newest(join(dir, f.name)) : statSync(join(dir, f.name)).mtimeMs));
const BUILD = String(Math.round(newest(join(__dirname, "public"))));

async function statePayload(e) {
  const s = e.session;
  const uinfo = s ? userInfo(s) : [];
  let ui = 0;
  const cfg = getCfg();
  return {
    workspace: WORKSPACE,
    build: BUILD,
    sessionId: s?.sessionId ?? null,
    sessionName: s?.sessionManager.getSessionName() ?? null,
    telegram: { enabled: !!cfg.telegram.enabled, bridgePath: bridgeSessionPath() },
    model: s?.model ? { id: s.model.id, name: s.model.name, provider: s.model.provider } : null,
    thinkingLevel: s?.thinkingLevel ?? null,
    busy: e.busy,
    activity: activityFor(e),
    partial: e.live?.partial ? serMessage(e.live.partial) : null,   // joining mid-reply
    messages: (s?.messages ?? []).map((m) => {
      const out = serMessage(m);
      if (m.role === "user") {
        const info = uinfo[ui++] ?? {};
        out.entryId = info.id ?? null;
        out.ts = info.ts ?? null;
      }
      return out;
    }),
    sessions: await sessionList(),
  };
}

// --- HTTP ---
const app = express();
app.disable("x-powered-by");
app.use(guard(() => getCfg().server.allowedHosts));
app.use(express.json({ limit: "80mb" }));
app.use(express.static(join(__dirname, "public")));

// Redirects for renamed/merged pages — keep old URLs alive for bookmarks:
// 2026-12-27: bread editor / bread showcase → pet editor / pet demo.
// 2026-12-28: pet editor + pet demo merged into the single pet studio.
app.get(["/bread.html", "/bread-editor.html"], (req, res) =>
  res.redirect(301, "/pet-studio.html"));
app.get(["/pet-editor.html", "/pet-demo.html"], (req, res) =>
  res.redirect(301, "/pet-studio.html"));

app.get("/api/state", async (req, res) => {
  try {
    const e = await getEntry(cidOf(req));
    res.json(await statePayload(e));
  } catch (e) { sendError(res, e); }
});

app.get("/api/stats", async (req, res) => {
  try {
    const e = await getEntry(cidOf(req));
    const s = e.session;
    const entries = s.sessionManager.getEntries();
    let totalTokens = 0;
    let turns = 0;
    for (const m of s.messages) {
      if (m.role === "assistant") {
        turns++;
        totalTokens += m.usage?.input ?? 0;
        totalTokens += m.usage?.output ?? 0;
      }
    }
    res.json({
      contextUsage: s.getContextUsage() ?? null,
      compactions: entries.filter((e2) => e2.type === "compaction").length,
      turns,
      totalTokens,
      // Session list rides along so the sidebar can refresh after runs
      // (a new session's file only exists once its first message lands)
      sessionId: s.sessionId,
      sessions: await sessionList(),
    });
  } catch (e) { sendError(res, e); }
});

// Health snapshot for the Homepage dashboard widget (LAN-only app, no auth —
// same surface as the rest of the API). Everything the widget shows is derived
// here so the client stays a dumb mapper.
app.get("/api/health", async (_req, res) => {
  const up = Math.floor(process.uptime());
  const d = Math.floor(up / 86400);
  const h = Math.floor((up % 86400) / 3600);
  const m = Math.floor((up % 3600) / 60);
  const uptime = d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
  const cfg = getCfg();
  let sessions = 0;
  try {
    sessions = (await sessionList()).length;
  } catch {
    /* session dir unreadable — report 0 rather than failing the whole snapshot */
  }
  res.json({
    status: "ok",
    uptime,
    uptime_seconds: up,
    sessions,
    running: allLive().filter((l) => l.busy).length,
    model: cfg.defaults?.model ?? "",
    telegram: bridgeEntry ? "up" : cfg.telegram?.enabled ? "down" : "off",
    memory_mb: Math.round(process.memoryUsage().rss / 1048576),
    pi: version,
  });
});

// Read-only server telemetry for the companion's furniture (GPU/CPU/mem via
// fixed queries, cached server-side; MCP health honestly "unknown"). Fails
// soft: hardware problems yield null fields, never a 500 and never chat
// disruption. See telemetry.mjs for the safety rules.
app.get("/api/telemetry", async (_req, res) => {
  try {
    res.json(await getTelemetry(() => allLive().filter((l) => l.busy).length));
  } catch {
    res.json({ ts: Date.now(), gpus: null, cpuPct: null, mem: null, runs: null, mcp: "unknown", degraded: true });
  }
});

// Serve local images (ComfyUI output, uploads, anything with an image extension).
// LAN/no-auth app, same surface as the chat tools — extension allowlist only, no path allowlist.
const IMG_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
app.get("/img", (req, res) => {
  const p = req.query.path;
  if (typeof p !== "string" || !p.startsWith("/")) return res.status(400).end();
  const ext = p.slice(p.lastIndexOf(".")).toLowerCase();
  if (!IMG_EXT.has(ext)) return res.status(400).end();
  try {
    const st = statSync(p);
    if (!st.isFile()) return res.status(400).end();
    res.sendFile(p);
  } catch {
    res.status(404).end();
  }
});

app.get("/api/events", async (req, res) => {
  let e;
  try { e = await getEntry(cidOf(req)); } catch (err) { return res.status(500).end(); }
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 2000\n\n");
  e.sse.add(res);
  req.on("close", () => e.sse.delete(res));
});

// Awake pages call this once a minute (see isThere)
app.post("/api/ping", (req, res) => {
  const e = clients.get(cidOf(req));
  if (e) e.lastSeen = Date.now();
  res.json({ ok: !!e, sessionId: e?.session?.sessionId ?? null });
});

app.post("/api/sessions/new", async (req, res) => {
  try {
    const e = await getEntry(cidOf(req));
    await inTurn(() => switchToNew(e, () => SessionManager.create(WORKSPACE)));
    res.json({ ok: true });
  } catch (e) { sendError(res, e); }
});

app.post("/api/sessions/open", async (req, res) => {
  try {
    const path = sessionPath(req.body?.path);
    if (!path) return res.status(400).json({ error: "path not an allowed session file" });
    const e = await getEntry(cidOf(req));
    if (!liveFor(path) && !existsSync(path)) return res.status(404).json({ error: "session file missing" });
    if (path === bridgeSessionPath()) {
      return res.status(409).json({ error: "the live Telegram bridge session can't be opened here" });
    }
    await inTurn(() => switchToPath(e, path, { force: req.body.force === true }));
    res.json({ ok: true });
  } catch (e) { sendError(res, e); }
});

// Rename any session in the list; with no id, the one this client has open.
app.post("/api/sessions/rename", async (req, res) => {
  try {
    const { name, id } = req.body ?? {};
    if (typeof name !== "string" || !name.trim() || name.length > 120) {
      return res.status(400).json({ error: "name must be 1-120 chars" });
    }
    const e = await getEntry(cidOf(req));
    await inTurn(async () => {
      const live = id === undefined ? e.live : allLive().find((l) => l.session?.sessionId === id);
      if (live) return live.session.sessionManager.appendSessionInfo(name.trim());
      const info = (await sessionList()).find((i) => i.id === id);
      if (!info) throw Object.assign(new Error("session not found"), { status: 404 });
      SessionManager.open(info.path).appendSessionInfo(name.trim());
    });
    res.json({ ok: true });
    const sessions = await sessionList();
    broadcastAll((c) => ({ type: "sessions", sessions, sessionName: c.session?.sessionManager.getSessionName() ?? null }));
  } catch (e) { sendError(res, e); }
});

app.delete("/api/sessions/:id", async (req, res) => {
  try {
    const e = await getEntry(cidOf(req));
    const force = req.query.force === "1" || req.query.force === "true";
    await inTurn(async () => {
      const info = (await sessionList()).find((i) => i.id === req.params.id);
      if (!info) throw Object.assign(new Error("session not found"), { status: 404 });
      if (info.path === bridgeSessionPath()) {
        throw Object.assign(new Error("the live Telegram bridge session can't be deleted"), { status: 409 });
      }
      // Whoever has it open is moved off first: unlinking a file that is still
      // being written would lose those writes. Ask before doing that to someone
      // who is there, or to a run in progress; `?force=1` is the answer "yes".
      const live = liveFor(info.path);
      const holder = live?.client;
      if (live && holder !== e && !force && (live.active || (holder && isThere(holder)))) {
        throw Object.assign(new Error(holder ? "session is open in another client" : "session is still running in the background"), {
          status: 409, body: { conflict: "holder", holder: { connected: !!holder && isThere(holder), busy: live.busy } } });
      }
      if (live) {
        if (holder) holder.live = null;
        await live.close({ abort: true });
      }
      unlinkSync(info.path);
      unread.get(e.cid)?.delete(info.id);
      if (holder) await moveOff(holder, holder !== e && "That session was deleted on another device.");
      writeOpenLedger();
    });
    res.json({ ok: true });
    const sessions = await sessionList();
    broadcastAll((c) => ({ type: "sessions", sessions, sessionName: c.session?.sessionManager.getSessionName() ?? null }));
  } catch (e) { sendError(res, e); }
});

app.post("/api/prompt", async (req, res) => {
  try {
    const { text, images, mode, sessionId } = req.body ?? {};
    if (typeof text !== "string" || (!text.trim() && !images?.length)) {
      return res.status(400).json({ error: "empty prompt" });
    }
    // While busy: "steer" (default) injects at the next turn boundary, "queue"
    // waits for the run to finish. Idle prompts ignore it (nothing to steer into).
    const opts = { streamingBehavior: mode === "queue" ? "followUp" : "steer" };
    if (Array.isArray(images) && images.length) {
      opts.images = images.map((i) => ({ type: "image", mimeType: i.mimeType, data: i.dataBase64 }));
    }
    const e = await getEntry(cidOf(req));
    // A page that missed a switch must not send into whatever is open now
    if (sessionId && sessionId !== e.session.sessionId) {
      return res.status(409).json({ error: "this page had fallen behind", conflict: "stale" });
    }
    const wasBusy = e.busy;
    res.json({ ok: true, busy: wasBusy });
    // Fire and forget: run progress arrives via SSE. Log the interaction (not the
    // content — no prompt text, no image data) so silent failures leave a trace
    // in journalctl instead of only going to the SSE stream.
    const imgs = Array.isArray(images) ? images.length : 0;
    console.log(`pi-web: [${cidOf(req).slice(0, 8)}] prompt accepted (${text.length} chars${imgs ? `, ${imgs} image(s)` : ""}${wasBusy ? (opts.streamingBehavior === "steer" ? ", steering" : ", queued") : ""})`);
    startPrompt(e.live, text, opts)
      .then(() => console.log(`pi-web: [${cidOf(req).slice(0, 8)}] prompt run finished`), () => {});
  } catch (e) { sendError(res, e); }
});

app.post("/api/stop", async (req, res) => {
  try {
    const e = await getEntry(cidOf(req));
    res.json({ ok: true });
    Promise.resolve(e.session?.abort()).catch(() => {});
  } catch (e) { sendError(res, e); }
});

// --- manual compaction (the /compact equivalent; button appears when ctx >= 60%) ---
app.post("/api/compact", async (req, res) => {
  try {
    const e = await getEntry(cidOf(req));
    if (e.busy) return res.status(409).json({ error: "wait for the current run to finish" });
    const live = e.live;
    const result = await live.during((s) => s.compact()).finally(() => settleBackground(live));
    res.json({
      ok: true,
      tokensBefore: result?.tokensBefore ?? null,
      estimatedTokensAfter: result?.estimatedTokensAfter ?? null,
    });
    // Compaction changes the visible projection — push the new state out
    if (e.live === live) await announceSwitch(e);
  } catch (e) { sendError(res, e); }
});

// --- hot reload (the /reload equivalent): extensions, skills, prompt templates,
// settings, and resources for this client's session. Pi can't reload mid-run, so
// a busy session gets a 409 like /api/compact. ---
app.post("/api/reload", async (req, res) => {
  try {
    const e = await getEntry(cidOf(req));
    if (e.busy) return res.status(409).json({ error: "wait for the current run to finish" });
    await e.session.reload();
    res.json({ ok: true });
    console.log(`pi-web: [${cidOf(req).slice(0, 8)}] session reloaded via web UI`);
    await announceSwitch(e);
  } catch (e) { sendError(res, e); }
});

// --- service restart (systemd user unit pi-web.service): respond first, then
// restart ourselves a beat later so the client actually receives the JSON.
// The frontend polls /api/state until the server is back, then reloads. ---
app.post("/api/restart", (_req, res) => {
  res.json({ ok: true, restarting: true });
  console.log("pi-web: restart requested via web UI — restarting in 750ms");
  setTimeout(() => {
    const child = spawn("systemctl", ["--user", "restart", "pi-web.service"], { stdio: "ignore", detached: true });
    child.on("error", (err) => console.error(`pi-web: restart failed: ${err.message}`));
    child.unref();
  }, 750);
});

// --- models (dropdown in the sidebar footer) ---
app.get("/api/hints", (_req, res) => {
  res.json({ tokens: hintTokens() });
});

app.get("/api/models", async (req, res) => {
  try {
    const e = await getEntry(cidOf(req));
    const rt = e.session?.modelRuntime;
    if (!rt) return res.json({ models: [], current: null });
    let models;
    try { models = await rt.getAvailable(); } catch { models = rt.getAvailableSnapshot(); }
    res.json({
      models: models.map((m) => ({ provider: m.provider, id: m.id, name: m.name || m.id })),
      current: e.session?.model ? { provider: e.session.model.provider, id: e.session.model.id } : null,
      thinkingLevel: e.session?.thinkingLevel ?? null,
    });
  } catch (e) { sendError(res, e); }
});

app.post("/api/model", async (req, res) => {
  try {
    const { provider, id } = req.body ?? {};
    const e = await getEntry(cidOf(req));
    const model = e.session?.modelRuntime?.getModel(provider, id);
    if (!model) return res.status(400).json({ error: "unknown model" });
    await e.session.setModel(model); // session-only; pass {persist:true} to make it the global default
    res.json({ ok: true, model: { provider, id, name: model.name || id } });
  } catch (e) { sendError(res, e); }
});

// --- thinking level (clamped to the model's capabilities by the SDK) ---
app.post("/api/thinking", async (req, res) => {
  try {
    const { level } = req.body ?? {};
    if (typeof level !== "string" || !level) return res.status(400).json({ error: "level required" });
    const e = await getEntry(cidOf(req));
    e.session.setThinkingLevel(level);
    res.json({ ok: true, level: e.session.thinkingLevel ?? null });
  } catch (e) { sendError(res, e); }
});

// --- full-transcript session search (name + first message + everything ever said) ---
app.get("/api/sessions/search", async (req, res) => {
  try {
    const q = String(req.query.q ?? "").toLowerCase().trim();
    if (!q) return res.json({ ids: [] });
    const infos = [
      ...await SessionManager.list(WORKSPACE),
      ...await SessionManager.list(WORKSPACE, TELEGRAM_SESSION_DIR).catch(() => []),
    ];
    const ids = infos
      .filter((i) =>
        (i.name || "").toLowerCase().includes(q) ||
        (i.firstMessage || "").toLowerCase().includes(q) ||
        (i.allMessagesText || "").toLowerCase().includes(q))
      .map((i) => i.id);
    res.json({ ids: ids.slice(0, 100) });
  } catch (e) { sendError(res, e); }
});

// --- fork from here: new session file with the path from root to just before
// this user message (same primitive the TUI's /fork uses); the client puts the
// message text back in the composer so you can tweak and resend there.
app.post("/api/sessions/fork", async (req, res) => {
  try {
    const e = await getEntry(cidOf(req));
    if (e.busy) return res.status(409).json({ error: "wait for the current run to finish" });
    const { entryId } = req.body ?? {};
    const entry = typeof entryId === "string" ? e.session.sessionManager.getEntry(entryId) : undefined;
    if (!entry || entry.type !== "message" || entry.message?.role !== "user") {
      return res.status(400).json({ error: "not a user message in this session" });
    }
    const forkedPath = entry.parentId ? e.session.sessionManager.createBranchedSession(entry.parentId) : undefined;
    // First message of the session: a fresh session is the fork
    await inTurn(() => switchToNew(e, () => forkedPath ? SessionManager.open(forkedPath) : SessionManager.create(WORKSPACE)));
    res.json({ ok: true, path: e.live.path });
  } catch (e) { sendError(res, e); }
});

// --- edit & resend: navigate the tree back to a user message, then prompt again.
// The abandoned branch stays in the session file (pi's native tree model); the
// broadcast carries the new user text so the client can render it deterministically.
app.post("/api/edit-resend", async (req, res) => {
  try {
    const e = await getEntry(cidOf(req));
    if (e.busy) return res.status(409).json({ error: "wait for the current run to finish" });
    const { entryId, text } = req.body ?? {};
    if (typeof text !== "string" || !text.trim()) return res.status(400).json({ error: "empty message" });
    const entry = typeof entryId === "string" ? e.session.sessionManager.getEntry(entryId) : undefined;
    if (!entry || entry.type !== "message" || entry.message?.role !== "user") {
      return res.status(400).json({ error: "not a user message in this session" });
    }
    const live = e.live;
    await live.session.navigateTree(entryId); // leaf moves to the entry's parent; next prompt branches
    res.json({ ok: true });
    if (e.live === live) await announceSwitch(e, { branchUser: text });
    startPrompt(live, text);
  } catch (e) { sendError(res, e); }
});

// --- settings (piweb.yaml via the settings page) -----------------------------
app.get("/api/settings", (_req, res) => {
  const cfg = getCfg();
  res.json({
    ...sanitizeForApi(cfg),
    mcp: { selected: mcpSelection(cfg), available: mcpServerNames() },   // null = all of them
    server: { allowedHosts: [...cfg.server.allowedHosts], host: _req.headers.host ?? "" },
    telegram: { ...sanitizeForApi(cfg).telegram, bridgeRunning: !!bridgeEntry },
    paths: { config: CONFIG_PATH },
  });
});

app.post("/api/settings", async (req, res) => {
  try {
    const body = req.body ?? {};
    const cur = getCfg();
    const next = structuredClone(cur);
    const t = body.telegram;
    if (t && typeof t === "object") {
      if (typeof t.enabled === "boolean") next.telegram.enabled = t.enabled;
      // Token is write-only: an empty/absent value keeps the stored one
      if (typeof t.botToken === "string" && t.botToken.trim()) next.telegram.botToken = t.botToken.trim();
      if (t.allowedUserId !== undefined) {
        const id = Math.trunc(Number(t.allowedUserId));
        next.telegram.allowedUserId = Number.isFinite(id) && id > 0 ? id : 0;
      }
      if (t.sessionRetentionCount !== undefined) {
        const n = Math.trunc(Number(t.sessionRetentionCount));
        if (Number.isFinite(n) && n >= 1 && n <= 100) next.telegram.sessionRetentionCount = n;
      }
    }
    if (body.hints?.aliases && typeof body.hints.aliases === "object") {
      const aliases = {};
      for (const [k, v] of Object.entries(body.hints.aliases)) {
        const key = String(k).toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32);
        const val = String(v).toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 64);
        if (key && val) aliases[key] = val;
      }
      if (Object.keys(aliases).length) next.hints.aliases = aliases;
    }
    if (body.defaults && typeof body.defaults === "object") {
      if (typeof body.defaults.model === "string") next.defaults.model = body.defaults.model.trim().slice(0, 128);
      if (typeof body.defaults.thinkingLevel === "string") next.defaults.thinkingLevel = body.defaults.thinkingLevel.trim().slice(0, 16);
    }
    if (body.uploads?.imageCapMB !== undefined) {
      const n = Number(body.uploads.imageCapMB);
      if (Number.isFinite(n) && n >= 0.1 && n <= 50) next.uploads.imageCapMB = n;
    }
    if (Array.isArray(body.mcp?.servers)) {
      const avail = new Set(mcpServerNames());
      next.mcp.servers = body.mcp.servers.map(String).filter((s) => avail.has(s));
      // everything ticked means "all", so servers added later are included too
      next.mcp.mode = next.mcp.servers.length === avail.size ? "all" : "selected";
    }
    if (Array.isArray(body.server?.allowedHosts)) {
      next.server.allowedHosts = [...new Set(body.server.allowedHosts.map((h) => String(h).trim().toLowerCase()))]
        .filter((h) => /^[a-z0-9.-]{1,253}$/.test(h)).slice(0, 20);
      // never lock out the address this very change was made from
      const here = String(req.headers.host).replace(/:\d+$/, "").toLowerCase();
      if (!hostAllowed(here, next.server.allowedHosts)) next.server.allowedHosts.push(here);
    }
    const saved = saveCfg(next);
    writeTelegramSidecar(saved); // keep the sidecar (retention etc.) in sync
    // Telegram changes need the bridge restarted; everything else is read live
    // (hints, image cap) or applied at the next session creation (defaults, MCP).
    const telegramChanged = JSON.stringify(cur.telegram) !== JSON.stringify(saved.telegram);
    if (telegramChanged) {
      await stopBridge();
      await startBridge();
    }
    res.json({
      ok: true,
      settings: sanitizeForApi(saved),
      telegram: { enabled: saved.telegram.enabled, bridgeRunning: !!bridgeEntry },
    });
  } catch (e) { sendError(res, e); }
});

// --- read-only session view (the live Telegram bridge session, or anything else) ---
// Pure disk read: parse the JSONL with the SDK's standalone helpers and project
// it — no SessionManager, no writes, no second in-memory view. Contamination is
// impossible by construction; the client polls this endpoint to follow along.
app.get("/api/sessions/view", async (req, res) => {
  try {
    const p = sessionPath(req.query.path);
    if (!p) return res.status(400).json({ error: "path not an allowed session file" });
    if (!existsSync(p)) return res.status(404).json({ error: "session file missing" });
    const entries = parseSessionEntries(readFileSync(p, "utf8"));
    const projection = buildSessionProjection(entries);
    let name = null;
    for (const e of entries) if (e.type === "session_info" && e.name) name = e.name;
    const header = entries.find((e) => e.type === "session");
    res.json({
      path: p,
      sessionId: header?.id ?? null,
      name,
      modified: statSync(p).mtimeMs,
      readOnly: true,
      messages: projection.messages.map(serMessage),
    });
  } catch (e) { sendError(res, e); }
});

// --- metrics: token usage aggregated across all sessions ----------------------
// Pure disk read (same contract as /api/sessions/view): parse every session
// JSONL for this workspace (web/TUI + Telegram) and sum the usage block of
// every assistant message ever recorded. Tree branches count too — an
// abandoned branch really did spend its tokens. Cached briefly because
// parsing the whole corpus is heavier than the other endpoints.
const METRICS_TTL_MS = 15_000;
let metricsCache = { at: 0, data: null };

function localDateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// parseSessionEntries first (canonical); if a file is torn/corrupt, fall back
// to line-by-line parsing so one bad line doesn't blank the whole session.
function parseEntriesSafe(text) {
  try { return parseSessionEntries(text); }
  catch { /* fall through */ }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* torn line */ }
  }
  return out;
}

async function computeMetrics() {
  // Session files live in workspace-encoded subdirectories of SESSIONS_ROOT
  // (plus telegram/). Enumerate every subdir; the header-cwd check below
  // filters out sessions belonging to other workspaces (and stray test dirs).
  const files = [];
  const dirs = [TELEGRAM_SESSION_DIR];
  try {
    for (const name of readdirSync(SESSIONS_ROOT, { withFileTypes: true })) {
      // telegram/ is already in the list (with its telegram flag) — skip it here
      if (name.isDirectory() && name.name !== "telegram") dirs.unshift(join(SESSIONS_ROOT, name.name));
    }
  } catch { /* sessions root absent */ }
  for (const dir of dirs) {
    const telegram = dir === TELEGRAM_SESSION_DIR;
    try {
      for (const name of readdirSync(dir)) {
        if (name.endsWith(".jsonl")) files.push({ path: join(dir, name), telegram });
      }
    } catch { /* unreadable dir */ }
  }
  const sessions = [];
  const totals = { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0, durationMs: 0 };
  const byDay = new Map();   // date -> {date, turns, input, output, cacheRead, total}
  const byModel = new Map(); // provider/model -> {provider, model, turns, input, output, cacheRead, total, sessions:Set}
  let firstAt = null, lastAt = null;

  await Promise.all(files.map(async ({ path, telegram }) => {
    let text;
    let mtime;
    try { [text, mtime] = await Promise.all([readFile(path, "utf8"), statSync(path).mtimeMs]); }
    catch { return; }
    const entries = parseEntriesSafe(text);
    const header = entries.find((e) => e.type === "session");
    // Sessions from other workspaces (or stray test dirs) aren't ours
    if (!telegram && header?.cwd && header.cwd !== WORKSPACE) return;
    let name = null, firstMessage = null, sFirst = null, sLast = null;
    const s = { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0, durationMs: 0 };
    const modelSet = new Set();
    for (const e of entries) {
      if (e.type === "session_info" && e.name) name = e.name;
      if (e.type !== "message") continue;
      const m = e.message;
      if (m?.role === "user" && !firstMessage) {
        const t = (Array.isArray(m.content) ? m.content : []).find((c) => c.type === "text");
        if (t?.text) firstMessage = t.text.slice(0, 120);
      }
      if (m?.role !== "assistant" || !m.usage) continue;
      const u = m.usage;
      const rec = {
        input: u.input ?? 0, output: u.output ?? 0,
        cacheRead: u.cacheRead ?? 0, cacheWrite: u.cacheWrite ?? 0,
        reasoning: u.reasoning ?? 0,
        total: u.totalTokens ?? ((u.input ?? 0) + (u.output ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0)),
        dur: m.durationMs ?? 0,
      };
      s.turns++; s.input += rec.input; s.output += rec.output;
      s.cacheRead += rec.cacheRead; s.cacheWrite += rec.cacheWrite;
      s.reasoning += rec.reasoning; s.total += rec.total; s.durationMs += rec.dur;
      modelSet.add(`${m.provider ?? "?"}/${m.model ?? "?"}`);
      const ts = e.timestamp ? new Date(e.timestamp) : null;
      if (ts && !isNaN(ts)) {
        if (!sFirst || ts < sFirst) sFirst = ts;
        if (!sLast || ts > sLast) sLast = ts;
        if (!firstAt || ts < firstAt) firstAt = ts;
        if (!lastAt || ts > lastAt) lastAt = ts;
        const dk = localDateKey(ts);
        let day = byDay.get(dk);
        if (!day) { day = { date: dk, turns: 0, input: 0, output: 0, cacheRead: 0, total: 0 }; byDay.set(dk, day); }
        day.turns++; day.input += rec.input; day.output += rec.output;
        day.cacheRead += rec.cacheRead; day.total += rec.total;
        for (const mk of [`${m.provider ?? "?"}/${m.model ?? "?"}`]) {
          let mm = byModel.get(mk);
          if (!mm) { const [provider, ...rest] = mk.split("/"); mm = { provider, model: rest.join("/"), turns: 0, input: 0, output: 0, cacheRead: 0, total: 0, sessions: new Set() }; byModel.set(mk, mm); }
          mm.turns++; mm.input += rec.input; mm.output += rec.output;
          mm.cacheRead += rec.cacheRead; mm.total += rec.total;
          mm.sessions.add(path);
        }
      }
    }
    for (const k of ["turns", "input", "output", "cacheRead", "cacheWrite", "reasoning", "total", "durationMs"]) totals[k] += s[k];
    if (s.turns > 0) {
      sessions.push({
        path, id: header?.id ?? null, name, telegram,
        firstMessage,
        modified: mtime,
        firstAt: sFirst ? sFirst.toISOString() : null,
        lastAt: sLast ? sLast.toISOString() : null,
        turns: s.turns, input: s.input, output: s.output,
        cacheRead: s.cacheRead, cacheWrite: s.cacheWrite,
        reasoning: s.reasoning, total: s.total, durationMs: s.durationMs,
      });
    }
  }));

  sessions.sort((a, b) => b.modified - a.modified);
  return {
    generatedAt: new Date().toISOString(),
    totals: { ...totals, sessions: sessions.length, firstAt: firstAt?.toISOString() ?? null, lastAt: lastAt?.toISOString() ?? null },
    byDay: [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)),
    byModel: [...byModel.values()].map((mm) => ({ ...mm, sessions: mm.sessions.size })).sort((a, b) => b.total - a.total),
    sessions,
  };
}

app.get("/api/metrics", async (_req, res) => {
  try {
    if (metricsCache.data && Date.now() - metricsCache.at < METRICS_TTL_MS) return res.json(metricsCache.data);
    const data = await computeMetrics();
    metricsCache = { at: Date.now(), data };
    res.json(data);
  } catch (e) { res.status(500).json({ error: String(e) }); }
});

app.post("/api/upload", (req, res) => {
  try {
    const { name, mimeType, dataBase64 } = req.body ?? {};
    if (typeof dataBase64 !== "string") return res.status(400).json({ error: "missing dataBase64" });
    const buf = Buffer.from(dataBase64, "base64");
    if (buf.length > MAX_UPLOAD_BYTES) return res.status(413).json({ error: "file too large (50MB max)" });
    mkdirSync(UPLOAD_DIR, { recursive: true });
    const safe = basename(String(name ?? "upload")).replace(/[^\w.\-]+/g, "_").slice(0, 100) || "upload";
    const path = join(UPLOAD_DIR, `${Date.now()}-${randomUUID().slice(0, 8)}-${safe}`);
    writeFileSync(path, buf);
    res.json({ ok: true, path, mimeType: mimeType || "application/octet-stream", size: buf.length });
  } catch (e) { sendError(res, e); }
});

// --- housekeeping -------------------------------------------------------------
setInterval(claimChildren, 60 * 1000).unref();
// keeps proxies from timing the stream out, and finds connections that have died
setInterval(() => {
  for (const e of clients.values()) for (const res of e.sse) { try { res.write(": ping\n\n"); } catch { /* reaped on close */ } }
}, 25 * 1000).unref();

// A client that has gone quiet gives its session back (memory, MCP children, and
// so other devices can have it). Its next request picks up where it left off.
const IDLE_MS = 10 * 60 * 1000;
setInterval(() => {
  for (const e of clients.values()) {
    if (e.bridge || e.live?.active || Date.now() - e.lastSeen < IDLE_MS) continue; // the bridge is resident by design
    console.log(`pi-web: reaping idle client ${e.cid.slice(0, 8)}`);
    clients.delete(e.cid);
    for (const res of e.sse) res.end();                    // an awake page reconnects by itself
    if (e.live) e.live.close().then(writeOpenLedger);
  }
}, 2 * 60 * 1000).unref();

// Malformed or oversized bodies and the like: say so in JSON, without a stack trace
app.use("/api", (_req, res) => res.status(404).json({ error: "no such endpoint" }));
app.use((err, _req, res, _next) => {
  if (!err.status) console.error(`pi-web: ${err.stack ?? err}`);
  if (!res.headersSent) res.status(err.status ?? 500).json({ error: err.status ? err.message : "server error" });
});

// Extensions and MCP servers run in this process: one loose promise in any of them
// must not take down everybody's runs.
process.on("unhandledRejection", (err) => console.error(`pi-web: unhandled rejection: ${err?.stack ?? err}`));

app.listen(PORT, () => {
  console.log(`pi-web listening on :${PORT}, workspace=${WORKSPACE}, sdk=pi@${version} (sessions are per-client, created lazily)`);
});
startBridge().catch((err) => console.error(`pi-web: telegram bridge start failed: ${err}`));