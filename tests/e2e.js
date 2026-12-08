'use strict';
/*
 * End-to-end test against a REAL running ArshiaTerminal process (source, JS bundle or
 * standalone binary). It logs in over HTTP, opens WebSockets, and drives a genuine shell.
 *
 *   node tests/e2e.js [command...]        default: node src/main.js
 *   EXPECT_ROOT=1 sudo -E node tests/e2e.js ./ArshiaTerminal-linux-x64
 */
const { spawn, execSync } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const cmd = process.argv.slice(2);
const target = cmd.length ? cmd : [process.execPath, path.join(ROOT, 'src', 'main.js')];
const expectRoot = process.env.EXPECT_ROOT === '1';
const inDocker = path.basename(target[0]) === 'docker'; // target runs inside a container
const noBash = process.env.EXPECT_NO_BASH === '1'; // e.g. Alpine without bash: POSIX sh fallback
const results = [];
let proc, port, password, cookie;

function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function req(method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}
const origin = () => `http://127.0.0.1:${port}`;
const login = (pw, extra = {}) => req('POST', '/api/login', { headers: { 'Content-Type': 'application/json', Origin: origin(), ...extra }, body: JSON.stringify({ password: pw }) });

function openWs(query, headers) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?${query}`, { headers });
    const s = { ws, out: '', ctl: [], closed: null, rejected: null };
    ws.on('message', (d, bin) => { if (bin) s.out += d.toString(); else s.ctl.push(JSON.parse(d.toString())); });
    ws.on('unexpected-response', (_q, res) => { s.rejected = res.statusCode; resolve(s); });
    ws.on('open', () => resolve(s));
    ws.on('close', (code) => { s.closed = code; });
    ws.on('error', () => { if (!s.rejected) resolve(s); });
  });
}
async function waitFor(s, re, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (re.test(s.out)) return true; await sleep(50); }
  return false;
}
const type = (s, d) => s.ws.send(JSON.stringify({ t: 'i', d }));

async function main() {
  console.log(`Target: ${target.join(' ')}  (runner uid ${process.getuid()})`);
  proc = spawn(target[0], [...target.slice(1), '--no-tunnel', '--port', '0', '--max-sessions', '3'], { env: { ...process.env, NO_COLOR: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  const t0 = Date.now();
  while (!/Terminal is ready/.test(log) && Date.now() - t0 < 30000 && proc.exitCode === null) await sleep(50);
  const startupMs = Date.now() - t0;
  check('starts and prints "Terminal is ready!"', /Terminal is ready/.test(log), `${startupMs} ms`);
  if (!/Terminal is ready/.test(log)) { console.log(log); throw new Error('startup failed'); }
  port = Number(log.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/)[1]);
  password = log.match(/Password: (\S+)/)[1];
  check('console shows Authentication: ENABLED', /Authentication: ENABLED/.test(log));
  check('console shows correct privilege mode', expectRoot ? /ROOT mode/.test(log) && /WARNING: ROOT MODE/.test(log) : /USER mode/.test(log));
  check('generated password is strong (>=24 chars)', password.replace(/-/g, '').length >= 24);

  // --- HTTP surface ---
  let r = await req('GET', '/');
  check('GET / serves the app', r.status === 200 && /ArshiaTerminal/.test(r.body));
  check('security headers (CSP, frame, nosniff)', /default-src 'none'/.test(r.headers['content-security-policy'] || '') && r.headers['x-frame-options'] === 'DENY' && r.headers['x-content-type-options'] === 'nosniff');
  r = await req('GET', '/vendor/xterm.js');
  check('xterm.js asset served', r.status === 200 && r.body.length > 100000);
  r = await req('GET', '/api/status');
  check('status API requires auth', r.status === 401);
  r = await req('GET', '/vendor/');
  check('no directory listing', r.status === 404);
  r = await req('GET', '/../../../../etc/passwd');
  check('path traversal blocked', r.status === 404 && !/root:x:0/.test(r.body));
  check('password not exposed in served files', !(await req('GET', '/js/app.js')).body.includes(password));

  // --- WebSocket auth ---
  let s = await openWs('id=new', { Origin: origin() });
  check('unauthenticated WebSocket rejected', s.rejected === 401, `HTTP ${s.rejected}`);

  r = await login('wrong-password-123');
  check('wrong password rejected', r.status === 401);
  r = await req('POST', '/api/login', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
  check('login without Origin rejected', r.status === 403);
  r = await login(password, { Origin: 'https://evil.example' });
  check('login from foreign Origin rejected', r.status === 403);
  r = await login(password);
  check('correct password accepted', r.status === 200);
  const setCookie = (r.headers['set-cookie'] || [''])[0];
  check('cookie is HttpOnly + SameSite=Strict', /HttpOnly/.test(setCookie) && /SameSite=Strict/.test(setCookie));
  cookie = setCookie.split(';')[0];

  s = await openWs('id=new', { Origin: 'https://evil.example', Cookie: cookie });
  check('cross-site WebSocket (bad Origin) rejected', s.rejected === 403, `HTTP ${s.rejected}`);
  s = await openWs('id=new', { Origin: origin(), Cookie: 'at_session=forged-token' });
  check('forged session token rejected', s.rejected === 401);

  r = await req('GET', '/api/status', { headers: { Cookie: cookie } });
  const st = JSON.parse(r.body);
  check('status API reports system info', r.status === 200 && st.kernel && st.arch && st.distro, `${st.distro} / ${st.arch} / ${st.user}`);
  check('status API reports correct mode', st.mode === (expectRoot ? 'root' : 'user') && st.uid === process.getuid());

  // --- Real shell ---
  const a = await openWs('id=new&cols=100&rows=30', { Origin: origin(), Cookie: cookie });
  await sleep(300);
  const hello = a.ctl.find((m) => m.t === 'hello');
  check('authenticated WebSocket opens a terminal', !!hello, hello && `${hello.shell} pid ${hello.pid}`);
  check('hello reports real uid/mode', hello && hello.uid === process.getuid() && hello.mode === (expectRoot ? 'root' : 'user'));
  type(a, 'echo "UID=$(id -u) USER=$(id -un 2>/dev/null) TTY=$(tty) TERM=$TERM SH=$0"\r');
  check('real shell executes commands', await waitFor(a, /UID=\d+ USER=\S* TTY=\/dev\/pts\/\d+ TERM=xterm-256color/));
  const m = a.out.match(/UID=(\d+) USER=(\S*) TTY=(\S+)/);
  check('shell runs with the process UID (no escalation)', m && Number(m[1]) === process.getuid(), m && `uid ${m[1]} user ${m[2]} tty ${m[3]}`);
  if (expectRoot) {
    type(a, 'touch /root/.arshia-root-test && echo ROOTWRITE_OK && rm -f /root/.arshia-root-test\r');
    check('root shell can write to /root', await waitFor(a, /ROOTWRITE_OK/));
  } else {
    type(a, 'touch /root/.arshia-test 2>/dev/null || echo NOROOT_OK\r');
    check('non-root shell cannot write to /root', await waitFor(a, /NOROOT_OK/));
  }
  if (noBash) {
    check('POSIX shell fallback used when bash is missing', hello && !/bash$/.test(hello.shell), hello && hello.shell);
  } else {
    type(a, 'echo "$BASH_VERSION" | grep -q . && echo IS_BASH\r');
    check('Bash is used when available', await waitFor(a, /IS_BASH/, 3000));
  }
  type(a, 'env | grep -c ARSHIA_PASSWORD; echo ENVCHK\r');
  { const ok = await waitFor(a, /[\r\n]0\r?\nENVCHK/); if (!ok) console.log(JSON.stringify(a.out.slice(-300))); check('ARSHIA_PASSWORD not leaked into shell env', ok); }
  type(a, "printf '\\033[31mRED\\033[0m\\n'\r");
  check('ANSI colors pass through raw', await waitFor(a, /\x1b\[31mRED\x1b\[0m/));
  a.ws.send(JSON.stringify({ t: 'r', c: 120, r: 40 }));
  await sleep(200);
  type(a, 'stty size\r');
  { const ok = await waitFor(a, /[\r\n]40 120\r?\n/); if (!ok) console.log(JSON.stringify(a.out.slice(-300))); check('terminal resize reaches the PTY', ok); }
  type(a, 'cat\r'); await sleep(300); type(a, 'interactive-line\r');
  check('interactive program receives stdin', await waitFor(a, /interactive-line\r\ninteractive-line/));
  type(a, '\x03'); await sleep(300); type(a, 'echo AFTER_CTRL_C\r');
  check('Ctrl+C interrupts the foreground program', await waitFor(a, /AFTER_CTRL_C\r\n/));
  if (!noBash) {
    type(a, 'mkdir -p /tmp/arshia_tab_$$ && cd /tmp/arshia_tab_$$ && touch uniquefilename123 && ls uniquef\t');
    check('Tab completion works', await waitFor(a, /uniquefilename123/));
    type(a, '\x15\r'); // clear line
    type(a, 'echo first-cmd-xyz\r'); await waitFor(a, /first-cmd-xyz\r\n/);
    type(a, '\x1b[A'); await sleep(300);
    check('arrow-key history recall works', (a.out.match(/echo first-cmd-xyz/g) || []).length >= 2);
  }
  type(a, '\x15cd /tmp && echo MARK_BEFORE_RECONNECT\r');
  await waitFor(a, /MARK_BEFORE_RECONNECT\r\n/);

  // --- Reconnect (browser refresh) ---
  const id = hello.id;
  a.ws.close();
  await sleep(300);
  const b = await openWs(`id=${id}&cols=120&rows=40`, { Origin: origin(), Cookie: cookie });
  await sleep(400);
  const hb = b.ctl.find((x) => x.t === 'hello');
  check('reconnect resumes the same shell', hb && hb.resumed && hb.id === id);
  check('scrollback replayed after reconnect', /MARK_BEFORE_RECONNECT/.test(b.out));
  type(b, 'echo "STILL_HERE $PWD"\r');
  { const ok = await waitFor(b, /STILL_HERE \/tmp\r?\n/); if (!ok) console.log(JSON.stringify(b.out.slice(-300))); check('shell state (cwd) preserved across reconnect', ok); }

  // --- Multiple sessions + limit ---
  const c = await openWs('id=new', { Origin: origin(), Cookie: cookie });
  await sleep(300);
  const hc = c.ctl.find((x) => x.t === 'hello');
  check('second concurrent session is independent', hc && hc.id !== id && hc.pid !== hb.pid);
  const d = await openWs('id=new', { Origin: origin(), Cookie: cookie });
  await sleep(300);
  const e = await openWs('id=new', { Origin: origin(), Cookie: cookie });
  await sleep(400);
  check('session limit enforced (max 3)', e.ctl.some((x) => x.t === 'error' && x.code === 'LIMIT'));
  // Ctrl+D ends a shell
  type(d, '\x04');
  await sleep(800);
  check('Ctrl+D exits the shell and reports exit', d.ctl.some((x) => x.t === 'exit'));

  // --- Resource usage ---
  if (!inDocker) try {
    const rss = fs.readFileSync(`/proc/${proc.pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1];
    check('memory usage measured', true, `server RSS ${(rss / 1024).toFixed(1)} MB with 2 shells`);
  } catch (_) { /* binary child pid differs */ }

  // --- Logout invalidates live sockets ---
  r = await req('POST', '/api/logout', { headers: { Cookie: cookie, Origin: origin(), 'Content-Type': 'application/json' }, body: '{}' });
  await sleep(400);
  check('logout closes live WebSockets (4401)', b.closed === 4401 && c.closed === 4401, `codes ${b.closed}/${c.closed}`);
  r = await req('GET', '/api/status', { headers: { Cookie: cookie } });
  check('old cookie invalid after logout', r.status === 401);

  // --- Brute force ---
  let last;
  for (let i = 0; i < 6; i++) last = await login(`bad-guess-${i}-xxxxxxxx`);
  check('brute-force lockout (HTTP 429)', last.status === 429);
  r = await login(password);
  check('locked-out IP cannot log in even with correct password', r.status === 429);

  // --- Shutdown ---
  const shellPid = hb.pid;
  proc.kill('SIGTERM');
  const t1 = Date.now();
  while (proc.exitCode === null && proc.signalCode === null && Date.now() - t1 < 8000) await sleep(50);
  check('graceful shutdown on SIGTERM', proc.exitCode === 0, `exit ${proc.exitCode} in ${Date.now() - t1} ms`);
  await sleep(500);
  if (!inDocker) { // container PIDs are in another namespace (the container is removed on exit anyway)
    let alive = true;
    try { process.kill(shellPid, 0); } catch (_) { alive = false; }
    check('shell processes cleaned up on exit', !alive);
  }
  try { execSync('rm -rf /tmp/arshia_tab_*'); } catch (_) { /* ignore */ }
}

main().catch((e) => { check('test run completed', false, e.message); }).finally(() => {
  if (proc && proc.exitCode === null) proc.kill('SIGKILL');
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (process.env.E2E_JSON) fs.writeFileSync(process.env.E2E_JSON, JSON.stringify(results, null, 2));
  process.exit(failed.length ? 1 : 0);
});
