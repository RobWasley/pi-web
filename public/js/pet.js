// Pi Pet — a grumpy slice of bread that lives above the composer and reacts to
// what Pi is doing. Pure reactive: no stats, no XP, no menu — it just has a
// disposition. Pixel art is defined as string grids (one char per pixel, mapped
// through a palette) and drawn to a small canvas that CSS scales up with
// `image-rendering: pixelated`, so it stays crisp and the art stays plain text.
//
// Behaviour (driven by the SSE events pi-web already receives):
//   idle      — grumpy default; blinks now and then, mutters the occasional hmph
//   thinking  — agent running, no output yet; squints, "…"
//   talking   — assistant streaming; watches, grudgingly attentive
//   working   — tools executing; a little laptop slides in and it "works",
//               screen scrolling; the longer the call runs, the deeper the frown
//   error     — a tool errored; smug "told you so"
//   happy     — run settled; a reluctant half-smile of approval
//   sleep     — idle 45s; slumps, zZ
//   surprised — model / thinking-level switch; eyes pop
//   tidy      — compaction; sweeps up
//
// Garnish: click it and it grumbles + drops crumbs.
import { $, el } from "./dom.js";
import { app } from "./store.js";
import { BUSY_VERBS } from "./busy.js";

// ---------- palette ----------
const PAL = {
  ".": null,          // transparent
  o: "#5a3a1e",       // outline / crust edge (dark brown)
  c: "#c98a4b",       // crust (golden brown)
  C: "#e0a866",       // crust highlight
  b: "#f4e3c0",       // crumb (cream)
  B: "#e3c894",       // crumb shade
  e: "#3b2a1a",       // face (dark brown)
  w: "#ffffff",       // white (eye shine)
  r: "#e89b7e",       // blush
  k: "#3a3f47",       // laptop dark
  K: "#23262c",       // laptop darker
  g: "#8b929c",       // laptop grey
  s: "#10a37f",       // screen accent (pi-web green)
  S: "#0c6b54",       // screen accent dark
  l: "#bff0e0",       // screen light
  y: "#ffd166",       // zZ / spark
};

// ---------- sprites ----------
// The bread slice is generated, not hand-drawn: a domed-top silhouette with a
// 1px outline, a 2px crust ring and a crumb interior, computed from a per-row
// half-width profile via a distance-to-background pass. Guaranteed symmetric and
// it actually reads as a slice (the hand-drawn version came out egg-shaped).
const BREAD_W = 18, BREAD_H = 16;
// half-width per row: domed top (rows 0-3 curve out), near-vertical sides,
// flat bottom with slightly rounded corners — a sandwich-slice silhouette
const BREAD_HW = [4, 6, 7, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 7];

function makeBread() {
  // silhouette mask
  const mask = [];
  for (let y = 0; y < BREAD_H; y++) {
    const row = new Array(BREAD_W).fill(false);
    const hw = BREAD_HW[y];
    for (let x = 9 - hw; x <= 8 + hw; x++) row[x] = true;
    mask.push(row);
  }
  const inMask = (x, y) => x >= 0 && x < BREAD_W && y >= 0 && y < BREAD_H && mask[y][x];
  // distance-to-background (BFS from all non-mask cells)
  const dist = mask.map((r) => r.map(() => Infinity));
  const queue = [];
  for (let y = 0; y < BREAD_H; y++)
    for (let x = 0; x < BREAD_W; x++)
      if (!mask[y][x]) { dist[y][x] = 0; queue.push([x, y]); }
  for (let i = 0; i < queue.length; i++) {
    const [x, y] = queue[i];
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (inMask(nx, ny) && dist[ny][nx] === Infinity) {
        dist[ny][nx] = dist[y][x] + 1;
        queue.push([nx, ny]);
      }
    }
  }
  const grid = [];
  for (let y = 0; y < BREAD_H; y++) {
    const row = [];
    for (let x = 0; x < BREAD_W; x++) {
      if (!mask[y][x]) { row.push("."); continue; }
      const d = dist[y][x];
      row.push(d <= 1 ? "o" : d <= 3 ? "c" : "b"); // outline / crust / crumb
    }
    grid.push(row.join(""));
  }
  return grid;
}
const BREAD = makeBread();

