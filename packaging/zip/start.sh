#!/bin/sh
# ArshiaTerminal launcher for a plain Linux server (Ubuntu/Debian VPS, ...).
#
#   sh start.sh [options]      (options are passed to ArshiaTerminal, e.g. --port 8080)
#
# Uses Node.js >= 18 if it is installed. Otherwise downloads the official Node.js LTS build
# for this CPU (x64/arm64) from nodejs.org into ./runtime, verifies it against nodejs.org's
# SHASUMS256.txt, and uses that. No root, no apt, no compiler. cloudflared and the terminal
# addon are set up by index.js itself on first start.
set -eu

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
APP="$DIR/index.js"
NODE_LINE="${ARSHIA_NODE_LINE:-latest-v24.x}"   # official Node.js LTS line
NODE_DIST="${ARSHIA_NODE_DIST:-https://nodejs.org/dist}"
MIN_MAJOR=18

say() { printf '%s\n' "[start.sh] $*" >&2; }
die() { printf '%s\n' "[start.sh] ERROR: $*" >&2; exit 1; }

[ -f "$APP" ] || die "index.js not found next to start.sh ($DIR). Extract the whole ZIP into one folder."

node_ok() { # $1 = node binary; succeeds if it runs and is >= MIN_MAJOR
  [ -x "$1" ] || return 1
  v=$("$1" -p 'process.versions.node' 2>/dev/null) || return 1
  [ "${v%%.*}" -ge "$MIN_MAJOR" ] 2>/dev/null
}

# --- 1. A Node.js we can use already? (explicit > ./runtime > PATH) ---------------------
NODE=""
if [ -n "${ARSHIA_NODE:-}" ]; then
  node_ok "$ARSHIA_NODE" || die "ARSHIA_NODE=$ARSHIA_NODE is not a working Node.js >= $MIN_MAJOR"
  NODE="$ARSHIA_NODE"
fi
pick_runtime() {
  for d in "$1"/node-v*/bin/node; do
    if node_ok "$d"; then NODE="$d"; return 0; fi
  done
  return 1
}
RT=""
for cand in "${ARSHIA_RUNTIME_DIR:-$DIR/runtime}" "${HOME:-/nonexistent}/.cache/arshiaterminal/runtime"; do
  if [ -z "$NODE" ] && [ -d "$cand" ]; then pick_runtime "$cand" || true; fi
done
if [ -z "$NODE" ] && [ "${ARSHIA_FORCE_RUNTIME:-0}" != 1 ] && command -v node >/dev/null 2>&1; then
  if node_ok "$(command -v node)"; then NODE=$(command -v node)
  else say "Found $(command -v node) $(node -v 2>/dev/null || echo '?'), but Node.js >= $MIN_MAJOR is needed - fetching a private copy."; fi
fi

# --- 2. Otherwise download the official Node.js LTS into ./runtime -----------------------
download() { # $1 url, $2 output file
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 --connect-timeout 20 -o "$2" "$1" && return 0
    say "curl could not download $1 (no internet, or missing CA certificates?)"; return 1
  fi
  if command -v wget >/dev/null 2>&1; then
    wget -q -T 30 -t 3 -O "$2" "$1" && return 0
    say "wget could not download $1 (no internet, or missing CA certificates?)"; return 1
  fi
  for py in python3 python; do
    if command -v "$py" >/dev/null 2>&1 && "$py" -c 'import urllib.request, ssl' >/dev/null 2>&1; then
      "$py" - "$1" "$2" <<'PY' && return 0
import sys, urllib.request, shutil
with urllib.request.urlopen(sys.argv[1], timeout=60) as r, open(sys.argv[2], 'wb') as f:
    shutil.copyfileobj(r, f)
PY
      say "$py could not download $1"; return 1
    fi
  done
  if command -v node >/dev/null 2>&1; then # an old Node.js can still download
    node -e '
const [u, o] = process.argv.slice(1); const fs = require("fs");
(function get(url, n) { require("https").get(url, (r) => {
  if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && n < 5) { r.resume(); return get(new URL(r.headers.location, url).href, n + 1); }
  if (r.statusCode !== 200) { console.error("HTTP " + r.statusCode); process.exit(1); }
  r.pipe(fs.createWriteStream(o)).on("finish", () => process.exit(0));
}).on("error", (e) => { console.error(e.message); process.exit(1); }); })(u, 0);' "$1" "$2" && return 0
    return 1
  fi
  die "No download tool found (curl, wget, python3 or node). Install one, e.g. as root:  apt-get install -y curl ca-certificates  - or install Node.js >= $MIN_MAJOR yourself and run:  node index.js"
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  elif command -v openssl >/dev/null 2>&1; then openssl dgst -sha256 "$1" | sed 's/.*= *//'
  else die "No SHA-256 tool (sha256sum/shasum/openssl) to verify the Node.js download."; fi
}

