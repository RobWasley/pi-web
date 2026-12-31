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
//   evolution — display modes (compact/expanded/focus) + state preservation,
//               loft storey + stairs + climbing, fixed night sky,
//               weather×lighting combos, seasonal palette,
//               ambient event scheduling, decor unlocks + painting, achievement
//               persistence, journal retention, telemetry furniture + endpoint,
//               multi-tab sync, personality, custom sprite round-trip
//   hygiene   — mobile overflow (compact + expanded), pet studio, console
//
// Usage:  npm run probe            (node scripts/probe.mjs [--port N] [--part 1-3] [--keep])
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

// The suite is three independent parts, each with its own server, browser
// session and state. With no --part they run side by side on PORT..PORT+2.
const PARTS = 3;
const partArg = argv.indexOf("--part");
const PART = partArg >= 0 ? Number(argv[partArg + 1]) : 0;
if (!PART) {
  const self = fileURLToPath(import.meta.url);
  const runs = await Promise.all(Array.from({ length: PARTS }, (_, i) => new Promise((done) => {
    const child = spawn(process.execPath, [self, "--part", String(i + 1), "--port", String(PORT + i), ...(KEEP ? ["--keep"] : [])],
      { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", () => done(out));
  })));
  const lines = runs.join("\n").split("\n").filter((l) => /^(PASS|FAIL) /.test(l));
  runs.forEach((out, i) => { if (!/checks passed/.test(out)) lines.push(`FAIL  part ${i + 1} finished`); });
  const passed = lines.filter((l) => l.startsWith("PASS")).length;
  console.log(lines.join("\n") + `\n\n${passed}/${lines.length} checks passed`);
  process.exit(passed === lines.length ? 0 : 1);
}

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
const session = `piweb-probe-${PART}`;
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
  // No lighting pin needed: the dynamic day/night tint layer was removed
  // (2026-12-31), so exact-colour counts never drift with the wall clock.
  const e = window.__bread;
  const c = document.getElementById('pet-canvas');
  const ctx = c.getContext('2d');
  const rgb = (h) => [parseInt(h.slice(1,3),16), parseInt(h.slice(3,5),16), parseInt(h.slice(5,7),16)];
  const count = (x,y,w,h,hex) => { const [R,G,B]=rgb(hex); const d=ctx.getImageData(x,y,w,h).data; let n=0; for(let i=0;i<d.length;i+=4) if(d[i]===R&&d[i+1]===G&&d[i+2]===B) n++; return n; };
  window.__p = {m, g, e, c, ctx, count, cx: (x) => Math.round(x - m.getCamX())};
  window.__park = (x) => { e.standAt(x, 0); e.nextWanderAt = e.nextActAt = Date.now()+1e9; e.lastActivityAt = Date.now(); };
  return {art: c.width};
})()`;

// neutral means clear skies, not whatever it's doing outside right now
const CLEAR = `JSON.stringify({ts: Date.now(), code: 2, temp: 12, wind: 4})`;
async function loadPage(seed, opts = {}) {
  const mode = opts.mode || "compact";
  const game = opts.game || JSON.stringify({ v: 1, xp: 2400 });
  ab("open", `http://localhost:${PORT}/`);
  await ev(`localStorage.setItem('piweb-pixel-mode','1'); localStorage.setItem('piweb-bread','1');
    localStorage.setItem('piweb-pet-mode', ${JSON.stringify(mode)});
    localStorage.setItem('piweb-game', ${JSON.stringify(game)});
    localStorage.setItem('piweb-weather', ${seed || CLEAR});
    'seeded'`);
  ab("eval", "location.reload(); 'r'");
  await sleep(2500);
  ab("set", "viewport", "1600", "900");
  await ev(SETUP);
}

