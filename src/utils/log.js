'use strict';
// Minimal console logger. Never pass secrets (passwords, tokens, cookies) to it.
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const green = c('32'), red = c('31'), yellow = c('33'), dim = c('2'), bold = c('1'), cyan = c('36');
let debugEnabled = !!process.env.ARSHIA_DEBUG;

function ts() { return new Date().toISOString().replace('T', ' ').slice(0, 19); }
module.exports = {
  green, red, yellow, dim, bold, cyan,
  setDebug(v) { debugEnabled = !!v; },
  step(msg) { console.log(msg); },
  info(msg) { console.log(`${dim(ts())} ${msg}`); },
  ok(msg) { console.log(`${dim(ts())} ${green('OK')}   ${msg}`); },
  warn(msg) { console.warn(`${dim(ts())} ${yellow('WARN')} ${msg}`); },
  error(msg) { console.error(`${dim(ts())} ${red('ERR')}  ${msg}`); },
  debug(msg) { if (debugEnabled) console.log(`${dim(ts())} ${dim('DBG  ' + msg)}`); },
};
