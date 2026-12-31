// Live sessions. A LiveSession is one session file open in memory, with its run
// state, its MCP child processes and the client (browser) currently showing it.
//
// The rule everything here serves: one session file, one LiveSession. Two of them
// on the same file is the documented way to corrupt it. So a session is never
// opened twice; it is handed over, mid-run if need be:
//   - switch away while it's running  → it carries on in the background
//   - open one that's running or held → the live object moves to you
import { readdirSync, readFileSync, statSync } from "node:fs";

const lives = new Set();

export class LiveSession {
  constructor(owner) {
    this.owner = owner;          // client id it belongs to (kept while in the background)
    this.client = null;          // the client showing it; null = in the background
    this.session = null;
    this.busy = false;           // a run is on (between the SDK's agent_start and agent_settled)
    this.jobs = 0;               // prompts and compactions handed over and not finished
    this.partial = null;         // the reply being written right now
    this.failed = false;
    this.startedAt = Date.now(); // stamped before the SDK spawns this session's children
    this.runStartedAt = null;
    this.children = new Map();   // pid -> started
    this.closed = false;
    lives.add(this);
  }
  // a prompt just handed over counts, or switching away in that instant would lose it
  get active() { return this.busy || this.jobs > 0; }
  get path() { return this.session?.sessionFile ?? null; }

  bind(session, onEvent) {
    this.unsubscribe?.();
    this.session = session;
    this.unsubscribe = session.subscribe((event) => {
      if (event.type === "agent_start") { this.busy = true; this.failed = false; this.runStartedAt = Date.now(); }
      if (event.type === "message_end" && event.message?.role === "assistant") this.failed = event.message.stopReason === "error";
      if (event.type === "message_update") this.partial = event.message ?? this.partial;
      if (event.type === "message_end" || event.type === "agent_settled") this.partial = null;
      if (event.type === "agent_settled") this.busy = false;
      onEvent(this, event);
    });
  }

  async during(job) {
    this.jobs++;
    try { return await job(this.session); }
    catch (err) { this.failed = true; throw err; }
    finally { this.jobs--; }
  }

  async close({ abort = false } = {}) {
    if (this.closed) return;
    this.closed = true;
    lives.delete(this);
    if (abort && this.active) { try { await this.session?.abort?.(); } catch { /* going anyway */ } }
    this.unsubscribe?.();
    for (const pid of this.children.keys()) kill(pid, "of a closed session");
    this.children.clear();
    try { await this.session?.dispose(); } catch { /* going anyway */ }
  }
}

export const allLive = () => [...lives];
export const liveFor = (path) => allLive().find((l) => path && l.path === path) ?? null;

// ---- one at a time ----
// Opening, switching and deleting all look at who holds what and then act on it
// after an await; run them strictly in turn so two can't pick the same file.
// Normally milliseconds each; one that hangs only holds the others up so long.
const TURN_MAX_MS = 30_000;
let tail = Promise.resolve();
export function inTurn(fn) {
  const run = tail.then(fn);
  tail = Promise.race([run.catch(() => {}), tail.then(() => new Promise((r) => setTimeout(r, TURN_MAX_MS).unref()))]);
  return run;
}

// ---- MCP children ----
// Each session's MCP extension spawns stdio servers (docsearch_mcp.py) that
// session.dispose() does not reap (71 orphans / ~800MB on 2026-12-09). They are
// all children of this process, so each new one is put down to the most recently
// started session, and dies with it.
const STRAY_MAX_AGE_MS = 30 * 60 * 1000;

function kill(pid, why) {
  try { process.kill(pid, "SIGTERM"); console.log(`pi-web: reaped MCP child ${pid} ${why}`); } catch { /* already gone */ }
}

function mcpChildren() {
  const out = [];
  let pids; try { pids = readdirSync("/proc"); } catch { return out; }
  for (const entry of pids) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      // ppid is field 2, but comm can contain spaces/parens: parse after the last ')'
      if (Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]) !== process.pid) continue;
      if (!readFileSync(`/proc/${entry}/cmdline`, "utf8").includes("docsearch_mcp.py")) continue;
      out.push({ pid: Number(entry), started: statSync(`/proc/${entry}`).mtimeMs });
    } catch { /* process gone mid-scan */ }
  }
  return out;
}

export function claimChildren() {
  const found = mcpChildren(), alive = new Set(found.map((k) => k.pid));
  const owned = new Set();
  for (const l of lives) for (const pid of l.children.keys()) alive.has(pid) ? owned.add(pid) : l.children.delete(pid);
  for (const k of found) {
    if (owned.has(k.pid)) continue;
    const best = allLive().filter((l) => l.startedAt <= k.started + 1000).sort((a, b) => b.startedAt - a.startedAt)[0];
    if (best) best.children.set(k.pid, k.started);
    else if (Date.now() - k.started > STRAY_MAX_AGE_MS) kill(k.pid, "nobody claimed");
  }
}
