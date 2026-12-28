// Metrics view (cross-session token usage). Pure disk read server-side
// (/api/metrics parses the session corpus); the modal shows totals, a per-day
// token bar chart (uPlot — vendored, canvas), a model breakdown and the top
// sessions. Session rows open in the read-only viewer — no second writer.
import { $, el, fmtTokens, fmtTime, fmtDuration } from "./dom.js";
import { api } from "./api.js";
import { openViewer } from "./viewer.js";

// Live chart handles; destroyed before every (re)render and on close so
// reopening the modal doesn't stack uPlot instances or resize listeners.
let chart = null; // { u, onResize }

function destroyChart() {
  if (!chart) return;
  window.removeEventListener("resize", chart.onResize);
  try { chart.u.destroy(); } catch { /* non-fatal */ }
  chart = null;
}

function metCard(value, key, title) {
  const c = el("div", "met-card");
  if (title) c.title = title;
  c.appendChild(el("div", "v", value));
  c.appendChild(el("div", "k", key));
  return c;
}

// #rrggbb -> rgba() with the given alpha (uPlot wants plain color strings)
function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// Per-day token bars via uPlot. The hover tooltip reuses the breakdown the
// old hand-rolled SVG chart carried in <title> elements.
function mountDayChart(days, body) {
  const wrap = el("div", "met-chart-wrap");
  const host = el("div", "met-chart");
  const tip = el("div", "uplot-tip hidden");
  wrap.append(host, tip);
  body.appendChild(wrap);

  const height = 160;
  // Resolve theme colours at creation — the chart is rebuilt on every open,
  // so pixel mode (or any future theme) is picked up automatically
  const css = getComputedStyle(document.body);
  const dim = css.getPropertyValue("--text-dim").trim() || "#8a8a8a";
  const accent = css.getPropertyValue("--accent").trim() || "#10a37f";
  const u = new uPlot({
    width: host.clientWidth || 720,
    height,
    margin: [6, 10, 4, 6],
    cursor: { drag: { x: false, y: false } },
    axes: [
      {
        stroke: dim,
        grid: { stroke: "rgba(255,255,255,.05)", width: 1 },
        ticks: { stroke: "rgba(255,255,255,.15)" },
        values: (_u, splits) => splits.map((ts) =>
          new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" })),
      },
      {
        stroke: dim,
        grid: { stroke: "rgba(255,255,255,.05)", width: 1 },
        ticks: { stroke: "rgba(255,255,255,.15)" },
        size: 56,
        values: (_u, splits) => splits.map((v) => fmtTokens(v)),
      },
    ],
    series: [
      {}, // x
      {
        label: "tokens",
        fill: hexA(accent, 0.45),
        stroke: hexA(accent, 0.9),
        width: 1,
        paths: uPlot.paths.bars({ align: 0, size: [0.7, 28, 2], radius: 0.2 }),
      },
    ],
  }, [days.map((d) => Date.parse(d.date + "T00:00:00")), days.map((d) => d.total)], host);

  host.addEventListener("mousemove", (e) => {
    const idx = u.cursor.idx;
    if (idx == null || idx < 0 || idx >= days.length) { tip.classList.add("hidden"); return; }
    const d = days[idx];
    tip.textContent = `${d.date} · ${fmtTokens(d.total)} tok · ${d.turns} turn${d.turns === 1 ? "" : "s"} · ↑${fmtTokens(d.input)} ↓${fmtTokens(d.output)} · ${fmtTokens(d.cacheRead)} cached`;
    tip.classList.remove("hidden");
    const r = wrap.getBoundingClientRect();
    const left = Math.min(e.clientX - r.left + 12, r.width - tip.offsetWidth - 4);
    tip.style.left = `${Math.max(4, left)}px`;
    tip.style.top = `${Math.max(4, e.clientY - r.top - tip.offsetHeight - 10)}px`;
  });
  host.addEventListener("mouseleave", () => tip.classList.add("hidden"));

  const onResize = () => { try { u.setSize({ width: host.clientWidth }); } catch { /* closed */ } };
  window.addEventListener("resize", onResize);
  chart = { u, onResize };
}

function metTable(headers, rows) {
  const table = el("table", "met-table");
  const thead = table.createTHead();
  const hr = thead.insertRow();
  for (const [label, num] of headers) {
    const th = el("th", num ? "num" : null, label);
    hr.appendChild(th);
  }
  const tbody = table.createTBody();
  for (const { cells, onClick, title } of rows) {
    const tr = tbody.insertRow();
    if (onClick) { tr.className = "clickable"; tr.onclick = onClick; tr.tabIndex = 0; tr.onkeydown = (e) => { if (e.key === "Enter") onClick(); }; }
    if (title) tr.title = title;
    for (const [text, num] of cells) tr.appendChild(el("td", num ? "num" : null, text));
  }
  return table;
}

function renderMetrics(m, body) {
  body.innerHTML = "";
  destroyChart();
  const t = m.totals;
  // Summary cards
  const cards = el("div", "met-cards");
  cards.appendChild(metCard(fmtTokens(t.total), "tokens", "input + output + cached"));
  cards.appendChild(metCard(String(t.turns), "turns", "assistant replies (API calls)"));
  cards.appendChild(metCard(String(t.sessions), "sessions"));
  const promptTok = t.input + t.cacheRead + t.cacheWrite;
  const hit = promptTok > 0 ? Math.round((t.cacheRead / promptTok) * 100) : null;
  cards.appendChild(metCard(hit == null ? "—" : `${hit}%`, "cache hit", "prompt tokens served from cache"));
  cards.appendChild(metCard(fmtDuration(t.durationMs), "agent time", "sum of turn durations"));
  body.appendChild(cards);

  // Per-day chart
  body.appendChild(el("div", "met-section-title", `Tokens per day (${m.byDay.length} day${m.byDay.length === 1 ? "" : "s"})`));
  if (m.byDay.length) {
    mountDayChart(m.byDay, body);
  } else {
    body.appendChild(el("div", "met-note", "No usage recorded yet"));
  }

  // Model breakdown
  body.appendChild(el("div", "met-section-title", "By model"));
  if (m.byModel.length) {
    body.appendChild(metTable(
      [["Model", false], ["Turns", true], ["↑ input", true], ["↓ output", true], ["cached", true], ["total", true], ["sessions", true]],
      m.byModel.map((mm) => ({
        cells: [
          [`${mm.model}`, false], [String(mm.turns), true], [fmtTokens(mm.input), true],
          [fmtTokens(mm.output), true], [fmtTokens(mm.cacheRead), true],
          [fmtTokens(mm.total), true], [String(mm.sessions), true],
        ],
        title: mm.provider,
      })),
    ));
  } else {
    body.appendChild(el("div", "met-note", "No model usage recorded"));
  }

  // Top sessions (click → read-only viewer)
  body.appendChild(el("div", "met-section-title", `Sessions by tokens (top ${Math.min(25, m.sessions.length)})`));
  if (m.sessions.length) {
    body.appendChild(metTable(
      [["Session", false], ["Turns", true], ["↑ in", true], ["↓ out", true], ["cached", true], ["total", true], ["last used", false]],
      m.sessions.slice(0, 25).map((s) => {
        const label = (s.name || s.firstMessage || s.path.split("/").pop()).slice(0, 70);
        return {
          cells: [
            [s.telegram ? `tg · ${label}` : label, false], [String(s.turns), true],
            [fmtTokens(s.input), true], [fmtTokens(s.output), true],
            [fmtTokens(s.cacheRead), true], [fmtTokens(s.total), true],
            [s.lastAt ? fmtTime(s.lastAt) : "—", false],
          ],
          title: "Open read-only",
          onClick: () => { closeMetrics(); openViewer({ path: s.path, name: s.name, firstMessage: s.firstMessage }); },
        };
      }),
    ));
  } else {
    body.appendChild(el("div", "met-note", "No sessions with recorded usage"));
  }
  const note = el("div", "met-note", `Cost is zero for local providers (no pricing recorded) — tokens are the real metric. Generated ${fmtTime(m.generatedAt)} · click a session row to open it read-only.`);
  body.appendChild(note);
}

export async function openMetrics() {
  const body = $("#metrics-body");
  body.innerHTML = "";
  destroyChart();
  body.appendChild(el("div", "met-note", "Parsing the session corpus…"));
  $("#metrics-overlay").classList.remove("hidden");
  let m;
  try {
    m = await api("/api/metrics");
  } catch (e) {
    body.innerHTML = "";
    body.appendChild(el("div", "met-note", `Failed to load metrics: ${e.message}`));
    return;
  }
  renderMetrics(m, body);
}

export function closeMetrics() {
  destroyChart();
  $("#metrics-overlay").classList.add("hidden");
}

export function initMetrics() {
  $("#metrics-btn").onclick = openMetrics;
  $("#metrics-close").onclick = closeMetrics;
  $("#metrics-overlay").onclick = (e) => { if (e.target === $("#metrics-overlay")) closeMetrics(); };
}
