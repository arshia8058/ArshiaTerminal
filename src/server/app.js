'use strict';
// HTTP + WebSocket server. No framework: a handful of routes, all explicit.
const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const sec = require('./security');
const assets = require('./assets');
const { verifyPassword } = require('../auth/password');
const log = require('../utils/log');
const { VERSION } = require('../version');

const MAX_BODY = 4096;
const HIGH_WATER = 4 * 1024 * 1024;

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (_) { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function createApp(ctx) {
  // ctx: { sys, auth: { record }, sessions, limiter, terminals, tunnelInfo(), probe: { path, token }, sessionMaxAgeSec }
  const files = assets.load();
  const sockets = new Map(); // auth session id -> Set<ws>

  function send(req, res, status, body, extra = {}) {
    const isBuf = Buffer.isBuffer(body);
    const payload = isBuf ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(status, {
      ...sec.securityHeaders(req),
      'Content-Type': isBuf ? 'application/octet-stream' : typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
      'Content-Length': payload.length,
      'Cache-Control': 'no-store',
      ...extra,
    });
    res.end(req.method === 'HEAD' ? undefined : payload);
  }

  function authed(req) {
    const token = sec.parseCookies(req.headers.cookie)[sec.COOKIE];
    return token ? ctx.sessions.validate(token) : null;
  }

  function statusPayload() {
    const s = ctx.sys;
    return {
      version: VERSION,
      distro: s.distro,
      kernel: s.kernel,
      arch: s.archName,
      libc: s.libc.family + (s.libc.version ? ` ${s.libc.version}` : ''),
      hostname: s.hostname,
      user: s.username,
      uid: s.uid,
      mode: s.isRoot ? 'root' : 'user',
      shell: ctx.terminals.shell,
      terminal: { status: 'online', sessions: ctx.terminals.list(), max: ctx.terminals.max },
      tunnel: ctx.tunnelInfo(),
    };
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    if (p === `/${ctx.probe.path}`) return send(req, res, 200, ctx.probe.token);

    if (p.startsWith('/api/')) {
      if (p === '/api/login' && req.method === 'POST') {
        if (!sec.originAllowed(req)) return send(req, res, 403, { error: 'Origin not allowed' });
        if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return send(req, res, 415, { error: 'Expected JSON' });
        const ip = sec.clientIp(req);
        const gate = ctx.limiter.check(ip);
        if (!gate.allowed) {
          return send(req, res, 429, { error: `Too many failed attempts. Try again in ${gate.retryAfter}s.`, retryAfter: gate.retryAfter }, { 'Retry-After': String(gate.retryAfter) });
        }
        let body;
        try { body = await readJson(req); } catch (e) { return send(req, res, e.status || 400, { error: e.message }); }
        const ok = await verifyPassword(body && body.password, ctx.auth.record);
        if (!ok) {
          ctx.limiter.fail(ip);
          await new Promise((r) => setTimeout(r, 400 + crypto.randomInt(300)));
          log.warn(`failed login from ${ip}`);
          return send(req, res, 401, { error: 'Incorrect password' });
        }
        ctx.limiter.success(ip);
        const { token } = ctx.sessions.create(ip);
        log.info(`login from ${ip}`);
        return send(req, res, 200, { ok: true }, { 'Set-Cookie': sec.sessionCookie(req, token, ctx.sessionMaxAgeSec) });
      }
      if (p === '/api/logout' && req.method === 'POST') {
        if (!sec.originAllowed(req)) return send(req, res, 403, { error: 'Origin not allowed' });
        const token = sec.parseCookies(req.headers.cookie)[sec.COOKIE];
        if (token) ctx.sessions.destroy(token);
        return send(req, res, 200, { ok: true }, { 'Set-Cookie': sec.clearCookie(req) });
      }
      if (p === '/api/me' && req.method === 'GET') {
        const s = authed(req);
        return send(req, res, 200, s ? { authenticated: true, status: statusPayload() } : { authenticated: false });
      }
      if (p === '/api/status' && req.method === 'GET') {
        if (!authed(req)) return send(req, res, 401, { error: 'Not authenticated' });
        return send(req, res, 200, statusPayload());
      }
      return send(req, res, 404, { error: 'Not found' });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(req, res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
    const file = files.get(p === '/' ? '/index.html' : p);
    if (!file) return send(req, res, 404, 'Not found');
    if (req.headers['if-none-match'] === file.etag) {
      res.writeHead(304, { ...sec.securityHeaders(req), ETag: file.etag });
      return res.end();
    }
    res.writeHead(200, {
      ...sec.securityHeaders(req),
      'Content-Type': file.type,
      'Content-Length': file.body.length,
      ETag: file.etag,
      'Cache-Control': p === '/' || p.endsWith('.html') ? 'no-cache' : 'public, max-age=3600',
    });
    return res.end(req.method === 'HEAD' ? undefined : file.body);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      log.error(`request error: ${e.message}`);
      if (!res.headersSent) send(req, res, 500, { error: 'Internal error' });
    });
  });
  server.headersTimeout = 20000;
  server.requestTimeout = 30000;
  server.keepAliveTimeout = 65000;

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024, perMessageDeflate: false });

  function reject(socket, code, msg) {
    try {
      socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${msg.length}\r\n\r\n${msg}`);
    } catch (_) { /* ignore */ }
    socket.destroy();
  }

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/ws') return reject(socket, 404, 'Not Found');
    if (!sec.originAllowed(req)) { log.warn(`rejected WebSocket with bad origin from ${sec.clientIp(req)}`); return reject(socket, 403, 'Forbidden'); }
    const session = authed(req);
    if (!session) { log.warn(`rejected unauthenticated WebSocket from ${sec.clientIp(req)}`); return reject(socket, 401, 'Unauthorized'); }
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, req, session, url));
  });

  function onConnection(ws, req, session, url) {
    const set = sockets.get(session.id) || new Set();
    set.add(ws);
    sockets.set(session.id, set);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    const cols = Number(url.searchParams.get('cols')) || 80;
    const rows = Number(url.searchParams.get('rows')) || 24;
    const want = url.searchParams.get('id');
    let term = want && want !== 'new' ? ctx.terminals.get(want) : null;
    let resumed = !!term;

    const client = {
      sendData(buf) {
        if (ws.readyState !== 1) return;
        ws.send(buf, { binary: true });
        if (ws.bufferedAmount > HIGH_WATER && term && !term.paused) {
          // Flow control: pause the PTY until this slow client drains.
          term.paused = true;
          try { term.proc.pause(); } catch (_) { /* ignore */ }
          const iv = setInterval(() => {
            if (ws.readyState !== 1 || ws.bufferedAmount < HIGH_WATER / 4) {
              clearInterval(iv);
              term.paused = false;
              try { term.proc.resume(); } catch (_) { /* ignore */ }
            }
          }, 50);
        }
      },
      sendControl(obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); },
    };

    if (!term) {
      if (want && want !== 'new') client.sendControl({ t: 'gone', id: want });
      try {
        term = ctx.terminals.create(cols, rows);
      } catch (e) {
        client.sendControl({ t: 'error', message: e.message, code: e.code || 'SPAWN' });
        ws.close(4000 + (e.code === 'LIMIT' ? 29 : 0), 'cannot start terminal');
        return;
      }
      resumed = false;
    }
    client.sendControl({
      t: 'hello', id: term.id, resumed, shell: term.shell, pid: term.proc.pid,
      user: ctx.sys.username, uid: ctx.sys.uid, mode: ctx.sys.isRoot ? 'root' : 'user', host: ctx.sys.hostname,
    });
    term.attach(client);
    if (resumed) term.resize(cols, rows);

    ws.on('message', (data, isBinary) => {
      if (!ctx.sessions.isAlive(session.id)) { ws.close(4401, 'session expired'); return; }
      ctx.sessions.touch(session);
      if (isBinary) { term.write(data.toString('utf8')); return; }
      let msg;
      try { msg = JSON.parse(data.toString('utf8')); } catch (_) { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'i' && typeof msg.d === 'string') term.write(msg.d);
      else if (msg.t === 'r') term.resize(Number(msg.c), Number(msg.r));
      else if (msg.t === 'close') { term.kill(); }
      else if (msg.t === 'p') client.sendControl({ t: 'pong' });
    });
    ws.on('close', () => {
      term.detach(client);
      const s = sockets.get(session.id);
      if (s) { s.delete(ws); if (!s.size) sockets.delete(session.id); }
    });
    ws.on('error', () => { /* handled by close */ });
  }

  // Close live sockets when their login session ends (logout, expiry, password rotation).
  ctx.sessions.onInvalidate((id) => {
    const set = sockets.get(id);
    if (!set) return;
    for (const ws of set) { try { ws.close(4401, 'session ended'); } catch (_) { /* ignore */ } }
    sockets.delete(id);
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch (_) { /* ignore */ }
    }
  }, 25000);
  heartbeat.unref();

  function listen(port, host) {
    return new Promise((resolve, reject) => {
      const onErr = (e) => { server.off('listening', onOk); reject(e); };
      const onOk = () => { server.off('error', onErr); resolve(server.address().port); };
      server.once('error', onErr);
      server.once('listening', onOk);
      server.listen(port, host);
    });
  }

  function close() {
    clearInterval(heartbeat);
    for (const ws of wss.clients) { try { ws.close(1001, 'server shutting down'); } catch (_) { /* ignore */ } }
    return new Promise((r) => { server.close(() => r()); server.closeAllConnections && server.closeAllConnections(); setTimeout(r, 1500).unref(); });
  }

  return { server, listen, close };
}

module.exports = { createApp };
