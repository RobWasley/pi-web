// The companion's own settings: the Settings tab of his management panel. All
// per browser and applied straight away; nothing here needs a Save button.
// (Pixel mode, sound and the companion on/off switch are in the app's Settings.)
import { el, settingsRow } from "./dom.js";
import { PERSONALITIES, getPersonality, setPersonality } from "./pet.js";
import { getWeatherLocation, setWeatherLocation } from "./weather.js";
import { resetGame } from "./game.js";

export function companionSettings() {
  const wrap = el("div", "panel-settings");

  const pers = el("select"); pers.id = "set-personality";
  for (const [id, p] of Object.entries(PERSONALITIES)) {
    const o = el("option", null, p.label); o.value = id; pers.appendChild(o);
  }
  pers.value = getPersonality();
  pers.onchange = () => setPersonality(pers.value);
  wrap.appendChild(settingsRow("Personality", pers));

  // T35d: the garden's weather follows a place you choose (Open-Meteo, geocoded on save)
  const loc = el("input");
  loc.maxLength = 48; loc.placeholder = "town or city";
  loc.value = getWeatherLocation().name;
  const set = el("button", "set-action", "Set"); set.type = "button";
  const place = el("span", "panel-place"); place.append(loc, set);
  wrap.appendChild(settingsRow("Weather from", place));
  const note = el("div", "panel-note"); note.setAttribute("role", "status");
  const apply = async () => {
    set.disabled = true; note.textContent = "Looking up…";
    const hit = await setWeatherLocation(loc.value);
    set.disabled = false;
    if (hit) { loc.value = hit.name; note.textContent = `Weather now follows ${hit.name}.`; }
    else note.textContent = "No match for that. Try another spelling or a nearby town.";
  };
  set.onclick = apply;
  loc.onkeydown = (e) => { if (e.key === "Enter") apply(); };
  wrap.appendChild(note);

  // relative href: a body saved via a different address would not sync back here
  const studio = el("a", "set-action", "Open pet studio");
  studio.href = "pet-studio.html"; studio.target = "_blank"; studio.rel = "noopener";
  studio.title = "Pick a preset or draw your own body; saving it updates him here";
  wrap.appendChild(settingsRow("His look", studio));

  // T34: two-step arm/confirm instead of a blocking dialog
  const reset = el("button", "set-action danger", "Reset progress"); reset.type = "button";
  let armed = 0;
  reset.onclick = () => {
    if (Date.now() > armed) {
      armed = Date.now() + 4000;
      reset.textContent = "Click again to wipe";
      setTimeout(() => { reset.textContent = "Reset progress"; }, 4000);
      return;
    }
    armed = 0;
    resetGame();
    reset.textContent = "Reset progress";
    done.textContent = "Back to level 1. His look and personality are kept.";
  };
  wrap.appendChild(settingsRow("Level, streak and trophies", reset));
  const done = el("div", "panel-note"); done.setAttribute("role", "status");
  wrap.appendChild(done);
  return wrap;
}
