// Pi Pet — a grumpy slice of bread that lives beside the composer and reacts
// to what Pi is doing, what the session is going through, and what the weather
// is doing outside. Reactive, not chatty: no menus, no dialogs — just a
// disposition. Pixel art is defined as string grids (one char per pixel, mapped
// through a palette) and drawn to a small canvas that CSS scales up with
// `image-rendering: pixelated`, so it stays crisp and the art stays plain text.
//
// Scenes (driven by the SSE events pi-web already receives, plus session stats
// from stats.js and real weather from weather.js):
//   idle      — grumpy default; blinks now and then, mutters the occasional hmph
//   thinking  — agent running, no output yet; squints, "…"
//   talking   — assistant streaming; watches, grudgingly attentive
//   working   — tools executing; the office monitor (always there, right side)
//               reflects the tool at hand (terminal, diffs, a scanning cursor…);
//               the longer the call runs, the deeper the frown
//   error     — a tool errored; smug "told you so"
//   happy     — run settled; a reluctant half-smile of approval
//   sleep     — idle 90s; naps are capped (55-110s) with a wake-yawn and a
//               75s cooldown before he'll doze again (T35c)
//   surprised — model / thinking-level switch; eyes pop
//   tidy      — compaction; sweeps up
//   idle acts — bits of business between runs: flop, stretch, fish-watching,
//               snacking, coffee break, window-watching, whiteboard doodles,
//               tending plants, pacing, feeding the fish (T21/T35c)
//   errands   — a long run earns trips away from the desk: coffee, a snack,
//               checking the servers, finding a file (the ERRANDS table)
//
// Zones (T18/T27): the band is three rooms — HOME on the left, GARDEN in the
// middle, OFFICE on the right, joined by doors he actually walks through
// (T35e: each doorway's near half draws in front of him). He wanders home
// between runs and hops to the desk when a run starts, drifting home a beat
// after it settles. Windows hang on both walls; the office monitor runs a
// screensaver when idle. Narrow bands (phones) collapse to office-only.
// Dressing unlocks with game level (drawFurniture); the garden follows the
// real weather over the place chosen in Settings, and the session's
// compaction count fills the memory shelves above the bookshelf.
//
// Garnish: click him and he grumbles + drops crumbs; click the furniture and
// the room answers (fish dart, TV static, fireplace sparks, cooler fizz, bed
// rustle); the crust glints every so often; the eyes dart around when idle,
// watch the monitor while working, and scan side to side while reading;
// settling a run pops little sparks; a failed tool scrawls a red X across the
// monitor.
import { $, el } from "./dom.js";
import { app } from "./store.js";
import { getPetMode, setPetMode } from "./petmode.js";
import { getSky, seasonColors, season, timeBand, tickEvents, getEvent, noteSnow } from "./env.js";
import { addJournal } from "./journal.js";

// ---------- palette ----------
const PAL = {
  ".": null,          // transparent
  o: "#472a12",       // outline / crust edge (near-black brown, like the ref)
  c: "#a45d25",       // crust band (single mid-brown, measured off the ref —
                       //  one tone keeps the slice flat and front-facing)
  b: "#f6d8a4",       // crumb (warm golden cream)
  B: "#e0b878",       // crumb shade
  p: "#c99f6a",       // crumb speckle
  e: "#3b2a1a",       // face (dark brown)
  w: "#ffffff",       // white (eye shine)
  r: "#e89b7e",       // blush
  P: "#ff69b4",       // bright pink — the cat's nose, lost on ginger with r
  k: "#3a3f47",       // monitor frame
  K: "#23262c",       // monitor screen (dark)
  g: "#8b929c",       // monitor stand
  R: "#e0605a",       // diff deletions / error X
  s: "#10a37f",       // screen accent (pi-web green)
  S: "#0c6b54",       // screen accent dark
  l: "#bff0e0",       // screen light
  y: "#ffd166",       // zZ / spark
  f: "#f4a261",       // fish and candle flame, orange
  u: "#4a90d9",       // sky and water, blue
  q: "#56c8d8",       // bash terminal accent, cyan
  v: "#8e44ad",       // write accent, purple
  W: "#7a5230",       // home floorboards, wood
  V: "#4a515b",       // office floor, slate
  N: "#a8524a",       // rug / bed blanket, warm red
  M: "#7e3a34",       // rug shade / blanket hem
  G: "#5d8a3c",       // plant leaves, green
  D: "#3f6027",       // plant leaf shade
};

// ---------- sprites ----------
export const BREAD_W = 18, BREAD_H = 16;

// Rob's own bread, drawn in the editor and exported 2026-12-27, baked in so every browser wears it out of the box. Sprite format
// (same as the editor's): 0 = transparent, 1..N index into colors. A saved
// custom body still overrides this per browser. (Until this commit the default
// was a procedurally generated slice — distance-to-background crust ring plus
// hash-scattered speckle; that machinery is gone.)
const ORIGINAL_SPRITE = {
  v: 1, w: BREAD_W, h: BREAD_H,
  colors: [
    "#472a12",
    "#a45d25",
    "#f6d8a4",
    "#c99f6a",
    "#3b2a1a",
    "#ffffff",
    "#e89b7e",
    "#e0605a",
    "#f4a261",
    "#ffd166",
    "#5d8a3c",
    "#10a37f",
    "#4a90d9",
    "#8e44ad",
    "#23262c",
    "#8b929c"
  ],
  rows: [
    [0,0,0,1,1,1,1,1,1,1,1,1,1,1,1,0,0,0],
    [0,0,1,2,2,2,2,2,2,2,2,2,2,2,2,1,0,0],
    [0,1,2,2,3,3,3,3,3,3,3,3,3,4,2,2,1,0],
    [1,2,2,3,3,3,3,3,3,3,3,3,3,3,4,2,2,1],
    [2,2,3,3,3,3,3,3,3,3,3,3,3,3,3,4,2,2],
    [1,2,3,3,3,3,3,3,3,3,3,3,3,3,3,3,2,1],
    [0,2,2,3,3,3,3,3,3,3,3,3,3,3,3,2,1,0],
    [0,1,2,3,3,3,3,3,3,3,3,3,3,3,3,2,1,0],
    [0,1,2,3,3,3,3,3,3,3,3,3,3,3,3,2,1,0],
    [0,1,2,3,3,3,3,3,3,3,3,3,3,3,3,2,1,0],
    [0,1,2,3,3,3,3,3,3,3,3,3,3,3,3,2,1,0],
    [0,1,2,3,3,3,3,3,3,3,3,3,3,3,3,2,1,0],
    [0,1,2,3,3,3,3,3,3,3,3,3,3,3,3,2,1,0],
    [0,1,2,3,3,3,3,3,3,3,3,3,3,3,2,2,1,0],
    [0,1,2,2,3,3,3,3,3,3,3,3,3,4,2,2,1,0],
    [0,0,1,2,2,2,2,2,2,2,2,2,2,2,2,1,0,0]
  ],
};

// ---------- preset bodies ----------
// Ready-made bodies, stored as char art for readability: "." = transparent,
// letters index into the legend. Converted to the numeric sprite format at
// load. The face is stamped over rows 6-11 (ink ~cols 4-13), so every preset
// keeps that zone a plain, light body colour, and the bottom row is his feet.
function charSprite(legend, art) {
  const chars = Object.keys(legend);
  const idx = Object.fromEntries(chars.map((ch, i) => [ch, i + 1]));
  const rows = art.map((row) => {
    if (row.length !== BREAD_W) throw new Error(`preset row width ${row.length}: ${row}`);
    return [...row].map((ch) => (ch === "." ? 0 : idx[ch]));
  });
  if (rows.length !== BREAD_H) throw new Error(`preset height ${rows.length}`);
  return { v: 1, w: BREAD_W, h: BREAD_H, colors: chars.map((ch) => legend[ch]), rows };
}

// The shipped default body: Rob's bread with the outline closed, the crust lit
// from the top left, toasted edges and a few more speckles. Same silhouette;
// the original is a preset. Its palette leads with the original's colours so
// the editor still offers them all.
const DEFAULT_SPRITE = (() => {
  const s = charSprite(
    { o: "#472a12", c: "#a45d25", b: "#f6d8a4", p: "#c99f6a", H: "#c98240", D: "#7f431a", T: "#e8c081" },
    [
      "...oooooooooooo...",
      "..oHHHHHHHccccco..",
      ".oHcTbbbbbbbTpcDo.",
      "oHcTbbbbbbbbbbpcDo",
      "oHTbbpbbbbbbbbbpDo",
      "ocTbbbbbbbbbbbbTDo",
      ".ocTbbbbbbbbbbTDo.",
      ".oHbbbbbbbbbbbbDo.",
      ".oHbbbbbbbbbbbpDo.",
      ".oHbbbbbbbbbbbbDo.",
      ".oHpbbbbbbbbbbbDo.",
      ".ocbbbbbbbbbbbbDo.",
      ".ocbbbbbbbbbbbTDo.",
      ".ocTTbbpbbbbTTcDo.",
      ".occccccccccccDDo.",
      "..oooooooooooooo..",
    ]
  );
  const colors = [...new Set([...ORIGINAL_SPRITE.colors, ...s.colors])];
  return { ...s, colors, rows: s.rows.map((row) => row.map((v) => (v ? colors.indexOf(s.colors[v - 1]) + 1 : 0))) };
})();
const DEFAULT_PAL = buildSpritePal(DEFAULT_SPRITE);

export const PRESETS = [
  { id: "original", name: "original bread", emoji: "🍞", sprite: ORIGINAL_SPRITE },
  {
    id: "cat", name: "cat", emoji: "🐱",
    sprite: charSprite(
      { d: "#7a3d1c", o: "#f0a050", s: "#c8702e", w: "#fff0dc", p: "#f2a9a0" },
      [
        "...d..........d...",
        "..dod........dod..",
        "..dpod......dopd..",
        "..dpooddddddoopd..",
        "..dooosossosoood..",
        "..dooooossoooood..",
        "..dooooooooooood.s",
        "..doooooooooooodss",
        "..dsoooooooooosdoo",
        "..doooooooooooodss",
        "..dsoooooooooosdoo",
        "..doooooooooooodoo",
        "..dooowwwwwwooodoo",
        "..doowwwwwwwwoodo.",
        "..dooowwwwwwoood..",
        "..dwwddddddddwwd..",
      ]
    ),
  },
  {
    id: "ghost", name: "ghost", emoji: "👻",
    sprite: charSprite(
      { g: "#f8f8ff", s: "#b9c3e0", p: "#f2b8c6" },
      [
        "......gggggg......",
        "....gggggggggs....",
        "...ggggggggggss...",
        "..ggggggggggggss..",
        "..ggggggggggggss..",
        "..ggggggggggggss..",
        "..ggggggggggggss..",
        "g.gggggggggggggg.s",
        "gggggggggggggggggs",
        ".gggggggggggggggs.",
        "..gpggggggggggps..",
        "..ggggggggggggss..",
        "..ggggggggggggss..",
        "..ggggggggggggss..",
        "..ggg.ggggggggss..",
        "...g...ggss...g...",
      ]
    ),
  },
  {
    id: "invader", name: "invader", emoji: "👾",
    sprite: charSprite(
      { x: "#58c896", d: "#2f8f68", h: "#b4f0d2" },
      [
        "...hx........x....",
        "....xx......xx....",
        "...xxxxxxxxxxxd...",
        "..hhxxxxxxxxxxxd..",
        "x.hxxxxxxxxxxxxh.d",
        "x.xxxxxxxxxxxxxx.d",
        "xxxxxxxxxxxxxxxxxd",
        "xxxxxxxxxxxxxxxxxd",
        "xxxxxxxxxxxxxxxxxd",
        ".xxxxxxxxxxxxxxxd.",
        "..xxxxxxxxxxxxxd..",
        "..xxxxxxxxxxxxxd..",
        "..dddddddddddddd..",
        "...dd..dddd..dd...",
        "..xx..xx..xx..xx..",
        ".xx............xx.",
      ]
    ),
  },
  {
    id: "robot", name: "robot", emoji: "🤖",
    sprite: charSprite(
      { d: "#5b6675", m: "#9aa7b8", h: "#dbe3ec", l: "#bfe8dc", w: "#eafaf5", r: "#e0605a", y: "#ffd166", t: "#10a37f" },
      [
        "........rr........",
        "........dd........",
        "...dddddddddddd...",
        "..dhhhhhmmmmmmmd..",
        "..dmddddddddddmd..",
        "..dmllllllllwwmd..",
        "..dmlllllllllwmd..",
        "mmdmllllllllllmdmm",
        "mmdmllllllllllmdmm",
        "mmdmllllllllllmdmm",
        "..dmllllllllllmd..",
        "..dmllllllllllmd..",
        "..dmddddddddddmd..",
        "..dmmrmymtmmmmmd..",
        "..dddddddddddddd..",
        "...ddd......ddd...",
      ]
    ),
  },
  {
    id: "pumpkin", name: "pumpkin", emoji: "🎃",
    sprite: charSprite(
      { o: "#a04e12", p: "#f0913a", r: "#d97724", h: "#ffc67d", g: "#6fa045", G: "#3f6027", l: "#8fbf5f" },
      [
        ".........Gg.......",
        "....lgg.Gg........",
        "...ooogoGGooooo...",
        ".ooprpppppppprpoo.",
        "ophhrpppppppprpppo",
        "ophprpppppppprppro",
        "ophprpppppppprppro",
        "ophprpppppppprppro",
        "oppprpppppppprppro",
        "oppprpppppppprppro",
        "oppprpppppppprppro",
        "oppprpppppppprppro",
        "oppprpppppppprppro",
        "ooprpppppppppprpoo",
        ".oopprpppppprppoo.",
        "..oooooooooooooo..",
      ]
    ),
  },
  {
    id: "shroom", name: "shroom", emoji: "🍄",
    sprite: charSprite(
      { R: "#9c3535", r: "#e0605a", h: "#f2938c", w: "#fff6ea", g: "#dcc79c", c: "#f6e8cc", d: "#c2a878" },
      [
        ".....RRRRRRRR.....",
        "...RRrhhrrwwrRR...",
        "..RrhrrrrwwwrrrR..",
        ".RhwwrrrrrwwrrrrR.",
        "RrwwwrrrrrrrwwrrrR",
        "RRrwrrrrrrrrwwrrRR",
        ".RRggggggggggggRR.",
        "...dccccccccccd...",
        "...dccccccccccd...",
        "...dccccccccccd...",
        "...dccccccccccd...",
        "...dccccccccccd...",
        "...dccccccccccd...",
        "..dccccccccccccd..",
        "..dccccccccccccd..",
        "..dddddddddddddd..",
      ]
    ),
  },
  {
    id: "onigiri", name: "onigiri", emoji: "🍙",
    sprite: charSprite(
      { w: "#f7f3ea", n: "#2f3f3a" },
      [
        ".......wwww.......",
        "......wwwwww......",
        ".....wwwwwwww.....",
        ".....wwwwwwww.....",
        "....wwwwwwwwww....",
        "...wwwwwwwwwwww...",
        "...wwwwwwwwwwww...",
        "..wwwwwwwwwwwwww..",
        "..wwwwwwwwwwwwww..",
        ".wwwwwwwwwwwwwwww.",
        ".wwwwwwwwwwwwwwww.",
        ".wwwwwwwwwwwwwwww.",
        ".wwwwnnnnnnnnwwww.",
        ".wwwwnnnnnnnnwwww.",
        ".wwwwnnnnnnnnwwww.",
        "..wwwnnnnnnnnwww..",
      ]
    ),
  },
  {
    id: "avocado", name: "avocado", emoji: "🥑",
    sprite: charSprite(
      { d: "#4a6b2f", l: "#d6e08a", p: "#8a5a33" },
      [
        ".......dddd.......",
        "......dddddd......",
        ".....dlllllld.....",
        "....ddlllllldd....",
        "....dlllllllld....",
        "...ddlllllllldd...",
        "...dlllllllllld...",
        "..ddlllllllllldd..",
        "..dlllllllllllld..",
        ".ddlllllllllllldd.",
        ".dlllllllllllllld.",
        ".dlllllllllllllld.",
        ".dllllpppppplllld.",
        ".ddlllppppppllldd.",
        "..dddlpppppplddd..",
        "....dddddddddd....",
      ]
    ),
  },
  {
    id: "toaster", name: "toaster", emoji: "🔌",
    sprite: charSprite(
      { c: "#a45d25", b: "#f6d8a4", s: "#c3cad4", d: "#7d848f", r: "#e0605a", k: "#3a3f47" },
      [
        "..ccccc....ccccc..",
        "..cbbbc....cbbbc..",
        "..cbbbc....cbbbc..",
        "..cbbbc....cbbbc..",
        ".dddddddddddddddd.",
        "dssssssssssssssssd",
        "dssssssssssssssssd",
        "dssssssssssssssssd",
        "dssssssssssssssssd",
        "dssssssssssssssssd",
        "dssssssssssssssssd",
        "dssssssssssssssssd",
        "dssssssssssssssssd",
        "dsssssssrrsssssssd",
        "dddddddddddddddddd",
        ".kkk..........kkk.",
      ]
    ),
  },
  {
    id: "frog", name: "frog", emoji: "🐸",
    sprite: charSprite(
      { g: "#7fb85a", l: "#d9ecb0", d: "#4f7d38" },
      [
        "..ggg........ggg..",
        ".gglgg......gglgg.",
        ".ggggg......ggggg.",
        ".gggggggggggggggg.",
        ".gggggggggggggggg.",
        ".gggggggggggggggg.",
        ".gggggggggggggggg.",
        ".gggggggggggggggg.",
        ".gggggggggggggggg.",
        ".gggggggggggggggg.",
        ".gggggggggggggggg.",
        ".gggggggggggggggg.",
        ".gggllllllllllggg.",
        "ggggllllllllllgggg",
        "ggggllllllllllgggg",
        "dddd..........dddd",
      ]
    ),
  },
  {
    id: "penguin", name: "penguin", emoji: "🐧",
    sprite: charSprite(
      { k: "#33415c", w: "#f4f4f0", f: "#f4a261" },
      [
        "......kkkkkk......",
        "....kkkkkkkkkk....",
        "...kkkkkkkkkkkk...",
        "...kkkkkkkkkkkk...",
        "..kkkkkkkkkkkkkk..",
        "..kkwwwwkkwwwwkk..",
        "..kwwwwwwwwwwwwk..",
        "..kwwwwwwwwwwwwk..",
        "..kwwwwwwwwwwwwk..",
        "..kwwwwwwwwwwwwk..",
        ".kkwwwwwwwwwwwwkk.",
        ".kkwwwwwwwwwwwwkk.",
        "kkkwwwwwwwwwwwwkkk",
        "k.kkwwwwwwwwwwkk.k",
        "..kkkwwwwwwwwkkk..",
        "...ffff....ffff...",
      ]
    ),
  },
  {
    id: "bird", name: "bird", emoji: "🐦",
    sprite: charSprite(
      { d: "#5e2f12", h: "#d99a62", b: "#c07a40", D: "#96562a", l: "#f6d8a4", f: "#f4a261" },
      [
        "........dd........",
        ".......dhhd.......",
        "......dddddd......",
        ".....dhhhhhbd.....",
        "....dhhhbbbDDd....",
        "...dhhhbbbbDDDd...",
        "..dhhbbbbbbbDDd...",
        "..dDbbbbbbbbbbDd..",
        "..dDbbbbbbbbbbDd..",
        "..dDbbbbbbbbbbDd..",
        "...dDllllllllDd...",
        "...dlllllllllld...",
        "....dlllllllld....",
        ".....dlllllld.....",
        "......dddddd......",
        "......ff..ff......",
      ]
    ),
  },
  {
    id: "dog", name: "dog", emoji: "🐶",
    sprite: charSprite(
      { d: "#5e2f12", h: "#c07a40", b: "#a45d25", D: "#7a3d1c", l: "#f6d8a4", p: "#f2a9a0" },
      [
        ".....dddddddd.....",
        "....dhhbbbbbDd....",
        ".dDdhhbbbbbbbDdDd.",
        ".dpdhhbbbbbbbDdpd.",
        ".dpdhhbbbbbbbDdpd.",
        ".dDdhhbbbbbbbDdDd.",
        ".dDdbllllllllbdDd.",
        ".dDdlllllllllldDd.",
        ".dDdlllllllllldDd.",
        ".dDdlllllllllldDd.",
        ".dDdbllllllllbdDd.",
        "...dlllllllllld...",
        "....dbllllllbd....",
        "....dbbbbbbbbd....",
        "....dbbbbbbbbd....",
        "....dlld..dlld....",
      ]
    ),
  },
  {
    id: "bunny", name: "bunny", emoji: "🐰",
    sprite: charSprite(
      { w: "#efe6dc", p: "#f0a8b0", s: "#c9bcae" },
      [
        "....ww......ww....",
        "...wppw....wppw...",
        "...wppw....wppw...",
        "...wppw....wppw...",
        "...wwwwwwwwwwww...",
        "..wwwwwwwwwwwwww..",
        "..wwwwwwwwwwwwww..",
        "..wwwwwwwwwwwwww..",
        "..wwwwwwwwwwwwww..",
        "..wwwwwwwwwwwwww..",
        "..wwwwwwwwwwwwww..",
        "..wwwwwwwwwwwwww..",
        "..wwwwwwwwwwwwww..",
        "..wwwwwwwwwwwwww..",
        "..wwwwwwwwwwwwww..",
        "..ssss......ssss..",
      ]
    ),
  },
  {
    id: "octopus", name: "octopus", emoji: "🐙",
    sprite: charSprite(
      { x: "#e58fb0", h: "#f7c3d6" },
      [
        ".....xxxxxxxx.....",
        "...xxxxxxxxxxxx...",
        "..xxxxxxxxxxxxxx..",
        ".xxhxxxxxxxxxxhxx.",
        ".xhxxxxxxxxxxxxhx.",
        ".xxxxxxxxxxxxxxxx.",
        ".xxxxxxxxxxxxxxxx.",
        ".xxxxxxxxxxxxxxxx.",
        ".xxxxxxxxxxxxxxxx.",
        ".xxxxxxxxxxxxxxxx.",
        ".xxxxxxxxxxxxxxxx.",
        ".xxxxxxxxxxxxxxxx.",
        ".xxxxxxxxxxxxxxxx.",
        ".xx.xx.xxxx.xx.xx.",
        "xx.xx..xxxx..xx.xx",
        "x..x...x..x...x..x",
      ]
    ),
  },
  {
    id: "burger", name: "burger", emoji: "🍔",
    sprite: charSprite(
      { b: "#e0a050", t: "#fff0cc", g: "#6fa83f", m: "#6b3f26", u: "#c98638" },
      [
        "......bbbbbb......",
        "...bbbbbbbbbbbb...",
        "..bbtbbbttbbbtbb..",
        ".bbbbbtbbbbtbbbbb.",
        ".bbbbbbbbbbbbbbbb.",
        ".bbbbbbbbbbbbbbbb.",
        ".bbbbbbbbbbbbbbbb.",
        ".bbbbbbbbbbbbbbbb.",
        ".bbbbbbbbbbbbbbbb.",
        ".bbbbbbbbbbbbbbbb.",
        ".bbbbbbbbbbbbbbbb.",
        ".bbbbbbbbbbbbbbbb.",
        "gg.ggg.gggg.ggg.gg",
        "mmmmmmmmmmmmmmmmmm",
        ".uuuuuuuuuuuuuuuu.",
        "..uuuuuuuuuuuuuu..",
      ]
    ),
  },
];

// ---------- custom bodies (the pet editor) ----------
// pet-studio.html draws a body on an 18x16 grid and saves it here; the pet
// then draws that instead of the generated bread, so the companion can be
// anything at all. Grid values: 0 = transparent, 1..N index into colors.
// Validated hard on load — corrupt or stale storage falls back to the bread.
import { gamePersonalitySwitch, gameSpriteSaved, getGameState, currentLevel, gameSessionCheck, getDecorSelected, FURNITURE, furnitureOwned } from "./game.js";
import { getWeather, weatherKind, windLevel } from "./weather.js";
import { isPixelMode } from "./pixel.js";
import { getTelemetry, isTelemetryStale } from "./telemetry.js";

export const BREAD_SPRITE_KEY = "piweb-bread-sprite";

export function getCustomBread() {
  try {
    const s = JSON.parse(localStorage.getItem(BREAD_SPRITE_KEY));
    if (!s || s.w !== BREAD_W || s.h !== BREAD_H) return null;
    if (!Array.isArray(s.colors) || !s.colors.length) return null;
    if (!Array.isArray(s.rows) || s.rows.length !== BREAD_H) return null;
    for (const row of s.rows) {
      if (!Array.isArray(row) || row.length !== BREAD_W) return null;
      for (const v of row) if (!Number.isInteger(v) || v < 0 || v > s.colors.length) return null;
    }
    return s;
  } catch { return null; }
}

export function setCustomBread(sprite) {
  try { localStorage.setItem(BREAD_SPRITE_KEY, JSON.stringify(sprite)); } catch { /* full/blocked */ }
  gameSpriteSaved();
}

export function clearCustomBread() {
  try { localStorage.removeItem(BREAD_SPRITE_KEY); } catch { /* ignore */ }
}

function buildSpritePal(sprite) {
  const pal = { 0: null };
  sprite.colors.forEach((c, i) => { pal[i + 1] = c; });
  return pal;
}

let customBread = getCustomBread();
let customPal = customBread ? buildSpritePal(customBread) : null;

// Re-read the saved sprite from localStorage (storage events don't fire in
// the tab that wrote it — pet-studio.html calls this after its own save so
// the live preview updates in the same tab).
export function reloadCustomSprite() {
  customBread = getCustomBread();
  customPal = customBread ? buildSpritePal(customBread) : null;
}

// saving in the editor tab updates any open app tab live
window.addEventListener("storage", (e) => {
  if (e.key === BREAD_SPRITE_KEY) {
    reloadCustomSprite();
  } else if (e.key === PERSONALITY_KEY && engine) {
    engine.personality = PERSONALITIES[getPersonality()];
    engine.applyPersonality();
  }
});

// the shipped default body, for the editor's ghost overlay and
// "start from bread" button
export function getDefaultBread() { return DEFAULT_SPRITE; }

// T27: camera offset (room coords → view) — exposed for tests and the studio readout
export function getCamX() { return CAM_X; }

// Layout + furniture anchors, exported for the regression suite (probe.mjs)
// so its pixel probes read the same numbers the renderer uses.
export function getLayout() {
  return { HOME_W, OFFICE_W, OUT_MIN, OUT_W, ART_W, ROOM_W, SCALE, ROOM_H, VIEW_H, BREAD_W, BREAD_H, LOFT_RISE, LOFT_SLAB_Y, ROOF_Y, viewOffset: viewOffset() };
}
export function getAnchors() {
  return {
    ox: officeX(), bed: BED_X, fish: FISH_X, plant: PLANT_X, tv: TV_X, shelf: SHELF_X, rug: RUG_X,
    fire: FIRE_X, homeWin: HOME_WIN_X, officeWin: officeWinX(), station: stationX(), sit: sitX(),
    coffee: coffeeX(), coffeeStand: coffeeStandX(), cooler: coolerX(), fan: fanX(), board: boardX(),
    wardrobe: WARDROBE_X, rack: rackX(), arcade: arcadeX(),
    homePole: homePoleX(), officePole: officePoleX(), homeStair: stairFor(0), officeStair: stairFor(ROOM_W),
    loftLeft: loftLeft(), loftRight: loftRight(),
  };
}
export function getGardenLayout() { return gardenLayout(OUT_W, 0); }

// Faces are small grids stamped onto the crumb, 12 wide / 6 tall. The
// horizontal position is computed at draw time (see render) so every face is
// centred on the bread from its own ink bounds; FACE_Y is the vertical offset.
//
// Face sets: each species gets its own set of grids, but every set carries the
// SAME expression keys, so the engine (which only ever names expressions) is
// species-blind. The active set follows the body: pet-studio stamps the
// preset's id onto the saved sprite as `species`; anything else — custom
// drawings, old saves, the default bread — falls back to the bread faces.
const FACE_Y = 6;
const BREAD_FACES = {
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
  cheery: [ // cheery baseline: soft dash eyes, small smile (blush added at draw)
    "............",
    ".ee....ee...",
    "............",
    "............",
    "...e..e.....",
    "....ee......",
  ],
  wink: [ // cheery tic: one eye closed, on top of the standing blush
    "............",
    ".e......ee...",
    "............",
    "............",
    "...e..e.....",
    "....ee......",
  ],
  sleepy: [ // sleepy baseline: heavy lids, flat mouth
    "............",
    "............",
    ".ee....ee...",
    "............",
    "....ee......",
    "............",
  ],
  yawn: [ // sleepy tic: lids shut, mouth open in a small o
    "............",
    "............",
    ".ee....ee...",
    "............",
    "....ee......",
    "....ee......",
  ],
  hyper: [ // hyper baseline: wide eyes, open grin
    "............",
    ".ww....ww...",
    ".we....ew...",
    "............",
    "...e..e.....",
    "....ee......",
  ],
};

// the cat set: corner eyes, pink nose, whisker dots off the cheeks. Same 14
// keys as the bread set; drawn from /tmp/faces drafts 2027-01-01.
const CAT_FACES = {
  grumpy: [
    ".e........e.",
    "..e......e..",
    "..ee....ee..",
    ".....PP.....",
    ".....ee.....",
    "....e..e....",
  ],
  blink: [
    "............",
    "..ee....ee..",
    "............",
    ".....PP.....",
    "....e..e....",
    ".....ee.....",
  ],
  focused: [
    ".ee......ee.",
    "............",
    "..ee....ee..",
    ".....PP.....",
    "....e..e....",
    "............",
  ],
  smug: [
    "............",
    "..we....ee..",
    "..ee........",
    ".....PP.....",
    "....ee......",
    ".....e......",
  ],
  deep: [
    ".ee......ee.",
    "..e......e..",
    "..ee....ee..",
    ".....PP.....",
    "....eeee....",
    "....e..e....",
  ],
  sleep: [
    "............",
    "............",
    "..ee....ee..",
    ".....PP.....",
    ".....e......",
    "............",
  ],
  surprised: [
    "............",
    "..ww....ww..",
    "..we....ew..",
    ".....PP.....",
    ".....ee.....",
    ".....ee.....",
  ],
  content: [
    "............",
    "..ee....ee..",
    "............",
    ".....PP.....",
    "....e..e....",
    ".....PP.....",
  ],
  annoyed: [
    "............",
    ".e.e....e.e.",
    "..e......e..",
    ".....PP.....",
    "....eeee....",
    "............",
  ],
  cheery: [
    "............",
    "..we....we..",
    "..ee....ee..",
    ".....PP.....",
    "....e..e....",
    ".....ee.....",
  ],
  wink: [
    "............",
    "..we....ee..",
    "..ee........",
    ".....PP.....",
    "....e..e....",
    ".....ee.....",
  ],
  sleepy: [
    "............",
    "............",
    "..ee....ee..",
    ".....PP.....",
    "............",
    "............",
  ],
  yawn: [
    "............",
    "............",
    "..ee....ee..",
    ".....PP.....",
    ".....ee.....",
    ".....ee.....",
  ],
  hyper: [
    "............",
    "..ww....ww..",
    "..we....ew..",
    ".....PP.....",
    "....eeee....",
    "............",
  ],
};

