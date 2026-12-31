// Pixel-mode gamification engine — XP, levels, ranks, streaks, achievements.
// Pure state + hooks: presentation (HUD, toasts, confetti, status modal)
// lives in gameui.js and only renders inside pixel mode. State is
// per-browser localStorage (piweb-game), versioned, never sent anywhere.
//
// Design (spec 2026-12-28): purely additive joy — no punishment mechanics.
// The engine runs silently regardless of pixel mode so toggling the mode
// never resets progress; only presentation is mode-gated.

import { addJournal } from "./journal.js";

const GAME_KEY = "piweb-game";
const GAME_VERSION = 2;

function defaults() {
  return {
    v: GAME_VERSION,
    xp: 0,
    msgs: 0, tools: 0, forks: 0, exports: 0, compacts: 0, hints: 0,
    edits: 0, todosDone: 0, sprites: 0, personalities: 0, pixelMode: 0,
    hintSources: [],
    streak: { count: 0, lastDay: null },
    firstOfDayDay: null,
    achievements: {}, // id -> ISO timestamp
    // v2: cosmetic decor layer. Only the *selection* is stored — unlocks are
    // derived from existing levels/achievements (cosmeticUnlocked), so an
    // existing user automatically qualifies for everything they earned.
    decor: { selected: {} },
    resetAt: 0,        // multi-tab guard: a reset must not be undone by a stale tab
  };
}

let state = load();

function hydrate(s) {
  // the single "bedroom" slot was split up so its pieces can be combined
  const sel = s.decor?.selected;
  if (sel?.bedroom) {
    const slot = { bedroom_art: "bedwall", bedroom_runner: "bedfloor", bedroom_lights: "bedlights" }[sel.bedroom];
    if (slot && !sel[slot]) sel[slot] = sel.bedroom;
    delete sel.bedroom;
  }
  return {
    ...defaults(), ...s,
    streak: { ...defaults().streak, ...(s.streak || {}) },
    decor: { selected: {}, ...(s.decor || {}) },
  };
}

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(GAME_KEY));
    if (s && s.v === 1) {
      // v1 → v2 migration: add the decor layer. Progression is untouched —
      // XP, level, counters, streak and achievements carry over as-is, and
      // every cosmetic the user already qualifies for is available at once.
      s.v = GAME_VERSION;
      const migrated = hydrate(s);
      try { localStorage.setItem(GAME_KEY, JSON.stringify(migrated)); } catch { /* persist on next save */ }
      return migrated;
    }
    if (s && s.v === GAME_VERSION) return hydrate(s);
  } catch { /* corrupt/unversioned state starts fresh */ }
  return defaults();
}

function save() {
  try {
    // Multi-tab guard: fold in anything another tab wrote since our last
    // read — union achievements (two tabs seeing the same event must not
    // lose one), take the higher XP unless a reset is newer, and honour a
    // reset from another tab instead of resurrecting old progress.
    let cur = null;
    try { cur = JSON.parse(localStorage.getItem(GAME_KEY)); } catch { /* unreadable */ }
    if (cur && cur.v === GAME_VERSION) {
      if ((cur.resetAt || 0) > (state.resetAt || 0) && !state.resetAt) {
        state = { ...defaults(), resetAt: cur.resetAt };
      } else {
        for (const [id, at] of Object.entries(cur.achievements || {})) {
          if (!state.achievements[id]) state.achievements[id] = at;
        }
        if ((cur.xp || 0) > state.xp && !state.resetAt) state.xp = cur.xp;
      }
    }
    localStorage.setItem(GAME_KEY, JSON.stringify(state));
  } catch { /* full/blocked */ }
}

export function getGameState() { return state; }

// T34: wipe everything the companion earned — xp/level, counters, streak,
// achievements and decor selections. The custom sprite, personality and the
// pixel-mode setting live under their own localStorage keys and survive a
// reset. resetAt stamps the wipe so other tabs' stale saves can't undo it.
export function resetGame() {
  state = { ...defaults(), resetAt: Date.now() };
  save();
  window.dispatchEvent(new CustomEvent("piweb-xp", {
    detail: { amount: 0, total: 0, level: 1, leveledUp: false },
  }));
}

