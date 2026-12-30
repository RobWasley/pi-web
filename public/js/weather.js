// UK weather for the garden — Open-Meteo, no key, no signup. The browser
// fetches it (not the server): Rob's laptop has the internet, the box doesn't
// need it. Cached 30 min in localStorage; offline keeps the last good reading
// and the garden simply stays dry.
const LS_KEY = "piweb-weather";
const API = "https://api.open-meteo.com/v1/forecast"
  + "?latitude=51.5074&longitude=-0.1278"           // London — tweak if needed
  + "&current=temperature_2m,precipitation,weather_code,wind_speed_10m"
  + "&timezone=Europe%2FLondon";
const TTL = 30 * 60 * 1000;

let cache = null;
try { cache = JSON.parse(localStorage.getItem(LS_KEY) || "null"); } catch { /* corrupted — refetch */ }

export function getWeather() { return cache; }

export async function refreshWeather() {
  const now = Date.now();
  if (cache && now - cache.ts < TTL) return cache;
  try {
    const r = await fetch(API);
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