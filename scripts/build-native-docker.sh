#!/usr/bin/env bash
# Compiles node-pty inside an old-glibc (Debian 11, glibc 2.31) or musl (Alpine) container so
# the resulting pty.node runs on as many distributions as possible. Output: build/natives/.
#   scripts/build-native-docker.sh glibc|musl
set -euo pipefail
LIBC="${1:-glibc}"
if [ "$LIBC" = "musl" ]; then
  IMAGE="node:22-alpine"
  PREP="apk add --no-cache python3 make g++ linux-headers >/dev/null"
else
  IMAGE="node:22-bullseye"
  PREP="true"
fi
docker run --rm -v "$PWD":/src -w /src -e HOME=/tmp "$IMAGE" sh -ec "
  $PREP
  rm -rf /tmp/b && mkdir /tmp/b && cp package.json package-lock.json /tmp/b/ && cp -r scripts src /tmp/b/
  cd /tmp/b && npm ci --no-audit --no-fund --omit=dev >/dev/null
  node scripts/collect-native.js
  mkdir -p /src/build/natives && cp build/natives/*.node /src/build/natives/
  chown -R $(id -u):$(id -g) /src/build
"
ls -la build/natives