// Another tab changed progression: follow it (stale-write protection — a tab
// that reloads state on every storage event can't clobber newer progress).
window.addEventListener("storage", (e) => {
  if (e.key !== GAME_KEY) return;
  const fresh = load();
  if (fresh) {
    state = fresh;
    window.dispatchEvent(new CustomEvent("piweb-xp", {
      detail: { amount: 0, total: state.xp, level: levelForXp(state.xp), leveledUp: false },
    }));
    window.dispatchEvent(new CustomEvent("piweb-decor", { detail: null }));
  }
});

// ---- levels ----
// req(n) = 60 + 40n XP to advance from level n to n+1, so the cumulative
// threshold to REACH level n is cum(n) = (n-1)(60 + 20n): L2 at 100 XP,
// L10 at 2340. Level is derived from total XP, never stored — no drift.
export function levelForXp(xp) {
  let n = 1;
  while (n * (80 + 20 * n) <= xp) n++; // cum(n+1) <= xp
  return n;
}

export function xpProgress(xp) {
  const level = levelForXp(xp);
  const base = (level - 1) * (60 + 20 * level); // cum(level)
  return { level, into: xp - base, req: 60 + 40 * level };
}

// Rank titles — one per level; beyond the table: "Lv N, Ascended".
// Draft names (Rob's veto list — rename freely).
const RANKS = [
  "Bit Runner", "Byte Knight", "Cache Squire", "Kernel Acolyte",
  "Daemon Monk", "Prompt Paladin", "Stack Wizard", "Root Bard",
  "Archive Archmage", "Kernel Lord", "Sprite Shepherd", "Crumb Chronicler",
  "Monitor Mage", "Pixel Poet", "Toast Tactician", "Bread Baron",
];
export function rankName(level) {
  return level <= RANKS.length ? RANKS[level - 1] : `Lv ${level}, Ascended`;
}

// ---- XP ----
function addXp(n) {
  const before = levelForXp(state.xp);
  state.xp += n;
  const level = levelForXp(state.xp);
  if (level > before) addJournal("progress", `Reached level ${level} — ${rankName(level)}.`);
  window.dispatchEvent(new CustomEvent("piweb-xp", {
    detail: { amount: n, total: state.xp, level, leveledUp: level > before },
  }));
}

