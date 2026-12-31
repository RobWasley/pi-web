// Pixel-mode game UI: the sidebar-footer HUD row and the RPG status modal.
// Presentation only — all progression lives in game.js and accrues
// regardless of pixel mode; this layer renders exclusively inside it.
import { $, el } from "./dom.js";
import { isPixelMode } from "./pixel.js";
import { getGameState, xpProgress, rankName, getAchievements, flameGrid } from "./game.js";
import { sndClick, sndLevelUp, sndAchievement, sndStreak } from "./sound.js";
import { companionActive } from "./pet.js";
import { setPetMode } from "./petmode.js";
import { openPanelTab } from "./petpanel.js";

let hud, hudFill, hudLabel, overlay, panel;
let hudFlame, hudFlameCanvas, hudFlameCount, hudFlameTier = null;

export function initGameUI() {
  buildHud();
  buildModal();
  syncVisibility();
  window.addEventListener("piweb-pixel-mode", syncVisibility);
  window.addEventListener("piweb-xp", onXp);
  window.addEventListener("piweb-achievement", onAchievement);
  renderHUD();
}

function onXp(e) {
  renderHUD();
  const d = e.detail;
  // Presentation is pixel-mode only; the engine keeps accruing underneath.
  if (d.leveledUp && isPixelMode()) {
    sndLevelUp();
    showToast("LEVEL UP", `Lv ${d.level} — ${rankName(d.level)}`, "level");
    confetti();
    window.dispatchEvent(new CustomEvent("piweb-celebrate"));
  }
}

// ---- badges: 8×8 char-art grids rendered to canvas (T9) ----
const BADGE_PAL = { o: "#10121f", b: "#00e436", w: "#ffec27", p: "#ff77a8", c: "#29adff" };
export function drawBadge(grid, px) {
  const cv = document.createElement("canvas");
  cv.width = 8; cv.height = 8;
  cv.className = "game-badge";
  cv.style.width = cv.style.height = `${px}px`;
  const x = cv.getContext("2d");
  grid.forEach((row, y) => [...row].forEach((ch, xx) => {
    if (ch === "." || ch === " ") return;
    x.fillStyle = BADGE_PAL[ch] || BADGE_PAL.b;
    x.fillRect(xx, y, 1, 1);
  }));
  return cv;
}

// ---- toasts (level-up, achievements; streaks reuse this later) ----
let toastWrap;
function showToast(title, body, kind, badge) {
  if (!toastWrap) {
    toastWrap = el("div");
    toastWrap.id = "toast-wrap";
    document.body.appendChild(toastWrap);
  }
  const t = el("div", `toast toast-${kind || "info"}${badge ? " toast-with-badge" : ""}`);
  if (badge) {
    const bw = el("div", "toast-badge");
    bw.appendChild(drawBadge(badge, 40));
    t.appendChild(bw);
  }
  const tx = el("div", "toast-text");
  tx.appendChild(el("div", "toast-title", title));
  if (body) tx.appendChild(el("div", "toast-body", body));
  t.appendChild(tx);
  toastWrap.appendChild(t);
  requestAnimationFrame(() => t.classList.add("show"));
  setTimeout(() => {
    t.classList.remove("show");
    setTimeout(() => t.remove(), 300);
  }, 4200);
}

// ---- pixel confetti: axis-aligned squares raining from the top ----
function confetti() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const wrap = el("div");
  wrap.id = "confetti-wrap";
  const colors = ["#00e436", "#ffec27", "#29adff", "#ff77a8", "#ff8a3d"];
  const parts = [];
  for (let i = 0; i < 44; i++) {
    const s = el("span", "cf");
    const size = 4 + Math.floor(Math.random() * 4);
    s.style.width = s.style.height = `${size}px`;
    s.style.left = `${Math.random() * 100}%`;
    s.style.background = colors[i % colors.length];
    wrap.appendChild(s);
    parts.push({ el: s, x: 0, y: -24 - Math.random() * 120, vy: 2 + Math.random() * 3, vx: (Math.random() - 0.5) * 1.6 });
  }
  document.body.appendChild(wrap);
  let last = performance.now();
  const t0 = last;
  function frame(now) {
    const dt = Math.min(32, now - last) / 16;
    last = now;
    let alive = false;
    for (const p of parts) {
      p.vy += 0.12 * dt;
      p.y += p.vy * dt;
      p.x += p.vx * dt;
      if (p.y < innerHeight + 20) alive = true;
      p.el.style.transform = `translate(${p.x}px, ${p.y}px)`;
      const fadeStart = innerHeight * 0.7;
      p.el.style.opacity = p.y > fadeStart ? String(Math.max(0, 1 - (p.y - fadeStart) / (innerHeight * 0.3))) : "1";
    }
    if (alive && now - t0 < 4000) requestAnimationFrame(frame);
    else wrap.remove();
  }
  requestAnimationFrame(frame);
}

function onAchievement(e) {
  const a = getAchievements().find((x) => x.id === e.detail.id);
  if (!a) return;
  showToast("ACHIEVEMENT UNLOCKED", `${a.name} — ${a.desc}`, "ach", a.grid);
  if (a.id.startsWith("streak_")) { confetti(); sndStreak(); }
  else sndAchievement();
  window.dispatchEvent(new CustomEvent("piweb-celebrate")); // pet happy wiggle
}

function syncVisibility() {
  hud.classList.toggle("hidden", !isPixelMode());
  if (!isPixelMode()) overlay.classList.add("hidden");
}

function pct(into, req) { return Math.min(100, Math.round((into / req) * 100)); }

