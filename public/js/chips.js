// Model + thinking-level chips and their dropdowns, plus the title derivation
// and the /model and /thinking named setters used by slash commands.
import { $, el } from "./dom.js";
import { app } from "./store.js";
import { api } from "./api.js";
import { showNotice } from "./transcript.js";

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

export function setModelChip(model) {
  const chip = $("#model-chip");
  if (!model) { chip.textContent = "—"; chip.title = ""; return; }
  // Full name can be long ("Qwen35B-A3B (Strata, local)"); the chip shows the
  // bare model name and keeps the full string as the tooltip. Dropdown has both.
  const full = model.name || model.id;
  chip.textContent = full.replace(/\s*\([^)]*\)\s*$/, "").trim() || full;
  chip.title = full;
}

export function setThinkingChip(level) {
  const chip = $("#thinking-chip");
  chip.classList.toggle("hidden", !level);
  chip.textContent = level || "—";
}

// Topbar title: the saved session name, else the same derivation the sidebar
// uses (name → first message), else the app name.
export function currentTitle() {
  if (app.state?.sessionName) return app.state.sessionName;
  const s = (app.state?.sessions ?? []).find((x) => x.id === app.state?.sessionId);
  return s?.name || s?.firstMessage || "Pi Web";
}

export async function setModelByName(q) {
  try {
    const data = await api("/api/models");
    const needle = q.toLowerCase();
    const m = data.models.find((x) => x.id.toLowerCase() === needle)
      || data.models.find((x) => x.name.toLowerCase().includes(needle) || x.id.toLowerCase().includes(needle));
    if (!m) {
      showNotice(`No model matching "${q}". Available:\n` + data.models.map((x) => `${x.provider}/${x.id}`).join("\n"));
      return;
    }
    const r = await api("/api/model", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: m.provider, id: m.id }),
    });
    if (app.state) app.state.model = r.model;
    setModelChip(r.model);
    showNotice(`Model set to ${r.model?.name || m.name || q}`);
  } catch (e) { showNotice(`Model switch failed: ${e.message}`); }
}

export function setThinkingByName(q) {
  const lvl = THINKING_LEVELS.find((l) => l === q.toLowerCase());
  if (!lvl) { showNotice(`Unknown thinking level "${q}". Levels: ${THINKING_LEVELS.join(", ")}`); return; }
  api("/api/thinking", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ level: lvl }),
  }).then((r) => {
    if (app.state) app.state.thinkingLevel = r.level;
    setThinkingChip(r.level);
    showNotice(`Thinking level: ${r.level}`);
  }).catch((e) => showNotice(`Thinking change failed: ${e.message}`));
}

export function initChips() {
  // ---------- model dropdown ----------
  $("#model-chip").onclick = async () => {
    const menu = $("#model-menu");
    if (!menu.classList.contains("hidden")) { menu.classList.add("hidden"); return; }
    let data;
    try { data = await api("/api/models"); } catch (e) { alert(`Could not load models: ${e.message}`); return; }
    menu.innerHTML = "";
    for (const m of data.models) {
      const isCurrent = data.current && data.current.id === m.id && data.current.provider === m.provider;
      const item = el("div", "model-item" + (isCurrent ? " current" : ""));
      item.appendChild(el("span", "m-name", (isCurrent ? "✓ " : "") + m.name));
      item.appendChild(el("span", "m-prov", m.provider));
      item.onclick = async () => {
        menu.classList.add("hidden");
        try {
          const r = await api("/api/model", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ provider: m.provider, id: m.id }),
          });
          if (app.state) app.state.model = r.model;
          setModelChip(r.model);
        } catch (e) { alert(`Model switch failed: ${e.message}`); }
      };
      menu.appendChild(item);
    }
    if (!data.models.length) menu.appendChild(el("div", "no-matches", "No models available"));
    menu.classList.remove("hidden");
  };

  // ---------- thinking level dropdown ----------
  $("#thinking-chip").onclick = async () => {
    const menuEl = $("#thinking-menu");
    if (!menuEl.classList.contains("hidden")) { menuEl.classList.add("hidden"); return; }
    let data;
    try { data = await api("/api/models"); } catch (e) { alert(`Could not load models: ${e.message}`); return; }
    menuEl.innerHTML = "";
    for (const lvl of THINKING_LEVELS) {
      const isCurrent = data.thinkingLevel === lvl;
      const item = el("div", "model-item" + (isCurrent ? " current" : ""));
      item.appendChild(el("span", "m-name", (isCurrent ? "✓ " : "") + lvl));
      item.onclick = async () => {
        menuEl.classList.add("hidden");
        try {
          const r = await api("/api/thinking", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ level: lvl }),
          });
          if (app.state) app.state.thinkingLevel = r.level;
          setThinkingChip(r.level);
        } catch (e) { alert(`Thinking level change failed: ${e.message}`); }
      };
      menuEl.appendChild(item);
    }
    menuEl.classList.remove("hidden");
  };

  // Outside click closes both dropdowns
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#model-menu") && !e.target.closest("#model-chip")) $("#model-menu").classList.add("hidden");
    if (!e.target.closest("#thinking-menu") && !e.target.closest("#thinking-chip")) $("#thinking-menu").classList.add("hidden");
  });
}
