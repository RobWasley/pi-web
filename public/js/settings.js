// Settings modal (piweb.yaml). LAN/no-auth by design: the token field is
// write-only (masked after save, never echoed by the server). Telegram changes
// restart the bridge; everything else applies live or at the next session
// creation.
import { $, el, settingsRow } from "./dom.js";
import { api } from "./api.js";
import { applyState } from "./apply.js";
import { isBreadEnabled, setBreadEnabled } from "./pet.js";
import { openPanelTab } from "./petpanel.js";
import { isPixelMode, setPixelMode } from "./pixel.js";
import { isSoundOn, setSoundOn, sndClick } from "./sound.js";

let settingsPayload = null; // last GET /api/settings

function settingsSection(title) {
  const s = el("div", "set-section");
  s.appendChild(el("div", "set-section-title", title));
  return s;
}
async function openSettings() {
  const body = $("#settings-body");
  body.innerHTML = "";
  $("#settings-msg").textContent = "";
  try {
    const [s, modelsResp] = await Promise.all([api("/api/settings"), api("/api/models").catch(() => ({ models: [] }))]);
    settingsPayload = s;

    // --- appearance (per-browser preference, not part of piweb.yaml) ---
    const appear = settingsSection("Appearance (this browser)");
    const pixelCb = el("input");
    pixelCb.type = "checkbox";
    pixelCb.checked = isPixelMode();
    pixelCb.onchange = () => setPixelMode(pixelCb.checked);
    appear.appendChild(settingsRow("Pixel mode", pixelCb));
    appear.appendChild(el("div", "set-note", "Full pixel-art theme: retro fonts, PICO-8 palette, blocky chrome, XP/levels, achievements and streaks. The companion and sound live inside it — with pixel mode off, pi-web is office-plain. Saved per browser, applies immediately."));
    // Companion and sound controls only exist in pixel mode; the CSS
    // hides the wrapper when the body class flips, so toggling inside an
    // open modal updates the list live.
    const pixelOnly = el("div", "set-pixel-only");
    const soundCb = el("input");
    soundCb.type = "checkbox";
    soundCb.checked = isSoundOn();
    soundCb.onchange = () => { setSoundOn(soundCb.checked); if (soundCb.checked) sndClick(); };
    pixelOnly.appendChild(settingsRow("Sound", soundCb));
    pixelOnly.appendChild(el("div", "set-note", "Pixel mode only. 8-bit blips for sends, level-ups, achievements and errors. Off by default."));
    const breadCb = el("input");
    breadCb.type = "checkbox";
    breadCb.checked = isBreadEnabled();
    breadCb.onchange = () => { setBreadEnabled(breadCb.checked); petBtn.disabled = !breadCb.checked; };
    pixelOnly.appendChild(settingsRow("Companion", breadCb));
    pixelOnly.appendChild(el("div", "set-note", "Pixel mode only. While Pi works, the companion's strip shows what it is doing and for how long; without him the plain status line does. Saved per browser."));
    const petBtn = el("button", "set-action", "Open");
    petBtn.type = "button";
    petBtn.disabled = !isBreadEnabled();
    petBtn.onclick = () => { closeSettings(); openPanelTab("settings"); };
    pixelOnly.appendChild(settingsRow("Companion settings", petBtn));
    pixelOnly.appendChild(el("div", "set-note", "His personality, weather, look and progress live with him: manage ▸ Settings, under the message box. The size buttons are there too."));
    appear.appendChild(pixelOnly);
    body.appendChild(appear);

    // --- Telegram ---
    const tg = settingsSection("Telegram bridge");
    const enabled = el("input"); enabled.type = "checkbox"; enabled.checked = s.telegram.enabled; enabled.id = "set-tg-enabled";
    tg.appendChild(settingsRow("Enabled (restarts the bridge on save)", enabled));
    const token = el("input"); token.type = "password"; token.id = "set-tg-token"; token.autocomplete = "off";
    token.placeholder = s.telegram.hasToken ? "•••••• stored — type to replace" : "not set";
    tg.appendChild(settingsRow("Bot token", token));
    const userId = el("input"); userId.type = "number"; userId.id = "set-tg-user";
    userId.value = s.telegram.allowedUserId || ""; userId.placeholder = "0 = auto-pair on first DM";
    tg.appendChild(settingsRow("Allowed user ID", userId));
    const retention = el("input"); retention.type = "number"; retention.min = "1"; retention.max = "100"; retention.id = "set-tg-retention";
    retention.value = s.telegram.sessionRetentionCount;
    tg.appendChild(settingsRow("Session retention (files kept)", retention));
    if (s.telegram.bridgeRunning) {
      const note = el("div", "set-note", "● bridge running");
      tg.appendChild(note);
    }
    body.appendChild(tg);

    // --- @hint aliases ---
    const hints = settingsSection("@hint aliases (composer @-mentions)");
    const rows = el("div", "set-alias-rows"); rows.id = "set-alias-rows";
    const addRow = (alias, server) => {
      const r = el("div", "set-alias-row");
      const a = el("input"); a.className = "set-alias"; a.value = alias; a.placeholder = "alias"; a.maxLength = 32;
      const sv = el("input"); sv.className = "set-alias-server"; sv.value = server; sv.placeholder = "mcp server name"; sv.maxLength = 64;
      const x = el("button", null, "✕"); x.title = "Remove";
      x.onclick = () => r.remove();
      r.append(a, sv, x);
      rows.appendChild(r);
    };
    for (const [alias, server] of Object.entries(s.hints.aliases)) addRow(alias, server);
    const addBtn = el("button", "set-add", "+ add alias");
    addBtn.onclick = () => addRow("", "");
    hints.appendChild(rows);
    hints.appendChild(addBtn);
    body.appendChild(hints);

    // --- defaults for new sessions ---
    const defs = settingsSection("Defaults for new sessions");
    const modelSel = el("select"); modelSel.id = "set-default-model";
    modelSel.appendChild(el("option", null, "(pi default)"));
    modelSel.firstChild.value = "";
    for (const m of modelsResp.models ?? []) {
      const o = el("option", null, m.name || m.id);
      o.value = `${m.provider}/${m.id}`;
      modelSel.appendChild(o);
    }
    const curModel = s.defaults.model;
    if (curModel) modelSel.value = curModel;
    defs.appendChild(settingsRow("Model", modelSel));
    const thinkSel = el("select"); thinkSel.id = "set-default-thinking";
    thinkSel.appendChild(el("option", null, "(leave default)"));
    thinkSel.firstChild.value = "";
    for (const lvl of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) {
      const o = el("option", null, lvl); o.value = lvl; thinkSel.appendChild(o);
    }
    if (s.defaults.thinkingLevel) thinkSel.value = s.defaults.thinkingLevel;
    defs.appendChild(settingsRow("Thinking level", thinkSel));
    body.appendChild(defs);

    // --- uploads ---
    const up = settingsSection("Uploads");
    const cap = el("input"); cap.type = "number"; cap.min = "0.1"; cap.max = "50"; cap.step = "0.5"; cap.id = "set-image-cap";
    cap.value = s.uploads.imageCapMB;
    up.appendChild(settingsRow("Inline image cap (MB, transcript payloads)", cap));
    body.appendChild(up);

    // --- MCP servers for web sessions ---
    const mcp = settingsSection("MCP servers for web sessions");
    const note = el("div", "set-note", "Applies to sessions created after saving. The Telegram bridge never loads MCP.");
    mcp.appendChild(note);
    const wrap = el("div", "set-mcp-list");
    const all = s.mcp.available ?? [];
    const selected = new Set(s.mcp.selected ?? all); // null = all of them
    for (const name of all) {
      const l = el("label", "set-mcp-item");
      const cb = el("input"); cb.type = "checkbox"; cb.checked = selected.has(name); cb.dataset.server = name;
      l.appendChild(cb);
      l.appendChild(document.createTextNode(" " + name));
      wrap.appendChild(l);
    }
    if (!all.length) wrap.appendChild(el("div", "set-note", "No servers in mcp.json"));
    mcp.appendChild(wrap);
    body.appendChild(mcp);

    // --- access ---
    const access = settingsSection("Access");
    const hosts = el("input"); hosts.id = "set-hosts"; hosts.placeholder = "e.g. pi.example.net";
    hosts.value = s.server.allowedHosts.join(", ");
    access.appendChild(settingsRow("Extra addresses", hosts));
    access.appendChild(el("div", "set-note", "IP addresses and local names always work. If you reach Pi Web by another name, such as through a proxy, list it here (commas between names). Anything else is refused, so other websites can't use your browser to reach Pi."));
    body.appendChild(access);

    // --- service actions ---
    const svc = settingsSection("Service");
    svc.appendChild(el("div", "set-note", "Reload = /reload: refresh extensions, skills, prompt templates and settings for this session (idle sessions only). Restart = restart the pi-web service (the page reloads itself when it's back)."));
    const btnRow = el("div", "set-btn-row");
    const reloadBtn = el("button", "set-action", "Reload");
    const restartBtn = el("button", "set-action danger", "Restart");
    btnRow.append(reloadBtn, restartBtn);
    svc.appendChild(btnRow);
    body.appendChild(svc);

    const svcMsg = (t) => { $("#settings-msg").textContent = t; };
    reloadBtn.onclick = async () => {
      reloadBtn.disabled = restartBtn.disabled = true;
      try {
        await api("/api/reload", { method: "POST" });
        svcMsg("Reloaded — extensions and settings refreshed");
      } catch (e) {
        svcMsg(`Reload failed: ${e.message}`);
      }
      reloadBtn.disabled = restartBtn.disabled = false;
    };
    restartBtn.onclick = async () => {
      const running = (await api("/api/health").catch(() => null))?.running ?? 0;
      if (running && !confirm(`${running} run${running === 1 ? " is" : "s are"} still going and will be stopped.\n\nRestart anyway?`)) return;
      reloadBtn.disabled = restartBtn.disabled = true;
      try {
        await api("/api/restart", { method: "POST" });
      } catch (e) {
        svcMsg(`Restart failed: ${e.message}`);
        reloadBtn.disabled = restartBtn.disabled = false;
        return;
      }
      svcMsg("Restarting service…");
      const started = Date.now();
      const timer = setInterval(async () => {
        if (Date.now() - started > 45000) {
          clearInterval(timer);
          svcMsg("Still not back after 45s — check journalctl --user -u pi-web");
          reloadBtn.disabled = restartBtn.disabled = false;
          return;
        }
        try {
          await api("/api/state");
          clearInterval(timer);
          location.reload(); // server is back — fresh page, same session
        } catch { /* still down, keep polling */ }
      }, 1500);
    };

    $("#settings-overlay").classList.remove("hidden");
  } catch (e) {
    $("#settings-msg").textContent = `Failed to load settings: ${e.message}`;
    $("#settings-overlay").classList.remove("hidden");
  }
}

