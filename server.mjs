// Pi Web — LAN-only ChatGPT-style front end for Pi (pi-coding-agent SDK, in-process)
// Spec: vault projects/pi-web.md. Deliberately boring: Node 22 + Express 5, no build step.
import express from "express";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync, statSync, readdirSync } from "node:fs";
import { join, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";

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
try {
  version = readFileSync(join(AGENT_DIR, "install", "current-version"), "utf8").trim();
  sdk = require(join(AGENT_DIR, "install", "releases", version, "node_modules", "@earendil-works", "pi-coding-agent"));
} catch (e) {
  console.error(`pi-web: could not load the pi SDK from ${AGENT_DIR}/install (${e.message})`);
  console.error("pi-web needs a working pi install on this machine (pi CLI, authenticated, at least one model configured).");
  process.exit(1);
}
const { createAgentSession, SessionManager } = sdk;

// MCP + codemode for SDK sessions: the CLI loads these as built-in extensions, SDK sessions opt in.
// createMcpExtension reads ~/.pi/agent/mcp.json like the CLI does; bindExtensions emits
// session_start, which connects the servers (crw, ha_mcp, docsearch) in the background.
async function makeSession(sessionManager) {
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd: WORKSPACE,
    agentDir: sdk.getAgentDir(),
    extensionFactories: [
      sdk.createCodemodeExtension({ mode: "on" }),
      sdk.createMcpExtension(),
    ],
  });
  await resourceLoader.reload();
  const { session: s } = await createAgentSession({ resourceLoader, sessionManager, cwd: WORKSPACE });
  await s.bindExtensions({});
  return s;
}

const SESSIONS_ROOT = join(AGENT_DIR, "sessions");

let session = null;
let unsubscribe = null;
let busy = false;
const clients = new Set();

function broadcast(obj) {
  const line = `data: ${JSON.stringify(obj)}\n\n`;
  for (const res of clients) {
    try { res.write(line); } catch { /* client gone; reaped on close */ }
  }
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
    out.content = (m.content || []).map((c) => {
      if (c.type === "image") {
        // Keep image data for rendering (capped); older/huge ones become a note
        return c.data && c.data.length < 2_000_000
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
    out.content = (m.content || []).map((c) =>
      c.type === "text" ? { type: "text", text: truncate(c.text) } : { type: c.type, note: "[non-text]" },
    );
  }
  return out;
}

async function sessionList() {
  const infos = await SessionManager.list(WORKSPACE);
  return infos.map((i) => ({
    path: i.path,
    id: i.id,
    name: i.name || null,
    firstMessage: (i.firstMessage || "").slice(0, 120),
    modified: i.modified,
    messageCount: i.messageCount,
  }));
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

async function statePayload() {
  const s = session;
  const uinfo = s ? userInfo(s) : [];
  let ui = 0;
  return {
    workspace: WORKSPACE,
    sessionId: s?.sessionId ?? null,
    sessionName: s?.sessionManager.getSessionName() ?? null,
    model: s?.model ? { id: s.model.id, name: s.model.name, provider: s.model.provider } : null,
    thinkingLevel: s?.thinkingLevel ?? null,
    busy,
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

function bindSession() {
  unsubscribe?.();
  const s = session;
  unsubscribe = s.subscribe((event) => {
    if (event.type === "agent_start") busy = true;
    if (event.type === "agent_settled") busy = false;
    // Strip bulky/partial fields the browser doesn't need from live events
    broadcast({ type: "event", event });
  });
}

async function swapSession(newSession) {
  const old = session;
  session = newSession;
  bindSession();
  busy = false;
  Promise.resolve(old?.dispose()).catch(() => {}); // dispose may return undefined (PiNG lesson)
  broadcast({ type: "switched", state: await statePayload() });
}

async function boot() {
  // Concurrency guard: pi has no cross-process locking on session files, and the SDK
  // can truncate-rewrite a file from a stale in-memory view. If the newest session was
  // written moments ago it's likely an active TUI — start a fresh session instead of
  // auto-opening it (see vault projects/pi-web.md, 2026-12-09 data-loss incident).
  const GUARD_SEC = 30;
  let mgr;
  try {
    const infos = await SessionManager.list(WORKSPACE);
    const newest = infos.reduce((a, b) => (!a || new Date(b.modified) > new Date(a.modified) ? b : a), null);
    const ageSec = newest ? (Date.now() - new Date(newest.modified).getTime()) / 1000 : Infinity;
    if (newest && ageSec < GUARD_SEC) {
      console.log(`pi-web: newest session was written ${Math.round(ageSec)}s ago (active TUI?) — starting a fresh session instead of auto-opening it`);
      mgr = SessionManager.create(WORKSPACE);
    } else {
      mgr = SessionManager.continueRecent(WORKSPACE);
    }
  } catch {
    mgr = SessionManager.continueRecent(WORKSPACE);
  }
  session = await makeSession(mgr);
  bindSession();
}

// --- HTTP ---
const app = express();
app.use(express.json({ limit: "80mb" }));
app.use(express.static(join(__dirname, "public")));

app.get("/api/state", async (_req, res) => {
  try { res.json(await statePayload()); } catch (e) { res.status(500).json({ error: String(e) }); }
});

app.get("/api/stats", async (_req, res) => {
  try {
    const s = session;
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
      compactions: entries.filter((e) => e.type === "compaction").length,
      turns,
      totalTokens,
      // Session list rides along so the sidebar can refresh after runs
      // (a new session's file only exists once its first message lands)
      sessionId: s.sessionId,
      sessions: await sessionList(),
    });
  } catch (e) { res.status(500).json({ error: String(e) }); }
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

app.get("/api/events", (req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 2000\n\n");
  clients.add(res);
  req.on("close", () => clients.delete(res));
});

app.post("/api/sessions/new", async (_req, res) => {
  try {
    const s = await makeSession(SessionManager.create(WORKSPACE));
    await swapSession(s);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: String(e) }); }
});

app.post("/api/sessions/open", async (req, res) => {
  try {
    const { path } = req.body ?? {};
    if (typeof path !== "string" || !path.startsWith(SESSIONS_ROOT) || !path.endsWith(".jsonl")) {
      return res.status(400).json({ error: "path not an allowed session file" });
    }
    if (!existsSync(path)) return res.status(404).json({ error: "session file missing" });
    const s = await makeSession(SessionManager.open(path));
    await swapSession(s);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: String(e) }); }
});

app.post("/api/sessions/rename", (req, res) => {
  try {
    const { name } = req.body ?? {};
    if (typeof name !== "string" || !name.trim() || name.length > 120) {
      return res.status(400).json({ error: "name must be 1-120 chars" });
    }
    session.sessionManager.appendSessionInfo(name.trim());
    res.json({ ok: true });
    statePayload().then((state) => broadcast({ type: "switched", state }));
  } catch (e) { res.status(500).json({ error: String(e) }); }
});

app.delete("/api/sessions/:id", async (req, res) => {
  try {
    const infos = await SessionManager.list(WORKSPACE);
    const info = infos.find((i) => i.id === req.params.id);
    if (!info) return res.status(404).json({ error: "session not found" });
    if (session && info.path === session.sessionFile) {
      const s = await makeSession(SessionManager.create(WORKSPACE));
      await swapSession(s);
    }
    unlinkSync(info.path);
    broadcast({ type: "switched", state: await statePayload() });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: String(e) }); }
});