const BIRD_FACES = {
  grumpy: [
    ".ee......ee.",
    "..we....ew..",
    "..ee....ee..",
    "..r..ff..r..",
    "......f.....",
    "............",
  ],
  blink: [
    "............",
    "..ee....ee..",
    "..r..ff..r..",
    "......f.....",
    "............",
    "............",
  ],
  focused: [
    ".ee......ee.",
    "..ee....ee..",
    "..r..ff..r..",
    "......f.....",
    "............",
    "............",
  ],
  smug: [
    "............",
    "..we....ee..",
    "..ee........",
    "..r..ff..r..",
    ".......f....",
    "............",
  ],
  deep: [
    ".ee......ee.",
    "..we....ew..",
    "..ee....ee..",
    "..r..ff..r..",
    "....f..f....",
    ".....ff.....",
  ],
  sleep: [
    "............",
    "............",
    "..ee....ee..",
    "..r..ff..r..",
    "......f.....",
    "............",
  ],
  surprised: [
    "............",
    "..ww....ww..",
    "..we....ew..",
    "..r..ff..r..",
    "....f..f....",
    ".....ff.....",
  ],
  content: [
    "............",
    "..ee....ee..",
    "..r..ff..r..",
    "......f.....",
    "............",
    "............",
  ],
  annoyed: [
    "............",
    ".e.e....e.e.",
    "..e......e..",
    "..r..ff..r..",
    "....f..f....",
    ".....ff.....",
  ],
  cheery: [
    "............",
    "..we....we..",
    "..ee....ee..",
    "..r..ff..r..",
    "......f.....",
    "............",
  ],
  wink: [
    "............",
    "..we....ee..",
    "..ee........",
    "..r..ff..r..",
    "......f.....",
    "............",
  ],
  sleepy: [
    "............",
    "............",
    "..ee....ee..",
    "..r..ff..r..",
    "......f.....",
    "............",
  ],
  yawn: [
    "............",
    "............",
    "..ee....ee..",
    "..r..ff..r..",
    "....f..f....",
    ".....ff.....",
  ],
  hyper: [
    "............",
    "..ww....ww..",
    "..we....ew..",
    "..r..ff..r..",
    "....f..f....",
    "....ffff....",
  ],
};
const DOG_FACES = {
  grumpy: [
    ".ee......ee.",
    "..we....ew..",
    "..ee....ee..",
    ".....ee.....",
    "....eeee....",
    "............",
  ],
  blink: [
    "............",
    "............",
    "..ee....ee..",
    ".....ee.....",
    "....e..e....",
    ".....ee.....",
  ],
  focused: [
    ".ee......ee.",
    "..ee....ee..",
    ".....ee.....",
    "....e..e....",
    "............",
    "............",
  ],
  smug: [
    "............",
    "..we....ee..",
    "..ee........",
    ".....ee.....",
    "....ee......",
    ".....e......",
  ],
  deep: [
    ".ee......ee.",
    "..we....ew..",
    "..ee....ee..",
    ".....ee.....",
    "....eeee....",
    "....e..e....",
  ],
  sleep: [
    "............",
    "............",
    "..ee....ee..",
    ".....ee.....",
    ".....e......",
    "............",
  ],
  surprised: [
    "............",
    "..ww....ww..",
    "..we....ew..",
    ".....ee.....",
    "....e..e....",
    "............",
  ],
  content: [
    "............",
    "............",
    "..ee....ee..",
    ".....ee.....",
    "....e..e....",
    ".....rr.....",
  ],
  annoyed: [
    "............",
    ".e.e....e.e.",
    "..e......e..",
    ".....ee.....",
    "....eeee....",
    "............",
  ],
  cheery: [
    "............",
    "..we....we..",
    "..ee....ee..",
    ".....ee.....",
    "....e..e....",
    "............",
  ],
  wink: [
    "............",
    "..we....ee..",
    "..ee........",
    ".....ee.....",
    "....e..e....",
    "............",
  ],
  sleepy: [
    "............",
    "............",
    "..ee....ee..",
    ".....ee.....",
    "............",
    "............",
  ],
  yawn: [
    "............",
    "............",
    "..ee....ee..",
    ".....ee.....",
    "....e..e....",
    ".....ee.....",
  ],
  hyper: [
    "............",
    "..ww....ww..",
    "..we....ew..",
    ".....ee.....",
    "....rrrr....",
    ".....rr.....",
  ],
};

const FACE_SETS = { bread: BREAD_FACES, cat: CAT_FACES, bird: BIRD_FACES, dog: DOG_FACES };

// the face grids for whatever body is being worn right now. The set follows
// the sprite's `face` field (the studio's face picker); `species` is the older
// stamp from preset loads, kept as a fallback.
export function activeFaces() {
  return FACE_SETS[(customBread && (customBread.face || customBread.species)) || "bread"] || BREAD_FACES;
}

export const FACE_SET_IDS = Object.keys(FACE_SETS);

// the studio previews a face set on the body before saving
export function getFaceSet(id) { return FACE_SETS[id] || BREAD_FACES; }

// PC monitor on the desk beside the bread — not a laptop in its face. Shown
// while a run is in progress: dark frame, 10×7 screen (content drawn live by
// drawMonitorScreen), grey stand, green power LED on the bottom bezel.
const MONITOR = [
  "..kkkkkkkkkkkk..",
  "..kKKKKKKKKKKk..",
  "..kKKKKKKKKKKk..",
  "..kKKKKKKKKKKk..",
  "..kKKKKKKKKKKk..",
  "..kKKKKKKKKKKk..",
  "..kKKKKKKKKKKk..",
  "..kKKKKKKKKKKk..",
  "..kkkkkkkkkkkk..",
  ".......gg.......",
  ".......gg.......",
  "....gggggggg....",
  "..gggggggggggg..",
];
const MONITOR_W = 16, MONITOR_H = 13;

// The broom — out for compaction. Handle, binding, straw bristles; drawn in
// front of the bread and swept back and forth along the ground while tidy.
const BROOM = [
  "...o...",
  "...o...",
  "...o...",
  "...o...",
  "..ooo..",
  ".BpBpB.",
  "BpBpBpB",
];

// ---------- room dressing (T18 zones) ----------
// HOME on the left: floorboards, a wall window, a rug (Lv2) and the fishbowl.
// OFFICE on the right: slate floor, a wall window, the always-on monitor and
// a floor lamp (Lv2). Furniture draws before the bread so he walks in front
// of it; pieces beyond Lv1 unlock with the game level (drawFurniture).

const DESK_FISH = [
  "................",
  "................",
  "................",
  "................",
  "................",
  "..gggggggggggg..",
  "..g..........g..",
  ".g............g.",
  ".g............g.",
  ".g............g.",
  ".g............g.",
  ".g............g.",
  "..gggggggggggg..",
];

function drawFloor(ctx) {
  drawRoomBackdrop(ctx);
  // inset from the room's edges so the floor ends clear the input box's
  // rounded corners — a flush rectangle read as overhanging the composer.
  // Three sections (T27): home floorboards, garden grass, office slate.
  const i = 6;
  const ox = officeX();
  ctx.fillStyle = PAL.W; ctx.fillRect(i, 21, HOME_W - i, 1);        // home: floorboards
  ctx.fillStyle = seasonColors().grass; ctx.fillRect(HOME_W, 21, OUT_W, 1); // garden: grass
  ctx.fillStyle = PAL.V; ctx.fillRect(ox, 21, ROOM_W - i - ox, 1);  // office: slate
}

// the walls are gone (T20, Rob: no wallpaper) — the band is transparent
// again; the doorway stands on its own

// T33: room backdrop — grounds each room with a soft tint. The old wallpaper
// read as two sharp blocks; this ramps in from fully transparent at the
// ceiling line and fades out again at the room's vertical edges, so each
// room dissolves into the night sky instead of cutting against it. Painted
// straight each frame (a few hundred fillRects — cheap); the horizontal
// fade is stepped in bands, which suits pixel art anyway.
function drawRoomBackdrop(ctx) {
  const ox = officeX();
  // Expanded: one wash spanning both storeys. Compact: it fades in from the top
  // of whichever floor is showing, so the strip never has a hard upper edge.
  const paint = (x0, w, rgb, maxA) => {
    const top = isExpanded() ? ROOF_Y + 2 : -viewOffset();
    const ramp = isExpanded() ? 24 : 13;
    for (let y = top; y <= 20; y++) {
      const tv = Math.min(1, (y - top) / ramp);         // ramps over both floors
      const av = maxA * tv * tv * (3 - 2 * tv);        // smoothstep — soft start
      if (av <= 0.015) continue;
      ctx.fillStyle = `rgba(${rgb}, ${(av * 0.3).toFixed(3)})`;
      ctx.fillRect(x0, y, 3, 1); ctx.fillRect(x0 + w - 3, y, 3, 1);
      ctx.fillStyle = `rgba(${rgb}, ${(av * 0.65).toFixed(3)})`;
      ctx.fillRect(x0 + 3, y, 3, 1); ctx.fillRect(x0 + w - 6, y, 3, 1);
      ctx.fillStyle = `rgba(${rgb}, ${av.toFixed(3)})`;
      ctx.fillRect(x0 + 6, y, w - 12, 1);
    }
  };
  paint(0, HOME_W, "150, 110, 90", 0.28);                // home: warm candle-lit wash
  paint(ox, ROOM_W - ox, "110, 130, 170", 0.25);         // office: cool steel-blue wash
}

// the doors between the rooms (T27): one at each room boundary — home ↔
// garden ↔ office. An open door with the leaf swung inward. T35e: the
// doorway splits at the knob — everything left of it (frame, dark passage)
// is background; the right half with the leaf and knob draws in front
// (drawDoorFront), so crossing reads as passing through the door.
// cx = the boundary the door stands on.
function drawDoor(ctx, cx) {
  const x = cx - 6;
  ctx.fillStyle = "#5a4632";
  ctx.fillRect(x, 4, 10, 18);          // frame, left of the knob, y4..21
  ctx.fillStyle = "#14161f";
  ctx.fillRect(x + 2, 5, 6, 17);       // the dark passage
}

// The near half of the doorway (T35e): right post, swung leaf and knob,
// drawn after the pet — he passes behind the leaf on his way through.
// T35f: 12x18, taller than the companion — the old 10x14 read as a doll's door.
function drawDoorFront(ctx, cx) {
  const x = cx - 6;
  ctx.fillStyle = "#5a4632";
  ctx.fillRect(x + 8, 4, 4, 18);       // frame, right of the knob
  ctx.fillStyle = PAL.k;
  ctx.fillRect(x + 8, 5, 2, 17);       // the open door leaf, edge-on
  ctx.fillStyle = PAL.y;
  ctx.fillRect(x + 8, 13, 1, 1);       // knob
}

// the sky through a window: dark glass at night, the garden's sky by day
function drawWindowSky(ctx, x, y) {
  ctx.fillStyle = PAL.K;
  ctx.fillRect(x + 1, y + 1, 12, 8);
  ctx.fillStyle = rgba(sky.cols[1], sky.light); ctx.fillRect(x + 1, y + 1, 12, 5);
  ctx.fillStyle = rgba(sky.cols[2], sky.light); ctx.fillRect(x + 1, y + 6, 12, 3);
}

// a wall window, 14x10: a few steady stars and the moon at night, a wisp of
// cloud by day. Background, so the pet walks in front of it.
function drawWallWindow(ctx, x, y) {
  drawWindowSky(ctx, x, y);
  ctx.fillStyle = `rgba(255,241,232,${0.3 * sky.light})`;
  ctx.fillRect(x + 8, y + 3, 4, 1); ctx.fillRect(x + 2, y + 6, 3, 1);
  ctx.globalAlpha = sky.stars;
  ctx.fillStyle = PAL.w;
  for (const [sx, sy] of [[3, 2], [8, 7], [4, 6]]) ctx.fillRect(x + sx, y + sy, 1, 1);
  ctx.fillRect(x + 10, y + 1, 2, 2);                       // moon
  ctx.globalAlpha = 1;
  drawWindowFrame(ctx, x, y);
}

// the frame + mullions every window shares. Stand grey so the frame carries
// the window against whatever is behind it.
function drawWindowFrame(ctx, x, y) {
  ctx.fillStyle = PAL.g;
  ctx.fillRect(x, y, 14, 1); ctx.fillRect(x, y + 9, 14, 1);
  ctx.fillRect(x, y, 1, 10); ctx.fillRect(x + 13, y, 1, 10);
  ctx.fillRect(x + 6, y + 1, 1, 8); ctx.fillRect(x + 1, y + 4, 12, 1);
}

// Lv8 office window: the view upgrades to a city skyline — silhouetted
// towers with lit windows blinking on and off
function drawCityWindow(ctx, x, y) {
  drawWindowSky(ctx, x, y);
  ctx.fillStyle = PAL.o;                                     // towers from the sill
  const heights = [4, 6, 3, 5];
  for (let b = 0; b < 4; b++) ctx.fillRect(x + 1 + b * 3, y + 9 - heights[b], 2, heights[b]);
  ctx.globalAlpha = 1 - 0.7 * sky.light;
  ctx.fillStyle = PAL.y;                                     // lit windows, twinkling
  for (const [sx, sy] of [[1, 6], [2, 5], [4, 4], [5, 6], [7, 7], [8, 6], [10, 5], [11, 6]])
    if (mqReduce.matches || ((engine?.frame || 0) + sx * 5 + sy * 3) % 7 !== 0)
      ctx.fillRect(x + sx, y + sy, 1, 1);
  ctx.globalAlpha = 1;
  drawWindowFrame(ctx, x, y);
}

// the fishbowl — home dressing: fish patrols, bubbles rise
function drawFishbowl(ctx, x, now) {
  const Y = MONITOR_Y;
  drawGrid(ctx, DESK_FISH, PAL, x, Y);
  for (let y = 6; y <= 10; y++) {
    const l = y === 6 ? 3 : 2, r = y === 6 ? 12 : 13;
    ctx.fillStyle = PAL.u;
    ctx.fillRect(x + l, Y + y, r - l + 1, 1);
  }
  ctx.fillStyle = PAL.B;       // sand
  ctx.fillRect(x + 2, Y + 11, 12, 1);
  const dart = engine && engine.fishUntil > now;   // the bowl was tapped (T35b)
  const spd = dart ? 300 : 900;
  const dir = Math.cos(now / spd) >= 0 ? 1 : -1;
  const fx = x + 7 + Math.round((dart ? 5 : 4) * Math.sin(now / spd));
  const fy = Y + 8 + Math.round(Math.sin(now / (dart ? 220 : 600)));
  ctx.fillStyle = PAL.f;       // body, tail opposite the direction of travel
  ctx.fillRect(fx, fy, 2, 1);
  ctx.fillRect(fx - dir, fy, 1, 1);
  ctx.fillStyle = PAL.w;       // bubbles
  ctx.fillRect(x + 4, Y + 10 - (Math.floor(now / 260) % 5), 1, 1);
  ctx.fillRect(x + 11, Y + 10 - ((Math.floor(now / 260) + 3) % 5), 1, 1);
}

// Lv2 dressing: a rug on the home floor, a floor lamp beside the monitor.
// Decor variants (game.js COSMETICS) restyle the same footprint — positions
// and walkable space never move, so the behaviour engine is unaffected.
const RUG_STYLES = {
  rug_classic: { top: PAL.N, hem: PAL.M, pattern: null },
  rug_blue: { top: "#4a6e9c", hem: "#37527a", pattern: null },
  rug_pattern: { top: PAL.N, hem: PAL.M, pattern: "#d98e8a" },
};
function drawRug(ctx) {
  const st = RUG_STYLES[getDecorSelected().rug] || RUG_STYLES.rug_classic;
  const x = RUG_X;
  ctx.fillStyle = st.top; ctx.fillRect(x, 20, 14, 1);
  if (st.pattern) { ctx.fillStyle = st.pattern; for (let i = 0; i < 14; i += 4) ctx.fillRect(x + i, 20, 2, 1); }
  ctx.fillStyle = st.hem; ctx.fillRect(x, 21, 14, 1);
}
const LAMP_STYLES = {
  lamp_classic: { shade: PAL.y, glow: PAL.y },
  lamp_green: { shade: "#3f7a52", glow: "#9fe0b0" },
  lamp_violet: { shade: "#8e6ab0", glow: "#c9aef0" },
};
function drawLamp(ctx) {
  const st = LAMP_STYLES[getDecorSelected().lamp] || LAMP_STYLES.lamp_classic;
  const x = Math.max(2, stationX() - 20);
  ctx.globalAlpha = 0.14 - 0.08 * sky.light; ctx.fillStyle = st.glow;   // always on, softer by day
  ctx.fillRect(x - 2, 8, 7, 7);
  ctx.globalAlpha = 1;
  ctx.fillStyle = st.shade;   ctx.fillRect(x, 10, 3, 2);     // shade
  ctx.fillStyle = PAL.g;   ctx.fillRect(x + 1, 12, 1, 8); // pole
  ctx.fillRect(x, 20, 3, 1);                              // base
}

// ---- the unlock tree (T18b) ----
// Each piece gates on level (and, for the home floor pieces, on the zone
// being wide enough not to pile up). Positions anchor to the zone split so
// the room composes itself at any band width; the pet walks in front of all
// of it (furniture draws first).

// Lv3: potted plant (home)
const PLANT = [
  "..GGG..",
  ".GGDGG.",
  "GG.G.GG",
  ".GDGGG.",
  "..GGG..",
  "...c...",
  "..ccc..",
  ".ccccc.",
  "..ccc..",
];

// Lv4: bookshelf (home) — two shelves of coloured spines
const BOOKSHELF = [
  "kkkkkkkkk",
  "kvvsqqvvk",
  "kvvsqqvvk",
  "kvvsqqvvk",
  "kkkkkkkkk",
  "kqssrvsqk",
  "kqssrvsqk",
  "kqssrvsqk",
  "kkkkkkkkk",
];

// Lv6: CRT television (home) — replaced the armchair + cat bed (Rob: "I dont
// like the chair"). A little sunset on the screen with a slow scanline drift.
const TV = [
  "kkkkkkkkk",
  "kKKKKKKKk",
  "kKKKKKKKk",
  "kKKKKKKKk",
  "kkkkkkkkk",
];
function drawTV(ctx, x, now) {
  drawGrid(ctx, TV, PAL, x, 15);              // body y15..19
  ctx.fillStyle = PAL.k;                      // stand feet
  ctx.fillRect(x + 2, 20, 1, 1); ctx.fillRect(x + 6, 20, 1, 1);
  // screen: sky, low sun, hill line
  const sy = 16;
  ctx.fillStyle = PAL.u; ctx.fillRect(x + 1, sy, 7, 2);
  ctx.fillStyle = PAL.y; ctx.fillRect(x + 5, sy, 2, 1);
  ctx.fillStyle = PAL.G; ctx.fillRect(x + 1, sy + 2, 7, 1);
  ctx.fillStyle = PAL.D; ctx.fillRect(x + 2, sy + 2, 2, 1); ctx.fillRect(x + 5, sy + 2, 2, 1);
  if (!mqReduce.matches) {                    // one bright scanline drifts down
    ctx.fillStyle = "rgba(207,233,255,.22)";
    ctx.fillRect(x + 1, sy + (Math.floor(now / 500) % 3), 7, 1);
  }
  // a burst of static when the screen's tapped (T35b)
  if (engine && engine.tvUntil > now && !mqReduce.matches) {
    ctx.fillStyle = PAL.w;
    for (let i = 0; i < 6; i++) {
      const r = Math.abs(Math.sin((engine.frame || 0) * 7.13 + i * 3.71)) % 1;
      ctx.fillRect(x + 1 + Math.floor(r * 7), sy + ((engine.frame || 0) + i) % 3, 1, 1);
    }
  }
}

// Lv6: water cooler (office) — replaced the trophy shelf (Rob: "I dont like
// the … trophy"). Bottle with rising bubbles over a little cabinet.
function drawWaterCooler(ctx, x, now) {
  ctx.fillStyle = PAL.u; ctx.fillRect(x, 14, 4, 4);       // bottle
  ctx.fillStyle = PAL.q; ctx.fillRect(x + 1, 15, 1, 2);   // highlight
  if (!mqReduce.matches) {                                 // bubbles rising
    ctx.fillStyle = "#cfe9ff";
    for (let i = 0; i < 2; i++) {
      const by = 17 - Math.floor((now / 320 + i * 2) % 4);
      ctx.fillRect(x + 1 + i, by, 1, 1);
    }
  }
  ctx.fillStyle = PAL.u; ctx.fillRect(x + 1, 18, 2, 1);   // neck
  ctx.fillStyle = "#e8e2d6"; ctx.fillRect(x - 1, 19, 6, 2);  // cabinet
  ctx.fillStyle = "#cfc8ba"; ctx.fillRect(x + 4, 19, 1, 2);  // side shade
  ctx.fillStyle = PAL.K; ctx.fillRect(x + 1, 20, 2, 1);   // tap
  ctx.fillStyle = PAL.o; ctx.fillRect(x - 1, 21, 6, 1);   // base on the floor
}

// ---------- telemetry furniture ----------
// Two small permanent fixtures that reflect real server measurements (the
// /api/telemetry endpoint — fixed queries, cached, fails soft). Nothing is
// invented: when telemetry is missing or stale the fan rests and the net
// light shows its dim "unknown" state.
//
// Desk fan (office corner): blade speed follows GPU heat with hysteresis —
// levels re-evaluate at a 5s cadence and only spin down after 20s of cool,
// so fluctuating readings can't flicker the animation.
let fanLevel = 0, fanEvalAt = 0, fanLowAt = 0;
function fanLevelNow() {
  const t = getTelemetry();
  if (!t || !Array.isArray(t.gpus) || !t.gpus.length) return 0;
  const now = Date.now();
  if (now - fanEvalAt < 5000) return fanLevel;
  fanEvalAt = now;
  let heat = 0;
  for (const g of t.gpus) heat = Math.max(heat, g.utilPct ?? 0, Math.max(0, (g.tempC ?? 0) - 45) * 2);
  if (heat >= 75) { fanLevel = 3; fanLowAt = 0; }
  else if (heat >= 50) { fanLevel = Math.max(2, fanLevel); fanLowAt = 0; }
  else if (heat >= 30) { fanLevel = Math.max(1, fanLevel); fanLowAt = 0; }
  else {
    if (!fanLowAt) fanLowAt = now;
    if (now - fanLowAt > 20000) fanLevel = 0;
  }
  return fanLevel;
}
function drawDeskFan(ctx, now) {
  const x = fanX();
  const lvl = fanLevelNow();
  ctx.fillStyle = PAL.g; ctx.fillRect(x + 1, 16, 1, 5);   // pole
  ctx.fillRect(x, 21, 3, 1);                              // base
  ctx.fillStyle = PAL.k; ctx.fillRect(x - 1, 12, 5, 4);   // cage
  ctx.fillStyle = PAL.K; ctx.fillRect(x, 13, 3, 2);
  if (lvl > 0) {
    ctx.fillStyle = PAL.l;
    const spin = mqReduce.matches ? 0 : Math.floor(now / (260 - lvl * 70)) % 2;
    if (spin) { ctx.fillRect(x, 13, 3, 1); ctx.fillRect(x + 1, 12, 1, 3); }        // + phase
    else {
      ctx.fillRect(x, 12, 1, 1); ctx.fillRect(x + 2, 12, 1, 1);
      ctx.fillRect(x, 14, 1, 1); ctx.fillRect(x + 2, 14, 1, 1);                     // × phase
    }
  }
}

// Network light (office wall): a tiny box whose LED reports the one thing the
// SDK cannot measure — MCP connection health stays honestly "unknown" (dim
// slow blink), and goes dark when telemetry is stale or unavailable. It never
// shows a false "healthy".
function drawNetLight(ctx) {
  const x = netX();
  ctx.fillStyle = PAL.k; ctx.fillRect(x, 4, 4, 3);        // box
  const t = getTelemetry();
  const ok = t && !isTelemetryStale();
  const blink = Math.floor(Date.now() / 1200) % 2 === 0;
  if (!ok) ctx.fillStyle = "#3c3c46";                     // dark: no reading
  else if (t.mcp === "up") ctx.fillStyle = PAL.s;         // (never reported today)
  else if (t.mcp === "down") ctx.fillStyle = PAL.R;
  else ctx.fillStyle = blink ? "#8a8a5a" : "#55555f";     // unknown: dim blink
  ctx.fillRect(x + 1, 5, 2, 1);
}

// Lv8: fireplace (home) — brick surround, dark opening, a flame that leans
// and flickers on the candle's old cadence
const FIREPLACE = [
  "oooooooooo",
  "cccccccccc",
  "cccccccccc",
  "cc.KKKK.cc",
  "cc.KKKK.cc",
  "cc.KKKK.cc",
  "cccccccccc",
  "oooooooooo",
];


// Lv4: whiteboard (office wall) — a big board with marker scribbles,
// centred on the office wall (T24: was a 7px poster crammed at the door)
const POSTER = [
  "kkkkkkkkkkkk",
  "kwwwwwwwwwwk",
  "kwwsswwwwwwk",
  "kwwwwwwwwwwk",
  "kwwwwqqqwwwk",
  "kwwwwwwwwwwk",
  "kwsswwwwwwwk",
  "kwwwwwqqwwwk",
  "kwwwwwwwwwwk",
  "kkkkkkkkkkkk",
];

// Lv3: a second monitor stacked over the first (office)
const MONITOR2 = [
  ".kkkkkkkkkk.",
  ".kKKKKKKKKk.",
  ".kKKKKKKKKk.",
  ".kKKKKKKKKk.",
  ".kkkkkkkkkk.",
];

function drawPlant(ctx, x) {
  // Indoor: the plant must NOT react to wind (T35c sway removed — it sits
  // behind glass; only the outdoor trees/chime respond to windLevel()).
  const sel = getDecorSelected().plant || "plant_classic";
  if (sel === "plant_cactus") { drawGrid(ctx, CACTUS, PAL, x, 15); return; }
  drawGrid(ctx, PLANT, PAL, x, 13);
  if (sel === "plant_bloom") {   // cosmetic variant: blooms on the same plant
    ctx.fillStyle = PAL.R;
    ctx.fillRect(x + 1, 14, 1, 1); ctx.fillRect(x + 4, 15, 1, 1); ctx.fillRect(x + 2, 17, 1, 1);
    ctx.fillStyle = PAL.w;
    ctx.fillRect(x + 5, 14, 1, 1);
  }
}
// cosmetic plant variant (v2 decor): a small cactus in a terracotta pot
const CACTUS = [
  "..GG..",
  ".GGGG.",
  "G.GG.G",
  "G.GG.G",
  ".GGGG.",
  "..cc..",
  ".cccc.",
];
function drawBookshelf(ctx, x) { drawGrid(ctx, BOOKSHELF, PAL, x, 13); }

// Cosmetic wall shelf (v2 decor) on the bedroom wall — a plank
// with an optional globe or gold cup.
function drawWallShelf(ctx) {
  const x = WALL_SHELF_X;
  ctx.fillStyle = "#6b4a2f"; ctx.fillRect(x, 8, 8, 1);    // plank
  ctx.fillStyle = "#5a4632"; ctx.fillRect(x, 9, 8, 1);    // under-shade
  const sel = getDecorSelected().shelf || "shelf_none";
  if (sel === "shelf_globe") {
    ctx.fillStyle = PAL.u; ctx.fillRect(x + 2, 5, 3, 3);
    ctx.fillStyle = PAL.G; ctx.fillRect(x + 3, 6, 1, 1);  // a continent
    ctx.fillStyle = PAL.w; ctx.fillRect(x + 2, 5, 1, 1);  // sheen
  } else if (sel === "shelf_cup") {
    ctx.fillStyle = PAL.y; ctx.fillRect(x + 3, 5, 3, 3);  // cup
    ctx.fillStyle = PAL.B; ctx.fillRect(x + 3, 5, 3, 1);  // rim shade
    ctx.fillStyle = PAL.y; ctx.fillRect(x + 6, 6, 1, 1);  // handle
  }
}

// Trophy shelf (v2 decor, opt-in): a small wall shelf above the bed carrying
// up to three unlocked achievement badges as 2x2 pixel medals. Reuses the
// existing achievement state — never a second progression system.
function drawTrophyShelf(ctx) {
  const sel = getDecorSelected().trophy;
  if (sel !== "trophy_shelf") return;
  const st = getGameState();
  const x = TROPHY_X;
  ctx.fillStyle = "#6b4a2f"; ctx.fillRect(x, 8, 9, 1);
  ctx.fillStyle = "#5a4632"; ctx.fillRect(x, 9, 9, 1);
  const unlocked = Object.keys(st.achievements || {});
  const cols = [PAL.y, PAL.s, PAL.q];
  for (let i = 0; i < Math.min(3, unlocked.length); i++) {
    ctx.fillStyle = cols[i % 3];
    ctx.fillRect(x + 1 + i * 3, 5, 2, 2);
    ctx.fillStyle = PAL.w;
    ctx.fillRect(x + 1 + i * 3, 5, 1, 1);
  }
}

