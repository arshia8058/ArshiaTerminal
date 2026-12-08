## ArshiaTerminal v1.0.1 — one ZIP to upload

A genuine Linux terminal in your browser. **Download one file, `ArshiaTerminal-v1.0.1.zip` (≈ 0.3 MB)**, upload it to your server, extract, run, and open the printed `https://*.trycloudflare.com` URL with the password from the console.

### Asset
- **`ArshiaTerminal-v1.0.1.zip`** — `index.js` (the whole app), `package.json` (no dependencies), `start.sh` (plain-server launcher), `QUICKSTART.txt`.
- **`SHA256SUMS.txt`** — checksum of the ZIP.

### How to run
- **Altare / Pterodactyl Node.js app:** Files → upload the ZIP → Unarchive in `/home/container` → main file `index.js` (default) → Start.
- **Ubuntu/Debian VPS (no Node.js needed, no root):**
  ```bash
  mkdir arshiaterminal && cd arshiaterminal
  curl -fLO https://github.com/arshia8058/ArshiaTerminal/releases/download/v1.0.1/ArshiaTerminal-v1.0.1.zip
  unzip ArshiaTerminal-v1.0.1.zip     # or: python3 -m zipfile -e ArshiaTerminal-v1.0.1.zip .
  sh start.sh
  ```

On first start everything else installs itself next to `index.js`: cloudflared (latest official, SHA-256 verified, HTTP/2 tunnel), the terminal addon (x64/arm64, glibc/musl), and — only when Node.js ≥ 18 is missing — the official Node.js LTS from nodejs.org, verified against `SHASUMS256.txt`.

### What changed since v1.0.0
- One ZIP replaces the ~100 MB standalone executables and the loose `.js` file (v1.0.0 keeps them).
- New `start.sh` with automatic, verified Node.js download (curl/wget/python3 fallbacks, clear errors).
- See CHANGELOG.md.

### Verified before publishing
The workflow built this ZIP once and every test ran from the extracted ZIP: the 47-check end-to-end shell test on Ubuntu 22.04/24.04 x86_64 + ARM64 (`node index.js` and `start.sh`, root and non-root, including `start.sh` downloading its own Node.js); containers without Node.js where `start.sh` fetched it as a non-root user (Ubuntu 20.04 with curl, Debian 11 with wget only, Ubuntu 24.04 with python3 only) plus a bare Ubuntu 22.04 that must fail with a clear message; Altare's Node.js 20 egg image (`npm install` + `node index.js`); Alpine/musl without bash; and a real Quick Tunnel + browser test on x86_64 and ARM64. Not re-run on a live Altare server for this version.

⚠️ Anyone with the URL and password controls the shell. Read the security section of the README.