// Faces are small grids stamped onto the crumb, 12 wide / 6 tall. The
// horizontal position is computed at draw time (see render) so every face is
// centred on the bread from its own ink bounds; FACE_Y is the vertical offset.
const FACE_Y = 6;
const FACES = {
  // grumpy baseline: brows angled down-inward, half-lidded eyes, firm frown
  grumpy: [
    ".e......e...",
    "..e....e....",
    ".ee....ee...",
    "............",
    "....ee......",
    "...e..e.....",
  ],
  blink: [
    "............",
    "..e....e....",
    ".ee....ee...",
    "............",
    "....ee......",
    "...e..e.....",
  ],
  focused: [ // working: hard furrowed brows, eyes narrowed at the screen
    "............",
    ".ee......ee.",
    "..ee....ee..",
    "............",
    "....ee......",
    "............",
  ],
  smug: [ // one brow raised, lopsided smirk
    ".....e......",
    ".ee.........",
    ".ee....ee...",
    "............",
    "....ee..e...",
    ".........e..",
  ],
  deep: [ // long tool call: very angry, gritted teeth
    ".ee......ee.",
    "..ee....ee..",
    "..ee....ee..",
    "............",
    "...eeeeee...",
    "...e.e.e.e..",
  ],
  sleep: [
    "............",
    "............",
    "..ee..ee....",
    "............",
    "............",
    "....ee......",
  ],
  surprised: [ // wide eyes, small o mouth
    "............",
    ".ww....ww...",
    ".we....ew...",
    "............",
    "....ee......",
    "............",
  ],
  content: [ // reluctant approval: soft closed eyes, small smile
    "............",
    "............",
    ".ee....ee...",
    "............",
    "...e..e.....",
    "....ee......",
  ],
  annoyed: [ // poked: squeezed shut, open grumble
    "............",
    ".e.e..e.e...",
    "..e....e....",
    "............",
    "...eeee.....",
    "...e..e.....",
  ],
};

// Little laptop, shown while tools run. 16 wide.
const LAPTOP = [
  ".gggggggggggggg.",
  ".g............g.",
  ".g............g.",
  ".g............g.",
  ".g............g.",
  ".g............g.",
  ".gggggggggggggg.",
  "..kkkkkkkkkkkk..",
];
const LAPTOP_W = 16, LAPTOP_H = 8;

// ---------- canvas geometry (art pixels; CSS scales up) ----------
const SCALE = 4;               // css px per art px
const CANVAS_W = 30, CANVAS_H = 18;  // 18 rows: solid bread/laptop ends at row 17 → sits flush on the baseline
const BREAD_X = 2, BREAD_Y = 2;
const LAPTOP_X = 3, LAPTOP_Y = 11; // centred in front, top edge just below the eyes

// ---------- grumble lines (the bread's disposition) ----------
const GRUMBLE_IDLE = ["hmph.", "*sigh*", "unimpressed.", "…", "what.", "tch.", "hmmph."];
const GRUMBLE_SMUG = ["told you so.", "hmph. knew it.", "*smug*", "oops?"];
const GRUMBLE_POKE = ["oi!", "hey!", "don't.", "*grumble*", "personal space."];
const GRUMBLE_HAPPY = ["…fine.", "not bad.", "hmph, ok.", "whatever."];

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

// ---------- pixel drawing ----------
function drawGrid(ctx, grid, pal, ox, oy) {
  for (let y = 0; y < grid.length; y++) {
    const row = grid[y];
    for (let x = 0; x < row.length; x++) {
      const col = pal[row[x]];
      if (col) { ctx.fillStyle = col; ctx.fillRect(ox + x, oy + y, 1, 1); }
    }
  }
}

// ---------- engine ----------
const SLEEP_AFTER_MS = 45_000;
const DEEP_FROWN_MS = 9_000;   // frown deepens after a tool runs this long
const BLINK_EVERY_MS = [2600, 5200]; // random blink cadence range

// Respect the OS "reduce motion" preference: the global CSS rule can't reach
// canvas animations, so the garnish (screen scroll, floating z's, crumb
// physics, cursor blink) is gated on this. State changes (face/scene) still run.
const mqReduce = matchMedia("(prefers-reduced-motion: reduce)");

class BreadEngine {
  constructor() {
    this.scene = "idle";
    this.override = null;        // { scene, until, bubble? }
    this.agentRunning = false;
    this.lastStreamAt = 0;
    this.lastActivityAt = Date.now();
    this.workStart = null;       // when the current tool run began (for deep frown)
    this.activeTools = new Map();
    this.crumbs = [];            // { x, y, vx, vy, life, col }
    this.zZ = [];                // floating z's while asleep
    this.screenScroll = 0;
    this.face = "grumpy";
    this.blinkUntil = 0;
    this.nextBlinkAt = Date.now() + rand(BLINK_EVERY_MS);
    this.lastGrumbleAt = 0;
    this.thoughtVerb = null; // thought-bubble verb while thinking
    this._lastThoughtAt = 0;
    this.timer = null;
    this.onRender = null;
    this.onBubble = null;
    this.onThought = null;
  }

