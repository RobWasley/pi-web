// Environment layer — time of day, season and the rare ambient
// events, all derived from the browser's local clock and the existing weather
// reading. Pure state + math: pet.js reads it while rendering; nothing here
// touches the DOM.
//
// Design rules (from the companion-evolution brief):
//   - The weather system stays authoritative for precipitation: season only
//     tints scenery and adds compatible layers (it never makes it snow
//     because it is December).
//   - Events are rare, scheduled, and cooldown-gated; no AI involved.

// ---- time of day ----
// Bands (local hours): early morning 5–8, day 8–17, evening 17–20, night the
// rest.
export function timeBand(h = new Date().getHours()) {
  if (h >= 5 && h < 8) return "morning";
  if (h >= 8 && h < 17) return "day";
  if (h >= 17 && h < 20) return "evening";
  return "night";
}

// The dynamic day/night lighting layer (preview override, ambient tints,
// band-driven skies) was removed on Rob's request (2026-12-31, again): the
// diorama keeps the original FIXED night backdrop. timeBand() survives only
// as real-clock information (World panel text, event gating in tickEvents).

// ---- season (UK months) ----
export function season(d = new Date()) {
  const m = d.getMonth(); // 0-based
  if (m >= 2 && m <= 4) return "spring";
  if (m >= 5 && m <= 7) return "summer";
  if (m >= 8 && m <= 10) return "autumn";
  return "winter";
}
const SEASON_MONTHS = { spring: [2, 3, 4], summer: [5, 6, 7], autumn: [8, 9, 10], winter: [11, 0, 1] };
export function seasonName(s) { return s; }

// ---- seasonal scenery palette ----
// Compatible variations on the existing greens/browns — same silhouettes,
// different fills. pet.js draws trees/grass through these so the artwork is
// layered, not replaced.
const SEASON_COLORS = {
  spring: { grass: "#5d8a3c", grassDark: "#3f6027", canopy: "#5d8a3c", canopyDark: "#375226", canopyHi: "#7aa854", far: "#4a7a38", farShade: "#375226", flowers: true },
  summer: { grass: "#5d8a3c", grassDark: "#3f6027", canopy: "#5d8a3c", canopyDark: "#375226", canopyHi: "#7aa854", far: "#4a6e35", farShade: "#375226", flowers: false },
  autumn: { grass: "#6e7a3a", grassDark: "#4a5527", canopy: "#b06a2a", canopyDark: "#7a4a1e", canopyHi: "#d98e3a", far: "#8a5a28", farShade: "#5a3a1a", flowers: false },
  winter: { grass: "#5a6e50", grassDark: "#3d4a37", canopy: "#4a5e46", canopyDark: "#33422f", canopyHi: "#5d7a54", far: "#44584a", farShade: "#2e3d31", flowers: false },
};
export function seasonColors(s = season()) { return SEASON_COLORS[s]; }

// ---- ambient events ----
// Rare, scheduled bits of life. Each event has a next-allowed timestamp and
// runs only when its conditions hold; when conditions fail the schedule simply
// slips. pet.js draws the active event and clears it when done.
//   bird        — a small visitor hops across the garden (day, not raining)
//   shootingStar — a streak across the night sky (night, clear)
//   leafFall    — a few leaves drift down (autumn, any light weather)
const events = {
  bird: { until: 0, startAt: 0, dur: 0, nextAt: Date.now() + 120_000 + Math.random() * 300_000 },
  shootingStar: { until: 0, startAt: 0, dur: 0, nextAt: Date.now() + 60_000 + Math.random() * 240_000 },
  leafFall: { until: 0, startAt: 0, dur: 0, nextAt: Date.now() + 90_000 + Math.random() * 240_000 },
};
export function getEvent(name) { return events[name]; }
export function activeEvents(now = Date.now()) {
  const out = [];
  for (const [name, ev] of Object.entries(events)) if (ev.until > now) out.push(name);
  return out;
}

// Test hook (probe.mjs): clear every event's active window and cooldown so a
// scheduling check starts from a known-clean state instead of racing whatever
// the live engine tick happened to start moments ago.
export function resetEvents() {
  for (const ev of Object.values(events)) { ev.until = 0; ev.nextAt = 0; }
}

// Called from the pet tick (cheap; only runs when the companion is active).
// Returns the name of an event that just started, so the journal can note it.
export function tickEvents(now = Date.now(), ctx = {}) {
  const { weather = null, band = timeBand() } = ctx;
  const wet = weather && (weather.code >= 51); // any precip code
  let started = null;
  const maybe = (name, ok, dur, gap) => {
    const ev = events[name];
    if (ev.until > now) return;
    if (now < ev.nextAt || !ok) return;
    ev.until = now + dur;
    ev.startAt = now;
    ev.dur = dur;
    ev.nextAt = now + dur + gap * (0.6 + Math.random() * 0.8);
    started = started || name;
  };
  maybe("bird", band === "day" || band === "morning", 9000, 20 * 60_000);
  maybe("shootingStar", band === "night" && !wet, 1600, 10 * 60_000);
  maybe("leafFall", season() === "autumn", 7000, 8 * 60_000);
  return started;
}

// First-snow-of-season tracking for the journal: remember the season key we
// last saw snow in (persisted, so a page reload doesn't re-note it) and let a
// snow reading after a snow-free spell be logged once per season.
const SNOW_KEY = "piweb-journal-snow";
export function noteSnow(seasonName_) {
  const key = `${new Date().getFullYear()}-${seasonName(seasonName_)}`;
  let last = null;
  try { last = localStorage.getItem(SNOW_KEY); } catch { /* blocked */ }
  if (last === key) return false;
  try { localStorage.setItem(SNOW_KEY, key); } catch { /* blocked */ }
  return true;
}