// Compaction memory shelves (T35b): every compaction this session earns a
// little swept-up memory box on the shelves above the bookshelf — the room's
// record of how much has been tidied away. Six boxes fill two shelves.
function drawMemoryBoxes(ctx, n, bx = SHELF_X) {
  const shown = Math.min(n || 0, 6);
  if (!shown) return;
  ctx.fillStyle = "#6b4a2f";
  ctx.fillRect(bx, 12, 9, 1);                // lower shelf, on top of the books
  if (shown > 3) ctx.fillRect(bx, 8, 9, 1);  // upper shelf, once earned
  const box = (bx2, by) => {
    ctx.fillStyle = PAL.c; ctx.fillRect(bx2, by, 2, 2);
    ctx.fillStyle = PAL.B; ctx.fillRect(bx2, by, 2, 1);   // lid
  };
  const xs = [bx, bx + 3, bx + 6];
  for (let i = 0; i < Math.min(shown, 3); i++) box(xs[i], 10);
  for (let i = 0; i < shown - 3; i++) box(xs[i], 6);
}

// ---------- weather over the garden (T35c) ----------
// Everything outdoors lives in the real British weather: rain streaks and puddles,
// snow drift and dusting, frost sparkle on clear cold mornings, canopies
// that lean into a gust. The rooms stay dry — he watches it all from the
// window. Data: js/weather.js (Open-Meteo, cached 30 min, silent offline).
let umbrellaOver = null;   // { x0, x1, y } while his umbrella is up — set by render()
function drawWeather(ctx, now) {
  const kind = weatherKind(getWeather());
  if (!kind) return;
  const gx = HOME_W, gw = OUT_W;
  if (gw < 8) return;
  const frame = engine?.frame || 0;
  const reduce = mqReduce.matches;
  // Outdoors is the garden at any height, plus the sky above the roofs. Drops
  // are spread over the whole world (low-discrepancy, so no stripes or clumps)
  // and only drawn where it's actually outside and on screen.
  const top = -(EXPANDED_VIEW_H - ROOM_H), H = 22 - top;
  const dry = umbrellaOver;
  const outside = (x, y) => (y < ROOF_Y || (x >= gx && x < gx + gw))
    && !(dry && x >= dry.x0 && x < dry.x1 && y >= dry.y);
  const fall = (n, speed, drift, h) => {
    for (let i = 0; i < n; i++) {
      const x = Math.floor((((i * 0.618034) % 1) * ROOM_W + drift(i)) % ROOM_W);
      const y = top + Math.floor((((i * 0.754878) % 1) * H + frame * speed) % H);
      if (y >= -viewOffset() - 1 && outside(x, y + h - 1)) ctx.fillRect(x, y, 1, h);
    }
  };

  if (kind === "rain") {
    // puddles on the ground line, with an occasional glint
    const pads = [gx + 8, gx + Math.round(gw * 0.45), gx + Math.round(gw * 0.78)];
    pads.forEach((px, i) => {
      ctx.fillStyle = "#3f5f8a";
      ctx.fillRect(px, 20, 3 + (i % 2), 1);
      if (!reduce && (frame + i * 5) % 6 < 2) { ctx.fillStyle = PAL.w; ctx.fillRect(px + 1, 20, 1, 1); }
    });
    if (!reduce) {
      ctx.fillStyle = "#9ecbff";       // streaks, drifting right as they fall
      fall(Math.round(ROOM_W * H / 145), 2, () => frame / 3, 2);
      // splashes where it lands on the roofs
      for (let i = 0; i < 10; i++) {
        const x = (i * 71 + Math.floor(frame / 3) * 37) % ROOM_W;
        if (!(x >= gx && x < gx + gw)) ctx.fillRect(x, ROOF_Y - 1, 1, 1);
      }
    }
  } else if (kind === "snow") {
    // dusting on the ground line and the roofs + slow drifting flakes
    ctx.fillStyle = "rgba(240,246,252,.8)";
    for (let x = gx + 1; x < gx + gw - 1; x += 3) ctx.fillRect(x, 20, 1, 1);
    ctx.fillRect(1, ROOF_Y - 1, HOME_W - 2, 1);
    ctx.fillRect(officeX() + 1, ROOF_Y - 1, OFFICE_W - 2, 1);
    if (!reduce) {
      ctx.fillStyle = PAL.w;
      fall(Math.round(ROOM_W * H / 190), 1, (i) => ROOM_W + Math.sin(frame / 20 + i) * 2, 1);
    }
  } else if (kind === "frost") {
    // sparkle on the cold ground — clear, sub-freezing mornings
    ctx.fillStyle = PAL.w;
    for (let i = 0; i < 6; i++) {
      const sx = gx + 4 + ((i * 61) % (gw - 8));
      if ((frame + i * 7) % 16 < 8) ctx.fillRect(sx, 20, 1, 1);
    }
  }
}
function drawPoster(ctx, x, y) { drawGrid(ctx, POSTER, PAL, x, y); }

function drawFireplace(ctx, x, now) {
  drawGrid(ctx, FIREPLACE, PAL, x, 14);
  const lean = mqReduce.matches ? 0 : [0, 0, -1, 0, 1, 0][Math.floor(now / 480) % 6];
  ctx.fillStyle = PAL.f;
  ctx.fillRect(x + 4 + lean, 18, 2, 2);
  ctx.fillStyle = PAL.y;
  ctx.fillRect(x + 4 + lean, 17, 1, 1);
}


function drawSecondMonitor(ctx) {
  const x = stationX() + 2, y = 4;   // sits on the main monitor's bezel
  drawGrid(ctx, MONITOR2, PAL, x, y);
  ctx.fillStyle = PAL.q;             // a chart line and an axis on the small screen
  ctx.fillRect(x + 3, y + 2, 3, 1);
  ctx.fillStyle = PAL.s;
  ctx.fillRect(x + 2, y + 3, 8, 1);
}

// Lv10 (Ascended): a gold-framed side screen left of the desk
function drawSideScreen(ctx) {
  const x = stationX() - 12, y = 3;
  ctx.fillStyle = PAL.y;
  ctx.fillRect(x, y, 8, 1); ctx.fillRect(x, y + 3, 8, 1);
  ctx.fillRect(x, y, 1, 4); ctx.fillRect(x + 7, y, 1, 4);
  ctx.fillStyle = PAL.K;
  ctx.fillRect(x + 1, y + 1, 6, 2);
  ctx.fillStyle = PAL.s;
  ctx.fillRect(x + 2, y + 2, 4, 1);
}

// ---------- session clutter (T36) ----------
// A full context window physically messes up the room. Stage 1 (≥50%): papers
// fanned on the office floor and the tipped mug. Stage 2 (≥70%): garden litter
// and a box leaning against the last tree. Stage 3 (≥85%): a second box by the
// home door, papers under the chair, and the slump (see render). Compaction
// drops ctx% and the props simply stop drawing — the T34 sweep already did the
// cleaning, derived state needs no cleanup pass.
function drawClutter(ctx, now) {
  const stage = clutterStage();
  if (!stage) return;
  const ox = officeX();
  const gx = HOME_W, gw = OUT_W;
  // papers fanned on the floor under the whiteboard
  const px = boardX() + 1;
  ctx.fillStyle = "#e8e2d6";
  ctx.fillRect(px, 19, 3, 1);
  ctx.fillRect(px + 2, 20, 3, 1);
  ctx.fillStyle = "#cfc8ba";
  ctx.fillRect(px + 1, 19, 1, 1);
  // the tipped mug — spilled, still standing there
  ctx.fillStyle = "#e8e2d6"; ctx.fillRect(px + 10, 19, 2, 2);
  ctx.fillStyle = "#6b4a2f"; ctx.fillRect(px + 8, 20, 2, 1);
  if (stage >= 2) {
    // litter along the garden path
    ctx.fillStyle = PAL.g;
    for (const f of [0.18, 0.36, 0.52, 0.78]) ctx.fillRect(gx + Math.round(gw * f), 20, 1, 1);
    ctx.fillStyle = PAL.w;
    ctx.fillRect(gx + Math.round(gw * 0.27), 20, 1, 1);
    ctx.fillRect(gx + Math.round(gw * 0.61), 20, 1, 1);
    // a box against the last tree, by the office door
    drawCardBox(ctx, ox - 14, 17, 6, 4);
  }
  if (stage >= 3) {
    // a second box by the home door
    drawCardBox(ctx, HOME_W + 5, 17, 5, 4);
    // papers under the chair
    ctx.fillStyle = "#e8e2d6";
    ctx.fillRect(stationX() - 8, 19 - LOFT_RISE, 3, 1);
    ctx.fillRect(stationX() - 5, 20 - LOFT_RISE, 2, 1);
  }
}

function drawCardBox(ctx, x, y, w, h) {
  ctx.fillStyle = PAL.c; ctx.fillRect(x, y, w, h);
  ctx.fillStyle = PAL.B; ctx.fillRect(x + Math.floor(w / 2) - 1, y, 2, h);  // tape
  ctx.fillStyle = PAL.o; ctx.fillRect(x, y + h - 1, w, 1);                   // base shade
}

// ---------- session comfort (T37) ----------
// A long session earns desk comfort, tiered on turns: a mug by the coffee
// machine (steaming while he works, ≥3), the lamp's warm glow (≥12), a crew
// photo on the wall (≥30), a windowsill plant (≥60) — he's put down roots.
function drawDeskComfort(ctx, now) {
  const turns = sessionCtx.turns;
  if (!turns) return;
  if (turns >= 3) {
    // his mug, on the machine's counter
    const mx = coffeeStandX();
    ctx.fillStyle = "#6b4a2f"; ctx.fillRect(mx, 14, 2, 1);   // coffee
    ctx.fillStyle = "#e8e2d6"; ctx.fillRect(mx, 15, 2, 1);   // cup
    if (engine?.agentRunning && !mqReduce.matches) {              // steam while he works
      ctx.fillStyle = "#c9d2da";
      const sy = 12 - (Math.floor(now / 300) % 3);
      ctx.fillRect(mx + (Math.floor(now / 600) % 2), sy, 1, 1);
    }
  }
  if (turns >= 12) {
    // warm glow around the desk lamp — he's settled in
    const lx = Math.max(2, stationX() - 20);
    ctx.fillStyle = "rgba(255, 209, 102, 0.10)";
    ctx.fillRect(lx - 2, 8 - LOFT_RISE, 7, 6);
  }
  if (turns >= 30) {
    // the crew photo by the desk — two pixel heads in a frame
    const fx = stationX() - 21, fy = 4 - LOFT_RISE;
    ctx.fillStyle = PAL.c; ctx.fillRect(fx, fy, 4, 4);
    ctx.fillStyle = PAL.u; ctx.fillRect(fx + 1, fy + 1, 2, 2);
    ctx.fillStyle = PAL.b; ctx.fillRect(fx + 1, fy + 1, 1, 1);
    ctx.fillStyle = PAL.f; ctx.fillRect(fx + 2, fy + 2, 1, 1);
  }
  if (turns >= 60) {
    // the windowsill plant, in front of the office window
    const sx = officeWinX() + 5;
    ctx.fillStyle = PAL.c; ctx.fillRect(sx, 8, 3, 2);
    ctx.fillStyle = PAL.G; ctx.fillRect(sx + 1, 6, 1, 2);
    ctx.fillRect(sx, 6, 1, 1); ctx.fillRect(sx + 2, 6, 1, 1);
  }
}

// ---------- the todo whiteboard (T39) ----------
// The Lv4 office whiteboard doubles as the quest log: incomplete todos from
// the todo tool land on it with empty checkboxes, an all-done list earns a big
// green check. No list → the board keeps its marker scribbles.
function drawWhiteboard(ctx, now) {
  drawPoster(ctx, boardX(), 1);          // the board itself
  const todos = sessionCtx.todos;
  if (!todos) return;
  const bx = boardX() + 1;               // board interior
  const pending = todos.filter((t) => !t.done);
  if (!pending.length) {                 // all done: a big green check
    ctx.fillStyle = PAL.s;
    ctx.fillRect(bx + 2, 6, 1, 1);
    ctx.fillRect(bx + 3, 7, 1, 1);
    ctx.fillRect(bx + 4, 8, 1, 1);
    ctx.fillRect(bx + 5, 7, 1, 1);
    ctx.fillRect(bx + 6, 6, 1, 1);
    ctx.fillRect(bx + 7, 5, 1, 1);
    ctx.fillRect(bx + 8, 4, 1, 1);
    return;
  }
  pending.slice(0, 3).forEach((t, i) => {
    const y = 2 + i * 2;
    ctx.fillStyle = PAL.g; ctx.fillRect(bx, y, 2, 2);        // empty checkbox
    ctx.fillStyle = PAL.k; ctx.fillRect(bx + 3, y, 6, 1);    // the task, as a marker line
  });
  if (pending.length > 3) {            // overflow: as many grey dots as fit
    ctx.fillStyle = PAL.g;
    for (let i = 0; i < Math.min(pending.length - 3, 4); i++) ctx.fillRect(bx + i, 8, 1, 1);
  }
}

// A pencil chewed on while thinking (T40) — the classic pose at pixel scale:
// orange shaft, dark tip, at the corner of the mouth.
function drawThinkingPencil(ctx, fdx, fdy) {
  ctx.fillStyle = PAL.f; ctx.fillRect(fdx + 5, fdy + 4, 3, 1);
  ctx.fillStyle = PAL.o; ctx.fillRect(fdx + 8, fdy + 4, 1, 1);
}

// Headphones for the Telegram call (T41): on when the bridge is live and
// Rob's looking at it — the Telegram sidebar tab or the read-only viewer.
function bridgeOnCall() {
  const t = app.state?.telegram;
  if (!t?.enabled || !t?.bridgePath) return false;
  if (app.sidebarTab === "telegram") return true;
  return Boolean(app.viewerMode && app.viewerMode.path === t.bridgePath);
}
function drawHeadphones(ctx, x, y) {
  ctx.fillStyle = PAL.k;
  ctx.fillRect(x + 4, y, 10, 1);           // band over the dome
  ctx.fillRect(x + 3, y + 1, 2, 3);        // left pad
  ctx.fillRect(x + 13, y + 1, 2, 3);       // right pad
  ctx.fillStyle = PAL.q;
  ctx.fillRect(x + 3, y + 2, 2, 1);        // pad shine
  ctx.fillRect(x + 13, y + 2, 2, 1);
  ctx.fillStyle = PAL.k;
  ctx.fillRect(x + 14, y + 4, 2, 1);       // mic boom
  ctx.fillStyle = PAL.R;
  ctx.fillRect(x + 16, y + 4, 1, 1);       // mic tip
}

// Lv10 (Ascended home): fairy lights along the home wall — same look as the
// bedroom fairy lights upstairs: alternating warm gold/pink bulbs on a gentle
// zigzag, strung from the spiral staircase to the door. The twinkle is the
// stars' cadence (drawStars), not a strobe: a sparse few dim softly, now and then
function drawStringLights(ctx, split, now) {
  const from = homePoleX() + 12, to = split - 5;  // two bulbs in from the stair pole; last one over the door frame
  for (let x = from, i = 0; x <= to; x += 5, i++) {
    const dim = !mqReduce.matches && i % 4 === 0 && (now + i * 900) % 5000 < 800;
    ctx.globalAlpha = dim ? 0.35 : 1;
    ctx.fillStyle = i % 2 ? "#ffd166" : "#f5a6d8";
    ctx.fillRect(x, 1 + (i % 2), 1, 1);
  }
  ctx.globalAlpha = 1;
}

// ---- default furniture (T19): the bed and the office chair ----

// the bed: headboard left, pillow, blanket. When he sleeps, he ducks in —
// head and shoulders stay above the blanket, and the bed front (drawBedFront,
// after the body) closes the bed off to the floor so nothing of him shows
// through the base. The zZ rise from the blanket.
const BED = [
  "ccc.................",
  "ccc.wwww.............",
  "cccNNNNNNNNNNNNNNNNN",
  "cccMMMMMMMMMMMMMMMMM",
  "ccc...............cc",
  "ccc...............cc",
];
const BLANKETS = {
  bed_classic: [PAL.N, PAL.M],
  bed_blue: ["#4a6e9c", "#37527a"],
  bed_moss: ["#5d7a4a", "#465e38"],
  bed_star: ["#3d3a6b", "#2c2a50"],
};
const blanket = () => BLANKETS[getDecorSelected().bed] || BLANKETS.bed_classic;
function drawBed(ctx) {
  const [N, M] = blanket();
  drawGrid(ctx, BED, { ...PAL, N, M }, BED_X, 16);
  if (getDecorSelected().bed === "bed_star") {
    ctx.fillStyle = PAL.y;
    for (const [sx, sy] of [[5, 18], [9, 19], [12, 18], [16, 19]]) ctx.fillRect(BED_X + sx, sy, 1, 1);
  }
}
// The bed front (T26): drawn AFTER the body so the bed's bottom is solid.
// He ducks in — head and shoulders above the blanket (T25's full cover was
// rejected: Rob liked the duck) — and a wooden base beam closes the bed off
// to the floor line, hiding the rest of him. The base grid alone has gaps
// ("ccc...............cc") and it draws before the body, so without this the
// lower body showed through the transparent middle.
function drawBedFront(ctx) {
  const [N, M] = blanket();
  // blanket fold across his middle
  ctx.fillStyle = N; ctx.fillRect(BED_X + 2, 18, 18, 1);
  ctx.fillStyle = M; ctx.fillRect(BED_X + 2, 19, 18, 1);
  // wooden base: solid beam down to the floor — no transparency to peek through
  ctx.fillStyle = PAL.c; ctx.fillRect(BED_X, 20, 20, 1);
  ctx.fillStyle = PAL.o; ctx.fillRect(BED_X, 21, 20, 1);
}

// the office chair: everything draws before the pet (T23 — the seat used to
// draw over him and read as "the chair is in front of the companion"). He sits
// sunk 2px in front of the backrest, which still reads as sitting in it.
function drawChairBack(ctx) {
  const x = chairX();
  ctx.fillStyle = PAL.k; ctx.fillRect(x, 12, 3, 7);       // backrest, y12..18
  ctx.fillRect(x + 3, 18, 7, 2);                          // seat, behind him
  ctx.fillStyle = PAL.g; ctx.fillRect(x + 5, 19, 1, 2);   // gas lift
  ctx.fillRect(x + 3, 21, 5, 1);                          // star base
  ctx.fillRect(x + 3, 21, 1, 1); ctx.fillRect(x + 7, 21, 1, 1); // castors
}

// coffee machine on a side counter by the office door (T23): a permanent
// fixture — long runs earn a coffee break. brewing=true while he's at it.
function drawCoffeeMachine(ctx, now, brewing) {
  const x = coffeeX();
  ctx.fillStyle = "#8a5a33"; ctx.fillRect(x - 2, 16, 14, 2);      // counter top
  ctx.fillStyle = "#6b4527";
  ctx.fillRect(x - 1, 18, 1, 3); ctx.fillRect(x + 10, 18, 1, 3);  // legs
  ctx.fillStyle = "#3c3c46"; ctx.fillRect(x, 8, 10, 8);           // machine body
  ctx.fillStyle = "#55555f"; ctx.fillRect(x, 8, 10, 1);           // top highlight
  ctx.fillStyle = "#26262e"; ctx.fillRect(x + 3, 12, 4, 4);       // alcove
  // status light: green when ready, amber blinking while brewing
  ctx.fillStyle = brewing ? (Math.floor(now / 250) % 2 ? "#ffd166" : "#3c3c46") : "#57c785";
  ctx.fillRect(x + 1, 10, 1, 1);
  if (brewing) {
    // cup filling in the alcove, aroma rising off the top
    ctx.fillStyle = "#6b4a2f"; ctx.fillRect(x + 4, 14, 2, 1);
    ctx.fillStyle = "#e8e2d6"; ctx.fillRect(x + 4, 15, 2, 1);
    ctx.fillStyle = "#c9d2da";
    for (let i = 0; i < 2; i++) {
      const sy = 7 - Math.floor((now / 260 + i * 3) % 6);
      ctx.fillRect(x + 4 + i * 2 + Math.round(Math.sin(now / 300 + i) * 1.5), sy, 1, 1);
    }
  }
}

// ---------- the garden (T27b) ----------
// Between the two doors: grass, a stone path, a tree, and its own patch of
// night sky with fireflies. Level-gated dressing (flowers,
// birdhouse, pond) hangs off drawGardenDressing once unlocked.
// Garden layout (T29/T31): positions are fractions of the garden width, so the
// composition spreads itself at any width — four trees at the default 88px,
// a fifth and the furniture on the wider bands. Nothing hugs the doors:
// the first tree starts at ~12% and the last ends at ~86%+10.
function gardenLayout(gw, now) {
  const tx = (f) => Math.round(gw * f) - 5;   // tree x (canopy is 10 wide)
  const trees = [tx(0.12), tx(0.30), tx(0.70), tx(0.86)];
  if (gw >= 200) trees.splice(1, 0, tx(0.20));  // a fifth tree on the widest bands
  const pondW = Math.min(24, Math.max(12, Math.round(gw * 0.20)));
  const pondX = Math.round(gw * 0.42);
  // T31 furniture slots, each in the gap its neighbours leave:
  //   patch — tree 2 ↔ pond (needs ≥ 100px) · bench — trees 3 ↔ 4 (≥ 118px)
  //   lamp  — tree 4 ↔ door (≥ 108px)
  const last = trees.length - 1;   // furniture anchors to the LAST two trees —
  // with the fifth tree (≥ 200px) the indices shift
  return {
    trees, pondX, pondW,
    patchX: Math.round((trees[1] + 10 + pondX) / 2) - 3,
    benchX: Math.round((trees[last - 1] + 10 + trees[last]) / 2) - 5,
    lampX: Math.round((trees[last] + 10 + gw - 5) / 2) - 1,
  };
}

function drawTree(ctx, x, sway = 0) {
  // T35d: full-height tree — the canopy reaches from near the top of the
  // canvas down to the trunk, so the garden has some height to it.
  // T35g: background greens are muted — distance sinks them toward the dark
  // backdrop (atmospheric perspective); the foreground pair carries the
  // full colour instead. Seasonal palettes (env.js) tint the same silhouettes.
  const SC = seasonColors();
  // Expanded mode lets the garden reach the new height: the whole canopy
  // rides up 8px on a taller trunk. Compact keeps the original silhouette.
  const tall = isExpanded();
  const dy = tall ? -8 : 0;
  ctx.fillStyle = "#5a4632"; ctx.fillRect(x + 5, tall ? 7 : 15, 2, tall ? 14 : 6);   // trunk
  const cx = x + sway;                                          // the canopy leans into the wind
  ctx.fillStyle = SC.far;
  ctx.fillRect(cx + 4, 2 + dy, 4, 1);
  ctx.fillRect(cx + 3, 3 + dy, 6, 1);
  ctx.fillRect(cx + 2, 4 + dy, 8, 2);
  ctx.fillRect(cx + 1, 6 + dy, 10, 6);
  ctx.fillRect(cx + 2, 12 + dy, 8, 3);
  ctx.fillStyle = SC.farShade;
  ctx.fillRect(cx + 3, 8 + dy, 2, 1); ctx.fillRect(cx + 7, 5 + dy, 2, 1); // leaf shade
  ctx.fillRect(cx + 5, 12 + dy, 2, 1);
}

// A foreground tree (T35d): the same silhouette in darker greens, drawn over
// everything in the garden after the pet — he passes behind it, which is what
// gives the strip its depth.
function drawTreeFront(ctx, x, sway = 0) {
  // T35g: the NEAR canopy carries the most presence — full greens with a
  // sun highlight on the crown; he passes behind it (drawn after the pet).
  const SC = seasonColors();
  const tall = isExpanded();
  const dy = tall ? -8 : 0;
  ctx.fillStyle = "#6b4a2f"; ctx.fillRect(x + 5, tall ? 7 : 15, 2, tall ? 14 : 6);
  const cx = x + sway;
  ctx.fillStyle = SC.canopy;
  ctx.fillRect(cx + 4, 2 + dy, 4, 1);
  ctx.fillRect(cx + 3, 3 + dy, 6, 1);
  ctx.fillRect(cx + 2, 4 + dy, 8, 2);
  ctx.fillRect(cx + 1, 6 + dy, 10, 6);
  ctx.fillRect(cx + 2, 12 + dy, 8, 3);
  ctx.fillStyle = SC.canopyHi;                                   // sun on the crown
  ctx.fillRect(cx + 3, 3 + dy, 3, 1); ctx.fillRect(cx + 2, 4 + dy, 2, 1);
  ctx.fillStyle = SC.canopyDark;
  ctx.fillRect(cx + 3, 8 + dy, 2, 1); ctx.fillRect(cx + 7, 5 + dy, 2, 1);
}

function drawGarden(ctx, now) {
  const gx = HOME_W, gw = OUT_W;
  if (gw < 8) return;
  const L = gardenLayout(gw, now);
  const SC = seasonColors();
  // grass blades on the strip (deterministic pseudo-random)
  for (let x = gx + 2; x < gx + gw - 1; x += 3) {
    const r = Math.abs(Math.sin(x * 12.9898) * 43758.5453) % 1;
    if (r > 0.45) { ctx.fillStyle = SC.grassDark; ctx.fillRect(x, 20, 1, 1); }
  }
  // stone path along the walking line — he strolls over it between rooms
  ctx.fillStyle = "#b8b0a0";
  for (let x = gx + 3; x < gx + gw - 3; x += 5) ctx.fillRect(x, 21, 2, 1);
  // seasonal layer (env.js): autumn litter and spring volunteers — extra
  // scenery on top of the existing garden, never a replacement. The weather
  // system stays authoritative for precipitation; this only tints scenery.
  const seas = season();
  if (seas === "autumn") {
    ctx.fillStyle = "#b06a2a";
    for (const f of [0.08, 0.24, 0.55, 0.72, 0.9]) ctx.fillRect(gx + Math.round(gw * f), 20, 1, 1);
    ctx.fillStyle = "#d98e3a";
    ctx.fillRect(gx + Math.round(gw * 0.4), 20, 1, 1);
  }
  if (seas === "spring") {
    ctx.fillStyle = SC.grassDark;
    ctx.fillRect(gx + 6, 20, 1, 1); ctx.fillRect(gx + gw - 8, 20, 1, 1);
    ctx.fillRect(gx + Math.round(gw * 0.33), 20, 1, 1);
    ctx.fillStyle = PAL.R; ctx.fillRect(gx + 6, 19, 1, 1);
    ctx.fillStyle = PAL.y; ctx.fillRect(gx + gw - 8, 19, 1, 1);
    ctx.fillStyle = PAL.v; ctx.fillRect(gx + Math.round(gw * 0.33), 19, 1, 1);
  }
  // the trees — spread across the width (T29); canopies lean into the wind
  // (T35c); the two edge trees are foreground and draw over him later (T35d)
  const wl = mqReduce.matches ? 0 : windLevel(getWeather());
  const fg0 = L.trees[0], fg1 = L.trees[L.trees.length - 1];
  for (const t of L.trees) {
    if (t === fg0 || t === fg1) continue;
    const sway = wl >= 2 ? (Math.floor(now / (wl >= 3 ? 450 : 600) + t) % 2 ? 1 : 0) : 0;
    drawTree(ctx, gx + t, sway);
  }
  drawGardenDressing(ctx, gx, gw, L);
  if (engine?.snowman) drawSnowman(ctx, snowmanX(), engine.snowman);
  // fireflies over the grass, once it's dark
  if (!mqReduce.matches && sky.stars > 0) {
    ctx.globalAlpha = sky.stars;
    ctx.fillStyle = PAL.y;
    for (let i = 0; i < 2; i++) {
      const fx = gx + gw / 2 + Math.round(Math.sin(now / 1300 + i * 2.5) * Math.max(2, gw / 2 - 4));
      const fy = 17 + Math.round(Math.sin(now / 900 + i) * 2);
      if (((engine?.frame || 0) + i * 3) % 8 !== 0) ctx.fillRect(fx, fy, 1, 1);
    }
    ctx.globalAlpha = 1;
  }
}

