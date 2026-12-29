// T32: day/night sky theme for the pixel-art backdrop — dark / light / auto.
//
// The backdrop (banded sky + starfield/cloud layer + horizon glow + dither)
// is driven entirely by CSS custom properties; this module computes them:
//   dark  — the classic indigo night, exactly as before
//   light — full daytime: bright banded sky, clouds, light UI palette
//   auto  — follows the clock with smooth ramps (night → dawn → day → dusk),
//           re-evaluated every minute, so the world eases between states
//           instead of snapping. The UI palette lerps too, on a steeper
//           curve, so text stays readable most of the day.
//
// Dependency-free on purpose: the app (main.js) and the pet studio both
// import this. Preference lives in localStorage `piweb-pixel-theme`.

const THEME_KEY = "piweb-pixel-theme";

export function getSkyTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === "dark" || t === "light" || t === "auto" ? t : "auto";
  } catch { return "auto"; }
}

export function setSkyTheme(mode) {
  try { localStorage.setItem(THEME_KEY, mode); } catch {}
  applySkyTheme();
  window.dispatchEvent(new CustomEvent("piweb-sky-theme", { detail: mode }));
}

// ---- palettes -------------------------------------------------------------

// Banded sky, top → horizon, four hard stops (the pixel-art way of doing a
// gradient). Night is the original T7 palette; dawn warms through mauve into
// an orange horizon; day is a saturated blue-hour sky (Rob's reference: a
// pixel cityscape — deeper blue up top, pale cyan near the horizon) rather
// than a pale wash.
const SKY_NIGHT = ["#161726", "#1a1c2c", "#211d34", "#272041"];
const SKY_DAWN  = ["#2b2140", "#462f58", "#844a60", "#d98a52"];
const SKY_DAY   = ["#4f9ad8", "#72b6e4", "#9ccfe9", "#bcdff0"];

// UI palette flip for light mode — the PICO-8 night set and its daylight
// counterpart. Everything else (accent green, error red, gold) survives both.
const UI_NIGHT = {
  "--bg": "#1a1c2c", "--sidebar-bg": "#131420",
  "--panel": "#252940", "--panel-hover": "#313654",
  "--text": "#f4f4ed", "--text-dim": "#9399b2", "--border": "#454a6b",
  "--accent": "#00e436", "--gold": "#ffec27", "--cyan": "#29adff",
};
const UI_DAY = {
  "--bg": "#eaf4fa", "--sidebar-bg": "#d3e7f2",
  "--panel": "#fbfdfe", "--panel-hover": "#e3f0f8",
  "--text": "#22263a", "--text-dim": "#454e63", "--border": "#8aa5b8",
  // the bright PICO-8 accents wash out on a light sky — darken them
  "--accent": "#067f2e", "--gold": "#a87a00", "--cyan": "#1272b8",
};

const parseHex = (h) => [
  parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16),
];
const NIGHT_RGB = SKY_NIGHT.map(parseHex);
const DAWN_RGB = SKY_DAWN.map(parseHex);
const DAY_RGB = SKY_DAY.map(parseHex);
const UI_NIGHT_RGB = Object.fromEntries(Object.entries(UI_NIGHT).map(([k, v]) => [k, parseHex(v)]));
const UI_DAY_RGB = Object.fromEntries(Object.entries(UI_DAY).map(([k, v]) => [k, parseHex(v)]));

const lerp = (a, b, t) => a + (b - a) * t;
const mix = (c1, c2, t) => [
  Math.round(lerp(c1[0], c2[0], t)),
  Math.round(lerp(c1[1], c2[1], t)),
  Math.round(lerp(c1[2], c2[2], t)),
];
const toHex = (c) => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smoothstep = (x) => { x = clamp01(x); return x * x * (3 - 2 * x); };

// Daylight factor for a clock hour: 0 = deep night, 1 = full day, with
// smoothstep ramps at dawn (5 → 7.5) and dusk (17.5 → 20).
export function daylight(h) {
  if (h < 5) return 0;
  if (h < 7.5) return smoothstep((h - 5) / 2.5);
  if (h < 17.5) return 1;
  if (h < 20) return 1 - smoothstep((h - 17.5) / 2.5);
  return 0;
}

// Piecewise sky: night → dawn → day, so the mid-transition colour is a warm
// dawn rather than a muddy grey midpoint.
function skyBands(d) {
  return NIGHT_RGB.map((n, i) =>
    d <= 0.5 ? mix(n, DAWN_RGB[i], d * 2) : mix(DAWN_RGB[i], DAY_RGB[i], (d - 0.5) * 2));
}

// ---- backdrop layers ------------------------------------------------------

// Starfield: same tile as the original CSS, opacity baked into the SVG so a
// layer can fade out (or become `none`) without touching the background stack.
const STAR_RECTS = [
  [18, 22, 2], [74, 58, 1], [132, 16, 2], [198, 44, 1], [236, 96, 2],
  [46, 120, 1], [104, 150, 2], [168, 118, 1], [214, 170, 2], [28, 176, 1],
];
function starLayer(op) {
  if (op <= 0.02) return "none";
  const rects = STAR_RECTS.map(([x, y, s]) => `<rect x='${x}' y='${y}' width='${s}' height='${s}'/>`).join("");
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='260' height='200'><g fill='#ffffff' fill-opacity='${(0.28 * op).toFixed(3)}'>${rects}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") repeat 0 0 / 260px 200px`;
}

