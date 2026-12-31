// UK weather for the garden — Open-Meteo, no key, no signup. The browser
// fetches it (not the server): Rob's laptop has the internet, the box doesn't
// need it. Cached 30 min in localStorage; offline keeps the last good reading
// and the garden simply stays dry.
const LS_KEY = "piweb-weather";
const LS_LOC = "piweb-weather-loc";
const DEFAULT_LOC = { name: "Gloucester", lat: 51.8657, lon: -2.2431 };  // Rob's town; Settings overrides per browser
const TTL = 30 * 60 * 1000;

let cache = null;
try { cache = JSON.parse(localStorage.getItem(LS_KEY) || "null"); } catch { /* corrupted — refetch */ }

// The studio can hang any weather outside; null goes back to the real thing.
// Page-local: never cached, never stored.
const SAMPLES = {
  clear: { code: 2, temp: 12, wind: 4 }, rain: { code: 61, temp: 7, wind: 20 },
  snow: { code: 73, temp: -1, wind: 5 }, frost: { code: 0, temp: 1, wind: 3 },
};
let sample = null;
export function previewWeather(kind) { sample = SAMPLES[kind] || null; }

export function getWeather() { return sample || cache; }

let loc = DEFAULT_LOC;
try { const l = JSON.parse(localStorage.getItem(LS_LOC) || "null"); if (l && l.lat != null) loc = l; } catch { /* corrupted — default */ }

export function getWeatherLocation() { return loc; }

// Geocode a place name (Open-Meteo's free geocoder, no key), remember it and
// pull fresh conditions for it. Returns the resolved location or null.
export async function setWeatherLocation(name) {
  const q = String(name || "").trim();
  if (!q) return null;
  try {
    const r = await fetch("https://geocoding-api.open-meteo.com/v1/search?name="
      + encodeURIComponent(q) + "&count=1&language=en&format=json");
    const j = await r.json();
    const hit = j.results && j.results[0];
    if (!hit || hit.latitude == null) return null;
    loc = { name: hit.name + (hit.country_code ? ", " + hit.country_code : ""), lat: hit.latitude, lon: hit.longitude };
    localStorage.setItem(LS_LOC, JSON.stringify(loc));
    cache = null;                      // a new place means a new reading
    await refreshWeather();
    return loc;
  } catch { return null; }
}

export async function refreshWeather() {
  const now = Date.now();
  if (cache && now - cache.ts < TTL) return cache;
  try {
    const r = await fetch("https://api.open-meteo.com/v1/forecast"
      + "?latitude=" + loc.lat + "&longitude=" + loc.lon
      + "&current=temperature_2m,precipitation,weather_code,wind_speed_10m"
      + "&timezone=Europe%2FLondon");
    const j = await r.json();
    const c = j.current;
    if (!c || c.weather_code == null) return cache;
    cache = { ts: now, code: c.weather_code, temp: c.temperature_2m, wind: c.wind_speed_10m };
    localStorage.setItem(LS_KEY, JSON.stringify(cache));
  } catch { /* offline — keep the last good reading */ }
  return cache;
}

refreshWeather();
setInterval(refreshWeather, TTL);

// WMO code groups → what the garden does about it
const SNOW = [71, 72, 73, 75, 77, 85, 86];
const RAIN = [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99];

export function weatherKind(w) {
  if (!w || w.code == null) return null;
  if (SNOW.includes(w.code)) return "snow";
  if (RAIN.includes(w.code)) return "rain";
  if (w.temp != null && w.temp <= 2 && (w.code === 0 || w.code === 1)) return "frost";
  return "clear";
}

// 0 calm · 1 breeze · 2 windier · 3 gusty — drives canopy sway
export function windLevel(w) {
  if (!w || w.wind == null) return 0;
  return w.wind >= 30 ? 3 : w.wind >= 18 ? 2 : w.wind >= 8 ? 1 : 0;
}