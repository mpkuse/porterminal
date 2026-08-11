<p align="center">
  <a href="https://github.com/lyehe/porterminal">
    <img src="assets/banner.jpg" alt="Porterminal - Vibe Code From Anywhere" width="600">
  </a>
</p>

## Personal Fork Notes

This fork is tuned for how I actually use Porterminal on my own machines.

In this fork Porterminal is a **localhost-only app**. It never opens a public Cloudflare
tunnel, and it no longer manages any Tailscale exposure itself. Reaching the terminal from
other devices (over my tailnet) is handled entirely by `dev_stack`, so this repo stays a
plain local service with one job: run the terminal on localhost.

### Running locally

```bash
./run_on_localhost.sh
```

What this does in this fork:

- runs Porterminal with `--no-tunnel` (localhost only, no Cloudflare tunnel, no Tailscale)
- uses `.ptn/run-on-localhost.yaml` for local config (default bind `127.0.0.1`)
- optional `-p/--password` to require a one-time password, `--host`/`--port` to override the
  bind address, and `--snippets PATH` for Quick Commands
- supports `PORTERMINAL_CONFIG_PATH` for managed installations and
  `--password-stdin` for non-interactive password setup by service managers

To install a `porterminal` command in a directory on `PATH`, create a symlink with the
local installer:

```bash
./install_on_localhost.sh ~/.local/bin
porterminal
```

The directory defaults to `~/.local/bin` when omitted. Use `--name COMMAND` to choose a
different command name. The launcher resolves the symlink back to this checkout, so updates
to the checkout are picked up without reinstalling. The installer refuses to use a
non-writable directory and warns when the chosen directory is not on `PATH`.

### Tailnet access via dev_stack

Exposure on my tailnet and the full start/stop lifecycle live in `~/.bin/dev_stack`:

```bash
dev_stack porterminal start     # start + publish on the tailnet via Tailscale Serve
dev_stack porterminal status
dev_stack porterminal stop
dev_stack porterminal restart
dev_stack porterminal clean
```

`dev_stack` drives `run_on_localhost.sh` with `.ptn/run-on-localhost.yaml`, owns the port,
password, snippets, and state, and publishes the app on the tailnet at
`https://<tailnet-host>/`. Pass `--tailscale-no-serve` to keep an instance localhost-only.

### Copy, paste and attachments

Text pasted through any route — Ctrl+V, Ctrl+Shift+V, the toolbar key, or the
Paste button on the selection bar — arrives as a *paste* rather than as typing.
Multi-line text therefore lands in a CLI such as Claude Code or codex as one
block instead of submitting on the first newline.

| | Desktop | Phone |
| --- | --- | --- |
| Select | drag, or **Shift+drag** while Zellij is attached | long-press |
| Copy | Ctrl+Shift+C, Ctrl+Insert, or the Copy button | Copy button |
| Paste | Ctrl+V, Ctrl+Shift+V, or either paste button | toolbar `⎘` |
| Send an image or file | paste it | toolbar `📎` |

**Selecting under Zellij needs Shift.** Zellij turns on mouse tracking, so a
plain drag is forwarded to it — that is what makes pane resizing and Zellij's
own copy mode work. Holding Shift takes the selection instead. A one-time hint
says so the first time a drag comes up empty. On a phone there is no Shift and
none is needed: long-press selects regardless.

**Images and files.** The clipboard belongs to the device running the browser,
so an image on it is not reachable by anything on the server. Pasting one (or
picking one with `📎`) copies it across, writes it to a file here, and types
that path into the terminal. Claude Code and codex both recognise the path and
attach it as a real image.

A pasted image must prove from its leading bytes that it is an image. A file
picked with `📎` is one you chose deliberately, so its type is not
second-guessed and documents come through as well; only its extension is kept,
and the server always names the file itself.

Attachments are written to `$XDG_CACHE_HOME/porterminal/pastes`, owner-only.
Set `PORTERMINAL_PASTE_DIR` to put them elsewhere. The fifty most recent are
kept, anything over a day old is dropped, and the lot is deleted when the
server stops — so a path from a previous session will not still resolve.

`📎` is desktop-capable but exists mainly for phones, where browsers do not put
images on a clipboard a page can read.

The upstream project README continues below and still explains the original project well.

<p align="center">
  <a href="https://pypi.org/project/ptn/"><img src="https://img.shields.io/pypi/v/ptn?style=flat-square&logo=pypi&logoColor=white&label=PyPI" alt="PyPI"></a>
  <a href="https://pypi.org/project/ptn/"><img src="https://img.shields.io/pypi/pyversions/ptn?style=flat-square&logo=python&logoColor=white" alt="Python"></a>
  <a href="https://pypi.org/project/ptn/"><img src="https://img.shields.io/pypi/dm/ptn?style=flat-square&label=Downloads" alt="Downloads"></a>
  <a href="https://github.com/lyehe/porterminal/blob/master/LICENSE"><img src="https://img.shields.io/github/license/lyehe/porterminal?style=flat-square" alt="License"></a>
  <a href="https://github.com/lyehe/porterminal/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/lyehe/porterminal/ci.yml?branch=master&style=flat-square&logo=github&label=CI" alt="CI"></a>
</p>



<p align="center">
  <b>1.</b> <code>uvx ptn</code><br>
  <b>2.</b> Scan the QR<br>
  <b>3.</b> Access your terminal from your phone<br>
</p>

<p align="center">
  <img src="assets/demo.gif" alt="Porterminal demo" width="320">
</p>

## Why

I wanted to vibe code from bed.

**ngrok** requires registration and the free tier sucks. **Cloudflare Quick Tunnel** works great but is hard to use directly on the phone. **Termius** requires complicated setup: port forwarding, firewall rules, key management... Tried **Claude Code web**, but it can't access my local hardware and environment. Also tried **Happy**, but it's too bulky and updates lag behind.

