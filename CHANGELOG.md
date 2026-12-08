# Changelog

## v1.0.1 — 2026-12-08

### Changed
- **One release file:** `ArshiaTerminal-v1.0.1.zip` (≈ 0.3 MB) replaces the ~100 MB standalone executables and the loose `ArshiaTerminal-node.js`. It contains `index.js` (the single-file app), a dependency-free `package.json`, `start.sh` and `QUICKSTART.txt`. Upload, extract, run.
- Node.js hosting panels (Altare, Pterodactyl): extract the ZIP in the app folder and keep `index.js` as the main file; the egg's `npm install` has nothing to install.
- Docs: new Quick Start and Altare guide for the ZIP; troubleshooting for the launcher.
- CI builds the ZIP once and runs every test from the extracted ZIP; the release publishes only the ZIP and `SHA256SUMS.txt` after all jobs pass. The SEA executables are no longer built in CI (`scripts/build-sea.js` remains for local builds).

### Added
- `start.sh`: launcher for plain Linux servers. Uses Node.js ≥ 18 when installed; otherwise downloads the official Node.js LTS (v24 line) for x64/arm64 from nodejs.org into `./runtime`, verifies it against `SHASUMS256.txt` and runs `index.js` — no root, no apt, no compiler. Download fallbacks: curl → wget → python3 → an older Node.js; clear error if none is available or the checksum doesn't match. Env: `ARSHIA_NODE`, `ARSHIA_RUNTIME_DIR`, `ARSHIA_NODE_LINE`, `ARSHIA_FORCE_RUNTIME=1`.

### Unchanged
- cloudflared (latest official, SHA-256 verified, HTTP/2 by default) and the embedded node-pty addons (x64/arm64, glibc/musl) are set up automatically next to `index.js` exactly as in v1.0.0.

## v1.0.0 — 2026-12-08
- First release: real PTY web terminal, Cloudflare Quick Tunnel, password auth, root/user modes, diagnostics, mobile UI. Assets: standalone executables for linux-x64/arm64, `ArshiaTerminal-node.js`, `SHA256SUMS.txt`.
