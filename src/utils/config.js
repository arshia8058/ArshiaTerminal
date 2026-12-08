'use strict';
// Command-line + environment configuration.
const { NAME, VERSION } = require('../version');

const HELP = `${NAME} v${VERSION}
A genuine Linux terminal in your browser, published through a Cloudflare Quick Tunnel.

Usage: sh start.sh [options]   (or: node index.js [options])

Options:
  --port <n>              Local port for the web server (default 7681, falls back to a free port)
  --host <addr>           Bind address (default 127.0.0.1 - only reachable through the tunnel)
  --no-tunnel             Do not start Cloudflare Quick Tunnel (local/LAN use only)
  --tunnel-protocol <p>   cloudflared protocol: http2 | quic | auto (default http2 = TCP 443,
                          works where UDP/QUIC is blocked)
  --shell <path>          Shell to run (default: bash, falling back to sh)
  --max-sessions <n>      Maximum concurrent terminal sessions (default 4)
  --session-hours <n>     Login session lifetime in hours (default 12)
  --data-dir <dir>        Where cloudflared and runtime files are stored
  --diagnose              Run environment diagnostics and exit
  --selftest              Spawn a real PTY, verify it works, and exit (0 = OK)
  --debug                 Verbose logging
  -v, --version           Print version
  -h, --help              Show this help

Environment variables:
  ARSHIA_PASSWORD         Use this password instead of a random one (min 12 characters)
  ARSHIA_PORT, ARSHIA_HOST, ARSHIA_SHELL, ARSHIA_DATA_DIR, ARSHIA_NO_TUNNEL=1,
  ARSHIA_TUNNEL_PROTOCOL, ARSHIA_MAX_SESSIONS, ARSHIA_CLOUDFLARED (path to cloudflared)
`;

function parse(argv, env) {
  const cfg = {
    port: env.ARSHIA_PORT ? Number(env.ARSHIA_PORT) : 7681,
    portExplicit: !!env.ARSHIA_PORT,
    host: env.ARSHIA_HOST || '127.0.0.1',
    tunnel: !(env.ARSHIA_NO_TUNNEL === '1' || env.ARSHIA_NO_TUNNEL === 'true'),
    tunnelProtocol: env.ARSHIA_TUNNEL_PROTOCOL || 'http2',
    shell: env.ARSHIA_SHELL || null,
    maxSessions: env.ARSHIA_MAX_SESSIONS ? Number(env.ARSHIA_MAX_SESSIONS) : 4,
    sessionHours: 12,
    dataDir: env.ARSHIA_DATA_DIR || null,
    cloudflared: env.ARSHIA_CLOUDFLARED || null,
    mode: 'run',
    debug: !!env.ARSHIA_DEBUG,
  };
  const args = argv.slice();
  const need = (flag) => {
    const v = args.shift();
    if (v === undefined || v.startsWith('--')) throw new Error(`Option ${flag} needs a value`);
    return v;
  };
  while (args.length) {
    const a = args.shift();
    switch (a) {
      case '--port': cfg.port = Number(need(a)); cfg.portExplicit = true; break;
      case '--host': cfg.host = need(a); break;
      case '--no-tunnel': cfg.tunnel = false; break;
      case '--tunnel-protocol': cfg.tunnelProtocol = need(a); break;
      case '--shell': cfg.shell = need(a); break;
      case '--max-sessions': cfg.maxSessions = Number(need(a)); break;
      case '--session-hours': cfg.sessionHours = Number(need(a)); break;
      case '--data-dir': cfg.dataDir = need(a); break;
      case '--diagnose': cfg.mode = 'diagnose'; break;
      case '--selftest': cfg.mode = 'selftest'; break;
      case '--debug': cfg.debug = true; break;
      case '-v': case '--version': cfg.mode = 'version'; break;
      case '-h': case '--help': cfg.mode = 'help'; break;
      default: throw new Error(`Unknown option: ${a} (see --help)`);
    }
  }
  if (!Number.isInteger(cfg.port) || cfg.port < 0 || cfg.port > 65535) throw new Error('Invalid --port');
  if (!Number.isInteger(cfg.maxSessions) || cfg.maxSessions < 1 || cfg.maxSessions > 32) throw new Error('--max-sessions must be 1..32');
  if (!(cfg.sessionHours > 0 && cfg.sessionHours <= 720)) throw new Error('--session-hours must be between 0 and 720');
  if (!['auto', 'http2', 'quic'].includes(cfg.tunnelProtocol)) throw new Error('--tunnel-protocol must be auto, http2 or quic');
  return cfg;
}

module.exports = { parse, HELP };
