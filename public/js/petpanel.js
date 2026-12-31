// Companion management panel — the Expanded mode's control surface.
// Four sections: World (what the companion is doing + the room's readings),
// Decor (unlocked cosmetics), Trophies (the EXISTING level/XP/achievement
// state, reused — never a second progression system) and Journal (the
// bounded activity log). Presentation only: all state lives in pet.js,
// game.js, env.js, telemetry.js and journal.js.
//
// The panel is visible only in Expanded mode (body.pet-expanded, CSS-gated);
// its refresh timer runs only while that mode is active, so Compact and Focus
// pay nothing for it.
import { $, el } from "./dom.js";
import { getPetMode, setPetMode } from "./petmode.js";
import { companionActivity } from "./pet.js";
import { getLightPreview, setLightPreview, timeBand, season, getLighting } from "./env.js";
import { getWeather, weatherKind, getWeatherLocation } from "./weather.js";
import { getTelemetry, isTelemetryStale } from "./telemetry.js";
import { getGameState, getAchievements, xpProgress, rankName,
  COSMETICS, cosmeticUnlocked, getDecorSelected, setDecorSelected } from "./game.js";
import { getJournal, clearJournal } from "./journal.js";
import { drawBadge } from "./gameui.js";

const SCENE_WORDS = {
  idle: "pottering about", thinking: "thinking", talking: "listening",
  working: "working", sleep: "asleep", tidy: "tidying up", happy: "quietly pleased",
  error: "smug about that", surprised: "startled", annoyed: "poked",
};
const ACT_WORDS = {
  feedFish: "feeding the fish", pace: "pacing", tendPlants: "tending the plants",
  windowWatch: "watching the window", doodle: "doodling", coffeeBreak: "on a coffee break",
  flop: "having a flop", stretch: "stretching", fishWatch: "fish-watching", snack: "snacking",
  carryBox: "carrying a box out",
};

let panelEl, bodyEl, tabBtns = {}, activeTab = "world";
let furnitureNote = null;   // { zone, at }
let refreshTimer = null;

