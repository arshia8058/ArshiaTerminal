'use strict';
// Loads node-pty's native addon (pty.node).
//  - Source checkout: node-pty resolves its own build/Release/pty.node.
//  - Bundled builds (single JS file / standalone executable): the addon for each supported
//    platform is embedded; the matching one is written to the data directory and dlopen()ed.
//    This is necessary because a native addon cannot be loaded from inside a JS bundle.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { libc } = require('../system/detect');

let dataDir = null;
let loaded = null;
let lastError = null;

function setDataDir(d) { dataDir = d; }

function embedded() {
  // eslint-disable-next-line no-undef
  return typeof __ARSHIA_EMBEDDED_NATIVES__ !== 'undefined' ? __ARSHIA_EMBEDDED_NATIVES__ : null;
}

function platformKey() {
  return `linux-${process.arch}-${libc().family === 'musl' ? 'musl' : 'glibc'}`;
}

function loadEmbedded(name) {
  const natives = embedded();
  const key = platformKey();
  const b64 = natives && natives[`${name}:${key}`];
  if (!b64) {
    const have = natives ? Object.keys(natives).join(', ') : 'none';
    throw new Error(`No embedded ${name}.node for ${key} (this build contains: ${have})`);
  }
  if (!dataDir) throw new Error('No writable+executable data directory available to extract the native PTY module');
  const buf = Buffer.from(b64, 'base64');
  const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
  const dir = path.join(dataDir, 'native', `${key}-${hash}`);
  const file = path.join(dir, `${name}.node`);
  let ok = false;
  try { ok = fs.statSync(file).size === buf.length && crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').startsWith(hash); } catch (_) { /* extract */ }
  if (!ok) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, buf, { mode: 0o700 });
    fs.renameSync(tmp, file);
  }
  const mod = { exports: {} };
  process.dlopen(mod, file);
  return { dir: dir + '/', module: mod.exports };
}

// Called by node-pty (patched at bundle time) and by our own code.
function loadNativeModule(name) {
  if (embedded()) return loadEmbedded(name);
  throw new Error('loadNativeModule called without embedded natives');
}

function loadPty() {
  if (loaded) return loaded;
  try {
    loaded = require('node-pty');
    return loaded;
  } catch (e) {
    lastError = e;
    throw e;
  }
}

module.exports = { setDataDir, loadNativeModule, loadPty, platformKey, embedded, getLastError: () => lastError };
