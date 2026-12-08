'use strict';
// Builds dist/ArshiaTerminal-node.js: ONE self-contained JavaScript file containing the app,
// its dependencies (ws, node-pty JS), the web UI, and the prebuilt node-pty addons for every
// platform found in build/natives/. Runs on any Linux host with Node.js >= 18.
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');
const { collectFromDisk } = require('../src/server/assets');
const { VERSION } = require('../src/version');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
fs.mkdirSync(dist, { recursive: true });

const assets = {};
for (const [url, buf] of Object.entries(collectFromDisk(root))) assets[url] = buf.toString('base64');

const natives = {};
const nd = path.join(root, 'build', 'natives');
if (fs.existsSync(nd)) {
  for (const f of fs.readdirSync(nd)) {
    const m = f.match(/^(\w+)-(linux-(?:x64|arm64)-(?:glibc|musl))\.node$/);
    if (m) natives[`${m[1]}:${m[2]}`] = fs.readFileSync(path.join(nd, f)).toString('base64');
  }
}
const required = (process.env.REQUIRE_NATIVES || '').split(',').filter(Boolean);
for (const k of required) if (!natives[`pty:${k}`]) { console.error(`missing native for ${k}`); process.exit(1); }
if (!Object.keys(natives).length) { console.error('no natives in build/natives - run scripts/collect-native.js'); process.exit(1); }

const nativeLoader = path.join(root, 'src', 'terminal', 'native.js');
const ptyPatch = {
  name: 'node-pty-embedded-native',
  setup(build) {
    // node-pty loads pty.node relative to its own files, which cannot work from a bundle.
    // Route it to our loader, which extracts the embedded addon and dlopen()s it.
    build.onLoad({ filter: /node-pty[\\/]lib[\\/]utils\.js$/ }, () => ({
      contents: `"use strict";
exports.assign = function (target, ...sources) { sources.forEach((s) => Object.keys(s).forEach((k) => { target[k] = s[k]; })); return target; };
exports.loadNativeModule = function (name) { return require(${JSON.stringify(nativeLoader)}).loadNativeModule(name); };`,
      loader: 'js',
    }));
    // Windows-only code paths are never used on Linux; keep them out of the bundle.
    build.onResolve({ filter: /^\.\/(windowsTerminal|windowsPtyAgent|windowsConoutConnection|conpty_console_list_agent)$/ }, () => ({ path: 'win-stub', namespace: 'stub' }));
    build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'throw new Error("Windows is not supported");', loader: 'js' }));
  },
};

const banner = [
  '#!/usr/bin/env node',
  `/* ArshiaTerminal v${VERSION} - https://github.com/arshia8058/ArshiaTerminal - MIT License.`,
  ' * Bundles: ws (MIT), node-pty (MIT), xterm.js (MIT). Embedded native addons: ' + Object.keys(natives).join(', ') + ' */',
  `var __ARSHIA_EMBEDDED_ASSETS__ = ${JSON.stringify(assets)};`,
  `var __ARSHIA_EMBEDDED_NATIVES__ = ${JSON.stringify(natives)};`,
].join('\n');

esbuild.build({
  entryPoints: [path.join(root, 'src', 'main.js')],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: path.join(dist, 'ArshiaTerminal-node.js'),
  minify: true,
  keepNames: true,
  legalComments: 'none',
  banner: { js: banner },
  plugins: [ptyPatch],
  // ws optional native accelerators: not needed
  external: ['bufferutil', 'utf-8-validate'],
  logLevel: 'warning',
}).then(() => {
  const out = path.join(dist, 'ArshiaTerminal-node.js');
  let code = fs.readFileSync(out, 'utf8');
  // esbuild keeps the banner's shebang only if first; make sure there's exactly one.
  code = code.replace(/^(#!.*\n)+/, '#!/usr/bin/env node\n');
  fs.writeFileSync(out, code, { mode: 0o755 });
  console.log(`built ${out} (${(fs.statSync(out).size / 1048576).toFixed(2)} MB) natives: ${Object.keys(natives).join(', ')}`);
}).catch((e) => { console.error(e); process.exit(1); });
