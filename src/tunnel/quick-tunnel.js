'use strict';
// Runs and supervises a Cloudflare Quick Tunnel (cloudflared tunnel --url ...).
// Status only becomes "online" after the public URL has been verified end-to-end:
// an HTTPS request to https://<random>.trycloudflare.com/<probe-path> must reach THIS process.
const { spawn } = require('child_process');
const EventEmitter = require('events');
const { getText, fallbackLookup } = require('../utils/net');
const log = require('../utils/log');

const URL_RE = /https:\/\/([a-z0-9-]+\.trycloudflare\.com)/i;

class QuickTunnel extends EventEmitter {
  constructor({ bin, port, protocol, probePath, probeToken, cwd }) {
    super();
    this.bin = bin;
    this.port = port;
    this.protocol = protocol;
    this.probePath = probePath;
    this.probeToken = probeToken;
    this.cwd = cwd;
    this.proc = null;
    this.status = 'stopped'; // stopped | starting | verifying | online | offline | failed
    this.url = null;
    this.lastError = null;
    this.restarts = 0;
    this.failuresInRow = 0;
    this.stopping = false;
    this.recentLog = [];
    this.healthTimer = null;
    this.restartTimer = null;
  }

  _setStatus(s, detail) {
    if (this.status === s) return;
    this.status = s;
    this.emit('status', s, detail);
  }

