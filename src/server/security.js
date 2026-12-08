'use strict';
// Request helpers: client IP, HTTPS detection, Origin validation, cookies, headers.

function isLoopback(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

// Proxy headers are trusted ONLY when the TCP peer is loopback (i.e. the local cloudflared).
function fromLocalProxy(req) {
  return isLoopback(req.socket.remoteAddress) && !!(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']);
}

function clientIp(req) {
  if (fromLocalProxy(req)) {
    const ip = req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for']).split(',')[0];
    return String(ip).trim().slice(0, 64);
  }
  return req.socket.remoteAddress || 'unknown';
}

function isHttps(req) {
  return fromLocalProxy(req) && String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
}

// The browser's Origin must match the host it is talking to (blocks cross-site requests and
// cross-site WebSocket hijacking). Requests without Origin are rejected for state-changing calls.
function originAllowed(req) {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin || !host) return false;
  let u;
  try { u = new URL(origin); } catch (_) { return false; }
  if (u.host.toLowerCase() !== String(host).toLowerCase()) return false;
  if (isHttps(req) && u.protocol !== 'https:') return false;
  return u.protocol === 'https:' || u.protocol === 'http:';
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k && !(k in out)) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const COOKIE = 'at_session';

function sessionCookie(req, token, maxAgeSec) {
  const parts = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSec}`];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

function clearCookie(req) {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${isHttps(req) ? '; Secure' : ''}`;
}

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // xterm.js injects <style> elements for its theme
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function securityHeaders(req) {
  const h = {
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'X-Robots-Tag': 'noindex, nofollow',
  };
  if (isHttps(req)) h['Strict-Transport-Security'] = 'max-age=31536000';
  return h;
}

module.exports = { isLoopback, clientIp, isHttps, originAllowed, parseCookies, COOKIE, sessionCookie, clearCookie, securityHeaders };
