#!/usr/bin/env node
// pi-web companion regression suite.
//
// Boots a throwaway server on a spare port (isolated agent dir, no Telegram
// poller), drives headless Chrome through the companion's checks and exits
// non-zero on any failure:
//
//   mechanics — sleep cycle gates + capped nap + cooldown, idle acts
//               (feedFish, pace, tendPlants, windowWatch, doodle, coffeeBreak),
//               doorway halves, tree depth pair, memory shelves, session
//               achievements, clickable furniture, level-up pop-in
//   weather   — seeded Open-Meteo readings rendered over the garden
//               (rain streaks + puddles, snow flakes, frost sparkle, clear)
//   hygiene   — no console errors, no mobile overflow
//
// Usage:  npm run probe            (node scripts/probe.mjs [--port N] [--keep])
// Needs:  the agent-browser CLI on PATH (see the browser-check skill) and a
//         node 22+ on the box for the server (PROBE_NODE overrides discovery).
// Each in-page payload stays well under the CDP evaluate timeout, so the
// suite runs as a chain of small evals against one page load.

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, symlinkSync, writeFileSync, readFileSync, existsSync, createWriteStream } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const portArg = argv.indexOf("--port");
const PORT = portArg >= 0 ? Number(argv[portArg + 1]) : 8093;
const KEEP = argv.includes("--keep");

const bin = [process.env.AGENT_BROWSER, join(homedir(), ".local/bin/agent-browser")]
  .find((p) => p && existsSync(p)) || "agent-browser";

// The pi SDK needs a modern node (globSync et al): prefer a pi-node install
// over whatever node happens to be running this script.
const nodeBin = process.env.PROBE_NODE
  || [join(homedir(), ".local/share/pi-node/current/bin/node")].find(existsSync)
  || process.execPath;

const tmp = mkdtempSync(join(tmpdir(), "piweb-probe-"));
const agentDir = join(tmp, "agent");
mkdirSync(join(agentDir, "sessions"), { recursive: true });
try { symlinkSync(join(homedir(), ".pi/agent/install"), join(agentDir, "install")); } catch { /* optional */ }
writeFileSync(join(agentDir, "mcp.json"), "{}");          // no MCP servers, no second poller

const logPath = join(tmp, "server.log");
const server = spawn(nodeBin, [join(fileURLToPath(new URL("..", import.meta.url)), "server.mjs")], {
  env: { ...process.env, PORT: String(PORT), PI_CODING_AGENT_DIR: agentDir },
  stdio: ["ignore", "pipe", "pipe"],
});
server.stdout.pipe(createWriteStream(logPath));
server.stderr.pipe(createWriteStream(logPath));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const session = "piweb-probe";
const ab = (...args) => spawnSync(bin, ["--session", session, ...args], { encoding: "utf8", timeout: 120000 });
const ev = (code) => {
  const r = ab("eval", code);
  const lines = (r.stdout || "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("✓"));
  const joined = lines.join("\n");            // object results print pretty-printed
  if (!joined) throw new Error("eval failed: " + (r.stderr || r.stdout || "").slice(0, 400));
  let v;
  try { v = JSON.parse(joined); } catch { throw new Error("eval failed: " + joined.slice(0, 300)); }
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { /* plain string result */ } }
  return v;
};

const results = [];
const check = (name, pass, detail = "") => results.push({ name, pass: !!pass, detail });

async function waitForHealth() {
  for (let i = 0; i < 40; i++) {
    const r = spawnSync("curl", ["-s", "--max-time", "2", `http://localhost:${PORT}/api/health`], { encoding: "utf8" });
    if ((r.stdout || "").includes('"status":"ok"')) return true;
    await sleep(500);
  }
  return false;
}

// ---------- in-page helpers, injected once per page load ----------
const SETUP = `
(async () => {
  const m = await import('/js/pet.js');
  const g = await import('/js/game.js');
  const e = window.__bread;
  const c = document.getElementById('pet-canvas');
  const ctx = c.getContext('2d');
  const rgb = (h) => [parseInt(h.slice(1,3),16), parseInt(h.slice(3,5),16), parseInt(h.slice(5,7),16)];
  const count = (x,y,w,h,hex) => { const [R,G,B]=rgb(hex); const d=ctx.getImageData(x,y,w,h).data; let n=0; for(let i=0;i<d.length;i+=4) if(d[i]===R&&d[i+1]===G&&d[i+2]===B) n++; return n; };
  window.__p = {m, g, e, c, ctx, count};
  window.__park = (x) => { e.nextWanderAt = Date.now()+1e9; e.walking = false; e.xF = x; e.lastActivityAt = Date.now(); };
  return {art: c.width};
})()`;