// ---- streaks / daily bonus ----
function localDay(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function firstOfDayBonus() {
  const today = localDay();
  if (state.firstOfDayDay !== today) {
    state.firstOfDayDay = today;
    addXp(20);
  }
}

function updateStreak() {
  const today = localDay();
  const s = state.streak;
  if (s.lastDay === today) return;
  const yesterday = localDay(new Date(Date.now() - 864e5));
  s.count = s.lastDay === yesterday ? s.count + 1 : 1;
  s.lastDay = today;
}

// ---- hooks (called from composer/transcript/events/export/stats/pet/pixel/todos) ----
export function gameMessageSent(text = "") {
  state.msgs++;
  addXp(5);
  for (const m of text.matchAll(/(^|\s)@([A-Za-z0-9_-]+)/g)) {
    state.hints++;
    if (!state.hintSources.includes(m[2])) state.hintSources.push(m[2]);
    addXp(2);
  }
  firstOfDayBonus();
  updateStreak();
  save();
  checkAchievements({ hour: new Date().getHours() });
}

export function gameToolDone() { state.tools++; addXp(2); save(); checkAchievements(); }
export function gameTurnSettled() { addXp(10); save(); checkAchievements(); }
export function gameFork() { state.forks++; addXp(5); save(); checkAchievements(); }
export function gameExport() { state.exports++; addXp(5); save(); checkAchievements(); }
export function gameCompact() { state.compacts++; addXp(5); save(); checkAchievements(); }
export function gameEdit() { state.edits++; save(); checkAchievements(); }
export function gameTodoDone() { state.todosDone++; save(); checkAchievements(); }
export function gameSpriteSaved() { state.sprites++; save(); checkAchievements(); }
export function gamePersonalitySwitch() { state.personalities++; save(); checkAchievements(); }
export function gamePixelModeOn() { state.pixelMode++; save(); checkAchievements(); }

// ---- achievements (T9) ----
// 8×8 two-colour pixel badges, char-art: '.' transparent, 'o' outline,
// 'b' accent, 'w' gold, 'p' pink, 'c' cyan. Streak tiers reuse the flame
// motif with different accents. `when(state, ctx)` gates each unlock;
// ctx carries transient context (message hour) that isn't persisted.
export const flameGrid = (accent) => [
  `...${accent}....`, `..${accent}${accent}....`, `..${accent}${accent}${accent}...`, `.${accent}${accent}${accent}${accent}${accent}...`,
  `.${accent}${accent}o${accent}${accent}${accent}..`, `.${accent}${accent}o${accent}${accent}${accent}..`,
  `..${accent}${accent}${accent}${accent}...`, `...${accent}....`,
];
export const ACH = [
  { id: "first_steps", name: "First Steps", desc: "Send your first message", when: (s) => s.msgs >= 1,
    grid: ["........", "..ooo...", "..obo...", "..obo...", "..obbo..", "..obbbbo", "..oooooo", "........"] },
  { id: "chatty", name: "Chatty", desc: "Send 50 messages", when: (s) => s.msgs >= 50,
    grid: [".oooooo.", ".obbbbo.", ".obbbbo.", ".oooooo.", "...obo..", "..obo...", "........", "........"] },
  { id: "centurion", name: "Centurion", desc: "Send 100 messages", when: (s) => s.msgs >= 100,
    grid: [".oooooo.", ".obbbbo.", ".obwbbo.", ".obbbbo.", "..obbo..", "..obbo..", "...oo...", "........"] },
  { id: "toolsmith", name: "Toolsmith", desc: "Complete 100 tool calls", when: (s) => s.tools >= 100,
    grid: [".oo.....", "obbo....", "obbo....", ".obbo...", "..obbo..", "...obbo.", "....obbo", ".....oo."] },
  { id: "brancher", name: "Brancher", desc: "Fork a session", when: (s) => s.forks >= 1,
    grid: [".o...o..", ".o...o..", ".oo.oo..", "...o....", "...o....", "...o....", "........", "........"] },
  { id: "editor", name: "Editor", desc: "Edit and resend a message", when: (s) => s.edits >= 1,
    grid: ["......oo", ".....obo", "....obo.", "...obo..", "..obo...", ".obo....", ".ooo....", "........"] },
  { id: "publisher", name: "Publisher", desc: "Export a transcript", when: (s) => s.exports >= 1,
    grid: ["..oooo..", "..obbo..", "..obbo..", "..obbo..", "..obbo..", "..oooo..", "........", "........"] },
  { id: "tidy_mind", name: "Tidy Mind", desc: "Compact a session", when: (s) => s.compacts >= 1,
    grid: ["...o....", "...o....", "...o....", "..ooo...", ".obbbbo.", "obbbbbbo", "obbbbbbo", ".oooooo."] },
  { id: "taskmaster", name: "Taskmaster", desc: "Complete a todo list", when: (s) => s.todosDone >= 1,
    grid: ["..oooo..", "..owwo..", ".oooooo.", ".obbbbo.", ".obbwbo.", ".obwwbo.", ".obbwbo.", ".oooooo."] },
  { id: "night_owl", name: "Night Owl", desc: "Chat between midnight and 5am", when: (s, c) => c.hour >= 0 && c.hour < 5,
    grid: [".o....o.", ".oboobo.", ".obbbbo.", ".obwbwo.", ".obbbbo.", ".obbbbo.", ".o.bb.o.", "........"] },
  { id: "early_bird", name: "Early Bird", desc: "Chat between 5 and 7am", when: (s, c) => c.hour >= 5 && c.hour < 7,
    grid: ["o......o", "oo....oo", ".ob..bo.", ".obbbbo.", "..obbo..", "...oo...", "........", "........"] },
  { id: "explorer", name: "Explorer", desc: "Use three different @hint sources", when: (s) => s.hintSources.length >= 3,
    grid: ["..ooo...", ".occcco.", ".occcco.", "..ooo.o.", "......oo", "........", "........", "........"] },
  { id: "custom_fit", name: "Custom Fit", desc: "Save a custom sprite", when: (s) => s.sprites >= 1,
    grid: ["......oo", ".....opo", "....opo.", "...opo..", "..opo...", ".oppo...", ".obbo...", "..oo...."] },
  { id: "expressionist", name: "Expressionist", desc: "Switch your pet's personality", when: (s) => s.personalities >= 1,
    grid: ["..oooo..", ".obbbbo.", ".obobbo.", ".obbbbo.", ".obwwbo.", ".obbbbo.", "..oooo..", "........"] },
  { id: "pixel_devotee", name: "Pixel Devotee", desc: "Turn on pixel mode", when: (s) => s.pixelMode >= 1,
    grid: [".oooooo.", ".obbbbo.", ".obbbbo.", ".oooooo.", "...oo...", "..oooo..", "........", "........"] },
  { id: "streak_3", name: "Streak 3", desc: "Three days in a row", when: (s) => s.streak.count >= 3, grid: flameGrid("b") },
  { id: "streak_7", name: "Streak 7", desc: "A week of days", when: (s) => s.streak.count >= 7, grid: flameGrid("w") },
  { id: "streak_30", name: "Streak 30", desc: "A month of days", when: (s) => s.streak.count >= 30, grid: flameGrid("p") },
  { id: "streak_100", name: "Eternal Flame", desc: "A hundred days in a row", when: (s) => s.streak.count >= 100, grid: flameGrid("c") },
  { id: "level_10", name: "Kernel Lord", desc: "Reach level 10", when: (s) => levelForXp(s.xp) >= 10,
    grid: ["........", ".w.w.w..", ".w.w.w..", ".wwwww..", ".wwwww..", ".wpwwwp.", ".wwwww..", "........"] },
  // Session-scoped (T35b): unlocked via gameSessionCheck() from the live
  // session's numbers, never through checkAchievements — hence the stub gate.
  { id: "hoarder", name: "Hoarder", desc: "Let a context window hit 90%", when: () => false,
    grid: ["..b..b..", "..bb.bb.", ".oooooo.", ".obbbbo.", ".obwwbo.", ".obbbbo.", ".oooooo.", "........"] },
  { id: "kondo", name: "Marie Kondo", desc: "Compact one session five times", when: () => false,
    grid: ["...b....", "..bbb...", ".bbwbb..", "..bbb...", "...b....", "........", "........", "........"] },
  { id: "marathon", name: "Marathon", desc: "100 turns in a single session", when: () => false,
    grid: [".o......", ".obbbbb.", ".obbbbb.", ".o......", ".o......", ".o......", "........", "........"] },
  { id: "fullhouse", name: "Full House", desc: "Every comfort tier in one session", when: () => false,
    grid: ["...oo...", "..obbo..", ".obbbbo.", ".obwbwo.", ".obwbwo.", ".obbbbo.", ".oooooo.", "........"] },
];

function checkAchievements(ctx = {}) {
  for (const a of ACH) {
    if (state.achievements[a.id]) continue;
    let ok = false;
    try { ok = a.when(state, ctx); } catch { ok = false; }
    if (ok) {
      state.achievements[a.id] = new Date().toISOString();
      save(); // persist immediately — a crash or tab close must not lose an unlock
      addJournal("progress", `Unlocked the “${a.name}” achievement.`);
      window.dispatchEvent(new CustomEvent("piweb-achievement", { detail: { id: a.id } }));
    }
  }
}

// ---- session-scoped achievements (T35b) ----
// Fired from pet.js setSessionStats with the live session's numbers — the
// stats row and the trophy case live in different worlds, this is the bridge.
// One-shot: observing the condition once is enough, forever.
const SESSION_ACH = [
  { id: "hoarder", when: (s) => s.ctxPct >= 90 },
  { id: "kondo", when: (s) => s.compactions >= 5 },
  { id: "marathon", when: (s) => s.turns >= 100 },
  { id: "fullhouse", when: (s) => s.turns >= 60 },
];
export function gameSessionCheck(s) {
  for (const a of SESSION_ACH) {
    if (state.achievements[a.id]) continue;
    let ok = false;
    try { ok = a.when(s); } catch { ok = false; }
    if (ok) {
      state.achievements[a.id] = new Date().toISOString();
      save();
      const name = ACH.find((x) => x.id === a.id)?.name || a.id;
      addJournal("progress", `Unlocked the “${name}” achievement.`);
      window.dispatchEvent(new CustomEvent("piweb-achievement", { detail: { id: a.id } }));
    }
  }
}

export function getAchievements() { return ACH; }

// ---- furniture unlocks ----
// What each level adds to the house. The one source of truth: pet.js draws
// from it, the level-up dust lands by it, the Decor tab lists it. minGarden:
// garden pieces that also need the garden to be that wide.
export const FURNITURE = [
  { id: "rug", level: 2, room: "living room", name: "Rug" },
  { id: "lamp", level: 2, room: "office", name: "Desk lamp" },
  { id: "nightstand", level: 2, room: "bedroom", name: "Nightstand + alarm clock" },
  { id: "patch", level: 2, room: "garden", name: "Veggie patch", minGarden: 100 },
  { id: "plant", level: 3, room: "living room", name: "Potted plant" },
  { id: "monitor2", level: 3, room: "office", name: "Second monitor" },
  { id: "cabinet", level: 3, room: "office", name: "Filing cabinet" },
  { id: "flowers", level: 3, room: "garden", name: "Flower bed" },
  { id: "bookshelf", level: 4, room: "living room", name: "Bookshelf" },
  { id: "whiteboard", level: 4, room: "break room", name: "Todo whiteboard" },
  { id: "wallshelf", level: 4, room: "bedroom", name: "Wall shelf" },
  { id: "bench", level: 4, room: "garden", name: "Picnic bench", minGarden: 118 },
  { id: "wardrobe", level: 5, room: "bedroom", name: "Wardrobe" },
  { id: "rack", level: 5, room: "office", name: "Server rack" },
  { id: "birdhouse", level: 5, room: "garden", name: "Birdhouse" },
  { id: "tv", level: 6, room: "living room", name: "CRT television" },
  { id: "cooler", level: 6, room: "break room", name: "Water cooler" },
  { id: "lamppost", level: 6, room: "garden", name: "Lamp post", minGarden: 108 },
  { id: "telescope", level: 7, room: "bedroom", name: "Telescope" },
  { id: "corkboard", level: 7, room: "office", name: "Corkboard" },
  { id: "couch", level: 7, room: "break room", name: "Couch" },
  { id: "pond", level: 7, room: "garden", name: "Pond" },
  { id: "fireplace", level: 8, room: "living room", name: "Fireplace" },
  { id: "cityview", level: 8, room: "office", name: "City view" },
  { id: "recordplayer", level: 9, room: "bedroom", name: "Record player" },
  { id: "vending", level: 9, room: "break room", name: "Vending machine" },
  { id: "stringlights", level: 10, room: "living room", name: "String lights" },
  { id: "sidescreen", level: 10, room: "office", name: "Gold side screen" },
  { id: "beanbag", level: 11, room: "bedroom", name: "Beanbag" },
  { id: "arcade", level: 12, room: "office", name: "Arcade cabinet" },
];
const FURNITURE_LEVEL = Object.fromEntries(FURNITURE.map((f) => [f.id, f.level]));
export function furnitureOwned(id, st = state) {
  return (st === state ? currentLevel() : levelForXp(st.xp)) >= FURNITURE_LEVEL[id];
}

// ---- studio previews ----
// The pet studio tries levels and decor on without owning them. Page-local
// and kept out of `state`, so nothing here can ever be saved as progress.
let preview = { level: null, decor: null };
export function previewLevel(level) { preview.level = level; }
export function previewDecor(slot, id) { preview.decor = { ...preview.decor, [slot]: id }; }
export function currentLevel() { return preview.level ?? levelForXp(state.xp); }

// ---- cosmetic unlocks (v2) ----
// Permanent cosmetic rewards layered on the EXISTING progression: level and
// achievement gates only — no currency, no purchases, no new mechanics.
// Session comfort upgrades (mug, lamp glow, crew photo, windowsill plant) are
// derived from the live session and stay where they are; these belong to the
// user's companion across sessions. Unlocks are *derived*, never stored, so
// existing users automatically qualify for everything they already earned.
export const COSMETICS = [
  { id: "rug_classic", slot: "rug", name: "Classic red rug", unlock: { level: 2 } },
  { id: "rug_blue", slot: "rug", name: "Blue rug", unlock: { level: 3 } },
  { id: "rug_pattern", slot: "rug", name: "Patterned rug", unlock: { achievement: "chatty" } },
  { id: "lamp_classic", slot: "lamp", name: "Gold lamp", unlock: { level: 2 } },
  { id: "lamp_green", slot: "lamp", name: "Banker's lamp", unlock: { achievement: "early_bird" } },
  { id: "lamp_violet", slot: "lamp", name: "Violet lamp", unlock: { level: 6 } },
  { id: "plant_classic", slot: "plant", name: "Leafy plant", unlock: { level: 3 } },
  { id: "plant_bloom", slot: "plant", name: "Flowering pot", unlock: { achievement: "taskmaster" } },
  { id: "plant_cactus", slot: "plant", name: "Cactus", unlock: { level: 5 } },
  { id: "shelf_none", slot: "shelf", name: "Bare shelf", unlock: { level: 4 } },
  { id: "shelf_globe", slot: "shelf", name: "Shelf globe", unlock: { achievement: "explorer" } },
  { id: "shelf_cup", slot: "shelf", name: "Gold cup", unlock: { level: 8 } },
  { id: "garden_none", slot: "garden", name: "No ornament", unlock: { level: 1 } },
  { id: "garden_bath", slot: "garden", name: "Bird bath", unlock: { level: 7 } },
  { id: "garden_lantern", slot: "garden", name: "Garden lantern", unlock: { achievement: "night_owl" } },
  { id: "garden_chime", slot: "garden", name: "Doorway chime", unlock: { level: 9 } },
  { id: "trophy_none", slot: "trophy", name: "No display", unlock: { level: 1 } },
  { id: "trophy_shelf", slot: "trophy", name: "Trophy shelf", unlock: { achievement: "level_10" } },
  { id: "bed_classic", slot: "bed", name: "Red blanket", unlock: { level: 1 } },
  { id: "bed_blue", slot: "bed", name: "Blue blanket", unlock: { level: 3 } },
  { id: "bed_moss", slot: "bed", name: "Moss blanket", unlock: { level: 6 } },
  { id: "bed_star", slot: "bed", name: "Starry quilt", unlock: { achievement: "night_owl" } },
  { id: "bedwall_none", slot: "bedwall", name: "Bare wall", unlock: { level: 1 } },
  { id: "bedroom_art", slot: "bedwall", name: "Framed print", unlock: { level: 5 } },
  { id: "bedroom_rocket", slot: "bedwall", name: "Rocket poster", unlock: { achievement: "marathon" } },
  { id: "bedfloor_none", slot: "bedfloor", name: "Bare boards", unlock: { level: 1 } },
  { id: "bedroom_runner", slot: "bedfloor", name: "Bedside runner", unlock: { achievement: "kondo" } },
  { id: "bedroom_sheepskin", slot: "bedfloor", name: "Sheepskin", unlock: { level: 8 } },
  { id: "bedlights_none", slot: "bedlights", name: "No lights", unlock: { level: 1 } },
  { id: "bedroom_lights", slot: "bedlights", name: "Fairy lights", unlock: { achievement: "night_owl" } },
  { id: "officewall_none", slot: "officewall", name: "Bare wall", unlock: { level: 1 } },
  { id: "office_neon", slot: "officewall", name: "Neon pi", unlock: { level: 6 } },
  { id: "office_map", slot: "officewall", name: "World map", unlock: { achievement: "explorer" } },
  { id: "cabinet_none", slot: "cabinet", name: "Nothing on top", unlock: { level: 3 } },
  { id: "cabinet_duck", slot: "cabinet", name: "Rubber duck", unlock: { level: 4 } },
  { id: "cabinet_bonsai", slot: "cabinet", name: "Bonsai", unlock: { achievement: "taskmaster" } },
];

export function cosmeticUnlocked(item, st = state) {
  if (!item || !item.unlock) return true;
  if (item.unlock.level != null && levelForXp(st.xp) < item.unlock.level) return false;
  if (item.unlock.achievement && !st.achievements[item.unlock.achievement]) return false;
  return true;
}

// slot → heading, in the order the Decor tab and the studio list them
export const DECOR_SLOTS = {
  rug: "Living room — rug", plant: "Living room — plant",
  bed: "Bedroom — bed", bedwall: "Bedroom — wall", shelf: "Bedroom — wall shelf", bedfloor: "Bedroom — floor",
  bedlights: "Bedroom — lights", trophy: "Bedroom — trophy display",
  lamp: "Office — lamp", officewall: "Office — wall", cabinet: "Office — filing cabinet", garden: "Garden",
};

export function getDecorSelected() {
  const own = (state.decor && state.decor.selected) || {};
  return preview.decor ? { ...own, ...preview.decor } : own;
}

export function setDecorSelected(slot, id) {
  const item = COSMETICS.find((c) => c.id === id);
  if (!item || item.slot !== slot || !cosmeticUnlocked(item)) return false;
  if (!state.decor) state.decor = { selected: {} };
  state.decor.selected[slot] = id;
  save();
  addJournal("decor", `Redecorated: ${item.name.toLowerCase()}.`);
  window.dispatchEvent(new CustomEvent("piweb-decor", { detail: { slot, id } }));
  return true;
}