// Companion display modes — how much of the screen the diorama takes.
//   compact  (default) — the existing ~88px strip above the composer, plus a
//                        discreet expand control. Untouched look and feel.
//   expanded           — the strip grows into a taller world + the management
//                        panel (World / Decor / Trophies / Journal).
//   focus              — the diorama and its controls hide; the conventional
//                        busy-status line returns; the conversation reclaims
//                        the space. The companion's state is preserved and the
//                        engine is suspended (no canvas work while hidden).
// Per-browser preference (localStorage), same pattern as pixel mode and the
// companion toggle. The engine itself never moves here: pet.js owns the one
// BreadEngine and listens for the piweb-petmode event this module dispatches,
// so switching modes can never spawn a second instance or reset the character.
const MODE_KEY = "piweb-pet-mode";
export const MODES = ["compact", "expanded", "focus"];

// The pet studio picks its own view without changing the app's saved one.
let local = null;
export function useLocalPetMode(mode) { local = mode; }

export function getPetMode() {
  if (local) return local;
  try {
    const m = localStorage.getItem(MODE_KEY);
    return MODES.includes(m) ? m : "compact";
  } catch { return "compact"; }
}

export function setPetMode(mode) {
  if (!MODES.includes(mode)) return;
  if (local) local = mode;
  else try { localStorage.setItem(MODE_KEY, mode); } catch { /* full/blocked */ }
  applyPetMode();
  window.dispatchEvent(new CustomEvent("piweb-petmode", { detail: mode }));
}

// Apply the body classes. pet.js and style.css read these; nothing here
// touches the engine directly.
export function applyPetMode() {
  const m = getPetMode();
  const b = document.body.classList;
  b.toggle("pet-compact", m === "compact");
  b.toggle("pet-expanded", m === "expanded");
  b.toggle("pet-focus", m === "focus");
}

export function initPetMode() {
  applyPetMode();
  // Another tab changed the mode: follow it (same pattern as the sprite sync)
  window.addEventListener("storage", (e) => {
    if (e.key === MODE_KEY) { applyPetMode(); window.dispatchEvent(new CustomEvent("piweb-petmode", { detail: getPetMode() })); }
  });
}