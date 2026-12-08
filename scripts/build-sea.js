'use strict';
// Builds a standalone executable with Node.js Single Executable Applications (SEA):
// copies an official Node.js binary and injects dist/ArshiaTerminal-node.js into it.
//   NODE_BINARY=/path/to/node node scripts/build-sea.js   (default: the running node)
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const bundle = path.join(dist, 'ArshiaTerminal-node.js');
if (!fs.existsSync(bundle)) { console.error('run scripts/build-bundle.js first'); process.exit(1); }
const nodeBin = process.env.NODE_BINARY || process.execPath;
const arch = process.env.TARGET_ARCH || process.arch;
const out = path.join(dist, `ArshiaTerminal-linux-${arch}`);
const work = path.join(root, 'build', 'sea');
fs.mkdirSync(work, { recursive: true });

// SEA main scripts must not start with a shebang.
const main = path.join(work, 'main.js');
fs.writeFileSync(main, fs.readFileSync(bundle, 'utf8').replace(/^#!.*\n/, ''));
const cfg = path.join(work, 'sea-config.json');
fs.writeFileSync(cfg, JSON.stringify({ main, output: path.join(work, 'sea-prep.blob'), disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false }, null, 2));
execFileSync(nodeBin, ['--experimental-sea-config', cfg], { stdio: 'inherit' });
fs.copyFileSync(nodeBin, out);
fs.chmodSync(out, 0o755);
if (process.env.STRIP === '1') { execFileSync('strip', [out]); console.log('stripped debug symbols from the Node.js binary copy'); }
execFileSync(process.execPath, [require.resolve('postject/dist/cli.js'), out, 'NODE_SEA_BLOB', path.join(work, 'sea-prep.blob'), '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'], { stdio: 'inherit' });
console.log(`built ${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB) from ${nodeBin} (${execFileSync(nodeBin, ['--version']).toString().trim()})`);
