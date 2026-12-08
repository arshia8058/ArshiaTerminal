'use strict';
// Small HTTPS helpers (no dependencies): GET with redirects/timeouts, streaming download
// with SHA-256, and DNS resolution that can fall back to public resolvers.
const https = require('https');
const fs = require('fs');
const crypto = require('crypto');
const dns = require('dns');
const { NAME, VERSION } = require('../version');

const UA = `${NAME}/${VERSION}`;

function request(url, { timeout = 15000, maxRedirects = 5, headers = {}, lookup, follow = true } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:') return reject(new Error(`Refusing non-HTTPS URL: ${url}`));
    const req = https.get(u, { headers: { 'User-Agent': UA, ...headers }, timeout, lookup }, (res) => {
      if (follow && [301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (maxRedirects <= 0) return reject(new Error('Too many redirects'));
        return resolve(request(new URL(res.headers.location, u).toString(), { timeout, maxRedirects: maxRedirects - 1, headers, lookup }));
      }
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error(`Timed out connecting to ${u.host}`)));
    req.on('error', reject);
  });
}

async function getText(url, opts = {}) {
  const res = await request(url, opts);
  const chunks = [];
  let size = 0;
  for await (const c of res) {
    size += c.length;
    if (size > (opts.maxBytes || 2 * 1024 * 1024)) { res.destroy(); throw new Error('Response too large'); }
    chunks.push(c);
  }
  return { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') };
}

async function download(url, dest, { maxBytes = 200 * 1024 * 1024, onProgress } = {}) {
  const res = await request(url, { timeout: 30000 });
  if (res.statusCode !== 200) { res.resume(); throw new Error(`Download failed: HTTP ${res.statusCode} for ${url}`); }
  const total = Number(res.headers['content-length']) || 0;
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(dest, { mode: 0o700 });
  let size = 0;
  let lastPct = -1;
  try {
    for await (const c of res) {
      size += c.length;
      if (size > maxBytes) throw new Error('Download exceeds size limit');
      hash.update(c);
      if (!out.write(c)) await new Promise((r) => out.once('drain', r));
      if (onProgress && total) {
        const pct = Math.floor((size / total) * 100);
        if (pct >= lastPct + 20) { lastPct = pct; onProgress(pct); }
      }
    }
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
  } catch (e) {
    out.destroy();
    fs.rmSync(dest, { force: true });
    throw e;
  }
  return { sha256: hash.digest('hex'), size };
}

// DNS lookup that falls back to Cloudflare / Google resolvers when the system resolver
// has not seen a brand-new trycloudflare.com hostname yet (negative caching).
const publicResolver = new dns.Resolver({ timeout: 4000, tries: 2 });
try { publicResolver.setServers(['1.1.1.1', '1.0.0.1', '8.8.8.8']); } catch (_) { /* ignore */ }

function fallbackLookup(hostname, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  dns.lookup(hostname, { family: 4 }, (err, address, family) => {
    if (!err) return options && options.all ? cb(null, [{ address, family }]) : cb(null, address, family);
    publicResolver.resolve4(hostname, (err2, addrs) => {
      if (err2 || !addrs.length) return cb(err);
      return options && options.all ? cb(null, addrs.map((a) => ({ address: a, family: 4 }))) : cb(null, addrs[0], 4);
    });
  });
}

module.exports = { request, getText, download, fallbackLookup, UA };
