// Pi Pet — a tiny virtual pet docked bottom-right, reacting to what Pi is
// doing in this browser (thinking, streaming, tools, compaction, model
// switches). Web port of RobWasley/pi-pet (the TUI extension): same species,
// scenes, stats, XP and evolution, driven by the SSE events pi-web already
// receives instead of pi's extension API.
//
// Differences from the TUI version, by design:
//   - state lives in localStorage (per browser, like the client-id/session
//     sharing model), not in the session file — the pet survives /new and
//     session switches, and syncs across tabs of one browser via `storage`
//   - no `!`-command or dialog scenes (no web equivalent); no browser
//     notifications — nagging stays on the pet itself (badge + bubble)
//   - renders to DOM, not terminal lines; only text nodes that actually
//     change are touched
import { $, el } from "./dom.js";
import { app } from "./store.js";

const SAVE_KEY = "piweb-pet";
const TICK_MS = 500;
const ADULT_XP = 40;
const SLEEP_AFTER_MS = 45_000;
const STREAMING_RECENT_MS = 1_500;
const AMBIENT_MIN_GAP_MS = 20_000;
const PERIODIC_SAVE_MS = 30_000;

const PET_NAMES = [
  "Mochi", "Pixel", "Biscuit", "Nimbus", "Tofu", "Waffles",
  "Pebble", "Sprocket", "Miso", "Doodle", "Suki", "Pesto", "Pickle",
];

const TOOL_ACTIVITY = {
  bash: "hammering",
  read: "reading",
  write: "writing",
  edit: "editing",
  ls: "snooping",
  find: "searching",
  grep: "sniffing out",
  websearch: "browsing",
  fetch: "fetching",
};

const SPECIES = {
  cat: {
    id: "cat",
    sounds: ["mrrp!", "purr~", "mew!", "mrrow?"],
    greet: "mrrp! sleek and feline!",
    art(f, e) {
      return [
        " /\\_/\\ ",
        `( ${e} )`,
        f % 4 === 3 ? " > ^ <~" : " > ^ < ",
      ];
    },
  },
  bird: {
    id: "bird",
    sounds: ["tweet!", "chirp~", "peep!", "flutter~"],
    greet: "tweet! ready to fly!",
    art(f, e) {
      // Skip the beak when squinting (>_<) so it doesn't double up.
      const beak = e.includes("<") ? " " : ">";
      return [
        "  ,~.  ",
        ` ( ${e})${beak} `,
        f % 2 === 0 ? "  \\_/  " : "  \\_/~ ",
      ];
    },
  },
  ghost: {
    id: "ghost",
    sounds: ["boo~", "wooo~", "spooky!", "ooh~"],
    greet: "boo~ i'm haunting your browser!",
    art(f, e) {
      // Drifts side to side so it reads as floating; trailing wisp behind.
      const drift = f % 2 === 0 ? "" : " ";
      return [
        drift + "  .-.  ",
        drift + ` ( ${e} )~`,
        drift + "  ~~~  ",
      ];
    },
  },
  slime: {
    id: "slime",
    sounds: ["bloop!", "jiggle~", "shloop", "glorp?"],
    greet: "bloop! maximum jiggle!",
    art(f, e) {
      // Squash & stretch: tall peak <-> spread puddle.
      return f % 2 === 0
        ? ["  .-.  ", ` ( ${e} ) `, " '---' "]
        : [" .---. ", ` ( ${e} ) `, " ~~~~~ "];
    },
  },
  robot: {
    id: "robot",
    sounds: ["beep boop", "whirrr~", "boop!", "01101!"],
    greet: "beep boop! personality installed!",
    art(f, e) {
      return [
        f % 4 < 2 ? "  [+]  " : "  [.]  ",
        ` [ ${e} ] `,
        f % 4 === 3 ? " /|_|\\ " : "  |_|  ",
      ];
    },
  },
};

