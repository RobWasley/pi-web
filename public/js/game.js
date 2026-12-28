// Pixel-mode gamification engine — XP, levels, ranks, streaks.
// Pure state + hooks: presentation (HUD, toasts, confetti, status modal)
// lives in gameui.js and only renders inside pixel mode. State is
// per-browser localStorage (piweb-game), versioned, never sent anywhere.
//
// Design (spec 2026-12-28): purely additive joy — no punishment mechanics.
// The engine runs silently regardless of pixel mode so toggling the mode
// never resets progress; only presentation is mode-gated.

const GAME_KEY = "piweb-game";
const GAME_VERSION = 1;

function defaults() {
  return {
    v: GAME_VERSION,
    xp: 0,
    msgs: 0, tools: 0, forks: 0, exports: 0, compacts: 0, hints: 0,
    streak: { count: 0, lastDay: null },
    firstOfDayDay: null,
    achievements: {}, // id -> ISO timestamp (filled by T9)
  };
}

let state = load();

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(GAME_KEY));
    if (s && s.v === GAME_VERSION) {
      return { ...defaults(), ...s, streak: { ...defaults().streak, ...(s.streak || {}) } };
    }
  } catch { /* corrupt/unversioned state starts fresh */ }
  return defaults();
}

function save() {
  try { localStorage.setItem(GAME_KEY, JSON.stringify(state)); } catch {}
}

export function getGameState() { return state; }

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

// ---- hooks (called from composer/transcript/events/export/stats) ----
export function gameMessageSent(text = "") {
  state.msgs++;
  addXp(5);
  if (/(^|\s)@([A-Za-z0-9_-]+)/.test(text)) { state.hints++; addXp(2); }
  firstOfDayBonus();
  updateStreak();
  save();
}

export function gameToolDone() { state.tools++; addXp(2); save(); }
export function gameTurnSettled() { addXp(10); save(); }
export function gameFork() { state.forks++; addXp(5); save(); }
export function gameExport() { state.exports++; addXp(5); save(); }
export function gameCompact() { state.compacts++; addXp(5); save(); }