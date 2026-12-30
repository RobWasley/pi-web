// Todos drawer (T17): a pull-out panel from the right edge above the composer,
// summoned by the tab beside the send button. State comes from the `todo`
// extension (~/.pi/agent/extensions/todo.ts): every tool result carries the
// full list in its `details`, so the drawer is just "latest details wins".
// Live updates arrive via tool_execution_end (events.js); load/session-switch
// rebuilds from message history (apply.js → syncTodosFromState).
//
// Auto-open: a genuinely NEW list pops the drawer open once (quest-log feel);
// if you close it by hand it stays shut until the list changes again. A
// completed list hides the tab at once and the drawer on settle.
import { $, el } from "./dom.js";
import { app } from "./store.js";
import { gameTodoDone } from "./game.js";
import { pushTodos } from "./pet.js";

let current = null; // { todos: [{id, text, done}], nextId }
let open = localStorage.getItem("piweb-todos-collapsed") !== "1";
let lastSig = null;        // signature of the list we've already seen
let closedForSig = null;   // signature of the list closed by hand (no re-pop)

function widget() {
  return $("#todos-widget");
}

const sig = (d) => JSON.stringify([d.nextId, d.todos.map((t) => [t.id, t.text, t.done])]);

function setDrawerOpen(v) {
  open = v;
  localStorage.setItem("piweb-todos-collapsed", v ? "0" : "1");
  if (!v) closedForSig = lastSig;
  renderTodos();
}

$("#todos-tab").addEventListener("click", () => setDrawerOpen(!open));

// Escape closes the drawer — but never steals Esc from the settings modal
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const so = $("#settings-overlay");
  if (so && !so.classList.contains("hidden")) return;
  if (open && current?.todos?.length && !widget()?.classList.contains("hidden")) setDrawerOpen(false);
});

function setDetails(details) {
  if (!details || !Array.isArray(details.todos)) return;
  current = details;
  pushTodos(details.todos); // the office whiteboard mirrors the list (T39)
  const s = sig(details);
  const isNew = s !== lastSig;
  lastSig = s;
  if (isNew && closedForSig !== s) open = true; // pop in once per new list
  renderTodos();
}

// Live path: tool_execution_end for the todo tool
export function todoEvent(ev) {
  if (ev.toolName !== "todo" || ev.isError) return false;
  const d = ev.result?.details;
  if (!d || !Array.isArray(d.todos)) return false;
  setDetails(d);
  return true;
}

// History path: scan the current state's messages, latest todo result wins
export function syncTodosFromState() {
  current = null;
  for (const m of app.state?.messages ?? []) {
    if (m.role === "toolResult" && m.toolName === "todo" && !m.isError && m.details?.todos) {
      current = m.details;
    }
  }
  pushTodos(current?.todos ?? null); // whiteboard follows the history rebuild (T39)
  lastSig = current ? sig(current) : null; // history never "pops in" as new
  const allDone = current?.todos?.length && current.todos.every((t) => t.done);
  if (allDone) gameTodoDone();
  renderTodos();
  // A completed list loaded from history shouldn't reappear stale (e.g. page
  // reload after the run settled); incomplete lists stay visible.
  if (allDone) widget()?.classList.add("hidden");
}

export function hideTodosOnSettle() {
  // Run finished: if the list is complete it's stale noise, so dismiss the
  // drawer. An incomplete list (aborted run) stays as a reminder. Any new
  // todo tool result re-shows it either way (setDetails → renderTodos).
  if (!current?.todos?.length || !current.todos.every((t) => t.done)) return;
  widget()?.classList.add("hidden");
}

export function renderTodos() {
  const w = widget();
  const tab = $("#todos-tab");
  if (!w || !tab) return;
  const todos = current?.todos || [];
  if (!todos.length) {
    w.classList.add("hidden");
    w.innerHTML = "";
    tab.classList.add("hidden");
    return;
  }
  const done = todos.filter((t) => t.done).length;
  const allDone = done === todos.length;
  const pct = Math.round((done / todos.length) * 100);

  // the tab is the pull-out handle; gone once the list is complete (the
  // drawer may linger until settle so the finished list stays readable)
  tab.classList.toggle("hidden", allDone);
  $("#todos-tab-count").textContent = `${done}/${todos.length}`;

  w.classList.remove("hidden");
  w.classList.toggle("open", open);
  w.innerHTML = "";

  const head = el("div", "todos-head");
  const close = el("button", "todos-toggle", "✕");
  close.title = "Close todos (Esc)";
  close.onclick = () => setDrawerOpen(false);
  head.appendChild(close);
  head.appendChild(el("span", "todos-title", `Todos ${done}/${todos.length}`));
  const bar = el("span", "todos-bar");
  const fill = el("span", "todos-fill");
  fill.style.width = `${pct}%`;
  bar.appendChild(fill);
  head.appendChild(bar);
  w.appendChild(head);

  const list = el("div", "todos-list");
  for (const t of todos) {
    const item = el("div", "todos-item" + (t.done ? " done" : ""));
    const check = el("span", "todos-check", t.done ? "✓" : "○");
    const id = el("span", "todos-id", `#${t.id}`);
    const text = el("span", "todos-text", t.text);
    item.append(check, id, text);
    list.appendChild(item);
  }
  w.appendChild(list);
}