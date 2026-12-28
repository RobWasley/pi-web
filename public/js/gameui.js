// Pixel-mode game UI: the sidebar-footer HUD row and the RPG status modal.
// Presentation only — all progression lives in game.js and accrues
// regardless of pixel mode; this layer renders exclusively inside it.
import { $, el } from "./dom.js";
import { isPixelMode } from "./pixel.js";
import { getGameState, xpProgress, rankName } from "./game.js";

let hud, hudFill, hudLabel, overlay, panel;

export function initGameUI() {
  buildHud();
  buildModal();
  syncVisibility();
  window.addEventListener("piweb-pixel-mode", syncVisibility);
  window.addEventListener("piweb-xp", renderHUD);
  renderHUD();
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
  const bar = el("span", "hud-bar");
  hudFill = el("span", "hud-fill");
  bar.appendChild(hudFill);
  hudLabel = el("span", "hud-label");
  hud.append(bar, hudLabel);
  hud.onclick = openGameModal;
  const footer = $("#sidebar-footer");
  footer.insertBefore(hud, footer.firstChild);
}

function renderHUD() {
  if (!hud) return;
  const st = getGameState();
  const p = xpProgress(st.xp);
  hudFill.style.width = `${pct(p.into, p.req)}%`;
  hudLabel.textContent = `LV ${p.level} · ${rankName(p.level)}`;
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
  row("Achievements", `${Object.keys(st.achievements).length} unlocked`);
  body.appendChild(rows);

  panel.appendChild(body);
  overlay.classList.remove("hidden");
}