async function loadPage(seed) {
  ab("open", `http://localhost:${PORT}/`);
  await ev(`localStorage.setItem('piweb-pixel-mode','1'); localStorage.setItem('piweb-bread','1');
    localStorage.setItem('piweb-game', JSON.stringify({v:1,xp:2400}));
    ${seed ? `localStorage.setItem('piweb-weather', ${seed});` : "localStorage.removeItem('piweb-weather');"}
    'seeded'`);
  ab("eval", "location.reload(); 'r'");
  await sleep(2500);
  ab("set", "viewport", "1600", "900");
  await ev(SETUP);
}

try {
  if (!await waitForHealth()) throw new Error("server never became healthy:\n" + readFileSync(logPath, "utf8").slice(-800));

  // ---------- mechanics (neutral weather), as a chain of small evals ----------
  await loadPage(null);
  const mech = {};
  Object.assign(mech, ev(`
  (async () => {
    const e = window.__bread; const park = window.__park;
    const now = () => Date.now(); const out = {};
    park(30); await new Promise(r=>setTimeout(r,300));
    e.lastActivityAt = now()-60000; e.lastWakeAt = 0;
    await new Promise(r=>setTimeout(r,150)); out.sleep60 = e.computeScene(now());
    e.lastActivityAt = now()-95000;
    await new Promise(r=>setTimeout(r,150)); out.sleep95 = e.computeScene(now());
    let bub = null; const oldB = e.onBubble; e.onBubble = (t) => { bub = t; oldB?.(t); };
    e.napStartedAt = now()-200000; e.napLen = 0;
    await new Promise(r=>setTimeout(r,300));
    out.napWake = e.computeScene(now()) !== "sleep" && now()-e.lastWakeAt < 2000;
    out.napBubble = Boolean(bub); e.onBubble = oldB;
    e.lastActivityAt = now()-95000;
    await new Promise(r=>setTimeout(r,150)); out.cooldown = e.computeScene(now()) !== "sleep";
    return out;
  })()`));
  Object.assign(mech, ev(`
  (async () => {
    const e = window.__bread; const park = window.__park;
    const now = () => Date.now(); const out = {};
    park(20); e.act = {type:'feedFish', phase:'toBowl', until:now()+30000}; e.beginWalk(27);
    let dart = false, crumb = false;
    for (let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,100));
      if (e.fishUntil > now()) dart = true;
      if (e.crumbs.some(c => c.col === '#f6d8a4')) crumb = true;
      if (dart && crumb) break; }
    out.feedFish = dart && crumb;
    await new Promise(r=>setTimeout(r,2500)); out.feedFishDone = e.act === null;
    park(50); e.act = {type:'pace', phase:'toA', targetA:38, targetB:62, home:50, until:now()+30000}; e.beginWalk(38);
    const seq = [];
    for (let i=0;i<30;i++){ await new Promise(r=>setTimeout(r,250)); if (e.act){ if (seq[seq.length-1] !== e.act.phase) seq.push(e.act.phase); } else break; }
    out.pace = seq.join('>') === 'toA>pauseA>toB>pauseB>toHome' && e.act === null;
    return out;
  })()`));
  Object.assign(mech, ev(`
  (async () => {
    const e = window.__bread; const park = window.__park;
    const now = () => Date.now(); const out = {};
    park(35); e.act = {type:'tendPlants', phase:'toPlant', until:now()+30000}; e.beginWalk(39);
    await new Promise(r=>setTimeout(r,3000));
    out.tend = e.act?.phase === 'tending' && e.sparkles.length > 0; e.act = null;
    let wb = null; const oldB = e.onBubble; e.onBubble = (t) => { wb = t; oldB?.(t); };
    park(45); e.act = {type:'windowWatch', phase:'toWindow', until:now()+30000}; e.beginWalk(48);
    for (let i=0;i<50 && !wb;i++) await new Promise(r=>setTimeout(r,200));
    out.windowWatch = e.act?.phase === 'watching' && Boolean(wb); e.onBubble = oldB; e.act = null;
    return out;
  })()`));
  Object.assign(mech, ev(`
  (async () => {
    const e = window.__bread; const park = window.__park;
    const now = () => Date.now(); const out = {};
    park(235); e.act = {type:'doodle', phase:'toBoard', until:now()+30000}; e.beginWalk(263);
    await new Promise(r=>setTimeout(r,5000));
    out.doodle = e.act?.phase === 'drawing' && e.sitting && window.__p.count(263,3,12,6,'#cfe9ff') > 0;
    e.act = null; e.sitting = false;
    return out;
  })()`));
  Object.assign(mech, ev(`
  (async () => {
    const e = window.__bread; const park = window.__park;
    const now = () => Date.now(); const out = {};
    park(230); e.act = {type:'coffeeBreak', phase:'toMachine', until:now()+30000}; e.beginWalk(255);
    let amber = false;
    for (let i=0;i<60;i++){ await new Promise(r=>setTimeout(r,120));
      if (e.act?.phase === 'brewing' && window.__p.count(246,10,1,1,'#ffd166') > 0) amber = true;
      if (amber && e.act?.phase === 'sipping') break; }
    out.coffee = amber && e.crumbs.some(c => c.col === '#ffffff' && c.y < 16);
    await new Promise(r=>setTimeout(r,2200)); out.coffeeBack = e.act?.phase === 'back'; e.act = null;
    return out;
  })()`));
  Object.assign(mech, ev(`
  (async () => {
    const {m, e, count} = window.__p; const park = window.__park;
    const now = () => Date.now(); const out = {};
    park(30); await new Promise(r=>setTimeout(r,250));
    out.door = count(84,5,6,17,'#14161f') === 102 && count(82,4,2,18,'#5a4632') === 36
      && count(90,5,2,17,'#3a3f47') === 33 && count(90,13,1,1,'#ffd166') === 1
      && count(92,4,2,18,'#5a4632') === 36 && count(239,5,2,17,'#3a3f47') === 33;
    e.xF = 80; await new Promise(r=>setTimeout(r,250));
    out.doorCross = count(90,5,2,17,'#3a3f47') === 33 && count(90,5,2,17,'#f6d8a4') === 0;
    park(30);
    out.trees = count(132,2,4,1,'#4a6e35') === 4 && count(105,2,4,1,'#5d8a3c') === 4
      && count(104,3,3,1,'#7aa854') === 3;
    m.setSessionStats({sessionId:'sh', contextUsage:{percent:0}, turns:0, compactions:1});
    await new Promise(r=>setTimeout(r,250)); const s1 = count(63,6,9,7,'#a45d25');
    m.setSessionStats({sessionId:'sh', contextUsage:{percent:0}, turns:0, compactions:3});
    await new Promise(r=>setTimeout(r,250)); const s3 = count(63,6,9,7,'#a45d25');
    m.setSessionStats({sessionId:'sh', contextUsage:{percent:0}, turns:0, compactions:5});
    await new Promise(r=>setTimeout(r,250)); const s5 = count(63,6,9,7,'#a45d25');
    out.shelves = s1 === 2 && s3 === 6 && s5 === 10;
    return out;
  })()`));
  Object.assign(mech, ev(`
  (async () => {
    const {m, g, e, count} = window.__p; const park = window.__park;
    const now = () => Date.now(); const out = {};
    m.setSessionStats({sessionId:'ach', contextUsage:{percent:95}, turns:100, compactions:5});
    await new Promise(r=>setTimeout(r,300));
    const ach = g.getGameState().achievements;
    out.achievements = !!(ach.hoarder && ach.kondo && ach.marathon && ach.fullhouse);
    park(100); const r = window.__p.c.getBoundingClientRect();
    const tap = (x,y,id) => window.__p.c.dispatchEvent(new PointerEvent('pointerdown', {clientX:r.left+x*4, clientY:r.top+y*4, pointerId:id, bubbles:true}));
    tap(30,12,1); out.tapFish = e.fishUntil > now();
    tap(56,17,2); out.tapTv = e.tvUntil > now();
    const b1 = e.crumbs.length; tap(76,17,3); const fire = e.crumbs.length - b1;
    const ox = 88 + Math.max(88, window.__p.c.width - 176);
    const b2 = e.crumbs.length; tap(ox+24,17,4); const cool = e.crumbs.length - b2;
    const b3 = e.crumbs.length; tap(10,18,5); const bed = e.crumbs.length - b3;
    out.taps = out.tapFish && out.tapTv && fire >= 5 && cool >= 4 && bed >= 2;
    park(30); const c0 = e.crumbs.length;
    window.dispatchEvent(new CustomEvent('piweb-xp', {detail:{amount:50, total:2450, level:5, leveledUp:true}}));
    await new Promise(r=>setTimeout(r,300));
    out.levelPop = e.crumbs.length > c0 && (e.airborne || e.jumpY > 0);
    return out;
  })()`));
  check("sleep: 60s idle stays awake", mech.sleep60 === "idle");
  check("sleep: 95s idle naps", mech.sleep95 === "sleep");
  check("sleep: expired nap self-wakes", mech.napWake);
  check("sleep: wake yawn bubbles", mech.napBubble);
  check("sleep: cooldown after waking", mech.cooldown);
  check("act: feedFish tosses + fish darts", mech.feedFish && mech.feedFishDone);
  check("act: pace runs full sequence", mech.pace);
  check("act: tendPlants sparkles", mech.tend);
  check("act: windowWatch comments", mech.windowWatch);
  check("act: doodle hunches + strokes", mech.doodle);
  check("act: coffeeBreak brews + sips + carries", mech.coffee && mech.coffeeBack);
  check("doors: knob-split halves probed", mech.door);
  check("doors: leaf opaque mid-crossing", mech.doorCross);
  check("trees: depth pair (muted far / vivid near)", mech.trees);
  check("shelves: compaction boxes 2/6/10", mech.shelves);
  check("achievements: four session gates unlock", mech.achievements);
  check("furniture: taps answered", mech.taps);
  check("level-up: dust + jump", mech.levelPop);

  // ---------- weather kinds (seeded readings, one reload each) ----------
  const kinds = [
    ["rain", `JSON.stringify({ts: Date.now(), code: 61, temp: 7, wind: 10})`,
      (w) => w.streaks > 0 && w.puddles > 0, "rain streaks + puddles"],
    ["snow", `JSON.stringify({ts: Date.now(), code: 73, temp: -1, wind: 5})`,
      (w) => w.flakes > 0 && w.streaks === 0, "snow flakes, no streaks"],
    ["frost", `JSON.stringify({ts: Date.now(), code: 0, temp: 1, wind: 3})`,
      (w) => w.sparkle > 0 && w.streaks === 0 && w.flakes === 0, "frost sparkle only"],
    ["clear", `JSON.stringify({ts: Date.now(), code: 2, temp: 12, wind: 4})`,
      (w) => w.streaks === 0 && w.puddles === 0 && w.sparkle === 0 && w.flakes === 0, "clear: garden undressed"],
  ];
  for (const [name, seed, ok, label] of kinds) {
    await loadPage(seed);
    const w = ev(`
    (async () => {
      const {e, count} = window.__p; window.__park(30);
      await new Promise(r=>setTimeout(r,350));
      return {
        streaks: count(88,0,237,22,'#9ecbff'),
        puddles: count(88,19,237,3,'#3f5f8a'),
        flakes: count(88,10,237,10,'#ffffff'),   // cloud-free band
        sparkle: Math.max(count(92,20,1,1,'#ffffff'), count(214,20,1,1,'#ffffff')),
      };
    })()`);
    check(`weather: ${label}`, ok(w), JSON.stringify(w));
  }

  // ---------- hygiene ----------
  ab("set", "viewport", "390", "844");
  await sleep(800);
  const mob = ev("JSON.stringify({o: document.documentElement.scrollWidth > window.innerWidth + 1})");
  check("mobile: no horizontal overflow", !mob.o);
  const errs = (ab("errors").stdout || "").split("\n").filter((l) => l.trim() && !/favicon/i.test(l));
  check("console: no errors", errs.length === 0, errs.slice(0, 3).join(" | "));
} catch (err) {
  check("suite ran", false, String(err.message || err).slice(0, 400));
} finally {
  ab("close");
  if (!KEEP) {
    server.kill("SIGTERM");
    await sleep(300);
    rmSync(tmp, { recursive: true, force: true });
  } else {
    console.error(`probe: --keep, leaving server on :${PORT} and ${tmp}`);
  }
}

let fails = 0;
for (const r of results) {
  if (!r.pass) fails++;
  console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.detail && !r.pass ? "  " + r.detail : ""}`);
}
console.log(`\n${results.length - fails}/${results.length} checks passed`);
process.exit(fails ? 1 : 0);