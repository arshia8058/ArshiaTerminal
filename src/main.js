#!/usr/bin/env node
'use strict';
const crypto = require('crypto');
const readline = require('readline');
const { NAME, VERSION } = require('./version');
const config = require('./utils/config');
const log = require('./utils/log');
const { resolveDataDir } = require('./utils/paths');
const { detect } = require('./system/detect');
const { runDiagnostics, PASS, WARN, FAIL } = require('./system/diagnostics');
const native = require('./terminal/native');
const { TerminalManager } = require('./terminal/manager');
const { generatePassword, hashPassword } = require('./auth/password');
const { SessionStore } = require('./auth/sessions');
const { LoginLimiter } = require('./auth/ratelimit');
const { createApp } = require('./server/app');
const { ensureCloudflared } = require('./tunnel/cloudflared');
const { QuickTunnel } = require('./tunnel/quick-tunnel');

const CRITICAL = new Set(['Operating system', 'CPU architecture', 'Process spawning', 'Shell', 'PTY devices', 'PTY session', 'Local port binding']);

function printDiagnostics(results) {
  const icon = { [PASS]: log.green('PASS'), [WARN]: log.yellow('WARN'), [FAIL]: log.red('FAIL') };
  console.log('');
  console.log(log.bold('Environment diagnostics'));
  for (const r of results) console.log(`  ${icon[r.status]}  ${r.name.padEnd(20)} ${r.detail}`);
  console.log('');
}

function rootWarning() {
  console.log(log.red(log.bold('WARNING: ROOT MODE')));
  console.log(log.red('  This process runs as root (UID 0). Anyone who logs in to the web terminal gets'));
  console.log(log.red('  full control of this server. Keep the password secret; stop the program when done.'));
  console.log('');
}

