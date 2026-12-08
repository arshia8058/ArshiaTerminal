'use strict';
/*
 * Real Cloudflare Quick Tunnel test: starts ArshiaTerminal WITH the tunnel, then logs in and
 * drives the shell through the public https://*.trycloudflare.com URL (HTTPS + WSS), checks
 * that unauthenticated access is refused through the tunnel, then kills cloudflared and
 * verifies the app recovers with a new, working URL.
 *   node tests/tunnel-e2e.js [command...]
 */
const { spawn, execSync } = require('child_process');
const https = require('https');
const path = require('path');
const fs = require('fs');
const WebSocket = require('ws');
const { fallbackLookup } = require('../src/utils/net');

const target = process.argv.length > 2 ? process.argv.slice(2) : [process.execPath, path.join(__dirname, '..', 'src', 'main.js')];
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function hreq(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = https.request(url, { method, headers, lookup: fallbackLookup, timeout: 20000 }, (res) => {
      const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c).toString() }));
    });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

async function driveShell(url, password) {
  const host = new URL(url).host;
  let r = await hreq(`${url}/`);
  check('public URL serves the login page over HTTPS', r.status === 200 && /ArshiaTerminal/.test(r.body), `HTTP ${r.status}`);
  check('HSTS header sent over the tunnel', /max-age/.test(r.headers['strict-transport-security'] || ''));
  r = await hreq(`${url}/api/status`);
  check('status API refuses anonymous access through tunnel', r.status === 401);
  let anon;
  for (let i = 0; i < 10; i++) {
    anon = await new Promise((resolve) => {
      const ws = new WebSocket(`wss://${host}/ws?id=new`, { headers: { Origin: url }, lookup: fallbackLookup });
      ws.on('unexpected-response', (_q, res) => resolve(res.statusCode));
      ws.on('open', () => { ws.close(); resolve('OPENED'); });
      ws.on('error', (e) => resolve(e.message));
    });
    if (!/ENOTFOUND|EAI_AGAIN/.test(String(anon))) break;
    await sleep(3000);
  }
  check('anonymous WSS through tunnel rejected', anon === 401, String(anon));
  r = await hreq(`${url}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url }, body: JSON.stringify({ password }) });
  const sc = (r.headers['set-cookie'] || [''])[0];
  check('login through tunnel', r.status === 200, `HTTP ${r.status}`);
  check('session cookie is Secure over HTTPS', /;\s*Secure/.test(sc) && /HttpOnly/.test(sc));
  const cookie = sc.split(';')[0];
  let out = '';
  for (let i = 0; i < 10; i++) {
  out = await new Promise((resolve) => {
    const ws = new WebSocket(`wss://${host}/ws?id=new&cols=90&rows=25`, { headers: { Origin: url, Cookie: cookie }, lookup: fallbackLookup });
    let buf = '';
    const t = setTimeout(() => { ws.terminate(); resolve(buf); }, 20000);
    ws.on('message', (d, bin) => {
      if (!bin) { const m = JSON.parse(d.toString()); if (m.t === 'hello') ws.send(JSON.stringify({ t: 'i', d: 'echo "TUNNEL_OK uid=$(id -u) $(uname -m)"; exit\r' })); return; }
      buf += d.toString();
      if (/TUNNEL_OK uid=\d+ \S+\r?\n/.test(buf)) { clearTimeout(t); ws.close(); resolve(buf); }
    });
    ws.on('error', (e) => { clearTimeout(t); resolve(`ERROR ${e.message}`); });
  });
  if (!/ENOTFOUND|EAI_AGAIN/.test(out)) break; // fresh hostnames can take a moment to resolve locally
  await sleep(3000);
  }
  const m = out.match(/TUNNEL_OK uid=(\d+) (\S+)/);
  check('real shell command executed over WSS through Cloudflare', !!m, m ? `uid ${m[1]} ${m[2]}` : out.slice(-200));
}

async function main() {
  console.log(`Target: ${target.join(' ')}`);
  const proc = spawn(target[0], [...target.slice(1), '--port', '0'], { env: { ...process.env, NO_COLOR: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; process.stdout.write(d.toString().replace(/Password: \S+/, 'Password: ******')); });
  proc.stderr.on('data', (d) => { log += d; process.stdout.write(d); });
  try {
    const t0 = Date.now();
    while (!/URL: https:\/\/\S+trycloudflare\.com/.test(log) && Date.now() - t0 < 240000 && proc.exitCode === null) await sleep(200);
    const url = (log.match(/URL: (https:\/\/\S+trycloudflare\.com)/) || [])[1];
    check('tunnel URL printed after connectivity verification', !!url && /Tunnel: ONLINE/.test(log), `${url} after ${Math.round((Date.now() - t0) / 1000)} s`);
    if (!url) throw new Error('no tunnel URL');
    check('cloudflared obtained and verified', /cloudflared \S+ \((downloaded|cached|system|configured)\)/.test(log), (log.match(/cloudflared \S+ \(\w+\)/) || [''])[0]);
    const password = log.match(/Password: (\S+)/)[1];
    await driveShell(url, password);

    // --- interruption + recovery: kill cloudflared, expect a new verified URL ---
    const pids = execSync(`ps -eo pid=,comm= | awk '$2=="cloudflared"{print $1}' || true`).toString().trim().split('\n').filter(Boolean);
    check('cloudflared child process found', pids.length > 0, pids.join(','));
    const before = log.length;
    for (const p of pids) { try { process.kill(Number(p), 'SIGKILL'); } catch (_) { /* ignore */ } }
    const t1 = Date.now();
    let url2 = null;
    while (Date.now() - t1 < 240000 && proc.exitCode === null) {
      const m = log.slice(before).match(/URL: (https:\/\/\S+trycloudflare\.com)/);
      if (m) { url2 = m[1]; break; }
      await sleep(200);
    }
    check('tunnel restarted automatically after cloudflared was killed', !!url2, url2 ? `${url2} after ${Math.round((Date.now() - t1) / 1000)} s` : 'no new URL');
    if (url2) {
      const r = await hreq(`${url2}/`);
      check('new tunnel URL serves the app', r.status === 200, `HTTP ${r.status}`);
    }
    // --- shutdown cleans up cloudflared ---
    proc.kill('SIGTERM');
    const t2 = Date.now();
    while (proc.exitCode === null && Date.now() - t2 < 10000) await sleep(100);
    await sleep(500);
    const left = execSync(`ps -eo pid=,comm= | awk '$2=="cloudflared"{print $1}' || true`).toString().trim();
    check('cloudflared terminated on shutdown', proc.exitCode === 0 && !left, `exit ${proc.exitCode}, leftover: ${left || 'none'}`);
  } finally {
    if (proc.exitCode === null) proc.kill('SIGKILL');
  }
}

main().catch((e) => check('tunnel test completed', false, e.message)).finally(() => {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} tunnel checks passed`);
  if (process.env.E2E_JSON) fs.writeFileSync(process.env.E2E_JSON, JSON.stringify(results, null, 2));
  process.exit(failed.length ? 1 : 0);
});