  start() {
    if (this.stopping) return;
    clearTimeout(this.restartTimer);
    this.url = null;
    this._setStatus('starting');
    // After two failed attempts with automatic protocol selection, force HTTP/2 over TCP 443,
    // which works on hosts that block outbound UDP (QUIC).
    const proto = this.protocol === 'auto' && this.failuresInRow >= 2 ? 'http2' : this.protocol;
    const args = ['tunnel', '--no-autoupdate', '--protocol', proto, '--url', `http://127.0.0.1:${this.port}`];
    log.info(`Starting cloudflared (protocol ${proto})...`);
    log.debug(`spawning ${this.bin} ${args.join(' ')}`);
    let proc;
    try {
      proc = spawn(this.bin, args, { cwd: this.cwd, stdio: ['ignore', 'pipe', 'pipe'], env: this._env() });
    } catch (e) {
      return this._failed(`could not start cloudflared: ${e.message}`);
    }
    this.proc = proc;
    let buf = '';
    const onChunk = (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) this._onLine(line);
      }
    };
    proc.stdout.on('data', onChunk);
    proc.stderr.on('data', onChunk);
    proc.on('error', (e) => this._failed(`cloudflared error: ${e.message}`));
    proc.on('exit', (code, sig) => {
      if (this.proc !== proc) return;
      this.proc = null;
      clearInterval(this.healthTimer);
      if (this.stopping) return;
      this._failed(`cloudflared exited unexpectedly (code ${code}${sig ? `, signal ${sig}` : ''})`);
    });
    this.urlTimeout = setTimeout(() => {
      if (!this.url && this.proc === proc) {
        this.lastError = 'no trycloudflare.com URL within 60s';
        log.warn(`Tunnel: ${this.lastError}; restarting cloudflared`);
        this._kill(proc);
      }
    }, 60000);
  }

  _env() {
    const env = { ...process.env };
    delete env.ARSHIA_PASSWORD;
    return env;
  }

  _onLine(line) {
    this.recentLog.push(line);
    if (this.recentLog.length > 30) this.recentLog.shift();
    log.debug(`cloudflared: ${line}`);
    if (/429 Too Many Requests|rate.?limit/i.test(line)) this.lastError = 'Cloudflare rate-limited Quick Tunnel creation (HTTP 429)';
    if (/failed to request quick Tunnel|failed to unmarshal quick Tunnel|error="?Unauthorized/i.test(line)) this.lastError = line.replace(/^\S+\s+\S+\s+/, '').slice(0, 300);
    if (!this.url) {
      const m = line.match(URL_RE);
      if (m && !/api\.trycloudflare\.com/i.test(m[1])) {
        clearTimeout(this.urlTimeout);
        this.url = `https://${m[1]}`;
        log.info(`Tunnel URL assigned: ${this.url} (verifying connectivity...)`);
        this._verify();
      }
    }
  }

  async probe(timeout = 8000) {
    const res = await getText(`${this.url}/${this.probePath}`, { timeout, lookup: fallbackLookup, headers: { 'Cache-Control': 'no-cache' } });
    return res.status === 200 && res.body.trim() === this.probeToken;
  }

  async _verify() {
    this._setStatus('verifying');
    const url = this.url;
    const deadline = Date.now() + 120000;
    let last = '';
    while (Date.now() < deadline && this.url === url && this.proc && !this.stopping) {
      try {
        if (await this.probe()) {
          this.failuresInRow = 0;
          this.lastError = null;
          this._setStatus('online');
          this.emit('online', url);
          this._startHealth();
          return;
        }
        last = 'probe answered but did not reach this instance';
      } catch (e) {
        last = e.code || e.message;
      }
      await new Promise((r) => setTimeout(r, 2500));
    }
    if (this.url === url && this.proc && !this.stopping) {
      this.lastError = `public URL did not become reachable within 120s (${last})`;
      log.warn(`Tunnel: ${this.lastError}; restarting cloudflared`);
      this._kill(this.proc);
    }
  }

  _startHealth() {
    clearInterval(this.healthTimer);
    let fails = 0;
    this.healthTimer = setInterval(async () => {
      if (!this.proc || this.stopping) return;
      let ok = false;
      try { ok = await this.probe(10000); } catch (_) { ok = false; }
      if (ok) {
        if (fails && this.status !== 'online') { this._setStatus('online'); log.ok('Tunnel connectivity restored'); }
        fails = 0;
        return;
      }
      fails += 1;
      if (fails === 1) log.warn('Tunnel health check failed; will retry');
      if (fails >= 2) this._setStatus('offline');
      if (fails >= 3) {
        this.lastError = 'public URL stopped responding (3 failed health checks)';
        log.warn(`Tunnel: ${this.lastError}; restarting cloudflared`);
        this._kill(this.proc);
      }
    }, 60000);
    this.healthTimer.unref();
  }

  _failed(msg) {
    clearTimeout(this.urlTimeout);
    clearInterval(this.healthTimer);
    if (this.stopping) return;
    this.lastError = this.lastError && this.lastError !== msg ? `${msg}; ${this.lastError}` : msg;
    this.failuresInRow += 1;
    this.restarts += 1;
    this.url = null;
    const rateLimited = /429|rate-limit/i.test(this.lastError);
    const delay = Math.min((rateLimited ? 60000 : 5000) * 2 ** Math.min(this.failuresInRow - 1, 6), 10 * 60000);
    this._setStatus(this.failuresInRow >= 8 ? 'failed' : 'offline', this.lastError);
    log.warn(`Tunnel offline: ${this.lastError}. Retrying in ${Math.round(delay / 1000)}s (attempt ${this.failuresInRow + 1})`);
    this.emit('down', this.lastError);
    this.lastError = null;
    this.restartTimer = setTimeout(() => this.start(), delay);
  }

  _kill(proc) {
    if (!proc) return;
    try { proc.kill('SIGTERM'); } catch (_) { /* ignore */ }
    const t = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (_) { /* ignore */ } }, 3000);
    t.unref();
  }

  restartNow() {
    this.failuresInRow = 0;
    if (this.proc) this._kill(this.proc); else this.start();
  }

  stop() {
    this.stopping = true;
    clearTimeout(this.restartTimer);
    clearTimeout(this.urlTimeout);
    clearInterval(this.healthTimer);
    const p = this.proc;
    this.proc = null;
    this._setStatus('stopped');
    if (!p) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) { /* ignore */ } resolve(); }, 3000);
      p.once('exit', () => { clearTimeout(t); resolve(); });
      try { p.kill('SIGTERM'); } catch (_) { clearTimeout(t); resolve(); }
    });
  }

  info() {
    return { status: this.status, url: this.status === 'online' ? this.url : null, restarts: this.restarts, lastError: this.lastError };
  }
}

module.exports = { QuickTunnel };