function clamp(v, lo = 0, hi = 100) {
  return Math.max(lo, Math.min(hi, v));
}

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function newState() {
  return {
    name: pick(PET_NAMES),
    species: "cat",
    stage: "egg",
    xp: 0,
    fullness: 80,
    happiness: 70,
    energy: 90,
    turns: 0,
    tools: 0,
    oops: 0,
    milestones: [],
    bornAt: Date.now(),
    muted: false,
  };
}

function bar(value, n = 5) {
  const filled = Math.round((clamp(value) / 100) * n);
  return "▰".repeat(filled) + "▱".repeat(n - filled);
}

function hearts(value, n = 5) {
  const filled = Math.round((clamp(value) / 100) * n);
  return "♥".repeat(filled) + "♡".repeat(n - filled);
}

function fmtAge(ms) {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "moments";
  if (min < 60) return `${min}m`;
  return `${Math.floor(min / 60)}h ${min % 60}m`;
}

function shortArg(args) {
  if (!args || typeof args !== "object") return "";
  const a = args;
  const raw = typeof a.command === "string" ? a.command
    : typeof a.path === "string" ? a.path
    : typeof a.pattern === "string" ? a.pattern
    : typeof a.url === "string" ? a.url
    : "";
  return raw.replace(/\s+/g, " ").trim().slice(0, 22);
}

class PetEngine {
  constructor(saved) {
    this.state = { ...newState(), ...(saved || {}) };
    if (!SPECIES[this.state.species]) this.state.species = "cat";
    if (!Array.isArray(this.state.milestones)) this.state.milestones = [];
    this.activeTools = new Map();
    this.agentRunning = false;
    this.lastStreamAt = 0;
    this.lastActivityAt = Date.now();
    this.lastAmbientAt = Date.now();
    this.override = null;
    this.frame = 0;
    this.timer = null;
    this.lastSaveAt = 0;
    this.onChange = null; // called whenever the card should redraw
  }

  // ---- lifecycle -------------------------------------------------------

  start() {
    this.stop();
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.timer = setInterval(() => this.tick(), reduced ? TICK_MS * 3 : TICK_MS);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.activeTools.clear();
  }

  tick() {
    // Read-only viewer: the pet is out of view, don't burn renders on it
    if (app.viewerMode) return;
    const now = Date.now();
    this.frame++;

    // Stat drift
    const busy = this.agentRunning || this.activeTools.size > 0;
    const s = this.state;
    s.energy = clamp(s.energy + (busy ? -0.05 : 0.04));
    s.fullness = clamp(s.fullness - 0.05);
    if (s.fullness < 25) s.happiness = clamp(s.happiness - 0.04);
    else s.happiness = clamp(s.happiness + (s.happiness < 60 ? 0.02 : -0.01));

    if (s.fullness <= 0) this.milestone("starve");

    // Timed reactions expire back into the computed scene
    if (this.override && now >= this.override.until) this.override = null;

    // Ambient idle life: occasional spontaneous quips
    if (
      !this.override &&
      now - this.lastAmbientAt > AMBIENT_MIN_GAP_MS &&
      this.computeScene(now) === "idle" &&
      Math.random() < 0.25
    ) {
      this.lastAmbientAt = now;
      this.setOverride("idle", 2_500, this.speciesQuip());
    }

    if (now - this.lastSaveAt > PERIODIC_SAVE_MS) this.save();
    this.onChange?.();
  }

  // ---- persistence -----------------------------------------------------

