'use strict';
// Copies the freshly compiled node-pty addon to build/natives/pty-linux-<arch>-<libc>.node
// and verifies it actually loads and opens a PTY on this machine.
const fs = require('fs');
const path = require('path');
const { libc } = require('../src/system/detect');

const root = path.join(__dirname, '..');
const src = path.join(root, 'node_modules/node-pty/build/Release/pty.node');
if (!fs.existsSync(src)) { console.error(`missing ${src} - run npm install (with a C++ toolchain) first`); process.exit(1); }
const key = `linux-${process.arch}-${libc().family === 'musl' ? 'musl' : 'glibc'}`;
const outDir = path.join(root, 'build', 'natives');
fs.mkdirSync(outDir, { recursive: true });
const dest = path.join(outDir, `pty-${key}.node`);
fs.copyFileSync(src, dest);
const pty = require('node-pty');
const p = pty.spawn('/bin/sh', ['-c', 'echo native-ok; sleep 1'], { cols: 80, rows: 24 });
let out = '';
p.onData((d) => { out += d; if (/native-ok/.test(out)) { console.log(`OK ${dest} (${fs.statSync(dest).size} bytes)`); p.kill(); process.exit(0); } });
setTimeout(() => { console.error('native PTY test failed'); process.exit(1); }, 5000);