So I built something simpler: **run a command, scan a QR, start typing.**

## Features

- **One command, instant access** - No SSH, no port forwarding, no config files. Cloudflare tunnel + QR code.
- **Actually usable on mobile** - Touch-optimized with momentum scrolling, pinch-to-zoom, swipe gestures, and modifier keys (Ctrl, Alt).
- **Full terminal apps** - vim, htop, less, tmux all work correctly with proper alt-screen buffer handling.
- **Persistent multi-tab sessions** - Sessions survive disconnects. Close the browser, switch networks, reconnect from another device—your shell and running processes are still there. Multiple devices can view the same session simultaneously.
- **Cross-platform** - Windows (PowerShell, CMD, WSL), Linux/macOS (Bash, Zsh, Fish, Nushell, and any shell via `$SHELL`). Auto-detects your shells.

## Install

| Method | Install | Update |
|--------|---------|--------|
| **uvx** (no install) | `uvx ptn` | `uvx --refresh ptn` |
| **uv tool** | `uv tool install ptn` | `uv tool upgrade ptn` |
| **pipx** | `pipx install ptn` | `pipx upgrade ptn` |
| **pip** | `pip install ptn` | `pip install -U ptn` |

**One-line install (uv + ptn):**

| OS | Command |
|----|---------|
| **Windows** | `powershell -ExecutionPolicy ByPass -c "irm https://raw.githubusercontent.com/lyehe/porterminal/master/install.ps1 \| iex"` |
| **macOS/Linux** | `curl -LsSf https://raw.githubusercontent.com/lyehe/porterminal/master/install.sh \| sh` |

Requires Python 3.12+ and [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) (auto-installed if missing).

## Usage

```bash
ptn                    # Start in current directory
ptn ~/projects/myapp   # Start in specific folder
```

| Flag | Description |
|------|-------------|
| `-n, --no-tunnel` | Local network only (no Cloudflare tunnel) |
| `-b, --background` | Run in background and return immediately |
| `-p, --password` | Prompt for password to protect this session |
| `-sp, --save-password` | Save or clear password in config |
| `-tp, --toggle-password` | Set password requirement (on/off/toggle) |
| `-v, --verbose` | Show detailed startup logs |
| `-i, --init` | Create `.ptn/ptn.yaml` config (`-i ""` for auto-discovery, or `-i URL/PATH`) |
| `-c, --compose` | Enable compose mode by default |
| `-u, --check-update` | Check if a newer version is available |
| `-V, --version` | Show version |

## Mobile Gestures

| Gesture | Action |
|---------|--------|
| **Tap** | Focus terminal, clear selection |
| **Long-press** | Start text selection |
| **Double-tap** | Select word |
| **Swipe left/right** | Arrow keys (← →) |
| **Scroll** | Momentum scrolling with physics |
| **Pinch** | Zoom text (10-24px) |

**Modifier keys** (Ctrl, Alt, Shift): Tap once for sticky (one keystroke), double-tap for lock.

**Compose mode** (▤ button): Toggle a text input field where you can type or dictate, edit your text with full mobile editing features (autocorrect, suggestions, cursor positioning), then send to terminal. Useful for longer commands or voice input.

## Configuration

Run `ptn --init` to create a starter config. It auto-discovers project scripts from `package.json`, `pyproject.toml`, or `Makefile` and adds them as buttons:

```bash
ptn -i ""
# Created: .ptn/ptn.yaml
# Discovered 3 project script(s): build, dev, test
```

Or create `ptn.yaml` manually:

```yaml
# Terminal settings
terminal:
  default_shell: nu              # Default shell ID
  shells:                        # Custom shell definitions
    - id: nu
      name: Nushell
      command: nu
      args: []

# Custom buttons (appear in toolbar)
# row: 1 = default row, 2+ = additional rows
buttons:
  - label: "claude"
    send:
      - "claude"
      - 100        # delay in ms
      - "\r"
  - label: "build"
    send: "npm run build\r"
    row: 2         # second button row

# Update checker settings
update:
  notify_on_startup: true   # Show update notification
  check_interval: 86400     # Seconds between checks (default: 24h)

# Security settings
security:
  require_password: true    # Always require password at startup
  password_hash: ""         # Saved password hash (use ptn -sp to set)
  max_auth_attempts: 5      # Max failed attempts before disconnect
```

Config is searched in order: `$PORTERMINAL_CONFIG_PATH`, `./ptn.yaml`, `./.ptn/ptn.yaml`, `~/.ptn/ptn.yaml`.

## Security

Protect your terminal with a password:

**From the UI:** Open Settings (gear icon) and use the Security section to set/change password and toggle password requirement. Changes require server restart.

**From CLI:**

```bash
# One-time password (prompt each session)
ptn -p

# Save password to config (no prompt needed)
ptn -sp
# Password: ****
# Confirm password: ****

# Clear saved password (enter empty password)
ptn -sp
# Password: [press Enter]

# Set or toggle password requirement
ptn -tp on       # Enable
ptn -tp off      # Disable
ptn -tp toggle   # Toggle current state
```

See [docs/security.md](docs/security.md) for details.

## Troubleshooting

**Connection fails?** Cloudflare tunnel sometimes blocks connections. Restart the server (`Ctrl+C`, then `ptn`) to get a fresh tunnel URL.

**Shell not detected?** Set your `$SHELL` environment variable or configure shells in `ptn.yaml`.

## Contributing

Issues and PRs welcome.

```bash
git clone https://github.com/lyehe/porterminal
cd porterminal
uv sync
uv run ptn
```

## License

[AGPL-3.0](LICENSE)
