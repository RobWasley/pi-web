// 8-bit blips via WebAudio — no samples, no network, just square waves.
// Default OFF (localStorage piweb-sound); toggle in Settings ▸ Appearance.
// The AudioContext is created lazily inside a user-gesture chain (send
// click, HUD click) to satisfy autoplay policy; stray calls while it is
// suspended simply stay silent.

import { isPixelMode } from "./pixel.js";

const SOUND_KEY = "piweb-sound";
let ctx = null;

function ac() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}

export function isSoundOn() {
  try { return localStorage.getItem(SOUND_KEY) === "1"; } catch { return false; }
}

export function setSoundOn(on) {
  try { localStorage.setItem(SOUND_KEY, on ? "1" : "0"); } catch {}
}

function blip(freq, t0, dur, vol = 0.04, type = "square") {
  // sound is a pixel-mode resident: silent in office mode regardless of the toggle
  if (!isSoundOn() || !isPixelMode()) return;
  const a = ac();
  if (!a) return;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.value = freq;
  const t = a.currentTime + t0;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}

function arp(freqs, step, dur, vol = 0.05, type = "square") {
  freqs.forEach((f, i) => blip(f, i * step, dur, vol, type));
}

export function sndClick() { blip(880, 0, 0.05, 0.03); }
export function sndSend() { arp([520, 780], 0.06, 0.08, 0.04); }
export function sndLevelUp() { arp([523, 659, 784, 1047], 0.09, 0.12, 0.05); }
export function sndAchievement() { arp([660, 880, 1320], 0.08, 0.1, 0.045, "triangle"); }
export function sndStreak() { arp([392, 523, 659, 880], 0.06, 0.09, 0.045, "triangle"); }
export function sndError() { blip(220, 0, 0.12, 0.05); blip(160, 0.1, 0.16, 0.05); }