app.post("/api/prompt", async (req, res) => {
  try {
    const { text, images } = req.body ?? {};
    if (typeof text !== "string" || (!text.trim() && !images?.length)) {
      return res.status(400).json({ error: "empty prompt" });
    }
    const opts = { streamingBehavior: "followUp" };
    if (Array.isArray(images) && images.length) {
      opts.images = images.map((i) => ({ type: "image", mimeType: i.mimeType, data: i.dataBase64 }));
    }
    const s = session;
    res.json({ ok: true, busy });
    // Fire and forget: run progress arrives via SSE. Log the interaction (not the
    // content — no prompt text, no image data) so silent failures leave a trace
    // in journalctl instead of only going to the SSE stream.
    const imgs = Array.isArray(images) ? images.length : 0;
    console.log(`pi-web: prompt accepted (${text.length} chars${imgs ? `, ${imgs} image(s)` : ""})`);
    s.prompt(text, opts)
      .then(() => console.log("pi-web: prompt run finished"))
      .catch((e) => {
        console.error(`pi-web: prompt run failed: ${e?.stack?.split("\n")[0] ?? e}`);
        broadcast({ type: "error", message: String(e) });
      });
  } catch (e) { res.status(500).json({ error: String(e) }); }
});

app.post("/api/stop", (_req, res) => {
  res.json({ ok: true });
  Promise.resolve(session?.abort()).catch(() => {});
});

// --- models (dropdown in the sidebar footer) ---
app.get("/api/models", async (_req, res) => {
  try {
    const rt = session?.modelRuntime;
    if (!rt) return res.json({ models: [], current: null });
    let models;
    try { models = await rt.getAvailable(); } catch { models = rt.getAvailableSnapshot(); }
    res.json({
      models: models.map((m) => ({ provider: m.provider, id: m.id, name: m.name || m.id })),
      current: session?.model ? { provider: session.model.provider, id: session.model.id } : null,
      thinkingLevel: session?.thinkingLevel ?? null,
    });
  } catch (e) { res.status(500).json({ error: String(e) }); }
});

app.post("/api/model", async (req, res) => {
  try {
    const { provider, id } = req.body ?? {};
    const model = session?.modelRuntime?.getModel(provider, id);
    if (!model) return res.status(400).json({ error: "unknown model" });
    await session.setModel(model); // session-only; pass {persist:true} to make it the global default
    res.json({ ok: true, model: { provider, id, name: model.name || id } });
  } catch (e) { res.status(500).json({ error: String(e) }); }
});

