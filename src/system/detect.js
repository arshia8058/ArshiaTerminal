'use strict';
// System detection: distro, kernel, architecture, libc, real UID/user, shells.
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

function readOsRelease() {
  for (const f of ['/etc/os-release', '/usr/lib/os-release']) {
    try {
      const out = {};
      for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
        const m = line.match(/^([A-Z_]+)=(.*)$/);
        if (m) out[m[1]] = m[2].replace(/^"|"$/g, '');
      }
      return out;
    } catch (_) { /* try next */ }
  }
  return {};
}

function libc() {
  try {
    const h = process.report.getReport().header;
    if (h.glibcVersionRuntime) return { family: 'glibc', version: h.glibcVersionRuntime };
  } catch (_) { /* ignore */ }
  try {
    if (fs.readdirSync('/lib').some((f) => f.startsWith('ld-musl-'))) return { family: 'musl', version: null };
  } catch (_) { /* ignore */ }
  return { family: 'unknown', version: null };
}

// Real identity. os.userInfo() throws on containers whose UID has no passwd entry
// (e.g. Pterodactyl/Altare), so fall back to the numeric UID.
function identity() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : -1;
  const euid = typeof process.geteuid === 'function' ? process.geteuid() : uid;
  const gid = typeof process.getgid === 'function' ? process.getgid() : -1;
  let username = null;
  try { username = os.userInfo().username; } catch (_) { /* no passwd entry */ }
  if (!username) {
    try {
      const line = fs.readFileSync('/etc/passwd', 'utf8').split('\n').find((l) => l.split(':')[2] === String(uid));
      if (line) username = line.split(':')[0];
    } catch (_) { /* ignore */ }
  }
  return {
    uid, euid, gid,
    username: username || `uid${uid}`,
    hasPasswdEntry: !!username,
    // Root mode ONLY when the real and effective UID are both 0. Never inferred otherwise.
    isRoot: uid === 0 && euid === 0,
  };
}

function isExecutable(p) {
  try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch (_) { return false; }
}

function findShells(preferred) {
  const list = [];
  const real = (p) => { try { return fs.realpathSync(p); } catch (_) { return p; } };
  const add = (p, kind) => {
    if (!p || !isExecutable(p)) return;
    const r = real(p);
    if (list.some((s) => s.path === p || s.real === r)) return;
    list.push({ path: p, kind, real: r });
  };
  if (preferred) add(preferred, 'configured');
  for (const p of ['/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash']) add(p, 'bash');
  if (process.env.SHELL && !/nologin|false$/.test(process.env.SHELL)) add(process.env.SHELL, 'login');
  for (const p of ['/bin/sh', '/usr/bin/sh', '/bin/dash', '/bin/ash', '/bin/busybox']) add(p, 'posix');
  return list;
}

function which(cmd) {
  for (const dir of (process.env.PATH || '/usr/local/bin:/usr/bin:/bin').split(':')) {
    if (!dir) continue;
    const p = `${dir}/${cmd}`;
    if (isExecutable(p)) return p;
  }
  return null;
}

function detect(opts = {}) {
  const rel = readOsRelease();
  const id = identity();
  const archMap = { x64: 'x86_64', arm64: 'aarch64', arm: 'armv7l', ia32: 'i686' };
  let container = null;
  try {
    if (fs.existsSync('/.dockerenv')) container = 'docker';
    else if (/docker|containerd|kubepods|lxc/.test(fs.readFileSync('/proc/1/cgroup', 'utf8'))) container = 'container';
  } catch (_) { /* ignore */ }
  if (process.env.P_SERVER_UUID) container = 'pterodactyl';
  return {
    platform: process.platform,
    distro: rel.PRETTY_NAME || rel.NAME || 'Unknown Linux',
    distroId: rel.ID || 'unknown',
    distroVersion: rel.VERSION_ID || '',
    kernel: os.release(),
    arch: process.arch,
    archName: archMap[process.arch] || process.arch,
    supportedArch: process.arch === 'x64' || process.arch === 'arm64',
    libc: libc(),
    hostname: os.hostname(),
    cpus: (os.cpus() || []).length,
    memTotalMB: Math.round(os.totalmem() / 1048576),
    node: process.version,
    container,
    ...id,
    shells: findShells(opts.shell),
  };
}

module.exports = { detect, identity, findShells, which, isExecutable, readOsRelease, libc };
