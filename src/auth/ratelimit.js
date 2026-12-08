'use strict';
// Login brute-force protection: per-IP failure counting with exponential lockout,
// plus a global ceiling (protects against distributed guessing via many IPs).
class LoginLimiter {
  constructor() {
    this.perIp = new Map(); // ip -> { fails, lockedUntil, last }
    this.globalFails = [];
    this.GLOBAL_WINDOW = 15 * 60 * 1000;
    this.GLOBAL_MAX = 50;
    this.FREE_ATTEMPTS = 5;
    const t = setInterval(() => this.sweep(), 5 * 60 * 1000);
    t.unref();
  }

  check(ip) {
    const now = Date.now();
    this.globalFails = this.globalFails.filter((t) => now - t < this.GLOBAL_WINDOW);
    if (this.globalFails.length >= this.GLOBAL_MAX) {
      return { allowed: false, retryAfter: Math.ceil((this.globalFails[0] + this.GLOBAL_WINDOW - now) / 1000), scope: 'global' };
    }
    const e = this.perIp.get(ip);
    if (e && e.lockedUntil > now) return { allowed: false, retryAfter: Math.ceil((e.lockedUntil - now) / 1000), scope: 'ip' };
    return { allowed: true };
  }

  fail(ip) {
    const now = Date.now();
    this.globalFails.push(now);
    const e = this.perIp.get(ip) || { fails: 0, lockedUntil: 0, last: now };
    e.fails += 1;
    e.last = now;
    if (e.fails >= this.FREE_ATTEMPTS) {
      // 30s, 60s, 120s ... capped at 1 hour
      const exp = Math.min(e.fails - this.FREE_ATTEMPTS, 7);
      e.lockedUntil = now + Math.min(30000 * 2 ** exp, 3600000);
    }
    this.perIp.set(ip, e);
  }

  success(ip) { this.perIp.delete(ip); }

  sweep() {
    const now = Date.now();
    for (const [ip, e] of this.perIp) if (e.lockedUntil < now && now - e.last > 3600000) this.perIp.delete(ip);
  }
}

module.exports = { LoginLimiter };