// level-gated garden dressing (T29/T31): a veggie patch, flowers by the
// pond, a picnic bench and a lamp post as the garden widens, the birdhouse
// and pond as the level climbs. The furniture needs room between the trees,
// so it appears on the wider bands; the 88px minimum keeps the T29 layout.
function drawGardenDressing(ctx, gx, gw, L) {
  const { trees, pondX, pondW } = L;
  // Lv2: veggie patch — raised bed with three sprouts, tree 2 ↔ pond
  if (owned("patch") && gw >= 100) {
    const vx = gx + L.patchX;
    ctx.fillStyle = PAL.G;
    ctx.fillRect(vx + 1, 16, 1, 1); ctx.fillRect(vx + 3, 16, 1, 1); ctx.fillRect(vx + 5, 16, 1, 1);
    ctx.fillStyle = "#5a4632"; ctx.fillRect(vx, 17, 7, 2);              // soil
    ctx.fillStyle = "#8a6a4f"; ctx.fillRect(vx, 19, 7, 1);              // bed edge
  }
  // Lv3: flower bed — right of the pond, always room there
  if (owned("flowers")) {
    const cols = [PAL.R, PAL.y, PAL.v];
    let i = 0;
    for (let fx = pondX + pondW + 2; fx <= pondX + pondW + 6; fx += 2, i++) {
      ctx.fillStyle = PAL.G; ctx.fillRect(gx + fx, 20, 1, 1);       // stem
      ctx.fillStyle = cols[i % 3]; ctx.fillRect(gx + fx, 19, 1, 1); // bloom
    }
  }
  // Lv4: picnic bench — table with two benches, trees 3 ↔ 4 (wide bands)
  if (owned("bench") && gw >= 118) {
    const bx = gx + L.benchX;
    ctx.fillStyle = PAL.W; ctx.fillRect(bx + 2, 16, 7, 1);   // table top
    ctx.fillStyle = "#6b4a2f"; ctx.fillRect(bx + 2, 17, 7, 1);   // top edge
    ctx.fillStyle = PAL.W;
    ctx.fillRect(bx, 18, 3, 1); ctx.fillRect(bx + 8, 18, 3, 1);   // bench seats
    ctx.fillStyle = "#6b4a2f";
    ctx.fillRect(bx + 3, 18, 1, 1); ctx.fillRect(bx + 7, 18, 1, 1); // table legs
    ctx.fillRect(bx, 19, 1, 1); ctx.fillRect(bx + 2, 19, 1, 1);     // bench legs
    ctx.fillRect(bx + 8, 19, 1, 1); ctx.fillRect(bx + 10, 19, 1, 1);
  }
  // Lv5: birdhouse on a post — between the first two trees
  if (owned("birdhouse")) {
    const bx = gx + Math.round((trees[0] + 10 + trees[1]) / 2) - 1;
    ctx.fillStyle = "#6b4a2f"; ctx.fillRect(bx + 1, 13, 1, 8);   // post
    ctx.fillStyle = PAL.o; ctx.fillRect(bx - 1, 8, 5, 1);        // roof
    ctx.fillStyle = PAL.c; ctx.fillRect(bx, 9, 3, 4);            // box
    ctx.fillStyle = PAL.K; ctx.fillRect(bx + 1, 10, 1, 1);       // entrance
  }
  // Lv6: lamp post — tree 4 ↔ door; the glass glows after dark
  if (owned("lamppost") && gw >= 108) {
    const lx = gx + L.lampX;
    ctx.fillStyle = "#472a12";
    ctx.fillRect(lx, 9, 3, 1);          // cap
    ctx.fillRect(lx + 1, 10, 1, 11);    // post
    ctx.fillStyle = PAL.w;
    ctx.fillRect(lx, 10, 3, 2);         // glass
    ctx.globalAlpha = .18 * (1 - sky.light); ctx.fillStyle = PAL.y;
    ctx.fillRect(lx - 2, 8, 7, 7);      // soft glow
    ctx.globalAlpha = 1;
  }
  // Lv7: pond — 18px wide at the default garden, up to 24 on wide bands.
  // Shallow: he wades through it on the way between rooms.
  if (owned("pond")) {
    const px = gx + pondX;
    ctx.fillStyle = PAL.D; ctx.fillRect(px - 1, 18, 1, 3); ctx.fillRect(px + pondW, 17, 1, 4); // reeds
    ctx.fillStyle = PAL.u;
    ctx.fillRect(px + 1, 20, pondW - 2, 1);
    ctx.fillRect(px, 21, pondW, 1);
    ctx.fillStyle = PAL.w;
    ctx.fillRect(px + 2, 20, 1, 1); ctx.fillRect(px + pondW - 4, 20, 1, 1); // glints
  }
  // cosmetic garden ornaments (v2 decor) — user-selected, default none.
  // The birdbath stands by the first tree, the lantern between the last two
  // (beside the bench when there is one), the chime in the office doorway.
  const decor = getDecorSelected();
  if (decor.garden === "garden_bath") {
    const bx = gx + trees[0] + 8;
    ctx.fillStyle = PAL.g; ctx.fillRect(bx + 1, 18, 2, 3);   // pedestal
    ctx.fillStyle = "#8a929c"; ctx.fillRect(bx, 17, 4, 1);   // basin
    ctx.fillStyle = PAL.u; ctx.fillRect(bx + 1, 17, 2, 1);   // water
  }
  if (decor.garden === "garden_lantern" && gw >= 8) {
    const n = trees.length;
    const lx = gx + (gw >= 118 ? L.benchX + 11 : Math.round((trees[n - 2] + trees[n - 1]) / 2) + 4);
    ctx.fillStyle = "#472a12"; ctx.fillRect(lx + 1, 12, 1, 9);  // post
    ctx.fillStyle = PAL.o; ctx.fillRect(lx, 9, 3, 1);           // cap
    ctx.fillStyle = PAL.y; ctx.fillRect(lx, 10, 3, 2); // glass
    ctx.globalAlpha = 0.15 * (1 - sky.light); ctx.fillStyle = PAL.y; ctx.fillRect(lx - 2, 8, 7, 6); ctx.globalAlpha = 1;
  }
  if (decor.garden === "garden_chime") {
    const cx2 = officeX() - 5;   // hangs against the dark passage of the office door
    const sway2 = (!mqReduce.matches && windLevel(getWeather()) >= 1) ? (Math.floor(Date.now() / 700) % 2 ? 1 : 0) : 0;
    ctx.fillStyle = PAL.y; ctx.fillRect(cx2, 5, 5, 1);          // top bar
    ctx.fillStyle = PAL.g;
    ctx.fillRect(cx2 + sway2, 6, 1, 5);
    ctx.fillRect(cx2 + 2 - sway2, 7, 1, 4);
    ctx.fillRect(cx2 + 4, 6, 1, 5);
  }
}

// ---- upstairs furniture + unlocks beyond the original tree ----
// Room coordinates (floor line y21), drawn through upstairs() where they live
// on the upper floor. Plain rects: each is only a handful of pixels.
function box(ctx, col, x, y, w, h) { ctx.fillStyle = col; ctx.fillRect(x, y, w, h); }

function drawNightstand(ctx, x) {
  box(ctx, "#8a5a33", x, 15, 7, 1);
  box(ctx, "#6b4527", x + 1, 16, 5, 5);
  box(ctx, PAL.y, x + 3, 18, 1, 1);
  box(ctx, PAL.K, x + 1, 12, 5, 3);                                   // alarm clock
  const tick = mqReduce.matches || Math.floor(Date.now() / 1000) % 2;
  box(ctx, PAL.s, x + 2, 13, 1, 1); box(ctx, PAL.s, x + 4, 13, 1, 1);
  if (tick) box(ctx, PAL.s, x + 3, 13, 1, 1);
}

function drawWardrobe(ctx, x) {
  box(ctx, "#8a5a33", x, 6, 12, 1);
  box(ctx, "#6b4527", x, 7, 12, 13);
  box(ctx, "#553519", x + 1, 8, 4, 10); box(ctx, "#553519", x + 7, 8, 4, 10);   // door panels
  box(ctx, PAL.K, x + 6, 7, 1, 13);
  box(ctx, PAL.y, x + 5, 13, 1, 1); box(ctx, PAL.y, x + 7, 13, 1, 1);
  box(ctx, "#472a12", x, 20, 2, 1); box(ctx, "#472a12", x + 10, 20, 2, 1);
}

function drawTelescope(ctx, x) {
  box(ctx, "#8a5a33", x + 4, 15, 1, 6);                              // tripod
  box(ctx, "#8a5a33", x + 3, 17, 1, 2); box(ctx, "#8a5a33", x + 2, 19, 1, 2);
  box(ctx, "#8a5a33", x + 5, 17, 1, 2); box(ctx, "#8a5a33", x + 6, 19, 1, 2);
  box(ctx, "#b8893a", x, 15, 2, 2);                                   // eyepiece
  box(ctx, "#c9d2da", x + 2, 13, 3, 3);
  box(ctx, "#c9d2da", x + 5, 11, 3, 3);
  box(ctx, "#b8893a", x + 8, 9, 2, 3);                                // lens hood, at the window
}

function drawRecordPlayer(ctx, x, now) {
  box(ctx, "#8a5a33", x, 15, 10, 1);
  box(ctx, "#6b4527", x, 16, 10, 4);
  for (let i = 0; i < 4; i++) box(ctx, [PAL.R, PAL.q, PAL.y, PAL.v][i], x + 1 + i * 2, 17, 1, 3);   // sleeves
  box(ctx, "#472a12", x, 20, 1, 1); box(ctx, "#472a12", x + 9, 20, 1, 1);
  box(ctx, "#a33b3b", x + 1, 13, 8, 2);                               // the deck
  box(ctx, PAL.K, x + 2, 12, 5, 1);                                   // the record
  const playing = engine && engine.recordUntil > now, still = mqReduce.matches || !playing;
  box(ctx, PAL.w, x + 2 + (still ? 2 : Math.floor(now / 200) % 5), 12, 1, 1);
  box(ctx, PAL.g, x + 7, 11, 1, 2);
  if (playing) for (let i = 0; i < 3; i++) {                          // notes drift up off the deck
    const t = mqReduce.matches ? i / 3 : (now / 2600 + i / 3) % 1;
    const nx = x + 2 + i * 3 + Math.round(Math.sin(t * 6 + i) * 1.5), ny = 10 - Math.round(t * 9);
    const col = [PAL.y, "#f5a6d8", PAL.q][i];
    box(ctx, col, nx, ny, 1, 1); box(ctx, col, nx + 1, ny - 2, 1, 3);
  }
}

function drawBeanbag(ctx, x) {
  box(ctx, "#6f5296", x + 3, 14, 4, 1);
  box(ctx, "#6f5296", x + 2, 15, 7, 2);
  box(ctx, "#6f5296", x + 1, 17, 9, 2);
  box(ctx, "#533c73", x, 19, 11, 2);
  box(ctx, "#8e6ab0", x + 3, 15, 2, 1);
}

// the front lip of each seat, drawn over him once he's in it
function drawBeanbagFront(ctx, x) {
  box(ctx, "#6f5296", x - 2, 18, 15, 1);
  box(ctx, "#6f5296", x - 3, 19, 17, 1);
  box(ctx, "#533c73", x - 3, 20, 17, 2);
  box(ctx, "#8e6ab0", x, 18, 3, 1);
}
function drawCouchFront(ctx, x) {
  box(ctx, "#4f837d", x + 1, 18, 16, 1);
  box(ctx, "#355a56", x + 1, 19, 16, 1);
  box(ctx, "#3f6b66", x - 1, 15, 3, 5); box(ctx, "#3f6b66", x + 16, 15, 3, 5);
  box(ctx, "#4f837d", x - 1, 14, 3, 1); box(ctx, "#4f837d", x + 16, 14, 3, 1);
  box(ctx, "#472a12", x + 1, 20, 1, 1); box(ctx, "#472a12", x + 16, 20, 1, 1);
}

function drawEnvelope(ctx, x, y) {
  box(ctx, "#8a929c", x - 1, y, 8, 5);
  box(ctx, "#fffaf0", x, y, 6, 4);
  box(ctx, "#c9b896", x, y, 1, 1); box(ctx, "#c9b896", x + 5, y, 1, 1);
  box(ctx, "#c9b896", x + 1, y + 1, 1, 1); box(ctx, "#c9b896", x + 4, y + 1, 1, 1);
  box(ctx, PAL.R, x + 2, y + 2, 2, 1);                             // the seal
}

function drawBird(ctx, x, y, dir, peck, col) {
  const head = dir > 0 ? x + 2 : x - 1, hy = peck ? y + 1 : y - 1;
  box(ctx, col, x, y, 3, 2);
  box(ctx, col, head, hy, 2, 1);
  box(ctx, PAL.w, dir > 0 ? head + 1 : head, hy, 1, 1);             // eye
  box(ctx, PAL.f, dir > 0 ? head + 2 : head - 1, hy, 1, 1);         // beak
}

function drawSnowman(ctx, x, stage) {
  const ball = (y, w) => {
    const l = x + (8 - w) / 2;
    box(ctx, "#e8f0f8", l + 1, y, w - 2, 4); box(ctx, "#e8f0f8", l, y + 1, w, 2);
    box(ctx, "#b9cadb", l + 1, y + 3, w - 2, 1);
  };
  if (stage >= 1) ball(17, 8);
  if (stage >= 2) { ball(13, 6); box(ctx, PAL.K, x + 3, 14, 1, 1); box(ctx, PAL.K, x + 3, 16, 1, 1); }
  if (stage >= 3) {
    box(ctx, "#6b4a2f", x - 1, 13, 2, 1); box(ctx, "#6b4a2f", x + 7, 13, 2, 1);   // twig arms
    box(ctx, "#e8f0f8", x + 2, 9, 4, 4);
    box(ctx, PAL.K, x + 2, 10, 1, 1); box(ctx, PAL.K, x + 4, 10, 1, 1);
    box(ctx, PAL.f, x + 1, 11, 2, 1);                                               // carrot, at him
    box(ctx, PAL.R, x + 1, 12, 6, 1); box(ctx, PAL.R, x + 5, 13, 1, 2);             // scarf
    box(ctx, PAL.K, x + 1, 8, 6, 1); box(ctx, PAL.K, x + 2, 6, 4, 2);               // hat
  }
}

// Up whenever he's out in the rain. The canopy keeps the drops off him:
// drawWeather skips whatever it covers.
function drawUmbrella(ctx, ox, oy) {
  box(ctx, "#8a929c", ox + 18, oy - 2, 1, 12); box(ctx, "#6b4a2f", ox + 18, oy + 10, 1, 2);
  box(ctx, "#c94f4f", ox + 5, oy - 5, 11, 1);
  box(ctx, "#c94f4f", ox + 1, oy - 4, 19, 1);
  box(ctx, "#a33b3b", ox - 2, oy - 3, 25, 1);
  for (let x = ox - 2; x < ox + 23; x += 6) box(ctx, "#a33b3b", x, oy - 2, 1, 1);
}

// A bobble hat for nippy days (≤ 5°C outside). It drops onto his head as he
// heads for the garden door and comes off once he's back inside.
function coldOut() {
  const w = getWeather();
  return Boolean(w && w.temp != null && w.temp <= 5);
}
const HAT_REACH = 26, HAT_MS = 320;   // how far short of the door it goes on · drop time
let hatOn = false, hatAt = 0;
function wantsHat() {
  if (!coldOut() || engine.level !== 0 || engine.climb) return false;
  const l = engine.xF, r = l + BREAD_W, doorL = HOME_W, doorR = officeX();
  if (r > doorL - 6 && l < doorR + 6) return true;            // outdoors, or in a doorway
  if (!engine.walking || engine.drag) return false;
  const to = engine.walkTarget;                               // off out?
  return r <= doorL ? to + BREAD_W > doorL + 6 && r > doorL - HAT_REACH
    : to < doorR - 6 && l < doorR + HAT_REACH;
}
// how many pixels above his head the hat is, or null when it's off
function hatOffset(now) {
  const want = wantsHat();
  if (want !== hatOn) { hatOn = want; hatAt = now; }
  const t = mqReduce.matches ? 1 : Math.min(1, (now - hatAt) / HAT_MS);
  if (hatOn) return Math.round(9 * (1 - t * t));
  return t < 1 ? Math.round(9 * t * t) : null;
}
// Cream pom, red knit crown with a fleck of pattern, ribbed cream turn-up. Columns line up
// with the body's; the top row sits at HAT_Y, just inside the top of the strip.
const HAT_Y = -5;
const HAT_PAL = { o: "#5e1f26", H: "#e2736b", R: "#c94f4f", d: "#9c3540", w: "#fffaf0", c: "#e8e2d6", s: "#cabfae" };
const HAT = [
  ".......wwwc.......",
  "......wwcwcs......",
  "......wcwccs......",
  "....ooocccsooo....",
  "...oHRRRRRRRRdo...",
  "..oHRcRRccRRcRdo..",
  "..oHRRRRRRRRRRdo..",
  ".owwcwwcwwcwwccso.",
  ".occsccsccsccssso.",
];
function drawBobbleHat(ctx, ox, oy) { drawGrid(ctx, HAT, HAT_PAL, ox, oy + HAT_Y); }

// The rack's LEDs are busy when he is: they race while tools are running.
function drawServerRack(ctx, x, now) {
  box(ctx, "#4a4f5a", x, 5, 10, 16);
  const busy = engine && engine.activeTools.size > 0;
  for (let r = 0; r < 5; r++) {
    box(ctx, PAL.K, x + 1, 6 + r * 3, 8, 2);
    const step = mqReduce.matches ? 0 : Math.floor(now / (busy ? 140 : 900));
    // a visit from him means one unit is playing up, until he's tapped it
    const bad = r === 2 && engine?.errand?.type === "rack" && engine.errand.phase !== "back" && !engine.errand.fixed;
    box(ctx, bad ? (Math.floor(now / 250) % 2 ? "#ff4d4d" : "#5a2020") : (step + r) % 3 ? PAL.s : "#2c4a34", x + 2, 6 + r * 3, bad ? 3 : 1, 1);
    if (bad) continue;
    box(ctx, (step * 2 + r) % 4 ? PAL.q : "#2c3f5a", x + 4, 6 + r * 3, 1, 1);
    box(ctx, "#3a3f47", x + 6, 7 + r * 3, 2, 1);
  }
}

function drawCabinet(ctx, x) {
  box(ctx, "#8a929c", x, 11, 8, 10);
  for (let i = 0; i < 3; i++) {
    box(ctx, "#6d757f", x + 1, 12 + i * 3, 6, 2);
    box(ctx, "#c9d2da", x + 3, 12 + i * 3, 2, 1);
  }
  const top = getDecorSelected().cabinet;
  if (top === "cabinet_duck") {                                      // for debugging
    box(ctx, PAL.y, x + 2, 9, 4, 2); box(ctx, PAL.y, x + 4, 7, 2, 2);
    box(ctx, PAL.f, x + 6, 8, 1, 1); box(ctx, PAL.K, x + 5, 7, 1, 1);
  } else if (top === "cabinet_bonsai") {
    box(ctx, "#a4553a", x + 2, 10, 4, 1);
    box(ctx, "#6b4527", x + 3, 8, 1, 2);
    box(ctx, PAL.G, x + 1, 7, 3, 1); box(ctx, PAL.G, x + 3, 6, 4, 1); box(ctx, PAL.D, x + 4, 7, 2, 1);
  }
}

function drawCorkboard(ctx, x) {
  box(ctx, "#6b4527", x, 3, 14, 3);
  box(ctx, "#b8893a", x + 1, 3, 12, 2);
  box(ctx, "#e8e2d6", x + 2, 3, 2, 2); box(ctx, PAL.q, x + 6, 3, 2, 1); box(ctx, "#f5a6d8", x + 10, 3, 2, 2);
}

function drawArcade(ctx, x, now) {
  box(ctx, "#533c73", x, 9, 9, 12);
  box(ctx, PAL.y, x + 1, 9, 7, 1);                                    // marquee
  box(ctx, PAL.K, x + 1, 11, 7, 5);
  const lively = engine && engine.arcadeUntil > now;
  const f = mqReduce.matches ? 0 : Math.floor(now / (lively ? 120 : 450));
  for (let i = 0; i < 3; i++) box(ctx, [PAL.s, PAL.R, PAL.q][i], x + 2 + ((f + i * 2) % 5), 11 + i, 1, 1);
  box(ctx, PAL.w, x + 2 + (f % 5), 15, 2, 1);                         // the player
  box(ctx, "#3a2a55", x, 17, 9, 1);
  box(ctx, PAL.R, x + 2, 16, 1, 1); box(ctx, PAL.y, x + 5, 16, 1, 1); box(ctx, PAL.s, x + 7, 16, 1, 1);
}

function drawCouch(ctx, x) {
  box(ctx, "#3f6b66", x + 1, 13, 16, 4);
  box(ctx, "#4f837d", x + 1, 13, 16, 1);
  box(ctx, "#355a56", x + 9, 14, 1, 3);
  box(ctx, "#4f837d", x + 2, 17, 14, 2);
  box(ctx, "#3f6b66", x, 15, 2, 5); box(ctx, "#3f6b66", x + 16, 15, 2, 5);
  box(ctx, "#355a56", x + 2, 19, 14, 1);
  box(ctx, "#472a12", x + 1, 20, 1, 1); box(ctx, "#472a12", x + 16, 20, 1, 1);
}

function drawVending(ctx, x) {
  box(ctx, "#a33b3b", x, 5, 10, 16);
  box(ctx, PAL.K, x + 1, 7, 6, 9);
  const cans = [PAL.y, PAL.s, PAL.q, PAL.f, PAL.v];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) box(ctx, cans[(r * 2 + c) % 5], x + 1 + c * 2, 8 + r * 3, 1, 2);
  box(ctx, PAL.w, x + 1, 5, 6, 1);
  box(ctx, "#3a3f47", x + 8, 9, 1, 3);
  box(ctx, PAL.K, x + 2, 18, 5, 1);
}

// Wall and floor pieces picked in the Decor tab (upstairs slots).
function drawBedroomDecor(ctx) {
  const sel = getDecorSelected();
  if (sel.bedfloor === "bedroom_runner") {
    for (let i = 0; i < 20; i++) box(ctx, i % 4 < 2 ? "#7a9cc4" : "#4a6e9c", NIGHTSTAND_X + 7 + i, 20, 1, 1);
  } else if (sel.bedfloor === "bedroom_sheepskin") {
    box(ctx, "#e8e2d6", NIGHTSTAND_X + 9, 20, 15, 1); box(ctx, "#fffaf0", NIGHTSTAND_X + 11, 19, 10, 1);
  }
  const x = BED_ART_X, y = 4;
  if (sel.bedwall === "bedroom_art") {
    box(ctx, "#6b4a2f", x, y, 10, 7);
    box(ctx, "#9cc2e0", x + 1, y + 1, 8, 5);
    box(ctx, "#5d8a3c", x + 1, y + 4, 8, 2);
    box(ctx, "#f5f0d8", x + 6, y + 2, 1, 1);
  } else if (sel.bedwall === "bedroom_rocket") {
    box(ctx, "#1c2340", x, y, 9, 8);
    box(ctx, PAL.w, x + 4, y + 1, 1, 1); box(ctx, "#c9d2da", x + 3, y + 2, 3, 3);
    box(ctx, PAL.R, x + 2, y + 4, 1, 2); box(ctx, PAL.R, x + 6, y + 4, 1, 2);
    box(ctx, PAL.f, x + 4, y + 5, 1, 2); box(ctx, PAL.w, x + 1, y + 2, 1, 1); box(ctx, PAL.w, x + 7, y + 1, 1, 1);
  }
  if (sel.bedlights === "bedroom_lights") {
    for (let lx = 20, i = 0; lx < HOME_W - 4; lx += 5, i++) box(ctx, i % 2 ? "#ffd166" : "#f5a6d8", lx, 3 + (i % 2), 1, 1);
  }
}

function drawOfficeWall(ctx) {
  const sel = getDecorSelected().officewall, x = arcadeX();
  if (sel === "office_neon") {                                       // a neon pi
    ctx.globalAlpha = 0.15; box(ctx, "#f5a6d8", x - 1, 2, 10, 7); ctx.globalAlpha = 1;
    box(ctx, "#ff7ac8", x + 1, 3, 7, 1);
    box(ctx, "#ff7ac8", x + 2, 4, 1, 4); box(ctx, "#ff7ac8", x + 5, 4, 1, 3); box(ctx, "#ff7ac8", x + 6, 7, 1, 1);
  } else if (sel === "office_map") {
    box(ctx, "#6b4527", x - 1, 3, 11, 5); box(ctx, "#37527a", x, 4, 9, 3);
    box(ctx, "#5d8a3c", x + 1, 4, 2, 2); box(ctx, "#5d8a3c", x + 4, 4, 3, 1); box(ctx, "#5d8a3c", x + 5, 5, 2, 1); box(ctx, "#5d8a3c", x + 7, 6, 1, 1);
  }
}

// Everything in the house, back to front. What's present is decided by the
// FURNITURE table in game.js (owned) and the Decor selections; where it stands
// by the position constants. He walks in front of all of it.
const owned = (id) => furnitureOwned(id);
function drawFurniture(ctx, now, brewing) {
  drawFloor(ctx);
  drawLoftStructure(ctx);                // roof, upper floor, posts, stairs
  drawDoor(ctx, HOME_W);                 // home ↔ garden
  drawDoor(ctx, officeX());              // garden ↔ office
  drawGarden(ctx, now);

  // living room
  drawWallWindow(ctx, HOME_WIN_X, 1);
  if (owned("stringlights")) drawStringLights(ctx, HOME_W, now);
  if (owned("rug")) drawRug(ctx);
  drawFishbowl(ctx, FISH_X, now);
  if (owned("plant")) drawPlant(ctx, PLANT_X);
  if (owned("tv")) drawTV(ctx, TV_X, now);
  if (owned("fireplace")) drawFireplace(ctx, FIRE_X, now);
  if (owned("bookshelf")) {
    drawBookshelf(ctx, SHELF_X);
    drawMemoryBoxes(ctx, sessionCtx.compactions);
  }

  // break room
  drawCoffeeMachine(ctx, now, brewing);
  if (!owned("vending")) { box(ctx, "#a33b3b", coffeeX() + 10, 13, 3, 3); box(ctx, PAL.y, coffeeX() + 10, 13, 3, 1); }   // biscuit tin
  if (owned("cooler")) drawWaterCooler(ctx, coolerX(), now);
  drawDeskFan(ctx, now);                 // telemetry furniture: GPU heat
  drawNetLight(ctx);                     // telemetry furniture: MCP health
  if (owned("whiteboard")) drawWhiteboard(ctx, now);   // doubles as the todo board (T39)
  (owned("cityview") ? drawCityWindow : drawWallWindow)(ctx, officeWinX(), 1);
  if (owned("couch")) drawCouch(ctx, couchX());
  if (owned("vending")) drawVending(ctx, vendingX());

  upstairs(ctx, () => {
    // bedroom
    drawWallWindow(ctx, BED_WIN_X, 3);
    drawBedroomDecor(ctx);
    drawTrophyShelf(ctx);                // opt-in trophy display
    if (owned("wallshelf")) drawWallShelf(ctx);
    drawBed(ctx);
    if (owned("nightstand")) drawNightstand(ctx, NIGHTSTAND_X);
    if (owned("telescope")) drawTelescope(ctx, SCOPE_X);
    if (owned("wardrobe")) drawWardrobe(ctx, WARDROBE_X);
    if (owned("recordplayer")) drawRecordPlayer(ctx, RECORD_X, now);
    if (owned("beanbag")) drawBeanbag(ctx, BEANBAG_X);
    // office
    (owned("cityview") ? drawCityWindow : drawWallWindow)(ctx, deskWinX(), 3);
    drawOfficeWall(ctx);
    if (owned("rack")) drawServerRack(ctx, rackX(), now);
    if (owned("corkboard")) drawCorkboard(ctx, cabinetX() - 3);
    if (owned("cabinet")) drawCabinet(ctx, cabinetX());
    if (owned("arcade")) drawArcade(ctx, arcadeX(), now);
    if (owned("sidescreen")) drawSideScreen(ctx);
    drawChairBack(ctx);
    if (owned("lamp")) drawLamp(ctx);
    if (owned("monitor2")) drawSecondMonitor(ctx);
  });
}

// tool name → what the screen shows. Covers pi's built-ins (bash, edit, find,
// grep, ls, read, write, powershell) and buckets MCP/other tools sensibly.
function toolKind(name) {
  const n = String(name || "").toLowerCase();
  if (/bash|shell|powershell|exec|terminal|command/.test(n)) return "bash";
  if (/edit|patch|diff|mutation/.test(n)) return "edit";
  if (/write|create|save/.test(n)) return "write";
  if (/read|open|cat|view/.test(n)) return "read";
  if (/grep|find|search|(^|__)ls($|__)|glob|list|where/.test(n)) return "search";
  if (/web|fetch|crawl|scrape|browse|http|url/.test(n)) return "web";
  return "code";
}

// globe outline for the web mode (a ring of radius ~2 round the centre pixel)
const GLOBE_RING = [[0,-2],[1,-2],[-1,-2],[2,-1],[-2,-1],[2,0],[-2,0],[2,1],[-2,1],[1,2],[-1,2],[0,2]];
// where the crust glint can sparkle (absolute canvas coords, up on the dome)
const GLINT_SPOTS = [[9,3],[12,4],[8,4],[11,5],[14,5]];

// ---------- room layout (T27) ----------
// Fixed-size rooms with a variable garden between them: wide bands show the
// whole diorama (the garden stretches to fill); narrow bands keep the rooms
// at full size and the camera pans as he walks between them. The old
// office-only collapse for narrow bands is gone — phones get the full room.
const SCALE = 4;               // css px per art px
const CANVAS_W = 40, CANVAS_H = 22;  // T16: 4px of jump headroom above the dome
// The diorama proper is 22 art px tall; Expanded mode shows a second storey
// above it (loft floors + stairs) plus sky — the rooms keep their coordinates
// and are bottom-anchored, so Compact still shows exactly the old strip.
const ROOM_H = CANVAS_H;
let VIEW_H = CANVAS_H;         // current canvas height in art px (mode-driven)
// World rows: 0..21 is the ground floor, -28..-7 the upper one. Expanded shows
// both; the compact strip is one floor tall and its camera (CAM_Y) rides the
// stairs with him.
const isExpanded = () => VIEW_H > ROOM_H;
let CAM_Y = 0;                 // compact only: 0 = ground floor, -LOFT_RISE = upstairs
const viewOffset = () => (isExpanded() ? VIEW_H - ROOM_H : -Math.round(CAM_Y));
const EXPANDED_VIEW_H = 58;    // 232 css px @ SCALE 4 — body.pet-expanded #pet-canvas must match

// ---- the upper floor: a second usable storey over each room ----
// Slab top sits LOFT_RISE above the main floor line; a spiral staircase at each
// OUTER edge (left of home, right of office) connects the floors, so the two
// upper floors never crowd the garden doors.
const LOFT_RISE = 28;                   // feet on the slab top: 21 → −7
const LOFT_SLAB_Y = -7;                 // BREAD_Y (6) - LOFT_RISE + BREAD_H - 1
const ROOF_Y = LOFT_SLAB_Y - 20;        // two rows of roof; open sky above it
// everything upstairs is drawn in ordinary room coordinates, one storey up
function upstairs(ctx, draw) { ctx.save(); ctx.translate(0, -LOFT_RISE); draw(); ctx.restore(); }
// A spiral staircase stands at each outer end of the house. He walks to its
// centre, winds round the pole STAIR_TURNS times, and steps off at the top.
const STAIR_R = 11, STAIR_TURNS = 2, STAIR_SWING = 4;   // tread radius · turns · how far he swings out
const homePoleX = () => 13;
const officePoleX = () => officeX() + OFFICE_W - 14;
const homeSide = (x) => x < HOME_W + OUT_W / 2;
const stairFor = (x) => (homeSide(x) ? homePoleX() : officePoleX()) - BREAD_W / 2;   // where he stands to climb (his left edge)
const loftLeft = () => homePoleX() + STAIR_R + 1;       // the upper floor starts where the stairwell ends
const loftRight = () => officePoleX() - STAIR_R - 1;
// where he may stand upstairs: on the slab, never overhanging the garden
const loftRange = (x) => (homeSide(x)
  ? [loftLeft(), HOME_W - BREAD_W - 2]
  : [officeX() + 3, loftRight() - BREAD_W + 1]);
