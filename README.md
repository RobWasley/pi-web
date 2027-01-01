# pi-web

A ChatGPT-style web UI for [pi](https://github.com/earendil-works/pi-coding-agent), the coding agent.
It embeds the pi SDK **in-process** — one small Node server and a handful of static files, no
framework, no build step. Your pi install is the backend: your models, your auth, your MCP servers,
your sessions, your skills.

![pi-web screenshot](docs/screenshot.png)

## Features

- **Per-client sessions**: every browser gets its own active session — phone and laptop don't
  fight over one conversation. Tabs of the same browser share a session (like ChatGPT tabs).
  Sessions are created lazily, so booting the server opens no session files, and each browser gets
  its own session back after a restart
- **Background runs**: switch to another session or start a new chat and the run carries on. The
  sidebar marks it running, then done or failed, and a note offers to take you back to it
- **Pick it up on another device**: opening a session that another browser has open asks first, then
  moves it over live, run and all. A session file is never open twice, which is what corrupts them
- **Chat** with streaming responses, syntax-highlighted markdown (highlight.js), collapsible
  thinking blocks and tool calls, copy-as-Markdown on replies
- **Sessions**: sidebar list with date grouping (Today / Yesterday / Earlier), full-transcript
  search, new/open/rename/delete, resumes your most recent pi session on boot
- **Edit & resend**: ✎ on any earlier user message re-edits it — pi-web branches the session tree
  (same mechanism as the TUI); abandoned branches stay in the session file. ⑂ forks a new session
  from any point; ↻ retries failed runs
- **Steer or queue**: while Pi is working, the composer reveals `[■ stop · ⚡ steer · ⏳ queue]` —
  Enter **steers** the current run mid-flight, anything else queues as a chip that drains at real
  delivery
- **Model & thinking level**: pick from your available models and thinking levels in the sidebar
  footer (session-scoped, like the TUI's Ctrl+P)
- **Reasoning visibility**: collapsible thinking and tool-call blocks (tool-call walls collapse
  into groups), with 🧠/🔧 expand and ⤓ tail toggles, and a per-message meta line: duration,
  first-token time, and token counts
- **Run-finished notifications**: opt-in bell in the topbar — native notification where the
  browser allows it, title flash + beep on plain-HTTP LAN as fallback
- **Add to home screen**: web app manifest + icons
- **Images**: upload via paperclip (sent to vision-capable models as `ImageContent`); image paths
  appearing in replies or tool output (e.g. ComfyUI output) render as inline thumbnails
- **Stats & compaction**: context-window usage bar per session, compaction count, turns, plus a
  **compact** button once context passes 60%
- **Pixel companion & diorama** (opt-in per browser, Settings → Appearance → Pixel mode): a grumpy
  slice of bread lives beside the composer — XP, levels and achievements; the room reacts to the
  session (context clutter, comfort tiers, compaction memory shelves, a todo whiteboard), naps are
  capped and cycle with idle acts (coffee breaks, window-watching, whiteboard doodles, and
  outings with the unlocked furniture and the garden — one `OUTINGS` table in `public/js/pet.js`), long
  runs send him off for coffee, a snack, a file or a look at the servers (`ERRANDS`), the
  furniture is clickable, he carries on undisturbed when you switch
  session or refresh the page, and the sidebar shows a per-session
  status glyph. A sprite editor and personality presets live in `pet-studio.html`
- **Chat link** (`public/js/chatlink.js`): his strip shows what Pi is doing and for how long, and
  clicking it jumps to that step; when a run ends it says so, and stays up until you've seen the
  reply. He looks up while you type, carries your message to the desk, stacks queued ones on his
  monitor, and doesn't celebrate a run you stopped or one that failed
- **Companion display modes** (the hide / strip / house buttons under the message box, which never
  move; per browser):
  - **Strip** (default) — the classic ~88px strip above the composer, one floor tall: its camera
    follows him up and down the spiral stairs
  - **House** — the whole house at once: living room and bedroom, break room and office, with
    the garden between them
  - **Hide** — the diorama hides and the conventional busy-status line returns; the companion's
    state, XP and position are preserved and the engine is suspended, so restoring is instant
- **Companion management panel** (the manage button beside them, in either view): **World** (current activity, room, time of day,
  weather, season, server health, and click-a-furniture details), **Decor** (unlocked cosmetics
  for every room, plus the furniture still to come),
  **Trophies** (the existing level/rank/XP/achievement state — reused, never a second progression
  system) **Journal** (a bounded, clearable activity log) and **Settings** (personality, weather
  place, pet studio, reset). The sidebar level indicator opens
  the panel directly
- **Day, night & seasons**: the sky follows the real sun at your weather location, drifting
  gradually through dawn, day, dusk and night, with seasonal garden tints
  (spring flowers, autumn leaves, winter greens) layered over the artwork. The weather system
  stays authoritative for precipitation — season never makes it snow. Rare ambient events (a
  garden bird, a shooting star, drifting autumn leaves) come with cooldowns
- **Server telemetry** (read-only, `/api/telemetry`): GPU utilisation/temperature/memory via a
  fixed `nvidia-smi` query, CPU and memory from `/proc`, and the number of active agent runs —
  cached server-side (15s) so many browsers never trigger repeated hardware queries. Represented
  in the world by a desk fan (spins with GPU heat, with hysteresis so it never flickers) and a
  network light. **Limitations, by design**: MCP connection health is reported as *unknown* (the
  SDK doesn't expose it), CPU is unknown until the second sample, and a machine without
  nvidia-smi simply shows "unavailable" — nothing is ever invented. Telemetry failure never
  interrupts chat or the companion
- **Unlocks**: levels 2–12 furnish the house (`FURNITURE` in `public/js/game.js` is the one table
  behind the drawing, the level-up effects and the Decor tab), and decorations gate on the levels
  and achievements you already earn (no currency, no purchases, no new grind). Session comfort
  upgrades stay session-scoped;
  cosmetics belong to the companion across sessions. Existing progression is preserved by a
  versioned localStorage migration (v1 → v2), and multi-tab guards keep stale tabs from
  overwriting newer progress
- **Journal**: deterministic, template-generated entries from real events (errands, naps,
  compactions, level-ups, achievements, first snowfall, decor changes, ambient events) — never an
  LLM, never conversation contents. Bounded at 60 entries, clearable without touching progression
- **Real weather in the garden**: Open-Meteo current conditions, fetched browser-side and cached
  30 minutes — no key, silent offline. The place is yours to choose in Settings (geocoded on
  save; Gloucester by default): rain and snow fall on everything outdoors, roofs included, and
  frost and wind dress the garden; the page backdrop is deliberately left alone
- **Export**: ⬇ in the topbar saves the transcript as Markdown
- **@source hints**: type `@docs` (manuals/docsearch) or `@web` (live web/crw) in a message —
  or any raw `mcp.json` server name, e.g. `@ha-mcp` — and the run gets a source-priority steer
  for that turn only. Autocomplete on `@`; the message stays untouched in the transcript
- **MCP parity**: MCP servers from `~/.pi/agent/mcp.json` are loaded just like the CLI's
  (requires the bundled codemode extension, which is wired on by default); the ⚙ settings page
  selects which servers each session loads
- **Settings page**: ⚙ in the topbar edits `~/.pi/agent/piweb.yaml` — Telegram, model/thinking
  defaults, MCP selection, upload caps, extra addresses — plus service Reload/Restart buttons
- **Mobile-friendly**: collapsible sidebar, scroll affordances

## Telegram bridge (optional)

pi-web includes a Telegram bridge in-tree — enable it in **Settings → Telegram** with your bot
token and your Telegram user id (`allowedUserId`;
leave it at 0 and the bridge pairs with
the **first** person to message the bot, so set it). One
service then serves both the web UI and Telegram:

- Chat with Pi from Telegram; bridge sessions live under a separate `sessions/telegram/` dir and
  show in a **Telegram** sidebar tab
- `/new`, `/sessions`, `/resume <n>`, `/thinking`, `/tools` (relay thinking/tool output to the
  chat), `/status`, `/help`
- The live bridge session gets a **read-only viewer** in the web UI — the transcript follows the
  bridge, and nothing can be written to it from either side

The bot token is stored in `piweb.yaml` (mode 0600) and is never echoed back by the API.

## Requirements

- **Node.js 20+**
- **A working pi install on the same machine and user**: pi CLI installed, authenticated, with at
  least one model configured. pi-web reads `~/.pi/agent` (models, auth, MCP config, sessions,
  skills) exactly like the CLI does — override the location with `PI_CODING_AGENT_DIR`.

## Install

```bash
git clone https://github.com/RobWasley/pi-web.git
cd pi-web
npm install
node server.mjs
# → pi-web listening on :8091
```

Open `http://localhost:8091` (or `http://<host>:8091` from your LAN).

### systemd (optional)

```bash
mkdir -p ~/.config/systemd/user
cp systemd/pi-web.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now pi-web
```

Adjust the `ExecStart` node path if `node` isn't on systemd's PATH (see the comment in the unit).

## Development

`server.mjs` is the HTTP API, `live.mjs` owns open sessions (one file, one live session, handed
between clients), `guard.mjs` decides who may call, `config.mjs` is `piweb.yaml`. `npm test` runs
both suites:

- `npm run test:chat` — `scripts/chat-test.mjs` runs a throwaway server against a fake model on
  localhost, so real runs go end to end with no tokens spent: sending, tools, edit, fork, rename,
  delete, background runs, moving sessions between devices, unsafe replies, request checks, settings
- `npm run probe` — `scripts/probe.mjs` boots a throwaway server on a spare port (isolated agent
  dir, disposable sessions — production sessions are never touched), drives headless Chrome
  through the companion's regression suite and exits non-zero on any failure. The suite covers the
  original mechanics (sleep cycle, idle acts, doorways, trees, memory shelves, achievements,
  clickable furniture, level-up pop-in), weather rendering, the companion-evolution layer (display
  modes and state preservation, moving between floors, outdoor-only rain, furniture unlocks, seasonal palette,
  ambient events, decor unlocks, achievement persistence, journal retention, telemetry endpoint
  and furniture taps, multi-tab sync, sprite round-trip), mobile overflow in both compact and
  expanded modes, Pet Studio compatibility and console cleanliness. Deterministic where it can be:
  seeded weather, simulated clocks for event scheduling. Frontend-only
  changes need no server restart; the suite starts its own instance.

### Companion browser-local state

Everything the companion adds is per-browser localStorage, versioned and migration-guarded:

| Key | Contents |
|---|---|
| `piweb-game` | progression + achievements + decor selections (v2; v1 migrates on load) |
| `piweb-pet-mode` | display mode: `compact` / `expanded` / `focus` |
| `piweb-bread`, `piweb-bread-sprite`, `piweb-bread-personality` | companion on/off, custom body, personality |
| `piweb-journal` | bounded activity journal (60 entries) |
| `piweb-weather`, `piweb-weather-loc` | garden weather cache + chosen place |
| `piweb-telemetry-cache` | last telemetry reading (offline fallback) |

## Configuration

| Env var | Default | Meaning |
|---|---|---|
| `PORT` | `8091` | Listen port |
| `WORKSPACE` | user home dir | Working directory pi runs in (also where `.uploads/` lives) |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Where pi's config/sessions/models live |

Most settings are also editable from the ⚙ settings page, which writes `~/.pi/agent/piweb.yaml`
(mode 0600 — it can hold your Telegram bot token).

## Security — read this

**There is no authentication.** The server binds all interfaces and exposes a full shell-equivalent
surface (pi's tools, including bash, plus whatever MCP servers you have configured). It is designed
for a trusted LAN, exactly like sitting at the machine's terminal.

**Never expose it to the internet** without putting proper authentication and TLS in front of it.

What it does protect against is your own browser being used against you:

- requests sent by pages on other websites are refused
- it only answers to IP addresses, local names (`pi`, `pi.local`, `.lan`, `.home.arpa`, `.ts.net` …)
  and names you list. **Behind a proxy with its own domain?** Add it under Settings → Access, or as
  `server.allowedHosts` in `piweb.yaml`
- replies are sanitised (DOMPurify) and a Content-Security-Policy stops any script that isn't ours

## Notes

- Don't open the *same* session in pi-web and the pi TUI at the same time: pi session files are
  append-only JSONL with no cross-process locking, and concurrent writers can corrupt them.
- Uploads are capped at 50 MB; images kept in the history payload are capped at 2 MB each.
- The `/img?path=` endpoint serves any image file readable by the server process (extension
  allowlist only) — fine for LAN, another reason not to expose this publicly.

## License

MIT