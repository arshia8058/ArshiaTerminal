'use strict';
/*
 * Browser test with Playwright (Chromium): login page, show/hide password, real typing into
 * the xterm.js terminal, ANSI colors, status panel, resize, refresh+reconnect, mobile layout
 * with extra keys, and unauthenticated WebSocket rejection from a browser. Saves screenshots.
 *   NODE_PATH=/path/to/node_modules node tests/ui.playwright.js [command...]
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { chromium, devices } = require('playwright');

const target = process.argv.length > 2 ? process.argv.slice(2) : [process.execPath, path.join(__dirname, '..', 'src', 'main.js')];
const shots = process.env.SHOTS_DIR || path.join(__dirname, '..', 'docs', 'screenshots');
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function termText(page) {
  return page.evaluate(() => [...document.querySelectorAll('.term:not([hidden]) .xterm-rows > div')].map((d) => d.textContent).join('\n'));
}
async function waitText(page, re, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (re.test(await termText(page))) return true; await sleep(100); }
  return false;
}
async function typeCmd(page, cmd) { await page.keyboard.type(cmd, { delay: 5 }); await page.keyboard.press('Enter'); }

async function login(page, base, password) {
  await page.goto(base);
  await page.waitForSelector('#login:not([hidden])');
  await page.fill('#password', password);
  await page.click('#login-btn');
  await page.waitForSelector('#app:not([hidden]) .xterm');
  await sleep(600);
}

async function main() {
  const viaTunnel = process.env.UI_TUNNEL === '1';
  const proc = spawn(target[0], [...target.slice(1), ...(viaTunnel ? [] : ['--no-tunnel']), '--port', '0'], { env: { ...process.env, NO_COLOR: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  const t0 = Date.now();
  while (!/Terminal is ready/.test(log) && Date.now() - t0 < (viaTunnel ? 180000 : 30000)) await sleep(50);
  const base = viaTunnel ? log.match(/URL: (https:\/\/\S+trycloudflare\.com)/)[1] : log.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)[1];
  console.log(`UI base URL: ${base}`);
  const password = log.match(/Password: (\S+)/)[1];
  const launchArgs = [];
  if (viaTunnel) {
    // Brand-new trycloudflare hostnames can be negatively cached by the system resolver; pin the
    // DNS answer (from a public resolver) so Chromium can connect. TLS/SNI still use the real host.
    const { fallbackLookup } = require('../src/utils/net');
    const host = new URL(base).host;
    let ip = null;
    for (let i = 0; i < 30 && !ip; i++) {
      ip = await new Promise((res) => fallbackLookup(host, {}, (e, a) => res(e ? null : a)));
      if (!ip) await sleep(2000);
    }
    if (!ip) throw new Error(`cannot resolve ${host}`);
    launchArgs.push(`--host-resolver-rules=MAP ${host} ${ip}`);
    if (process.env.UI_NO_PROXY === '1') launchArgs.push('--no-proxy-server');
  }
  // UI_NO_PROXY=1: ignore HTTP(S)_PROXY variables (for sandboxes whose proxy blocks tunnels).
  const env = process.env.UI_NO_PROXY === '1' ? Object.fromEntries(Object.entries(process.env).filter(([k]) => !/proxy/i.test(k))) : undefined;
  const browser = await chromium.launch({ args: launchArgs, env });
  const cspErrors = [];
  try {
    // ---------- desktop ----------
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (/Content Security Policy|Refused to/.test(m.text())) cspErrors.push(m.text()); });
    await page.goto(base);
    await page.waitForSelector('#login:not([hidden])');
    await page.screenshot({ path: path.join(shots, 'login.png') });
    check('login page renders', await page.isVisible('#login-form'));
    await page.fill('#password', 'not-the-password');
    await page.click('#pw-toggle');
    check('show password toggles input type', (await page.getAttribute('#password', 'type')) === 'text');
    await page.click('#pw-toggle');
    check('hide password toggles back', (await page.getAttribute('#password', 'type')) === 'password');
    await page.click('#login-btn');
    await page.waitForSelector('#login-error:not([hidden])');
    check('wrong password shows an error', /Incorrect password/.test(await page.textContent('#login-error')));
    await page.screenshot({ path: path.join(shots, 'login-error.png') });

    await page.fill('#password', password);
    await page.click('#login-btn');
    await page.waitForSelector('#app:not([hidden]) .xterm');
    await sleep(800);
    check('login opens the terminal', await page.isVisible('.xterm'));
    check('privilege badge shown', /^(USER|ROOT) · /.test(await page.textContent('#who')), await page.textContent('#who'));
    await page.click('.xterm');
    await typeCmd(page, 'echo "hello from $(whoami 2>/dev/null || id -u) on $(uname -m)"');
    check('typing reaches the real shell', await waitText(page, /hello from \S+ on (x86_64|aarch64)/));
    await typeCmd(page, "printf '\\033[1;32mGREEN\\033[0m \\033[31mRED\\033[0m \\033[38;5;214mORANGE256\\033[0m\\n'");
    await waitText(page, /GREEN RED ORANGE256/);
    const colored = await page.evaluate(() => {
      const spans = [...document.querySelectorAll('.term:not([hidden]) .xterm-rows span')];
      const find = (t) => spans.find((s) => s.textContent === t);
      const g = find('GREEN'), r = find('RED'), o = find('ORANGE256');
      return { g: g && getComputedStyle(g).color, r: r && getComputedStyle(r).color, o: o && getComputedStyle(o).color };
    });
    check('ANSI colors rendered (green/red/256-color)', colored.g && colored.r && colored.o && colored.g !== colored.r && colored.r !== colored.o, JSON.stringify(colored));
    await typeCmd(page, 'clear; uname -srm; grep PRETTY_NAME /etc/os-release; id; ls --color=always -F / | head -n 12');
    await waitText(page, /uid=\d+/);
    await sleep(500);
    await page.screenshot({ path: path.join(shots, 'terminal-desktop.png') });

    // status panel
    await page.click('#menu-btn');
    await page.click('[data-act="status"]');
    await page.waitForSelector('#status:not([hidden]) dd');
    await sleep(400);
    const st = await page.textContent('#status-list');
    check('status panel shows distro/kernel/arch/user/mode/tunnel', /Distribution/.test(st) && /Kernel/.test(st) && /Architecture/.test(st) && /Current user/.test(st) && /Privilege/.test(st) && /Tunnel/.test(st));
    await page.screenshot({ path: path.join(shots, 'status-panel.png') });
    await page.click('#status-close');

    // resize
    await page.click('.xterm');
    await typeCmd(page, 'clear; stty size');
    await waitText(page, /^\d+ \d+\s*$/m);
    const before = (await termText(page)).match(/^(\d+) (\d+)\s*$/m);
    await page.setViewportSize({ width: 900, height: 520 });
    await sleep(700);
    await typeCmd(page, 'clear; stty size');
    await sleep(800);
    const after = (await termText(page)).match(/^(\d+) (\d+)\s*$/m);
    check('browser resize changes PTY size', before && after && (before[1] !== after[1] || before[2] !== after[2]), `${before && before.slice(1).join('x')} -> ${after && after.slice(1).join('x')}`);

    // refresh + reconnect
    await typeCmd(page, 'export ARSHIA_MARK=survives-refresh; echo MARK-$ARSHIA_MARK');
    await waitText(page, /MARK-survives-refresh/);
    await page.reload();
    await page.waitForSelector('#app:not([hidden]) .xterm');
    check('refresh keeps you logged in', await page.isVisible('#app'));
    check('scrollback restored after refresh', await waitText(page, /MARK-survives-refresh/, 6000));
    await page.click('.xterm');
    await typeCmd(page, 'echo "still:$ARSHIA_MARK"');
    check('same shell session after refresh (env preserved)', await waitText(page, /still:survives-refresh/));

    // second tab
    await page.click('#new-tab');
    await sleep(800);
    check('new tab opens a second terminal', (await page.$$('.tab')).length === 2);

    // clear
    await page.click('#menu-btn');
    await page.click('[data-act="clear"]');
    check('connection indicator online', /on/.test(await page.getAttribute('#conn', 'class')));

    // unauthenticated WebSocket from a fresh browser context
    const anon = await browser.newContext();
    const ap = await anon.newPage();
    await ap.goto(base);
    const wsResult = await ap.evaluate(() => new Promise((resolve) => {
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?id=new`);
      ws.onopen = () => resolve('opened');
      ws.onclose = (e) => resolve(`closed ${e.code}`);
    }));
    check('browser without login cannot open a terminal WebSocket', wsResult !== 'opened', wsResult);
    await anon.close();

    // logout
    await page.click('#menu-btn');
    await page.click('[data-act="logout"]');
    await page.waitForSelector('#login:not([hidden])');
    check('logout returns to login', await page.isVisible('#login-form'));
    await ctx.close();

    // ---------- mobile ----------
    const mctx = await browser.newContext({ ...devices['Pixel 7'] });
    const mp = await mctx.newPage();
    mp.on('console', (m) => { if (/Content Security Policy|Refused to/.test(m.text())) cspErrors.push(m.text()); });
    await mp.goto(base);
    await mp.waitForSelector('#login:not([hidden])');
    await mp.screenshot({ path: path.join(shots, 'mobile-login.png') });
    await login(mp, base, password);
    check('mobile: extra keys bar visible on touch devices', await mp.isVisible('#keys'));
    await mp.tap('.xterm');
    await typeCmd(mp, 'sleep 30');
    await sleep(400);
    await mp.tap('[data-k="ctrlc"]');
    await typeCmd(mp, 'echo mobile-ok-after-ctrl-c');
    check('mobile: ^C key interrupts and typing works', await waitText(mp, /^mobile-ok-after-ctrl-c\s*$/m));
    await mp.tap('[data-k="ctrl"]');
    await mp.keyboard.type('l');
    await sleep(300);
    await typeCmd(mp, 'echo "Ctrl key OK"; uname -m; id -un 2>/dev/null || id -u');
    check('mobile: Ctrl modifier key works (Ctrl+L clears)', await waitText(mp, /Ctrl key OK/) && !/mobile-ok-after-ctrl-c/.test(await termText(mp)));
    await sleep(400);
    await mp.screenshot({ path: path.join(shots, 'mobile-terminal.png') });
    await mctx.close();
    check('no CSP violations in the browser console', cspErrors.length === 0, cspErrors.slice(0, 2).join(' | '));
  } finally {
    await browser.close();
    proc.kill('SIGTERM');
  }
}

main().catch((e) => check('UI test completed', false, e.stack)).finally(() => {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} UI checks passed`);
  process.exit(failed.length ? 1 : 0);
});
