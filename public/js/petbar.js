// The companion's controls: hide / strip / house, plus the management panel.
// One bar in the row under the message box, so every button stays put whatever
// the companion is doing: the way back is always where the way in was, and
// "hide" can be undone from the same spot.
import { $, el } from "./dom.js";
import { getPetMode, setPetMode } from "./petmode.js";
import { isPanelOpen, setPanelOpen } from "./petpanel.js";
import { scroll, scrollDown } from "./scroll.js";

const VIEWS = [
  ["focus", "hide", "Hide the companion (he keeps his progress)"],
  ["compact", "strip", "One floor, following him about"],
  ["expanded", "house", "The whole house and garden"],
];

// The chat gets shorter or taller: keep the newest message in view if it was.
function resize(fn) {
  const stick = scroll.atBottom;
  fn();
  if (stick) requestAnimationFrame(() => scrollDown(true));
}

export function initPetBar() {
  const row = $("#stats-row");
  if (!row) return;
  const bar = el("div");
  bar.id = "pet-bar";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Companion view");
  const views = VIEWS.map(([mode, label, title]) => {
    const b = el("button", "pet-bar-btn", label);
    b.type = "button"; b.title = title; b.dataset.view = mode;
    b.onclick = () => resize(() => setPetMode(mode));
    bar.appendChild(b);
    return b;
  });
  const manage = el("button", "pet-bar-btn", "manage");
  manage.id = "pet-panel-btn";
  manage.type = "button";
  manage.title = "His room, decor, trophies, journal and settings";
  manage.setAttribute("aria-controls", "pet-panel");
  manage.onclick = () => resize(() => setPanelOpen(!isPanelOpen()));
  bar.appendChild(manage);
  row.appendChild(bar);

  const sync = () => {
    for (const b of views) b.setAttribute("aria-pressed", String(b.dataset.view === getPetMode()));
    manage.setAttribute("aria-expanded", String(isPanelOpen()));
  };
  window.addEventListener("piweb-petmode", sync);
  window.addEventListener("piweb-petpanel", sync);
  sync();
}