  save() {
    this.lastSaveAt = Date.now();
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(this.state)); } catch { /* full/blocked: pet is cosmetic */ }
  }

  static restore() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      return raw ? JSON.parse(raw) : undefined;
    } catch { return undefined; }
  }

  /** Another tab changed the pet: adopt it live. */
  adoptExternal(saved) {
    this.state = { ...newState(), ...(saved || {}) };
    if (!SPECIES[this.state.species]) this.state.species = "cat";
    if (!Array.isArray(this.state.milestones)) this.state.milestones = [];
    this.save();
    this.onChange?.();
  }

  // ---- event hooks (fed from events.js via petEvent) -------------------

  wake() {
    this.lastActivityAt = Date.now();
  }

  onAgentStart() {
    this.wake();
    this.override = null;
    this.agentRunning = true;
    if (this.state.stage === "egg") {
      this.state.stage = "hatchling";
      this.setOverride("sparkle", 3_000, "hello world!");
      this.save();
    }
  }

  onAgentSettled() {
    this.wake();
    this.agentRunning = false;
    const quip = Math.random() < 0.4 ? this.speciesQuip() : undefined;
    this.setOverride("happy", 2_000, quip);
    this.save();
  }

  onMessageUpdate() {
    this.wake();
    this.override = null;
    this.lastStreamAt = Date.now();
  }

  onToolStart(toolCallId, toolName, args, parentToolCallId) {
    this.wake();
    this.override = null;
    this.activeTools.set(toolCallId, { name: toolName, args, parent: parentToolCallId });
  }

  onToolEnd(toolCallId, isError) {
    this.wake();
    this.activeTools.delete(toolCallId);
    if (isError) {
      this.state.oops++;
      this.setOverride("sad", 2_200);
    } else {
      this.state.tools++;
      this.addXp(1);
      if (this.state.tools === 1) this.milestone("first-tool");
      if (this.state.tools === 25) this.milestone("tool-25");
    }
    this.save();
  }

  onTurnEnd() {
    this.wake();
    this.state.turns++;
    this.addXp(1);
    if (this.state.turns === 25) this.milestone("turn-25");
  }

  onModelSelect() {
    this.react("surprised", 2_000, "new brain!");
  }

  onThinkingLevel() {
    this.react("thinking", 2_500, "bigger brain~");
  }

  onCompact() {
    this.react("tidy", 3_000, "sweeping up~");
  }

  onError() {
    this.react("sad", 2_200);
  }

  // ---- interactions ----------------------------------------------------

  feed() {
    this.state.fullness = clamp(this.state.fullness + 40);
    this.state.happiness = clamp(this.state.happiness + 10);
    this.setOverride("eating", 2_500);
    this.save();
  }

  nap() {
    this.state.energy = clamp(this.state.energy + 25);
    this.state.happiness = clamp(this.state.happiness + 4);
    this.setOverride("sleep", 4_000, "zZ zZ");
    this.save();
  }

  play() {
    this.state.happiness = clamp(this.state.happiness + 12);
    this.state.energy = clamp(this.state.energy - 6);
    this.setOverride("playing", 4_000);
    this.save();
  }

  dance() {
    this.state.happiness = clamp(this.state.happiness + 6);
    this.setOverride("dancing", 4_000);
    this.save();
  }

  petPet() {
    this.state.happiness = clamp(this.state.happiness + 8);
    this.setOverride("happy", 2_500, this.speciesQuip());
    this.save();
  }

  transformTo(speciesId) {
    this.state.species = speciesId;
    this.setOverride("sparkle", 3_000);
    this.save();
    return SPECIES[speciesId].greet;
  }

  rename(name) {
    this.state.name = name.slice(0, 20);
    this.save();
  }

  speciesQuip() {
    return pick(SPECIES[this.state.species]?.sounds ?? SPECIES.cat.sounds);
  }

  // ---- internals -------------------------------------------------------

  addXp(amount) {
    const s = this.state;
    const before = s.stage;
    s.xp += amount;
    if (before === "hatchling" && s.xp >= ADULT_XP) {
      s.stage = "adult";
      this.setOverride("sparkle", 3_000, "evolving!");
      this.milestone("adult");
      this.save();
    }
    if (s.xp >= 100) this.milestone("xp-100");
  }

  milestone(id) {
    if (this.state.milestones.includes(id)) return;
    this.state.milestones.push(id);
    this.save();
  }

  setOverride(scene, ms, bubble) {
    this.override = { scene, until: Date.now() + ms, bubble };
  }

  react(scene, ms, bubble) {
    this.setOverride(scene, ms, bubble);
  }

  // ---- scene computation -----------------------------------------------

  computeScene(now) {
    if (this.override && now < this.override.until) return this.override.scene;
    if (this.activeTools.size > 0) return "working";
    if (now - this.lastStreamAt < STREAMING_RECENT_MS) return "talking";
    if (this.agentRunning) return "thinking";
    if (this.state.fullness < 10) return "sick";
    if (now - this.lastActivityAt > SLEEP_AFTER_MS) return "sleep";
    return "idle";
  }

  eyesFor(scene) {
    switch (scene) {
      case "sleep": return "-.-";
      case "working": case "tidy": return this.frame % 2 === 0 ? ">_<" : "-_-";
      case "eating": return "^.^";
      case "happy": case "dancing": return "^▽^";
      case "sad": return "T.T";
      case "sick": return "x_x";
      case "surprised": return "O.O";
      case "sparkle": return this.frame % 2 === 0 ? "^▽^" : ">_<";
      case "idle": return this.frame % 8 === 0 ? "-.-" : "o.o";
      default: return "o.o";
    }
  }

  bubbleFor(scene) {
    if (this.override && this.override.scene === scene && this.override.bubble && Date.now() < this.override.until) {
      return this.override.bubble;
    }
    const f = this.frame;
    switch (scene) {
      case "sleep": return ["z", "Z", "z", "Z"][f % 4];
      case "thinking": return ["...", "hmm", "what if...", "aha!"][f % 4];
      case "talking": return f % 10 === 9 ? this.speciesQuip() : ["♪", "♫", "~", "♪"][f % 4];
      case "eating": return f % 8 === 7 ? this.speciesQuip() : ["nom", "chomp", "yum!", "mlem"][f % 4];
      case "happy": return ["yay!", "wheee!", "★", "hooray"][f % 4];
      case "sad": return ["ow :(", "sigh...", "hic", "..."][f % 4];
      case "playing": return f % 4 === 0 ? "boing!" : ["O", " O", "  O", " O"][f % 4];
      case "dancing": return ["♪♫", "♫♪", "♪", "♫"][f % 4];
      case "sick": return ["cough...", "*hack*", "need food...", "..."][f % 4];
      case "tidy": return ["sweep~", "tidy!", "all clean!", "sweep sweep"][f % 4];
      case "surprised": return ["!!", "!?", "whoa!", "oh!"][f % 4];
      case "sparkle": return ["✦", "✧ ✦", "✦ ✧", "!!"][f % 4];
      case "working": {
        const tools = [...this.activeTools.values()];
        const first = tools[0];
        if (!first) return "";
        const verb = TOOL_ACTIVITY[first.name] ?? "working";
        const arg = shortArg(first.args);
        const prefix = tools.length > 1 ? `${tools.length}x ` : "";
        return `${prefix}${verb} ${first.name}${arg ? `: ${arg}` : ""}`.slice(0, 30);
      }
      default: return "";
    }
  }

  renderArt(scene) {
    const s = this.state;
    if (s.stage === "egg") {
      return this.frame % 2 === 0
        ? ["  .-.  ", " (   ) ", "  `-'  "]
        : ["   .-. ", "  (   )", "   `-' "];
    }
    const species = SPECIES[s.species] ?? SPECIES.cat;
    let art = species.art(this.frame, this.eyesFor(scene));
    if (scene === "dancing") {
      const pad = this.frame % 2 === 0 ? " " : "";
      art = art.map((l) => pad + l);
    }
    return art;
  }

  moodLabel() {
    const s = this.state;
    if (s.fullness < 10) return "sick";
    if (s.fullness < 25) return "hungry";
    if (s.energy < 20) return "sleepy";
    if (s.happiness > 80) return "loved";
    if (s.happiness < 30) return "grumpy";
    return "content";
  }
}

