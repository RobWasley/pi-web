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
//               loft storey + stairs + climbing, lighting previews,
//               weather×lighting combos, seasonal palette,
//               ambient event scheduling, decor unlocks + painting, achievement
//               persistence, journal retention, telemetry furniture + endpoint,
//               multi-tab sync, personality, custom sprite round-trip
//   hygiene   — mobile overflow (compact + expanded), pet studio, console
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
  const env = await import('/js/env.js');
  // Deterministic lighting for the pixel-probe sections: the day tint is a
  // no-op (alpha 0), so colour counts don't drift with the wall clock. The
  // lighting-specific checks set their own preview bands.
  env.setLightPreview('day');
  const e = window.__bread;
  const c = document.getElementById('pet-canvas');
  const ctx = c.getContext('2d');
  const rgb = (h) => [parseInt(h.slice(1,3),16), parseInt(h.slice(3,5),16), parseInt(h.slice(5,7),16)];
  const count = (x,y,w,h,hex) => { const [R,G,B]=rgb(hex); const d=ctx.getImageData(x,y,w,h).data; let n=0; for(let i=0;i<d.length;i+=4) if(d[i]===R&&d[i+1]===G&&d[i+2]===B) n++; return n; };
  window.__p = {m, g, e, c, ctx, count, cx: (x) => Math.round(x - m.getCamX())};
  window.__park = (x) => { e.nextWanderAt = Date.now()+1e9; e.walking = false; e.xF = x; e.lastActivityAt = Date.now(); };
  return {art: c.width};
})()`;

async function loadPage(seed, opts = {}) {
  const mode = opts.mode || "compact";
  const game = opts.game || JSON.stringify({ v: 1, xp: 2400 });
  ab("open", `http://localhost:${PORT}/`);
  await ev(`localStorage.setItem('piweb-pixel-mode','1'); localStorage.setItem('piweb-bread','1');
    localStorage.setItem('piweb-pet-mode', ${JSON.stringify(mode)});
    localStorage.setItem('piweb-game', ${JSON.stringify(game)});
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
    park(20); e.act = {type:'feedFish', phase:'toBowl', until:now()+30000}; e.beginWalk(33);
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
    park(35); e.act = {type:'tendPlants', phase:'toPlant', until:now()+30000}; e.beginWalk(47);
    await new Promise(r=>setTimeout(r,3000));
    out.tend = e.act?.phase === 'tending' && e.sparkles.length > 0; e.act = null;
    let wb = null; const oldB = e.onBubble; e.onBubble = (t) => { wb = t; oldB?.(t); };
    park(52); e.act = {type:'windowWatch', phase:'toWindow', until:now()+30000}; e.beginWalk(58);
    for (let i=0;i<50 && !wb;i++) await new Promise(r=>setTimeout(r,200));
    out.windowWatch = e.act?.phase === 'watching' && Boolean(wb); e.onBubble = oldB; e.act = null;
    return out;
  })()`));
  Object.assign(mech, ev(`
  (async () => {
    const e = window.__bread; const park = window.__park;
    const {m, cx} = window.__p; const A = m.getAnchors();
    const now = () => Date.now(); const out = {};
    park(A.ox - 2); e.act = {type:'doodle', phase:'toBoard', until:now()+30000}; e.beginWalk(A.ox + 26);
    await new Promise(r=>setTimeout(r,5000));
    out.doodle = e.act?.phase === 'drawing' && e.sitting && window.__p.count(cx(A.ox + 26),3,12,6,'#cfe9ff') > 0;
    e.act = null; e.sitting = false;
    return out;
  })()`));
  Object.assign(mech, ev(`
  (async () => {
    const e = window.__bread; const park = window.__park;
    const {m, cx} = window.__p; const A = m.getAnchors();
    const now = () => Date.now(); const out = {};
    park(A.ox - 7); e.act = {type:'coffeeBreak', phase:'toMachine', until:now()+30000}; e.beginWalk(A.ox + 18);
    let amber = false;
    for (let i=0;i<60;i++){ await new Promise(r=>setTimeout(r,120));
      if (e.act?.phase === 'brewing' && window.__p.count(cx(A.ox + 9),10,1,1,'#ffd166') > 0) amber = true;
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
    park(30); await new Promise(r=>setTimeout(r,250));
    out.door = count(cx(L.HOME_W-4),5,6,17,'#14161f') === 102 && count(cx(L.HOME_W-6),4,2,18,'#5a4632') === 36
      && count(cx(L.HOME_W+2),5,2,17,'#3a3f47') === 33 && count(cx(L.HOME_W+2),13,1,1,'#ffd166') === 1
      && count(cx(L.HOME_W+4),4,2,18,'#5a4632') === 36 && count(cx(A.ox+2),5,2,17,'#3a3f47') === 33;
    e.xF = L.HOME_W - 8; await new Promise(r=>setTimeout(r,250));
    out.doorCross = count(cx(L.HOME_W+2),5,2,17,'#3a3f47') === 33 && count(cx(L.HOME_W+2),5,2,17,'#f6d8a4') === 0;
    park(30);
    // Season-aware: the tree greens come from env.js's seasonal palette
    // (summer/spring keep the original colours; autumn/winter tint them).
    const env = await import('/js/env.js');
    const SC = env.seasonColors();
    const G = m.getGardenLayout();
    const near = L.HOME_W + G.trees[0], far = L.HOME_W + G.trees[1];
    out.trees = count(cx(far+4),2,4,1,SC.far) === 4 && count(cx(near+4),2,4,1,SC.canopy) === 4
      && count(cx(near+3),3,3,1,SC.canopyHi) === 3;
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
    const b2 = e.crumbs.length; tap(A.ox+24,17,4); const cool = e.crumbs.length - b2;
    const b3 = e.crumbs.length; tap(A.bed+8,18,5); const bed = e.crumbs.length - b3;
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
    const slabW = L.HOME_W - 2 - (A.homeStairTop + 1);
    out.slab = count(cx(A.homeStairTop + 1), L.LOFT_SLAB_Y + off, slabW, 1, '#6b4a2f') > slabW / 2;
    out.rail = count(cx(A.homeStairTop + 1), L.LOFT_SLAB_Y - 2 + off, slabW, 1, '#7a5a3a') > slabW / 2;
    out.stair = count(cx(1), 14 + off, 4, 1, '#6b4a2f') === 4;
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

  // compact hides the loft entirely — and brings him down if he was up there
  const loftCompact = ev(`
  (async () => {
    const {m, e} = window.__p;
    const pm = await import('/js/petmode.js');
    e.level = 1; e.yOff = -13;                 // pretend he's up there
    pm.setPetMode('compact');
    await new Promise(r=>setTimeout(r,350));
    const out = { hidden: !m.getLayout().loftVisible, descended: e.level === 0 && e.yOff === 0 };
    pm.setPetMode('expanded');
    await new Promise(r=>setTimeout(r,350));
    return out;
  })()`);
  check("loft: compact hides the loft + brings him down", loftCompact.hidden && loftCompact.descended);

  // lighting: night preview paints a dark sky band above the room; day differs
  const light = ev(`
  (async () => {
    const {ctx, c} = window.__p; const out = {};
    const env = await import('/js/env.js');
    const sample = () => {
      const d = ctx.getImageData(0, 0, c.width, 16).data;
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < d.length; i += 4) { if (d[i+3] > 0) { r += d[i]; g += d[i+1]; b += d[i+2]; n++; } }
      return n ? [Math.round(r/n), Math.round(g/n), Math.round(b/n), n] : null;
    };
    env.setLightPreview('night');
    await new Promise(r=>setTimeout(r,350));
    out.night = sample();
    env.setLightPreview('day');
    await new Promise(r=>setTimeout(r,350));
    out.day = sample();
    env.setLightPreview(null);
    await new Promise(r=>setTimeout(r,200));
    out.auto = env.getLightPreview();
    return out;
  })()`);
  check("env: night sky band renders above the room", Boolean(light.night && light.night[3] > 100 && light.night[0] < light.day[0]));
  check("env: day and night previews differ", Boolean(light.day && light.night && (light.day[2] !== light.night[2] || light.day[0] !== light.night[0])));
  check("env: preview clears back to automatic", light.auto === null);

  // weather + lighting combine: snow falls under a night sky
  await loadPage(`JSON.stringify({ts: Date.now(), code: 73, temp: -1, wind: 5})`, { mode: "expanded" });
  const combo = ev(`
  (async () => {
    const {count, ctx, c, m, cx} = window.__p; const L = m.getLayout(); window.__park(30);
    const env = await import('/js/env.js');
    env.setLightPreview('night');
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
    env.setLightPreview(null);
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
    const env = await import('/js/env.js');
    env.setLightPreview('day');   // exact-colour count: never fight the wall clock
    const {count, c, m, cx} = window.__p; const L = m.getLayout(); window.__park(30);
    await new Promise(r=>setTimeout(r,300));
    const off = c.height - 22;   // expanded mode: room sits this far down the canvas
    const rugX = Math.max(2, Math.floor(L.HOME_W * 0.55) - 7);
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
    c.dispatchEvent(new PointerEvent('pointerdown', {clientX: r.left + cx(A.ox+3)*4, clientY: r.top + (16+off)*4, pointerId: 9, bubbles: true}));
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
  ab("open", `http://localhost:${PORT}/pet-studio.html`);
  await sleep(1500);
  const studio = ev(`JSON.stringify({canvas: !!document.querySelector('canvas')})`);
  check("pet studio: loads with the new modules", studio.canvas);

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