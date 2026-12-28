// Sticky todos widget above the composer. State comes from the `todo`
// extension (~/.pi/agent/extensions/todo.ts): every tool result carries the
// full list in its `details`, so the widget is just "latest details wins".
// Live updates arrive via tool_execution_end (events.js); load/session-switch
// rebuilds from message history (apply.js → syncTodosFromState).
import { $, el } from "./dom.js";
import { app } from "./store.js";
import { gameTodoDone } from "./game.js";

let current = null; // { todos: [{id, text, done}], nextId }
let collapsed = localStorage.getItem("piweb-todos-collapsed") === "1";

function widget() {
  return $("#todos-widget");
}

function setDetails(details) {
  if (details && Array.isArray(details.todos)) {
    current = details;
    renderTodos();
  }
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
  const allDone = current?.todos?.length && current.todos.every((t) => t.done);
  if (allDone) gameTodoDone();
  renderTodos();
  // A completed list loaded from history shouldn't reappear stale (e.g. page
  // reload after the run settled); incomplete lists stay visible.
  if (allDone) widget()?.classList.add("hidden");
}

export function hideTodosOnSettle() {
  // Run finished: if the list is complete it's stale noise above the
  // composer, so dismiss it. An incomplete list (aborted run) stays visible
  // as a reminder. Any new todo tool result re-shows it either way
  // (setDetails → renderTodos removes the hidden class).
  if (!current?.todos?.length || !current.todos.every((t) => t.done)) return;
  widget()?.classList.add("hidden");
}

export function renderTodos() {
  const w = widget();
  if (!w) return;
  if (!current || !current.todos.length) {
    w.classList.add("hidden");
    w.innerHTML = "";
    return;
  }
  w.classList.remove("hidden");
  w.innerHTML = "";

  const todos = current.todos;
  const done = todos.filter((t) => t.done).length;
  const pct = todos.length ? Math.round((done / todos.length) * 100) : 0;

  // Minimised: just the progress bar — a thin strip, click to expand.
  if (collapsed) {
    const bar = el("span", "todos-bar todos-min-bar");
    bar.title = `Todos ${done}/${todos.length} — click to expand`;
    const fill = el("span", "todos-fill");
    fill.style.width = `${pct}%`;
    bar.appendChild(fill);
    bar.onclick = () => {
      collapsed = false;
      localStorage.setItem("piweb-todos-collapsed", "0");
      renderTodos();
    };
    w.appendChild(bar);
    return;
  }

  const head = el("div", "todos-head");
  const toggle = el("button", "todos-toggle", collapsed ? "▸" : "▾");
  toggle.title = collapsed ? "Expand todos" : "Collapse todos";
  toggle.addEventListener("click", () => {
    collapsed = !collapsed;
    localStorage.setItem("piweb-todos-collapsed", collapsed ? "1" : "0");
    renderTodos();
  });
  head.appendChild(toggle);

  const title = el("span", "todos-title", `Todos ${done}/${todos.length}`);
  head.appendChild(title);

  const bar = el("span", "todos-bar");
  const fill = el("span", "todos-fill");
  fill.style.width = `${pct}%`;
  bar.appendChild(fill);
  head.appendChild(bar);
  w.appendChild(head);

  if (collapsed) return;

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