export function initPetPanel() {
  const row = $("#pet-row");
  if (!row) return;
  panelEl = el("div");
  panelEl.id = "pet-panel";

  const tabs = el("div", "panel-tabs");
  for (const [id, label] of [["world", "World"], ["decor", "Decor"], ["trophies", "Trophies"], ["journal", "Journal"]]) {
    const b = el("button", "panel-tab", label);
    b.type = "button";
    b.setAttribute("aria-label", `${label} section`);
    b.onclick = () => showTab(id);
    tabs.appendChild(b);
    tabBtns[id] = b;
  }
  const collapse = el("button", "panel-collapse", "⤡ collapse");
  collapse.type = "button";
  collapse.title = "Back to the compact strip";
  collapse.setAttribute("aria-label", "Collapse companion to compact mode");
  collapse.onclick = () => setPetMode("compact");
  tabs.appendChild(collapse);

  bodyEl = el("div", "panel-body");
  panelEl.append(tabs, bodyEl);
  row.appendChild(panelEl);

  window.addEventListener("piweb-furniture", (e) => {
    furnitureNote = { zone: e.detail?.zone, at: Date.now() };
    if (activeTab === "world" && getPetMode() === "expanded") renderWorld();
  });
  window.addEventListener("piweb-journal", () => { if (activeTab === "journal" && getPetMode() === "expanded") renderJournal(); });
  window.addEventListener("piweb-decor", () => { if (getPetMode() === "expanded") renderDecor(); });
  window.addEventListener("piweb-xp", () => { if (activeTab === "trophies" && getPetMode() === "expanded") renderTrophies(); });
  window.addEventListener("piweb-telemetry", () => { if (activeTab === "world" && getPetMode() === "expanded") renderWorld(); });

  // Refresh only while the panel is actually on screen
  const ensure = () => {
    const want = getPetMode() === "expanded" && companionVisible();
    if (want && !refreshTimer) { refreshTimer = setInterval(renderActive, 1500); renderActive(); }
    else if (!want && refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
  };
  window.addEventListener("piweb-petmode", ensure);
  window.addEventListener("piweb-bread", ensure);
  document.addEventListener("visibilitychange", ensure);
  ensure();
}

function companionVisible() {
  try { return document.body.classList.contains("bread-on"); } catch { return false; }
}

export function openPanelTab(tab) {
  if (tabBtns[tab]) showTab(tab);
}

function showTab(id) {
  activeTab = id;
  for (const [k, b] of Object.entries(tabBtns)) b.classList.toggle("active", k === id);
  renderActive();
}

function renderActive() {
  if (activeTab === "world") renderWorld();
  else if (activeTab === "decor") renderDecor();
  else if (activeTab === "trophies") renderTrophies();
  else if (activeTab === "journal") renderJournal();
}

// ---------- World ----------
function kv(label, value) {
  const r = el("div", "panel-kv");
  r.append(el("span", "panel-k", label), el("span", "panel-v", value));
  return r;
}

function renderWorld() {
  bodyEl.innerHTML = "";
  const wrap = el("div", "panel-world");

  const act = companionActivity();
  const light = getLighting();
  const w = getWeather();
  const wk = weatherKind(w);
  const band = light.preview ? getLightPreview() : timeBand();

  wrap.appendChild(kv("Activity", act ? `${SCENE_WORDS[act.scene] || act.scene}${act.act ? " — " + (ACT_WORDS[act.act] || act.act) : ""}` : "—"));
  wrap.appendChild(kv("Room", act ? act.room : "—"));
  wrap.appendChild(kv("Time of day", band + (light.preview ? " (preview)" : "")));
  wrap.appendChild(kv("Weather", wk ? `${wk}${w.temp != null ? ` · ${w.temp}°C` : ""}${w.wind != null ? ` · wind ${w.wind}` : ""} · ${getWeatherLocation().name}` : "unknown (offline)"));
  wrap.appendChild(kv("Season", season()));

  // lighting preview — returns to automatic tracking when set back to Auto
  const prev = el("label", "panel-prev");
  prev.appendChild(el("span", "panel-k", "Lighting preview"));
  const sel = el("select");
  for (const [v, label] of [["", "Auto (now)"], ["morning", "Morning"], ["day", "Day"], ["evening", "Evening"], ["night", "Night"]]) {
    const o = el("option", null, label); o.value = v; sel.appendChild(o);
  }
  sel.value = getLightPreview() || "";
  sel.onchange = () => setLightPreview(sel.value || null);
  prev.appendChild(sel);
  wrap.appendChild(prev);

  // server health (read-only telemetry; unknown states stay unknown)
  const t = getTelemetry();
  const stale = isTelemetryStale();
  const health = el("div", "panel-health");
  health.appendChild(el("div", "panel-sec-title", "Server"));
  if (!t) {
    health.appendChild(el("div", "panel-note", "Telemetry unavailable — the companion shows nothing rather than guessing."));
  } else {
    if (stale) health.appendChild(el("div", "panel-note", "Last reading is stale — values may be out of date."));
    if (Array.isArray(t.gpus) && t.gpus.length) {
      for (const g of t.gpus) {
        health.appendChild(kv(`GPU ${g.index ?? "?"}`,
          `${g.name ?? ""} · ${g.utilPct != null ? g.utilPct + "%" : "?"} util · ${g.tempC != null ? g.tempC + "°C" : "?"} · ${g.memUsedMb != null ? `${g.memUsedMb}/${g.memTotalMb} MB` : "?"}`));
      }
    } else {
      health.appendChild(kv("GPUs", "unavailable (no nvidia-smi or probe failed)"));
    }
    health.appendChild(kv("CPU", t.cpuPct != null ? `${t.cpuPct}%` : "unknown (first sample pending)"));
    health.appendChild(kv("Memory", t.mem ? `${t.mem.usedPct}% of ${t.mem.totalMb} MB` : "unknown"));
    health.appendChild(kv("Agent runs", t.runs != null ? String(t.runs) : "unknown"));
    health.appendChild(kv("MCP health", "unknown — the SDK does not expose connection state"));
  }
  wrap.appendChild(health);

  // furniture detail (set by clicking an object in the world)
  if (furnitureNote && Date.now() - furnitureNote.at < 30000) {
    const d = el("div", "panel-furn");
    d.appendChild(el("div", "panel-sec-title", `You tapped the ${furnitureNote.zone}`));
    d.appendChild(el("div", "panel-note", furnitureDetail(furnitureNote.zone)));
    wrap.appendChild(d);
  }

  bodyEl.appendChild(wrap);
}

function furnitureDetail(zone) {
  const t = getTelemetry();
  switch (zone) {
    case "fan": {
      if (!t || !Array.isArray(t.gpus) || !t.gpus.length) return "The fan rests — no GPU reading to react to.";
      const g = t.gpus.reduce((a, b) => ((b.utilPct ?? 0) > (a.utilPct ?? 0) ? b : a));
      return `Spinning with the GPU load: ${g.utilPct != null ? g.utilPct + "%" : "?"} util, ${g.tempC != null ? g.tempC + "°C" : "?"}. It coasts down slowly so it never flickers.`;
    }
    case "net":
      return "The network light reports MCP connection health. The SDK doesn't expose it, so it stays honestly unknown — it never claims a connection it can't measure.";
    case "fish": return "The fish darts when tapped. He feeds it himself now and then.";
    case "tv": return "A little sunset on a CRT. Static when poked.";
    case "fire": return "The fireplace keeps the room warm through the night.";
    case "cooler": return "Fizzy water — the office treat.";
    case "bed": return "His bed. Naps are capped and he grumbles if you wake him.";
    default: return "The room answers.";
  }
}

// ---------- Decor ----------
const SLOT_LABELS = { rug: "Rugs", lamp: "Lamps", plant: "Plants", shelf: "Shelf", garden: "Garden", trophy: "Trophy display" };

function renderDecor() {
  bodyEl.innerHTML = "";
  const sel = getDecorSelected();
  for (const slot of Object.keys(SLOT_LABELS)) {
    bodyEl.appendChild(el("div", "panel-sec-title", SLOT_LABELS[slot]));
    const grid = el("div", "panel-decor-grid");
    for (const item of COSMETICS.filter((c) => c.slot === slot)) {
      const unlocked = cosmeticUnlocked(item);
      const b = el("button", `panel-decor-item${sel[slot] === item.id ? " selected" : ""}${unlocked ? "" : " locked"}`);
      b.type = "button";
      b.textContent = item.name;
      b.disabled = !unlocked;
      b.title = unlocked
        ? (sel[slot] === item.id ? "In place" : "Click to place")
        : unlockText(item);
      if (unlocked) b.onclick = () => { setDecorSelected(slot, item.id); renderDecor(); };
      grid.appendChild(b);
    }
    bodyEl.appendChild(grid);
  }
  bodyEl.appendChild(el("div", "panel-note", "Cosmetics unlock with the levels and achievements you already earn — nothing new to grind. Positions never move, so the room keeps working exactly as before."));
}

function unlockText(item) {
  if (item.unlock?.level) return `Unlocks at level ${item.unlock.level}`;
  if (item.unlock?.achievement) {
    const a = getAchievements().find((x) => x.id === item.unlock.achievement);
    return `Unlocks with the “${a ? a.name : item.unlock.achievement}” achievement`;
  }
  return "";
}

// ---------- Trophies ----------
function renderTrophies() {
  bodyEl.innerHTML = "";
  const st = getGameState();
  const p = xpProgress(st.xp);
  const head = el("div", "panel-trophy-head");
  head.append(
    el("span", "panel-trophy-lv", `LV ${p.level}`),
    el("span", "panel-trophy-rank", rankName(p.level)),
  );
  bodyEl.appendChild(head);
  const bar = el("div", "panel-xpbar");
  const fill = el("span", "panel-xpfill");
  fill.style.width = `${Math.min(100, Math.round((p.into / p.req) * 100))}%`;
  bar.appendChild(fill);
  bodyEl.appendChild(bar);
  bodyEl.appendChild(el("div", "panel-note", `${st.xp} XP — ${p.into}/${p.req} to Lv ${p.level + 1}`));

  const ACH = getAchievements();
  const n = Object.keys(st.achievements).length;
  bodyEl.appendChild(el("div", "panel-sec-title", `Trophies ${n}/${ACH.length}`));
  const grid = el("div", "panel-ach-grid");
  for (const a of ACH) {
    const at = st.achievements[a.id];
    const cell = el("div", `panel-ach-cell${at ? "" : " locked"}`);
    cell.title = at ? `${a.name} — ${a.desc}` : "??? — still hidden";
    cell.appendChild(drawBadge(a.grid, 24));
    grid.appendChild(cell);
  }
  bodyEl.appendChild(grid);
  const disp = getDecorSelected().trophy;
  bodyEl.appendChild(el("div", "panel-note",
    disp === "trophy_shelf"
      ? "Your trophies are on the shelf above the bed at home. Choose the display in Decor."
      : "Unlock the trophy shelf (Kernel Lord achievement) and display it from the Decor tab."));
}

// ---------- Journal ----------
function renderJournal() {
  bodyEl.innerHTML = "";
  const head = el("div", "panel-journal-head");
  head.appendChild(el("span", "panel-sec-title", "Journal"));
  const clear = el("button", "panel-journal-clear", "clear");
  clear.type = "button";
  clear.title = "Clear the journal (companion progress is untouched)";
  let armed = 0;
  clear.onclick = () => {
    if (Date.now() > armed) {
      armed = Date.now() + 4000;
      clear.textContent = "click again to clear";
      setTimeout(() => { clear.textContent = "clear"; }, 4000);
      return;
    }
    clearJournal();
    renderJournal();
  };
  head.appendChild(clear);
  bodyEl.appendChild(head);

  const list = el("div", "panel-journal-list");
  const entries = getJournal();
  if (!entries.length) {
    list.appendChild(el("div", "panel-note", "Nothing logged yet — the journal fills as the day happens."));
  }
  for (const e of entries) {
    const row = el("div", "panel-journal-row");
    const d = new Date(e.t);
    const when = `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
    row.append(el("span", "panel-journal-time", when), el("span", "panel-journal-text", e.text));
    list.appendChild(row);
  }
  bodyEl.appendChild(list);
  bodyEl.appendChild(el("div", "panel-note", `Last ${getJournal().length} of at most 60 entries. Generated from real events — never contains conversation contents.`));
}