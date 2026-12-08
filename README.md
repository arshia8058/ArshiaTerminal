<p align="center"><img src="public/assets/logo.svg" width="84" alt="ArshiaTerminal logo"></p>

<h1 align="center">ArshiaTerminal</h1>

<p align="center"><b>A genuine Linux terminal in your browser — upload one ZIP, extract it, run it, get an HTTPS link.</b><br>
Real PTY shell · Cloudflare Quick Tunnel · password login · mobile-friendly · no domain, no Docker, no relay server.</p>

<p align="center">
<a href="https://github.com/arshia8058/ArshiaTerminal/releases/latest">Download</a> ·
<a href="#quick-start-for-beginners">Quick start</a> ·
<a href="#altare-deployment-guide">Altare guide</a> ·
<a href="#security-warnings">Security</a>
</p>

---

ArshiaTerminal is a self-hosted web terminal inspired by [sshx](https://github.com/ekzhang/sshx), with a different deployment model:
you upload **one small ZIP** to your own Linux server (or a Node.js host such as Altare), extract it, run it, and it prints a public
`https://….trycloudflare.com` URL. Open that URL on your phone or computer, enter the password from the console, and you
are in a **real interactive shell on that server** — `bash` when available, POSIX `sh` otherwise. Nothing is simulated.

## Screenshots

| Login | Terminal | Status panel |
|---|---|---|
| ![Login page](docs/screenshots/login.png) | ![Terminal](docs/screenshots/terminal-desktop.png) | ![Status panel](docs/screenshots/status-panel.png) |

| Mobile login | Mobile terminal with extra keys |
|---|---|
| <img src="docs/screenshots/mobile-login.png" width="260" alt="Mobile login"> | <img src="docs/screenshots/mobile-terminal.png" width="260" alt="Mobile terminal"> |

*Real screenshots taken by the Playwright test suite (`tests/ui.playwright.js`); the status-panel shot was taken through a live Cloudflare Quick Tunnel.*

## Features

- **Genuine terminal** — [node-pty](https://github.com/microsoft/node-pty) pseudo-terminal + [xterm.js](https://xtermjs.org) over an authenticated WebSocket. Real stdin/stdout/stderr, ANSI/256/true colour, arrow keys, Tab completion, Ctrl+C / Ctrl+D, `vim`, `htop`, `top`, etc.
- **Root and user modes** — the shell runs with exactly the UID the program was started with. UID 0 → real root shell (clearly flagged). Anything else → that user's permissions. Never escalates, never fakes.
- **Automatic Cloudflare Quick Tunnel** — finds `cloudflared`, or downloads the official binary for x86_64/ARM64 and **verifies its SHA-256** against Cloudflare's published checksums. The URL is printed **only after an HTTPS request through it has reached this process**. Auto-restart with back-off if the tunnel dies; health checks every minute.
- **Security** — 24-character random password (~139 bits) from `crypto.randomBytes`, scrypt hashing, HttpOnly + SameSite=Strict (+ Secure over HTTPS) session cookies, idle/absolute expiry, per-IP + global brute-force lockout, Origin checks on login and WebSocket, strict CSP, no directory listing, password never written to the shell environment.
- **Multiple sessions & reconnect** — several terminals in tabs; refresh the page or lose the network and you re-attach to the *same* shell with its scrollback.
- **Startup diagnostics** — checks process spawning, executable files, shells, `/dev/ptmx`, a real PTY round-trip, port binding and outbound network, and reports the exact limitation instead of starting a fake terminal.
- **Mobile-first dark UI** — black/charcoal with neon-green accents, extra-keys bar (Esc, Tab, Ctrl, Alt, arrows, ^C) on touch devices, status panel with distro, kernel, architecture, user, mode, tunnel and terminal status.
- **Lightweight** — a 0.3 MB download; one extra process (`cloudflared`); starts in well under a second once its one-time downloads are done.

## Download

From the [latest release](https://github.com/arshia8058/ArshiaTerminal/releases/latest) download **one file**: `ArshiaTerminal-vX.Y.Z.zip` (≈ 0.3 MB; `SHA256SUMS.txt` holds its checksum). It contains:

| File | What it is |
|---|---|
| `index.js` | The whole app in one JavaScript file: server, web UI, and the `node-pty` terminal addon for x64/arm64 × glibc/musl. Nothing to `npm install`, no compiler. |
| `package.json` | `npm start` / Node.js hosting panels. No dependencies. |
| `start.sh` | Launcher for a plain Linux server. Uses Node.js ≥ 18 if installed; otherwise downloads the official Node.js LTS for your CPU from nodejs.org into `./runtime`, verifies it against `SHASUMS256.txt`, and runs the app. No root, no apt. |
| `QUICKSTART.txt` | These steps in short. |

Everything else is installed automatically on the first start, in folders next to `index.js`: `cloudflared` (latest official build, SHA-256 verified) and the terminal addon in `.arshiaterminal/`, and Node.js in `runtime/` (only when `start.sh` had to fetch it). Internet access is needed for the tunnel and for these one-time downloads.

> The ~100 MB standalone executables and the loose `ArshiaTerminal-node.js` of [v1.0.0](https://github.com/arshia8058/ArshiaTerminal/releases/tag/v1.0.0) are still available there; from v1.0.1 the ZIP replaces them (its `index.js` is the same single-file app).

## Quick start (for beginners)

On your Linux server (Ubuntu/Debian VPS, x86_64 or ARM64 — Node.js is **not** required):

```bash
# 1. Download the ZIP into a new folder
mkdir arshiaterminal && cd arshiaterminal
curl -fLO https://github.com/arshia8058/ArshiaTerminal/releases/download/v1.0.1/ArshiaTerminal-v1.0.1.zip
# 2. Extract it (no unzip? use: python3 -m zipfile -e ArshiaTerminal-v1.0.1.zip .)
unzip ArshiaTerminal-v1.0.1.zip
# 3. Run it (first start downloads Node.js if needed, then cloudflared — both checksum-verified)
sh start.sh
```

If Node.js ≥ 18 is already installed, `node index.js` does the same. You will see:

```text
ArshiaTerminal v1.0.1

Initializing application...
Detecting Linux environment...
Detecting CPU architecture...
Checking shell availability...
Initializing terminal service...
Initializing authentication...
Starting Cloudflare Quick Tunnel...

Terminal is ready!

URL: https://example-words-here.trycloudflare.com

Password: AbCdEf-GhJkLm-NpQrSt-UvWxYz
Authentication: ENABLED
Terminal: ONLINE (USER mode, ubuntu)
Tunnel: ONLINE
```

4. Open the URL on any device, type the password, and you have a shell. Press **Ctrl+C** in the console to stop everything.

> Tip: to keep it running after you close SSH, use `tmux`/`screen`, or `nohup sh start.sh > arshia.log 2>&1 &` (the password is then in `arshia.log` — delete the file when done).

## Altare deployment guide

[Altare](https://altare.gg) Node.js apps run `node /home/container/<MAIN_FILE>` (default `index.js`) inside a Debian 12 container as an unprivileged user, after `npm install` when a `package.json` exists. The ZIP is made for exactly this:

1. Create a **Node.js** app (the free tier is enough).
2. In **Files**, upload `ArshiaTerminal-v1.0.1.zip`, then use **Unarchive / Extract** on it in `/home/container`. `index.js`, `package.json`, `start.sh` and `QUICKSTART.txt` must end up directly in `/home/container` (not in a sub-folder). You can delete the ZIP afterwards.
3. In **Startup**, keep the main file / `MAIN_FILE` = **`index.js`** (the default).
4. Press **Start**. `npm install` finishes instantly (there are no dependencies), then the console shows the diagnostics, `Terminal is ready!`, the URL and the password. `cloudflared` is downloaded and verified into `/home/container/.arshiaterminal/` on the first start.
5. Open the URL and log in. The terminal runs as the container's user (non-root) in `/home/container`.

Console commands (type into the panel's command box): `status`, `url`, `rotate-password`, `restart-tunnel`, `stop`. The same steps work on other Pterodactyl/Pelican Node.js eggs.

Environment measured on a real Altare free Node.js app (Singapore, 2026-12-08) — see [Testing status](#testing-status) for the full run there:
Node 20.20.2, x86_64, Debian 12 (glibc 2.36), UID 988 with no `/etc/passwd` entry (handled), `/dev/ptmx` + `/dev/pts` present,
`bash`/`sh` present, executing files allowed in `/home/container` and `/tmp` (a 100 MB tmpfs — ArshiaTerminal stores `cloudflared` next to the app instead),
loopback port binding allowed, outbound DNS/HTTPS and Cloudflare edge port 7844 reachable.

## Startup options

```text
sh start.sh [options]      (or: node index.js [options])
  --port <n>              Local port (default 7681, falls back to a free port if busy)
  --host <addr>           Bind address (default 127.0.0.1: only reachable through the tunnel)
  --no-tunnel             Don't start the tunnel (local/LAN use; combine with --host 0.0.0.0)
  --tunnel-protocol <p>   http2 | quic | auto (default http2: TCP 443, works where UDP is blocked)
  --shell <path>          Shell to run (default: bash, then sh/dash/ash/busybox)
  --max-sessions <n>      Concurrent terminals (default 4)
  --session-hours <n>     Login lifetime (default 12 h; idle timeout 2 h)
  --data-dir <dir>        Where cloudflared and the extracted PTY addon are kept
  --diagnose              Print environment diagnostics and exit
  --selftest              Open a real PTY + start the web server, then exit 0/1
  --debug, -v/--version, -h/--help
```

Environment variables: `ARSHIA_PASSWORD` (fixed password, ≥ 12 chars), `ARSHIA_PORT`, `ARSHIA_HOST`, `ARSHIA_SHELL`, `ARSHIA_DATA_DIR`,
`ARSHIA_NO_TUNNEL=1`, `ARSHIA_TUNNEL_PROTOCOL`, `ARSHIA_MAX_SESSIONS`, `ARSHIA_CLOUDFLARED` (path to your own cloudflared).

## Root mode

ArshiaTerminal reads the **real and effective UID** of its own process at startup:

- **UID 0 (root)** → the web terminal is a genuine **root shell**. The console prints a red `WARNING: ROOT MODE`, the UI shows a red **ROOT** badge and a warning in the status panel. Child processes keep root privileges.
- **Any other UID** → a normal shell with that user's permissions. `sudo` works only if that user could already use `sudo`.

It never calls `sudo`, `su`, setuid helpers or capabilities, and never reports root when it isn't root.

> ⚠️ **Exposing a root terminal on the internet gives anyone who logs in complete control of the server** — files, users, network, everything. Prefer running as a regular user. If you need root, keep the password secret, keep sessions short, and stop the program when you're done.

## Authentication

- On every start a new **24-character random password** is generated with a CSPRNG (rejection sampling, ~139 bits) and printed to the console once. Only an **scrypt** hash (N=2¹⁵, r=8, random salt) is kept in memory; comparison is constant-time.
- Set `ARSHIA_PASSWORD` to use your own (≥ 12 characters). It is removed from the process environment and never passed to shells or `cloudflared`.
- Logging in creates a random 256-bit session token in an **HttpOnly, SameSite=Strict** cookie (**Secure** when served over HTTPS, i.e. via the tunnel). Only its SHA-256 is stored. Sessions expire after **2 h idle / 12 h total**; logout or `rotate-password` invalidates them and **closes their live terminal connections** immediately.
- **Brute force:** 5 free attempts per IP, then lockouts of 30 s doubling up to 1 h; plus a global cap of 50 failures per 15 min. Every failure waits 400–700 ms.
- **WebSocket** upgrades require a valid session cookie *and* a same-origin `Origin` header (prevents cross-site WebSocket hijacking). Login also requires a same-origin `Origin` and a JSON body.
- Headers: strict Content-Security-Policy, `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, HSTS over HTTPS, `noindex`.

## How Cloudflare Quick Tunnel works here

[Quick Tunnels](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/) give a free random `*.trycloudflare.com` HTTPS address without an account, token or domain. ArshiaTerminal:

1. Uses `cloudflared` from `ARSHIA_CLOUDFLARED` or `PATH`, a previously downloaded copy, or downloads the **latest** official `cloudflared-linux-amd64`/`arm64` from `github.com/cloudflare/cloudflared/releases` (the same file as `releases/latest/download/…`, resolved without the rate-limited API). It is stored in a writable folder next to the program (`.arshiaterminal/bin/`, never `/usr/local/bin`) and made executable. Its SHA-256 must match Cloudflare's published checksum (release notes, cross-checked with GitHub's asset digest when the API is reachable); if that can't be fetched, a pinned release (2026.12.0) with built-in checksums is used. A mismatch aborts — an unverified binary is never run.
2. Runs `cloudflared tunnel --no-autoupdate --protocol http2 --url http://127.0.0.1:<port>` and reads the `trycloudflare.com` URL from its log. **HTTP/2 over TCP 443 is the default** because QUIC (UDP 7844) is often blocked on panel hosts such as Altare; override with `--tunnel-protocol quic|auto` or `ARSHIA_TUNNEL_PROTOCOL`. The web server listens on loopback only.
3. Reads the assigned URL, then requests a secret random path through the public URL; only when that request reaches this process is the tunnel reported **ONLINE**.
4. Re-checks every 60 s; after 3 failed checks, or if `cloudflared` exits, it restarts it with exponential back-off (longer if Cloudflare rate-limits). **A restart gives a new URL**, which is printed to the console.
5. On exit (Ctrl+C, SIGTERM, `stop`) it terminates `cloudflared` and every shell.

Traffic: browser ⇄ Cloudflare edge (HTTPS) ⇄ outbound connection from `cloudflared` ⇄ `127.0.0.1`. No inbound port needs to be opened. Cloudflare can see the traffic it proxies, as with any Cloudflare-proxied site. Quick Tunnels are meant for testing and personal use and have no uptime guarantee.

## Architecture

```text
src/
├── main.js                startup sequence, console output, signals, console commands
├── system/detect.js       distro, kernel, arch, libc, real UID/user, shells
├── system/diagnostics.js  spawn / exec / PTY round-trip / bind / network checks
├── terminal/manager.js    node-pty sessions, scrollback ring buffer, reconnect, cleanup
├── terminal/native.js     loads pty.node (embedded in bundles, extracted + dlopen'ed)
├── auth/                  password (scrypt), sessions, brute-force limiter
├── server/                HTTP routes, WebSocket, security headers, static assets
├── tunnel/cloudflared.js  locate / download / verify cloudflared
├── tunnel/quick-tunnel.js run, verify, health-check and restart the Quick Tunnel
└── utils/                 config, logging, paths, HTTPS helpers
public/                    index.html, css/app.css, js/app.js, assets/logo.svg
scripts/                   build-bundle.js, build-sea.js, collect-native.js, build-native-docker.sh, fetch-node.sh
tests/                     e2e.js, tunnel-e2e.js, ui.playwright.js
```

The tunnel layer is isolated in `src/tunnel/`, so named tunnels with custom domains can be added later without touching the terminal or auth code.

### How the single-file app is built (and the native-addon problem)

`node-pty` contains a C++ addon (`pty.node`) that bundlers can't simply include. ArshiaTerminal handles it explicitly:

1. CI compiles `pty.node` in **Debian 11 (glibc 2.31)** and **Alpine (musl)** containers on x86_64 and ARM64 runners — old glibc keeps the binary portable.
2. `esbuild` bundles the app, `ws`, node-pty's JS and the web UI into one file (`index.js`), and embeds all four `pty.node` builds (base64).
3. At runtime the matching addon is written to the data directory (next to the program, or `~/.cache/arshiaterminal`, or `/tmp`, whichever allows executing files) and loaded with `process.dlopen` — checksummed, re-used on later starts.
4. `scripts/build-zip.js` packs `index.js`, a dependency-free `package.json`, `start.sh` and `QUICKSTART.txt` into the release ZIP. (`scripts/build-sea.js` can still build a standalone Node SEA executable locally; it is no longer published.)

Build locally (Linux, Node 22, C++ toolchain): `npm ci && node scripts/collect-native.js && npm run build` → `dist/ArshiaTerminal-v<version>.zip`.

## Supported systems

| | Status |
|---|---|
| Ubuntu 22.04 / 24.04, x86_64 and ARM64 | Primary target — `node index.js` and `start.sh` tested in CI (see below) |
| Ubuntu 20.04, Debian 11/12, other glibc ≥ 2.28 distros without Node.js | `start.sh` fetches Node.js LTS — tested in CI on Ubuntu 20.04, Debian 12 and Ubuntu 24.04 containers |
| Alpine / musl | Needs Node.js ≥ 18 from the package manager (`apk add nodejs`; nodejs.org has no musl build) — `node index.js` and `start.sh` tested in CI |
| Node.js hosting panels (Altare, Pterodactyl eggs) | ZIP extracted, `index.js` as main file — see [Testing status](#testing-status) |
| 32-bit, macOS, Windows | Not supported |

## Testing status

Everything marked *tested* was executed against the real program (no mocks). Test sources are in `tests/`; CI runs them on every push (see the Actions tab).

**Tested**

- Real PTY shell: command execution, real `/dev/pts/N`, `TERM=xterm-256color`, ANSI colours, resize (`stty size` follows the browser), interactive stdin (`cat`), Ctrl+C, Ctrl+D, Tab completion, arrow-key history, multiple concurrent sessions, session limit, reconnect with scrollback and preserved shell state, logout closing live sockets, graceful shutdown killing every shell — `tests/e2e.js` (47 checks).
- **User mode** (non-root) and **root mode** (`sudo`, UID 0): shell UID equals process UID, root can write `/root`, user can't.
- Security: unauthenticated / forged-cookie / cross-origin WebSockets rejected, login without/with foreign Origin rejected, brute-force lockout (HTTP 429), no directory listing, path traversal, CSP without violations, password absent from served files and shell environment.
- **Real Cloudflare Quick Tunnel**: download + SHA-256 verification of cloudflared, URL announced only after verification, login + shell over HTTPS/WSS through `trycloudflare.com`, Secure cookie + HSTS over the tunnel, anonymous WSS rejected through the tunnel, `cloudflared` killed → automatic restart with a new working URL, `cloudflared` terminated on shutdown — `tests/tunnel-e2e.js`.
- **Browser** (Playwright/Chromium, desktop and Pixel 7 emulation), locally and through a live tunnel: login, show/hide password, wrong-password error, typing, colours, status panel, resize, refresh → same session, tabs, logout, mobile extra keys (^C, Ctrl modifier) — `tests/ui.playwright.js`.
- Environments (v1.0.1, everything run from the **extracted release ZIP**): Debian 13 ARM64 (development sandbox: `node index.js` and `start.sh`, root + non-root, `start.sh` Node.js download via curl, python3 and node fallbacks, checksum-mismatch refusal, real tunnel). GitHub Actions: Ubuntu 22.04 & 24.04 on x86_64 and ARM64 (`node index.js` on Node 20 and `start.sh` with system Node and with its own downloaded Node.js LTS, root + non-root); containers with **no Node.js** where `start.sh` downloads it as a non-root user with no passwd entry: Ubuntu 20.04 (curl), Debian 12 (wget only), Ubuntu 24.04 (python3 only), and a bare Ubuntu 22.04 with no download tool (must exit with a clear error); Altare/Pterodactyl egg image (Pelican `yolks:nodejs_20`, `npm install` then `node index.js`, random UID); Alpine/musl without bash (`node index.js` and `start.sh`); real tunnel + browser tests on x86_64 and ARM64 via `start.sh`.

**Partially tested**

- **Altare** (real free Node.js app, Singapore, 2026-12-08, v1.0.0-era build): `ArshiaTerminal-node.js` uploaded as `index.js` started with the stock startup command, passed diagnostics, downloaded and SHA-256-verified cloudflared (pinned fallback, because Altare's shared IP got HTTP 403 from the GitHub API), announced a verified `trycloudflare.com` URL, accepted the password over the public URL and gave a real `bash` on `/dev/pts/1` as UID 988 (user mode); `status` and `stop` console commands worked. *Partial* because that run used the build from the commit just before v1.0.0; the final file only changes the tunnel defaults (HTTP/2, latest-release lookup without the API) and was verified locally and in CI, including the Altare-like container — not re-run on Altare itself. The v1.0.1 ZIP flow (upload → extract → `index.js`) was **not** run on Altare; it is covered by the egg image in CI (same `npm install` + `node index.js` startup).
- Mobile: Chromium mobile emulation only — not a physical Android/iOS device.
- Resource usage: memory measured (v1.0.0: ≈ 50 MB RSS for the standalone binary with 2 shells); no long-running load test.

**Untested**

- Long uptimes (days), Cloudflare-side outages, very slow links.
- Firefox and Safari (only Chromium was automated).
- Kernels/containers with seccomp or AppArmor profiles that block `forkpty` (diagnostics will report it, but no such host was available).

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Permission denied` when starting | Run it as `sh start.sh` (no execute bit needed). If Node.js or cloudflared can't execute, the folder is on a `noexec` filesystem — extract the ZIP somewhere else (e.g. your home folder). |
| `No download tool found` / `could not download` (start.sh) | Install curl as root (`apt-get install -y curl ca-certificates`), or install Node.js ≥ 18 yourself and run `node index.js`. |
| `index.js not found` / panel says `Cannot find module '/home/container/index.js'` | The ZIP was extracted into a sub-folder. Move its four files up into the app's root folder. |
| `PTY devices: FAIL` / `PTY session: FAIL` | The host doesn't provide pseudo-terminals (`/dev/ptmx`/`/dev/pts` missing or blocked). ArshiaTerminal deliberately refuses to fake a terminal; use another host or ask the provider. |
| `No embedded pty.node for linux-…` | Unsupported platform (only x64/arm64, glibc/musl). |
| `GLIBC_2.xx not found` / downloaded Node.js does not run | Official Node.js builds need glibc ≥ 2.28 (Ubuntu 20.04+, Debian 10+). On older systems install a Node.js ≥ 18 that works there and run `node index.js`. |
| Tunnel stays OFFLINE | Run `--diagnose`. Outbound TCP 443 to `api.trycloudflare.com` and to the Cloudflare edge (port 7844 TCP for HTTP/2, the default) must be allowed. A `429` means Cloudflare is rate-limiting Quick Tunnels from your IP — it retries with back-off. |
| `cloudflared checksum mismatch` | The download was corrupted or tampered with; it was not executed. Retry, or install cloudflared yourself and set `ARSHIA_CLOUDFLARED`. |
| URL changed | Quick Tunnels get a new address whenever cloudflared restarts. The new URL is printed; type `url` in the console to see it. |
| "Too many failed attempts" | Wait for the lockout (shown in seconds) or restart the program. |
| Port already in use | Without `--port` a free port is chosen automatically; with `--port` pick another. |
| Prompt shows `I have no name!` | Your UID has no `/etc/passwd` entry (normal on Pterodactyl/Altare). Harmless. |
| Stuck after closing the browser | Nothing to do — shells keep running and you re-attach on the next visit; shells with no browser attached for 30 min are closed. |

## Security warnings

- **This program gives a full shell on your server to anyone who has the URL and the password.** Treat the password like an SSH key. Rotate it with the `rotate-password` console command.
- **The terminal is not sandboxed or isolated.** Commands run directly on the host with the program's privileges.
- The password is printed to the console/stdout. On hosting panels the console log may be stored and visible to anyone with panel access.
- Running as root is dangerous; prefer an unprivileged user.
- Quick Tunnel URLs are random but public; they are not a security boundary — the password is.
- Stop the program when you don't need it.

## Known limitations

- Quick Tunnel URLs change on every restart; no fixed address in v1.0 (custom domains are on the roadmap).
- Passwords and sessions are in memory: restarting the program logs everyone out and generates a new password (unless `ARSHIA_PASSWORD` is set).
- Terminals are shared by all logged-in browsers (single-user design; no per-user accounts).
- On a server without Node.js the first `start.sh` run downloads ≈ 30 MB (Node.js) once; musl systems (Alpine) need Node.js from their package manager.
- No file upload/download UI, no session recording, no 2FA yet.

## Roadmap

- Named Cloudflare Tunnels with a custom domain (API token / `cloudflared` login)
- TOTP two-factor authentication and optional persistent password hash
- File transfer panel; shareable read-only sessions
- Systemd service installer; auto-update check
- Firefox/Safari/real-device CI coverage

## Development

```bash
npm ci                  # needs a C++ toolchain for node-pty
npm start -- --no-tunnel
node tests/e2e.js       # end-to-end test against the source tree
```

## License

[MIT](LICENSE) © 2026 arshia8058. Bundles [node-pty](https://github.com/microsoft/node-pty) (MIT), [xterm.js](https://github.com/xtermjs/xterm.js) (MIT), [ws](https://github.com/websockets/ws) (MIT); downloads [cloudflared](https://github.com/cloudflare/cloudflared) (Apache-2.0) at runtime. Not affiliated with Cloudflare or Altare.