  start() { this.stop(); this.timer = setInterval(() => this.tick(), 90); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  wake() { this.lastActivityAt = Date.now(); }

  tick() {
    if (app.viewerMode) return;
    const now = Date.now();
    this.frame = (this.frame || 0) + 1;

    // expire timed reactions
    if (this.override && now >= this.override.until) this.override = null;

    // blink scheduling (only when eyes are open-ish)
    if (now >= this.nextBlinkAt) {
      this.blinkUntil = now + 140;
      this.nextBlinkAt = now + rand(BLINK_EVERY_MS);
    }

    // screen scroll while working (static under reduced motion)
    if (!mqReduce.matches && this.computeScene(now) === "working") this.screenScroll = (this.screenScroll + 1) % 6;

    // crumbs physics
    for (const c of this.crumbs) {
      c.x += c.vx; c.y += c.vy; c.vy += 0.35; c.life--;
    }
    this.crumbs = this.crumbs.filter((c) => c.life > 0 && c.y < CANVAS_H + 2);

    // zZ while asleep
    const sc = this.computeScene(now);
    if (!mqReduce.matches && sc === "sleep" && this.frame % 12 === 0) {
      this.zZ.push({ x: BREAD_X + 14, y: BREAD_Y + 2, life: 40 });
    }
    for (const z of this.zZ) { z.y -= 0.3; z.x += 0.1; z.life--; }
    this.zZ = this.zZ.filter((z) => z.life > 0);

    // occasional idle grumble
    if (sc === "idle" && now - this.lastGrumbleAt > 18_000 && Math.random() < 0.2) {
      this.lastGrumbleAt = now;
      this.emitBubble(pick(GRUMBLE_IDLE));
    }

    this._updateThought(now);
    this.updateFace(now, sc);
    this.onRender?.();
  }

  computeScene(now) {
    if (this.override && now < this.override.until) return this.override.scene;
    if (this.activeTools.size > 0) return "working";
    if (now - this.lastStreamAt < 1500) return "talking";
    if (this.agentRunning) return "thinking";
    if (now - this.lastActivityAt > SLEEP_AFTER_MS) return "sleep";
    return "idle";
  }

  // thought bubble: the bread muses the app's whimsical working verbs — the
  // same pool the busy-status line uses — rotating every couple of seconds,
  // never twice in a row. It tracks the WHOLE run (agentRunning), not just the
  // pre-first-token "thinking" scene: otherwise it blinks off the instant
  // streaming or a tool starts, while the agent is obviously still at work.
  _updateThought(now) {
    if (this.agentRunning) {
      if (this.thoughtVerb == null || now - this._lastThoughtAt > 2500) {
        let v;
        do { v = pick(BUSY_VERBS); } while (v === this.thoughtVerb && BUSY_VERBS.length > 1);
        this.thoughtVerb = v;
        this._lastThoughtAt = now;
        this.onThought?.(v + "\u2026");
      }
    } else if (this.thoughtVerb != null) {
      this.thoughtVerb = null;
      this.onThought?.(null);
    }
  }

  updateFace(now, scene) {
    const blinking = now < this.blinkUntil;
    switch (scene) {
      case "working": {
        // deepens the longer the call has run
        const deep = this.workStart != null && now - this.workStart > DEEP_FROWN_MS;
        this.face = deep ? "deep" : "focused";
        break;
      }
      case "sleep": this.face = "sleep"; break;
      case "surprised": this.face = "surprised"; break;
      case "happy": this.face = "content"; break;
      case "thinking": this.face = "focused"; break;
      case "error": this.face = "smug"; break;
      case "annoyed": this.face = "annoyed"; break;
      default:
        if (blinking) this.face = "blink";
        else this.face = "grumpy";
    }
  }

  // ---- reactions ----
  react(scene, ms, bubble) {
    this.override = { scene, until: Date.now() + ms, bubble };
    if (bubble) this.emitBubble(bubble);
  }

  // one voice at a time: while the thought bubble is up for the run, grumbles
  // hold off — the input box now sits beside the bread, so two bubbles would
  // overlap. Idle grumbles and the settle "happy" line still show (not running).
  emitBubble(text) { if (this.agentRunning) return; this.onBubble?.(text); }

  onAgentStart() {
    this.wake(); this.override = null; this.agentRunning = true;
  }
  onAgentSettled() {
    this.wake(); this.agentRunning = false; this.workStart = null;
    // settled means the whole run is over, so no tool can still be in flight —
    // clear any that never got a tool_execution_end (e.g. aborted mid-call),
    // or the laptop sticks on for the rest of the session
    this.activeTools.clear();
    this.react("happy", 2000, Math.random() < 0.5 ? pick(GRUMBLE_HAPPY) : undefined);
  }
  onMessageUpdate() { this.wake(); this.override = null; this.lastStreamAt = Date.now(); }
  onToolStart(id, name, args, parent) {
    this.wake(); this.override = null;
    this.activeTools.set(id, { name, args, parent });
    if (this.workStart == null) this.workStart = Date.now();
    // no work grumble here: the thought bubble is already up for the whole run,
    // and two speech bubbles at once just reads as clutter
  }
  onToolEnd(id, isError) {
    this.wake(); this.activeTools.delete(id);
    if (this.activeTools.size === 0) this.workStart = null;
    if (isError) this.react("error", 2200, pick(GRUMBLE_SMUG));
  }
  onModelSelect() { this.react("surprised", 1800, "!!"); }
  onThinkingLevel() { this.react("surprised", 1800, "oh?"); }
  onCompact() { this.react("tidy", 2500, "sweep sweep"); }
  onError() { this.react("error", 2000, pick(GRUMBLE_SMUG)); }

  poke() {
    this.wake();
    this.react("annoyed", 900);
    this.emitBubble(pick(GRUMBLE_POKE));
    // scatter crumbs from the bread's midsection (skipped under reduced motion)
    if (!mqReduce.matches) {
      for (let i = 0; i < 10; i++) {
        this.crumbs.push({
          x: BREAD_X + 6 + Math.random() * 6,
          y: BREAD_Y + 8 + Math.random() * 3,
          vx: (Math.random() - 0.5) * 2.2,
          vy: -1.2 - Math.random() * 1.6,
          life: 34 + Math.floor(Math.random() * 14),
          col: Math.random() < 0.5 ? PAL.b : PAL.B,
        });
      }
    }
  }
}

function rand([lo, hi]) { return lo + Math.random() * (hi - lo); }

// ---------- rendering ----------
let engine = null;
let canvas, ctx, bubbleEl, stageEl, thoughtEl;

function render() {
  if (!ctx || !engine) return;
  const now = Date.now();
  const scene = engine.computeScene(now);
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

  // ground shadow (subtle, grounds the bread)
  ctx.fillStyle = "rgba(0,0,0,0.25)";
  ctx.fillRect(BREAD_X + 2, BREAD_Y + BREAD.length - 1, 14, 1);
  ctx.fillRect(BREAD_X + 4, BREAD_Y + BREAD.length, 10, 1);

  // bread body
  drawGrid(ctx, BREAD, PAL, BREAD_X, BREAD_Y);

  // face — centred on the bread from the ink's own bounding box, so every
  // expression (even the deliberately lopsided ones) sits square on the crumb
  // instead of leaning to one side and reading as "looking away"
  const faceGrid = FACES[engine.face] || FACES.grumpy;
  let fMin = Infinity, fMax = -Infinity;
  for (const row of faceGrid)
    for (let c = 0; c < row.length; c++)
      if (row[c] !== ".") { if (c < fMin) fMin = c; if (c > fMax) fMax = c; }
  const faceDrawX = Math.round(BREAD_X + (BREAD_W - 1) / 2 - (fMin + fMax) / 2);
  drawGrid(ctx, faceGrid, PAL, faceDrawX, BREAD_Y + FACE_Y);

  // blush when annoyed/poked (tracks the centred face)
  if (engine.face === "annoyed") {
    ctx.fillStyle = PAL.r;
    ctx.fillRect(faceDrawX + 1, BREAD_Y + FACE_Y + 3, 1, 1);
    ctx.fillRect(faceDrawX + 10, BREAD_Y + FACE_Y + 3, 1, 1);
  }

  // laptop is drawn LAST so it sits in FRONT of the bread's lower body — the
  // bread reads as sitting behind it and "working" at it, head above the screen
  if (scene === "working") {
    drawGrid(ctx, LAPTOP, PAL, LAPTOP_X, LAPTOP_Y);
    drawScreen(ctx, engine.screenScroll);
  }

  // crumbs
  for (const c of engine.crumbs) {
    ctx.fillStyle = c.col;
    ctx.fillRect(Math.round(c.x), Math.round(c.y), 1, 1);
  }

  // zZ
  ctx.fillStyle = PAL.y;
  for (const z of engine.zZ) {
    ctx.fillRect(Math.round(z.x), Math.round(z.y), 1, 1);
    ctx.fillRect(Math.round(z.x) + 1, Math.round(z.y), 1, 1);
  }
}

// animated screen: scrolling code-ish lines + a blinking cursor
function drawScreen(ctx, scroll) {
  const sx = LAPTOP_X + 2, sy = LAPTOP_Y + 1, sw = LAPTOP_W - 4, sh = LAPTOP_H - 3;
  // screen background — dark, clearly "powered on"
  ctx.fillStyle = PAL.K;
  ctx.fillRect(sx, sy, sw, sh);
  // scrolling syntax-highlighted "code" lines (green + mint, alternating)
  for (let i = 0; i < 3; i++) {
    const ly = sy + 1 + ((i + scroll) % (sh - 1));
    const indent = i % 2 ? 2 : 1;
    const lw = 2 + ((i * 5 + scroll * 3) % (sw - indent - 2));
    ctx.fillStyle = i % 2 === 0 ? PAL.s : PAL.l;
    ctx.fillRect(sx + indent, ly, lw, 1);
  }
  // cursor (steady under reduced motion, blinking otherwise)
  if (mqReduce.matches || Math.floor(Date.now() / 400) % 2 === 0) {
    ctx.fillStyle = PAL.w;
    ctx.fillRect(sx + sw - 3, sy + sh - 2, 2, 1);
  }
}

// ---------- bubble ----------
let bubbleTimer = null;
function showBubble(text) {
  if (!bubbleEl) return;
  bubbleEl.textContent = text;
  bubbleEl.classList.add("show");
  clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(() => bubbleEl.classList.remove("show"), 1800);
}

// ---------- init ----------
// The bread companion and the busy-status line are mutually exclusive — only
// one is visible at a time. This is the per-browser preference for which one;
// pet.js owns it (the bread lives here) and settings.js renders the tickbox.
// Default on. "0" = off; anything else (including unset) = on.
const BREAD_KEY = "piweb-bread";
export function isBreadEnabled() {
  try { return localStorage.getItem(BREAD_KEY) !== "0"; } catch { return true; }
}
export function setBreadEnabled(on) {
  try { localStorage.setItem(BREAD_KEY, on ? "1" : "0"); } catch {}
  document.body.classList.toggle("bread-on", on);
}

export function initPet() {
  document.body.classList.toggle("bread-on", isBreadEnabled());
  engine = new BreadEngine();
  engine.onRender = render;
  engine.onBubble = showBubble;
  engine.onThought = (text) => {
    if (!thoughtEl) return;
    if (text == null) thoughtEl.classList.remove("show");
    else { thoughtEl.textContent = text; thoughtEl.classList.add("show"); }
  };

  const row = el("div", "pet-row");
  row.id = "pet-row";
  row.title = "";
  stageEl = el("div", "pet-stage");
  canvas = document.createElement("canvas");
  canvas.id = "pet-canvas";
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  ctx = canvas.getContext("2d");
  canvas.title = "the bread. unimpressed.";
  canvas.addEventListener("click", () => engine.poke());
  bubbleEl = el("div", "pet-bubble");
  thoughtEl = el("div", "pet-thought");
  stageEl.appendChild(canvas);
  stageEl.appendChild(bubbleEl);
  stageEl.appendChild(thoughtEl);
  row.appendChild(stageEl);

  // baked in beside the composer: #pet-row is the first child of #composer-row,
  // so the bread shares the input's row and costs no extra vertical space.
  $("#composer-row").insertBefore(row, $("#composer"));

  engine.start();
  render();
  window.__bread = engine; // dev/testing hook: drive scenes from the console
}

/** Single entry point for SSE events (called from events.js handleEvent). */
export function petEvent(ev) {
  if (!engine || !ev || !ev.type) return;
  switch (ev.type) {
    case "agent_start": engine.onAgentStart(); break;
    case "agent_settled": engine.onAgentSettled(); break;
    case "message_update": engine.onMessageUpdate(); break;
    case "tool_execution_start":
      engine.onToolStart(ev.toolCallId, ev.toolName, ev.args, ev.parentToolCallId);
      break;
    case "tool_execution_end": engine.onToolEnd(ev.toolCallId, Boolean(ev.isError)); break;
    case "model_select": engine.onModelSelect(); break;
    case "thinking_level_select": engine.onThinkingLevel(); break;
    case "compaction_start": engine.onCompact(); break;
    case "error": engine.onError(); break;
  }
}