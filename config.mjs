// pi-web settings: one YAML file (~/.pi/agent/piweb.yaml), editable from the
// web UI settings page or by hand. The server is the only writer of piweb.yaml;
// the Telegram bridge extension reads a generated sidecar (piweb-telegram.json)
// that maps the telegram section + the bridge-owned runtime fields (lastUpdateId,
// pairing) — the sidecar's bridge-owned fields survive regenerations.
import { readFileSync, writeFileSync, renameSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || join(process.env.HOME, ".pi", "agent");
const CONFIG_PATH = join(AGENT_DIR, "piweb.yaml");
const SIDECAR_PATH = join(AGENT_DIR, "piweb-telegram.json");

export { CONFIG_PATH, SIDECAR_PATH };

const DEFAULTS = {
  telegram: {
    enabled: false,
    botToken: "",
    allowedUserId: 0,        // 0 = unpaired; the bridge auto-pairs on first DM
    sessionRetentionCount: 10,
  },
  hints: {
    aliases: { docs: "docsearch", web: "crw" },
  },
  defaults: {
    model: "",               // "provider/id" — empty means the pi default
    thinkingLevel: "",       // empty means leave the session at its default
  },
  uploads: {
    imageCapMB: 2,           // inline image data cap in the transcript payload
  },
  mcp: {
    mode: "",                // "all" | "selected"; empty (older files) = selected if any are listed
    servers: [],
  },
  server: {
    allowedHosts: [],        // extra names pi-web may be opened by, e.g. behind a proxy (guard.mjs)
  },
};

let YAML = null;
/** Called once by server.mjs with the SDK package dir (yaml ships in its node_modules). */
export function setSdkDir(sdkDir) {
  YAML = createRequire(join(sdkDir, "index.js"))("yaml");
}

function mergeConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const out = {};
  for (const [section, def] of Object.entries(DEFAULTS)) {
    const s = src[section] && typeof src[section] === "object" ? src[section] : {};
    out[section] = { ...def };
    for (const [key, defVal] of Object.entries(def)) {
      if (s[key] === undefined || s[key] === null) continue;
      if (Array.isArray(defVal)) out[section][key] = Array.isArray(s[key]) ? s[key].map(String) : defVal;
      else if (typeof defVal === "object") out[section][key] = { ...defVal, ...s[key] };
      else out[section][key] = s[key];
    }
  }
  return out;
}

let cached = null;
let cachedMtimeMs = -1;

export function getCfg() {
  try {
    const mtime = statSync(CONFIG_PATH).mtimeMs;
    if (cached && mtime === cachedMtimeMs) return cached;
    cached = mergeConfig(YAML.parse(readFileSync(CONFIG_PATH, "utf8")) ?? {});
    cachedMtimeMs = mtime;
    return cached;
  } catch {
    if (cached) return cached; // unreadable/missing: keep the last good config
    cached = mergeConfig({});
    cachedMtimeMs = -1;
    return cached;
  }
}

/** Write piweb.yaml from a full config object (validated/merged by caller). */
export function saveCfg(cfg) {
  const merged = mergeConfig(cfg);
  const text = YAML.stringify(merged, { indent: 2, lineWidth: 120 });
  const tmp = `${CONFIG_PATH}.tmp`;
  // 0600: the file holds the Telegram bot token
  writeFileSync(tmp, `# pi-web settings — editable here or from the web UI settings page\n${text}`, { mode: 0o600 });
  renameSync(tmp, CONFIG_PATH);
  cached = merged;
  cachedMtimeMs = statSync(CONFIG_PATH).mtimeMs;
  return merged;
}

/**
 * Regenerate the bridge sidecar from piweb.yaml. Bridge-owned fields
 * (lastUpdateId, and botUsername/botId once known) are carried over from the
 * existing sidecar so a settings save doesn't reset the poll cursor or force
 * re-pairing. allowedUserId comes from the YAML when set (0 = clear it).
 * A token change resets all of it (the cursor/pairing belong to the old bot).
 */
export function writeTelegramSidecar(cfg) {
  const t = cfg.telegram ?? DEFAULTS.telegram;
  let prev = {};
  try { prev = JSON.parse(readFileSync(SIDECAR_PATH, "utf8")) ?? {}; } catch { prev = {}; }
  const out = {
    botToken: t.botToken || "",
    sessionRetentionCount: t.sessionRetentionCount ?? 10,
  };
  const userId = Number(t.allowedUserId) || 0;
  if (userId > 0) out.allowedUserId = userId;
  if (prev.botToken !== out.botToken) {
    // New (or first) token: drop cursor/pairing discovered against the old one
    writeFileSync(SIDECAR_PATH, JSON.stringify(out, null, 2) + "\n", { mode: 0o600 });
    return out;
  }
  if (prev.botUsername) out.botUsername = prev.botUsername;
  if (prev.botId) out.botId = prev.botId;
  if (typeof prev.lastUpdateId === "number") out.lastUpdateId = prev.lastUpdateId;
  writeFileSync(SIDECAR_PATH, JSON.stringify(out, null, 2) + "\n", { mode: 0o600 });
  return out;
}

/** The MCP servers web sessions load: null = all of them, else the list (which may be empty). */
export function mcpSelection(cfg) {
  const { mode, servers } = cfg.mcp;
  return mode === "all" || (mode !== "selected" && !servers.length) ? null : servers;
}

/** API-safe view of the config (never returns the token itself). */
export function sanitizeForApi(cfg) {
  const t = cfg.telegram ?? {};
  return {
    telegram: {
      enabled: !!t.enabled,
      hasToken: !!(t.botToken && String(t.botToken).trim()),
      allowedUserId: Number(t.allowedUserId) || 0,
      sessionRetentionCount: t.sessionRetentionCount ?? 10,
    },
    hints: { aliases: { ...(cfg.hints?.aliases ?? {}) } },
    defaults: { model: cfg.defaults?.model ?? "", thinkingLevel: cfg.defaults?.thinkingLevel ?? "" },
    uploads: { imageCapMB: cfg.uploads?.imageCapMB ?? 2 },
    mcp: { servers: [...(cfg.mcp?.servers ?? [])] },
  };
}

export function configExists() {
  return existsSync(CONFIG_PATH);
}