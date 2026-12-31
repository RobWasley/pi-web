#!/usr/bin/env node
// pi-web chat regression suite: everything except the companion (that's probe.mjs).
//
// Boots a throwaway server (its own agent dir and workspace) against a fake
// OpenAI-style model on localhost, so real runs go end to end: no tokens spent,
// no real model or session touched. Two halves run side by side:
//   api      two "devices" over HTTP + SSE: sessions, hand-over, background runs,
//            rename/delete, request checks, settings
//   browser  one real page: sending, unsafe HTML, switching mid-run, sidebar, phone
//
// Usage: npm run test:chat   (node scripts/chat-test.mjs [--port N])   uses ports N..N+1
import { spawn, spawnSync } from "node:child_process";
import { createServer, request } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, readFileSync, existsSync, createWriteStream } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const at = process.argv.indexOf("--port");
const BASE = at >= 0 ? Number(process.argv[at + 1]) : 8101;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end;) { const v = await fn(); if (v) return v; await sleep(60); } return null; };
const results = [];
const check = (name, pass, detail) => results.push({ name, pass: !!pass, detail });
const cleanup = [];

// ---------- the fake model ----------
// "slow N: text" streams N words, one every 100ms. "html" replies with hostile
// markup. "tool" runs a shell command first. "fail" is an API error.
const EVIL = 'Quoted page: <img src=x onerror="window.__xss=1"><script>window.__xss=2</script><a href="javascript:window.__xss=3">x</a><b id="input" style="position:fixed">bold</b>\n\n- [x] done\n\n`code`';
const model = createServer((req, res) => {
  let raw = ""; req.on("data", (d) => { raw += d; });
  req.on("end", async () => {
    const body = JSON.parse(raw || "{}"), last = body.messages?.at(-1);
    const user = body.messages?.filter((m) => m.role === "user").at(-1)?.content;
    const text = typeof user === "string" ? user : (user ?? []).map((c) => c.text ?? "").join("");
    if (text.startsWith("fail")) { await sleep(700); res.writeHead(400, { "content-type": "application/json" }); res.end('{"error":{"message":"fake failure"}}'); return; }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "fake", choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    const names = (body.tools ?? []).map((t) => t.function?.name);
    if (text.startsWith("tool") && last.role === "user" && names.includes("bash")) {
      send({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "sleep 2; echo tool-output" }) } }] });
      send({}, "tool_calls");
    } else {
      const slow = text.match(/^slow (\d+)/);
      const words = slow ? Array.from({ length: Number(slow[1]) }, (_, i) => `w${i} `) : [text.startsWith("html") ? EVIL : `reply to ${text.slice(0, 40)}`];
      for (const w of words) { if (res.destroyed) return; send({ content: w }); if (slow) await sleep(100); }
      send({}, "stop");
    }
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "fake", choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
cleanup.push(() => { model.closeAllConnections(); model.close(); });