// Thin horizontal cloud streaks for the day sky (300×160 tile) — the
// reference cityscape has dashes, not blobby puffs. Fade in with daylight.
const CLOUD_POS = [[18, 26, 20], [96, 44, 12], [150, 20, 24], [58, 84, 16], [186, 66, 12], [118, 116, 18], [230, 100, 14]];
function cloudLayer(op) {
  if (op <= 0.02) return "none";
  const rects = CLOUD_POS.map(([x, y, w]) =>
    `<rect x='${x}' y='${y}' width='${w}' height='1'/><rect x='${x + 4}' y='${y + 2}' width='${Math.max(4, w - 8)}' height='1'/>`).join("");
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='300' height='160'><g fill='#ffffff' fill-opacity='${(0.4 * op).toFixed(3)}'>${rects}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") repeat 0 0 / 300px 160px`;
}

// A pixel sun — solid disc with a soft halo ring, built from 2px scanline
// rows so it stays blocky. Fades in only once the day is well under way.
function sunLayer(op) {
  if (op <= 0.02) return "none";
  const disc = (r, alpha) => {
    const rows = [];
    for (let dy = -r; dy <= r; dy += 2) {
      const w = Math.floor(Math.sqrt(r * r - dy * dy));
      rows.push(`<rect x='${22 - w}' y='${22 + dy}' width='${w * 2}' height='2'/>`);
    }
    return `<g fill='#f6e27a' fill-opacity='${alpha.toFixed(3)}'>${rows.join("")}</g>`;
  };
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='44' height='44'>${disc(19, 0.28 * op)}${disc(14, 0.95 * op)}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") no-repeat 84% 14% / 44px 44px`;
}

// The sidebar carries its own dimmer starfield — same fade treatment so it
// doesn't stay as white noise over the light theme.
const SIDE_STAR_RECTS = [[24, 30, 1], [88, 14, 2], [150, 52, 1], [40, 92, 1], [120, 120, 2], [176, 140, 1]];
function sideStarLayer(op) {
  if (op <= 0.02) return "none";
  const rects = SIDE_STAR_RECTS.map(([x, y, s]) => `<rect x='${x}' y='${y}' width='${s}' height='${s}'/>`).join("");
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='200' height='160'><g fill='#ffffff' fill-opacity='${(0.16 * op).toFixed(3)}'>${rects}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") repeat 0 0 / 200px 160px`;
}

// ---- apply ----------------------------------------------------------------

export function applySkyTheme() {
  const mode = getSkyTheme();
  const now = new Date();
  const d = mode === "light" ? 1 : mode === "dark" ? 0 : daylight(now.getHours() + now.getMinutes() / 60);
  const body = document.body;
  if (!body) return;

  const bands = skyBands(d);
  bands.forEach((c, i) => body.style.setProperty(`--px-band${i + 1}`, toHex(c)));

  // Stars fade out early in the ramp; clouds take over as the day arrives.
  const starOp = Math.max(0, 1 - d * 1.6);
  body.style.setProperty("--px-star-layer", starLayer(starOp));
  body.style.setProperty("--px-side-star-layer", sideStarLayer(starOp));
  body.style.setProperty("--px-cloud-layer", cloudLayer(d));
  body.style.setProperty("--px-sun-layer", sunLayer(Math.max(0, (d - 0.6) / 0.4)));

  // Horizon glow peaks at dawn/dusk (the 4d(1-d) hump), never quite vanishes.
  const glowA = 0.09 + 0.11 * 4 * d * (1 - d);
  body.style.setProperty("--px-glow", `rgba(255, 138, 61, ${glowA.toFixed(3)})`);

  // Halftone specks — white throughout (the reference's dot texture), a touch
  // stronger by day so they read against the deeper blue.
  const da = 0.028 + 0.015 * d;
  body.style.setProperty("--px-dither", `rgba(255, 255, 255, ${da.toFixed(3)})`);

  // UI palette: on a steeper curve than the sky (u only moves between
  // d = 0.7 and 0.95) so text spends as little time as possible mid-lerp.
  const u = smoothstep((d - 0.7) / 0.25);
  for (const key of Object.keys(UI_NIGHT)) {
    if (u <= 0.01) body.style.removeProperty(key);          // night: CSS defaults
    else if (u >= 0.99) body.style.setProperty(key, UI_DAY[key]); // full day
    else body.style.setProperty(key, toHex(mix(UI_NIGHT_RGB[key], UI_DAY_RGB[key], u)));
  }
  // CRT scanlines soften on the light theme.
  body.style.setProperty("--px-scan-op", lerp(0.14, 0.05, u).toFixed(3));
}

export function initSkyTheme() {
  applySkyTheme();
  // Auto mode eases with the clock — re-evaluate every minute, and whenever
  // the tab becomes visible again (lid closed overnight, etc.).
  setInterval(applySkyTheme, 60_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) applySkyTheme();
  });
  // another tab changed the theme (e.g. Settings in the app tab)
  window.addEventListener("storage", (e) => {
    if (e.key === THEME_KEY) applySkyTheme();
  });
}