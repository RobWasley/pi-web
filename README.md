# pi-web

A ChatGPT-style web UI for [pi](https://github.com/earendil-works/pi-coding-agent), the coding agent.
It embeds the pi SDK **in-process** — one small Node server and a handful of static files, no
framework, no build step. Your pi install is the backend: your models, your auth, your MCP servers,
your sessions, your skills.

![pi-web screenshot](docs/screenshot.png)

## Features

- **Per-client sessions**: every browser gets its own active session — phone and laptop don't
  fight over one conversation. Tabs of the same browser share a session (like ChatGPT tabs).
  Sessions are created lazily, so booting the server opens no session files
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
  capped and cycle with idle acts (coffee breaks, window-watching, whiteboard doodles), the
  furniture is clickable, session switches get an entrance, and the sidebar shows a per-session
  status glyph. A sprite editor and personality presets live in `pet-studio.html`
- **Real weather in the garden**: Open-Meteo current conditions, fetched browser-side and cached
  30 minutes — no key, silent offline. The place is yours to choose in Settings (geocoded on
  save; Gloucester by default): rain, snow, frost and wind dress the garden; the page backdrop is
  deliberately left alone
- **Export**: ⬇ in the topbar saves the transcript as Markdown
- **@source hints**: type `@docs` (manuals/docsearch) or `@web` (live web/crw) in a message —
  or any raw `mcp.json` server name, e.g. `@ha-mcp` — and the run gets a source-priority steer
  for that turn only. Autocomplete on `@`; the message stays untouched in the transcript
- **MCP parity**: MCP servers from `~/.pi/agent/mcp.json` are loaded just like the CLI's
  (requires the bundled codemode extension, which is wired on by default); the ⚙ settings page
  selects which servers each session loads
- **Settings page**: ⚙ in the topbar edits `~/.pi/agent/piweb.yaml` — Telegram, model/thinking
  defaults, MCP selection, upload caps — plus service Reload/Restart buttons
- **Mobile-friendly**: collapsible sidebar, scroll affordances

## Telegram bridge (optional)

pi-web includes a Telegram bridge in-tree — enable it in **Settings → Telegram** with your bot
token and your Telegram user id (`allowedUserId`; without it the bridge ignores everyone). One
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

- `npm run probe` — `scripts/probe.mjs` boots a throwaway server on a spare port, drives headless
  Chrome through the companion's regression suite (weather rendering, sleep cycle, idle acts,
  doorways, trees, memory shelves, achievements, clickable furniture) and exits non-zero on any
  failure. Frontend-only changes need no server restart; the suite starts its own instance.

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

## Notes

- Don't open the *same* session in pi-web and the pi TUI at the same time: pi session files are
  append-only JSONL with no cross-process locking, and concurrent writers can corrupt them.
- Uploads are capped at 50 MB; images kept in the history payload are capped at 2 MB each.
- The `/img?path=` endpoint serves any image file readable by the server process (extension
  allowlist only) — fine for LAN, another reason not to expose this publicly.

## License

MIT