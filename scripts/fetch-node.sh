#!/usr/bin/env bash
# Downloads the official Node.js 22 LTS Linux binary for this machine's architecture from
# nodejs.org and verifies it against the official SHASUMS256.txt. Prints the path to `node`.
set -euo pipefail
case "$(uname -m)" in
  x86_64) ARCH=x64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) echo "unsupported arch $(uname -m)" >&2; exit 1 ;;
esac
LINE="${NODE_LINE:-latest-v22.x}"
DIR="${1:-build/node}"
mkdir -p "$DIR"
cd "$DIR"
curl -fsSLO "https://nodejs.org/dist/${LINE}/SHASUMS256.txt"
FILE=$(grep -o "node-v[0-9.]*-linux-${ARCH}\.tar\.xz" SHASUMS256.txt | head -n1)
curl -fsSLO "https://nodejs.org/dist/${LINE}/${FILE}"
grep " ${FILE}\$" SHASUMS256.txt | sha256sum -c - >&2
tar -xJf "$FILE"
echo "$(pwd)/${FILE%.tar.xz}/bin/node"
