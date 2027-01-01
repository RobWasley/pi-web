// Pi Web frontend entry point. Native ES modules, no build step — every other
// module is imported by this one and exposes an init() for its DOM wiring;
// nothing outside dom.js/store.js/api.js touches the document at import time,
// so import order never matters. main() runs after the DOM is parsed
// (type="module" scripts are deferred).
import { $, messagesEl, el } from "./dom.js";
import { app } from "./store.js";
import { api } from "./api.js";
import { initMarkdown } from "./markdown.js";
import { applyState } from "./apply.js";
import { initSidebar } from "./sidebar.js";
import { initStats } from "./stats.js";
import { initChips } from "./chips.js";
import { chatEl, forceBottom, updateScrollUI } from "./scroll.js";
import { initComposer } from "./composer.js";
import { connectSSE } from "./events.js";
import { initNotify } from "./notify.js";
import { initViewToggles } from "./viewtoggles.js";
import { initExport } from "./export.js";
import { viewerExit } from "./viewer.js";
import { initMetrics, closeMetrics } from "./metrics.js";
import { initSettings, closeSettings } from "./settings.js";
import { initPet } from "./pet.js";
import { initPetMode } from "./petmode.js";
import { initChatLink } from "./chatlink.js";
import { initPetBar } from "./petbar.js";
import { initTelemetry } from "./telemetry.js";
import { initPetPanel } from "./petpanel.js";
import { initPixel } from "./pixel.js";
import { initGameUI, closeGameModal } from "./gameui.js";

function initGlobalUI() {
  // ---------- image lightbox ----------
  $("#lightbox").onclick = () => $("#lightbox").classList.add("hidden");
  messagesEl.addEventListener("click", (e) => {
    const img = e.target.closest("img.inline-img, img.user-img");
    if (!img) return;
    e.preventDefault(); // the inline ones sit inside <a target="_blank"> links
    $("#lightbox img").src = img.src;
    $("#lightbox").classList.remove("hidden");
  });

  // ---------- global keyboard shortcuts ----------
  // Esc unwinds one layer at a time, outermost first.
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (app.viewerMode) { viewerExit(); return; }
      if (!$("#game-overlay").classList.contains("hidden")) { closeGameModal(); return; }
      if (!$("#metrics-overlay").classList.contains("hidden")) { closeMetrics(); return; }
      if (!$("#settings-overlay").classList.contains("hidden")) { closeSettings(); return; }
      if (!$("#model-menu").classList.contains("hidden")) { $("#model-menu").classList.add("hidden"); return; }
      if (!$("#thinking-menu").classList.contains("hidden")) { $("#thinking-menu").classList.add("hidden"); return; }
      if (!$("#lightbox").classList.contains("hidden")) { $("#lightbox").classList.add("hidden"); return; }
      if (document.querySelector("textarea.edit-area")) return; // the inline editor's own Esc cancels
      if (app.isBusy) {
        window.dispatchEvent(new CustomEvent("piweb-stop"));
        api("/api/stop", { method: "POST" }).catch(() => {});
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      const s = $("#session-search");
      s.focus();
      s.select();
    }
  });

  // ---------- scroll ----------
  $("#scroll-bottom").onclick = () => forceBottom();
  chatEl().addEventListener("scroll", updateScrollUI);
}

function main() {
  initPixel(); // first: body.pixel-mode before anything renders, so fonts/theme land with the first paint
  initMarkdown();
  initSidebar();
  initStats();
  initChips();
  initNotify();
  initViewToggles();
  initExport();
  initComposer();
  initMetrics();
  initSettings();
  // The companion is decoration: a fault in it must never stop the chat loading.
  // initPetMode first — body.pet-* classes land before the companion builds itself.
  const startPet = () => initPet({ remember: true });
  for (const init of [initPetMode, startPet, initChatLink, initTelemetry, initPetPanel, initPetBar, initGameUI]) {
    try { init(); } catch (e) { console.error(`companion: ${init.name} failed`, e); }
  }
  initGlobalUI();

  connectSSE();
  api("/api/state").then(applyState).catch((e) => {
    messagesEl.appendChild(el("div", "msg error"));
    messagesEl.lastChild.appendChild(el("div", "bubble", `Failed to load state: ${e.message}`));
  });
}

main();
