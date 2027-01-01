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

import { getWeatherLocation } from "./weather.js";

// ---- time of day ----
// Everything follows the height of the real sun at the weather location, so
// dusk comes at four in January and ten in June, and the light drifts rather
// than switching. Two earlier cycles were removed for being jarring: they
// jumped between fixed palettes and washed the whole canvas. So: only the sky
// (and what you see through a window) changes colour, and it stays muted.
const RAD = Math.PI / 180;
function sunAt(d = new Date()) {
  const { lat, lon } = getWeatherLocation();
  const day = (d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5;
  const b = 2 * Math.PI * (day - 81) / 365;
  const eot = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b);   // minutes
  const decl = -23.44 * RAD * Math.cos(2 * Math.PI * (day + 10) / 365);
  let ha = (((day % 1) * 24 - 12) * 15 + lon + eot / 4);                          // degrees past local noon
  ha = ((ha + 540) % 360) - 180;
  const sin = Math.sin(lat * RAD) * Math.sin(decl) + Math.cos(lat * RAD) * Math.cos(decl) * Math.cos(ha * RAD);
  return { elev: Math.asin(sin) / RAD, ha };
}

// The studio can hold any time of day; null goes back to the real sun.
const SUNS = { dawn: { elev: 0, ha: -60 }, day: { elev: 25, ha: 15 }, dusk: { elev: 0, ha: 60 }, night: { elev: -30, ha: 180 } };
let heldSun = null;
export function previewTime(name) { heldSun = SUNS[name] || null; }
const sunNow = () => heldSun || sunAt();

export function timeBand() {
  const { elev, ha } = sunNow();
  return elev < -6 ? "night" : elev >= 6 ? "day" : ha < 0 ? "morning" : "evening";
}

// Sky colours by sun height in degrees, blended in between: top of the sky,
// middle, and down by the grass.
const SKY = [
  [-10, "#0a0e22", "#131a34", "#131a34"],
  [-5, "#10162e", "#1f2444", "#33304e"],
  [0, "#1b2744", "#37405f", "#6b5566"],
  [6, "#263a5a", "#426080", "#6d7c8c"],
  [16, "#2b4565", "#456a8a", "#5f859c"],
].map(([e, ...cols]) => [e, cols.map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)))]);
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const ease = (lo, hi, v) => { const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo))); return t * t * (3 - 2 * t); };

// light: 0 at night, 1 by day. stars: the other way round, gone by sunrise.
// cloud (0..1) greys a daytime sky.
export function skyAt(elev, cloud = 0) {
  let i = 0;
  while (i < SKY.length - 2 && elev > SKY[i + 1][0]) i++;
  const [e0, c0] = SKY[i], [e1, c1] = SKY[i + 1];
  const t = Math.min(1, Math.max(0, (elev - e0) / (e1 - e0)));
  const light = ease(-10, 4, elev);
  const cols = c0.map((c, k) => {
    const rgb = mix(c, c1[k], t), grey = (rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11) * 0.95;
    return mix(rgb, [grey, grey * 1.02, grey * 1.08], cloud * light * 0.6).map(Math.round);
  });
  return { cols, light, stars: 1 - ease(-10, -2, elev) };
}

// What pet.js draws each frame. Cloud drifts in over a minute or so, so a new
// weather reading never makes the sky jump.
let cloud = null, cloudAt = 0;
export function getSky(weather, now = Date.now()) {
  const target = weather && weather.code >= 3 ? 1 : weather && weather.code === 2 ? 0.25 : 0;
  cloud = cloud == null || heldSun ? target : cloud + (target - cloud) * Math.min(1, (now - cloudAt) / 20_000);
  cloudAt = now;
  const sun = sunNow();
  return { ...skyAt(sun.elev, cloud), sun, sunlight: ease(-2, 4, sun.elev) * (1 - cloud) };
}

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