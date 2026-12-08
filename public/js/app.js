/* ArshiaTerminal web client: login, xterm.js terminals over WebSocket, status panel. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var THEME = {
    background: '#0a0b0d', foreground: '#d7dce2', cursor: '#2bff88', cursorAccent: '#0a0b0d',
    selectionBackground: 'rgba(43,255,136,0.25)',
    black: '#1b1e23', red: '#ff5c6c', green: '#2bff88', yellow: '#ffc857', blue: '#5ab0ff', magenta: '#d38cff', cyan: '#4fe3e0', white: '#d7dce2',
    brightBlack: '#5c6370', brightRed: '#ff8591', brightGreen: '#7dffb6', brightYellow: '#ffdb8a', brightBlue: '#8cc8ff', brightMagenta: '#e3b0ff', brightCyan: '#8af0ee', brightWhite: '#ffffff'
  };
  var STORE = 'arshiaterminal.tabs';
  var tabs = [];
  var active = null;
  var info = null;
  var statusTimer = null;
  var mods = { ctrl: false, alt: false };
  var enc = new TextEncoder();

  function api(path, opts) {
    opts = opts || {};
    return fetch(path, {
      method: opts.method || 'GET',
      credentials: 'same-origin',
      headers: opts.body ? { 'Content-Type': 'application/json' } : {},
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._status = r.status; return j; }); });
  }

  /* ---------- login ---------- */
  function showLogin(msg) {
    tabs.forEach(function (t) { t.dispose(true); });
    tabs = []; active = null;
    $('app').hidden = true; $('login').hidden = false;
    var err = $('login-error');
    if (msg) { err.textContent = msg; err.hidden = false; } else err.hidden = true;
    setTimeout(function () { $('password').focus(); }, 0);
  }

  $('pw-toggle').addEventListener('click', function () {
    var i = $('password'), show = i.type === 'password';
    i.type = show ? 'text' : 'password';
    this.textContent = show ? 'Hide' : 'Show';
    this.setAttribute('aria-pressed', String(show));
    this.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });

  $('login-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = $('login-btn'), err = $('login-error');
    btn.disabled = true; err.hidden = true;
    api('/api/login', { method: 'POST', body: { password: $('password').value } }).then(function (r) {
      btn.disabled = false;
      if (r._status === 200) { $('password').value = ''; start(); return; }
      err.textContent = r.error || ('Login failed (HTTP ' + r._status + ')');
      err.hidden = false;
    }).catch(function () { btn.disabled = false; err.textContent = 'Cannot reach the server.'; err.hidden = false; });
  });

  /* ---------- terminal tabs ---------- */
  function saveTabs() {
    try { localStorage.setItem(STORE, JSON.stringify(tabs.map(function (t) { return t.id; }).filter(Boolean))); } catch (e) { /* private mode */ }
  }

  function Tab(id) {
    var self = this;
    this.id = id || null;
    this.el = document.createElement('div');
    this.el.className = 'term';
    $('terms').appendChild(this.el);
    this.btn = document.createElement('button');
    this.btn.className = 'tab';
    this.btn.textContent = 'shell';
    this.btn.addEventListener('click', function () { activate(self); });
    $('tabs').appendChild(this.btn);
    this.term = new window.Terminal({
      cursorBlink: true, fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--mono'),
      fontSize: window.innerWidth < 560 ? 13 : 14, lineHeight: 1.15, scrollback: 5000, theme: THEME,
      allowProposedApi: false, macOptionIsMeta: true, rightClickSelectsWord: true
    });
    this.fit = new window.FitAddon.FitAddon();
    this.term.loadAddon(this.fit);
    this.term.loadAddon(new window.WebLinksAddon.WebLinksAddon(function (ev, uri) { window.open(uri, '_blank', 'noopener,noreferrer'); }));
    this.term.open(this.el);
    this.term.onData(function (d) { self.input(d); });
    this.term.onBinary(function (d) { self.send(JSON.stringify({ t: 'i', d: d })); });
    this.term.onResize(function (s) { self.send(JSON.stringify({ t: 'r', c: s.cols, r: s.rows })); });
    this.term.onTitleChange(function (t) { if (t) self.btn.textContent = t.length > 24 ? t.slice(0, 23) + '…' : t; });
    this.retry = 0; this.closedByUser = false; this.exited = false; this.ws = null; this.state = 'connecting';
  }

  Tab.prototype.input = function (d) {
    if (this.exited) { if (d === '\r') this.restart(); return; }
    if (mods.ctrl && d.length === 1) {
      var c = d.toUpperCase().charCodeAt(0);
      if (c >= 64 && c <= 95) d = String.fromCharCode(c - 64);
      setMod('ctrl', false);
    }
    if (mods.alt && d.length >= 1) { d = '\x1b' + d; setMod('alt', false); }
    this.send(JSON.stringify({ t: 'i', d: d }));
  };

  Tab.prototype.send = function (s) { if (this.ws && this.ws.readyState === 1) this.ws.send(s); };

  Tab.prototype.connect = function () {
    var self = this;
    try { this.fit.fit(); } catch (e) { /* hidden */ }
    var q = 'id=' + encodeURIComponent(this.id || 'new') + '&cols=' + this.term.cols + '&rows=' + this.term.rows;
    var ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?' + q);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.setState('connecting');
    var opened = false;
    ws.onopen = function () { opened = true; self.retry = 0; self.setState('online'); };
    ws.onmessage = function (ev) {
      if (typeof ev.data !== 'string') { self.term.write(new Uint8Array(ev.data)); return; }
      var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.t === 'hello') {
        if (!m.resumed) self.term.reset();
        self.id = m.id; saveTabs(); self.exited = false; self.btn.classList.remove('dead');
        setWho(m.user, m.mode);
        self.term.focus();
      } else if (m.t === 'gone') {
        self.term.write('\r\n\x1b[33m[previous session has ended; starting a new shell]\x1b[0m\r\n');
      } else if (m.t === 'exit') {
        self.exited = true; self.btn.classList.add('dead');
        self.term.write('\r\n\x1b[90m[process exited with code ' + m.code + '] press Enter for a new shell\x1b[0m\r\n');
        self.id = null; saveTabs();
      } else if (m.t === 'error') {
        self.term.write('\r\n\x1b[31m[' + m.message + ']\x1b[0m\r\n');
        if (m.code === 'LIMIT') { self.closedByUser = true; }
      }
    };
    ws.onclose = function (ev) {
      if (self.ws !== ws) return;
      self.ws = null;
      if (ev.code === 4401 || !opened) {
        // Session ended, or the upgrade was refused: ask the server whether we are still logged in.
        api('/api/me').then(function (r) {
          if (!r.authenticated) showLogin(ev.code === 4401 ? 'Your session ended. Please log in again.' : null);
          else if (!self.closedByUser) self.schedule();
        }).catch(function () { self.schedule(); });
        return;
      }
      if (self.closedByUser || self.exited) { self.setState(self.exited ? 'online' : 'offline'); return; }
      self.schedule();
    };
  };

  Tab.prototype.schedule = function () {
    var self = this;
    this.setState('offline');
    var delay = Math.min(1000 * Math.pow(2, this.retry++), 10000);
    clearTimeout(this.timer);
    this.timer = setTimeout(function () { self.connect(); }, delay);
  };

  Tab.prototype.reconnect = function () {
    clearTimeout(this.timer);
    this.retry = 0; this.closedByUser = false;
    var ws = this.ws; this.ws = null;
    if (ws) try { ws.close(); } catch (e) { /* ignore */ }
    this.connect();
  };

  Tab.prototype.restart = function () { this.id = null; this.exited = false; this.term.reset(); this.reconnect(); };

  Tab.prototype.setState = function (s) { this.state = s; if (this === active) setConn(s); };

  Tab.prototype.dispose = function (keepServer) {
    clearTimeout(this.timer);
    this.closedByUser = true;
    if (this.ws) { if (!keepServer) this.send(JSON.stringify({ t: 'close' })); try { this.ws.close(); } catch (e) { /* ignore */ } }
    this.term.dispose(); this.el.remove(); this.btn.remove();
  };

  function activate(t) {
    active = t;
    tabs.forEach(function (x) { x.el.hidden = x !== t; x.btn.classList.toggle('active', x === t); });
    setConn(t.state);
    requestAnimationFrame(function () { try { t.fit.fit(); } catch (e) { /* ignore */ } t.term.focus(); });
  }

  function addTab(id) {
    var t = new Tab(id);
    tabs.push(t);
    activate(t);
    t.connect();
    return t;
  }

  function closeTab(t) {
    var i = tabs.indexOf(t);
    t.dispose(false);
    tabs.splice(i, 1);
    saveTabs();
    if (!tabs.length) addTab(null); else activate(tabs[Math.max(0, i - 1)]);
  }

  /* ---------- header, status, menu ---------- */
  function setConn(s) {
    var el = $('conn');
    el.className = 'conn' + (s === 'online' ? ' on' : s === 'offline' ? ' off' : '');
    el.querySelector('b').textContent = s === 'online' ? 'Online' : s === 'offline' ? 'Reconnecting' : 'Connecting';
  }

  function setWho(user, mode) {
    var w = $('who');
    w.textContent = (mode === 'root' ? 'ROOT' : 'USER') + ' · ' + user;
    w.classList.toggle('root', mode === 'root');
    w.title = mode === 'root' ? 'Root mode: full control of the server' : 'User mode: unprivileged shell';
  }

  function renderStatus(s) {
    info = s;
    setWho(s.user, s.mode);
    var rows = [
      ['Distribution', s.distro], ['Kernel', s.kernel], ['Architecture', s.arch + ' (' + s.libc + ')'], ['Hostname', s.hostname],
      ['Current user', s.user + ' (UID ' + s.uid + ')'], ['Privilege', s.mode === 'root' ? 'ROOT MODE' : 'User mode', s.mode === 'root' ? 'bad' : 'ok'],
      ['Shell', s.shell], ['Terminal', 'ONLINE · ' + s.terminal.sessions.length + '/' + s.terminal.max + ' sessions', 'ok'],
      ['Tunnel', String(s.tunnel.status).toUpperCase(), s.tunnel.status === 'online' ? 'ok' : s.tunnel.status === 'disabled' ? 'mid' : 'bad'],
      ['Version', 'ArshiaTerminal v' + s.version]
    ];
    if (s.tunnel.url) rows.splice(9, 0, ['Public URL', s.tunnel.url]);
    var dl = $('status-list');
    dl.textContent = '';
    rows.forEach(function (r) {
      var dt = document.createElement('dt'); dt.textContent = r[0];
      var dd = document.createElement('dd'); dd.textContent = r[1]; if (r[2]) dd.className = r[2];
      dl.appendChild(dt); dl.appendChild(dd);
    });
    $('root-warn').hidden = s.mode !== 'root';
  }

  function refreshStatus() {
    return api('/api/status').then(function (r) {
      if (r._status === 401) { showLogin('Your session ended. Please log in again.'); return; }
      if (r._status === 200) renderStatus(r);
    }).catch(function () { /* offline */ });
  }

  function toggleStatus(show) {
    var p = $('status');
    p.hidden = show === undefined ? !p.hidden : !show;
    clearInterval(statusTimer);
    if (!p.hidden) { refreshStatus(); statusTimer = setInterval(refreshStatus, 10000); }
  }

  function toggleMenu(show) {
    var m = $('menu');
    m.hidden = show === undefined ? !m.hidden : !show;
    $('menu-btn').setAttribute('aria-expanded', String(!m.hidden));
  }

  $('menu-btn').addEventListener('click', function (e) { e.stopPropagation(); toggleStatus(false); toggleMenu(); });
  $('status-close').addEventListener('click', function () { toggleStatus(false); });
  document.addEventListener('click', function (e) { if (!$('menu').contains(e.target)) toggleMenu(false); });
  $('new-tab').addEventListener('click', function () { addTab(null); });
  $('menu').addEventListener('click', function (e) {
    var act = e.target.getAttribute('data-act');
    if (!act) return;
    toggleMenu(false);
    if (act === 'status') toggleStatus(true);
    else if (act === 'clear' && active) { active.term.clear(); active.term.focus(); }
    else if (act === 'reconnect' && active) active.reconnect();
    else if (act === 'keys') { $('keys').hidden = !$('keys').hidden; fitActive(); }
    else if (act === 'close' && active) closeTab(active);
    else if (act === 'logout') {
      api('/api/logout', { method: 'POST', body: {} }).then(function () { try { localStorage.removeItem(STORE); } catch (e) { /* ignore */ } showLogin(); });
    }
  });

  /* ---------- mobile extra keys ---------- */
  var SEQ = { esc: '\x1b', tab: '\t', up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D', ctrlc: '\x03' };
  function setMod(k, v) {
    mods[k] = v;
    var b = document.querySelector('.keys [data-k="' + k + '"]');
    if (b) b.classList.toggle('on', v);
  }
  $('keys').addEventListener('mousedown', function (e) { e.preventDefault(); });
  $('keys').addEventListener('click', function (e) {
    var k = e.target.getAttribute('data-k');
    if (!k || !active) return;
    if (k === 'ctrl' || k === 'alt') { setMod(k, !mods[k]); active.term.focus(); return; }
    active.input(SEQ[k] || k);
    active.term.focus();
  });

  /* ---------- layout ---------- */
  function fitActive() { if (active) requestAnimationFrame(function () { try { active.fit.fit(); } catch (e) { /* ignore */ } }); }
  window.addEventListener('resize', fitActive);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', function () {
    $('app').style.height = window.visualViewport.height + 'px';
    fitActive();
  });
  if (window.ResizeObserver) new ResizeObserver(fitActive).observe($('terms'));

  /* ---------- boot ---------- */
  function start(status) {
    $('login').hidden = true; $('app').hidden = false;
    var touch = window.matchMedia('(pointer: coarse)').matches;
    $('keys').hidden = !touch;
    if (status) renderStatus(status); else refreshStatus();
    var ids = [];
    try { ids = JSON.parse(localStorage.getItem(STORE) || '[]'); } catch (e) { ids = []; }
    if (!Array.isArray(ids) || !ids.length) ids = [null];
    ids.slice(0, 8).forEach(function (id) { addTab(id); });
    activate(tabs[0]);
  }

  api('/api/me').then(function (r) { if (r.authenticated) start(r.status); else showLogin(); })
    .catch(function () { showLogin('Cannot reach the server.'); });
})();
