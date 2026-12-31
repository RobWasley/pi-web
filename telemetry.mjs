// Read-only server telemetry for the companion's furniture indicators.
//
// Rules (from the companion-evolution brief):
//   - fixed commands and arguments only — nothing client-supplied ever runs
//   - timeouts and failure handling everywhere; a failed probe yields nulls,
//     never a 500 and never an invented number
//   - cached server-side (TTL) so many browsers never trigger repeated
//     hardware queries
//   - no LLM calls, no extra models, no GPU workload of its own
//   - no credentials or private process arguments in the payload
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";

const TTL_MS = 15_000;
const GPU_QUERY = [
  "--query-gpu=index,name,utilization.gpu,temperature.gpu,memory.used,memory.total",
  "--format=csv,noheader,nounits",
];

let cache = { at: 0, data: null };
let prevCpu = null;   // { idle, total } sample for the CPU delta

function probeGpus() {
  return new Promise((resolve) => {
    execFile("nvidia-smi", GPU_QUERY, { timeout: 3000, maxBuffer: 64 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      const gpus = [];
      for (const line of String(stdout).trim().split("\n")) {
        const f = line.split(",").map((s) => s.trim());
        if (f.length < 6) continue;
        const num = (s) => (/^\d+(\.\d+)?$/.test(s) ? Number(s) : null);
        gpus.push({
          index: num(f[0]), name: f[1],
          utilPct: num(f[2]), tempC: num(f[3]),
          memUsedMb: num(f[4]), memTotalMb: num(f[5]),
        });
      }
      resolve(gpus.length ? gpus : null);
    });
  });
}

function readProcStat() {
  try {
    const line = readFileSync("/proc/stat", "utf8").split("\n")[0];
    const f = line.split(/\s+/).slice(1).map(Number);
    const idle = (f[3] || 0) + (f[4] || 0);
    const total = f.reduce((a, b) => a + b, 0);
    return { idle, total };
  } catch { return null; }
}

function cpuPct() {
  const cur = readProcStat();
  if (!cur) return null;
  let out = null;
  if (prevCpu && cur.total > prevCpu.total) {
    const dTotal = cur.total - prevCpu.total;
    const dIdle = cur.idle - prevCpu.idle;
    out = Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 100)));
  }
  prevCpu = cur;
  return out;   // null on the first sample — reported as unknown, not guessed
}

function memInfo() {
  try {
    const txt = readFileSync("/proc/meminfo", "utf8");
    const grab = (k) => { const m = txt.match(new RegExp(`^${k}:\\s+(\\d+)`, "m")); return m ? Number(m[1]) : null; };
    const totalKb = grab("MemTotal"), availKb = grab("MemAvailable");
    if (totalKb == null) return null;
    const usedKb = totalKb - (availKb ?? 0);
    return { totalMb: Math.round(totalKb / 1024), usedPct: Math.round((usedKb / totalKb) * 100) };
  } catch { return null; }
}

// On-demand with a server-side cache: N browsers polling still means one
// hardware query per TTL window for the whole server.
export async function getTelemetry(getRuns) {
  const now = Date.now();
  if (cache.data && now - cache.at < TTL_MS) return cache.data;
  const [gpus, mem] = await Promise.all([probeGpus(), Promise.resolve().then(memInfo)]);
  const cpu = cpuPct();
  cache = {
    at: now,
    data: {
      ts: now,
      gpus,                       // null when nvidia-smi is missing/failing
      cpuPct: cpu,                // null until the second sample lands
      mem,                        // null when /proc/meminfo is unreadable
      runs: typeof getRuns === "function" ? getRuns() : null,
      // The SDK does not reliably expose per-server MCP connection health,
      // so this stays honestly "unknown" rather than assuming configured
      // servers are connected.
      mcp: "unknown",
      uptimeS: Math.round(process.uptime()),
    },
  };
  return cache.data;
}