async function main() {
  let cfg;
  try { cfg = config.parse(process.argv.slice(2), process.env); } catch (e) { console.error(`${NAME}: ${e.message}`); process.exit(64); }
  if (cfg.mode === 'help') { process.stdout.write(config.HELP); return; }
  if (cfg.mode === 'version') { console.log(`${NAME} v${VERSION}`); return; }
  log.setDebug(cfg.debug);

  console.log(log.bold(log.green(`${NAME} v${VERSION}`)));
  console.log('');
  log.step('Initializing application...');
  if (process.platform !== 'linux') { log.error(`${NAME} runs on Linux only (detected ${process.platform}).`); process.exit(2); }

  log.step('Detecting Linux environment...');
  const sys = detect({ shell: cfg.shell });
  log.step(log.dim(`  ${sys.distro} | kernel ${sys.kernel}${sys.container ? ` | ${sys.container}` : ''}`));
  log.step('Detecting CPU architecture...');
  log.step(log.dim(`  ${sys.archName} | ${sys.libc.family}${sys.libc.version ? ` ${sys.libc.version}` : ''} | user ${sys.username} (UID ${sys.uid}) | ${sys.isRoot ? log.red('ROOT MODE') : 'USER MODE'}`));
  if (!sys.supportedArch) { log.error(`Unsupported CPU architecture: ${sys.archName}. Supported: x86_64, ARM64.`); process.exit(2); }
  log.step('Checking shell availability...');
  if (!sys.shells.length) { log.error('No usable shell found (bash, sh, dash, ash or busybox). A terminal cannot be provided.'); process.exit(2); }
  log.step(log.dim(`  ${sys.shells[0].path}${/bash$/.test(sys.shells[0].path) ? '' : ' (POSIX fallback)'}`));

  const { dir: dataDir, tried } = resolveDataDir(cfg.dataDir);
  if (!dataDir) log.warn(`No writable directory allows executing files (tried: ${tried.join(', ')})`);
  native.setDataDir(dataDir);

  const diag = await runDiagnostics(sys, { dataDir, host: cfg.host, network: cfg.tunnel || cfg.mode === 'diagnose' });
  const failed = diag.filter((r) => r.status === FAIL && CRITICAL.has(r.name));
  if (cfg.mode === 'diagnose' || cfg.mode === 'selftest' || failed.length || cfg.debug) printDiagnostics(diag);
  if (cfg.mode === 'diagnose') process.exit(failed.length ? 2 : 0);
  if (failed.length) {
    log.error('This host cannot provide a genuine terminal:');
    for (const f of failed) log.error(`  ${f.name}: ${f.detail}`);
    log.error(`${NAME} will not start a fake or limited terminal. Exiting.`);
    process.exit(2);
  }

  log.step('Initializing terminal service...');
  const terminals = new TerminalManager(sys, { maxSessions: cfg.maxSessions });
  terminals.init();

  log.step('Initializing authentication...');
  let password = process.env.ARSHIA_PASSWORD;
  const custom = !!password;
  if (custom && password.length < 12) { log.error('ARSHIA_PASSWORD must be at least 12 characters.'); process.exit(64); }
  if (!custom) password = generatePassword();
  const auth = { record: hashPassword(password) };
  delete process.env.ARSHIA_PASSWORD;
  const sessionMaxAgeSec = Math.round(cfg.sessionHours * 3600);
  const sessions = new SessionStore({ absoluteMs: sessionMaxAgeSec * 1000, idleMs: Math.min(2 * 3600 * 1000, sessionMaxAgeSec * 1000) });
  const limiter = new LoginLimiter();
  const probe = { path: `__arshia_probe_${crypto.randomBytes(12).toString('hex')}`, token: crypto.randomBytes(24).toString('hex') };

  let tunnel = null;
  const app = createApp({
    sys, auth, sessions, limiter, terminals, probe, sessionMaxAgeSec,
    tunnelInfo: () => (tunnel ? tunnel.info() : { status: cfg.tunnel ? 'starting' : 'disabled', url: null }),
  });
  let port;
  try {
    port = await app.listen(cfg.mode === 'selftest' ? 0 : cfg.port, cfg.host);
  } catch (e) {
    if (e.code === 'EADDRINUSE' && !cfg.portExplicit) {
      log.warn(`Port ${cfg.port} is in use; using a free port instead`);
      port = await app.listen(0, cfg.host);
    } else {
      log.error(`Cannot listen on ${cfg.host}:${cfg.port}: ${e.code || e.message}`);
      process.exit(2);
    }
  }
  const localUrl = `http://${cfg.host.includes(':') ? `[${cfg.host}]` : cfg.host}:${port}`;
  log.step(log.dim(`  web server listening on ${localUrl}`));

  if (cfg.mode === 'selftest') {
    const ok = diag.every((r) => !CRITICAL.has(r.name) || r.status !== FAIL);
    const res = await new Promise((resolve) => {
      require('http').get(`http://127.0.0.1:${port}/`, (r) => { r.resume(); resolve(r.statusCode); }).on('error', () => resolve(0));
    });
    await app.close();
    console.log(ok && res === 200 ? log.green('SELFTEST PASSED') : log.red(`SELFTEST FAILED (http ${res})`));
    process.exit(ok && res === 200 ? 0 : 1);
  }

  const printReady = (url) => {
    console.log('');
    console.log(log.bold(log.green('Terminal is ready!')));
    console.log('');
    console.log(`URL: ${log.bold(log.cyan(url))}`);
    console.log('');
    console.log(`Password: ${custom ? '(the value of ARSHIA_PASSWORD)' : log.bold(password)}`);
    console.log(`Authentication: ${log.green('ENABLED')}`);
    console.log(`Terminal: ${log.green('ONLINE')} (${sys.isRoot ? log.red('ROOT') : 'USER'} mode, ${sys.username})`);
    console.log(`Tunnel: ${tunnel ? log.green('ONLINE') : log.yellow('DISABLED')}`);
    console.log('');
    if (sys.isRoot) rootWarning();
    console.log(log.dim('Type "help" here for console commands. Press Ctrl+C to stop.'));
  };

  let shuttingDown = false;
  async function shutdown(sig, code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`Shutting down (${sig})...`);
    const hard = setTimeout(() => process.exit(code), 6000);
    hard.unref();
    try { terminals.killAll(); } catch (_) { /* ignore */ }
    try { if (tunnel) await tunnel.stop(); } catch (_) { /* ignore */ }
    try { await app.close(); } catch (_) { /* ignore */ }
    log.info('Stopped. All terminals and the tunnel were closed.');
    process.exit(code);
  }
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => shutdown(s));
  process.on('uncaughtException', (e) => { log.error(`Unexpected error: ${e.stack || e.message}`); shutdown('error', 1); });
  process.on('unhandledRejection', (e) => { log.error(`Unexpected error: ${(e && e.stack) || e}`); });

  // Console commands (works in a host panel's console input too).
  if (process.stdin && !process.stdin.destroyed) {
    const rl = readline.createInterface({ input: process.stdin, terminal: false });
    rl.on('line', (line) => {
      const cmd = line.trim().toLowerCase();
      if (!cmd) return;
      if (cmd === 'help') console.log('Commands: status | url | rotate-password | restart-tunnel | stop');
      else if (cmd === 'url' || cmd === 'status') {
        const t = tunnel ? tunnel.info() : { status: 'disabled' };
        console.log(`Tunnel: ${t.status}${t.url ? `  URL: ${t.url}` : ''}${t.lastError ? `  (last error: ${t.lastError})` : ''}`);
        console.log(`Terminals: ${terminals.list().length}/${terminals.max}  Logged-in sessions: ${sessions.size}  Mode: ${sys.isRoot ? 'ROOT' : 'USER'} (${sys.username})`);
      } else if (cmd === 'rotate-password') {
        password = generatePassword();
        auth.record = hashPassword(password);
        sessions.destroyAll();
        console.log(`New password: ${log.bold(password)}  (all browsers were logged out)`);
      } else if (cmd === 'restart-tunnel') {
        if (tunnel) { console.log('Restarting tunnel...'); tunnel.restartNow(); } else console.log('Tunnel is disabled.');
      } else if (cmd === 'stop' || cmd === 'exit' || cmd === 'quit') shutdown('console');
      else console.log(`Unknown command "${cmd}". Type "help".`);
    });
    rl.on('error', () => { /* stdin unavailable */ });
  }

  if (!cfg.tunnel) {
    printReady(localUrl);
    return;
  }

  log.step('Starting Cloudflare Quick Tunnel...');
  let cf;
  try {
    cf = await ensureCloudflared({ dataDir, explicitPath: cfg.cloudflared });
    log.step(log.dim(`  cloudflared ${cf.version} (${cf.source})`));
  } catch (e) {
    log.error(`Cloudflare Quick Tunnel unavailable: ${e.message}`);
    log.error(`The terminal is only reachable locally at ${localUrl}. Tunnel: OFFLINE`);
    log.error('Fix the problem above (or set ARSHIA_CLOUDFLARED to a working cloudflared) and restart.');
    return;
  }
  tunnel = new QuickTunnel({ bin: cf.path, port, protocol: cfg.tunnelProtocol, probePath: probe.path, probeToken: probe.token, cwd: dataDir || process.cwd() });
  let announced = null;
  tunnel.on('online', (url) => {
    if (announced === url) { log.ok('Tunnel: ONLINE'); return; }
    if (announced) log.warn(`Tunnel URL changed (Quick Tunnels get a new address after a restart). New URL: ${url}`);
    announced = url;
    printReady(url);
  });
  tunnel.on('status', (s) => { if (s === 'offline' || s === 'failed') log.warn(`Tunnel: ${s.toUpperCase()}`); });
  tunnel.start();
}

main().catch((e) => { log.error(e.stack || e.message); process.exit(1); });