// ---------- widget DOM ----------

let engine = null;
let widgetEl, cardEl, headNameEl, headMetaEl, artEl, bubbleEl, helpersEl, barsEl, pillEl;
let menuEl, menuStatsEl, renameInput;
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };

function renderCard() {
  if (!engine) return;
  const s = engine.state;
  const now = Date.now();
  const scene = engine.computeScene(now);
  const art = engine.renderArt(scene);
  const bubble = engine.bubbleFor(scene);
  const mood = engine.moodLabel();

  const stageLabel = s.stage === "egg" ? "egg" : s.stage === "hatchling" ? "hatchling" : "adult ★";
  setText(headNameEl, `~ ${s.name} ~`);
  setText(headMetaEl, `${s.species} · ${stageLabel} · ${mood} · xp ${s.xp}`);

  setText(artEl, art.join("\n"));
  artEl.className = scene === "sick" ? "pet-art sick" : scene === "sparkle" ? "pet-art sparkle" : "pet-art";

  // Hungry nag: gentle border pulse + a word in the bubble area
  const starving = s.fullness <= 0;
  cardEl.classList.toggle("pet-alert", starving && scene !== "eating");
  const finalBubble = starving && !bubble ? "feed me!" : bubble;
  setText(bubbleEl, finalBubble);
  bubbleEl.classList.toggle("hidden", !finalBubble);

  const subagents = [...engine.activeTools.values()].filter((t) => t.parent).length;
  helpersEl.classList.toggle("hidden", subagents === 0);
  if (subagents > 0) {
    const wiggle = engine.frame % 2 === 0 ? "(·_·)" : "(·-·)";
    setText(helpersEl, "helpers: " + Array.from({ length: Math.min(subagents, 4) }, () => wiggle).join(" "));
  }

  const bars =
    `${hearts(s.happiness)} hap   ` +
    `${bar(s.energy)} nrg   ` +
    `${bar(s.fullness)} fed`;
  setText(barsEl, bars);

  renderMenuState();
}