// --- thinking level (clamped to the model's capabilities by the SDK) ---
app.post("/api/thinking", (req, res) => {
  try {
    const { level } = req.body ?? {};
    if (typeof level !== "string" || !level) return res.status(400).json({ error: "level required" });
    session.setThinkingLevel(level);
    res.json({ ok: true, level: session.thinkingLevel ?? null });
  } catch (e) { res.status(500).json({ error: String(e) }); }
});

// --- full-transcript session search (name + first message + everything ever said) ---
app.get("/api/sessions/search", async (req, res) => {
  try {
    const q = String(req.query.q ?? "").toLowerCase().trim();
    if (!q) return res.json({ ids: [] });
    const infos = await SessionManager.list(WORKSPACE);
    const ids = infos
      .filter((i) =>
        (i.name || "").toLowerCase().includes(q) ||
        (i.firstMessage || "").toLowerCase().includes(q) ||
        (i.allMessagesText || "").toLowerCase().includes(q))
      .map((i) => i.id);
    res.json({ ids: ids.slice(0, 100) });
  } catch (e) { res.status(500).json({ error: String(e) }); }
});

// --- fork from here: new session file with the path from root to just before
// this user message (same primitive the TUI's /fork uses); the client puts the
// message text back in the composer so you can tweak and resend there.
app.post("/api/sessions/fork", async (req, res) => {
  try {
    if (busy) return res.status(409).json({ error: "wait for the current run to finish" });
    const { entryId } = req.body ?? {};
    const entry = typeof entryId === "string" ? session.sessionManager.getEntry(entryId) : undefined;
    if (!entry || entry.type !== "message" || entry.message?.role !== "user") {
      return res.status(400).json({ error: "not a user message in this session" });
    }
    let forkedPath = entry.parentId ? session.sessionManager.createBranchedSession(entry.parentId) : undefined;
    if (!forkedPath) {
      // First message of the session: a fresh session is the fork
      forkedPath = SessionManager.create(WORKSPACE).getSessionFile();
    }
    if (!forkedPath) return res.status(500).json({ error: "failed to create forked session" });
    const s = await makeSession(SessionManager.open(forkedPath));
    await swapSession(s);
    res.json({ ok: true, path: forkedPath });
  } catch (e) { res.status(500).json({ error: String(e) }); }
});

// --- edit & resend: navigate the tree back to a user message, then prompt again.
// The abandoned branch stays in the session file (pi's native tree model); the
// broadcast carries the new user text so the client can render it deterministically.
app.post("/api/edit-resend", async (req, res) => {
  try {
    if (busy) return res.status(409).json({ error: "wait for the current run to finish" });
    const { entryId, text } = req.body ?? {};
    if (typeof text !== "string" || !text.trim()) return res.status(400).json({ error: "empty message" });
    const entry = typeof entryId === "string" ? session.sessionManager.getEntry(entryId) : undefined;
    if (!entry || entry.type !== "message" || entry.message?.role !== "user") {
      return res.status(400).json({ error: "not a user message in this session" });
    }
    await session.navigateTree(entryId); // leaf moves to the entry's parent; next prompt branches
    const s = session;
    res.json({ ok: true });
    broadcast({ type: "switched", state: await statePayload(), branchUser: text });
    s.prompt(text).catch((e) => broadcast({ type: "error", message: String(e) }));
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
  } catch (e) { res.status(500).json({ error: String(e) }); }
});

// --- MCP child reaper ------------------------------------------------------
// Each SDK session binds its own MCP extension, and session_start spawns the
// stdio servers (docsearch_mcp.py). session.dispose() does NOT reap them, so
// every session swap used to leak one child (71 orphans on 2026-12-09, ~800MB).
// Safety net: keep the newest docsearch child, kill anything older than the
// grace window (so an in-flight swap never loses its freshly spawned servers).
const REAP_GRACE_MS = 3 * 60 * 1000;
function mcpChildPids() {
  const out = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      // ppid is field 2, but comm can contain spaces/parens — parse after the last ')'
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      if (ppid !== process.pid) continue;
      if (!readFileSync(`/proc/${entry}/cmdline`, "utf8").includes("docsearch_mcp.py")) continue;
      out.push({ pid: Number(entry), started: statSync(`/proc/${entry}`).mtimeMs });
    } catch { /* process gone mid-scan */ }
  }
  return out.sort((a, b) => b.started - a.started);
}
function reapMcpChildren() {
  const kids = mcpChildPids();
  const cutoff = Date.now() - REAP_GRACE_MS;
  for (const k of kids.slice(1)) { // kids[0] is the newest; never touch it
    if (k.started < cutoff) {
      try { process.kill(k.pid, "SIGTERM"); console.log(`pi-web: reaped leaked MCP child ${k.pid}`); }
      catch { /* already gone */ }
    }
  }
}
setInterval(reapMcpChildren, 60 * 1000).unref();

await boot();
app.listen(PORT, () => {
  console.log(`pi-web listening on :${PORT}, workspace=${WORKSPACE}, sdk=pi@${version}, session=${session?.sessionFile ?? "?"}`);
});