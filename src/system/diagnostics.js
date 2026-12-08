'use strict';
// Startup diagnostics for restricted hosts. Every check is real; nothing is assumed.
const fs = require('fs');
const net = require('net');
const dns = require('dns');
const { spawnSync, spawn } = require('child_process');
const { loadPty } = require('../terminal/native');

const PASS = 'pass', WARN = 'warn', FAIL = 'fail';

function checkSpawn() {
  try {
    const r = spawnSync('/bin/sh', ['-c', 'echo spawn-ok'], { encoding: 'utf8', timeout: 5000 });
    if (r.error) return { status: FAIL, detail: `child_process.spawn failed: ${r.error.code || r.error.message}` };
    if ((r.stdout || '').trim() !== 'spawn-ok') return { status: FAIL, detail: `unexpected output (exit ${r.status})` };
    return { status: PASS, detail: 'child processes can be started' };
  } catch (e) {
    return { status: FAIL, detail: e.message };
  }
}

function checkExec(dataDir) {
  if (!dataDir) return { status: FAIL, detail: 'no writable directory permits executing files (noexec / read-only filesystem)' };
  return { status: PASS, detail: `files in ${dataDir} can be executed` };
}

function checkPtyDevice() {
  const ptmx = fs.existsSync('/dev/ptmx');
  let pts = false;
  try { pts = fs.statSync('/dev/pts').isDirectory(); } catch (_) { /* missing */ }
  if (!ptmx) return { status: FAIL, detail: '/dev/ptmx does not exist - the kernel/container provides no pseudo-terminals' };
  if (!pts) return { status: FAIL, detail: '/dev/pts is not mounted - pseudo-terminals cannot be allocated' };
  try { fs.accessSync('/dev/ptmx', fs.constants.R_OK | fs.constants.W_OK); } catch (_) {
    return { status: FAIL, detail: '/dev/ptmx exists but is not readable/writable by this user' };
  }
  return { status: PASS, detail: '/dev/ptmx and /dev/pts available' };
}

// Spawns a real PTY and checks that the child sees a TTY and that I/O round-trips.
function checkPty(shell, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let pty;
    try { pty = loadPty(); } catch (e) {
      return resolve({ status: FAIL, detail: `native PTY module failed to load: ${e.message.split('\n')[0]}` });
    }
    let out = '';
    let done = false;
    let p;
    const finish = (r) => { if (done) return; done = true; clearTimeout(t); try { p && p.kill(); } catch (_) { /* ignore */ } resolve(r); };
    const t = setTimeout(() => finish({ status: FAIL, detail: `PTY spawned but produced no expected output within ${timeoutMs}ms (output: ${JSON.stringify(out.slice(-120))})` }), timeoutMs);
    try {
      p = pty.spawn(shell, ['-c', 'if [ -t 0 ] && [ -t 1 ]; then echo "PTY_OK $(tty) $(stty size 2>/dev/null)"; else echo PTY_NOT_A_TTY; fi; read -r x; echo "ECHO_$x"; read -r y'], {
        name: 'xterm-256color', cols: 101, rows: 33, cwd: process.cwd(), env: { PATH: process.env.PATH || '/usr/bin:/bin', TERM: 'xterm-256color', HOME: process.env.HOME || process.cwd() },
      });
    } catch (e) {
      return finish({ status: FAIL, detail: `PTY creation failed: ${e.message}` });
    }
    let sent = false;
    p.onData((d) => {
      out += d;
      if (/PTY_NOT_A_TTY/.test(out)) finish({ status: FAIL, detail: 'process started but stdin/stdout are not a TTY' });
      if (!sent && /PTY_OK/.test(out)) { sent = true; p.write('roundtrip\r'); }
      if (/ECHO_roundtrip/.test(out)) {
        const m = out.match(/PTY_OK (\S+) (\d+ \d+)?/);
        finish({ status: PASS, detail: `real PTY ${m ? m[1] : ''}${m && m[2] ? ` (size ${m[2].replace(' ', 'x')})` : ''}, input/output round-trip OK` });
      }
    });
    p.onExit(({ exitCode }) => setTimeout(() => finish({ status: FAIL, detail: `PTY child exited (code ${exitCode}) before the test completed; output: ${JSON.stringify(out.slice(-160))}` }), 200));
  });
}

