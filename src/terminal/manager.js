'use strict';
// Terminal session manager: genuine PTYs via node-pty, scrollback for reconnects,
// orphan cleanup, and process-tree termination.
const crypto = require('crypto');
const fs = require('fs');
const { loadPty } = require('./native');
const log = require('../utils/log');

const SCROLLBACK_BYTES = 256 * 1024;      // replayed to a client that reconnects
const ORPHAN_TIMEOUT_MS = 30 * 60 * 1000; // a PTY with no client is killed after 30 minutes
const SECRET_ENV = ['ARSHIA_PASSWORD'];

function cleanEnv(sys) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (SECRET_ENV.includes(k)) continue;
    if (k.startsWith('NODE_SEA') || k === 'NODE_OPTIONS') continue;
    env[k] = v;
  }
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.ARSHIATERMINAL = '1';
  if (!env.HOME) env.HOME = sys.isRoot ? '/root' : process.cwd();
  if (!env.USER) env.USER = sys.username;
  if (!env.LOGNAME) env.LOGNAME = sys.username;
  if (!env.LANG) env.LANG = 'C.UTF-8';
  if (!env.PATH) env.PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
  return env;
}

class TerminalSession {
  constructor(id, proc, shell, mgr) {
    this.id = id;
    this.proc = proc;
    this.shell = shell;
    this.mgr = mgr;
    this.createdAt = Date.now();
    this.chunks = [];
    this.bytes = 0;
    this.clients = new Set();
    this.exited = false;
    this.exitCode = null;
    this.cols = 80;
    this.rows = 24;
    this.orphanTimer = null;
    this.title = shell.split('/').pop();
    proc.onData((data) => this._onData(data));
    proc.onExit(({ exitCode, signal }) => this._onExit(exitCode, signal));
    this._armOrphanTimer();
  }

  _onData(data) {
    const buf = Buffer.from(data, 'utf8');
    this.chunks.push(buf);
    this.bytes += buf.length;
    while (this.bytes > SCROLLBACK_BYTES && this.chunks.length > 1) this.bytes -= this.chunks.shift().length;
    for (const c of this.clients) c.sendData(buf);
  }

  _onExit(exitCode, signal) {
    this.exited = true;
    this.exitCode = exitCode;
    log.info(`terminal ${this.id.slice(0, 8)} exited (code ${exitCode}${signal ? `, signal ${signal}` : ''})`);
    for (const c of this.clients) c.sendControl({ t: 'exit', id: this.id, code: exitCode, signal: signal || 0 });
    this.mgr._remove(this.id);
  }

  _armOrphanTimer() {
    clearTimeout(this.orphanTimer);
    if (this.clients.size === 0 && !this.exited) {
      this.orphanTimer = setTimeout(() => {
        log.info(`terminal ${this.id.slice(0, 8)} had no client for ${ORPHAN_TIMEOUT_MS / 60000} min; closing`);
        this.kill();
      }, ORPHAN_TIMEOUT_MS);
      this.orphanTimer.unref();
    }
  }

  attach(client) {
    this.clients.add(client);
    clearTimeout(this.orphanTimer);
    if (this.bytes) client.sendData(Buffer.concat(this.chunks));
  }

  detach(client) {
    this.clients.delete(client);
    this._armOrphanTimer();
  }

  write(data) { if (!this.exited) this.proc.write(data); }

  resize(cols, rows) {
    cols = Math.max(2, Math.min(1000, cols | 0));
    rows = Math.max(1, Math.min(500, rows | 0));
    if (this.exited || (cols === this.cols && rows === this.rows)) return;
    this.cols = cols; this.rows = rows;
    try { this.proc.resize(cols, rows); } catch (e) { log.debug(`resize failed: ${e.message}`); }
  }

  kill() {
    if (this.exited) return;
    const pid = this.proc.pid;
    // Kill the whole process group led by the shell, then the shell itself.
    try { process.kill(-pid, 'SIGHUP'); } catch (_) { /* group may not exist */ }
    try { this.proc.kill('SIGHUP'); } catch (_) { /* ignore */ }
    setTimeout(() => {
      if (!this.exited) {
        try { process.kill(-pid, 'SIGKILL'); } catch (_) { /* ignore */ }
        try { this.proc.kill('SIGKILL'); } catch (_) { /* ignore */ }
      }
    }, 2000).unref();
  }

  info() {
    return { id: this.id, title: this.title, pid: this.proc.pid, createdAt: this.createdAt, clients: this.clients.size, cols: this.cols, rows: this.rows };
  }
}

class TerminalManager {
  constructor(sys, opts) {
    this.sys = sys;
    this.max = opts.maxSessions;
    this.shells = sys.shells;
    this.sessions = new Map();
    this.pty = null;
  }

  init() {
    if (!this.shells.length) throw new Error('No usable shell found (looked for bash, sh, dash, ash, busybox)');
    this.pty = loadPty();
  }

  get shell() { return this.shells[0].path; }

  create(cols = 80, rows = 24) {
    if (this.sessions.size >= this.max) {
      const err = new Error(`Session limit reached (${this.max}). Close a terminal first.`);
      err.code = 'LIMIT';
      throw err;
    }
    const env = cleanEnv(this.sys);
    let cwd = env.HOME;
    try { if (!fs.statSync(cwd).isDirectory()) cwd = process.cwd(); } catch (_) { cwd = process.cwd(); }
    let lastErr;
    // Try the preferred shell, then fall back through the list (bash -> sh ...).
    for (const sh of this.shells) {
      const args = /bash$/.test(sh.path) ? ['-l'] : [];
      try {
        const proc = this.pty.spawn(sh.path, args, { name: 'xterm-256color', cols, rows, cwd, env });
        const id = crypto.randomBytes(16).toString('hex');
        const s = new TerminalSession(id, proc, sh.path, this);
        s.cols = cols; s.rows = rows;
        this.sessions.set(id, s);
        log.info(`terminal ${id.slice(0, 8)} started: ${sh.path} (pid ${proc.pid})`);
        return s;
      } catch (e) {
        lastErr = e;
        log.warn(`could not start ${sh.path}: ${e.message}`);
      }
    }
    throw lastErr || new Error('Failed to start any shell');
  }

  get(id) { return this.sessions.get(id); }
  list() { return [...this.sessions.values()].map((s) => s.info()); }
  _remove(id) { const s = this.sessions.get(id); if (s) { clearTimeout(s.orphanTimer); this.sessions.delete(id); } }
  killAll() { for (const s of this.sessions.values()) s.kill(); }
}

module.exports = { TerminalManager, cleanEnv };
