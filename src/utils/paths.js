'use strict';
// Choose a writable data directory where files can also be executed / dlopen()ed.
// Restricted hosts often mount /tmp noexec or small, so we prefer a directory next to
// the executable (e.g. /home/container on Pterodactyl-style hosts).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function appDir() {
  // In a Node SEA, process.execPath is the ArshiaTerminal binary itself.
  // In the JS bundle / source mode, use the directory of the main script.
  try {
    const sea = require('node:sea');
    if (sea.isSea()) return path.dirname(process.execPath);
  } catch (_) { /* not a SEA */ }
  return path.dirname(require.main ? require.main.filename : process.argv[1] || process.cwd());
}

function canExecIn(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const probe = path.join(dir, `.exec-probe-${process.pid}.sh`);
    fs.writeFileSync(probe, '#!/bin/sh\necho ok\n', { mode: 0o700 });
    const r = spawnSync(probe, [], { encoding: 'utf8', timeout: 5000 });
    fs.rmSync(probe, { force: true });
    return r.status === 0 && (r.stdout || '').trim() === 'ok';
  } catch (_) {
    return false;
  }
}

function homeDir() {
  try { return os.homedir(); } catch (_) { return process.env.HOME || null; }
}

function resolveDataDir(explicit) {
  const candidates = [];
  if (explicit) candidates.push(path.resolve(explicit));
  candidates.push(path.join(appDir(), '.arshiaterminal'));
  candidates.push(path.join(process.cwd(), '.arshiaterminal'));
  const home = homeDir();
  if (home) candidates.push(path.join(home, '.cache', 'arshiaterminal'));
  candidates.push(path.join(os.tmpdir(), `arshiaterminal-${process.getuid ? process.getuid() : 'u'}`));
  const tried = [];
  for (const dir of candidates) {
    if (canExecIn(dir)) {
      try { fs.chmodSync(dir, 0o700); } catch (_) { /* best effort */ }
      return { dir, tried };
    }
    tried.push(dir);
    if (explicit && dir === candidates[0]) break;
  }
  return { dir: null, tried };
}

module.exports = { appDir, resolveDataDir, canExecIn, homeDir };