function checkShell(sys) {
  if (!sys.shells.length) return { status: FAIL, detail: 'no shell found (bash, sh, dash, ash, busybox)' };
  const s = sys.shells[0];
  const isBash = /bash$/.test(s.path);
  return { status: isBash ? PASS : WARN, detail: `${s.path}${isBash ? '' : ' (bash not found - POSIX shell fallback)'}; available: ${sys.shells.map((x) => x.path).join(', ')}` };
}

function checkBind(host) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', (e) => resolve({ status: FAIL, detail: `cannot bind a TCP port on ${host}: ${e.code || e.message}` }));
    s.listen(0, host, () => { const p = s.address().port; s.close(() => resolve({ status: PASS, detail: `can listen on ${host} (tested port ${p})` })); });
  });
}

function tcp(host, port, timeout = 6000) {
  return new Promise((resolve) => {
    const c = net.connect({ host, port, timeout });
    c.once('connect', () => { c.destroy(); resolve(null); });
    c.once('timeout', () => { c.destroy(); resolve('TIMEOUT'); });
    c.once('error', (e) => resolve(e.code || e.message));
  });
}

async function checkNetwork() {
  const lookup = (h) => new Promise((r) => dns.lookup(h, (e, a) => r(e ? null : a)));
  const api = await lookup('api.trycloudflare.com');
  if (!api) return { status: FAIL, detail: 'DNS lookup of api.trycloudflare.com failed - no outbound DNS' };
  const e443 = await tcp('api.trycloudflare.com', 443);
  if (e443) return { status: FAIL, detail: `cannot reach api.trycloudflare.com:443 (${e443}) - outbound HTTPS blocked` };
  const e7844 = await tcp('region1.v2.argotunnel.com', 7844);
  if (e7844) return { status: WARN, detail: `HTTPS OK, but region1.v2.argotunnel.com:7844 unreachable (${e7844}); tunnel edge connections may fail` };
  return { status: PASS, detail: 'DNS, api.trycloudflare.com:443 and Cloudflare edge :7844 reachable' };
}

function checkCloudflaredRuns(bin) {
  return new Promise((resolve) => {
    let p;
    try { p = spawn(bin, ['--version'], { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return resolve({ status: FAIL, detail: e.message }); }
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('error', (e) => resolve({ status: FAIL, detail: `cannot execute cloudflared: ${e.code || e.message}` }));
    p.on('exit', (code) => resolve(code === 0 ? { status: PASS, detail: out.trim().split('\n')[0] } : { status: FAIL, detail: `cloudflared exited ${code}` }));
  });
}

async function runDiagnostics(sys, { dataDir, host, network = true }) {
  const results = [];
  const add = (name, r) => results.push({ name, ...r });
  add('Operating system', sys.platform === 'linux' ? { status: PASS, detail: `${sys.distro}, kernel ${sys.kernel}` } : { status: FAIL, detail: `${sys.platform} is not supported (Linux only)` });
  add('CPU architecture', sys.supportedArch ? { status: PASS, detail: `${sys.archName} (${sys.libc.family}${sys.libc.version ? ` ${sys.libc.version}` : ''})` } : { status: FAIL, detail: `${sys.archName} is not supported (x86_64 and ARM64 only)` });
  add('Privileges', { status: sys.isRoot ? WARN : PASS, detail: sys.isRoot ? 'running as root (UID 0): the web terminal will be a ROOT shell' : `running as ${sys.username} (UID ${sys.uid}): unprivileged shell` });
  add('Process spawning', checkSpawn());
  add('Executable files', checkExec(dataDir));
  add('Shell', checkShell(sys));
  add('PTY devices', checkPtyDevice());
  add('PTY session', sys.shells.length ? await checkPty(sys.shells[0].path) : { status: FAIL, detail: 'skipped: no shell' });
  add('Local port binding', await checkBind(host));
  if (network) add('Outbound network', await checkNetwork());
  return results;
}

module.exports = { runDiagnostics, checkPty, checkCloudflaredRuns, PASS, WARN, FAIL };