// ---------- a throwaway pi-web ----------
const node = [join(homedir(), ".local/share/pi-node/current/bin/node")].find(existsSync) || process.execPath;
async function boot(port) {
  const tmp = mkdtempSync(join(tmpdir(), "piweb-chat-")), agent = join(tmp, "agent"), ws = join(tmp, "ws");
  mkdirSync(join(agent, "sessions"), { recursive: true }); mkdirSync(ws);
  symlinkSync(join(homedir(), ".pi/agent/install"), join(agent, "install"));
  writeFileSync(join(agent, "mcp.json"), JSON.stringify({ mcpServers: { one: { command: "true", enabled: false }, two: { command: "true", enabled: false } } }));
  writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { fake: { baseUrl: `http://127.0.0.1:${model.address().port}/v1`, api: "openai-completions", apiKey: "none",
    models: [{ id: "other", name: "Other", reasoning: false, input: ["text"], contextWindow: 100000, maxTokens: 4000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }, { id: "fake", name: "Fake", reasoning: false, input: ["text"], contextWindow: 100000, maxTokens: 4000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  writeFileSync(join(agent, "piweb.yaml"), "defaults:\n  model: fake/fake\n");
  const log = join(tmp, "server.log"), url = `http://localhost:${port}`;
  let child;
  const start = async () => {
    child = spawn(node, [fileURLToPath(new URL("../server.mjs", import.meta.url))], { env: { ...process.env, PORT: String(port), WORKSPACE: ws, PI_CODING_AGENT_DIR: agent }, stdio: ["ignore", "pipe", "pipe"] });
    for (const s of [child.stdout, child.stderr]) s.pipe(createWriteStream(log, { flags: "a" }));
    if (!await until(() => fetch(`${url}/api/health`).then((r) => r.ok, () => false), 25000)) throw new Error("server never became healthy:\n" + readFileSync(log, "utf8").slice(-800));
  };
  const stop = () => new Promise((r) => { child.once("exit", r); child.kill(); });
  await start();
  cleanup.push(async () => { await stop(); rmSync(tmp, { recursive: true, force: true }); });
  return { url, port, start, stop, log: () => readFileSync(log, "utf8") };
}

// ---------- a pretend device ----------
function device(srv, cid) {
  const events = [], stop = new AbortController();
  const call = async (path, body, method = body === undefined ? "GET" : "POST", headers = {}) => {
    const r = await fetch(srv.url + path, { method, headers: { "x-client-id": cid, ...(body !== undefined && { "content-type": "application/json" }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, ...(await r.json().catch(() => ({}))) };
  };
  return {
    call, events, state: () => call("/api/state"), close: () => stop.abort(),
    async listen() {
      const r = await fetch(`${srv.url}/api/events?cid=${cid}`, { signal: stop.signal });
      (async () => { let buf = ""; for await (const c of r.body) { buf += Buffer.from(c); let i; while ((i = buf.indexOf("\n\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2); if (l.startsWith("data: ")) events.push(JSON.parse(l.slice(6))); } } })().catch(() => {});
      return this;
    },
    saw: (fn, ms) => until(() => events.find(fn), ms),
    say: (text) => call("/api/prompt", { text }),
    idle: () => until(async () => { const s = await call("/api/state"); return !s.busy && s; }),
  };
}
const settled = (m) => m.type === "event" && m.event.type === "agent_settled";
const chat = (st) => (st?.messages ?? []).filter((m) => m.role !== "system");   // pi puts its system message first
const textOf = (m) => (m.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("");
// fetch won't send a made-up Host, so ask by hand
const raw = (port, path, headers, method = "GET") => new Promise((r) => request({ port, host: "127.0.0.1", path, method, headers }, (res) => { res.resume(); r(res.statusCode); }).end());

async function api() {
  const srv = await boot(BASE);
  const a = await device(srv, "dev-a").listen(), b = await device(srv, "dev-b").listen();

  // a whole run
  const s1 = (await a.state()).sessionId;
  await a.say("alpha"); await a.saw(settled);
  let st = await a.idle();
  check("run: prompt in, reply out", chat(st).length === 2 && textOf(chat(st)[1]) === "reply to alpha", JSON.stringify(st.messages).slice(0, 300));
  const upd = a.events.filter((m) => m.event?.type === "message_update");
  check("run: stream carries only what's new", upd.length > 0 && upd.every((m) => !m.event.message && !m.event.assistantMessageEvent.partial));
  const p1 = st.sessions.find((s) => s.id === s1)?.path;

  // opening an old chat only opens it
  await a.call("/api/model", { provider: "fake", id: "other" });
  const before = readFileSync(p1, "utf8");
  await a.call("/api/sessions/new", {}); const fresh = (await a.state()).model.id;
  await a.call("/api/sessions/open", { path: p1 });
  check("sessions: an old chat keeps its model, and isn't written to", (await a.state()).model.id === "other" && fresh === "fake" && readFileSync(p1, "utf8") === before, fresh);
  check("run: a page that fell behind can't send to the wrong chat", (await a.call("/api/prompt", { text: "x", sessionId: "older" })).conflict === "stale");
  const junk = await fetch(`${srv.url}/api/prompt`, { method: "POST", headers: { "content-type": "application/json" }, body: "{bad" });
  check("server: malformed requests get a plain error", junk.status === 400 && !/node_modules/.test(await junk.text()));

  // several first requests at once share one session
  const c = device(srv, "dev-c");
  const first = await Promise.all([c.state(), c.call("/api/stats"), c.state()]);
  check("sessions: simultaneous first requests share one", first.every((r) => r.status === 200 && r.sessionId === first[0].sessionId), JSON.stringify(first.map((r) => [r.status, r.sessionId])));

  // rename the one that was clicked, open or not
  await a.call("/api/sessions/new", {}); await a.say("beta"); await a.saw((m) => settled(m) && a.events.filter(settled).length === 2); st = await a.idle();
  const s2 = st.sessionId;
  await a.call("/api/sessions/rename", { id: s1, name: "First" });
  const names = Object.fromEntries((await a.state()).sessions.map((s) => [s.id, s.name]));
  check("rename: changes the chosen session only", names[s1] === "First" && !names[s2], JSON.stringify(names));
  check("rename: every device hears about it", await b.saw((m) => m.type === "sessions" && m.sessions.some((s) => s.name === "First")));
  check("rename: unknown session is refused", (await a.call("/api/sessions/rename", { id: "nope", name: "x" })).status === 404);

  // one session, two devices
  const p2 = st.sessions.find((s) => s.id === s2).path;
  let r = await b.call("/api/sessions/open", { path: p2 });
  check("hand-over: asks before taking an open session", r.status === 409 && r.conflict === "holder", JSON.stringify(r));
  await a.say("slow 25"); await a.saw((m) => m.event?.type === "message_update" && a.events.indexOf(m) > a.events.findLastIndex(settled));
  r = await b.call("/api/sessions/open", { path: p2, force: true });
  const [sa, sb] = [await a.state(), await b.state()];
  check("hand-over: the run moves, the other device gets a new session", r.ok && sb.sessionId === s2 && sb.busy && sa.sessionId !== s2 && !sa.busy, JSON.stringify([r, sa.sessionId, sa.busy, sb.sessionId, sb.busy]));
  check("hand-over: joins mid-reply with the text so far", /^w0 /.test(textOf(sb.partial ?? {})), JSON.stringify(sb.partial));
  check("hand-over: the other device is told why", await a.saw((m) => m.type === "switched" && m.notice));
  await b.saw(settled, 15000); st = await b.idle();
  check("hand-over: nothing lost", textOf(st.messages.at(-1)).trim().split(" ").length === 25, textOf(st.messages.at(-1)));

  // switch away mid-run: it carries on, and says when it's done
  a.events.length = 0;
  await a.call("/api/sessions/open", { path: p1 }); await a.say("slow 15");
  await a.call("/api/sessions/new", {});               // straight away: the run has barely begun
  const now = await a.state();
  check("background: run carries on after switching away", now.sessionId !== s1 && now.activity.running.includes(s1), JSON.stringify(now.activity));
  const done = await a.saw((m) => m.type === "background", 10000);
  check("background: owner is told when it's done", done?.id === s1 && done.status === "done" && done.name === "First", JSON.stringify(done));
  check("background: marked unread for its owner only", (await a.state()).activity.finished[s1] === "done" && !(await b.state()).activity.finished[s1]);
  await a.call("/api/sessions/open", { path: p1 }); st = await a.state();
  check("background: whole reply saved, mark cleared", textOf(st.messages.at(-1)).includes("w14") && !st.activity.finished[s1], textOf(st.messages.at(-1)));
  // come back while it's still going
  a.events.length = 0; await a.say("slow 25"); await sleep(400); await a.call("/api/sessions/new", {}); await sleep(300);
  await a.call("/api/sessions/open", { path: p1 }); st = await a.state();
  check("background: going back rejoins the same run", st.sessionId === s1 && st.busy);
  await a.call("/api/stop", {}); st = await a.idle();
  check("stop: ends the run, keeps what was written", st && /w0/.test(textOf(st.messages.at(-1))));
  await a.say("fail please"); await sleep(100); await a.call("/api/sessions/new", {});
  const bad = await a.saw((m) => m.type === "background" && m.status === "error", 30000);
  check("background: a failed run is reported as failed", bad?.id === s1, JSON.stringify(a.events.filter((m) => m.type === "background")));

  // edit & fork
  await a.say("one"); await a.saw(settled); st = await a.idle();
  await a.call("/api/edit-resend", { entryId: chat(st)[0].entryId, text: "two" });
  st = await until(async () => { const x = await a.state(); return !x.busy && textOf(x.messages.at(-1) ?? {}) === "reply to two" && x; });
  check("edit: resends from that point", chat(st).length === 2, JSON.stringify(st?.messages)?.slice(0, 300));
  const forkedFrom = st.sessionId;
  r = await a.call("/api/sessions/fork", { entryId: chat(st)[0].entryId }); st = await a.state();
  check("fork: a new session up to that message", r.ok && st.sessionId !== forkedFrom && chat(st).length === 0);

  // delete
  await b.call("/api/sessions/open", { path: p2 });
  r = await a.call(`/api/sessions/${s2}`, undefined, "DELETE");
  check("delete: asks when another device has it open", r.status === 409 && r.conflict === "holder");
  r = await a.call(`/api/sessions/${s2}?force=1`, undefined, "DELETE");
  st = await b.state();
  check("delete: forced, the other device moves on", r.ok && !existsSync(p2) && st.sessionId && st.sessionId !== s2);

  // settings
  await a.call("/api/settings", { mcp: { servers: [] } });
  check("settings: no MCP servers means none", JSON.stringify((await a.call("/api/settings")).mcp.selected) === "[]");
  await a.call("/api/settings", { mcp: { servers: ["one", "two"] } });
  check("settings: all MCP servers means all", (await a.call("/api/settings")).mcp.selected === null);

  // who may call
  const host = `localhost:${srv.port}`;
  const post = (h) => raw(srv.port, "/api/ping", { host, "content-length": 0, ...h }, "POST");
  check("access: another website is refused", await post({ origin: "https://evil.example" }) === 403 && await post({ origin: "null" }) === 403 && await post({ origin: `http://localhost:${srv.port + 1}` }) === 403);
  check("access: our own page and plain tools are not", await post({ origin: `http://${host}` }) === 200 && await post({}) === 200);
  check("access: unknown names are refused, LAN ones aren't", await raw(srv.port, "/", { host: "evil.example" }) === 403 && await raw(srv.port, "/", { host: "192.168.1.5:8091" }) === 200 && await raw(srv.port, "/", { host: "pi.local" }) === 200);
  await a.call("/api/settings", { server: { allowedHosts: ["pi.example.net"] } });
  check("access: a listed name works, behind an https proxy too", await raw(srv.port, "/api/ping", { host: "pi.example.net", origin: "https://pi.example.net", "content-length": 0 }, "POST") === 200);
  check("access: only session files can be opened", (await a.call("/api/sessions/open", { path: join(p1, "../../../../../x.jsonl") })).status === 400);

  // restart: each device gets its own session back
  await a.call("/api/sessions/open", { path: p1 });
  a.close(); b.close(); await srv.stop(); await srv.start();
  check("restart: a device gets its own session back", (await a.state()).sessionId === s1);
  check("server: no crashes in the log", !/unhandled|TypeError|ReferenceError/i.test(srv.log()), srv.log().match(/.*(unhandled|TypeError|ReferenceError).*/i)?.[0]);
}

async function browser() {
  const srv = await boot(BASE + 1);
  const bin = [process.env.AGENT_BROWSER, join(homedir(), ".local/bin/agent-browser")].find((p) => p && existsSync(p)) || "agent-browser";
  // async, so the fake model (in this process) can answer while the page waits
  const ab = (...args) => new Promise((done) => { const c = spawn(bin, ["--session", "piweb-chat", ...args]); let o = ""; c.stdout.on("data", (d) => { o += d; }); c.stderr.on("data", (d) => { o += d; }); c.on("close", () => done(o)); });
  cleanup.push(() => { spawnSync(bin, ["--session", "piweb-chat", "close"]); });
  const ev = async (code) => {
    const out = (await ab("eval", `(async()=>{const $=(s)=>document.querySelector(s),wait=(ms)=>new Promise(r=>setTimeout(r,ms));
      const until=async(f,ms=9000)=>{for(const e=Date.now()+ms;Date.now()<e;){const v=await f();if(v)return v;await wait(50);}return null;};
      const {app}=await import('/js/store.js');const say=async(t)=>{const i=$('#input');i.value=t;i.dispatchEvent(new Event('input'));$('#send-btn').click();};
      const idle=()=>until(()=>!app.isBusy);const items=()=>[...document.querySelectorAll('.session-item')];const item=(t)=>items().find(x=>x.querySelector('.title').textContent.includes(t));
      const last=()=>[...document.querySelectorAll('.msg.assistant')].pop();${code}})()`)).trim();
    let v; try { v = JSON.parse(out); if (typeof v === "string") v = JSON.parse(v); } catch { throw new Error(`eval failed: ${out.slice(0, 400)}`); }
    return v;
  };
  await ab("open", srv.url); await ab("set", "viewport", "1300", "800");

  const x = await ev(`const o={};await until(()=>app.state);say('html');await until(()=>last()?.textContent.includes('bold'));await idle();await wait(400);
    const m=last();o.ran=window.__xss??null;o.bold=!!m.querySelector('b');o.clean=!m.querySelector('script,[onerror],[id],a[href^=javascript],b[style]');o.md=!!m.querySelector('code')&&!!m.querySelector('input[type=checkbox]');o.html=m.innerHTML.slice(0,400);return o;`);
  check("page: code hidden in a reply can't run", x.ran === null && x.clean, JSON.stringify(x));
  check("page: ordinary formatting still works", x.bold && x.md, JSON.stringify(x));

  const t = await ev(`const o={};say('tool');const d=await until(()=>$('details.block.tool .result.running'));o.ran=!!d;o.end=!!await until(()=>last()?.textContent.includes('reply to tool'));await idle();
    o.out=!![...document.querySelectorAll('details.block.tool')].find(x=>x.textContent.includes('tool-output'));return o;`);
  check("page: tool calls show and finish", t.ran && t.out && t.end, JSON.stringify(t));

  const e = await ev(`const o={};await wait(500);const {renderTranscript}=await import('/js/transcript.js');const n=document.querySelectorAll('.msg').length;
    $('.msg.user:last-of-type .edit-btn, .msg.user .edit-btn').click();await wait(100);[...document.querySelectorAll('.edit-row button')].pop().click();await wait(100);
    o.kept=last().textContent.includes('reply to tool');o.state=app.state.messages.length;return o;`);
  check("page: cancelling an edit keeps the latest messages", e.kept && e.state >= 5, JSON.stringify(e));

  const g = await ev(`const o={};say('slow 30');await until(()=>last()?.textContent.includes('w5'));$('#new-chat').click();await until(()=>!$('.msg'));
    o.glyph=!!await until(()=>item('html')?.querySelector('.sg-run'));item('html').click();await until(()=>last()?.textContent.includes('w5'));
    const txt=()=>last().querySelector('.markdown')?.textContent??'';o.rejoined=txt().startsWith('w0 ');o.grew=!!await until(()=>txt().includes('w20'));o.order=/w0 w1 w2 w3.*w18 w19 w20/.test(txt());o.busy=app.isBusy;
    $('#new-chat').click();const toast=await until(()=>$('.note.done'));o.toast=toast?.textContent??null;o.mark=!!item('html')?.querySelector('.sg-done');
    toast?.querySelector('.note-action').click();o.opened=!!await until(()=>last()?.textContent.includes('w29'));o.cleared=!item('html').querySelector('.sg-done');return o;`);
  check("page: switch away mid-run and back, reply intact", g.glyph && g.rejoined && g.grew && g.order && g.busy, JSON.stringify(g));
  check("page: a finished background run offers to open", /finished/.test(g.toast ?? "") && g.mark && g.opened && g.cleared, JSON.stringify(g));

  const n = await ev(`const o={};$('#new-chat').click();await until(()=>!$('.msg'));say('second chat');await until(()=>last()?.textContent.includes('reply to second'));await idle();await until(()=>item('second chat'));
    window.prompt=()=>'Renamed one';item('html').querySelector('[aria-label="Rename session"]').click();o.renamed=!!await until(()=>item('Renamed one'));o.other=!!item('second chat')?.classList.contains('active');o.title=$('#session-title').textContent;return o;`);
  check("page: rename changes the session you clicked", n.renamed && n.other && n.title === "second chat", JSON.stringify(n));

  // the server moved on and this page missed it
  const w = await ev(`const o={},shown=app.state.sessionId;app.state.sessionId='missed';say('stray');o.told=!!await until(()=>$('.msg.error')?.textContent.includes('Not sent'));o.back=app.state.sessionId===shown;
    o.sent=[...document.querySelectorAll('.msg.user')].some(x=>x.textContent.includes('stray'));$('.retry-btn').click();o.retry=!!await until(()=>last()?.textContent.includes('reply to stray'));await idle();
    const {applyState}=await import('/js/apply.js');applyState({...app.state,build:'newer'});o.update=!!await until(()=>[...document.querySelectorAll('.note')].find(x=>x.textContent.includes('updated')));return o;`);
  check("page: a missed switch is caught before sending", w.told && w.back && !w.sent && w.retry, JSON.stringify(w));
  check("page: says when pi-web has been updated", w.update, JSON.stringify(w));

  // another device takes the session this page has open
  const phone = device(srv, "phone"); const path = (await phone.state()).sessions.find((s) => s.firstMessage === "second chat").path;
  await phone.call("/api/sessions/open", { path, force: true });
  const h = await ev(`return {note:(await until(()=>[...document.querySelectorAll('.note')].find(x=>x.textContent.includes('another device'))))?.textContent??null,empty:!$('.msg')};`);
  check("page: told when a session moves to another device", h.note && h.empty, JSON.stringify(h));

  const s = await ev(`const o={};$('#settings-btn').click();await until(()=>$('#set-hosts'));o.ticks=[...document.querySelectorAll('.set-mcp-item input')].every(x=>x.checked);document.querySelectorAll('.set-mcp-item input').forEach(x=>x.checked=false);
    $('#set-hosts').value='pi.example.net';$('#settings-save').click();await until(()=>$('#settings-msg').textContent.startsWith('Saved'));await until(()=>$('#settings-overlay').classList.contains('hidden'));
    $('#settings-btn').click();await until(()=>!$('#settings-overlay').classList.contains('hidden')&&$('#set-hosts'));await wait(300);o.none=![...document.querySelectorAll('.set-mcp-item input')].some(x=>x.checked);o.host=$('#set-hosts').value;$('#settings-close').click();return o;`);
  check("page: settings remember no servers and extra addresses", s.ticks && s.none && s.host === "pi.example.net", JSON.stringify(s));

  await ab("set", "viewport", "390", "800");
  const v = await ev(`const {toast}=await import('/js/toast.js');toast('“A long session name that goes on for quite a while” finished in 2m 10s',{kind:'done',action:'open',onAction(){}});await wait(200);
    const b=$('.note:last-child').getBoundingClientRect();return {fits:b.left>=0&&b.right<=innerWidth,page:document.documentElement.scrollWidth<=innerWidth+1};`);
  check("page: phone layout holds", v.fits && v.page, JSON.stringify(v));
  const px = await ev(`const {setPixelMode}=await import('/js/pixel.js');const {toast}=await import('/js/toast.js');setPixelMode(true);toast('hello',{kind:'done'});await wait(500);
    const c=getComputedStyle($('.note:last-child'));const o={seen:c.opacity==='1'&&c.display!=='none'};setPixelMode(false);window.dispatchEvent(new CustomEvent('piweb-achievement',{detail:{id:'x',name:'x',desc:'x',grid:['b']}}));await wait(200);o.plain=!$('#toast-wrap .toast:last-child')?.textContent.includes('xx');return o;`);
  check("page: notes show in pixel mode too", px.seen, JSON.stringify(px));
  const errs = (await ab("errors")).split("\n").filter((l) => l.trim() && !/favicon/i.test(l));
  check("page: no console errors", !errs.length, errs.slice(0, 3).join(" | "));
}

const run = async (name, fn) => { try { await fn(); } catch (e) { check(`${name} finished`, false, e.stack?.slice(0, 500)); } };
await Promise.all([run("api", api), run("browser", browser)]);
for (const c of cleanup.reverse()) await c();
for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.pass ? "" : `  ${r.detail ?? ""}`}`);
const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
