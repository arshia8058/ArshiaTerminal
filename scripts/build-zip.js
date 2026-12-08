'use strict';
// Builds dist/ArshiaTerminal-v<version>.zip: the single release asset.
//   index.js      <- dist/ArshiaTerminal-node.js (run scripts/build-bundle.js first)
//   package.json  start script only, no dependencies (panels run `npm install` + `node index.js`)
//   start.sh      plain-VPS launcher (fetches a verified Node.js LTS when Node.js is missing)
//   QUICKSTART.txt
// Flat layout, Unix permissions kept (start.sh/index.js 0755), fixed timestamps.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { VERSION } = require('../src/version');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const bundle = path.join(dist, 'ArshiaTerminal-node.js');
if (!fs.existsSync(bundle)) { console.error(`missing ${bundle} - run node scripts/build-bundle.js`); process.exit(1); }

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'arshia-zip-'));
const tpl = path.join(root, 'packaging', 'zip');
fs.copyFileSync(bundle, path.join(stage, 'index.js'));
fs.copyFileSync(path.join(tpl, 'start.sh'), path.join(stage, 'start.sh'));
fs.writeFileSync(path.join(stage, 'QUICKSTART.txt'), fs.readFileSync(path.join(tpl, 'QUICKSTART.txt'), 'utf8').replace(/__VERSION__/g, VERSION));
fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({
  name: 'arshiaterminal',
  version: VERSION,
  private: true,
  description: 'ArshiaTerminal: a real Linux terminal in your browser over a Cloudflare Quick Tunnel. No dependencies to install.',
  main: 'index.js',
  scripts: { start: 'node index.js' },
  engines: { node: '>=18' },
  os: ['linux'],
  license: 'MIT',
  homepage: 'https://github.com/arshia8058/ArshiaTerminal',
}, null, 2) + '\n');

const files = ['index.js', 'package.json', 'start.sh', 'QUICKSTART.txt'];
const stamp = new Date('2026-01-01T00:00:00Z');
for (const f of files) {
  const p = path.join(stage, f);
  fs.chmodSync(p, f === 'index.js' || f === 'start.sh' ? 0o755 : 0o644);
  fs.utimesSync(p, stamp, stamp);
}
const out = path.join(dist, `ArshiaTerminal-v${VERSION}.zip`);
fs.rmSync(out, { force: true });
execFileSync('zip', ['-X', '-9', '-q', out, ...files], { cwd: stage, stdio: 'inherit' });
fs.rmSync(stage, { recursive: true, force: true });
console.log(`built ${out} (${(fs.statSync(out).size / 1048576).toFixed(2)} MB)`);
console.log(execFileSync('unzip', ['-Z', '-l', out], { encoding: 'utf8' }));
