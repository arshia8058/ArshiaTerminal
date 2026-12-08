'use strict';
// Static web assets. Bundled builds embed them; source checkouts read them from disk once.
const fs = require('fs');
const path = require('path');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};

// URL path -> file (relative to repo root). Shared with scripts/build-assets.js.
const VENDOR = {
  '/vendor/xterm.js': 'node_modules/@xterm/xterm/lib/xterm.js',
  '/vendor/xterm.css': 'node_modules/@xterm/xterm/css/xterm.css',
  '/vendor/addon-fit.js': 'node_modules/@xterm/addon-fit/lib/addon-fit.js',
  '/vendor/addon-web-links.js': 'node_modules/@xterm/addon-web-links/lib/addon-web-links.js',
};

function stripSourceMap(buf, file) {
  if (!/\.(js|css)$/.test(file)) return buf;
  return Buffer.from(buf.toString('utf8').replace(/\n?\/[/*]# sourceMappingURL=\S+(\s*\*\/)?\s*$/, '\n'));
}

function walk(dir, base, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else out.push(path.relative(base, p));
  }
}

function collectFromDisk(root) {
  const files = {};
  const pub = path.join(root, 'public');
  const list = [];
  walk(pub, pub, list);
  for (const rel of list) files[`/${rel.split(path.sep).join('/')}`] = fs.readFileSync(path.join(pub, rel));
  for (const [url, rel] of Object.entries(VENDOR)) files[url] = stripSourceMap(fs.readFileSync(path.join(root, rel)), rel);
  return files;
}

function load() {
  let files;
  // eslint-disable-next-line no-undef
  if (typeof __ARSHIA_EMBEDDED_ASSETS__ !== 'undefined') {
    files = {};
    // eslint-disable-next-line no-undef
    for (const [k, v] of Object.entries(__ARSHIA_EMBEDDED_ASSETS__)) files[k] = Buffer.from(v, 'base64');
  } else {
    files = collectFromDisk(path.join(__dirname, '..', '..'));
  }
  const map = new Map();
  for (const [url, body] of Object.entries(files)) {
    const etag = `"${require('crypto').createHash('sha1').update(body).digest('base64url').slice(0, 16)}"`;
    map.set(url, { body, type: TYPES[path.extname(url)] || 'application/octet-stream', etag });
  }
  return map;
}

module.exports = { load, collectFromDisk, VENDOR, stripSourceMap };
