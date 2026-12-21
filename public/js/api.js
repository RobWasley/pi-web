// Per-browser client identity + fetch wrapper for the pi-web API.
// localStorage is shared across tabs of the same browser, so tabs share a
// session (like ChatGPT tabs); separate devices get separate sessions.
// randomUUID() needs a secure context (we're LAN http), so build it by hand.
function newClientId() {
  const rnd = () => Math.random().toString(36).slice(2, 10);
  return `${Date.now().toString(36)}-${rnd()}${rnd()}`;
}
let clientId = "";
try {
  clientId = localStorage.getItem("piweb-client-id") || "";
  if (!clientId) { clientId = newClientId(); localStorage.setItem("piweb-client-id", clientId); }
} catch { clientId = newClientId(); }
export { clientId };

export async function api(path, opts) {
  opts = opts || {};
  opts.headers = Object.assign({ "X-Client-Id": clientId }, opts.headers);
  const res = await fetch(path, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(body.error || `HTTP ${res.status}`); err.status = res.status; err.body = body; throw err; }
  return body;
}