try {
  if (!await waitForHealth()) throw new Error("server never became healthy:\n" + readFileSync(logPath, "utf8").slice(-800));

  if (PART === 1) {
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
    const e = window.__bread; const park = window.__park; const A = window.__p.m.getAnchors();
    const now = () => Date.now(); const out = {};
    park(A.fish - 10); e.act = {type:'feedFish', phase:'toBowl', until:now()+30000}; e.beginWalk(A.fish + 3);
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
    const e = window.__bread; const park = window.__park; const A = window.__p.m.getAnchors();
    const now = () => Date.now(); const out = {};
    park(A.plant - 15); e.act = {type:'tendPlants', phase:'toPlant', until:now()+30000}; e.beginWalk(A.plant - 3);
    await new Promise(r=>setTimeout(r,3000));
    out.tend = e.act?.phase === 'tending' && e.sparkles.length > 0; e.act = null;
    let wb = null; const oldB = e.onBubble; e.onBubble = (t) => { wb = t; oldB?.(t); };
    park(A.homeWin - 8); e.act = {type:'windowWatch', phase:'toWindow', until:now()+30000}; e.beginWalk(A.homeWin - 2);
    for (let i=0;i<50 && !wb;i++) await new Promise(r=>setTimeout(r,200));
    out.windowWatch = e.act?.phase === 'watching' && Boolean(wb); e.onBubble = oldB; e.act = null;
    return out;
  })()`));
  Object.assign(mech, ev(`
  (async () => {
    const e = window.__bread; const park = window.__park;
    const {m, cx} = window.__p; const A = m.getAnchors();
    const now = () => Date.now(); const out = {};
    park(A.board - 26); e.act = {type:'doodle', phase:'toBoard', until:now()+30000}; e.beginWalk(A.board + 2);
    await new Promise(r=>setTimeout(r,5000));
    out.doodle = e.act?.phase === 'drawing' && e.sitting && window.__p.count(cx(A.board + 2),3,12,6,'#cfe9ff') > 0;
    e.act = null; e.sitting = false;
    return out;
  })()`));
  Object.assign(mech, ev(`
  (async () => {
    const e = window.__bread; const park = window.__park;
    const {m, cx} = window.__p; const A = m.getAnchors();
    const now = () => Date.now(); const out = {};
    park(A.coffeeStand - 25); e.act = {type:'coffeeBreak', phase:'toMachine', until:now()+30000}; e.beginWalk(A.coffeeStand);
    let amber = false;
    for (let i=0;i<60;i++){ await new Promise(r=>setTimeout(r,120));
      if (e.act?.phase === 'brewing' && window.__p.count(cx(A.coffee + 1),10,1,1,'#ffd166') > 0) amber = true;
      if (amber && e.act?.phase === 'sipping') break; }
    out.coffee = amber && e.crumbs.some(c => c.col === '#ffffff' && c.y < 16);
    await new Promise(r=>setTimeout(r,2200)); out.coffeeBack = e.act?.phase === 'back'; e.act = null;
    return out;
  })()`));
  Object.assign(mech, ev(`
  (async () => {
    const {m, e, count, cx} = window.__p; const park = window.__park;
    const L = m.getLayout(); const A = m.getAnchors();
    const now = () => Date.now(); const out = {};
    park(30); e.stop(); await new Promise(r=>setTimeout(r,120));
    e.face = 'grumpy'; e.lookDx = 0; e.act = null; e.onRender();
    out.ink = count(cx(e.xF + 3), 12, 12, 6, '#3b2a1a');   // solid ink, not a leftover fill
    out.door = count(cx(L.HOME_W-4),5,6,17,'#14161f') === 102 && count(cx(L.HOME_W-6),4,2,18,'#5a4632') === 36
      && count(cx(L.HOME_W+2),5,2,17,'#3a3f47') === 33 && count(cx(L.HOME_W+2),13,1,1,'#ffd166') === 1
      && count(cx(L.HOME_W+4),4,2,18,'#5a4632') === 36 && count(cx(A.ox+2),5,2,17,'#3a3f47') === 33;
    e.xF = L.HOME_W - 8; e.start(); await new Promise(r=>setTimeout(r,250)); e.stop();
    out.doorCross = count(cx(L.HOME_W+2),5,2,17,'#3a3f47') === 33 && count(cx(L.HOME_W+2),5,2,17,'#f6d8a4') === 0;
    e.start(); park(30);
    // Season-aware: the tree greens come from env.js's seasonal palette
    // (summer/spring keep the original colours; autumn/winter tint them).
    const env = await import('/js/env.js');
    const SC = env.seasonColors();
    const G = m.getGardenLayout();
    const near = L.HOME_W + G.trees[0], far = L.HOME_W + G.trees[1];
    out.trees = count(cx(far+4),2,4,1,SC.far) >= 3 && count(cx(near+4),2,4,1,SC.canopy) >= 3
      && count(cx(near+3),3,3,1,SC.canopyHi) >= 2;   // >=3: a firefly may twinkle over the crown
    m.setSessionStats({sessionId:'sh', contextUsage:{percent:0}, turns:0, compactions:1});
    await new Promise(r=>setTimeout(r,250)); const s1 = count(cx(A.shelf),6,9,7,'#a45d25');
    m.setSessionStats({sessionId:'sh', contextUsage:{percent:0}, turns:0, compactions:3});
    await new Promise(r=>setTimeout(r,250)); const s3 = count(cx(A.shelf),6,9,7,'#a45d25');
    m.setSessionStats({sessionId:'sh', contextUsage:{percent:0}, turns:0, compactions:5});
    await new Promise(r=>setTimeout(r,250)); const s5 = count(cx(A.shelf),6,9,7,'#a45d25');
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
    const A = window.__p.m.getAnchors(); const cx = window.__p.cx;
    const tap = (x,y,id) => window.__p.c.dispatchEvent(new PointerEvent('pointerdown', {clientX:r.left+cx(x)*4, clientY:r.top+y*4, pointerId:id, bubbles:true}));
    tap(A.fish+6,12,1); out.tapFish = e.fishUntil > now();
    tap(A.tv+4,17,2); out.tapTv = e.tvUntil > now();
    const b1 = e.crumbs.length; tap(A.fire+4,17,3); const fire = e.crumbs.length - b1;
    const b2 = e.crumbs.length; tap(A.cooler+1,17,4); const cool = e.crumbs.length - b2;
    // the bed is upstairs: stand him up there and let the compact camera follow
    e.standAt(100, 1); await new Promise(r=>setTimeout(r,1800));
    const b3 = e.crumbs.length; tap(A.bed+8,18,5); const bed = e.crumbs.length - b3;
    e.standAt(100, 0); await new Promise(r=>setTimeout(r,1800));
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
  check("face: drawn in solid ink", mech.ink === 12, String(mech.ink));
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
      const {e, count, m, cx} = window.__p; const L = m.getLayout(); window.__park(30);
      await new Promise(r=>setTimeout(r,350));
      return {
        streaks: count(cx(L.HOME_W),0,L.OUT_W+L.OFFICE_W,22,'#9ecbff'),
        puddles: count(cx(L.HOME_W),19,L.OUT_W+L.OFFICE_W,3,'#3f5f8a'),
        flakes: count(cx(L.HOME_W),10,L.OUT_W,10,'#ffffff'),   // cloud-free band
        sparkle: Math.max(count(cx(L.HOME_W+4),20,1,1,'#ffffff'), count(cx(L.HOME_W+46),20,1,1,'#ffffff')),
      };
    })()`);
    check(`weather: ${label}`, ok(w), JSON.stringify(w));
  }

  }
  if (PART === 2) {
  // ---------- companion evolution (display modes, panel, environment,
  // telemetry, persistence) — the v0.7+ layer ----------
  await loadPage(null, { mode: "expanded" });

  const migV = ev(`JSON.parse(localStorage.getItem('piweb-game')).v`);
  check("migration: v1 progression state upgrades to v2 intact", migV === 2);

  const evo = {};
  Object.assign(evo, ev(`
  (async () => {
    const {e} = window.__p; const out = {};
    // position + activity survive a mode change (focus suspends, expanded resumes)
    // a non-walking act (flop): nothing moves, so "preserved" is exact
    window.__park(50);
    e.act = {type:'flop', until:Date.now()+30000};
    const x0 = e.xF;
    const pm = await import('/js/petmode.js');
    pm.setPetMode('focus');
    await new Promise(r=>setTimeout(r,250));
    out.focusStopsEngine = e.timer === null;
    pm.setPetMode('expanded');
    await new Promise(r=>setTimeout(r,250));
    out.posKept = e.xF === x0;
    out.actKept = Boolean(e.act && e.act.type === 'flop');
    out.engineResumed = Boolean(e.timer);
    e.act = null;
    // no duplicate animation timers: start() replaces, never stacks
    e.start(); const t1 = e.timer;
    e.start();
    out.singleTimer = Boolean(t1) && t1 !== e.timer && Boolean(e.timer);
    return out;
  })()`));
  check("modes: focus suspends the engine", evo.focusStopsEngine);
  check("modes: position preserved across mode changes", evo.posKept);
  check("modes: activity preserved across mode changes", evo.actKept);
  check("modes: engine resumes on restore", evo.engineResumed);
  check("modes: no duplicate animation timers", evo.singleTimer);

  // loft: the expanded view's second storey — geometry, structure pixels,
  // and a real climb up the stairs and back down
  const loft = ev(`
  (async () => {
    const {m, e, count, cx} = window.__p; const L = m.getLayout(); const A = m.getAnchors();
    const off = L.VIEW_H - L.ROOM_H; const out = {};
    out.tall = L.VIEW_H === 58 && document.getElementById('pet-canvas').height === 58;
    out.rooms = L.HOME_W === 120 && L.OFFICE_W === 120;
    // slab + railing span the home loft; the first stair tread sits at y14
    const slabW = L.HOME_W - 2 - A.loftLeft;
    out.slab = count(cx(A.loftLeft), L.LOFT_SLAB_Y + off, slabW, 1, '#6b4a2f') > slabW / 2;
    out.rail = count(cx(A.loftLeft), L.LOFT_SLAB_Y - 2 + off, slabW, 1, '#7a5a3a') > slabW / 2;
    // spiral stairs: a full-height pole and lit near-side treads at both ends
    out.stair = [A.homePole, A.officePole].every((p) => count(cx(p + 1), -14 + off, 1, 34, '#5d646e') > 15
      && count(cx(p - 11), -7 + off, 24, 28, '#a8743f') > 20);
    // a real climb: walk to the home flight, up the steps, level 1 on the slab
    window.__park(5); e.zone = 'home';
    e.startLoftTrip(Date.now());
    for (let i = 0; i < 250 && e.level !== 1; i++) await new Promise(r=>setTimeout(r,100));
    out.climbed = e.level === 1 && e.yOff === -L.LOFT_RISE;
    // and back down again
    e.startLoftTrip(Date.now());
    for (let i = 0; i < 250 && e.level !== 0; i++) await new Promise(r=>setTimeout(r,100));
    out.down = e.level === 0 && e.yOff === 0;
    e.walking = false; e.loftTrip = null; e.climb = null;
    return out;
  })()`);
  check("loft: expanded view is 58 art px with 120px rooms", loft.tall && loft.rooms);
  check("loft: slab + railing + stairs drawn", loft.slab && loft.rail && loft.stair);
  check("loft: companion climbs up and back down", loft.climbed && loft.down);

  // compact is one floor tall: its camera follows him upstairs and back, and
  // switching mode never moves him
  const loftCompact = ev(`
  (async () => {
    const {m, e, count, cx} = window.__p; const A = m.getAnchors(); const L = m.getLayout();
    const pm = await import('/js/petmode.js');
    e.act = null; window.__park(60); e.standAt(60, 1);
    pm.setPetMode('compact');
    await new Promise(r=>setTimeout(r,2000));
    const out = { stayed: e.level === 1 && e.xF === 60 };
    out.followsUp = document.getElementById('pet-canvas').height === 22 && m.getLayout().viewOffset === L.LOFT_RISE
      && count(cx(A.bed), 16, 3, 3, '#a45d25') === 9;          // the headboard, on screen
    e.standAt(60, 0);
    await new Promise(r=>setTimeout(r,2000));
    out.followsDown = m.getLayout().viewOffset === 0;
    pm.setPetMode('expanded');
    await new Promise(r=>setTimeout(r,350));
    return out;
  })()`);
  check("loft: compact camera follows him between floors", loftCompact.stayed && loftCompact.followsUp && loftCompact.followsDown, JSON.stringify(loftCompact));

  // two storeys, one house: garden guard, sleep upstairs, work upstairs,
  // coffee downstairs-and-back, taller trees, wash across both floors
  const floors1 = ev(`
  (async () => {
    const {m, e} = window.__p; const L = m.getLayout(); const A = m.getAnchors();
    const now = () => Date.now(); const out = {};
    // garden guard: a loft trip from mid-garden heads for a room flight,
    // and he is never lofted in the open sky outdoors
    window.__park(L.HOME_W + L.OUT_W / 2); e.zone = "home";
    e.startLoftTrip(now());
    out.gardenGuard = e.walkTarget < L.HOME_W;
    for (let i = 0; i < 80; i++) {
      await new Promise(r=>setTimeout(r,100));
      if (e.level === 1 && e.xF >= L.HOME_W && e.xF <= L.HOME_W + L.OUT_W) { out.gardenGuard = false; break; }
      if (!e.climb && !e.walking && !e.loftTrip) break;
    }
    // sleep: he must climb to the bedroom upstairs
    e.walking = false; e.loftTrip = null; e.climb = null; e.level = 0; e.yOff = 0; e.inBed = false;
    window.__park(60); e.zone = "home";
    e.lastActivityAt = now() - 95000; e.lastWakeAt = 0; e.napStartedAt = 0;
    for (let i = 0; i < 150 && !(e.inBed && e.level === 1); i++) await new Promise(r=>setTimeout(r,100));
    out.bed = e.inBed && e.level === 1 && Math.abs(e.xF - (A.bed + 2)) <= 3;
    return out;
  })()`);
  check("floors: never lofted in the sky outdoors", floors1.gardenGuard);
  check("floors: sleep climbs to the upstairs bedroom", floors1.bed);

  const floors2 = ev(`
  (async () => {
    const {e} = window.__p; const now = () => Date.now(); const out = {};
    // waking: head back down the stairs
    e.lastActivityAt = now();
    for (let i = 0; i < 150 && !(e.level === 0 && !e.inBed); i++) await new Promise(r=>setTimeout(r,100));
    out.wakeDown = e.level === 0 && !e.inBed;
    return out;
  })()`);
  check("floors: waking heads back down", floors2.wakeDown);

  const floors3 = ev(`
  (async () => {
    const {m, e} = window.__p; const A = m.getAnchors(); const out = {};
    // work: the desk set lives upstairs — start inside the office near the
    // flight so the eval stays well inside the browser's eval budget
    window.__park(A.ox + 90); e.zone = "home";
    e.onAgentStart();
    for (let i = 0; i < 200 && !(e.level === 1 && e.sitting); i++) await new Promise(r=>setTimeout(r,100));
    out.deskUp = e.level === 1 && e.sitting;
    return out;
  })()`);
  check("floors: work climbs to the upstairs desk", floors3.deskUp);

  const floors4 = ev(`
  (async () => {
    const {m, e} = window.__p; const A = m.getAnchors(); const now = () => Date.now(); const out = {};
    // coffee: he is already downstairs at the machine — brew, then climb back
    window.__park(A.coffeeStand); e.zone = "home";
    e.level = 0; e.yOff = 0; e.sitting = false; e.walking = false;
    e.runStartedAt = now() - 80000; e.coffeeTaken = false; e.activeTools.clear();
    for (let i = 0; i < 200 && !e.coffeeTaken; i++) await new Promise(r=>setTimeout(r,100));
    out.coffeeLoop = e.coffeeTaken && e.level === 1;
    e.agentRunning = false; e.coffee = null;
    window.__park(60);
    return out;
  })()`);
  check("floors: coffee runs downstairs and back", floors4.coffeeLoop);

  // a run that starts while he's in the bedroom still gets him to the desk,
  // and he is never on the upper level over the open garden along the way
  const floors5 = ev(`
  (async () => {
    const {m, e} = window.__p; const L = m.getLayout(); const A = m.getAnchors(); const out = { sky: false };
    e.act = null; e.standAt(A.bed + 2, 1); e.inBed = true;
    e.onAgentStart();
    for (let i = 0; i < 220 && !(e.level === 1 && e.sitting); i++) {
      await new Promise(r=>setTimeout(r,100));
      if (e.yOff !== 0 && e.xF + L.BREAD_W > L.HOME_W + 2 && e.xF < A.ox) out.sky = true;
    }
    out.desk = e.level === 1 && e.sitting && e.xF > A.ox;
    e.agentRunning = false; e.homeReturnAt = 0;
    // switching session while he's upstairs brings him in at ground level
    e.onSessionSwitch(false);
    out.sessionGround = e.level === 0 && e.yOff === 0;
    // changing view half-way up a flight must not interrupt the climb
    const pm = await import('/js/petmode.js');
    window.__park(A.homeStair); e.climb = { to: 1 }; e.yOff = -9;
    pm.setPetMode('compact');
    await new Promise(r=>setTimeout(r,2800));
    out.midFlight = e.level === 1 && e.yOff === -L.LOFT_RISE && !e.climb;
    pm.setPetMode('expanded');
    await new Promise(r=>setTimeout(r,200));
    e.standAt(60, 0);
    window.__park(60);
    return out;
  })()`);
  check("floors: run started in the bedroom reaches the desk, never via the sky", floors5.desk && !floors5.sky);
  check("floors: session switch grounds him, view switch lets him finish the stairs", floors5.sessionGround && floors5.midFlight);

  // three simulated hours of ordinary life — idling, naps, runs, coffee — at
  // full speed: never on the upper level over the garden, never stuck walking
  const life = ev(`
  (async () => {
    const {m, e} = window.__p; const L = m.getLayout(); const A = m.getAnchors();
    const real = Date.now, paint = e.onRender; e.stop(); e.onRender = null;
    let t = real(); Date.now = () => t;
    const o = { sky: 0, stuck: 0, naps: 0, desk: 0, coffee: 0, up: 0, out: 0 };
    let still = 0, px = -1, wasBed = false, runAt = t + 600000, runs = 0;
    try {
      e.agentRunning = false; e.standAt(60, 0); e.nextWanderAt = e.nextActAt = t;
      for (let i = 0; i < 120000; i++) {
        t += 90;
        if (!e.agentRunning && t > runAt) { e.onAgentStart(); runs++; }
        if (e.agentRunning && t - e.runStartedAt > 150000) {
          if (e.sitting) o.desk++; if (e.coffeeTaken) o.coffee++;
          e.onAgentSettled(); runAt = t + 900000;
        }
        e.tick();
        if (e.yOff !== 0 && e.xF + L.BREAD_W > L.HOME_W + 2 && e.xF < A.ox) o.sky++;
        if (e.xF < 1 || e.xF > L.ROOM_W - L.BREAD_W - 2 || (e.level === 1) !== (e.yOff === -L.LOFT_RISE) && !e.climb) o.out++;
        if (e.level === 1) o.up++;
        if (e.inBed && !wasBed) o.naps++; wasBed = e.inBed;
        const pos = e.xF * 1000 + e.yOff; still = (e.walking || e.climb) && pos === px ? still + 1 : 0; px = pos;
        if (still > 30) { o.stuck++; still = 0; }
      }
      e.agentRunning = false; e.act = null; e.coffee = null; e.override = null;
    } finally { Date.now = real; e.onRender = paint; }
    e.errorUntil = e.lastWakeAt = e.lastStreamAt = e.napStartedAt = e.homeReturnAt = e.hopUntil = e.landUntil = 0;
    e.crumbs = []; e.sparkles = []; e.zZ = []; window.__park(60); e.start();
    return { ...o, runs };
  })()`);
  check("life: hours of routine without walking on air or getting stuck",
    !life.sky && !life.stuck && !life.out && life.naps > 0 && life.up > 0 && life.runs > 3 && life.desk === life.runs && life.coffee > 0, JSON.stringify(life));

  // every outing, start to finish on a fast clock: he gets there, does it, and
  // moves on; locked or out-of-season ones are never picked
  const outings = ev(`
  (async () => {
    const {m, g, e} = window.__p; const w = await import('/js/weather.js');
    const real = Date.now, paint = e.onRender; e.stop(); e.onRender = null;
    let t = real(); Date.now = () => t;
    const bad = [], o = {};
    try {
      for (const [id, spec] of Object.entries(m.OUTINGS)) {
        w.previewWeather(spec.weather || 'clear'); g.previewLevel(12);
        window.__park(60); e.agentRunning = false; e.override = null; e.wake(); e.startAct(t, id);
        const [x, lvl] = spec.at(); let did = false;
        for (let i = 0; i < 1200 && e.act?.type === id; i++) {
          t += 90; e.nextWanderAt = e.nextActAt = t + 1e9; e.lastActivityAt = t; e.tick();
          if (e.act?.phase === 'doing') did = e.xF === x && e.level === lvl;
          if (id === 'snowman') o.built = e.snowman === 3;
          if (id === 'puddles' && e.act?.phase === 'doing') { paint(); o.brolly = o.brolly || window.__p.count(0, 0, window.__p.c.width, window.__p.c.height, '#c94f4f') > 20; }
        }
        if (!did || e.act) bad.push(id);
      }
      w.previewWeather('clear'); t += 90; e.tick(); o.thawed = e.snowman === 0;
      const picked = (lvl, wx) => { g.previewLevel(lvl); w.previewWeather(wx); const s = new Set();
        for (let i = 0; i < 1500; i++) { window.__park(60); e.act = null; e.startAct(t); if (e.act) s.add(e.act.type); } return s; };
      const low = picked(1, 'rain'), high = picked(12, 'snow');
      o.locked = Object.entries(m.OUTINGS).every(([id, s]) => !s.need || !low.has(id)) && !low.has('doodle');
      o.offered = low.has('puddles') && !low.has('snowman') && high.has('snowman') && high.has('arcade') && !high.has('birds') && !high.has('stargaze');
    } finally { Date.now = real; e.onRender = paint; g.previewLevel(null); w.previewWeather(null); }
    e.act = null; e.snowman = 0; e.snack = null; e.crumbs = []; e.sparkles = []; e.recordUntil = e.arcadeUntil = e.hopUntil = e.landUntil = 0;
    e.airborne = false; e.jumpY = 0; e.override = null; e.lastWakeAt = 0; e.notedAt = {}; window.__park(60); e.start();
    return { ...o, bad: bad.join() };
  })()`);
  check("outings: he gets to and finishes every one", !outings.bad, JSON.stringify(outings));
  check("outings: only what's unlocked and in season is on offer", outings.locked && outings.offered, JSON.stringify(outings));
  check("outings: umbrella in the rain, snowman until the thaw", outings.brolly && outings.built && outings.thawed, JSON.stringify(outings));

  // the panel is hidden by default and has its own persisting toggle
  const panel = ev(`
  (async () => {
    const out = {};
    const btn = document.getElementById('pet-panel-btn');
    const panelEl = document.getElementById('pet-panel');
    out.btnExists = Boolean(btn);
    out.hiddenByDefault = getComputedStyle(panelEl).display === 'none'
      && !document.body.classList.contains('pet-panel-open');
    btn.click();
    await new Promise(r=>setTimeout(r,150));
    out.shown = getComputedStyle(panelEl).display !== 'none';
    out.persisted = localStorage.getItem('piweb-pet-panel') === '1';
    btn.click();
    await new Promise(r=>setTimeout(r,150));
    out.hiddenAgain = getComputedStyle(panelEl).display === 'none';
    localStorage.setItem('piweb-pet-panel', '0');
    return out;
  })()`);
  check("panel: hidden by default + own toggle + persists",
    panel.btnExists && panel.hiddenByDefault && panel.shown && panel.persisted && panel.hiddenAgain);

  // expanded scenery: trees reach the new height; the wall wash spans floors
  const tall = ev(`
  (async () => {
    const {m, count, cx, ctx} = window.__p; const L = m.getLayout();
    const env = await import('/js/env.js');
    const SC = env.seasonColors();
    const G = m.getGardenLayout();
    const near = L.HOME_W + G.trees[0];
    const off = L.VIEW_H - L.ROOM_H;
    const cam = m.getCamX();
    const canopyTop = count(cx(near + 4), 2 - 8 + off, 4, 1, SC.canopy) >= 3;
    const washAlpha = ctx.getImageData(Math.round(60 - cam), -16 + off, 1, 1).data[3];
    return { canopyTop, washAlpha };
  })()`);
  check("garden: trees reach the new height in expanded", tall.canopyTop);
  check("house: wall wash spans both storeys", tall.washAlpha > 0);

  // fixed night sky: the band above the room stays dark, stars twinkle in it
  const sky = ev(`
  (async () => {
    const {ctx, c} = window.__p; const out = {};
    await new Promise(r=>setTimeout(r,350));
    const d = ctx.getImageData(0, 0, c.width, 12).data;
    let dark = 0, stars = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i+3] > 0 && d[i] < 40 && d[i+2] < 70) dark++;
      if (d[i] > 200 && d[i+1] > 200 && d[i+2] > 180) stars++;
    }
    out.dark = dark; out.stars = stars;
    return out;
  })()`);
  check("env: fixed night sky renders with stars", sky.dark > 500 && sky.stars > 0, JSON.stringify(sky));

  }
  if (PART === 3) {
  // rain falls on everything outdoors — full garden height and above the roofs —
  // and never inside the house
  await loadPage(`JSON.stringify({ts: Date.now(), code: 61, temp: 7, wind: 10})`, { mode: "expanded" });
  const wet = ev(`
  (async () => {
    const {count, m, cx} = window.__p; const L = m.getLayout(); const A = m.getAnchors(); window.__park(30);
    const off = L.viewOffset, roof = L.ROOF_Y + off, C = '#9ecbff';
    const o = { gardenTop: 0, gardenLow: 0, overRoof: 0, inside: 0 };
    for (let i = 0; i < 8; i++) {
      await new Promise(r=>setTimeout(r,120));
      o.gardenTop += count(cx(L.HOME_W), 0, L.OUT_W, roof, C);
      o.gardenLow += count(cx(L.HOME_W), roof, L.OUT_W, 20, C);
      o.overRoof += count(cx(20), 0, 90, roof - 1, C) + count(cx(A.ox + 5), 0, 90, roof - 1, C);
      o.inside += count(cx(20), roof + 2, 90, 44, C) + count(cx(A.ox + 8), roof + 2, 90, 44, C);
    }
    return o;
  })()`);
  check("weather: rain covers all of outdoors, none indoors",
    wet.gardenTop > 0 && wet.gardenLow > 0 && wet.overRoof > 0 && wet.inside === 0, JSON.stringify(wet));

  // furniture: the unlock table drives what's in the house
  const furn = ev(`
  (async () => {
    const g = await import('/js/game.js');
    const at = (level) => g.FURNITURE.filter((f) => g.furnitureOwned(f.id, { xp: (level - 1) * (60 + 20 * level) })).length;
    const up = ['bedroom','office'].map((r) => g.FURNITURE.filter((f) => f.room === r).length);
    return { l1: at(1), l12: at(12), all: g.FURNITURE.length, up,
      slots: g.COSMETICS.every((c) => c.slot && c.unlock), ids: new Set(g.FURNITURE.map((f) => f.id)).size };
  })()`);
  check("furniture: unlock table spans levels + fills upstairs",
    furn.l1 === 0 && furn.l12 === furn.all && furn.ids === furn.all && furn.up.every((n) => n >= 6) && furn.slots, JSON.stringify(furn));

  // weather + lighting combine: snow falls under a night sky
  await loadPage(`JSON.stringify({ts: Date.now(), code: 73, temp: -1, wind: 5})`, { mode: "expanded" });
  const combo = ev(`
  (async () => {
    const {count, ctx, c, m, cx} = window.__p; const L = m.getLayout(); window.__park(30);
    await new Promise(r=>setTimeout(r,400));
    const off = c.height - 22;   // sky extension: room coords sit this far down
    const d = ctx.getImageData(0, 0, c.width, 16).data;
    let dark = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i+3] > 0 && d[i] < 60 && d[i+2] > 20 && d[i+2] < 90) dark++;
    }
    // flakes under the night tint are no longer pure white — count with tolerance
    const [R,G,B] = [255,255,255];
    const fd = ctx.getImageData(cx(L.HOME_W), 10+off, L.OUT_W, 10).data;
    let flakes = 0;
    for (let i = 0; i < fd.length; i += 4) {
      if (fd[i+3] > 0 && Math.abs(fd[i]-R) < 45 && Math.abs(fd[i+1]-G) < 45 && Math.abs(fd[i+2]-B) < 45) flakes++;
    }
    return { dark, flakes };
  })()`);
  check("env: snow at night combines (flakes + dark sky)", combo.flakes > 0 && combo.dark > 50, JSON.stringify(combo));

  // seasonal palette + deterministic event scheduling
  const envTest = ev(`
  (async () => {
    const env = await import('/js/env.js');
    const out = {};
    out.season = ['spring','summer','autumn','winter'].includes(env.season());
    const sc = env.seasonColors(env.season());
    out.palette = Boolean(sc.canopy && sc.far && sc.grass);
    // freeze the live ticker first: otherwise a real tick between reset and
    // the simulated call would consume the cooldown and push nextAt past it
    window.__bread.stop();
    env.resetEvents();
    out.bird = env.tickEvents(Date.now() + 400000, {weather:{code:0}, band:'day'}) === 'bird';
    env.resetEvents();
    out.star = env.tickEvents(Date.now() + 500000, {weather:{code:0}, band:'night'}) === 'shootingStar';
    env.resetEvents();
    window.__bread.start();
    return out;
  })()`);
  check("env: season + palette resolve", envTest.season && envTest.palette);
  check("env: bird + shooting-star events fire on schedule", envTest.bird && envTest.star);

  // decor: unlock via existing achievements, paint, persist
  const dec = ev(`
  (async () => {
    const g = await import('/js/game.js');
    const {count, c, m, cx} = window.__p; const L = m.getLayout(); window.__park(30);
    await new Promise(r=>setTimeout(r,300));
    const off = c.height - 22;   // expanded mode: room sits this far down the canvas
    const rugX = m.getAnchors().rug;
    const before = count(cx(rugX), 20+off, 14, 1, '#4a6e9c');
    const bloomLocked = g.cosmeticUnlocked(g.COSMETICS.find(c=>c.id==='plant_bloom')); // no taskmaster in seed
    g.setDecorSelected('rug','rug_blue');
    await new Promise(r=>setTimeout(r,350));
    const after = count(cx(rugX), 20+off, 14, 1, '#4a6e9c');
    return { before, after, sel: g.getDecorSelected().rug, bloomLocked };
  })()`);
  check("decor: achievement gate respected + blue rug paints", dec.before === 0 && dec.after > 0 && dec.sel === 'rug_blue' && dec.bloomLocked === false);

  // achievements persist the moment they unlock (no waiting for the next save)
  const achPersist = ev(`
  (async () => {
    const {m} = window.__p;
    m.setSessionStats({sessionId:'persist-test', contextUsage:{percent:95}, turns:0, compactions:0});
    await new Promise(r=>setTimeout(r,350));
    const s = JSON.parse(localStorage.getItem('piweb-game'));
    return Boolean(s.achievements && s.achievements.hoarder);
  })()`);
  check("achievements: session unlock persisted immediately", achPersist);

  // journal: bounded retention + independent clear
  const jr = ev(`
  (async () => {
    const j = await import('/js/journal.js');
    for (let i = 0; i < 70; i++) j.addJournal('act', 'test entry ' + i, {minGapSec: 0});
    const n = j.getJournal().length;
    j.clearJournal();
    return { n, after: j.getJournal().length };
  })()`);
  check("journal: bounded at 60 + clearable", jr.n === 60 && jr.after === 0);

  // telemetry furniture: tapping the fan reports its zone
  const fanTap = ev(`
  (async () => {
    const {c, m} = window.__p; const A = m.getAnchors(); const cx = window.__p.cx; window.__park(30);
    let got = null;
    const h = (e2) => { got = e2.detail.zone; };
    window.addEventListener('piweb-furniture', h);
    const r = c.getBoundingClientRect();
    const off = c.height - 22;   // sky extension offset in expanded mode
    c.dispatchEvent(new PointerEvent('pointerdown', {clientX: r.left + cx(A.fan+1)*4, clientY: r.top + (16+off)*4, pointerId: 9, bubbles: true}));
    window.removeEventListener('piweb-furniture', h);
    return got;
  })()`);
  check("furniture: fan tap reports telemetry zone", fanTap === 'fan');

  // multi-tab: a storage event from another tab syncs progression
  const mt = ev(`
  (async () => {
    const g = await import('/js/game.js');
    const before = g.getGameState().xp;
    const fresh = {v:2, xp: before + 1000, msgs:0, tools:0, forks:0, exports:0, compacts:0, hints:0,
      edits:0, todosDone:0, sprites:0, personalities:0, pixelMode:0, hintSources:[],
      streak:{count:0,lastDay:null}, firstOfDayDay:null, achievements:{}, decor:{selected:{}}};
    // A real cross-tab storage event arrives with localStorage already updated
    localStorage.setItem('piweb-game', JSON.stringify(fresh));
    window.dispatchEvent(new StorageEvent('storage', {key:'piweb-game', newValue: JSON.stringify(fresh)}));
    await new Promise(r=>setTimeout(r,150));
    return { before, after: g.getGameState().xp };
  })()`);
  check("multi-tab: storage event syncs progression", mt.after === mt.before + 1000);

  // personality switching still applies cleanly
  const pers = ev(`
  (async () => {
    const p = await import('/js/pet.js');
    p.setPersonality('cheery');
    await new Promise(r=>setTimeout(r,200));
    const ok = window.__bread.personality.label === 'Cheery';
    p.setPersonality('grumpy');
    return ok;
  })()`);
  check("personality: switch applies + reverts", pers);

  // custom sprite round-trip through localStorage
  const sprite = ev(`
  (async () => {
    const p = await import('/js/pet.js');
    const custom = JSON.parse(JSON.stringify(p.getDefaultBread()));
    custom.colors[2] = '#123456';
    p.setCustomBread(custom);
    const reloaded = p.getCustomBread();
    const ok = Boolean(reloaded && reloaded.colors[2] === '#123456');
    p.clearCustomBread();
    return ok;
  })()`);
  check("sprite: custom body saved + reloaded + cleared", sprite);

  // telemetry endpoint: honest shape, never a 500
  const tel = ev(`
  (async () => {
    const r = await fetch('/api/telemetry');
    const j = await r.json();
    return { ok: r.ok, keys: ['ts','gpus','cpuPct','mem','runs','mcp'].every(k => k in j), mcp: j.mcp };
  })()`);
  check("telemetry: endpoint responds with honest shape", tel.ok && tel.keys && tel.mcp === 'unknown');

  // ---------- hygiene ----------
  ab("set", "viewport", "390", "844");
  await sleep(800);
  const mob = ev("JSON.stringify({o: document.documentElement.scrollWidth > window.innerWidth + 1})");
  check("mobile: no horizontal overflow", !mob.o);
  const mobExp = ev(`
  (async () => {
    const pm = await import('/js/petmode.js');
    pm.setPetMode('expanded');
    await new Promise(r=>setTimeout(r,400));
    const ov1 = document.documentElement.scrollWidth > window.innerWidth + 1;
    pm.setPetMode('compact');
    await new Promise(r=>setTimeout(r,300));
    const ov2 = document.documentElement.scrollWidth > window.innerWidth + 1;
    return { ov1, ov2 };
  })()`);
  check("mobile: expanded mode fits + collapses clean", !mobExp.ov1 && !mobExp.ov2);

  // pet studio still loads alongside the new modules
  ev(`localStorage.setItem('piweb-pet-mode','expanded'); 'x'`);    // the saved view that used to squash it
  ab("set", "viewport", "1600", "900");
  ab("open", `http://localhost:${PORT}/pet-studio.html`);
  await sleep(1500);
  const studio = ev(`
  (async () => {
    const m = await import('/js/pet.js'), g = await import('/js/game.js');
    const wait = (ms) => new Promise(r=>setTimeout(r,ms)); const e = window.__bread; const o = {};
    const c = document.getElementById('pet-canvas');
    const square = () => { const r = c.getBoundingClientRect(); return Math.abs(r.width / c.width - r.height / c.height) < 0.1; };
    const saved = localStorage.getItem('piweb-pet-mode'), xp = JSON.parse(localStorage.getItem('piweb-game')).xp;
    o.one = c.height === 22 && square();
    document.querySelector('[data-view=expanded]').click(); await wait(400);
    o.house = c.height === 58 && square();
    document.querySelector('[data-view=compact]').click(); await wait(400);
    o.back = c.height === 22 && square();
    // previews never reach saved state, even when something else saves
    document.querySelector('[data-lvl="12"]').click();
    const pick = document.querySelector('[data-slot=cabinet]'); pick.value = 'cabinet_duck'; pick.onchange();
    o.preview = g.furnitureOwned('arcade') && g.getDecorSelected().cabinet === 'cabinet_duck';
    m.setPersonality('grumpy');
    const now = JSON.parse(localStorage.getItem('piweb-game'));
    o.safe = now.xp - xp < 500 && now.decor.selected.cabinet !== 'cabinet_duck' && localStorage.getItem('piweb-pet-mode') === saved;
    document.getElementById('btn-sleep').click(); await wait(400);
    o.sleep = e.computeScene(Date.now()) === 'sleep';
    document.getElementById('btn-wake').click(); await wait(200);
    document.querySelector('[data-room=bedroom]').click();
    for (let i = 0; i < 200 && !(e.level === 1 && !e.walking); i++) await wait(100);
    o.room = m.companionActivity().room === 'bedroom'; await wait(1200);
    o.follows = m.getLayout().viewOffset === m.getLayout().LOFT_RISE;
    return o;
  })()`);
  // every preset loads from its button, stands on the floor, and leaves the
  // face readable: ink on a filled cell with real contrast
  const presets = ev(`
  (async () => {
    const m = await import('/js/pet.js'); const st = window.__studio; const bad = [];
    const lum = (h) => { const [r,g,b] = [1,3,5].map(i => { const c = parseInt(h.slice(i,i+2),16)/255; return c <= .03928 ? c/12.92 : ((c+.055)/1.055)**2.4; }); return .2126*r+.7152*g+.0722*b; };
    const ink = lum('#3b2a1a');
    for (const p of m.PRESETS) {
      const s = p.sprite, why = [];
      const btn = [...document.querySelectorAll('#ed-presets button')].find(b => b.title.includes('the ' + p.name + ' preset'));
      btn?.click();
      if (!btn || JSON.stringify(st.grid) !== JSON.stringify(s.rows) || !st.validateSprite(st.toSprite())) why.push('load');
      if (!s.rows[15].some(Boolean)) why.push('floats');
      for (let y = 6; y < 12; y++) for (let x = 4; x < 14; x++) {
        const v = s.rows[y][x];
        if (!v || (lum(s.colors[v-1]) + .05) / (ink + .05) < 3) { why.push('face ' + x + ',' + y); y = 99; break; }
      }
      if (why.length) bad.push(p.id + ': ' + why.join(' '));
    }
    return { n: m.PRESETS.length, bad: bad.join(' | ') };
  })()`);
  check("pet studio: every preset loads, stands and shows his face", presets.n >= 14 && !presets.bad, JSON.stringify(presets));
  check("pet studio: both views undistorted", studio.one && studio.house && studio.back, JSON.stringify(studio));
  check("pet studio: previews never touch saved progress", studio.preview && studio.safe, JSON.stringify(studio));
  check("pet studio: controls drive him, view follows", studio.sleep && studio.room && studio.follows, JSON.stringify(studio));

  const errs = (ab("errors").stdout || "").split("\n").filter((l) => l.trim() && !/favicon/i.test(l));
  check("console: no errors", errs.length === 0, errs.slice(0, 3).join(" | "));
  }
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