export function closeSettings() {
  $("#settings-overlay").classList.add("hidden");
}

async function saveSettings() {
  const msg = $("#settings-msg");
  const btn = $("#settings-save");
  btn.disabled = true;
  try {
    const tokenEl = $("#set-tg-token");
    const body = {
      telegram: {
        enabled: $("#set-tg-enabled").checked,
        allowedUserId: Number($("#set-tg-user").value) || 0,
        sessionRetentionCount: Number($("#set-tg-retention").value) || 10,
      },
    };
    // Token is write-only: send only when the user typed a new one
    if (tokenEl.value.trim()) body.telegram.botToken = tokenEl.value.trim();
    const aliases = {};
    for (const r of $("#set-alias-rows").children) {
      const a = r.querySelector(".set-alias").value.trim().toLowerCase();
      const sv = r.querySelector(".set-alias-server").value.trim().toLowerCase();
      if (a && sv) aliases[a] = sv;
    }
    if (Object.keys(aliases).length) body.hints = { aliases };
    body.defaults = { model: $("#set-default-model").value, thinkingLevel: $("#set-default-thinking").value };
    body.uploads = { imageCapMB: Number($("#set-image-cap").value) || 2 };
    body.server = { allowedHosts: $("#set-hosts").value.split(/[\s,]+/).filter(Boolean) };
    body.mcp = { servers: [...$("#settings-body").querySelectorAll(".set-mcp-item input:checked")].map((cb) => cb.dataset.server) };
    const resp = await api("/api/settings", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    msg.textContent = resp.telegram.enabled && resp.telegram.bridgeRunning
      ? "Saved — Telegram bridge running"
      : resp.telegram.enabled
        ? "Saved — Telegram enabled but the bridge didn't start (check the bot token in journald)"
        : "Saved";
    // Refresh state so the sidebar tabs/bridge marker reflect any change
    api("/api/state").then(applyState).catch(() => {});
    setTimeout(closeSettings, 1200);
  } catch (e) {
    msg.textContent = `Save failed: ${e.message}`;
  }
  btn.disabled = false;
}

export function initSettings() {
  $("#settings-btn").onclick = openSettings;
  $("#settings-close").onclick = closeSettings;
  $("#settings-overlay").onclick = (e) => { if (e.target === $("#settings-overlay")) closeSettings(); };
  $("#settings-save").onclick = saveSettings;
}