function renderMenuState() {
  if (!engine || !menuEl || menuEl.classList.contains("hidden")) return;
  const s = engine.state;
  const tricks = s.milestones.length ? s.milestones.join(", ") : "none yet";
  setText(menuStatsEl,
    `${s.stage}${s.stage === "adult" ? " ★" : ""} · xp ${s.xp} · turns ${s.turns} · tools ${s.tools} · oops ${s.oops}\n` +
    `born ${fmtAge(Date.now() - s.bornAt)} ago\n` +
    `tricks: ${tricks}`);
  for (const b of menuEl.querySelectorAll(".pet-species")) {
    b.classList.toggle("current", b.dataset.species === s.species);
  }
}

function closeMenu() {
  menuEl.classList.add("hidden");
}

function toggleMenu() {
  if (menuEl.classList.contains("hidden")) {
    menuEl.querySelector(".pet-menu-hide").textContent = engine.state.muted ? "show pet" : "hide pet";
    menuEl.classList.remove("hidden");
    renameInput.value = engine.state.name;
    renderMenuState(); // after un-hiding: it early-returns while the menu is hidden
  } else {
    closeMenu();
  }
}

function menuButton(label, title, fn) {
  const b = el("button", "pet-menu-btn", label);
  if (title) b.title = title;
  b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
  return b;
}

function buildMenu() {
  menuEl = el("div", "hidden pet-menu");
  const actions = el("div", "pet-menu-actions");
  actions.appendChild(menuButton("feed", "+fullness", () => { engine.feed(); renderCard(); }));
  actions.appendChild(menuButton("nap", "+energy", () => { engine.nap(); renderCard(); }));
  actions.appendChild(menuButton("play", "+happiness −energy", () => { engine.play(); renderCard(); }));
  actions.appendChild(menuButton("dance", "+happiness", () => { engine.dance(); renderCard(); }));
  actions.appendChild(menuButton("pet", "hearts!", () => { engine.petPet(); renderCard(); }));
  menuEl.appendChild(actions);

  const speciesRow = el("div", "pet-menu-species");
  for (const id of Object.keys(SPECIES)) {
    const b = menuButton(id, null, () => {
      engine.transformTo(id);
      renderCard();
    });
    b.classList.add("pet-species");
    b.dataset.species = id;
    speciesRow.appendChild(b);
  }
  menuEl.appendChild(speciesRow);

  const renameRow = el("div", "pet-menu-rename");
  renameInput = el("input", "pet-rename-input");
  renameInput.maxLength = 20;
  renameInput.placeholder = "new name…";
  renameInput.addEventListener("click", (e) => e.stopPropagation());
  renameInput.addEventListener("keydown", (e) => {
    e.stopPropagation(); // don't let the global Esc/stop stack eat it
    if (e.key === "Enter") commitRename();
    if (e.key === "Escape") { closeMenu(); renameInput.blur(); }
  });
  const ok = menuButton("rename", null, commitRename);
  renameRow.appendChild(renameInput);
  renameRow.appendChild(ok);
  menuEl.appendChild(renameRow);

  menuStatsEl = el("div", "pet-menu-stats");
  menuEl.appendChild(menuStatsEl);

  const hideBtn = menuButton("hide pet", null, () => {
    engine.state.muted = !engine.state.muted;
    engine.save();
    applyMute();
    closeMenu();
  });
  hideBtn.classList.add("pet-menu-hide");
  menuEl.appendChild(hideBtn);

  // Outside click closes (capture so the card's own toggle doesn't re-open)
  document.addEventListener("click", (e) => {
    if (!menuEl.classList.contains("hidden") && !widgetEl.contains(e.target)) closeMenu();
  });
  return menuEl;
}