// how far round the spiral a given height is; cos > 0 is the near side
const stairAngle = (yOff) => (-yOff / LOFT_RISE) * STAIR_TURNS * 2 * Math.PI;
const BREAD_X = 2, BREAD_Y = 6;      // feet on the baseline (6+16=22)
const MONITOR_Y = 9;                 // station: feet on the same baseline
const HOME_W = 120;                   // home room width (fixed) — widened for the loft era
const OFFICE_W = 120;                 // office room width (fixed) — same as home
const OUT_MIN = 88;                  // the garden never shrinks below this (Rob: same as the rooms)
let ART_W = CANVAS_W;                // view width in art px (tracks the stage)
let OUT_W = OUT_MIN;                 // garden width — variable on wide bands
let ROOM_W = HOME_W + OUT_MIN + OFFICE_W;  // total diorama width
let CAM_X = 0;                       // camera offset when the view < the room

// ---- furniture anchors (room-space x) ----
// Named so the renderer, the behaviour engine and the regression suite all
// read the same numbers. The outer edges of each room stay clear for the
// stair flights; everything else shifted inwards when the rooms widened.
// ---- where everything stands (left edges) ----
// Home, ground floor: the living room, between the stairs and the garden door.
const FISH_X = 26, PLANT_X = 43, TV_X = 54, RUG_X = 66, FIRE_X = 84, SHELF_X = 99;
const HOME_WIN_X = 66;
// Home, upstairs: the bedroom.
const BED_X = 27, TROPHY_X = 32, NIGHTSTAND_X = 48, BED_WIN_X = 57, SCOPE_X = 58;
const WARDROBE_X = 73, RECORD_X = 89, WALL_SHELF_X = 90, BED_ART_X = 103, BEANBAG_X = 103;
const officeX = () => HOME_W + OUT_W;   // office left edge (garden width-dependent)
// The desk station sits in from the office's right wall: the last ~18px are
// the stair flight up to the office loft.
const stationX = () => officeX() + OFFICE_W - MONITOR_W - 27;
const homeRange = () => [3, HOME_W - 8];
const officeRange = () => [officeX() + 2, officeX() + OFFICE_W - BREAD_W - 2];
const zoneRange = () => (engine && engine.zone === "office" ? officeRange() : homeRange());

// default furniture anchors (T19): the bed sits at the far left of the home
// room with the fishbowl beside it; the office chair parks in front of the
// monitor
// Office, ground floor: the break room.
const fanX = () => officeX() + 10;
const coffeeX = () => officeX() + 20;
const coffeeStandX = () => coffeeX() + 10;
const coolerX = () => officeX() + 38;
const netX = () => officeX() + 37;
const boardX = () => officeX() + 49;
const officeWinX = () => officeX() + 64;
const couchX = () => officeX() + 62;
const vendingX = () => officeX() + 83;
// Office, upstairs: the desk set hangs off stationX, the rest fills the far end.
const rackX = () => officeX() + 4;
const cabinetX = () => officeX() + 18;
const deskWinX = () => officeX() + 31;
const arcadeX = () => officeX() + 46;
const chairX = () => stationX() - 13;
const sitX = () => chairX() + 3;

// ---------- outings: things he does with the furniture and the garden ----------
// One entry per outing; the idle routine, the renderer, the World tab and the
// studio's buttons all read this table. He walks to `at` ([x, floor]), then
// for `ms` holds the pose while `step` runs every tick:
//   need  — furniture that must be unlocked    when — is it on offer right now?
//   dir   — which way he faces                 face — expression while at it
//   dy    — how far he sinks into the seat     front — drawn over him
// `weather` tells the studio which sky to hang for it.
const beat = (a, now, ms) => { if (now < (a.beatAt || 0)) return false; a.beatAt = now + ms; return true; };
const wetOut = () => ["rain", "snow"].includes(weatherKind(getWeather()));
const spray = (e, n, x, y, cols, up = 0.7) => {
  if (mqReduce.matches) return;
  for (let i = 0; i < n; i++) e.crumbs.push({
    x: x + (Math.random() - 0.5) * 8, y, vx: (Math.random() - 0.5) * 1.4,
    vy: -up - Math.random() * up, life: 12 + Math.floor(Math.random() * 6), col: pick(cols),
  });
};
const gardenAt = (f) => [HOME_W + f(gardenLayout(OUT_W, 0)), 0];
const snowmanX = () => gardenAt((L) => L.pondX + L.pondW + 8)[0];
export const OUTINGS = {
  stargaze: { icon: "🔭", label: "telescope", doing: "stargazing", need: "telescope", weight: 10,
    when: () => !wetOut() && ["evening", "night"].includes(timeBand()),
    at: () => [SCOPE_X - BREAD_W + 1, 1], dir: 1, face: "focused", ms: [9000, 14000],
    say: ["…huh. stars.", "still there. good.", "that one's a plane."], journal: "Spent a while at the telescope." },
  arcade: { icon: "🕹", label: "arcade", doing: "on the arcade", need: "arcade", weight: 9,
    at: () => [arcadeX() - BREAD_W + 1, 1], dir: 1, face: "focused", ms: [9000, 15000],
    say: ["one more go.", "insert coin.", "that was lag."], journal: "Defended a high score on the arcade.",
    step(e, a, now) { e.arcadeUntil = now + 300; if (beat(a, now, 2600)) e.hopSmall(); } },
  // the desk PC, always there (no furniture gate): a game runs on the monitor
  // while he's at it — see the "game" mode in drawMonitorScreen
  deskgame: { icon: "🎮", label: "office games", doing: "playing games on the office PC", room: "office", weight: 9,
    at: () => [sitX(), 1], dir: 1, face: "focused", dy: 2, ms: [9000, 15000],
    say: ["beat my score. try it.", "the machine owes me one.", "hmph. lag.", "rounds are rounds.", "…who coded this?"],
    journal: "Played games on the office computer.",
    step(e, a, now) { if (beat(a, now, 2600)) e.hopSmall(); } },   // button-mashing excitement
  records: { icon: "🎵", label: "records", doing: "listening to records", need: "recordplayer", weight: 9,
    at: () => [RECORD_X - BREAD_W, 1], dir: 1, face: "content", ms: [10000, 15000],
    say: ["this is the good bit.", "…tune.", "proper vinyl."], journal: "Put a record on.",
    step(e, a, now) { e.recordUntil = now + 15000; } },         // it plays on after he wanders off
  beanbag: { icon: "🫘", label: "beanbag", doing: "dozing on the beanbag", need: "beanbag", weight: 8,
    at: () => [BEANBAG_X - 4, 1], dir: 1, face: "sleep", dy: 2, ms: [12000, 18000],
    say: ["just resting my eyes.", "five minutes."], front: (ctx) => upstairs(ctx, () => drawBeanbagFront(ctx, BEANBAG_X)) },
  couch: { icon: "🛋", label: "couch", doing: "on the couch", need: "couch", weight: 9,
    at: () => [couchX(), 0], dir: 1, face: "content", dy: -2, ms: [10000, 16000],
    say: ["ahh.", "break. official one.", "comfy. whatever."], front: (ctx) => drawCouchFront(ctx, couchX()) },
  vending: { icon: "🥤", label: "vending machine", doing: "getting a drink", need: "vending", weight: 8,
    at: () => [vendingX() - BREAD_W, 0], dir: 1, ms: [7000, 9000], say: ["B4. always B4.", "exact change only. typical."],
    step(e, a, now) {
      if (!a.can && now - a.t0 > 1600) { a.can = true; spray(e, 3, vendingX() + 4, 18, [PAL.w]); e.hopSmall(); }
    },
    front(ctx, now, a, ox, oy) {                                // the can he bought
      if (!a.can) return;
      box(ctx, PAL.s, ox - 2, oy + 9, 2, 3); box(ctx, PAL.w, ox - 2, oy + 9, 2, 1);
    } },
  birds: { icon: "🐦", label: "feed the birds", doing: "feeding the birds", weight: 10,
    when: () => !wetOut() && timeBand() !== "night",
    at: () => gardenAt((L) => L.trees[0] + 11), dir: 1, face: "content", ms: [12000, 15000],
    say: ["it's bread. don't think about it.", "one each.", "oi. share."], journal: "Fed the birds in the garden.",
    step(e, a, now) {
      if (now < a.until - 4000 && beat(a, now, 1900) && !mqReduce.matches)
        for (let i = 0; i < 3; i++) e.crumbs.push({ x: e.xF + 17, y: 14, vx: 0.5 + Math.random() * 1.1, vy: -0.6, life: 16, col: PAL.p });
    },
    front(ctx, now, a, ox) {                                    // they drop in one by one, peck, and leave together
      for (let i = 0; i < 3; i++) {
        const t = mqReduce.matches ? 1 : Math.min((now - a.t0 - 1200 - i * 900) / 900, (a.until - now - i * 150) / 900, 1);
        if (t <= 0) continue;
        const peck = t === 1 && !mqReduce.matches && Math.floor(now / 260 + i * 1.7) % 4 === 0;
        drawBird(ctx, ox + 21 + i * 7 + Math.round((1 - t) * 14), 19 - Math.round((1 - t) * 20), -1, peck, ["#3a3f47", "#6b4a2f", "#4a5f7a"][i]);
      }
    } },
  pond: { icon: "🪨", label: "by the pond", doing: "skimming stones", need: "pond", weight: 9, when: () => !wetOut(),
    at: () => gardenAt((L) => L.pondX - BREAD_W + 1), dir: 1, ms: [10000, 14000], say: ["plop.", "three skips. ask anyone.", "peaceful. ish."],
    step(e, a, now) {
      if (now - a.t0 < 800 || !beat(a, now, 2600)) return;
      a.stoneAt = now;
      if (!mqReduce.matches) e.crumbs.push({ x: e.xF + 17, y: 14, vx: 1, vy: -1.2, life: 9, col: PAL.w });
    },
    front(ctx, now, a, ox) {                                    // rings spreading where it went in
      const t = (now - (a.stoneAt || -1e9) - 800) / 1200;
      if (t < 0 || t > 1) return;
      const r = 1 + Math.round(t * 4), x = ox + 26;
      box(ctx, "#cfe9ff", x - r, 20, 2, 1); box(ctx, "#cfe9ff", x + r - 1, 20, 2, 1);
    } },
  puddles: { icon: "☔", label: "puddles", doing: "splashing about", weather: "rain", weight: 14,
    when: () => weatherKind(getWeather()) === "rain",
    at: () => [HOME_W + Math.round(OUT_W * 0.45) - 8, 0], dir: 1, face: "content", ms: [8000, 12000],
    say: ["…don't tell anyone.", "splash. hmph.", "soggy. worth it."], journal: "Went splashing in the rain.",
    step(e, a, now) {
      if (a.up && !e.airborne) { a.up = false; spray(e, 8, e.xF + 9, 19, ["#9ecbff", PAL.w, PAL.q], 0.9); }
      if (!a.up && !mqReduce.matches && beat(a, now, 1400)) { a.up = e.airborne = true; e.jumpV = 2; }
    } },
  snowman: { icon: "⛄", label: "snowman", doing: "building a snowman", weather: "snow", first: true,   // snow is rare: drop everything
    when: () => weatherKind(getWeather()) === "snow" && !(engine.snowman >= 3),
    at: () => [snowmanX() - BREAD_W + 1, 0], dir: 1, face: "focused", ms: [12500, 12500],
    say: ["needs more snow.", "he looks smug. good.", "don't melt."], journal: "Built a snowman.",
    step(e, a, now) {                                           // 1 base · 2 body · 3 head, hat and scarf
      if (a.t0 === now && e.snowman >= 3) e.snowman = 0;
      if (now - a.t0 > 2500 && e.snowman < 3 && beat(a, now, 3000)) {
        e.snowman++; e.hopSmall();
        spray(e, 6, snowmanX() + 4, 21 - e.snowman * 4, [PAL.w, "#d5e2ee"]);
      }
    } },
};

// ---------- errands: trips away from the desk in the middle of a run ----------
// Same shape as an outing (at, dir, ms, step, front), except that he always goes
// back to the desk after; step and front also run on the way back, so he can
// carry something. `treat` earns a content face when he sits down again.
const inHand = (ox) => ox + (engine.dir > 0 ? 18 : -3);
function drawCup(ctx, ox, oy) {
  const x = ox + (engine.dir > 0 ? 18 : -2);
  box(ctx, "#6b4a2f", x, oy + 9, 2, 1);    // coffee
  box(ctx, "#e8e2d6", x, oy + 10, 2, 2);
}
export const ERRANDS = {
  coffee: { icon: "☕", label: "coffee run", doing: "on a coffee run", weight: 10, treat: true,
    at: () => [coffeeStandX(), 0], dir: -1, ms: [2400, 3800], journal: "Made coffee during a long working session.",
    front(ctx, now, a, ox, oy) { if (a.phase === "back") drawCup(ctx, ox, oy); } },
  // from the vending machine, or the biscuit tin by the coffee until there is one
  snack: { icon: "🍫", label: "get a snack", doing: "getting a snack", weight: 10, treat: true,
    at: () => (owned("vending") ? [vendingX() - BREAD_W, 0] : [coffeeStandX(), 0]),
    get dir() { return owned("vending") ? 1 : -1; }, ms: [3400, 4600], journal: "Got a snack during a long working session.",
    step(e, a, now) {
      if (a.phase === "doing" && !a.got && now - a.t0 > 1500) { a.got = true; e.hopSmall(); }
      if (a.phase === "back" && (a.bites || 0) < 3 && beat(a, now, 1500)) {     // eats it on the way
        a.bites = (a.bites || 0) + 1;
        spray(e, 2, e.xF + 9, 14 + e.yOff, ["#8a5a33", PAL.p], 0.4);
      }
    },
    front(ctx, now, a, ox, oy) {
      const left = 4 - (a.bites || 0);
      if (!a.got || left < 2) return;
      box(ctx, "#6b3f22", inHand(ox), oy + 12 - left, 3, left);
      box(ctx, PAL.r, inHand(ox), oy + 11, 3, 2);                                // wrapper
    } },
  // one unit is blinking red; a firm tap sorts it
  rack: { icon: "🖥", label: "check the servers", doing: "checking the servers", need: "rack", weight: 10,
    at: () => [rackX() + 11, 1], dir: -1, ms: [6000, 7500], journal: "Percussive maintenance on the server rack.",
    step(e, a, now) {
      if (a.phase !== "doing" || a.fixed || now - a.t0 < 1800 || !beat(a, now, 1300)) return;
      a.taps = (a.taps || 0) + 1; e.hopSmall();
      a.fixed = a.taps >= 2;
      spray(e, a.fixed ? 5 : 2, rackX() + 10, 12 - LOFT_RISE, a.fixed ? [PAL.s, PAL.w] : [PAL.y], 0.4);
    } },
  file: { icon: "🗂", label: "find a file", doing: "looking for a file", need: "cabinet", weight: 7,
    at: () => [cabinetX() + 9, 1], dir: -1, ms: [5000, 6500], journal: "Dug out an old file. It was the wrong one.",
    step(e, a, now) { if (a.phase === "doing" && now < a.until - 1200 && beat(a, now, 900)) spray(e, 2, cabinetX() + 8, 11 - LOFT_RISE, [PAL.w, "#e8e2d6"], 0.6); },
    front(ctx, now, a, ox, oy) {
      if (a.phase === "doing") {                                                 // working down the drawers
        const y = 12 + Math.min(2, Math.floor((now - a.t0) / 1700)) * 3 - LOFT_RISE;
        box(ctx, "#c9d2da", cabinetX() + 6, y, 4, 2); box(ctx, "#6d757f", cabinetX() + 9, y, 1, 2);
      }
      if (a.phase === "back" || now > a.until - 1200) {
        box(ctx, "#e8c872", inHand(ox) - 1, oy + 8, 5, 5); box(ctx, PAL.w, inHand(ox), oy + 7, 3, 1);
      }
    } },
};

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

// flop pose (T21): the top two rows simply don't draw — a flat-topped slice
// sitting on the floor, face and all below
function drawGridSquash(ctx, grid, pal, ox, oy) {
  for (let y = 2; y < grid.length; y++) {
    const row = grid[y];
    for (let x = 0; x < row.length; x++) {
      const col = pal[row[x]];
      if (col) { ctx.fillStyle = col; ctx.fillRect(ox + x, oy + y, 1, 1); }
    }
  }
}

// face stamping with a gaze shift: the top three rows (brows + eyes) move by
// gx pixels so he can glance at the monitor or scan a document; the mouth
// (lower rows) stays put
function drawFaceGrid(ctx, grid, pal, ox, oy, gx, gy = 0) {
  for (let y = 0; y < grid.length; y++) {
    const row = grid[y];
    const shift = y <= 2 ? gx : 0;
    for (let x = 0; x < row.length; x++) {
      const col = pal[row[x]];
      if (col) { ctx.fillStyle = col; ctx.fillRect(ox + x + shift, oy + y + (y <= 2 ? gy : 0), 1, 1); }
    }
  }
}

// ---------- engine ----------
// Sleep cycle (T35c): a first nap after 90 idle seconds, naps capped at
// 55-110s, and a 75s cooldown after waking before he'll doze off again — so
// a long idle stretch cycles activities and naps instead of napping forever.
const SLEEP_AFTER_MS = 90_000;
const NAP_MIN_MS = 55_000;
const NAP_MAX_MS = 110_000;
const NAP_COOLDOWN_MS = 75_000;
const DEEP_FROWN_MS = 9_000;   // frown deepens after a tool runs this long
const BLINK_EVERY_MS = [2600, 5200]; // random blink cadence range

// Respect the OS "reduce motion" preference: the global CSS rule can't reach
// canvas animations, so the garnish (screen scroll, floating z's, crumb
// physics, cursor blink) is gated on this. State changes (face/scene) still run.
const mqReduce = matchMedia("(prefers-reduced-motion: reduce)");

// Personalities: the persistent disposition layer — baseline face, fidget
// cadence, garnish preferences and grumble pools. Chosen in settings ▸
// Appearance; stored per browser like the companion toggle and the sprite.
// The body (generated or drawn in the editor) stays orthogonal.
export const PERSONALITIES = {
  grumpy: {
    label: "Grumpy", baseFace: "grumpy", blink: BLINK_EVERY_MS, dart: [8000, 15000],
    zZRate: 12, glints: true, settle: "sparkles",
    grumbles: { idle: GRUMBLE_IDLE, smug: GRUMBLE_SMUG, happy: GRUMBLE_HAPPY, poke: GRUMBLE_POKE },
  },
  cheery: {
    label: "Cheery", baseFace: "cheery", blink: [2200, 4600], dart: [5000, 9000],
    zZRate: 12, glints: true, settle: "hop", wink: true, blush: true,
    grumbles: {
      idle: ["hi!", "nice day.", "♪", "hm? yes?", "good."],
      smug: ["ta-da.", "see?", "naturally."],
      happy: ["yay!", "done!", "nice!", "o/"],
      poke: ["eep!", "oh!", "heya!", "careful!"],
    },
  },
  sleepy: {
    label: "Sleepy", baseFace: "sleepy", blink: [4000, 8000], dart: [12000, 20000],
    zZRate: 6, glints: false, settle: "sparkles", yawn: true,
    grumbles: {
      idle: ["zZ", "*yawn*", "mm…", "five more minutes."],
      smug: ["*yawn* knew it.", "hm?"],
      happy: ["*stretches*", "oh. done.", "nice…"],
      poke: ["mmn?", "huh?", "*groggy*"],
    },
  },
  hyper: {
    label: "Hyper", baseFace: "hyper", blink: [1600, 3200], dart: [1800, 4200],
    zZRate: 24, glints: true, settle: "sparkles",
    grumbles: {
      idle: ["ooh!", "again!", "what what?", "look!"],
      smug: ["see?!", "told you!", "zoom."],
      happy: ["yes!!", "done done!", "again!", "w00t"],
      poke: ["whoa!", "hey!", "careful!!"],
    },
  },
};

export const PERSONALITY_KEY = "piweb-bread-personality";
export function getPersonality() {
  try {
    const id = localStorage.getItem(PERSONALITY_KEY);
    return PERSONALITIES[id] ? id : "grumpy";
  } catch { return "grumpy"; }
}
export function setPersonality(id) {
  if (!PERSONALITIES[id]) return;
  try { localStorage.setItem(PERSONALITY_KEY, id); } catch { /* full/blocked */ }
  gamePersonalitySwitch();
  if (engine) { engine.personality = PERSONALITIES[id]; engine.applyPersonality(); }
}

// T34: how long the compaction sweep may hold waiting for compaction_end if
// the event never arrives (SSE drop, reconnect, …). Generous on purpose.
const COMPACT_HOLD_MS = 8 * 60 * 1000;

// Level-up pop-in (T35b): set when a level lands; the tick spends it on dust
// at the new furniture's anchors + a sparkle shower while he jumps.
let levelPop = null; // { lvl, until, fired }

// Where the pieces a level unlocks stand — for the pop-in dust.
function levelPopAnchors(lvl) {
  const L = gardenLayout(OUT_W);
  const gx = HOME_W;
  const at = {   // id → [x, upstairs?]
    rug: [RUG_X], lamp: [stationX() - 22, 1], patch: [gx + L.patchX], nightstand: [NIGHTSTAND_X - 5, 1],
    plant: [PLANT_X - 5], monitor2: [stationX(), 1], flowers: [gx + L.pondX + L.pondW], cabinet: [cabinetX() - 4, 1],
    bookshelf: [SHELF_X - 4], whiteboard: [boardX() - 2], bench: [gx + L.benchX - 3], wallshelf: [WALL_SHELF_X - 4, 1],
    birdhouse: [gx + (L.trees[0] + L.trees[1]) / 2], wardrobe: [WARDROBE_X - 2, 1], rack: [rackX() - 3, 1],
    tv: [TV_X - 4], cooler: [coolerX() - 6], lamppost: [gx + L.lampX - 7],
    pond: [gx + L.pondX + L.pondW / 2 - 8], telescope: [SCOPE_X - 4, 1], couch: [couchX()], corkboard: [cabinetX() - 4, 1],
    fireplace: [FIRE_X - 4], cityview: [officeWinX() - 2], recordplayer: [RECORD_X - 4, 1], vending: [vendingX() - 4],
    stringlights: [HOME_W / 2 - 8], sidescreen: [stationX() - 16, 1], beanbag: [BEANBAG_X - 3, 1], arcade: [arcadeX() - 4, 1],
  };
  return FURNITURE.filter((f) => f.level === lvl && (!f.minGarden || OUT_W >= f.minGarden) && at[f.id])
    .map((f) => ({ x: Math.max(2, Math.min(ROOM_W - 16, Math.round(at[f.id][0]))), y: at[f.id][1] ? -LOFT_RISE : 0 }));
}

// ---------- session awareness (T35) ----------
// The diorama reads the *session*, not just the runtime: how full the context
// window is physically messes up the rooms (clutter), how long the session has
// run earns desk comfort (mug → lamp glow → crew photo → windowsill plant),
// and the live todo list lands on the office whiteboard. Everything is derived
// from data the client already has (/api/stats via setSessionStats, the todo
// tool results via pushTodos) — so it survives refreshes and is per-session
// correct. He himself carries straight on across a switch (petSync).
const sessionCtx = {
  sessionId: null,
  ctxPct: 0,          // context window usage, % — clutter stages off this
  turns: 0,           // assistant turns in the session — comfort tiers off this
  compactions: 0,     // compactions this session — memory shelves off this
  todos: null,        // live todo list for the whiteboard ([{text, done}])
};

const clutterStage = () =>
  (sessionCtx.ctxPct >= 85 ? 3 : sessionCtx.ctxPct >= 70 ? 2 : sessionCtx.ctxPct >= 50 ? 1 : 0);
const SIGHS = ["*huff*", "stuffed.", "so much…", "need… a compact."];

// Called from stats.js renderStats with the /api/stats payload.
export function setSessionStats(st) {
  if (!st) return;
  if (st.contextUsage?.percent != null) sessionCtx.ctxPct = st.contextUsage.percent;
  if (st.turns != null) sessionCtx.turns = st.turns;
  if (st.compactions != null) sessionCtx.compactions = st.compactions;
  sessionCtx.sessionId = st.sessionId ?? null;
  gameSessionCheck(sessionCtx); // session-scoped achievements (T35b)
}

// Called from todos.js — the whiteboard mirrors the live list.
export function pushTodos(todos) {
  sessionCtx.todos = Array.isArray(todos) && todos.length ? todos.slice(0, 12) : null;
}

// Current companion scene (for the sidebar status glyph).
export function currentScene() {
  return engine ? engine.computeScene(Date.now()) : null;
}

// Activity summary for the management panel's World tab: scene, idle act,
// room (home / garden / office) and run state — read-only.
export function companionActivity() {
  if (!engine) return null;
  const now = Date.now();
  const x = Math.round(engine.xF);
  const up = engine.level === 1;
  const room = x < HOME_W ? (up ? "bedroom" : "living room") : x < officeX() ? "garden" : up ? "office" : "break room";
  return {
    scene: engine.computeScene(now),
    act: engine.errand?.type || engine.act?.type || null,
    doing: (engine.errand && ERRANDS[engine.errand.type].doing) || (engine.act?.outing && OUTINGS[engine.act.type].doing) || null,
    room,
    running: engine.agentRunning,
  };
}

// Fork beat: he picks a box up and carries it out through the nearest door.
export function petFork() {
  if (!engine || !companionActive()) return;
  const e = engine;
  const now = Date.now();
  if (e.agentRunning || e.drag || e.act) return;
  const doors = [HOME_W, officeX()];
  const doorX = Math.abs(e.xF - doors[0]) <= Math.abs(e.xF - doors[1]) ? doors[0] : doors[1];
  e.act = { type: "carryBox", until: now + 9000 };
  e.beginWalk(doorX + (e.xF < doorX ? 8 : -8));
}

