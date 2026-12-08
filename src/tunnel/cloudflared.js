'use strict';
// Locate, or download and verify, the official cloudflared binary.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { which, isExecutable } = require('../system/detect');
const { getText, download } = require('../utils/net');
const log = require('../utils/log');

// Pinned fallback release. SHA-256 values copied from the official release notes of
// https://github.com/cloudflare/cloudflared/releases/tag/2026.12.0
const PINNED = {
  version: '2026.12.0',
  sha256: {
    amd64: '55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef',
    arm64: '113022beb797eb4bb1fa4a32f451aac7ea013dbfad1a55ee22b59c424bf2d373',
  },
};

function cfArch() {
  if (process.arch === 'x64') return 'amd64';
  if (process.arch === 'arm64') return 'arm64';
  return null;
}

function versionOf(bin) {
  try {
    const r = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 15000 });
    if (r.error) return { ok: false, error: r.error.code || r.error.message };
    const m = `${r.stdout}${r.stderr}`.match(/cloudflared version (\S+)/);
    if (r.status === 0 && m) return { ok: true, version: m[1] };
    return { ok: false, error: `exit ${r.status}: ${(r.stderr || r.stdout || '').trim().slice(0, 200)}` };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// Resolve the latest release and its official checksum. Two independent official sources:
// the "digest" field GitHub computes for each asset, and the checksum list in the notes.
async function latestRelease(arch) {
  const asset = `cloudflared-linux-${arch}`;
  const res = await getText('https://api.github.com/repos/cloudflare/cloudflared/releases/latest', {
    headers: { Accept: 'application/vnd.github+json' }, timeout: 15000,
  });
  if (res.status !== 200) throw new Error(`GitHub API answered HTTP ${res.status}`);
  const rel = JSON.parse(res.body);
  const m = (rel.body || '').match(new RegExp(`^${asset}:\\s*([a-f0-9]{64})\\s*$`, 'm'));
  const a = (rel.assets || []).find((x) => x.name === asset);
  const digest = a && typeof a.digest === 'string' && a.digest.startsWith('sha256:') ? a.digest.slice(7) : null;
  const notes = m ? m[1] : null;
  if (!notes && !digest) throw new Error('latest release has no published checksum for this asset');
  if (notes && digest && notes !== digest) throw new Error('checksum in release notes does not match GitHub asset digest');
  return { version: rel.tag_name, sha256: notes || digest, url: `https://github.com/cloudflare/cloudflared/releases/download/${rel.tag_name}/${asset}` };
}

async function fetchAndVerify(dest, rel) {
  const tmp = `${dest}.download`;
  log.info(`Downloading cloudflared ${rel.version} (${path.basename(rel.url)}) from GitHub...`);
  const { sha256, size } = await download(rel.url, tmp, { onProgress: (p) => log.debug(`cloudflared download ${p}%`) });
  if (sha256 !== rel.sha256) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`cloudflared checksum mismatch (expected ${rel.sha256}, got ${sha256}) - refusing to run it`);
  }
  fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, dest);
  fs.writeFileSync(`${dest}.sha256`, `${sha256}  cloudflared ${rel.version}\n`);
  log.ok(`cloudflared ${rel.version} downloaded (${(size / 1048576).toFixed(1)} MB), SHA-256 verified`);
}

async function ensureCloudflared({ dataDir, explicitPath }) {
  if (explicitPath) {
    const v = versionOf(explicitPath);
    if (!v.ok) throw new Error(`ARSHIA_CLOUDFLARED=${explicitPath} is not runnable: ${v.error}`);
    return { path: explicitPath, version: v.version, source: 'configured' };
  }
  const sys = which('cloudflared');
  if (sys) {
    const v = versionOf(sys);
    if (v.ok) return { path: sys, version: v.version, source: 'system' };
    log.warn(`Found ${sys} but it does not run (${v.error}); using a private copy instead`);
  }
  const arch = cfArch();
  if (!arch) throw new Error(`Unsupported CPU architecture for cloudflared: ${process.arch}`);
  if (!dataDir) throw new Error('No writable directory that allows executing programs; cannot install cloudflared');
  const binDir = path.join(dataDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const dest = path.join(binDir, 'cloudflared');
  if (isExecutable(dest)) {
    const v = versionOf(dest);
    if (v.ok) return { path: dest, version: v.version, source: 'cached' };
    log.warn(`Cached cloudflared is broken (${v.error}); re-downloading`);
    fs.rmSync(dest, { force: true });
  }
  let rel;
  try {
    rel = await latestRelease(arch);
  } catch (e) {
    log.warn(`Could not resolve latest cloudflared release (${e.message}); using pinned ${PINNED.version}`);
    rel = { version: PINNED.version, sha256: PINNED.sha256[arch], url: `https://github.com/cloudflare/cloudflared/releases/download/${PINNED.version}/cloudflared-linux-${arch}` };
  }
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await fetchAndVerify(dest, rel);
      lastErr = null;
      break;
    } catch (e) {
      lastErr = e;
      if (/checksum/.test(e.message)) throw e;
      log.warn(`cloudflared download attempt ${attempt}/3 failed: ${e.message}`);
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
  if (lastErr) throw lastErr;
  const v = versionOf(dest);
  if (!v.ok) throw new Error(`Downloaded cloudflared cannot run on this host: ${v.error}`);
  return { path: dest, version: v.version, source: 'downloaded' };
}

module.exports = { ensureCloudflared, versionOf, PINNED, cfArch };