function commitRename() {
  const name = renameInput.value.trim();
  if (!name) return;
  engine.rename(name);
  renderCard();
}

function applyMute() {
  const muted = engine.state.muted;
  cardEl.classList.toggle("hidden", muted);
  pillEl.classList.toggle("hidden", !muted);
  // Reserved transcript padding so the floating card never covers content
  document.body.classList.toggle("pet-on", !muted);
  if (muted) closeMenu();
}

export function initPet() {
  engine = new PetEngine(PetEngine.restore());
  engine.onChange = renderCard;

  widgetEl = el("div", "pet-widget");
  widgetEl.id = "pet-widget";

  cardEl = el("div", "pet-card");
  cardEl.title = "Click for pet options";
  const head = el("div", "pet-head");
  headNameEl = el("span", "pet-name");
  headMetaEl = el("span", "pet-meta");
  head.appendChild(headNameEl);
  head.appendChild(document.createTextNode(" "));
  head.appendChild(headMetaEl);
  cardEl.appendChild(head);

  const artRow = el("div", "pet-art-row");
  artEl = el("pre", "pet-art");
  bubbleEl = el("span", "pet-bubble hidden");
  artRow.appendChild(artEl);
  artRow.appendChild(bubbleEl);
  cardEl.appendChild(artRow);

  helpersEl = el("div", "pet-helpers hidden");
  cardEl.appendChild(helpersEl);

  barsEl = el("div", "pet-bars");
  cardEl.appendChild(barsEl);

  cardEl.addEventListener("click", (e) => { e.stopPropagation(); toggleMenu(); });
  widgetEl.appendChild(cardEl);

  // Muted state: a small dim pill so the pet can always be summoned back
  pillEl = el("button", "pet-pill hidden", "pet off");
  pillEl.title = "Your pi pet is hidden — click to manage";
  pillEl.addEventListener("click", (e) => { e.stopPropagation(); toggleMenu(); });
  widgetEl.appendChild(pillEl);

  menuEl = buildMenu();
  widgetEl.appendChild(menuEl);

  // Inside #composer-wrap: the CSS anchors the card to it (absolute above the
  // composer block), and viewer-mode hides it along with the rest of the chrome
  $("#composer-wrap").appendChild(widgetEl);

  // Cross-tab sync: another tab fed/renamed/evolved the pet — adopt it.
  window.addEventListener("storage", (e) => {
    if (e.key !== SAVE_KEY || !e.newValue) return;
    try { engine.adoptExternal(JSON.parse(e.newValue)); } catch { /* ignore malformed */ }
  });

  applyMute();
  renderCard();
  engine.start();
}

/** Close the pet menu if open; returns true when it consumed the key. */
export function closePetMenuForEsc() {
  if (menuEl && !menuEl.classList.contains("hidden")) { closeMenu(); return true; }
  return false;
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
    case "turn_end": engine.onTurnEnd(); break;
    case "model_select": engine.onModelSelect(); break;
    case "thinking_level_select": engine.onThinkingLevel(); break;
    case "compaction_start": engine.onCompact(); break;
    case "error": engine.onError(); break;
  }
}