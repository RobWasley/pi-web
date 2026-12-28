// Markdown export built client-side from the same serialised transcript the
// UI renders, so what you download matches what you see. Thinking blocks are
// internal and excluded; tool calls become one-line blockquotes with an error
// marker where the result failed.
import { $ } from "./dom.js";
import { app } from "./store.js";
import { currentTitle } from "./chips.js";
import { gameExport } from "./game.js";

function buildExportMarkdown() {
  const msgs = app.state?.messages ?? [];
  const errIds = new Set(msgs.filter((m) => m.role === "toolResult" && m.isError).map((m) => m.toolCallId));
  const L = [`# ${currentTitle()}`, "", `*Exported from Pi Web · ${new Date().toLocaleString()}*`, ""];
  for (const m of msgs) {
    if (m.role === "user") {
      L.push(`**You**${m.ts ? " · " + new Date(m.ts).toLocaleString() : ""}`, "");
      for (const c of m.content || []) {
        if (c.type === "text" && c.text?.trim()) L.push(c.text.trim(), "");
        else if (c.type === "image") L.push("*(image)*", "");
      }
    } else if (m.role === "assistant") {
      let header = false;
      const head = () => { if (!header) { L.push("**Pi**", ""); header = true; } };
      for (const c of m.content || []) {
        if (c.type === "text" && c.text?.trim()) {
          head();
          L.push(c.text.trim(), "");
        } else if (c.type === "toolCall") {
          const args = typeof c.arguments === "string" ? c.arguments : JSON.stringify(c.arguments ?? {});
          const first = (args.split("\n")[0] || "").replace(/\|/g, "\\|").slice(0, 160);
          head();
          L.push(`> 🔧 **${c.name}**${errIds.has(c.id) ? " ⚠" : ""}${first ? " — " + first : ""}`, "");
        }
      }
    }
    // toolResult messages are represented by the ⚠ marker on their toolCall
  }
  return L.join("\n").replace(/\n{3,}/g, "\n\n");
}

export function initExport() {
  $("#export-btn").onclick = () => {
    if (!(app.state?.messages ?? []).length) { alert("Nothing to export yet"); return; }
    const md = buildExportMarkdown();
    const slug = currentTitle().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "session";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([md], { type: "text/markdown" }));
    a.download = `${slug}-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    gameExport();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
}
