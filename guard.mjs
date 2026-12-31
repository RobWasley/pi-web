// Who may talk to the API. pi-web has no login and its API can run commands, so
// the browser must never be usable as a stepping stone by some other website:
//   - Origin / Sec-Fetch-Site: a page on another site can't send requests here
//   - Host: a hostile domain re-pointed at this machine (DNS rebinding) would look
//     same-origin to the browser, so names have to be ones a LAN would use, or
//     listed in piweb.yaml (server.allowedHosts)
//   - Content-Security-Policy: only our own script files run in the page
// Tools without a browser (curl, dashboards) send no Origin and are unaffected.
import { isIP } from "node:net";
import { hostname } from "node:os";

const LAN_SUFFIX = [".local", ".lan", ".home", ".internal", ".home.arpa", ".localhost", ".ts.net"];

const parse = (host) => { try { const u = new URL(`http://${host}`); return { name: u.hostname.replace(/^\[|\]$/g, "").toLowerCase(), port: u.port }; } catch { return null; } };

export function hostAllowed(host, extra = []) {
  const h = parse(host);
  if (!h || !h.name) return false;
  if (isIP(h.name) || !h.name.includes(".") || h.name === hostname().toLowerCase()) return true;
  return LAN_SUFFIX.some((s) => h.name.endsWith(s)) || extra.some((x) => String(x).trim().toLowerCase() === h.name);
}

// Same site? Ports only count when both sides name one: a proxy usually drops it.
export function originMatches(origin, host) {
  let o; try { o = new URL(origin); } catch { return false; }   // "null" and junk
  const h = parse(host), name = o.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return !!h && name === h.name && (!o.port || !h.port || o.port === h.port);
}

const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: http: https:",
  "connect-src 'self' https://api.open-meteo.com https://geocoding-api.open-meteo.com",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'self'",
].join("; ");
// the pet studio is a self-contained page with its script inline
const CSP_STUDIO = CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'");

export function guard(getAllowedHosts) {
  return (req, res, next) => {
    const host = req.headers.host ?? "";
    if (!hostAllowed(host, getAllowedHosts())) {
      return res.status(403).type("text/plain").send(
        `pi-web doesn't recognise the address "${host.slice(0, 100)}".\n` +
        "If it's yours, open pi-web by IP address and add the name under Settings > Access.\n");
    }
    const origin = req.headers.origin;
    const crossSite = origin ? !originMatches(origin, host) : req.headers["sec-fetch-site"] === "cross-site" && req.path.startsWith("/api/");
    if (crossSite && (req.path.startsWith("/api/") || req.method !== "GET")) {
      return res.status(403).json({ error: "request came from another website" });
    }
    res.setHeader("Content-Security-Policy", req.path === "/pet-studio.html" ? CSP_STUDIO : CSP);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  };
}
