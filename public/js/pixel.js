// Pixel mode — full pixel-art theme for the whole UI (fonts, palette,
// blocky chrome; gamification lands here too as it grows). Per-browser
// preference, same pattern as the companion: localStorage, default OFF,
// applied by toggling body.pixel-mode. CSS lives at the end of style.css.
import { gamePixelModeOn } from "./game.js";

const PIXEL_KEY = "piweb-pixel-mode";

export function isPixelMode() {
  try { return localStorage.getItem(PIXEL_KEY) === "1"; } catch { return false; }
}

export function setPixelMode(on) {
  try { localStorage.setItem(PIXEL_KEY, on ? "1" : "0"); } catch {}
  if (on) gamePixelModeOn();
  document.body.classList.toggle("pixel-mode", on);
  // Other modules (HUD, sound, pet celebrations) can listen for this
  window.dispatchEvent(new CustomEvent("piweb-pixel-mode", { detail: on }));
}

export function initPixel() {
  document.body.classList.toggle("pixel-mode", isPixelMode());
}