writable_dir() { mkdir -p "$1" 2>/dev/null && [ -w "$1" ]; }

if [ -z "$NODE" ]; then
  case "$(uname -m)" in
    x86_64|amd64) ARCH=x64 ;;
    aarch64|arm64) ARCH=arm64 ;;
    *) die "Unsupported CPU $(uname -m). ArshiaTerminal supports x86_64 and ARM64 (aarch64)." ;;
  esac
  if [ -e /lib/ld-musl-x86_64.so.1 ] || [ -e /lib/ld-musl-aarch64.so.1 ]; then
    die "This is a musl system (e.g. Alpine). nodejs.org has no official musl build; install Node.js >= $MIN_MAJOR with your package manager (apk add nodejs) and run start.sh again, or: node index.js"
  fi
  RT="${ARSHIA_RUNTIME_DIR:-$DIR/runtime}"
  if ! writable_dir "$RT"; then
    RT="${HOME:-/tmp}/.cache/arshiaterminal/runtime"
    writable_dir "$RT" || die "Cannot create a writable folder for Node.js ($DIR/runtime or $RT)."
  fi
  say "Node.js >= $MIN_MAJOR not found - downloading the official Node.js LTS ($NODE_LINE, linux-$ARCH) into $RT ..."
  TMP="$RT/.download-$$"
  mkdir -p "$TMP"
  trap 'rm -rf "$TMP"' EXIT INT TERM
  download "$NODE_DIST/$NODE_LINE/SHASUMS256.txt" "$TMP/SHASUMS256.txt" || die "Could not download $NODE_DIST/$NODE_LINE/SHASUMS256.txt"
  FILE=$(grep -o "node-v[0-9.]*-linux-$ARCH\.tar\.gz" "$TMP/SHASUMS256.txt" | head -n 1)
  [ -n "$FILE" ] || die "No linux-$ARCH build listed in $NODE_DIST/$NODE_LINE/SHASUMS256.txt"
  WANT=$(grep " $FILE\$" "$TMP/SHASUMS256.txt" | head -n 1 | cut -d' ' -f1)
  download "$NODE_DIST/$NODE_LINE/$FILE" "$TMP/$FILE" || die "Could not download $FILE"
  GOT=$(sha256_of "$TMP/$FILE")
  [ "$GOT" = "$WANT" ] || die "Checksum mismatch for $FILE (expected $WANT, got $GOT). The file was NOT used."
  say "SHA-256 verified ($FILE). Extracting ..."
  tar -xzf "$TMP/$FILE" -C "$TMP" || die "Could not extract $FILE (is tar/gzip installed?)"
  NAME=${FILE%.tar.gz}
  rm -rf "${RT:?}/$NAME"
  mv "$TMP/$NAME" "$RT/$NAME"
  rm -rf "$TMP"; trap - EXIT INT TERM
  NODE="$RT/$NAME/bin/node"
  node_ok "$NODE" || die "The downloaded Node.js does not run on this system ($("$NODE" -v 2>&1 | head -n 1)). Check: ldd --version (glibc >= 2.28 is required)."
  say "Using Node.js $("$NODE" -v) from $RT/$NAME"
fi

# --- 3. Run the app (exec, so signals and the console go straight to it) -----------------
cd "$DIR"
exec "$NODE" "$APP" "$@"
