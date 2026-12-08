## ArshiaTerminal v1.0.0 — first release

A genuine Linux terminal in your browser: upload one file to your server, run it, open the printed `https://*.trycloudflare.com` URL and log in with the password from the console.

### Assets
- **`ArshiaTerminal-linux-x64`** / **`ArshiaTerminal-linux-arm64`** — standalone executables (Node.js 22 runtime + app + PTY addon). Linux with glibc ≥ 2.28. `chmod +x` and run.
- **`ArshiaTerminal-node.js`** — one JavaScript file for Node.js hosting panels such as Altare (upload as `index.js`). Node.js ≥ 18, Linux x64/arm64, glibc or musl.
- **`SHA256SUMS.txt`** — checksums.

### Highlights
- Real PTY shell (node-pty + xterm.js), bash with POSIX sh fallback, colours, resize, Tab, Ctrl+C/D, multiple sessions, reconnect after refresh.
- Root mode only when actually running as UID 0 (clearly flagged); otherwise the user's own permissions. No privilege escalation.
- Automatic Cloudflare Quick Tunnel over HTTP/2 (TCP) by default; latest official cloudflared downloaded next to the app and SHA-256 verified; URL shown only after end-to-end verification; automatic restart.
- Random 24-char password, scrypt, secure cookies, session expiry, brute-force lockout, Origin checks, strict CSP.
- Startup diagnostics that report exactly why a host can't provide a terminal instead of faking one.
- Dark, mobile-first UI with status panel and extra keys.

### Verified before publishing
Every asset in this release was built by the workflow and passed, on GitHub-hosted runners, the end-to-end shell test (root and non-root) on Ubuntu 22.04/24.04 x86_64 + ARM64, container tests (Ubuntu 20.04, Debian 11, Altare-like Debian 12 image with a UID lacking a passwd entry, Alpine/musl without bash), and a real Quick Tunnel + browser test on x86_64 and ARM64. See the README's *Testing status* for what is partially tested or untested.

⚠️ Anyone with the URL and password controls the shell. Read the security section of the README.