// Retry beat: the resend startled him — he drops his crumbs and blinks.
export function petRetry() {
  if (!engine || !companionActive()) return;
  engine.react("surprised", 1500, "oops.");
  if (!mqReduce.matches) {
    for (let i = 0; i < 6; i++) {
      engine.crumbs.push({
        x: engine.xF + 6 + Math.random() * 6, y: BREAD_Y + 10,
        vx: (Math.random() - 0.5) * 1.6, vy: -1 - Math.random(),
        life: 22, col: Math.random() < 0.5 ? PAL.b : PAL.p,
      });
    }
  }
}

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
    // zones (T18): home (left) / office (right). He works at the office desk
    // while a run is up and drifts home a beat after it settles.
    this.zone = "home";
    this.homeReturnAt = 0;        // timestamp to head home after a settle beat
    this.sitting = false;         // at the office chair while working (T19)
    this.inBed = false;           // tucked into the home bed while asleep (T19)
    this.errorUntil = 0;    // red X on the monitor until this timestamp
    this.sparkles = [];     // sparks that rise when a run settles
    this.nextGlintAt = Date.now() + 4000;
    this.glintUntil = 0;
    this.glintPos = null;
    this.nextLookAt = Date.now() + 6000;
    this.lookUntil = 0;
    this.lookDx = 0;        // idle eye dart (-1 / 0 / 1)
    this.personality = PERSONALITIES[getPersonality()];
    this.winkUntil = 0; this.nextWinkAt = Date.now() + 5000;
    this.yawnUntil = 0; this.nextYawnAt = Date.now() + 9000;
    this.hopT0 = 0; this.hopUntil = 0;
    // stage movement (T16b): x in art px, stroll AI, jump physics, drag state
    this.xF = 8; this.dir = 1; this.walking = false; this.walkTarget = 8;
    this.nextWanderAt = Date.now() + 2500;
    // the loft (expanded mode): level 0 = main floor, 1 = loft; yOff rides
    // the bread up and down the stairs. goTo() is the only thing that plans a
    // route: loftTrip = { legs, until, bed } holds what's left of it, climb the
    // flight he is on right now
    this.level = 0; this.yOff = 0; this.climb = null; this.loftTrip = null;
    this.napStartedAt = 0;        // when the current nap began (T35c)
    this.napLen = 0;              // how long this nap will run (T35c)
    this.lastWakeAt = 0;          // last time he came out of a nap (T35c cooldown)
    this.jumpY = 0; this.jumpV = 0; this.airborne = false; this.landUntil = 0;
    this.nextHopAt = 0;
    this.drag = null;             // { grabX, grabY } while the pointer holds him
    this.act = null;              // idle act (T21): { type, until }
    this.listenUntil = 0;         // you're typing: he stops and looks down at the composer
    this.mailAt = 0;              // carrying the message you just sent
    this.outcome = null;          // how the last run went: done / stopped / failed
    this.snowman = 0;             // how much of the garden's snowman is built (0–3)
    this.sawSnow = false;         // it was already snowing last tick
    this.recordUntil = 0;         // the record player is spinning until this
    this.notedAt = {};            // last journal line per outing
    this.snack = null;            // { x } crumb waiting to be snacked (T21)
    this.hurry = false;           // sprinting to the desk (T22)
    this.hurryUntil = 0;
    this.runStartedAt = 0;        // when the current run began (T23)
    this.errand = null;           // { type, phase, until } a trip mid-run (ERRANDS)
    this.nextErrandAt = 0; this.lastErrand = null; this.errandsDone = 0;
    this.nextLookUpAt = 0; this.lookUpUntil = 0;   // glancing up between steps (T23)
    this.nextActAt = Date.now() + 15000;
    this.nextFidgetAt = Date.now() + 9000;
    this.timer = null;
    this.onRender = null;
    this.onBubble = null;
  }

  start() { this.stop(); this.timer = setInterval(() => this.tick(), 90); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  wake() { this.lastActivityAt = Date.now(); this.napStartedAt = 0; this.lastWakeAt = Date.now(); }

  // re-roll the cadence timers after a personality change (or at boot)
  applyPersonality() {
    const p = this.personality;
    const now = Date.now();
    this.nextBlinkAt = now + rand(p.blink);
    this.nextLookAt = now + rand(p.dart);
    this.nextWinkAt = now + 4000 + Math.random() * 3500;
    this.nextYawnAt = now + 9000 + Math.random() * 6000;
    this.nextFidgetAt = now + 4000 + Math.random() * 6000;
  }

  tick() {
    if (app.viewerMode) return;
    const now = Date.now();
    this.frame = (this.frame || 0) + 1;

    // ambient world life (env.js): rare scheduled events + the first-snow
    // note. Cheap; runs on the one existing tick — no second timer.
    const startedEvent = tickEvents(now, { weather: getWeather(), band: timeBand() });
    if (startedEvent === "bird") addJournal("event", "A visitor stopped by the garden.");
    else if (startedEvent === "shootingStar") addJournal("event", "A shooting star crossed the night sky.");
    if (weatherKind(getWeather()) === "snow" && noteSnow(season())) {
      addJournal("weather", "First snowfall of the season.");
    }

    // expire timed reactions
    if (this.override && now >= this.override.until) this.override = null;
    if (this.hurry && now >= this.hurryUntil) this.hurry = false;
    // loft trip timeout: never leave him stranded mid-flight
    if (this.loftTrip && now > this.loftTrip.until) {
      this.loftTrip = null;
      if (this.climb) { this.level = this.climb.to; this.yOff = this.climb.to ? -LOFT_RISE : 0; this.climb = null; }
      this.walking = false;
    }

    const sc = this.computeScene(now);
    // the sidebar status glyph listens for scene changes (T38)
    if (sc !== this._lastScene) {
      this._lastScene = sc;
      window.dispatchEvent(new CustomEvent("piweb-scene", { detail: { scene: sc } }));
    }

    // stage movement: stroll the band, head home now and then. Frozen under
    // reduced motion and while dragged; jump physics always runs so a
    // thrown companion still lands.
    if (!this.drag && !mqReduce.matches) {
      // a poke stops his feet but not the errand: pick the leg back up
      if (this.loftTrip && !this.walking && !this.climb) this.startLeg();
      if (this.climb) {
        // on the spiral: only his height changes here — render() swings him
        // round the pole from it
        const up = this.climb.to === 1;
        this.yOff += (up ? -1 : 1) * (this.hurry ? 2 : 1);
        this.dir = (up ? 1 : -1) * (homeSide(this.xF) ? 1 : -1) * Math.cos(stairAngle(this.yOff)) >= 0 ? 1 : -1;
        if (up ? this.yOff <= -LOFT_RISE : this.yOff >= 0) {
          this.level = this.climb.to;
          this.yOff = up ? -LOFT_RISE : 0;
          this.climb = null;
          this.nextHopAt = now + 200;
          this.finishLeg();
        }
      } else if (this.walking) {
        // hurrying to the desk (T22): ~2.6× speed, frantic little hops, dust
        this.xF += this.dir * (this.hurry ? 3.1 : 1.2);
        if (this.dir > 0 ? this.xF >= this.walkTarget : this.xF <= this.walkTarget) {
          this.walking = false;
          this.nextWanderAt = now + rand([1600, 5200]);
          if (this.loftTrip) { this.xF = this.walkTarget; this.finishLeg(); }
          if (!this.loftTrip) {
            this.hurry = false;
            // T28: the zone follows him — a garden stroll leaves him living
            // (for the next half-hour) in whichever room he arrived in
            this.zone = this.xF < HOME_W ? "home" : "office";
          }
        }
        // hop-walk cadence: the settle-hop reused at walking pace
        if (now >= this.nextHopAt) {
          this.hopT0 = now; this.hopUntil = now + 190;
          this.nextHopAt = now + (this.hurry ? 170 : 380);
        }
        // dust kicks up behind him while hurrying
        if (this.hurry && this.frame % 3 === 0) {
          this.crumbs.push({
            x: this.xF + (this.dir > 0 ? 0 : BREAD_W), y: 19 + this.yOff,
            vx: -this.dir * (0.3 + Math.random() * 0.4),
            vy: -0.2 - Math.random() * 0.35,
            life: 13, col: PAL.p,
          });
        }
      } else if (!this.agentRunning && !this.loftTrip && !this.act && sc !== "sleep" && !this.inBed && now >= this.nextWanderAt) {
        // idle strolls stay inside the current zone (T18) — but now and then
        // he takes the long way through the garden (T28)
        if (this.level === 1) {
          // upstairs: potter about on the slab, or head back down
          if (Math.random() < 0.5) this.startLoftTrip(now);
          else this.goTo(rand(loftRange(this.xF)), 1);
        } else if (Math.random() < 0.18) {
          this.startLoftTrip(now);
        } else {
          const [lo, hi] = Math.random() < 0.2
            ? (this.zone === "home" ? officeRange() : homeRange())
            : zoneRange();
          const t = lo + Math.random() * Math.max(1, hi - lo);
          if (Math.abs(t - this.xF) < 5) this.nextWanderAt = now + 2200;
          else {
            this.walking = true;
            this.dir = t > this.xF ? 1 : -1;
            this.walkTarget = t;
            this.nextHopAt = now + 120;
          }
        }
      }
      this.xF = Math.min(ROOM_W - BREAD_W - 2, Math.max(1, this.xF));
    }
    if (this.airborne) {
      this.jumpY += this.jumpV;
      this.jumpV -= 0.9;
      if (this.jumpY <= 0) { this.jumpY = 0; this.airborne = false; this.landUntil = now + 240; }
    }

    // blink scheduling (only when eyes are open-ish)
    if (now >= this.nextBlinkAt) {
      this.blinkUntil = now + 140;
      this.nextBlinkAt = now + rand(this.personality.blink);
    }

    // the monitor is always up (T18 zones); the screen scrolls while busy
    if (!mqReduce.matches) this.screenScroll = (this.screenScroll + 1) % 6;

    // crumbs physics
    for (const c of this.crumbs) {
      c.x += c.vx; c.y += c.vy; c.vy += 0.35; c.life--;
    }
    // crumbs dropped upstairs stop at the floorboards, not in the room below
    const indoors = (x) => x < HOME_W || x >= officeX();
    this.crumbs = this.crumbs.filter((c) => c.life > 0 && c.y < CANVAS_H + 2
      && !(c.y > LOFT_SLAB_Y && c.y - c.vy <= LOFT_SLAB_Y + 0.35 && indoors(c.x)));

    // settle sparks drift up and fade
    for (const s of this.sparkles) { s.x += s.vx; s.y += s.vy; s.life--; }
    this.sparkles = this.sparkles.filter((s) => s.life > 0);

    // zone relocation (T18): after the settle beat at the desk, drift home
    if (this.zone === "office" && !this.agentRunning && this.homeReturnAt && now >= this.homeReturnAt) {
      this.zone = "home"; this.homeReturnAt = 0;
      this.walkTo(homeRange());
    }

    // capped naps (T35c): the timer starts when he drops off; when it runs
    // out he wakes himself with a yawn, and the cooldown keeps him awake a while
    if (sc === "sleep") {
      if (!this.napStartedAt) {
        this.napStartedAt = now;
        this.napLen = NAP_MIN_MS + Math.random() * (NAP_MAX_MS - NAP_MIN_MS);
      } else if (now - this.napStartedAt > this.napLen) {
        this.wake();
        this.react("happy", 1600);
        this.emitBubble(pick(["*yawn*", "…ok, up.", "hm. about time."]));
        this.nextActAt = now + 1500;   // something to do, immediately
        addJournal("act", "Took a well-earned nap.", { minGapSec: 900 });
      }
    } else if (this.napStartedAt) this.napStartedAt = 0;

    // sitting at the desk chair while a run is up (T19 — now only actually at
    // the chair, T23, so a coffee break never reads as "sitting" at the machine);
    // the sleep shuffle over to the bed and tucking in (T19)
    this.sitting = (this.agentRunning && !this.walking && !this.drag
      && this.level === 1 && Math.abs(this.xF - sitX()) <= 4)
      || (this.act?.type === "doodle" && this.act.phase === "drawing"
        && !this.walking && !this.drag && this.level === 0 && Math.abs(this.xF - (boardX() + 2)) <= 4);
    if (sc === "sleep") {
      const t = BED_X + 2;
      if (!this.inBed) {
        // the bedroom is upstairs — he has to take the stairs
        if (this.level === 1 && Math.abs(t - this.xF) <= 2) this.inBed = true;
        else if (mqReduce.matches) { this.standAt(t, 1); this.inBed = true; }
        else if (!this.walking && !this.drag && !this.climb && !this.loftTrip) this.goTo(t, 1, { bed: true });
      }
    } else if (this.inBed) {
      this.inBed = false;
      // waking on the loft: head down the stairs before anything else
      // (unless something — a run — has already sent him somewhere)
      if (this.level === 1 && !mqReduce.matches) {
        if (!this.loftTrip && !this.agentRunning) this.startLoftTrip(now);
      } else if (this.level === 1) { this.level = 0; this.yOff = 0; }
    }

    // the letter is delivered once he's sat down with it (or it's gone stale)
    if (this.mailAt && ((this.sitting && now - this.mailAt > 900) || now - this.mailAt > (this.agentRunning ? 25000 : 8000))) this.mailAt = 0;
    if (sc === "sleep" && this.act?.outing) this.act = null;   // bed wins
    // snow! up he gets, and out to build a snowman (once per snowfall; if a run
    // or a nap interrupts, he finishes it the next time he's free)
    const snowing = weatherKind(getWeather()) === "snow";
    if (snowing && !this.sawSnow && this.snowman < 3 && !this.agentRunning) {
      if (sc === "sleep") this.wake();
      this.nextActAt = Math.min(this.nextActAt, now + 3000);
    }
    this.sawSnow = snowing;
    if (this.snowman && !snowing && getWeather()?.temp > 3) this.snowman = 0;   // it thawed

    // idle acts (T21): occasional bits of business — flop, stretch, watching
    // the fish, snacking a crumb. Never mid-run, never asleep, never dragged.
    if (sc === "idle" && !this.agentRunning && !this.inBed && !this.drag) {
      if (!this.act && now >= this.nextActAt) this.startAct(now);
      if (this.act) {
        const a = this.act;
        const walks = a.type !== "flop" && a.type !== "stretch";
        const arrived = walks ? !this.loftTrip && !this.climb && Math.abs(this.xF - this.walkTarget) <= 2 : true;
        if (a.type === "snack" && arrived && !this.walking) {
          this.eatSnack(now); this.act = null;
        } else if (a.type === "carryBox" && arrived && !this.walking) {
          this.dustPuff(this.xF); this.act = null;   // the box goes out with him (T40)
        } else if (a.outing) this.stepOuting(a, now);
        else if (a.type === "coffeeBreak") this.stepCoffeeBreak(a, now, arrived);
        else if (a.type === "windowWatch") this.stepWindowWatch(a, now, arrived);
        else if (a.type === "doodle") this.stepDoodle(a, now, arrived);
        else if (a.type === "tendPlants") this.stepTendPlants(a, now, arrived);
        else if (a.type === "pace") this.stepPace(a, now, arrived);
        else if (a.type === "feedFish") this.stepFeedFish(a, now, arrived);
        else if (a.type === "fishWatch" ? (arrived && now >= a.until) : now >= a.until) {
          this.act = null;
        }
        if (this.act && now > this.act.until + 8000) {
          this.snack = null; this.act = null;   // stuck safeguard
        }
        if (!this.act) this.nextActAt = now + rand([12000, 35000]);
      }
    }

    // errands: a long run earns a trip away from the desk now and then, when
    // there's nothing to watch — Pi has gone quiet, or one step is taking ages
    const waiting = this.activeTools.size === 0 ? now - this.lastStreamAt > 2500 : now - (this.workStart ?? now) > 20_000;
    if (this.sitting && !this.errand && now >= this.nextErrandAt && waiting && !mqReduce.matches) this.startErrand(now);
    if (this.errand) this.stepErrand(now);

    // between steps: an occasional glance up from the screen (T23)
    if (this.agentRunning && !this.errand && this.activeTools.size === 0
        && now - this.lastStreamAt > 1500 && !this.walking) {
      if (now >= this.nextLookUpAt) {
        this.lookUpUntil = now + 900;
        this.nextLookUpAt = now + rand([7000, 16000]);
      }
    }

    if (!mqReduce.matches && sc === "sleep" && this.personality.zZRate > 0 &&
        this.frame % this.personality.zZRate === 0) {
      this.zZ.push({ x: this.inBed ? BED_X + 5 : this.xF + 14, y: (this.inBed ? 15 : BREAD_Y + 2) + this.yOff, life: 40 });
      this.zZ.push({ x: stationX() + 13, y: MONITOR_Y + 1 - LOFT_RISE, life: 40 }); // the monitor snoozes with him
    }
    for (const z of this.zZ) { z.y -= 0.3; z.x += 0.1; z.life--; }
    this.zZ = this.zZ.filter((z) => z.life > 0);

    // crust glint: now and then a highlight pixel sparkles up on the dome
    if (!mqReduce.matches) {
      if (this.personality.glints && now >= this.nextGlintAt) {
        this.glintPos = pick(GLINT_SPOTS);
        this.glintUntil = now + 220;
        this.nextGlintAt = now + 6000 + Math.random() * 5000;
      }
    }

    // idle: the eyes dart off to one side every so often, then come back
    if (sc === "idle" && !mqReduce.matches) {
      if (now >= this.nextLookAt) {
        this.lookDx = Math.random() < 0.5 ? -1 : 1;
        this.lookUntil = now + 650;
        this.nextLookAt = now + rand(this.personality.dart);
      } else if (this.lookDx && now >= this.lookUntil) {
        this.lookDx = 0;
      }
    } else {
      this.lookDx = 0;
    }

    // personality tics: cheery winks, sleepy yawns — idle only
    if (sc === "idle") {
      if (this.personality.wink && now >= this.nextWinkAt) {
        this.winkUntil = now + 380;
        this.nextWinkAt = now + 4000 + Math.random() * 3500;
      }
      if (this.personality.yawn && now >= this.nextYawnAt) {
        this.yawnUntil = now + 1600;
        this.nextYawnAt = now + 9000 + Math.random() * 6000;
      }
      // hyper fidgets: a small bounce now and then (T21)
      if (this.personality === PERSONALITIES.hyper && now >= this.nextFidgetAt) {
        this.hopSmall();
        this.nextFidgetAt = now + rand([8000, 20000]);
      }
    }

    // occasional idle grumble — a stuffed context window earns sighs (T36)
    if (sc === "idle" && now - this.lastGrumbleAt > 18_000 && Math.random() < 0.2) {
      this.lastGrumbleAt = now;
      this.emitBubble(clutterStage() >= 3 ? pick(SIGHS) : pick(this.personality.grumbles.idle));
    }

    // level-up pop-in (T35b): dust settles where the new furniture landed
    if (levelPop && !levelPop.fired && now < levelPop.until) {
      levelPop.fired = true;
      for (const a of levelPopAnchors(levelPop.lvl)) this.dustPuff(a.x, a.y);
      if (!mqReduce.matches) {
        for (let i = 0; i < 8; i++) {
          this.sparkles.push({
            x: this.xF + Math.random() * 18, y: BREAD_Y + this.yOff + Math.random() * 8,
            vx: (Math.random() - 0.5) * 0.6, vy: -0.4 - Math.random() * 0.5,
            life: 24 + Math.floor(Math.random() * 12),
          });
        }
      }
    }

    this.updateFace(now, sc);

    // camera (T27): when the room is wider than the view, follow him across
    // the garden; snap under reduced motion
    if (ROOM_W > ART_W) {
      const target = Math.min(ROOM_W - ART_W, Math.max(0, this.xF + BREAD_W / 2 - ART_W / 2));
      if (mqReduce.matches) CAM_X = target;
      else {
        CAM_X += (target - CAM_X) * 0.08;
        if (Math.abs(CAM_X - target) < 0.3) CAM_X = target;
      }
    } else CAM_X = 0;
    // and between floors: the compact strip shows whichever one he's on
    if (mqReduce.matches || Math.abs(this.yOff - CAM_Y) < 0.5) CAM_Y = this.yOff;
    else CAM_Y += (this.yOff - CAM_Y) * 0.3;

    this.onRender?.();
  }

  computeScene(now) {
    if (this.override && now < this.override.until) return this.override.scene;
    if (this.activeTools.size > 0) return "working";
    if (now - this.lastStreamAt < 1500) return "talking";
    if (this.agentRunning) return "thinking";
    if (now - this.lastActivityAt > SLEEP_AFTER_MS
        && now - this.lastWakeAt > NAP_COOLDOWN_MS) return "sleep";
    return "idle";
  }

  // what the screen should show right now: the most recent tool's kind, or null
  toolKindNow() {
    let k = null;
    for (const t of this.activeTools.values()) k = toolKind(t.name);
    return k;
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
      case "tidy": this.face = "focused"; break;   // determined, broom out
      default: {
        const p = this.personality;
        if (blinking) this.face = "blink";
        else if (p.wink && now < this.winkUntil) this.face = "wink";
        else if (p.yawn && now < this.yawnUntil) this.face = "yawn";
        else this.face = p.baseFace;
      }
    }
  }

  // ---- reactions ----
  react(scene, ms, bubble) {
    this.override = { scene, until: Date.now() + ms, bubble };
    if (bubble) this.emitBubble(bubble);
  }

  // the bread stays silent mid-run — the monitor is its voice there. Idle
  // grumbles and the settle "happy" line still show (not running).
  emitBubble(text) { if (this.agentRunning) return; this.onBubble?.(text); }

  // Every walk is planned here, so he can never stroll off a slab into the
  // garden sky or end up on the wrong floor. A route is a list of legs —
  // { x } to walk, { climb } to take the flight he is standing at. Asked to
  // go somewhere new mid-flight, he finishes the flight first.
  goTo(target, level = 0, { bed = false, hurry = false } = {}) {
    const lv = level;
    const [lo, hi] = lv ? loftRange(target) : [1, ROOM_W - BREAD_W - 2];
    const t = Math.min(hi, Math.max(lo, target));
    const from = { x: this.xF, level: this.climb ? this.climb.to : this.level };
    const legs = this.climb ? [{ climb: this.climb.to }] : [];
    const here = stairFor(from.x), there = stairFor(t);
    if (from.level !== lv || (lv === 1 && here !== there)) {
      if (from.level === 1) legs.push({ x: here }, { climb: 0 });
      if (lv === 1) legs.push({ x: there }, { climb: 1 });
    }
    legs.push({ x: t });
    const now = Date.now();
    this.hurry = hurry; this.hurryUntil = hurry ? now + 25000 : 0;
    this.nextHopAt = now + 120;
    this.walking = false;
    // a plain same-floor walk needs no trip — just feet
    this.loftTrip = legs.length > 1 || bed ? { legs, bed, until: now + 90000 } : null;
    if (this.loftTrip) this.startLeg();
    else this.walkTowards(t);
  }

  walkTowards(x) {
    this.walking = true; this.walkTarget = x;
    this.dir = x > this.xF ? 1 : -1;
  }

  startLeg() {
    const leg = this.loftTrip.legs[0];
    if (leg.x !== undefined) { this.walkTowards(leg.x); return; }
    if (this.climb) return;                       // already on the flight
    this.climb = { to: leg.climb };
  }

  finishLeg() {
    const trip = this.loftTrip;
    if (!trip) return;
    trip.legs.shift();
    if (trip.legs.length) { this.startLeg(); return; }
    if (trip.bed) this.inBed = true;
    this.loftTrip = null;
  }

  // Take the stairs now and then: up for a stroll along
  // his room's slab, or — when already up there — back down to the floor.
  startLoftTrip() {
    const inOffice = this.level === 1 ? this.xF >= HOME_W : this.zone === "office" || this.xF >= officeX();
    if (this.level === 1) {
      const [lo, hi] = inOffice ? officeRange() : homeRange();
      this.goTo(rand([lo, Math.min(hi, lo + 60)]), 0);
    } else this.goTo(rand(loftRange(inOffice ? officeX() : 0)), 1);
  }

  onAgentStart() {
    this.wake(); this.override = null; this.agentRunning = true;
    this.outcome = null; this.listenUntil = 0;
    this.homeReturnAt = 0; this.inBed = false;
    this.act = null; this.snack = null;   // work first (T21)
    this.runStartedAt = Date.now();
    this.errand = null; this.nextErrandAt = Date.now() + 75_000;   // settle in first
    this.nextLookUpAt = Date.now() + 6000;
    // sprint to the chair from anywhere (T22 — was "only if not in the office",
    // which left him sitting on thin air if he'd wandered the office first).
    // The desk is upstairs — goTo handles the stairs.
    this.zone = "office";
    const spot = sitX();
    if (mqReduce.matches) this.standAt(spot, 1);
    else if (this.level !== 1 || this.climb || Math.abs(spot - this.xF) > 2)
      this.goTo(spot, 1, { hurry: true });   // run! (T22)
    else { this.walking = false; this.loftTrip = null; this.hopSmall(); }   // already parked at the desk — startled little hop
  }

  // put him somewhere directly — reduced motion, and a page opened mid-run
  standAt(x, level) {
    this.xF = Math.min(ROOM_W - BREAD_W - 2, Math.max(1, x));
    this.level = level; this.yOff = level ? -LOFT_RISE : 0;
    this.climb = null; this.loftTrip = null; this.walking = false;
  }

  // walk (or, under reduced motion, snap) to a random spot inside a range
  walkTo(range) {
    const [lo, hi] = range;
    const t = Math.min(ROOM_W - BREAD_W - 2, Math.max(1, lo + Math.random() * Math.max(1, hi - lo)));
    if (mqReduce.matches) { this.standAt(t, 0); return; }
    this.goTo(t, 0);
  }
  // Typing in the composer gets his attention: up from a nap, feet still, eyes
  // on what you're writing. Never interrupts a run.
  listen() {
    if (this.agentRunning || this.drag) return;
    const now = Date.now();
    this.wake();
    this.listenUntil = now + 2500;
    this.nextWanderAt = Math.max(this.nextWanderAt, now + 3000);
    this.nextActAt = Math.max(this.nextActAt, now + 3000);
    // drop a stroll, or the walk to bed; an errand or a flight of stairs finishes first
    if (!this.act && !this.climb) { this.loftTrip = null; this.walking = false; }
  }

  onAgentSettled() {
    this.wake(); this.agentRunning = false; this.workStart = null;
    this.errand = null;
    // settled means the whole run is over, so no tool can still be in flight —
    // clear any that never got a tool_execution_end (e.g. aborted mid-call),
    // or the monitor sticks on for the rest of the session
    this.activeTools.clear();
    // a beat at the desk, then home to relax (T18)
    if (this.zone === "office") this.homeReturnAt = Date.now() + 2500;
    this.mailAt = 0;
    // no party for a run that was stopped or fell over
    if (this.outcome === "stopped") { this.emitBubble(pick(["ok. stopping.", "fine. dropped it.", "right. what then?"])); return; }
    if (this.outcome === "failed") return;
    this.outcome = "done";
    // a small shower of sparks: the job is (vaguely) done
    if (!mqReduce.matches) {
      for (let i = 0; i < 5; i++) {
        this.sparkles.push({
          x: this.xF + 2 + Math.random() * 14,
          y: BREAD_Y + this.yOff + 1 + Math.random() * 8,
          vx: (Math.random() - 0.5) * 0.5,
          vy: -0.35 - Math.random() * 0.45,
          life: 26 + Math.floor(Math.random() * 14),
        });
      }
    }
    if (this.personality.settle === "hop" && !mqReduce.matches) {
      this.hopT0 = Date.now(); this.hopUntil = Date.now() + 420;
    }
    this.react("happy", 2000, Math.random() < 0.5 ? pick(this.personality.grumbles.happy) : undefined);
  }
  onMessageUpdate() { this.wake(); this.override = null; this.lastStreamAt = Date.now(); }
  onToolStart(id, name, args, parent) {
    this.wake(); this.override = null;
    this.activeTools.set(id, { name, args, parent });
    if (this.workStart == null) this.workStart = Date.now();
    // no work grumble here: emitBubble is suppressed mid-run anyway (see above)
  }
  onToolEnd(id, isError) {
    this.wake(); this.activeTools.delete(id);
    if (this.activeTools.size === 0) this.workStart = null;
    if (isError) { this.errorUntil = Date.now() + 2200; this.react("error", 2200, pick(this.personality.grumbles.smug)); }
  }
  jump(power = 2.6) {
    if (this.airborne || this.drag) return;
    this.wake();
    this.airborne = true;
    this.jumpV = power;
  }

  hopSmall() {
    if (this.airborne || this.drag || mqReduce.matches) return;
    this.hopT0 = Date.now();
    this.hopUntil = this.hopT0 + 180;
  }

  // ---- idle acts (T21/T35c) ----
  // A bigger, faster pool of bits of business while genuinely idle: poses
  // (flop, stretch), the old fish-watch and snack, plus a coffee break, the
  // window, the whiteboard, the plants, apace and the fish's dinner. When
  // it's wet out, the window gets a much bigger share of the weights.
  // Movement acts own the wander AI until they finish; a run or a grab
  // cancels them.
  startAct(now, forced = null) {
    const wet = ["rain", "snow"].includes(weatherKind(getWeather()));
    const table = wet
      ? [["flop", 10], ["stretch", 8], ["fishWatch", 8], ["snack", 8], ["coffeeBreak", 9],
         ["windowWatch", 27], ["doodle", 8], ["tendPlants", 7], ["pace", 7], ["feedFish", 8]]
      : [["flop", 12], ["stretch", 10], ["fishWatch", 10], ["snack", 10], ["coffeeBreak", 10],
         ["windowWatch", 8], ["doodle", 8], ["tendPlants", 8], ["pace", 8], ["feedFish", 8], ["none", 8]];
    // nothing locked: no doodling on a whiteboard that isn't there yet
    const needs = { doodle: "whiteboard", tendPlants: "plant" };
    const options = table.filter(([t]) => !needs[t] || owned(needs[t]));
    for (const [id, o] of Object.entries(OUTINGS))
      if (!o.first && (!o.need || owned(o.need)) && (!o.when || o.when())) options.push([id, o.weight]);
    let roll = Math.random() * options.reduce((n, [, wt]) => n + wt, 0), type = "none";
    for (const [t, wt] of options) { roll -= wt; if (roll < 0) { type = t; break; } }
    type = forced                // the studio's buttons
      || Object.keys(OUTINGS).find((id) => OUTINGS[id].first && OUTINGS[id].when()) || type;

    if (OUTINGS[type]) {
      const [x, level] = OUTINGS[type].at();
      this.act = { type, outing: true, phase: "going", x, level, until: now + 70000 };   // it can be a long way
      if (mqReduce.matches) this.standAt(x, level);
      else this.goTo(x, level);
    } else if (type === "flop") {
      this.act = { type, until: now + 2200 + Math.random() * 1500 };
    } else if (type === "stretch") {
      this.act = { type, until: now + 1600 + Math.random() * 800 };
    } else if (type === "fishWatch" && this.zone === "home" && !mqReduce.matches) {
      // watch the fish: stand at the bowl's right and stare
      this.act = { type, until: now + 5000 + Math.random() * 3000 };
      this.beginWalk(FISH_X + 17);
    } else if (type === "snack") {
      // a crumb appears nearby; he walks over and eats it
      const side = Math.random() < 0.5 ? -1 : 1;
      const sx = Math.min(ROOM_W - 4, Math.max(2,
        Math.round(this.xF) + 9 + side * (6 + Math.random() * 8)));
      this.snack = { x: sx };
      this.act = { type, until: now + 12000 };
      this.beginWalk(side > 0 ? sx - 17 : sx + 2);
    } else if (type === "coffeeBreak") {
      // trek to the machine, brew, sip, wander back (the idle twin of T23)
      this.act = { type, phase: "toMachine", until: now + 30000 };
      this.beginWalk(coffeeStandX());
    } else if (type === "windowWatch") {
      this.act = { type, phase: "toWindow", until: now + 30000 };
      this.beginWalk(HOME_WIN_X - 2);              // in front of the home window
    } else if (type === "doodle") {
      this.act = { type, phase: "toBoard", until: now + 30000 };
      this.beginWalk(boardX() + 2);           // in front of the whiteboard
    } else if (type === "tendPlants") {
      this.act = { type, phase: "toPlant", until: now + 30000 };
      this.beginWalk(PLANT_X - 3);                // beside the plant
    } else if (type === "pace") {
      const a = Math.max(3, Math.round(this.xF - (10 + Math.random() * 14)));
      const b = Math.min(ROOM_W - BREAD_W - 2, Math.round(this.xF + (10 + Math.random() * 14)));
      this.act = { type, phase: "toA", targetA: a, targetB: b, home: Math.round(this.xF), until: now + 30000 };
      this.beginWalk(a);
    } else if (type === "feedFish") {
      this.act = { type, phase: "toBowl", until: now + 30000 };
      this.beginWalk(FISH_X + 3);                 // in front of the bowl
    }
    this.nextActAt = now + rand([12000, 35000]);
  }

  // walk to a spot on the main floor, from wherever he is
  beginWalk(target) { this.goTo(target, 0); }

  eatSnack(now) {
    this.snack = null;
    this.react("happy", 1800); // content face, no bubble
    if (!mqReduce.matches) {
      for (let i = 0; i < 3; i++) {
        this.crumbs.push({
          x: this.xF + 8 + Math.random() * 4, y: 18,
          vx: (Math.random() - 0.5) * 0.8, vy: -0.8 - Math.random() * 0.6,
          life: 20, col: PAL.p,
        });
      }
    }
  }

  // ---- T35c idle act steps: each owns its phases until the act clears ----
  stepCoffeeBreak(a, now, arrived) {
    if (a.phase === "toMachine") {
      if (arrived && !this.walking) { a.phase = "brewing"; a.until = now + 2600 + Math.random() * 1600; }
    } else if (a.phase === "brewing") {
      if (now >= a.until) {
        a.phase = "sipping"; a.until = now + 1800;
        this.react("happy", 1500);
        if (!mqReduce.matches) {   // steam off the cup
          for (let i = 0; i < 3; i++) {
            this.crumbs.push({
              x: this.xF + 8 + Math.random() * 2, y: 13,
              vx: (Math.random() - 0.5) * 0.3, vy: -0.5 - Math.random() * 0.4,
              life: 18 + i * 5, col: PAL.w,
            });
          }
        }
      }
    } else if (a.phase === "sipping") {
      if (now >= a.until) {
        a.phase = "back";
        const [lo, hi] = homeRange();
        this.beginWalk(Math.round((lo + hi) / 2));
      }
    } else if (a.phase === "back" && arrived && !this.walking) {
      this.act = null;
    }
  }

  startErrand(now, forced = null) {
    const pool = Object.entries(ERRANDS).filter(([id, o]) => (!o.need || owned(o.need)) && id !== this.lastErrand)
      // something just blew up? the servers get the blame
      .map(([id, o]) => [id, id === "rack" && now - this.errorUntil < 60_000 ? o.weight * 4 : o.weight]);
    let n = Math.random() * pool.reduce((s, [, w]) => s + w, 0);
    const type = forced ?? (pool.find(([, w]) => (n -= w) < 0) ?? pool[0])[0];
    const [x, level] = ERRANDS[type].at();
    this.errand = { type, phase: "going", x, level, until: now + 40000 };
    this.lastErrand = type;
    this.goTo(x, level);
  }
  stepErrand(now) {
    const a = this.errand, o = ERRANDS[a.type];
    const there = !this.walking && !this.climb && !this.loftTrip;
    const backToDesk = () => { a.phase = "back"; a.until = now + 40000; a.beatAt = 0; this.goTo(sitX(), 1); };
    if (a.phase === "going") {
      if (there && this.level === a.level && Math.abs(this.xF - a.x) <= 3) {
        a.phase = "doing"; a.t0 = now; a.until = now + rand(o.ms);
        this.xF = a.x; this.dir = o.dir;
      } else if (there || now >= a.until) { a.failed = true; backToDesk(); }   // couldn't make it
    } else if (a.phase === "doing") {
      if (now >= a.until) backToDesk();
    } else if (now >= a.until || (there && Math.abs(this.xF - sitX()) <= 3)) {
      this.errand = null;
      this.nextErrandAt = now + rand([150_000, 240_000]);
      if (a.failed) return;
      this.errandsDone++;
      if (o.treat) this.react("happy", 1600);   // ahh — bubbles stay suppressed mid-run
      addJournal("act", o.journal, { minGapSec: 900 });
      return;
    }
    if (!a.failed) o.step?.(this, a, now);
  }
  stepOuting(a, now) {
    const o = OUTINGS[a.type];
    if (a.phase === "going") {
      if (this.walking || this.climb || this.loftTrip) return;
      // sent somewhere else on the way? then that's that
      if (this.level !== a.level || Math.abs(this.xF - a.x) > 3) { this.act = null; return; }
      a.phase = "doing"; a.t0 = now; a.until = now + rand(o.ms);
      this.xF = a.x; this.dir = o.dir;
      this.emitBubble(pick(o.say));
      if (o.journal && now - (this.notedAt[a.type] || 0) > 3600_000) {
        this.notedAt[a.type] = now;
        addJournal("act", o.journal);
      }
    }
    o.step?.(this, a, now);
    if (now >= a.until) this.act = null;
  }

  stepWindowWatch(a, now, arrived) {
    if (a.phase === "toWindow") {
      if (arrived && !this.walking) {
        a.phase = "watching"; a.until = now + 6000 + Math.random() * 4000; a.bubbled = false;
      }
    } else if (a.phase === "watching") {
      if (!a.bubbled && now > a.until - 4000) {   // one comment, mid-stare
        a.bubbled = true;
        const k = weatherKind(getWeather());
        this.emitBubble(k === "rain" ? pick(["hm. wet out there.", "pitter-patter. …", "good for the plants."])
          : k === "snow" ? pick(["…snow.", "white. hm."]) : pick(["nice view.", "…", "not bad."]));
      }
      if (now >= a.until) this.act = null;
    }
  }

  stepDoodle(a, now, arrived) {
    if (a.phase === "toBoard") {
      if (arrived && !this.walking) { a.phase = "drawing"; a.until = now + 8000 + Math.random() * 4000; a.t0 = now; }
    } else if (a.phase === "drawing" && now >= a.until) {
      this.act = null;
    }
  }

  stepTendPlants(a, now, arrived) {
    if (a.phase === "toPlant") {
      if (arrived && !this.walking) { a.phase = "tending"; a.until = now + 6000 + Math.random() * 2000; a.nextSpark = now; }
    } else if (a.phase === "tending") {
      if (!mqReduce.matches && now >= a.nextSpark) {   // he makes the plant shine
        a.nextSpark = now + 900;
        this.sparkles.push({
          x: PLANT_X + Math.random() * 5, y: 12 + Math.random() * 4,
          vx: (Math.random() - 0.5) * 0.3, vy: -0.4 - Math.random() * 0.3, life: 16,
        });
      }
      if (now >= a.until) this.act = null;
    }
  }

  stepPace(a, now, arrived) {
    if (!arrived || this.walking) return;
    if (a.phase === "toA") { a.phase = "pauseA"; a.until = now + 700; }
    else if (a.phase === "pauseA" && now >= a.until) { a.phase = "toB"; this.beginWalk(a.targetB); }
    else if (a.phase === "toB") { a.phase = "pauseB"; a.until = now + 700; }
    else if (a.phase === "pauseB" && now >= a.until) { a.phase = "toHome"; this.beginWalk(a.home); }
    else if (a.phase === "toHome") { this.act = null; }
  }

  stepFeedFish(a, now, arrived) {
    if (a.phase === "toBowl") {
      if (arrived && !this.walking) { a.phase = "tossing"; a.until = now + 2200; a.tossed = false; }
    } else if (a.phase === "tossing") {
      if (!a.tossed) {
        a.tossed = true;
        this.fishUntil = now + 1800;                 // the fish darts over
        if (!mqReduce.matches) {
          // a short golden arc that lands in the water (life kills it mid-fall)
          this.crumbs.push({ x: this.xF + 9, y: 12, vx: -0.2, vy: -0.6, life: 8, col: PAL.b });
        }
        this.react("happy", 1200);
      }
      if (now >= a.until) this.act = null;
    }
  }

  // a burst of dust — departures and box-carry landings
  dustPuff(x, dy = this.yOff) {
    if (mqReduce.matches) return;
    for (let i = 0; i < 7; i++) {
      this.crumbs.push({
        x: x + 4 + Math.random() * 10, y: 18 + dy + Math.random() * 2,
        vx: (Math.random() - 0.5) * 1.4, vy: -0.6 - Math.random() * 0.8,
        life: 18 + Math.floor(Math.random() * 10),
        col: Math.random() < 0.5 ? PAL.p : PAL.g,
      });
    }
  }

  onModelSelect() { this.react("surprised", 1800, "!!"); }
  onThinkingLevel() { this.react("surprised", 1800, "oh?"); }
  onCompact() { this.react("tidy", COMPACT_HOLD_MS, "sweep sweep"); }

  // Compaction can run for a good while — the sweep holds until the event
  // says it's over (COMPACT_HOLD_MS is just a lost-event safety net).
  onCompactEnd(aborted) {
    if (this.override?.scene !== "tidy") return;
    this.override = null;
    if (!aborted) {
      this.react("happy", 1400);   // job done — content face
      addJournal("session", "Helped tidy a cluttered workspace.", { minGapSec: 600 });
    }
  }
  onError() { if (this.agentRunning) this.outcome = "failed"; this.errorUntil = Date.now() + 2200; this.react("error", 2000, pick(this.personality.grumbles.smug)); }

  poke() {
    this.wake();
    this.react("annoyed", 900);
    this.emitBubble(pick(this.personality.grumbles.poke));
    // scatter crumbs from the bread's midsection (skipped under reduced motion)
    if (!mqReduce.matches) {
      for (let i = 0; i < 10; i++) {
        this.crumbs.push({
          x: this.xF + 6 + Math.random() * 6,
          y: BREAD_Y + this.yOff + 8 + Math.random() * 3,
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

// ---------- drag toy (T16c): pick him up, throw him, watch him land ----------
// Pointer-down inside his bounding box grabs him; movement carries him (x and
// height follow the pointer); a quick tap with no travel is a poke instead.
// Release drops him: airborne with zero velocity, so gravity lands him with
// the usual landing sink. Contained to the canvas — the transcript never
// sees these events.
function initDragToys() {
  const artXY = (e) => {
    const r = canvas.getBoundingClientRect();
    // T27: the view can show a window onto a wider room — add the camera
    // offset so pointer coords land in room space; the room is bottom-
    // anchored, so subtract the sky extension from the vertical coord too
    return [(e.clientX - r.left) / SCALE + CAM_X, (e.clientY - r.top) / SCALE - viewOffset()];
  };
  canvas.addEventListener("pointerdown", (e) => {
    if (!engine || !companionActive()) return;
    const [ax, ay] = artXY(e);
    const ox = Math.round(engine.xF);
    const top = BREAD_Y + Math.round(engine.yOff || 0) - Math.round(engine.jumpY);
    if (ax < ox - 1 || ax > ox + BREAD_W + 1 || ay < top - 2 || ay > BREAD_Y + Math.round(engine.yOff || 0) + BREAD_H + 2) {
      furnitureTap(ax, ay); // not on him — the room may answer a tap (T35b)
      return;
    }
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic pointers */ }
    engine.drag = { grabX: ax - ox, grabY: ay - top, t0: Date.now(), moved: 0, px: e.clientX, py: e.clientY };
    engine.walking = false;
    engine.inBed = false;
    engine.act = null; engine.snack = null; engine.errand = null;
    e.preventDefault();
  });
  canvas.addEventListener("pointermove", (e) => {
    const d = engine && engine.drag;
    if (!d) return;
    const [ax, ay] = artXY(e);
    d.moved += Math.abs(e.clientX - d.px) + Math.abs(e.clientY - d.py);
    d.px = e.clientX; d.py = e.clientY;
    engine.xF = Math.min(ROOM_W - BREAD_W - 2, Math.max(1, ax - d.grabX));
    engine.jumpY = Math.min(BREAD_Y - 2, Math.max(0, BREAD_Y + engine.yOff - (ay - d.grabY)));
    engine.airborne = false;
  });
  // picked up or poked mid-run, he heads back to the desk
  const backToWork = () => {
    if (engine.agentRunning && !mqReduce.matches && (engine.level !== 1 || Math.abs(engine.xF - sitX()) > 2)) engine.goTo(sitX(), 1);
  };
  const release = () => {
    const d = engine && engine.drag;
    if (!d) return;
    engine.drag = null;
    if (Date.now() - d.t0 < 250 && d.moved < 6) { engine.poke(); backToWork(); return; } // tap = poke
    engine.airborne = true;
    engine.jumpV = 0;
    // dropped upstairs he lands upstairs; let go over the garden, he falls
    const up = engine.climb ? engine.climb.to === 1 : engine.level === 1;
    const mid = engine.xF + BREAD_W / 2;
    if (up && (mid < HOME_W || mid > officeX())) {
      const [lo, hi] = loftRange(engine.xF);
      engine.level = 1; engine.yOff = -LOFT_RISE;
      engine.xF = Math.min(hi, Math.max(lo, engine.xF));
    } else {
      engine.jumpY += -engine.yOff;
      engine.level = 0; engine.yOff = 0;
    }
    engine.climb = null; engine.loftTrip = null;
    // idle toss: he adopts whichever zone he lands in (T18)
    if (!engine.agentRunning) {
      engine.homeReturnAt = 0;
      engine.zone = engine.xF < HOME_W ? "home" : "office";
    }
    backToWork();
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
}

// ---------- clickable diorama (T35b) ----------
// The room answers a tap: the fish darts, the TV pops with static, the
// fireplace spits sparks, the cooler fizzes, and the bed rustles — waking him,
// grumpy, if he was asleep in it. Level gates respected: locked furniture is
// inert. Particles respect reduced motion.
function furnitureHitZone(ax, ay) {
  const up = ay < LOFT_SLAB_Y + 2;
  const y = up ? ay + LOFT_RISE : ay;            // room coordinates of that floor
  const zones = up ? [
    ["bed", BED_X, 15, 20, 7], ["telescope", SCOPE_X, 9, 10, 12, "telescope"],
    ["wardrobe", WARDROBE_X, 6, 12, 15, "wardrobe"], ["records", RECORD_X, 12, 10, 9, "recordplayer"],
    ["beanbag", BEANBAG_X, 14, 11, 7, "beanbag"], ["rack", rackX(), 5, 10, 16, "rack"],
    ["cabinet", cabinetX(), 8, 8, 13, "cabinet"], ["arcade", arcadeX(), 8, 9, 13, "arcade"],
  ] : [
    ["fish", FISH_X, 9, 15, 13], ["tv", TV_X, 15, 10, 6, "tv"], ["fire", FIRE_X, 14, 11, 8, "fireplace"],
    ["cooler", coolerX() - 1, 14, 7, 8, "cooler"], ["fan", fanX() - 1, 11, 6, 11],
    ["net", netX() - 1, 3, 6, 6], ["couch", couchX(), 13, 18, 8, "couch"], ["vending", vendingX(), 5, 10, 16, "vending"],
  ];
  const hit = zones.find(([, x0, y0, w, h, id]) => ax >= x0 && ax < x0 + w && y >= y0 && y < y0 + h && (!id || owned(id)));
  return hit ? hit[0] : null;
}
function furnitureTap(ax, ay) {
  const zone = furnitureHitZone(ax, ay);
  if (!zone || !engine) return;
  const now = Date.now();
  engine.wake();
  const reduce = mqReduce.matches;
  if (zone === "fish") {
    engine.fishUntil = now + 1600; // the fish darts (drawFishbowl reads it)
    if (!reduce) {
      for (let i = 0; i < 4; i++) {
        engine.crumbs.push({
          x: FISH_X + 2 + Math.random() * 10, y: 12 + Math.random() * 3,
          vx: (Math.random() - 0.5) * 0.5, vy: -0.5 - Math.random() * 0.4,
          life: 16 + Math.floor(Math.random() * 8), col: PAL.u,
        });
      }
    }
  } else if (zone === "tv") {
    engine.tvUntil = now + 1300; // a burst of static (drawTV reads it)
  } else if (zone === "fire") {
    if (!reduce) {
      for (let i = 0; i < 6; i++) {
        engine.crumbs.push({
          x: FIRE_X + 2 + Math.random() * 6, y: 16 + Math.random() * 2,
          vx: (Math.random() - 0.5) * 0.7, vy: -0.9 - Math.random() * 0.7,
          life: 18 + Math.floor(Math.random() * 10),
          col: Math.random() < 0.5 ? PAL.f : PAL.y,
        });
      }
    }
  } else if (zone === "cooler") {
    if (!reduce) {
      const cx = coolerX();
      for (let i = 0; i < 5; i++) {
        engine.crumbs.push({
          x: cx + Math.random() * 4, y: 14 + Math.random() * 2,
          vx: (Math.random() - 0.5) * 0.4, vy: -0.5 - Math.random() * 0.5,
          life: 15 + Math.floor(Math.random() * 8),
          col: Math.random() < 0.5 ? PAL.q : PAL.w,
        });
      }
    }
  } else if (zone === "bed") {
    if (engine.inBed) {
      engine.inBed = false; // wake() above already ended the sleep scene
      engine.react("annoyed", 1000, pick(engine.personality.grumbles.poke));
    } else if (!reduce) {
      for (let i = 0; i < 3; i++) {
        engine.crumbs.push({
          x: BED_X + 2 + Math.random() * 16, y: 17 - LOFT_RISE + Math.random() * 2,
          vx: (Math.random() - 0.5) * 0.6, vy: -0.4 - Math.random() * 0.4,
          life: 14 + Math.floor(Math.random() * 6), col: PAL.p,
        });
      }
    }
  }
  if (zone === "arcade") engine.arcadeUntil = now + 2500;   // someone put a coin in
  if (zone === "records") engine.recordUntil = now + 8000;  // needle down
  // The management panel (World tab) listens for taps so it can show what the
  // object is reporting — existing click/drag behaviour is untouched.
  window.dispatchEvent(new CustomEvent("piweb-furniture", { detail: { zone, ax, ay } }));
}

// ---------- rendering ----------
let engine = null;

// Celebration hook for the game layer (T8c): a happy face + a personality
// line for a couple of seconds. gameui dispatches piweb-celebrate on
// level-up (and will for achievements/streaks later).
export function petCelebrate() {
  if (!engine) return;
  const lines = engine.personality?.grumbles?.happy || ["w00t!"];
  engine.react("happy", 2600, pick(lines));
  engine.jump(2.8); // T16: celebrations come with a hop
}
window.addEventListener("piweb-celebrate", petCelebrate);
// every XP gain gets a small acknowledgement hop (T16c); a level-up also
// sets off the furniture pop-in and a proper jump (T35b)
window.addEventListener("piweb-xp", (e) => {
  if (!e.detail) return;
  if (e.detail.amount > 0 && engine) engine.hopSmall();
  if (e.detail.leveledUp && engine) {
    levelPop = { lvl: e.detail.level, until: Date.now() + 1500, fired: false };
    engine.jump(2.8);
  }
});
let canvas, ctx, bubbleEl, stageEl;

// The garden's width follows the window, so the office's left edge moves: take
// him, and wherever he was heading, along with it.
function moveWithOffice(e, wasOut) {
  const fit = (x) => (x >= HOME_W + wasOut ? x + OUT_W - wasOut : Math.min(x, Math.max(HOME_W, officeX() - BREAD_W)));
  e.xF = fit(e.xF); e.walkTarget = fit(e.walkTarget);
  for (const leg of e.loftTrip?.legs ?? []) if (leg.x !== undefined) leg.x = fit(leg.x);
  for (const o of [e.act, e.errand, e.snack]) {
    for (const k of ["x", "targetA", "targetB", "home"]) if (o && typeof o[k] === "number") o[k] = fit(o[k]);
  }
}

// ---------- where he was (survives a page refresh) ----------
// Saved as the page goes away. Back within a minute, he picks up mid-stride:
// same walk, same nap, same errand. Later than that he's simply where you left
// him, as whatever he was doing would be long over.
const WHERE_KEY = "piweb-bread-where";
const RESUME_MS = 60_000;
const WHERE_PLACE = ["xF", "level", "dir", "zone"];
const WHERE_BUSINESS = ["yOff", "climb", "loftTrip", "walking", "walkTarget", "hurry", "hurryUntil",
  "inBed", "lastActivityAt", "lastWakeAt", "napStartedAt", "napLen", "act", "snack", "nextActAt",
  "nextWanderAt", "homeReturnAt", "agentRunning", "runStartedAt", "errand", "nextErrandAt", "lastErrand",
  "recordUntil", "snowman", "notedAt"];

function saveWhere() {
  if (!engine?.remembers) return;
  const s = { t: Date.now(), out: OUT_W };
  for (const k of [...WHERE_PLACE, ...WHERE_BUSINESS]) s[k] = engine[k];
  try { localStorage.setItem(WHERE_KEY, JSON.stringify(s)); } catch { /* full/blocked */ }
}

function restoreWhere() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem(WHERE_KEY)); } catch { /* blocked or garbled */ }
  if (!s || ![s.t, s.out, s.xF].every(Number.isFinite) || ![0, 1].includes(s.level)) return;
  const e = engine, age = Date.now() - s.t;
  const resume = age >= 0 && age < RESUME_MS
    && (!s.act?.outing || OUTINGS[s.act.type]) && (!s.errand || ERRANDS[s.errand.type]);
  for (const k of resume ? [...WHERE_PLACE, ...WHERE_BUSINESS] : WHERE_PLACE) if (s[k] != null) e[k] = s[k];
  if (age < 24 * 3600_000 && [1, 2, 3].includes(s.snowman)) e.snowman = s.snowman;   // still out there, unless it thaws
  moveWithOffice(e, s.out);
  if (!resume || !e.climb) {
    // on a floor: never over the garden upstairs, whatever was saved
    if (e.level === 1) { const [lo, hi] = loftRange(e.xF); e.xF = Math.min(hi, Math.max(lo, e.xF)); }
    e.yOff = e.level ? -LOFT_RISE : 0;
  }
  e.xF = Math.min(ROOM_W - BREAD_W - 2, Math.max(1, e.xF));
  e.resumed = resume;
  // the view starts on him rather than panning over
  CAM_X = Math.min(Math.max(0, ROOM_W - ART_W), Math.max(0, e.xF + BREAD_W / 2 - ART_W / 2));
  CAM_Y = e.yOff;
}

function syncStageWidth() {
  if (!stageEl || !canvas) return;
  const w = Math.max(CANVAS_W, Math.floor(stageEl.clientWidth / SCALE));
  if (w !== ART_W) { ART_W = w; canvas.width = ART_W; }
  // display mode drives the view height: Expanded shows extra sky above the
  // room (bottom-anchored); Compact and Focus keep the original 22px strip
  const h = getPetMode() === "expanded" ? EXPANDED_VIEW_H : ROOM_H;
  if (h !== VIEW_H) { VIEW_H = h; canvas.height = VIEW_H; }
  // T27: wide bands stretch the garden; narrow bands keep the rooms at full
  // size (OUT_MIN) and let the camera pan
  const wasOut = OUT_W;
  OUT_W = Math.max(OUT_MIN, ART_W - HOME_W - OFFICE_W);
  ROOM_W = HOME_W + OUT_W + OFFICE_W;
  if (engine && wasOut !== OUT_W) moveWithOffice(engine, wasOut);
  CAM_X = Math.min(CAM_X, Math.max(0, ROOM_W - ART_W));
  render();
}

function render() {
  if (!ctx || !engine) return;
  const now = Date.now();
  const scene = engine.computeScene(now);
  ctx.clearRect(0, 0, ctx.canvas.width, VIEW_H);
  // T27: the room draws in room coordinates; when it's wider than the view
  // (narrow bands) the camera offset scrolls it. The room is bottom-anchored:
  // in Expanded mode the extra height above is sky (drawSky).
  ctx.save();
  ctx.translate(-Math.round(CAM_X), viewOffset());
  sky = getSky(getWeather(), now);
  drawSky(ctx);
  drawStars(ctx, now);
  const brewing = (engine.errand?.type === "coffee" && engine.errand.phase === "doing")
    || (engine.act?.type === "coffeeBreak" && engine.act.phase === "brewing");
  drawFurniture(ctx, now, brewing); // the room first: floor, windows, dressing — he walks in front
  drawClutter(ctx, now);        // T36: a full context window messes the room up
  drawDeskComfort(ctx, now);    // T37: a long session earns desk comfort
  if (engine.snack) {      // a crumb waiting to be snacked (T21)
    ctx.fillStyle = PAL.p;
    ctx.fillRect(engine.snack.x, 20, 2, 1);
  }

  // settle hop (cheery): the body pops up ~2px and back; the monitor and the
  // shadow stay grounded — he hops, the desk doesn't. The window is the hop's
  // own duration now so hop-walks (190ms) read shorter than settle hops.
  const hopP = now < engine.hopUntil ? (now - engine.hopT0) / Math.max(1, engine.hopUntil - engine.hopT0) : -1;
  const hopY = hopP >= 0 ? Math.round(Math.sin(hopP * Math.PI) * 2) : 0;

  // stage position (T16b): x from the wander AI, y from hop + jump + land-sink.
  // Between steps he leans back a pixel in the chair (T23) — the lean flips
  // with facing so it always reads as away from the screen.
  const deskIdle = engine.agentRunning && !engine.errand && engine.activeTools.size === 0
    && now - engine.lastStreamAt > 1200 && !engine.walking;
  // on the spiral he swings round the pole: out to the side, away behind it
  // (back turned, pole and near steps in front of him), and round again
  const turn = engine.climb ? stairAngle(engine.yOff) : 0;
  const behind = Math.cos(turn) < -0.01;
  // at an outing: its pose, and whatever is drawn over him
  const outing = engine.act?.outing && engine.act.phase === "doing" && !engine.drag && scene !== "sleep"
    ? OUTINGS[engine.act.type] : null;
  const sway = engine.act?.type === "records" && outing && !mqReduce.matches ? Math.round(Math.sin(now / 380)) : 0;
  const swing = Math.round(Math.sin(turn) * STAIR_SWING * (homeSide(engine.xF) ? 1 : -1));
  const ox = Math.round(engine.xF) + swing + sway + (engine.hurry && engine.walking ? engine.dir : 0)
    - (deskIdle ? engine.dir : 0);
  const air = Math.round(engine.jumpY);
  const sink = now < engine.landUntil ? 1 : 0;
  const stretching = engine.act?.type === "stretch" && now < engine.act.until;
  const dozeBob = scene === "sleep" && !mqReduce.matches && Math.sin(now / 900) > 0.3 ? 1 : 0;
  // typing jiggle (T23): a 1px bob while tools are actively running — working hard
  const typeJig = engine.activeTools.size > 0 && !engine.errand && !mqReduce.matches ? Math.floor(now / 170) % 2 : 0;
  // a stuffed context window slumps him (T36): 1px of posture, not motion
  const slump = clutterStage() >= 3 && (scene === "idle" || scene === "talking") ? 1 : 0;
  const yOff = Math.round(engine.yOff || 0);   // whole pixels, even mid-flight
  const oy = BREAD_Y + yOff - hopY - air + sink + (engine.sitting ? 2 : 0) + (engine.inBed ? 3 : 0)
    - (stretching ? 2 : 0) + dozeBob + typeJig + slump
    + (engine.act?.type === "tendPlants" && engine.act.phase === "tending" ? 2 : 0)
    + (outing?.dy || 0);

  // ground shadow (subtle, grounds the bread) — stays on his floor line, so on
  // the loft it lands on the slab instead of the room floor
  const shY = BREAD_Y + yOff;
  ctx.fillStyle = "rgba(0,0,0,0.25)";
  ctx.fillRect(ox + 2, shY + BREAD_H - 1, 14, 1);
  ctx.fillRect(ox + 4, shY + BREAD_H, 10, 1);

  // body — a saved custom sprite from the editor wins over the shipped default;
  // the flop pose simply doesn't draw the top two rows (flat-topped slice)
  const bodyRows = customBread ? customBread.rows : DEFAULT_SPRITE.rows;
  const bodyPal = customBread ? customPal : DEFAULT_PAL;
  const flopping = engine.act?.type === "flop" && now < engine.act.until;
  // sunk into the chair or bed, the canvas edge hides his feet downstairs;
  // upstairs the slab has to, or they dangle through the ceiling below
  ctx.save();
  if (engine.level === 1 && !engine.climb) {
    ctx.beginPath(); ctx.rect(ox - 4, -viewOffset(), BREAD_W + 8, viewOffset() + LOFT_SLAB_Y + 1); ctx.clip();
  }
  if (flopping) drawGridSquash(ctx, bodyRows, bodyPal, ox, oy);
  else drawGrid(ctx, bodyRows, bodyPal, ox, oy);
  ctx.restore();

  // face — centred on the bread from the ink's own bounding box, so every
  // expression (even the deliberately lopsided ones) sits square on the crumb
  // instead of leaning to one side and reading as "looking away"
  const faces = activeFaces();
  const faceGrid = (flopping ? faces.content : scene === "idle" && outing?.face ? faces[outing.face] : faces[engine.face]) || faces.grumpy;
  let fMin = Infinity, fMax = -Infinity;
  for (const row of faceGrid)
    for (let c = 0; c < row.length; c++)
      if (row[c] !== ".") { if (c < fMin) fMin = c; if (c > fMax) fMax = c; }
  const faceDrawX = Math.round(ox + (BREAD_W - 1) / 2 - (fMin + fMax) / 2);
  // where is he looking? at the monitor while working (side to side while
  // reading), off into the distance while thinking or after an error, the
  // odd idle dart when nothing is going on, straight at you otherwise
  let gazeDx = 0;
  if (scene === "working") {
    if (engine.walking) gazeDx = engine.dir;
    else if (engine.errand) gazeDx = engine.dir;                // eyes on what he's doing
    else if (engine.activeTools.size > 0) {
      gazeDx = engine.toolKindNow() === "read" && !mqReduce.matches
        ? Math.round(Math.sin(now / 420)) : 1;
    } else if (engine.lookUpUntil > now) gazeDx = 0;            // glance up between steps
    else gazeDx = 1;
  } else if (scene === "thinking" || scene === "error") {
    gazeDx = engine.errand ? engine.dir : -1;
  } else if (engine.walking || engine.climb) {
    gazeDx = engine.dir;
  } else if (scene === "idle") {
    gazeDx = outing ? outing.dir
      : engine.act?.type === "fishWatch" ? -1
      : engine.act?.type === "windowWatch" ? 0
      : engine.lookDx;
  }
  const listening = now < engine.listenUntil && scene === "idle" && !engine.walking && !engine.climb;
  if (!behind) drawFaceGrid(ctx, faceGrid, PAL, faceDrawX, oy + FACE_Y, listening ? 0 : gazeDx, listening ? 1 : 0);

  // blush when annoyed/poked (tracks the centred face)
  if (!behind && (engine.face === "annoyed" || engine.personality.blush)) {
    ctx.fillStyle = PAL.r;
    ctx.fillRect(faceDrawX + 1, oy + FACE_Y + 3, 1, 1);
    ctx.fillRect(faceDrawX + 10, oy + FACE_Y + 3, 1, 1);
  }

  // soot (T40): a tool blew up in his face — smudges while the error holds
  if (now < engine.errorUntil) {
    ctx.fillStyle = PAL.K;
    ctx.fillRect(ox + 4, oy + 3, 2, 1);
    ctx.fillRect(ox + 11, oy + 6, 2, 1);
    ctx.fillRect(ox + 7, oy + 1, 1, 1);
  }
  // a pencil chewed on while thinking (T40)
  if (scene === "thinking" && !behind && !engine.errand) drawThinkingPencil(ctx, faceDrawX, oy + FACE_Y);

  // your message: up out of the composer, then under his arm to the desk
  if (engine.mailAt && !behind) {
    const t = mqReduce.matches ? 1 : Math.min(1, (now - engine.mailAt) / 500);
    drawEnvelope(ctx, ox + (engine.dir > 0 ? 15 : -4), Math.round(shY + 16 + (oy + 9 - shY - 16) * t));
  }

  // the bobble hat (headphones go over it)
  const hatLift = hatOffset(now);
  if (hatLift != null) drawBobbleHat(ctx, ox, oy - hatLift);

  // headphones when he's on call with the Telegram bridge (T41)
  if (bridgeOnCall() && scene !== "sleep") drawHeadphones(ctx, ox, oy);

  // the fork box rides at his side on the way out the door (T40)
  if (engine.act?.type === "carryBox" && now < engine.act.until) {
    const bx = ox + (engine.dir > 0 ? 16 : -7);
    drawCardBox(ctx, bx, 17 + yOff, 6, 4);
  }

  // whatever he fetched rides at his side on the way back
  const errand = engine.errand;
  if (errand && errand.phase !== "going") ERRANDS[errand.type].front?.(ctx, now, errand, ox, oy);
  if (engine.act?.type === "coffeeBreak" && engine.act.phase === "back") drawCup(ctx, ox, oy);

  outing?.front?.(ctx, now, engine.act, ox, oy);
  // out in the rain, up goes the umbrella (not mid-sprint, nor in a doorway)
  umbrellaOver = null;
  if (weatherKind(getWeather()) === "rain" && engine.level === 0 && !engine.climb && !engine.drag && !engine.hurry
      && ox > HOME_W + 7 && ox + BREAD_W < officeX() - 7) {
    drawUmbrella(ctx, ox, oy);
    umbrellaOver = { x0: ox - 2, x1: ox + 23, y: oy - 5 };
  }

  // foreground trees (T35d): the edge trees draw over everything in the
  // garden — he passes behind them
  if (OUT_W >= 8) {
    const L = gardenLayout(OUT_W, now);
    const wl = mqReduce.matches ? 0 : windLevel(getWeather());
    for (const t of [L.trees[0], L.trees[L.trees.length - 1]]) {
      const sway = wl >= 2 ? (Math.floor(now / (wl >= 3 ? 450 : 600) + t) % 2 ? 1 : 0) : 0;
      drawTreeFront(ctx, HOME_W + t, sway);
    }
  }

  // doorway halves (T35e): right of the knob — leaf, knob, right post —
  // always draws in front, so crossing the boundary reads as going through
  drawDoorFront(ctx, HOME_W);
  drawDoorFront(ctx, officeX());
  if (behind) drawSpiral(ctx, homeSide(engine.xF) ? homePoleX() : officePoleX(), homeSide(engine.xF) ? 1 : -1, true);
  drawLoftRail(ctx);   // loft railing draws last: the bread passes behind it

  // foreground furniture (T19/T26): the bed front closes the bed off after
  // the body — blanket across his middle, solid wooden base to the floor. He
  // ducks in, head above the fold. The chair seat moved behind him (T23): the
  // seat in front read as "the chair covering the pet", not "sitting in it".
  if (engine.inBed) upstairs(ctx, () => drawBedFront(ctx));

  // compaction: he sweeps — broom in front of him, back and forth along the
  // ground, with a little dust kicked up ahead of the bristles. Static pose
  // under reduced motion (the sweep is the motion; the broom still shows).
  if (scene === "tidy") {
    const ph = mqReduce.matches ? Math.PI / 2 : now / 130;
    const bx = ox + 5 + Math.round(3 * Math.sin(ph));
    const dir = Math.cos(ph) >= 0 ? 1 : -1;
    drawGrid(ctx, BROOM, PAL, bx, 15);
    if (!mqReduce.matches) {
      ctx.fillStyle = PAL.p;
      ctx.fillRect(bx + (dir > 0 ? 7 : -1), 20, 1, 1);
      if ((engine.frame || 0) % 2 === 0) ctx.fillRect(bx + (dir > 0 ? 8 : -2), 19, 1, 1);
    }
  }

  // the office monitor is always there (T18): tool screens while pi works,
  // a screensaver when idle, snooze while he snoozes
  ctx.save(); ctx.translate(0, -LOFT_RISE);
  drawGrid(ctx, MONITOR, PAL, stationX(), MONITOR_Y);
  const ascended = currentLevel() >= 10;
  if (ascended) {  // gold trim on the bezel + gold LED
    ctx.fillStyle = PAL.y;
    ctx.fillRect(stationX() + 2, MONITOR_Y, 12, 1);
  }
  ctx.fillStyle = ascended ? PAL.y : PAL.s;   // power LED, bottom-right of the bezel
  ctx.fillRect(stationX() + 13, MONITOR_Y + 8, 1, 1);
  ctx.restore();
  drawMonitorScreen(ctx, engine, now, -LOFT_RISE);
  // messages waiting their turn, stacked on top of the monitor
  upstairs(ctx, () => {
    for (let i = 0; i < Math.min(3, app.queuedPrompts?.length || 0); i++) drawEnvelope(ctx, stationX() + 1 + i * 5, MONITOR_Y - 4 - (i % 2));
  });

  // whiteboard doodles (T35c): fresh marker strokes accumulate while he
  // hunches over the board — the room's own scribble pad
  if (engine.act?.type === "doodle" && engine.act.phase === "drawing") {
    const strokes = Math.min(3, Math.floor((now - engine.act.t0) / 1300));
    const wx = boardX() + 4;
    ctx.fillStyle = "#cfe9ff";
    for (let i = 0; i <= strokes; i++) {
      ctx.fillRect(wx + i * 2, 4 + (i % 2), 2, 1);
      if (i) ctx.fillRect(wx + i * 2 - 1, 5 + (i % 2), 1, 1);
    }
  }

  // weather over the garden (T35c) — rain, snow, frost; the rooms stay dry
  drawWeather(ctx, now);

  // crust glint: a brief white sparkle up on the dome
  // crust glints are aimed at the bread's dome — skipped for custom bodies
  if (engine.glintPos && now < engine.glintUntil && !customBread) {
    ctx.fillStyle = PAL.w;
    ctx.fillRect(engine.glintPos[0] + ox - BREAD_X, engine.glintPos[1] + oy - BREAD_Y, 1, 1);
  }

  // crumbs
  for (const c of engine.crumbs) {
    ctx.fillStyle = c.col;
    ctx.fillRect(Math.round(c.x), Math.round(c.y), 1, 1);
  }

  // settle sparks
  ctx.fillStyle = PAL.y;
  for (const s of engine.sparkles) ctx.fillRect(Math.round(s.x), Math.round(s.y), 1, 1);

  // zZ
  ctx.fillStyle = PAL.y;
  for (const z of engine.zZ) {
    ctx.fillRect(Math.round(z.x), Math.round(z.y), 1, 1);
    ctx.fillRect(Math.round(z.x) + 1, Math.round(z.y), 1, 1);
  }

  // rare ambient events (env.js): bird, shooting star, autumn leaves
  drawAmbientEvents(ctx, now);
  ctx.restore();
}

// ---------- environment scenery (env.js) ----------
// The sky follows the real sun (env.js), re-read every frame. Expanded paints
// it above the roofs and down the open garden. The compact strip has no sky of
// its own at night (the page shows through), so daylight is washed over the
// garden, fading in from the top like the room backdrops.
let sky = getSky(null);
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a.toFixed(3)})`;
function drawSky(ctx) {
  const [high, mid, low] = sky.cols, top = -viewOffset();
  const garden = (y) => low.map((v, i) => Math.round(mid[i] + (v - mid[i]) * Math.min(1, Math.max(0, y / 16))));
  if (!isExpanded()) {
    if (!sky.light) return;
    for (let y = top; y < 21; y++) {
      const t = Math.min(1, (y - top + 1) / 9), a = sky.light * t * t * (3 - 2 * t);
      const c = garden(y - (y - top) % 3 - top);      // stepped, like the rest of the art
      ctx.fillStyle = rgba(c, a * 0.5);
      ctx.fillRect(HOME_W, y, 2, 1); ctx.fillRect(HOME_W + OUT_W - 2, y, 2, 1);
      ctx.fillStyle = rgba(c, a);
      ctx.fillRect(HOME_W + 2, y, OUT_W - 4, 1);
    }
    return;
  }
  const x0 = Math.round(CAM_X), w = ART_W;
  const half = top + Math.ceil((ROOF_Y - top) / 2);
  for (let y = top; y < ROOF_Y; y++) {
    // by day the top few rows soften into the dark page above
    ctx.fillStyle = rgba(y < half ? high : mid, 1 - sky.light * Math.max(0, 0.75 - (y - top) * 0.25));
    ctx.fillRect(x0, y, w, 1);
  }
  // the garden stays open to the sky, right down to the grass
  for (let y = ROOF_Y; y < 21; y += 4) {
    ctx.fillStyle = rgba(garden((y - ROOF_Y) / 3), 1);
    ctx.fillRect(HOME_W, y, OUT_W, Math.min(4, 21 - y));
  }
  if (sky.sunlight > 0) {                                     // the sun crosses left to right
    const sx = Math.round(x0 + w * (0.5 + sky.sun.ha / 270)), sy = top + 5 - Math.round(Math.min(3, Math.max(0, sky.sun.elev / 15)));
    ctx.fillStyle = `rgba(240,220,168,${(0.85 * sky.sunlight).toFixed(3)})`;
    ctx.fillRect(sx, sy, 3, 3);
  }
  ctx.globalAlpha = sky.stars;
  ctx.fillStyle = PAL.w;                                      // moon
  ctx.fillRect(x0 + w - 14, top + 3, 3, 3);
  ctx.fillStyle = rgba(high, 1);                              // crescent bite
  ctx.fillRect(x0 + w - 14, top + 3, 1, 1);
  ctx.globalAlpha = 1;
}

// One set of stars for both views, fixed to the world: over the roofs, and down
// the open garden past both floors, thinning out towards the ground. Kept sparse
// and calm: most are steady, one in five dims for a moment every several seconds.
function drawStars(ctx, now) {
  if (!sky.stars) return;
  const top = -(EXPANDED_VIEW_H - ROOM_H);
  for (let row = 0, y = top + 2; y < 8; row++, y += 5) {
    const gap = y < ROOF_Y ? 31 : y < 0 ? 33 : 41;
    for (let x = 3 + (row * 19) % gap, i = 0; x < ROOM_W - 2; x += gap, i++) {
      const sx = x + (i * 7 + row * 5) % 13, sy = y + (i * 2 + row) % 3;
      const open = sy < ROOF_Y - 1 || (sx > HOME_W + 1 && sx < HOME_W + OUT_W - 2);
      if (!open) continue;
      const n = i * 3 + row * 2;
      const dim = !mqReduce.matches && n % 5 === 0 && (now + n * 1700) % 7000 < 700;
      ctx.globalAlpha = sky.stars;
      ctx.fillStyle = dim ? "rgba(255,241,232,.3)" : n % 2 ? "rgba(255,241,232,.6)" : PAL.w;
      ctx.fillRect(sx, sy, 1, 1);
    }
  }
  ctx.globalAlpha = 1;
}

// ---- the upper floor: a second storey over each room ----
// Structure (slabs, posts, stair flights) draws behind the bread; the railing
// draws in the foreground pass so the bread passes behind it — real depth.
const ATTIC_POST = "#5a4632";
const STAIR_TREAD = "#6b4a2f";

// Each tread is a wedge from the pole out to the rim, seen side-on: wide when
// it points left or right, a stub when it points at you. The near ones are
// lit, the far ones in shadow; near = true draws just the pole and near side,
// for when he is round the back.
function drawSpiral(ctx, pole, mirror, near = false) {
  const N = 14;
  const treads = (front) => {
    for (let i = 1; i <= N; i++) {
      const y = 21 - (i * LOFT_RISE) / N;
      const a = stairAngle(y - 21);
      if ((Math.cos(a) > -0.01) !== front) continue;
      const ends = [0, Math.sin(a - 0.4) * STAIR_R * mirror, Math.sin(a + 0.4) * STAIR_R * mirror];
      const x0 = Math.round(pole + Math.min(...ends)), x1 = Math.round(pole + Math.max(...ends));
      ctx.fillStyle = front ? "#a8743f" : "#4f3826"; ctx.fillRect(x0, y, x1 - x0 + 1, 1);
      ctx.fillStyle = front ? STAIR_TREAD : "#38281c"; ctx.fillRect(x0, y + 1, x1 - x0 + 1, 1);
    }
  };
  if (!near) treads(false);
  ctx.fillStyle = "#8b929c"; ctx.fillRect(pole, LOFT_SLAB_Y - 8, 1, 21 - LOFT_SLAB_Y + 8);
  ctx.fillStyle = "#5d646e"; ctx.fillRect(pole + 1, LOFT_SLAB_Y - 8, 1, 21 - LOFT_SLAB_Y + 8);
  ctx.fillStyle = PAL.y; ctx.fillRect(pole, LOFT_SLAB_Y - 9, 2, 1);   // brass finial
  treads(true);
}

function drawLoftStructure(ctx) {
  const ox = officeX();
  // the roof over each half of the house, eaves overhanging the garden a touch
  for (const [x0, x1] of [[0, HOME_W + 2], [ox - 2, ROOM_W]]) {
    ctx.fillStyle = "#4a3040"; ctx.fillRect(x0, ROOF_Y, x1 - x0, 1);
    ctx.fillStyle = "#33222e"; ctx.fillRect(x0, ROOF_Y + 1, x1 - x0, 1);
  }
  const slab = (x0, x1) => {
    ctx.fillStyle = STAIR_TREAD;
    ctx.fillRect(x0, LOFT_SLAB_Y, x1 - x0, 1);
    ctx.fillStyle = ATTIC_POST;
    ctx.fillRect(x0, LOFT_SLAB_Y + 1, x1 - x0, 1);
  };
  // each floor reaches in to the pole, so the top step has somewhere to land
  slab(homePoleX() + 2, HOME_W - 2);
  slab(ox + 2, officePoleX());
  // support posts down to the floor
  ctx.fillStyle = ATTIC_POST;
  for (let x = loftLeft(); x < HOME_W - 4; x += 28)
    ctx.fillRect(x, LOFT_SLAB_Y + 2, 1, 21 - LOFT_SLAB_Y - 2);
  for (let x = loftRight(); x > ox + 6; x -= 28)
    ctx.fillRect(x, LOFT_SLAB_Y + 2, 1, 21 - LOFT_SLAB_Y - 2);
  drawSpiral(ctx, homePoleX(), 1);
  drawSpiral(ctx, officePoleX(), -1);
}

function drawLoftRail(ctx) {
  const ox = officeX();
  const rail = (x0, x1) => {
    ctx.fillStyle = "#7a5a3a";
    ctx.fillRect(x0, LOFT_SLAB_Y - 2, x1 - x0, 1);       // handrail
    for (let x = x0; x <= x1; x += 6) ctx.fillRect(x, LOFT_SLAB_Y - 1, 1, 1);
  };
  rail(loftLeft(), HOME_W - 2);
  rail(ox + 2, loftRight());
}

// The rare ambient events, drawn over the garden: a bird hops across on
// daylight visits, a shooting star streaks the upper band at night, and
// autumn lets a few leaves drift down. All scheduled + cooldown-gated in
// env.js — this only renders whatever is currently active.
function drawAmbientEvents(ctx, now) {
  const gx = HOME_W, gw = OUT_W;
  const reduce = mqReduce.matches;
  const bird = getEvent("bird");
  if (bird.until > now && gw >= 8) {
    const p = Math.min(1, (now - bird.startAt) / bird.dur);
    const bx = Math.round(gx + 2 + p * (gw - 8));
    // reduced motion: the visitor stands still rather than hopping
    const by = Math.round(19 - (reduce ? 0 : Math.abs(Math.sin(p * Math.PI * 6)) * 2));
    drawBird(ctx, bx, by, 1, false, "#3a3f47");
  }
  const star = getEvent("shootingStar");
  if (star.until > now) {
    const p = reduce ? 0.5 : (now - star.startAt) / star.dur;
    const sx = Math.round(HOME_W + gw * 0.15 + p * gw * 0.6);
    const sy = Math.round(-viewOffset() + 2 + p * 5);
    ctx.fillStyle = PAL.w;
    ctx.fillRect(sx, sy, 1, 1);
    ctx.fillStyle = "rgba(255,255,255,.5)";
    ctx.fillRect(sx - 1, sy - 1, 1, 1);
    ctx.fillRect(sx - 2, sy - 2, 1, 1);
  }
  const leaves = getEvent("leafFall");
  if (leaves.until > now && gw >= 8 && !reduce) {
    const p = (now - leaves.startAt) / leaves.dur;
    const cols = ["#b06a2a", "#d98e3a", "#8a5a28"];
    for (let i = 0; i < 3; i++) {
      const lx = gx + 6 + ((i * 37 + Math.floor(p * 30)) % Math.max(1, gw - 12));
      const ly = 2 + ((p * 16 + i * 0.31) % 17);
      ctx.fillStyle = cols[i % 3];
      ctx.fillRect(Math.round(lx) + (Math.floor(p * 8 + i) % 2), Math.round(ly), 1, 1);
    }
  }
}

// what's on the monitor: the screen reflects whatever the bread is doing —
// a terminal for bash, red/green diffs for edit, a highlight stepping down
// while reading, lines appearing as they're written, a sweeping highlight for
// search, a spinning globe for web fetches, the reply streaming by while
// talking, plain code between tools, and a red X when something fails
function drawMonitorScreen(ctx, engine, now, yOff) {
  const sx = stationX() + 3, sy = MONITOR_Y + 1 + yOff, sw = 10, sh = 7;
  ctx.fillStyle = PAL.K;
  ctx.fillRect(sx, sy, sw, sh);
  const reduce = mqReduce.matches;
  const blinkOn = reduce || Math.floor(now / 400) % 2 === 0;

  if (now < engine.errorUntil) {           // a tool failed: big red X, briefly
    ctx.fillStyle = PAL.R;
    for (let i = 0; i < sh - 2; i++) {
      ctx.fillRect(sx + 1 + i, sy + 1 + i, 1, 1);
      ctx.fillRect(sx + sw - 2 - i, sy + 1 + i, 1, 1);
    }
    return;
  }

  const sc = engine.computeScene(now);
  if (sc === "sleep") {                    // snoozing with him: dark screen, amber LED
    ctx.fillStyle = PAL.y;
    ctx.fillRect(sx + sw - 2, sy + sh - 2, 1, 1);
    return;
  }
  const kind = engine.toolKindNow();
  const scroll = engine.screenScroll;
  // a game on the desk PC outranks everything but an error; otherwise idle →
  // screensaver, working → the tool's screen, thinking → plain code
  const gaming = engine.act?.outing && engine.act.type === "deskgame" && engine.act.phase === "doing";
  const mode = gaming ? "game" : kind || (sc === "talking" ? "text" : engine.agentRunning ? "code" : "saver");

  if (mode === "bash") {                   // terminal: prompt ticks + output
    for (let i = 0; i < 4; i++) {
      const ly = sy + 1 + ((i + scroll) % (sh - 1));
      if (i % 3 === 0) {                   // prompt line: bright tick + command
        ctx.fillStyle = PAL.w; ctx.fillRect(sx + 1, ly, 1, 1);
        ctx.fillStyle = PAL.q; ctx.fillRect(sx + 3, ly, 2 + ((i * 7 + scroll * 2) % (sw - 5)), 1);
      } else {                             // output
        ctx.fillStyle = PAL.g; ctx.fillRect(sx + 2, ly, 3 + ((i * 3 + scroll) % (sw - 4)), 1);
      }
    }
    if (blinkOn) { ctx.fillStyle = PAL.w; ctx.fillRect(sx + 1, sy + sh - 2, 2, 1); }
  } else if (mode === "edit") {            // diffs: green additions, red deletions
    for (let i = 0; i < 4; i++) {
      const ly = sy + 1 + ((i + scroll) % (sh - 1));
      const plus = i % 2 === 0;
      const indent = plus ? 1 : 2;
      ctx.fillStyle = plus ? PAL.l : PAL.R;
      ctx.fillRect(sx + indent, ly, Math.min((plus ? 5 : 4) + ((i + scroll) % 3), sw - indent - 1), 1);
    }
    if (blinkOn) { ctx.fillStyle = PAL.w; ctx.fillRect(sx + sw - 3, sy + sh - 2, 2, 1); }
  } else if (mode === "read") {            // a document, highlight stepping down
    const hl = reduce ? 2 : Math.floor(now / 900) % 5;
    for (let i = 0; i < 5; i++) {
      ctx.fillStyle = i === hl ? PAL.f : PAL.g;
      ctx.fillRect(sx + 1, sy + 1 + i, 4 + ((i * 7) % 4), 1);
    }
  } else if (mode === "write") {           // lines type themselves out
    const n = reduce ? 5 : 1 + (Math.floor(now / 450) % 5);
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = PAL.v;
      ctx.fillRect(sx + 1, sy + 1 + i, 3 + ((i * 7 + 2) % 5), 1);
    }
    const lw = 3 + (((n - 1) * 7 + 2) % 5);
    if (blinkOn) { ctx.fillStyle = PAL.w; ctx.fillRect(sx + 1 + lw, sy + n, 1, 1); }
  } else if (mode === "search") {          // highlight sweeps down and back up
    for (let i = 0; i < 5; i++) {
      ctx.fillStyle = PAL.g;
      ctx.fillRect(sx + 1, sy + 1 + i, 4 + ((i * 5) % 4), 1);
    }
    const p = reduce ? 2 : Math.floor(now / 420) % 8;
    const hl = p < 5 ? p : 8 - p;
    ctx.fillStyle = PAL.y;
    ctx.fillRect(sx + 1, sy + 1 + hl, 5 + ((hl * 5) % 4), 1);
  } else if (mode === "web") {             // a globe, meridian spinning
    const cx = sx + 4, cy = sy + 3;
    ctx.fillStyle = PAL.u;
    for (const [dx, dy] of GLOBE_RING) ctx.fillRect(cx + dx, cy + dy, 1, 1);
    ctx.fillRect(cx - 2, cy, 5, 1);                       // equator
    const mx = reduce ? 0 : Math.round(2 * Math.sin(now / 700));
    const mh = Math.round(Math.sqrt(Math.max(0, 4 - mx * mx)));
    ctx.fillStyle = PAL.l;
    ctx.fillRect(cx + mx, cy - mh, 1, mh * 2 + 1);       // meridian
    if (blinkOn) { ctx.fillStyle = PAL.y; ctx.fillRect(sx + sw - 2, sy + 1, 1, 1); }  // signal
  } else if (mode === "text") {            // the reply streaming by
    const sp = reduce ? 0 : Math.floor(now / 130);
    for (let i = 0; i < 4; i++) {
      const ly = sy + 1 + ((i + sp) % (sh - 1));
      ctx.fillStyle = i % 2 === 0 ? PAL.b : PAL.B;
      ctx.fillRect(sx + 1, ly, 3 + ((i * 7 + sp * 2) % (sw - 4)), 1);
    }
    if (blinkOn) { ctx.fillStyle = PAL.w; ctx.fillRect(sx + sw - 3, sy + sh - 2, 2, 1); }
  } else if (mode === "game") {            // he's gaming: a tiny space shooter
    const ph = reduce ? 0.3 : (now % 2600) / 2600;
    const tri = reduce ? 0.5 : Math.abs(((now / 1500) % 2) - 1);   // the formation slides
    const fx = sx + 1 + Math.round(tri * 2);
    const hit = ph >= 0.72 && ph < 0.9;                             // the middle invader is down
    for (let i = 0; i < 3; i++) {
      if (i === 1 && (hit || (ph >= 0.9 && (engine.frame || 0) % 2))) continue;   // down, then respawns blinking
      ctx.fillStyle = PAL.s;
      ctx.fillRect(fx + i * 2, sy + 1, 2, 1);
      ctx.fillRect(fx + i * 2 + (i % 2), sy + 2, 1, 1);             // a skittering leg
    }
    ctx.fillStyle = PAL.l;
    ctx.fillRect(fx + 1, sy + 5, 3, 1);                             // his ship
    if (!reduce) {
      if (ph >= 0.6 && ph < 0.72) {                                 // laser away
        ctx.fillStyle = PAL.q;
        ctx.fillRect(fx + 2, sy + 3, 1, 2);
      } else if (hit && ph < 0.84) {                                // and the hit
        ctx.fillStyle = PAL.y;
        ctx.fillRect(fx + 1, sy + 1, 1, 1); ctx.fillRect(fx + 3, sy + 1, 1, 1); ctx.fillRect(fx + 2, sy, 1, 1);
        ctx.fillStyle = PAL.w; ctx.fillRect(fx + 2, sy + 2, 1, 1);
      }
    }
  } else if (mode === "saver") {           // idle: a bouncing logo on the dark screen
    const lx = sx + 1 + (reduce ? 3 : Math.floor(now / 240) % (sw - 4));
    const ly = sy + 1 + (reduce ? 2 : Math.floor(now / 320) % (sh - 3));
    ctx.fillStyle = PAL.y;
    ctx.fillRect(lx, ly, 3, 2);
  } else {                                 // code: the default at-work screen
    for (let i = 0; i < 3; i++) {
      const ly = sy + 1 + ((i + scroll) % (sh - 1));
      const indent = i % 2 ? 2 : 1;
      const lw = 2 + ((i * 5 + scroll * 3) % (sw - indent - 2));
      ctx.fillStyle = i % 2 === 0 ? PAL.g : PAL.l;
      ctx.fillRect(sx + indent, ly, lw, 1);
    }
    if (blinkOn) { ctx.fillStyle = PAL.w; ctx.fillRect(sx + sw - 3, sy + sh - 2, 2, 1); }
  }
}

// ---------- bubble ----------
let bubbleTimer = null;
function showBubble(text) {
  if (!bubbleEl) return;
  bubbleEl.textContent = text;
  // the bubble rides above wherever he is standing (CSS centres it on this x)
  // the camera offset matters on narrow screens, and in the tall expanded view
  // it sits just over his head rather than above the whole stage
  bubbleEl.style.left = `${(Math.round(engine.xF - CAM_X) + 9) * SCALE}px`;
  bubbleEl.style.bottom = isExpanded() ? `${(ROOM_H - BREAD_Y - Math.round(engine.yOff) + 2) * SCALE}px` : "";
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
// Companion and pixel mode are tied (2026-12-28, Rob): the pet only exists
// inside pixel mode — off means office vibes, busy-status line and all.
// The stored preference survives, so toggling pixel mode back restores it.
export function companionActive() {
  return isBreadEnabled() && isPixelMode();
}
function applyCompanion() {
  document.body.classList.toggle("bread-on", companionActive());
  window.dispatchEvent(new CustomEvent("piweb-bread", { detail: companionActive() }));
}
export function setBreadEnabled(on) {
  try { localStorage.setItem(BREAD_KEY, on ? "1" : "0"); } catch {}
  applyCompanion();
}

export function initPet({ remember = false } = {}) {
  applyCompanion();
  window.addEventListener("piweb-pixel-mode", applyCompanion);
  engine = new BreadEngine();
  engine.onRender = render;
  engine.onBubble = showBubble;

  const row = el("div", "pet-row");
  row.id = "pet-row";
  row.title = "";
  stageEl = el("div", "pet-stage");
  canvas = document.createElement("canvas");
  canvas.id = "pet-canvas";
  canvas.height = CANVAS_H;
  syncStageWidth();
  ctx = canvas.getContext("2d");
  canvas.title = "unimpressed."; // body-agnostic: the editor may give him a non-bread body
  canvas.style.touchAction = "none"; // drag-to-throw must not scroll the page
  initDragToys(); // tap = poke, drag = throw (the old click listener is replaced)
  bubbleEl = el("div", "pet-bubble");
  stageEl.appendChild(canvas);
  stageEl.appendChild(bubbleEl);
  row.appendChild(stageEl);

  // The stage band sits directly above #composer-row: the composer's top edge
  // is the floor he walks on (T16). Inside #composer-wrap so the transient
  // todos/busy/queue strips keep their place between band and input.
  $("#composer-wrap").insertBefore(row, $("#composer-row"));

  // the band is as wide as the composer; a ResizeObserver catches layout,
  // resizes and the pixel-mode tie-in making (or hiding) the band
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(syncStageWidth).observe(stageEl);
  window.addEventListener("resize", syncStageWidth);
  window.addEventListener("piweb-pixel-mode", syncStageWidth);

  if (remember) {
    engine.remembers = true;
    syncStageWidth();
    restoreWhere();
    window.addEventListener("pagehide", saveWhere);
    // phones can drop a background tab without another word
    document.addEventListener("visibilitychange", () => { if (document.hidden) saveWhere(); });
  }
  engine.start();
  render();
  window.__bread = engine; // dev/testing hook: drive scenes from the console

  // Display mode (petmode.js): Expanded grows the view + management panel;
  // Focus hides the diorama and suspends the engine — state, XP and position
  // are untouched, and restoring is instant. One engine, one loop, always.
  window.addEventListener("piweb-petmode", (e) => {
    syncStageWidth();
    if (!engine) return;
    const m = e.detail || getPetMode();
    if (m === "focus") engine.stop();
    else { engine.start(); render(); }
  });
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
    case "compaction_end": engine.onCompactEnd(Boolean(ev.aborted)); break;
    case "error": engine.onError(); break;
  }
}

// ---------- the chat link (chatlink.js) ----------
export function petListen() { engine?.listen(); }

// a message went out: "send" starts a run, "steer"/"queue" join one
export function petMail(kind) {
  if (!engine || !companionActive()) return;
  engine.wake();
  engine.listenUntil = 0;
  engine.mailAt = Date.now();
  if (kind !== "queue") engine.hopSmall();
}
export function petStopped() { if (engine?.agentRunning) engine.outcome = "stopped"; }

// What Pi is doing, as he sees it: the newest running tool, or writing.
export function companionWork() {
  if (!engine) return null;
  const [id, t] = [...engine.activeTools].pop() || [];
  return { id, tool: t?.name, args: t?.args, count: engine.activeTools.size,
    writing: Date.now() - engine.lastStreamAt < 1500, outcome: engine.outcome };
}

// The server's word on whether a run is up. Events normally keep him in step;
// this covers what they can't: a page opened mid-run (straight to the desk, he's
// been there a while) and a run that ended while the connection was down.
// Switching session goes through here too, and is deliberately not an event in
// his life: idle to idle he carries on with whatever he was doing, and otherwise
// he walks to or from the desk. Only the old session's run details are dropped.
let synced = false, syncedSession = null;
export function petSync(busy, session = syncedSession) {
  if (!engine) return;
  const switched = synced && session !== syncedSession;
  syncedSession = session;
  if (switched) {
    engine.activeTools.clear(); engine.workStart = null;
    engine.mailAt = 0;
  }
  if (busy && !engine.agentRunning) {
    if (!synced && !engine.resumed) engine.standAt(sitX(), 1);
    engine.onAgentStart();
  } else if (!busy && engine.agentRunning) {
    engine.agentRunning = false; engine.workStart = null; engine.errand = null;
    engine.activeTools.clear();
    engine.outcome = "done"; engine.mailAt = 0;
    engine.homeReturnAt = Date.now() + 2500;
  }
  if (switched) engine.outcome = null;   // how the other session's run went
  synced = true;
}

// Another session finished in the background: post for him.
export function petPost() {
  if (!engine || !companionActive()) return;
  engine.wake();
  engine.emitBubble(pick(["post's here.", "letter for you.", "that other one's done."]));
}
