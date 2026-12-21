// View toggles in the sidebar footer: auto-expand thinking / tool blocks and
// tail-follow for expanded block output. All persisted in localStorage.
import { $, messagesEl } from "./dom.js";
import { viewSettings } from "./store.js";
import { applyTailScroll } from "./transcript.js";

function refreshViewToggles() {
  for (const [id, on] of [
    ["#toggle-expand-think", viewSettings.expandThink],
    ["#toggle-expand-tool", viewSettings.expandTools],
    ["#toggle-tail", viewSettings.tail],
  ]) {
    $(id).classList.toggle("active", on);
    $(id).setAttribute("aria-pressed", on ? "true" : "false");
  }
}

function bindExpandToggle(btnId, key, blockSel, lsKey) {
  $(btnId).onclick = () => {
    viewSettings[key] = !viewSettings[key];
    try { localStorage.setItem(lsKey, viewSettings[key] ? "1" : "0"); } catch {}
    // Apply to blocks already on screen: open/close them, predictable either way
    messagesEl.querySelectorAll(blockSel).forEach((d) => { d.open = viewSettings[key]; });
    if (viewSettings[key]) applyTailScroll();
    refreshViewToggles();
  };
}

export function initViewToggles() {
  bindExpandToggle("#toggle-expand-think", "expandThink", "details.block.thinking", "piweb-view-expand-think");
  bindExpandToggle("#toggle-expand-tool", "expandTools", "details.block.tool, details.tool-group", "piweb-view-expand-tools");
  $("#toggle-tail").onclick = () => {
    viewSettings.tail = !viewSettings.tail;
    try { localStorage.setItem("piweb-view-tail", viewSettings.tail ? "1" : "0"); } catch {}
    if (viewSettings.tail) applyTailScroll();
    refreshViewToggles();
  };
  refreshViewToggles();
}