function buildHud() {
  hud = el("div");
  hud.id = "game-hud";
  hud.className = "hidden";
  hudFlame = el("span", "hud-flame hidden");
  hudFlameCanvas = document.createElement("canvas");
  hudFlameCanvas.width = 8; hudFlameCanvas.height = 8;
  hudFlameCount = el("span", "hud-flame-count", "");
  hudFlame.append(hudFlameCanvas, hudFlameCount);
  const bar = el("span", "hud-bar");
  hudFill = el("span", "hud-fill");
  bar.appendChild(hudFill);
  hudLabel = el("span", "hud-label");
  hud.append(hudFlame, bar, hudLabel);
  hud.onclick = () => {
    sndClick();
    // The sidebar level indicator is the convenient door into the companion
    // management experience (Expanded mode ▸ Trophies). With the companion
    // off it falls back to the plain status sheet.
    if (isPixelMode() && companionActive()) {
      setPetMode("expanded");
      openPanelTab("trophies");
    } else openGameModal();
  };
  const footer = $("#sidebar-footer");
  footer.insertBefore(hud, footer.firstChild);
}

function renderHUD() {
  if (!hud) return;
  const st = getGameState();
  const p = xpProgress(st.xp);
  hudFill.style.width = `${pct(p.into, p.req)}%`;
  hudLabel.textContent = `LV ${p.level} · ${rankName(p.level)}`;
  // streak flame: hidden at 0, colour heats up with the tier
  const sc = st.streak.count;
  hudFlame.classList.toggle("hidden", sc < 1);
  if (sc >= 1) {
    const tier = sc >= 100 ? "c" : sc >= 30 ? "p" : sc >= 7 ? "w" : "b";
    if (tier !== hudFlameTier) {
      hudFlameTier = tier;
      const x = hudFlameCanvas.getContext("2d");
      x.clearRect(0, 0, 8, 8);
      flameGrid(tier).forEach((row, y) => [...row].forEach((ch, xx) => {
        if (ch === ".") return;
        x.fillStyle = BADGE_PAL[ch] || BADGE_PAL.b;
        x.fillRect(xx, y, 1, 1);
      }));
    }
    hudFlameCount.textContent = `×${sc}`;
  }
  hud.title = `${st.xp} XP — ${p.into}/${p.req} to Lv ${p.level + 1} (${rankName(p.level + 1)}) · streak ${st.streak.count} day${st.streak.count === 1 ? "" : "s"}`;
}

// ---- status modal (RPG character sheet) ----
function buildModal() {
  overlay = el("div");
  overlay.id = "game-overlay";
  overlay.className = "hidden";
  panel = el("div");
  panel.id = "game-modal";
  overlay.appendChild(panel);
  overlay.onclick = (e) => { if (e.target === overlay) closeGameModal(); };
  document.body.appendChild(overlay);
}

export function closeGameModal() { overlay.classList.add("hidden"); }

export function openGameModal() {
  const st = getGameState();
  const p = xpProgress(st.xp);
  panel.innerHTML = "";

  const head = el("div", "game-head");
  head.appendChild(el("span", "game-title", "STATUS"));
  const x = el("button", "game-close", "✕");
  x.onclick = closeGameModal;
  head.appendChild(x);
  panel.appendChild(head);

  const body = el("div", "game-body");
  body.appendChild(el("div", "game-lv", `LV ${p.level}`));
  body.appendChild(el("div", "game-rank", rankName(p.level)));
  const bar = el("div", "game-xpbar");
  const fill = el("span", "game-xpfill");
  fill.style.width = `${pct(p.into, p.req)}%`;
  bar.appendChild(fill);
  body.appendChild(bar);
  body.appendChild(el("div", "game-xptext",
    `${st.xp} XP — ${p.into}/${p.req} to Lv ${p.level + 1} (${rankName(p.level + 1)})`));

  const rows = el("div", "game-rows");
  const row = (k, v) => {
    const r = el("div", "game-row");
    r.append(el("span", "game-k", k), el("span", "game-v", String(v)));
    rows.appendChild(r);
  };
  row("Streak", `${st.streak.count} day${st.streak.count === 1 ? "" : "s"}`);
  row("Messages", st.msgs);
  row("Tool calls", st.tools);
  row("Forks", st.forks);
  row("Exports", st.exports);
  row("Compactions", st.compacts);
  row("@hints used", st.hints);
  body.appendChild(rows);

  // T9 trophy case: unlocked badges in colour, locked as dimmed silhouettes
  const ACH = getAchievements();
  const unlockedN = Object.keys(st.achievements).length;
  const achWrap = el("div", "game-ach");
  achWrap.appendChild(el("div", "game-ach-head", `TROPHIES ${unlockedN}/${ACH.length}`));
  const achGrid = el("div", "game-ach-grid");
  const achDetail = el("div", "game-ach-detail", "Click a badge for details.");
  for (const a of ACH) {
    const at = st.achievements[a.id];
    const cell = el("button", `game-ach-cell${at ? "" : " locked"}`);
    cell.type = "button";
    cell.title = at ? a.name : "???";
    cell.appendChild(drawBadge(a.grid, 40));
    cell.appendChild(el("span", "game-ach-name", at ? a.name : "???"));
    cell.onclick = () => {
      achDetail.textContent = at
        ? `${a.name} — ${a.desc} · unlocked ${new Date(at).toLocaleDateString("en-GB")}`
        : "??? — keep playing; this one is still hidden.";
    };
    achGrid.appendChild(cell);
  }
  achWrap.append(achGrid, achDetail);
  body.appendChild(achWrap);

  panel.appendChild(body);
  overlay.classList.remove("hidden");
}