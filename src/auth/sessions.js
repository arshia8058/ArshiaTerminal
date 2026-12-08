'use strict';
// In-memory login sessions. The cookie holds a random 256-bit token; only its SHA-256 is stored.
const crypto = require('crypto');

class SessionStore {
  constructor({ absoluteMs, idleMs }) {
    this.absoluteMs = absoluteMs;
    this.idleMs = idleMs;
    this.map = new Map(); // sha256(token) -> { id, created, lastSeen, ip }
    this.listeners = new Set();
    this.timer = setInterval(() => this.sweep(), 60 * 1000);
    this.timer.unref();
  }

  static digest(token) { return crypto.createHash('sha256').update(String(token)).digest('hex'); }

  create(ip) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const rec = { id: crypto.randomBytes(8).toString('hex'), created: now, lastSeen: now, ip };
    this.map.set(SessionStore.digest(token), rec);
    return { token, rec };
  }

  validate(token) {
    if (!token || typeof token !== 'string' || token.length > 200) return null;
    const key = SessionStore.digest(token);
    const rec = this.map.get(key);
    if (!rec) return null;
    const now = Date.now();
    if (now - rec.created > this.absoluteMs || now - rec.lastSeen > this.idleMs) {
      this.map.delete(key);
      this._emit(rec.id);
      return null;
    }
    rec.lastSeen = now;
    return rec;
  }

  touch(rec) { rec.lastSeen = Date.now(); }

  destroy(token) {
    const key = SessionStore.digest(token);
    const rec = this.map.get(key);
    if (rec) { this.map.delete(key); this._emit(rec.id); }
  }

  destroyAll() {
    const ids = [...this.map.values()].map((r) => r.id);
    this.map.clear();
    ids.forEach((id) => this._emit(id));
  }

  sweep() {
    const now = Date.now();
    for (const [k, rec] of this.map) {
      if (now - rec.created > this.absoluteMs || now - rec.lastSeen > this.idleMs) {
        this.map.delete(k);
        this._emit(rec.id);
      }
    }
  }

  // Listeners are told when a session ends so live WebSockets can be closed.
  onInvalidate(fn) { this.listeners.add(fn); }
  _emit(id) { for (const fn of this.listeners) { try { fn(id); } catch (_) { /* ignore */ } } }
  isAlive(id) { for (const r of this.map.values()) if (r.id === id) return true; return false; }
  get size() { return this.map.size; }
}

module.exports = { SessionStore };
