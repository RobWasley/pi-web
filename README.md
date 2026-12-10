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
- **Sessions**: sidebar list with search filter, new/open/rename/delete, resumes your most recent
  pi session on boot
- **Edit & resend**: hover a message and hit ✎ to re-edit any earlier user message — pi-web
  branches the session tree (same mechanism as the TUI); abandoned branches stay in the session file
- **Model switching**: click the model name in the sidebar footer to pick from your available
  models (session-scoped, like the TUI's Ctrl+P)
- **Run-finished notifications**: opt-in bell in the topbar — native notification where the
  browser allows it, title flash + beep on plain-HTTP LAN as fallback
- **Add to home screen**: web app manifest + icons
- **Images**: upload via paperclip (sent to vision-capable models as `ImageContent`); image paths
  appearing in replies or tool output (e.g. ComfyUI output) render as inline thumbnails
- **Stats**: context-window usage bar per session, compaction count, turns, per-message duration,
  first-token time, and token counts — plus a **compact** button once context passes 60%
- **Queued follow-ups**: messages sent while Pi is working show as chips above the composer and
  drain in order; error bubbles offer a retry
- **@source hints**: type `@docs` (manuals/docsearch), `@web` (live web/crw) or `@ha`
  (Home Assistant) in a message — or any raw `mcp.json` server name — and the run gets a
  source-priority steer for that turn only. Autocomplete on `@`; the message stays untouched
  in the transcript
- **MCP parity**: MCP servers from `~/.pi/agent/mcp.json` are loaded just like the CLI's
  (requires the bundled codemode extension, which is wired on by default)
- **Mobile-friendly**: collapsible sidebar, scroll affordances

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

## Configuration

| Env var | Default | Meaning |
|---|---|---|
| `PORT` | `8091` | Listen port |
| `WORKSPACE` | user home dir | Working directory pi runs in (also where `.uploads/` lives) |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Where pi's config/sessions/models live |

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