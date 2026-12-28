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
  window.addEventListener("piweb-xp", onXp);
  renderHUD();
}

function onXp(e) {
  renderHUD();
  const d = e.detail;
  // Presentation is pixel-mode only; the engine keeps accruing underneath.
  if (d.leveledUp && isPixelMode()) {
    showToast("LEVEL UP", `Lv ${d.level} — ${rankName(d.level)}`, "level");
    confetti();
    window.dispatchEvent(new CustomEvent("piweb-celebrate"));
  }
}

// ---- toasts (level-up now; achievements/streaks reuse this) ----
let toastWrap;
function showToast(title, body, kind) {
  if (!toastWrap) {
    toastWrap = el("div");
    toastWrap.id = "toast-wrap";
    document.body.appendChild(toastWrap);
  }
  const t = el("div", `toast toast-${kind || "info"}`);
  t.appendChild(el("div", "toast-title", title));
  if (body) t.appendChild(el("div", "toast-body", body));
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