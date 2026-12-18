(function () {
  'use strict';
  var L = window.Logic, CFG = window.MATCH_LOGGER_CONFIG;
  var $ = function (id) { return document.getElementById(id); };
  var sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey);

  /* No preset descriptions: each account builds its own list as it logs. */
  var TAG_GROUPS = [];

  var DEFAULT_SETTINGS = {
    hotkeys: false, customTags: [], removedTags: [],
    keys: [['g', 'goal'], ['q', 'good chance'], ['w', 'good cross'], ['e', 'good press'], ['r', 'good block'],
      ['t', 'big mistake'], ['a', 'counter-press'], ['s', 'counter-attack'], ['d', 'corner'], ['f', 'free kick']]
      .map(function (k) { return { key: k[0], tag: k[1] }; })
  };

  /* ================= helpers ================= */
  function h(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'value') e.value = v;
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return e;
  }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16);
    });
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function toast(msg, actionLabel, action) {
    var t = $('toast'); t.textContent = '';
    t.appendChild(h('span', { text: msg }));
    if (actionLabel) t.appendChild(h('button', { text: actionLabel, onclick: function () { t.hidden = true; action(); } }));
    t.hidden = false; clearTimeout(toast.t);
    toast.t = setTimeout(function () { t.hidden = true; }, actionLabel ? 7000 : 3500);
  }
  function twoStep(label, fn) {
    var b = h('button', { class: 'btn sm danger', text: label });
    b.addEventListener('click', function () {
      if (b.dataset.armed) { fn(); return; }
      b.dataset.armed = '1'; b.textContent = 'Press again';
      setTimeout(function () { delete b.dataset.armed; b.textContent = label; }, 4000);
    });
    return b;
  }
  function fmtDate(iso) {
    try { return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); } catch (e) { return ''; }
  }

  /* ================= state + local cache ================= */
  var S = { uid: null, email: '', profile: null, matches: [], matchId: null, events: [] };
  var APP_VERSION = 21;  /* bump on every push */
  var ui = { teams: [], tones: [], flash: null, loading: {} };  /* selected filters: team indexes and 'pos'/'neg'; empty = all */
  var comp = { stamp: null, whoRef: null };

  function ck() { return 'ml:' + S.uid; }
  function readCache() {
    try { return JSON.parse(localStorage.getItem(ck())) || {}; } catch (e) { return {}; }
  }
  var cacheT;
  function writeCache() {
    clearTimeout(cacheT);
    cacheT = setTimeout(function () {
      try {
        var c = readCache(); c.events = c.events || {};
        c.profile = S.profile; c.matches = S.matches; c.matchId = S.matchId;
        if (S.matchId) c.events[S.matchId] = S.events;
        localStorage.setItem(ck(), JSON.stringify(c));
      } catch (e) { /* storage full or blocked */ }
    }, 120);
  }
  function settings() {
    var s = (S.profile && S.profile.settings) || {};
    return {
      hotkeys: !!s.hotkeys,
      keys: Array.isArray(s.keys) ? s.keys : clone(DEFAULT_SETTINGS.keys),
      customTags: Array.isArray(s.customTags) ? s.customTags : [],
      removedTags: Array.isArray(s.removedTags) ? s.removedTags : []
    };
  }
  function setSettings(patch) {
    var s = Object.assign(settings(), patch);
    S.profile.settings = s;
    queue('profiles', 'up', S.profile.id, { id: S.profile.id, display_name: S.profile.display_name, broadcaster: S.profile.broadcaster, settings: s, updated_at: new Date().toISOString() });
    writeCache();
  }
  function match() { return S.matches.filter(function (m) { return m.id === S.matchId; })[0] || null; }
  function teams() {
    var m = match();
    if (!m) return [{ name: 'Home', players: [] }, { name: 'Away', players: [] }];
    var lu = Array.isArray(m.lineups) ? m.lineups : [];
    return [0, 1].map(function (i) { return { name: i ? m.away : m.home, formation: (lu[i] && lu[i].formation) || '', players: (lu[i] && lu[i].players) || [] }; });
  }
  function saveMatch(m) {
    m.updated_at = new Date().toISOString();
    queue('matches', 'up', m.id, { id: m.id, user_id: S.uid, home: m.home, away: m.away, competition: m.competition || '', has_et: !!m.has_et, has_pens: !!m.has_pens, tc_offset_min: m.tc_offset_min || 0, ended_at: m.ended_at || null, score: m.score || { h: 0, a: 0 }, lineups: m.lineups, periods: m.periods, created_at: m.created_at, updated_at: m.updated_at });
    writeCache();
  }

  /* ================= outbox: saves survive a dropped connection ================= */
  var outbox = [], flushing = false, retryT;
  function obKey() { return 'ml:' + S.uid + ':outbox'; }
  function loadOutbox() { try { outbox = JSON.parse(localStorage.getItem(obKey())) || []; } catch (e) { outbox = []; } }
  function saveOutbox() { try { localStorage.setItem(obKey(), JSON.stringify(outbox)); } catch (e) { /* ignore */ } }
  function queue(table, op, id, row) {
    outbox = outbox.filter(function (o) { return !(o.t === table && o.id === id); });
    outbox.push({ t: table, op: op, id: id, row: row || null });
    saveOutbox(); setSync(); flush();
  }
  function setSync(offline) {
    var d = $('sync');
    d.className = 'sync' + (offline ? ' offline' : outbox.length ? ' pending' : '');
    d.title = offline ? 'Offline: saved on this laptop, will upload when back online' : outbox.length ? 'Saving' : 'Saved';
  }
  function retryable(res) {
    if (!res) return true;
    var s = res.status;
    if (!s || s >= 500 || s === 401 || s === 408 || s === 429) return true;
    return /fetch|network|timeout/i.test((res.error && res.error.message) || '');
  }
  async function flush() {
    if (flushing || !S.uid) return;
    flushing = true; clearTimeout(retryT);
    try {
      while (outbox.length) {
        var o = outbox[0], res;
        try {
          if (o.op === 'del') res = await sb.from(o.t).delete().eq('id', o.id);
          else res = await sb.from(o.t).upsert(o.row);
        } catch (err) { res = { error: err, status: 0 }; }
        if (res.error) {
          if (retryable(res)) { setSync(true); retryT = setTimeout(flush, 4000); return; }
          toast('Could not save a change: ' + res.error.message);
        }
        outbox.shift(); saveOutbox();
      }
      setSync();
    } finally { flushing = false; }
  }
  window.addEventListener('online', flush);

  /* ================= auth ================= */
  var authMode = 'in';
  function renderAuth() {
    var up = authMode === 'up';
    $('nameRow').hidden = !up; $('bcRow').hidden = !up;
    $('authGo').textContent = up ? 'Create account' : 'Sign in';
    $('aPass').autocomplete = up ? 'new-password' : 'current-password';
    var sw = $('authSwitch'); sw.textContent = '';
    sw.appendChild(document.createTextNode(up ? 'Have an account? ' : 'New user? '));
    sw.appendChild(h('button', { type: 'button', text: up ? 'Sign in' : 'Create an account', onclick: function () { authMode = up ? 'in' : 'up'; $('authErr').textContent = ''; renderAuth(); } }));
  }
  async function submitAuth(e) {
    e.preventDefault();
    var email = $('aEmail').value.trim(), pass = $('aPass').value, err = $('authErr'), go = $('authGo');
    err.textContent = '';
    if (!email || !pass) { err.textContent = 'Enter your email and password.'; return; }
    go.disabled = true;
    try {
      if (authMode === 'up') {
        var name = $('aName').value.trim(), bc = $('aBc').value;
        if (!name || !bc) { err.textContent = 'Add your name and broadcaster.'; return; }
        if (pass.length < 6) { err.textContent = 'Use at least 6 characters for the password.'; return; }
        var r = await sb.auth.signUp({ email: email, password: pass, options: { data: { display_name: name, broadcaster: bc }, emailRedirectTo: location.origin + location.pathname } });
        if (r.error) { err.textContent = r.error.message; return; }
        if (!r.data.session) { authMode = 'in'; renderAuth(); err.style.color = 'var(--ok)'; err.textContent = 'Check your email to confirm, then sign in.'; }
      } else {
        var r2 = await sb.auth.signInWithPassword({ email: email, password: pass });
        if (r2.error) { err.style.color = ''; err.textContent = r2.error.message === 'Invalid login credentials' ? 'Wrong email or password.' : r2.error.message; }
      }
    } finally { go.disabled = false; }
  }

  async function onSession(session) {
    if (!session) {
      S.uid = null; $('app').hidden = true; $('auth').hidden = false; renderAuth(); $('aEmail').focus();
      return;
    }
    if (S.uid === session.user.id) return;
    S.uid = session.user.id; S.email = session.user.email || '';
    $('auth').hidden = true; $('app').hidden = false;
    loadOutbox();
    var c = readCache();
    S.profile = c.profile || { id: S.uid, display_name: '', broadcaster: '', settings: {} };
    S.matches = c.matches || [];
    S.matchId = c.matchId && S.matches.some(function (m) { return m.id === c.matchId; }) ? c.matchId : 'matchId' in c ? null : (S.matches[0] && S.matches[0].id) || null;
    S.events = (c.events && c.events[S.matchId]) || [];
    renderAll(); $('who').focus();
    flush();
    await pull();
  }

  function pendingIds(table) {
    var up = {}, del = {};
    outbox.forEach(function (o) { if (o.t === table) (o.op === 'del' ? del : up)[o.id] = o; });
    return { up: up, del: del };
  }
  async function pull() {
    try {
      var p = await sb.from('profiles').select('*').eq('id', S.uid).maybeSingle();
      if (!p.error && p.data && !pendingIds('profiles').up[S.uid]) S.profile = p.data;
      var m = await sb.from('matches').select('*').order('created_at', { ascending: false });
      if (!m.error) {
        var pm = pendingIds('matches'), local = {};
        S.matches.forEach(function (x) { local[x.id] = x; });
        var list = m.data.filter(function (x) { return !pm.del[x.id]; }).map(function (x) { return pm.up[x.id] ? local[x.id] || x : x; });
        S.matches.forEach(function (x) { if (pm.up[x.id] && !list.some(function (y) { return y.id === x.id; })) list.unshift(x); });
        S.matches = list.sort(function (a, b) { return b.created_at.localeCompare(a.created_at); });
        if (S.matchId && !S.matches.some(function (x) { return x.id === S.matchId; })) S.matchId = null;
      }
      await pullEvents();
      writeCache(); renderAll(); tick();
    } catch (e) { setSync(true); }
  }
  async function pullEvents() {
    if (!S.matchId) { S.events = []; return; }
    var id = S.matchId;
    var r = await sb.from('events').select('*').eq('match_id', id).order('created_at');
    if (r.error || id !== S.matchId) return;
    var pe = pendingIds('events'), local = {};
    S.events.forEach(function (x) { local[x.id] = x; });
    var list = r.data.filter(function (x) { return !pe.del[x.id]; }).map(function (x) { return pe.up[x.id] ? local[x.id] || x : x; });
    S.events.forEach(function (x) { if (pe.up[x.id] && !list.some(function (y) { return y.id === x.id; })) list.push(x); });
    S.events = list.sort(function (a, b) { return a.created_at.localeCompare(b.created_at); });
  }

  /* ================= matches ================= */
  function switchMatch(id) {
    S.matchId = id;
    var c = readCache();
    S.events = (c.events && c.events[id]) || [];
    clearComposer(); ui.teams = []; ui.tones = [];
    writeCache(); renderAll(); tick();
    pullEvents().then(function () { writeCache(); renderAll(); });
  }
  /* Competition defaults: [name, extra time, penalties]. The AP can change both per match. */
  var COMPETITIONS = [
    ['Premier League', 0, 0], ['Championship', 0, 0], ['League One', 0, 0], ['League Two', 0, 0],
    ['Scottish Premiership', 0, 0], ["Women's Super League", 0, 0],
    ['La Liga', 0, 0], ['Serie A', 0, 0], ['Bundesliga', 0, 0], ['Ligue 1', 0, 0],
    ['FA Cup', 1, 1], ['EFL Cup', 0, 1],
    ['Champions League', 0, 0], ['Europa League', 0, 0], ['Conference League', 0, 0],
    ['World Cup', 0, 0], ['Euros', 0, 0], ['Friendly', 0, 0], ['Other', 0, 0]
  ];
  /* ================= team colours ================= */
  /* One number per team (0 to 1) along a track: black, then every hue, then white. Stored as lineups[i].ct. */
  var HUE_MAX = 350, CT_LO = 0.1, CT_HI = 0.9, CT_L = 62, CT_S = 58;
  function ctColor(t) {
    t = Math.max(0, Math.min(1, t));
    if (t < CT_LO) return 'hsl(0,' + CT_S + '%,' + (CT_L * t / CT_LO).toFixed(1) + '%)';
    if (t > CT_HI) return 'hsl(' + HUE_MAX + ',' + CT_S + '%,' + (CT_L + (100 - CT_L) * (t - CT_HI) / (1 - CT_HI)).toFixed(1) + '%)';
    return 'hsl(' + ((t - CT_LO) / (CT_HI - CT_LO) * HUE_MAX).toFixed(1) + ',' + CT_S + '%,' + CT_L + '%)';
  }
  function ctFromHue(hue) { return CT_LO + hue / HUE_MAX * (CT_HI - CT_LO); }
  var DEF_CT = [ctFromHue(205), ctFromHue(348)];
  var CT_TRACK = (function () {
    var stops = [];
    for (var k = 0; k <= 40; k++) stops.push(ctColor(k / 40) + ' ' + (k * 2.5) + '%');
    return 'linear-gradient(to right,' + stops.join(',') + ')';
  })();
  function teamCt(m, i) { var t = m && m.lineups && m.lineups[i] && m.lineups[i].ct; return typeof t === 'number' ? t : DEF_CT[i]; }
  function applyColors() {
    var m = match(), st = document.documentElement.style;
    [0, 1].forEach(function (i) { st.setProperty(i ? '--away' : '--home', ctColor(teamCt(m, i))); });
  }
  function colorSlider(t0, label, onInput, onChange) {
    var t = t0, tr = h('div', { class: 'tr' }), th = h('div', { class: 'th' });
    tr.style.background = CT_TRACK;
    var box = h('div', { class: 'cslide', role: 'slider', tabindex: '0', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100' }, tr, th);
    function paint() { th.style.left = 'calc(8px + ' + t + ' * (100% - 16px))'; th.style.background = ctColor(t); box.setAttribute('aria-valuenow', String(Math.round(t * 100))); }
    function setFrom(e) {
      var r = box.getBoundingClientRect();
      t = Math.max(0, Math.min(1, (e.clientX - r.left - 8) / Math.max(1, r.width - 16)));
      paint(); if (onInput) onInput(t);
    }
    box.addEventListener('pointerdown', function (e) { e.preventDefault(); box.setPointerCapture(e.pointerId); box.focus(); box._drag = true; setFrom(e); });
    box.addEventListener('pointermove', function (e) { if (box._drag) setFrom(e); });
    box.addEventListener('pointerup', function () { if (box._drag) { box._drag = false; if (onChange) onChange(t); } });
    box.addEventListener('keydown', function (e) {
      var d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 0.02 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -0.02 : 0;
      if (!d) return;
      e.preventDefault(); e.stopPropagation(); t = Math.max(0, Math.min(1, t + d)); paint();
      if (onInput) onInput(t); if (onChange) onChange(t);
    });
    paint(); return box;
  }

  function compNames() {
    var out = COMPETITIONS.map(function (c) { return c[0]; });
    S.matches.forEach(function (x) { if (x.competition && out.indexOf(x.competition) < 0) out.push(x.competition); });
    return out;
  }
  /* Competition is a text box; typing the first letters of any word suggests known names (yours included). */
  function compFields(m, onChange, extra) {
    var inp = h('input', { id: 'cComp', placeholder: 'Competition', 'aria-label': 'Competition', autocomplete: 'off', spellcheck: 'false', value: m.competition || '' });
    var menuEl = h('div', { class: 'menu', hidden: true });
    var et = h('input', { type: 'checkbox', class: 'switch', id: 'cEt' }), pens = h('input', { type: 'checkbox', class: 'switch', id: 'cPens' });
    et.checked = !!m.has_et; pens.checked = !!m.has_pens;
    function read() { m.competition = inp.value.trim(); m.has_et = et.checked; m.has_pens = pens.checked; }
    function defaults(name) {
      var c = COMPETITIONS.filter(function (x) { return x[0].toLowerCase() === name.toLowerCase(); })[0];
      if (c) { et.checked = !!c[1]; pens.checked = !!c[2]; }
    }
    function items(q) {
      q = q.trim().toLowerCase(); if (!q) return [];
      var starts = [], words = [];
      compNames().forEach(function (n) {
        var l = n.toLowerCase();
        if (l === q) return;
        if (l.indexOf(q) === 0) starts.push(n);
        else if (l.split(/[\s\-]+/).some(function (w) { return w.indexOf(q) === 0; })) words.push(n);
      });
      return starts.concat(words).slice(0, 5).map(function (n) { return { label: n }; });
    }
    var menu = makeMenu(menuEl, function (it) {
      inp.value = it.label; menu.hide(); defaults(it.label); read(); if (onChange) onChange();
    });
    inp.addEventListener('input', function () { defaults(inp.value.trim()); read(); menu.set(items(inp.value)); });
    inp.addEventListener('change', function () { read(); if (onChange) onChange(); });
    inp.addEventListener('blur', function () { menu.hide(); });
    inp.addEventListener('keydown', function (e) {
      if (!menu.open()) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); menu.move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); menu.move(-1); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); menu.hide(); }
      else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); var it = menu.current() || menu.items[0]; menu.items[0] && menuPick(it); }
    });
    function menuPick(it) { inp.value = it.label; menu.hide(); defaults(it.label); read(); if (onChange) onChange(); }
    et.addEventListener('change', function () { read(); if (onChange) onChange(); });
    pens.addEventListener('change', function () { read(); if (onChange) onChange(); });
    return h('div', { style: 'display:grid;gap:10px' }, h('div', { class: 'cfield' }, inp, menuEl),
      h('div', { class: 'checks cbar' },
        h('label', { for: 'cEt' }, et, 'Extra time'),
        h('label', { for: 'cPens' }, pens, 'Penalties')),
      extra || null);
  }
  function newMatch(d) {
    var m = { id: uuid(), user_id: S.uid, home: d.home || 'Home', away: d.away || 'Away', competition: d.competition || '', has_et: !!d.has_et, has_pens: !!d.has_pens,
      lineups: [0, 1].map(function (i) { var l = d.lineups && d.lineups[i]; return { players: l ? l.players : [], formation: l ? l.formation : '', ct: (d.ct || DEF_CT)[i] }; }), periods: {}, created_at: new Date().toISOString() };
    S.matches.unshift(m); saveMatch(m); switchMatch(m.id);
    return m;
  }
  function openNewMatch() {
    var d = { competition: '', has_et: false, has_pens: false, ct: DEF_CT.slice(), shots: [], read: { status: 'idle' } };
    var hm = h('input', { id: 'nmHome', placeholder: 'Home team', autocomplete: 'off' });
    var aw = h('input', { id: 'nmAway', placeholder: 'Away team', autocomplete: 'off' });
    function go() {
      if (!d.competition) { toast('Enter the competition'); return; }
      d.home = hm.value.trim(); d.away = aw.value.trim();
      var blank = { blankHome: !d.home, blankAway: !d.away }, rd = d.read, shots = d.shots.slice();
      var m = newMatch(d); closeModal(); $('who').focus();
      /* the match opens straight away; lineups fill the side panels when the reader finishes */
      if (!shots.length) return;
      var cleanup = function () { shots.forEach(function (x) { URL.revokeObjectURL(x.url); }); };
      if (rd.status === 'done') { applyLineups(m, rd.lineups, blank); cleanup(); renderAll(); return; }
      if (rd.status === 'fail') { toast(rd.msg + '. Import lineups from the side panel.'); cleanup(); return; }
      loadLineups(m, async function () {
        while (d.read.status === 'reading') { try { await d.read.promise; } catch (e) {} }
        if (d.read.status !== 'done') throw new Error('failed');
        return { teams: d.read.lineups };
      }, blank, cleanup);
    }
    [hm, aw].forEach(function (i) { i.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); go(); } }); });
    /* Screenshots dropped here are held until Create, then opened in the lineup reader. */
    var zone = h('label', { class: 'dz', for: 'nmFile' });
    var fileIn = h('input', { type: 'file', id: 'nmFile', accept: 'image/*', multiple: true, hidden: true });
    function drawZone() {
      zone.textContent = '';
      if (!d.shots.length) {
        zone.classList.remove('has');
        zone.appendChild(h('span', { class: 'dz1', text: 'Click to import lineups' }));
        zone.appendChild(h('span', { class: 'dz2', text: 'Or drag screenshots into this window.' }));
        return;
      }
      zone.classList.add('has');
      var strip = h('span', { class: 'dzs' });
      d.shots.forEach(function (sh, i) {
        strip.appendChild(h('span', { class: 'dzt' }, h('img', { src: sh.url, alt: 'Screenshot ' + (i + 1) }),
          h('button', { type: 'button', class: 'shotx', 'aria-label': 'Remove screenshot ' + (i + 1), text: '\u00d7', onclick: function (e) { e.preventDefault(); e.stopPropagation(); URL.revokeObjectURL(sh.url); d.shots.splice(i, 1); readShots(); drawZone(); } })));
      });
      zone.appendChild(strip);
      var r = d.read, line;
      if (r.status === 'reading') line = h('span', { class: 'dz2 busy' }, h('span', { class: 'spin sm' }), 'Reading lineups\u2026');
      else if (r.status === 'done') line = h('span', { class: 'dz2 ok' }, '\u2713 ' + r.lineups.map(function (t) { return (t.name || 'Team') + ' ' + t.players.length; }).join(' \u00b7 ') + (d.shots.length < MAX_SHOTS ? ' \u00b7 click or drag more in' : ''));
      else if (r.status === 'fail') line = h('span', { class: 'dz2 bad' }, r.msg + ' \u00b7 click or drag to try again');
      else line = h('span', { class: 'dz2' }, d.shots.length + ' added');
      zone.appendChild(line);
    }
    /* Reading starts as soon as screenshots are added (a short pause lets several drops count as one). */
    var readT;
    function readShots() {
      clearTimeout(readT);
      var token = d.read.token = (d.read.token || 0) + 1;
      if (d.read.resolve) d.read.resolve();
      if (!d.shots.length) { d.read = { status: 'idle', token: token }; return; }
      var shots = d.shots.slice();
      var resolve;
      if (d.read.resolve) d.read.resolve();
      d.read = { status: 'reading', token: token, promise: new Promise(function (r) { resolve = r; }) };
      d.read.resolve = resolve;
      readT = setTimeout(function () {
        fetchLineups(shots).then(function (out) {
          if (d.read.token !== token) return;
          var lu = lineupsFromParsed(out);
          d.read = lu ? { status: 'done', token: token, lineups: lu } : { status: 'fail', token: token, msg: 'No players found' };
        }).catch(function (e) {
          if (d.read.token !== token) return;
          d.read = { status: 'fail', token: token, msg: readErrorText(e) };
        }).then(function () { resolve(); drawZone(); });
      }, 350);
    }
    function addShots(files) {
      var list = Array.prototype.filter.call(files || [], function (f) { return f && /^image\//.test(f.type); });
      if (!list.length) return;
      var room = MAX_SHOTS - d.shots.length;
      if (list.length > room) toast('Up to ' + MAX_SHOTS + ' screenshots');
      list.slice(0, Math.max(0, room)).forEach(function (f) { d.shots.push({ blob: f, url: URL.createObjectURL(f) }); });
      readShots(); drawZone();
    }
    fileIn.addEventListener('change', function () { addShots(fileIn.files); fileIn.value = ''; });
    ['dragenter', 'dragover'].forEach(function (ev) { zone.addEventListener(ev, function (e) { e.preventDefault(); zone.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { zone.addEventListener(ev, function (e) { e.preventDefault(); zone.classList.remove('over'); }); });
    zone.addEventListener('drop', function (e) { e.stopPropagation(); addShots(e.dataTransfer.files); });
    drawZone();
    var col = function (inp, i, label) { return h('div', null, inp, colorSlider(d.ct[i], label, null, function (t) { d.ct[i] = t; })); };
    openModal('New match', h('div', { class: 'mb sec', style: 'border:0' },
      h('div', { class: 'two', style: 'gap:8px;margin-bottom:12px' }, col(hm, 0, 'Home team colour'), col(aw, 1, 'Away team colour')),
      compFields(d, null, h('div', null, zone, fileIn, h('div', { class: 'dzlink' }, 'Lineups: ', h('a', { href: 'https://www.bbc.co.uk/sport/football/scores-fixtures', target: '_blank', rel: 'noopener noreferrer', text: 'BBC Sport today\u2019s fixtures' }))))),
      [h('button', { class: 'btn quiet', text: 'Cancel', onclick: closeModal }), h('button', { class: 'btn primary', text: 'Create', onclick: go })]);
    $('modal').style.width = 'min(480px,calc(100% - 32px))'; $('modal').style.overflow = 'visible';
    /* the whole window takes dropped screenshots (set after openModal, which clears old handlers) */
    var win = $('modal');
    win.ondragover = function (e) { e.preventDefault(); zone.classList.add('over'); };
    win.ondragleave = function (e) { if (!win.contains(e.relatedTarget)) zone.classList.remove('over'); };
    win.ondrop = function (e) { e.preventDefault(); zone.classList.remove('over'); addShots(e.dataTransfer.files); };
    hm.focus();
  }
  function placePop(pop, anchor, center) {
    var r = anchor.getBoundingClientRect();
    pop.style.top = (r.bottom + 6) + 'px';
    var left = center ? r.left + r.width / 2 - pop.offsetWidth / 2 : r.left;
    pop.style.left = Math.max(8, Math.min(left, innerWidth - pop.offsetWidth - 8)) + 'px';
  }
  function closePops() { $('matchPop').hidden = true; }
  function deleteMatch(id) {
    S.matches = S.matches.filter(function (x) { return x.id !== id; });
    queue('matches', 'del', id);
    try { var c = readCache(); if (c.events) { delete c.events[id]; localStorage.setItem(ck(), JSON.stringify(c)); } } catch (e) {}
    if (S.matchId === id) switchMatch(S.matches[0] ? S.matches[0].id : null); else writeCache();
    closePops(); renderAll();
    toast('Session deleted');
  }
  function openMatchPop() {
    var pop = $('matchPop'); pop.textContent = '';
    var list = h('div', { class: 'mlist' });
    S.matches.forEach(function (m) {
      var wrap = h('div', { class: 'mwrap' });
      function showRow() {
        wrap.textContent = '';
        wrap.appendChild(h('button', { class: 'mrow' + (m.id === S.matchId ? ' on' : ''), onclick: function () { closePops(); switchMatch(m.id); $('who').focus(); } },
          h('span', { text: m.home + ' ' + L.scoreText(m.score) + ' ' + m.away }), h('span', { class: 'd', text: [m.competition, fmtDate(m.created_at), m.ended_at ? 'Ended' : 'In progress'].filter(Boolean).join(' \u00b7 ') })));
        wrap.appendChild(h('button', { class: 'mx', title: 'Delete this session', 'aria-label': 'Delete ' + m.home + ' v ' + m.away, text: '\u00d7', onclick: function (e) { e.stopPropagation(); askDelete(); } }));
      }
      function askDelete() {
        wrap.textContent = '';
        wrap.appendChild(h('div', { class: 'mconfirm' },
          h('span', { class: 'q', text: 'Delete ' + m.home + ' v ' + m.away + ' and all its logs?' }),
          h('button', { class: 'btn sm quiet', text: 'Cancel', onclick: function (e) { e.stopPropagation(); showRow(); } }),
          h('button', { class: 'btn sm danger', text: 'Delete', onclick: function (e) { e.stopPropagation(); deleteMatch(m.id); } })));
      }
      showRow(); list.appendChild(wrap);
    });
    pop.appendChild(list);
    pop.appendChild(h('div', { style: 'padding:6px 4px 2px' }, h('button', { class: 'btn sm', text: 'New match', onclick: function () { closePops(); openNewMatch(); } })));
    pop.hidden = false; placePop(pop, $('matchBtn'));
  }

  /* ================= clock ================= */
  /* Timecode is the time of day from the laptop clock, plus the match's offset. */
  function offset() { var m = match(); return (m && m.tc_offset_min) || 0; }
  /* The match is live from Kick off until Full time (or the end of extra time); penalties count as live. */
  function isLive(m) {
    if (!m || m.ended_at) return false;
    var p = m.periods || {}, cur = L.currentPeriodKey(p);
    if (!cur) return false;
    if (cur === 'p') return true;
    return !((cur === 'h2' || cur === 'e2') && p[cur].ended);
  }
  function tick() {
    var m = match(), st = L.stampAt(m ? m.periods : {}, Date.now(), offset()), live = isLive(m);
    /* between sessions: a calm grey hours:minutes; live: the running timecode in yellow */
    $('tcNow').textContent = live ? L.fmtTC(st.tc) : L.fmtTC(st.tc).slice(0, 5);
    $('tcNow').className = live ? 'tc' : 'tc idle';
    $('minNow').textContent = st.minVal == null ? '' : st.minLabel;
    $('perNow').textContent = m ? (m.ended_at ? 'Ended' : L.statusLabel(m.periods || {})) : '';
  }
  function canEnd(m) {
    var p = (m && m.periods) || {}, cur = L.currentPeriodKey(p);
    return !!m && !m.ended_at && (cur === 'p' || ((cur === 'h2' || cur === 'e2') && p[cur].ended));
  }
  function renderStep() { renderHotbar(); }
  /* End session needs two presses of key 6 (or two clicks) so a stray press can't end the match. */
  function endSession() {
    var m = match();
    if (!canEnd(m)) return;
    if (!ui.endArmed) {
      ui.endArmed = true; renderHotbar();
      clearTimeout(ui.endT); ui.endT = setTimeout(function () { ui.endArmed = false; renderHotbar(); }, 4000);
      return;
    }
    ui.endArmed = false; clearTimeout(ui.endT);
    m.ended_at = new Date().toISOString(); saveMatch(m); flush();
    var id = m.id;
    switchMatch(null);
    toast(m.home + ' v ' + m.away + ' saved to your matches', 'Undo', function () { m.ended_at = null; saveMatch(m); switchMatch(id); });
  }
  function addMarker(m, label, key, isEnd, st) {
    var ev = {
      id: uuid(), match_id: m.id, user_id: S.uid, tc: st.tc, period: key, min_label: isEnd ? L.BREAK[key] : st.minLabel, min_val: isEnd ? null : st.minVal,
      who: '', kind: 'marker', team: null, number: null, what: label, evs: '', created_at: new Date().toISOString()
    };
    S.events.push(ev); queue('events', 'up', ev.id, ev); ui.flash = ev.id;
    return ev.id;
  }
  function removeEvent(id) {
    if (!id) return;
    S.events = S.events.filter(function (r) { return r.id !== id; });
    queue('events', 'del', id);
  }
  function doStep() {
    var m = match(); if (!m) return;
    m.periods = m.periods || {};
    var step = L.nextStep(m.periods, { et: m.has_et, pens: m.has_pens });
    if (!step) return;
    var now = Date.now(), tc = L.todTC(now, offset());
    if (step.action === 'start') {
      m.periods[step.key] = { ko: tc };
      m.periods[step.key].koId = addMarker(m, step.label, step.key, false, L.stampAt(m.periods, now, offset()));
    } else {
      m.periods[step.key].ended = true;
      m.periods[step.key].endId = addMarker(m, step.label, step.key, true, { tc: tc });
    }
    saveMatch(m); writeCache(); clearComposer(); renderAll(); $('log').scrollTop = 0;
    toast(step.label + ' at ' + L.fmtTC(tc), 'Undo', undoLast);
  }
  function undoLast() {
    var m = match(); if (!m) return;
    var cur = L.currentPeriodKey(m.periods || {});
    if (!cur) return;
    var p = m.periods[cur];
    if (p.ended) { removeEvent(p.endId); delete p.ended; delete p.endId; }
    else { removeEvent(p.koId); delete m.periods[cur]; }
    saveMatch(m); writeCache(); renderAll();
  }

  /* ================= tags ================= */
  function allTags() {
    var st = settings(), uses = L.countBy(S.events, function (r) { return r.kind === 'marker' ? null : L.norm(r.what); });
    var removed = st.removedTags.map(L.norm), out = [], seen = {};
    function add(name, group) {
      var n = L.norm(name);
      if (!n || seen[n] || removed.indexOf(n) >= 0) return;
      seen[n] = 1; out.push({ name: name, group: group, uses: uses[n] || 0 });
    }
    TAG_GROUPS.forEach(function (g) { g[1].forEach(function (n) { add(n, g[0]); }); });
    st.customTags.forEach(function (n) { add(n, ''); });
    return out;
  }

  /* ================= composer ================= */
  function makeMenu(el, onPick) {
    var m = { items: [], active: -1 };
    m.set = function (items) {
      m.items = items; m.active = -1; el.textContent = '';
      if (!items.length) { el.hidden = true; return; }
      items.forEach(function (it) {
        var row = h('div', { class: 'mi', role: 'option' },
          it.dot != null ? h('span', { class: 'dot t' + it.dot }) : null,
          h('span', { text: it.label }),
          it.fuzzy ? h('span', { class: 'fz', text: 'Tab to correct' }) : h('span', { class: 'sub', text: it.sub || '' }));
        row.addEventListener('mousedown', function (ev) { ev.preventDefault(); onPick(it); });
        el.appendChild(row);
      });
      el.hidden = false;
    };
    m.hide = function () { el.hidden = true; m.items = []; m.active = -1; };
    m.open = function () { return !el.hidden && m.items.length > 0; };
    m.move = function (d) {
      if (!m.open()) return;
      m.active = (m.active + d + m.items.length) % m.items.length;
      Array.prototype.forEach.call(el.children, function (c, i) { c.classList.toggle('on', i === m.active); });
      el.children[m.active].scrollIntoView({ block: 'nearest' });
    };
    m.current = function () { return m.active >= 0 ? m.items[m.active] : null; };
    return m;
  }
  var whoInp, whatInp, evsInp, whoMenu, whatMenu;

  function renderStamp() {
    var el = $('stamp'); el.textContent = '';
    if (!comp.stamp) return;
    el.appendChild(h('span', { text: L.fmtTC(comp.stamp.tc) }));
    if (comp.stamp.minLabel && comp.stamp.minLabel !== '-') el.appendChild(h('span', { class: 'm', text: comp.stamp.minLabel }));
  }
  function ensureStamp() {
    if (!comp.stamp) { var m = match(); comp.stamp = m ? L.stampAt(m.periods || {}, Date.now(), offset()) : null; }
    renderStamp();
  }
  function composerChanged() {
    if (!whoInp.value && !whatInp.value && !evsInp.value) comp.stamp = null; else ensureStamp();
    renderStamp();
  }
  function clearComposer() {
    if (!whoInp) return;
    whoInp.value = ''; whatInp.value = ''; evsInp.value = '';
    comp.stamp = null; comp.whoRef = null; whoMenu.hide(); whatMenu.hide(); renderStamp();
  }
  function whoItems(q) {
    var t = teams();
    return L.suggestWho(q, t).map(function (s) {
      return s.type === 'team'
        ? { label: s.label, sub: 'Team', dot: s.teamIdx, ref: { type: 'team', teamIdx: s.teamIdx, name: s.label } }
        : { label: s.player.name, sub: '#' + s.player.number + (s.player.starter ? '' : ' \u00b7 bench'), dot: s.teamIdx, ref: { type: 'player', teamIdx: s.teamIdx, name: s.player.name, number: s.player.number } };
    });
  }
  function whatItems(q) {
    var tags = allTags();
    if (!q.trim()) return tags.slice().sort(function (a, b) { return b.uses - a.uses; }).slice(0, 8).map(function (t) { return { label: t.name, sub: t.group }; });
    return L.suggestWhat(q, tags).items.map(function (s) { return { label: s.tag.name, sub: s.tag.group, fuzzy: s.kind === 'fuzzy', kind: s.kind }; });
  }
  function pickWho(it) { whoInp.value = it.label; comp.whoRef = it.ref; whoMenu.hide(); ensureStamp(); whatInp.focus(); }
  function pickWhat(it) { whatInp.value = it.label; whatMenu.hide(); ensureStamp(); }
  function resolveWho(text) {
    if (!text) return { who: '', kind: 'other', team: null, number: null };
    var nt = L.norm(text), t = teams();
    if (comp.whoRef && L.norm(comp.whoRef.name) === nt) {
      var r = comp.whoRef; return { who: r.name, kind: r.type, team: r.teamIdx, number: r.number == null ? null : r.number };
    }
    for (var ti = 0; ti < t.length; ti++) {
      if (L.norm(t[ti].name) === nt) return { who: t[ti].name, kind: 'team', team: ti, number: null };
      for (var i = 0; i < t[ti].players.length; i++) {
        var p = t[ti].players[i];
        if (L.norm(p.name) === nt) return { who: p.name, kind: 'player', team: ti, number: p.number };
      }
    }
    return { who: text.trim(), kind: 'other', team: null, number: null };
  }
  function commit() {
    var m = match();
    if (!m) { openNewMatch(); return; }
    var whoText = whoInp.value.trim(), whatText = whatInp.value.trim();
    if (!whoText && !whatText) { whoInp.focus(); return; }
    var tags = allTags(), what = L.canonicalTag(whatText, tags);
    if (what && !tags.some(function (t) { return L.norm(t.name) === L.norm(what); })) {
      var st = settings();
      setSettings({ customTags: st.customTags.concat([what]), removedTags: st.removedTags.filter(function (n) { return L.norm(n) !== L.norm(what); }) });
    }
    var who = resolveWho(whoText), stp = comp.stamp || L.stampAt(m.periods || {}, Date.now(), offset());
    var ev = {
      id: uuid(), match_id: m.id, user_id: S.uid,
      tc: stp ? stp.tc : null, period: stp ? stp.period : null, min_label: stp ? stp.minLabel : '-', min_val: stp ? stp.minVal : null,
      who: who.who, kind: who.kind, team: who.team, number: who.number,
      what: what, evs: evsInp.value.trim(), created_at: new Date().toISOString()
    };
    S.events.push(ev); ui.flash = ev.id;
    queue('events', 'up', ev.id, ev); writeCache();
    clearComposer(); renderAll(); if (document.activeElement) document.activeElement.blur(); $('log').scrollTop = 0;
  }
  function fireHotkey(tag) {
    if (!match()) return;
    ensureStamp(); whatInp.value = tag; whatMenu.hide(); whoInp.focus();
  }
  function bindComposer() {
    whoInp = $('who'); whatInp = $('what'); evsInp = $('evs');
    whoMenu = makeMenu($('whoMenu'), pickWho); whatMenu = makeMenu($('whatMenu'), pickWhat);
    whoInp.addEventListener('input', function () { comp.whoRef = null; composerChanged(); whoMenu.set(whoItems(whoInp.value)); });
    whoInp.addEventListener('blur', function () { whoMenu.hide(); });
    whoInp.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); whoMenu.move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); whoMenu.move(-1); }
      else if (e.key === 'Escape') { e.preventDefault(); clearComposer(); }
      else if ((e.key === 'Tab' && !e.shiftKey) || e.key === 'Enter') {
        if (whoMenu.open() && whoInp.value.trim()) { e.preventDefault(); pickWho(whoMenu.current() || whoMenu.items[0]); }
        else if (e.key === 'Enter') { e.preventDefault(); whatInp.focus(); }
      }
    });
    function showWhat() { whatMenu.set(whatItems(whatInp.value)); }
    whatInp.addEventListener('focus', showWhat);
    whatInp.addEventListener('input', function () { composerChanged(); showWhat(); });
    whatInp.addEventListener('blur', function () { whatMenu.hide(); });
    whatInp.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); whatMenu.move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); whatMenu.move(-1); }
      else if (e.key === 'Escape') { e.preventDefault(); clearComposer(); whoInp.focus(); }
      else if (e.key === 'Tab' && !e.shiftKey && whatMenu.open() && whatInp.value.trim()) {
        e.preventDefault(); pickWhat(whatMenu.current() || whatMenu.items[0]); evsInp.focus();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (!e.shiftKey && whatMenu.open() && whatInp.value.trim()) {
          var cur = whatMenu.current(), top = whatMenu.items[0];
          if (cur) pickWhat(cur);
          else if (top && top.kind === 'match') pickWhat(top);
        }
        commit();
      }
    });
    evsInp.addEventListener('input', composerChanged);
    evsInp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { e.preventDefault(); clearComposer(); whoInp.focus(); }
    });
    $('logBtn').addEventListener('click', commit);
  }

  /* ================= render ================= */
  function visible() {
    var q = L.norm($('search').value).trim(), toks = q ? q.split(/\s+/) : [], t = teams();
    var list = S.events.slice().reverse();
    if (toks.length) list = list.filter(function (r) {
      var hay = L.norm([r.who, r.what, r.evs, r.min_label, L.fmtTC(r.tc), r.number != null ? '#' + r.number : '', r.team != null && t[r.team] ? t[r.team].name : ''].join(' '));
      return toks.every(function (x) { return hay.indexOf(x) >= 0; });
    });
    /* kick off, half time etc. stay visible under every filter so the AP keeps their bearings */
    if (ui.teams.length) list = list.filter(function (r) { return r.kind === 'marker' || (r.team != null && ui.teams.indexOf(r.team) >= 0); });
    if (ui.tones.length) list = list.filter(function (r) { return r.kind === 'marker' || ui.tones.indexOf(toneOfRow(r)) >= 0; });
    return list;
  }
  function deleteEvent(r) {
    var idx = S.events.indexOf(r);
    S.events.splice(idx, 1); queue('events', 'del', r.id); writeCache(); renderAll();
    toast('Row deleted', 'Undo', function () {
      S.events.splice(Math.min(idx, S.events.length), 0, r); queue('events', 'up', r.id, r); writeCache(); renderAll();
    });
  }
  function renderLog() {
    var box = $('log'); box.textContent = '';
    if (!match()) {
      var recent = S.matches;
      var hero = h('div', { class: 'hero' },
        h('div', { class: 'h1', text: 'Start new logging session' }),
        h('div', { class: 'sub', text: 'Click below to import lineups and start logging.' }),
        h('button', { class: 'btn primary big', text: 'New match', onclick: openNewMatch }));
      if (recent.length) {
        var list = h('div', { class: 'rlist' });
        recent.forEach(function (m) {
          list.appendChild(h('div', { class: 'rrow' },
            h('span', { class: 'rn', text: m.home + ' ' + L.scoreText(m.score) + ' ' + m.away }),
            h('span', { class: 'rd', text: [m.competition, fmtDate(m.created_at)].filter(Boolean).join(' \u00b7 ') })));
        });
        /* soft fade on whichever edge has more to scroll to */
        function fade() {
          list.classList.toggle('more-up', list.scrollTop > 4);
          list.classList.toggle('more-down', list.scrollTop + list.clientHeight < list.scrollHeight - 4);
        }
        list.addEventListener('scroll', fade);
        hero.appendChild(h('div', { class: 'recent' }, h('div', { class: 'label', text: 'Previous sessions' }), list));
        setTimeout(fade, 0);
      }
      box.appendChild(hero);
      return;
    }
    var rows = visible();
    box.appendChild(h('div', { class: 'lh' }, h('span', { text: 'Timecode' }), h('span', { text: 'Minute' }), h('span', { text: 'Name' }), h('span', { text: 'Description' }), h('span', { class: 'r', text: 'Clip' }), h('span')));
    if (!S.events.length) { box.appendChild(h('div', { class: 'blank', text: 'Nothing logged yet' })); return; }
    if (!rows.length) { box.appendChild(h('div', { class: 'blank', text: 'No rows match' })); return; }
    rows.forEach(function (r) {
      if (r.kind === 'marker') { box.appendChild(markerRow(r)); return; }
      var whoCell = h('div', { class: 'who' });
      if (r.kind === 'player') {
        whoCell.appendChild(h('span', { class: 'dot t' + r.team }));
        if (r.number != null) whoCell.appendChild(h('span', { class: 'no', text: '#' + r.number }));
        whoCell.appendChild(h('span', { class: 'nm', text: r.who }));
      } else if (r.kind === 'team') {
        whoCell.appendChild(h('span', { class: 'dot t' + r.team }));
        whoCell.appendChild(h('span', { class: 'nm', text: r.who }));
        whoCell.appendChild(h('span', { class: 'teamtag', text: 'Team' }));
      } else whoCell.appendChild(h('span', { class: 'nm', text: r.who }));
      var evs = h('input', { class: 'evs' + (r.evs ? ' has' : ''), value: r.evs, placeholder: '', 'aria-label': 'EVS clip number', inputmode: 'numeric', autocomplete: 'off' });
      evs.addEventListener('change', function () {
        r.evs = evs.value.trim(); evs.classList.toggle('has', !!r.evs);
        queue('events', 'up', r.id, r); writeCache(); renderFilters();
      });
      evs.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === 'Escape') evs.blur(); });
      box.appendChild(h('div', { class: 'lr' + (ui.flash === r.id ? ' new' : '') },
        h('div', { class: 'c-tc' + (r.tc == null ? ' none' : ''), text: L.fmtTC(r.tc) }),
        h('div', { class: 'c-min', text: r.min_label }),
        whoCell,
        h('div', { class: 'desc' }, toneBtn(r), r.what ? h('span', { class: 'tag', text: r.what }) : null),
        evs,
        h('button', { class: 'del', 'aria-label': 'Delete row', text: '\u00d7', onclick: function () { deleteEvent(r); } })));
    });
    ui.flash = null;
  }
  function evsInput(r) {
    var evs = h('input', { class: 'evs' + (r.evs ? ' has' : ''), value: r.evs, placeholder: '', 'aria-label': 'EVS clip number', inputmode: 'numeric', autocomplete: 'off' });
    evs.addEventListener('change', function () { r.evs = evs.value.trim(); queue('events', 'up', r.id, r); writeCache(); });
    evs.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === 'Escape') evs.blur(); });
    return evs;
  }
  function markerRow(r) {
    var isEnd = r.min_label === L.BREAK[r.period] && r.period !== 'p';
    return h('div', { class: 'lr marker' + (isEnd ? ' end' : '') + (ui.flash === r.id ? ' new' : '') },
      h('div', { class: 'c-tc', text: L.fmtTC(r.tc) }),
      h('div', { class: 'c-min', text: isEnd ? '' : r.min_label }),
      h('div', { class: 'mlabel', text: r.what }),
      evsInput(r), h('span'));
  }
  function toneOfRow(r) { return r.tone || L.toneOf(r.what); }
  function toneBtn(r) {
    var t = toneOfRow(r);
    return h('span', { class: 'tone ' + t, role: 'img', 'aria-label': t === 'pos' ? 'Positive' : t === 'neg' ? 'Negative' : 'Neither' });
  }
  function renderFilters() {
    var box = $('filters'); box.textContent = '';
    var rows = S.events.filter(function (r) { return r.kind !== 'marker'; });
    box.hidden = !rows.length;
    if (!rows.length) return;
    var t = teams();
    function chip(label, on, count, onclick, cls) {
      return h('button', { class: 'chip' + (cls ? ' ' + cls : ''), 'aria-pressed': String(on), onclick: onclick }, label, h('b', { text: String(count) }));
    }
    function teamChip(ti) {
      var n = rows.filter(function (r) { return r.team === ti; }).length;
      var c = chip(h('span', { class: 'dot t' + ti }), ui.teams.indexOf(ti) >= 0, n, function () { toggle(ui.teams, ti); }, 'team s' + ti);
      c.insertBefore(h('span', { class: 'cn', text: t[ti].name }), c.lastChild);
      return c;
    }
    function toneChip(key, label) {
      var n = rows.filter(function (r) { return (ui.teams.length ? ui.teams.indexOf(r.team) >= 0 : true) && toneOfRow(r) === key; }).length;
      return chip(label, ui.tones.indexOf(key) >= 0, n, function () { toggle(ui.tones, key); }, key);
    }
    /* home far left, away far right, tone in the middle */
    [teamChip(0), toneChip('pos', 'Positive'), toneChip('neg', 'Negative'), teamChip(1)].forEach(function (c) { box.appendChild(c); });
  }
  function toggle(list, v) {
    var i = list.indexOf(v);
    if (i >= 0) list.splice(i, 1); else list.push(v);
    renderLog(); renderFilters();
  }
  function shortName(n) { return String(n || '').replace(/^(\p{Lu}\.\s*)+/u, '') || n; }
  function pickPlayer(ti, p) {
    whoInp.value = p.name; comp.whoRef = { type: 'player', teamIdx: ti, name: p.name, number: p.number }; ensureStamp(); whatInp.focus();
  }
  function renderSides() {
    var t = teams(), m = match();
    var counts = L.countBy(S.events, function (r) { return r.kind === 'player' ? r.team + ':' + r.number : null; });
    ['home', 'away'].forEach(function (id, ti) {
      var box = $(id); box.textContent = '';
      if (!m) { box.appendChild(h('div', { class: 'ghost' }, h('span', { class: 'dot t' + ti }), h('span', { text: ti ? 'Away lineup' : 'Home lineup' }))); return; }
      var team = t[ti];
      box.appendChild(h('div', { class: 'sidehead' },
        h('div', { class: 'tname' }, h('span', { class: 'dot t' + ti }), h('span', { class: 'nm', text: team.name }), team.formation ? h('span', { class: 'form', text: team.formation }) : null),
        h('button', { class: 'btn sm quiet', text: 'Import', onclick: openImport })));
      if (ui.loading[m.id] && !team.players.length) { box.appendChild(h('div', { class: 'ghost loading' }, h('span', { class: 'spin sm' }), h('span', { text: 'Reading lineup\u2026' }))); return; }
      if (!team.players.length) { box.appendChild(h('div', { class: 'noline' }, h('button', { class: 'btn sm', text: 'Import lineups', onclick: openImport }))); return; }
      var starters = team.players.filter(function (p) { return p.starter; }), bench = team.players.filter(function (p) { return !p.starter; });
      var placed = L.layout(starters), placedSet = placed.map(function (x) { return x.player; });
      var pitch = h('div', { class: 'pitch s' + ti }, h('div', { class: 'mk half' }), h('div', { class: 'mk circle' }), h('div', { class: 'mk box' }), h('div', { class: 'mk six' }));
      placed.forEach(function (x) {
        var p = x.player, n = counts[ti + ':' + p.number];
        var el = h('button', { class: 'pp', title: p.name + (p.position ? ' \u00b7 ' + p.position : ''), style: 'left:' + x.x + '%;top:' + x.y + '%', onclick: function () { pickPlayer(ti, p); } },
          h('span', { class: 'disc', text: String(p.number) }, n ? h('span', { class: 'cnt', text: String(n) }) : null),
          h('span', { class: 'pn', text: shortName(p.name) }));
        pitch.appendChild(el);
      });
      box.appendChild(pitch);
      function list(label, players) {
        if (!players.length) return;
        box.appendChild(h('div', { class: 'grp label', text: label }));
        players.forEach(function (p) {
          var n = counts[ti + ':' + p.number];
          box.appendChild(h('button', { class: 'pl', onclick: function () { pickPlayer(ti, p); } },
            h('span', { class: 'n', text: String(p.number) }), h('span', { text: p.name }), n ? h('span', { class: 'k', text: String(n) }) : h('span')));
        });
      }
      list('Starting, no position', starters.filter(function (p) { return placedSet.indexOf(p) < 0; }));
      list('Bench', bench);
    });
  }
  /* Fixed number hotkeys. Plain numbers work when no box has the cursor; hold Option (Alt) while typing. */
  var EVENT_KEYS = [['1', 'goal', 'Goal'], ['2', 'own goal', 'Own goal'], ['3', 'red card', 'Red card'], ['4', 'penalty conceded', 'Penalty conceded']];
  function clockKey(kind) {
    var m = match(), step = m && !m.ended_at ? L.nextStep(m.periods || {}, { et: m.has_et, pens: m.has_pens }) : null;
    return step && step.action === kind ? step : null;
  }
  /* What 5 and 6 will do next, even while they can't be pressed yet, so the labels read ahead. */
  function peekLabels(m) {
    var o = { et: m.has_et, pens: m.has_pens }, p = JSON.parse(JSON.stringify(m.periods || {}));
    var start = null, end = null;
    for (var i = 0; i < 4 && (!start || !end); i++) {
      var st = L.nextStep(p, o);
      if (!st) break;
      if (st.action === 'start') { if (!start) start = st.label; p[st.key] = { ko: 0 }; }
      else { if (!end) end = st.label; p[st.key].ended = true; }
    }
    return { start: start, end: end };
  }
  function renderHotbar() {
    var bar = $('hotbar'), m = match(); bar.textContent = '';
    bar.hidden = !m || !!m.ended_at;
    if (bar.hidden) return;
    function key(n, label, cls, disabled) {
      return h('button', { class: 'hkb' + (cls ? ' ' + cls : ''), 'data-key': n, disabled: !!disabled, title: 'Key ' + n, onclick: function () { runHotkey(n); } },
        h('kbd', { text: n }), h('span', { text: label }));
    }
    EVENT_KEYS.forEach(function (k) { bar.appendChild(key(k[0], k[2])); });
    var peek = peekLabels(m), start = clockKey('start'), end = clockKey('end');
    bar.appendChild(key('5', start ? start.label : peek.start || 'Match over', start ? 'go' : '', !start));
    if (!end && canEnd(m)) bar.appendChild(key('6', ui.endArmed ? 'Confirm end' : 'End session', 'endsess' + (ui.endArmed ? ' armed' : '')));
    else bar.appendChild(key('6', end ? end.label : peek.end || 'Half time', end ? 'stop' : '', !end));
  }
  function runHotkey(n) {
    if (!match()) return;
    var b = document.querySelector('.hkb[data-key="' + n + '"]');
    if (b) { b.classList.add('hit'); setTimeout(function () { b.classList.remove('hit'); }, 180); }
    var ev = EVENT_KEYS.filter(function (k) { return k[0] === n; })[0];
    if (ev) { fireHotkey(ev[1]); return; }
    if (n === '5' && clockKey('start')) doStep();
    if (n === '6') { if (clockKey('end')) doStep(); else if (canEnd(match())) endSession(); }
  }
  function renderTop() {
    var m = match();
    $('board').hidden = !m;
    document.querySelector('.composer').hidden = !m || !!m.ended_at;
    if (!m) { $('matchName').textContent = 'No match'; $('matchComp').textContent = ''; document.title = 'Match Logger'; return; }
    var sc = L.scoreOf(S.events), was = m.score || {};
    /* keep the saved score in step with the log so the match list can show it */
    if (['h', 'a', 'ph', 'pa'].some(function (k) { return (was[k] || 0) !== sc[k]; })) { m.score = sc; saveMatch(m); }
    $('matchComp').textContent = [m.competition, fmtDate(m.created_at)].filter(Boolean).join(' \u00b7 ');
    $('matchName').textContent = m.home + ' v ' + m.away;
    $('bHome').textContent = m.home; $('bAway').textContent = m.away; $('bScore').textContent = L.scoreText(sc);
    document.title = m.home + ' ' + L.scoreText(sc) + ' ' + m.away + ' \u00b7 Match Logger';
  }
  function renderAll() { applyColors(); renderTop(); renderStep(); renderFilters(); renderLog(); renderSides(); renderHotbar(); renderStamp(); tick(); }

  /* ================= modal + drawer ================= */
  function openModal(title, body, footer) {
    var m = $('modal'); m.textContent = ''; m.style.width = ''; m.style.overflow = ''; m.ondragover = m.ondragleave = m.ondrop = null;
    m.appendChild(h('div', { class: 'mh' }, h('h2', { text: title }), h('button', { class: 'btn sm quiet', text: 'Close', onclick: closeModal })));
    m.appendChild(body);
    if (footer) { var f = h('div', { class: 'mf' }); footer.forEach(function (b) { f.appendChild(b); }); m.appendChild(f); }
    $('modalScrim').hidden = false;
  }
  function closeModal() { $('modalScrim').hidden = true; clearShots(); }

  function openSettings() { renderSettings(); $('settingsScrim').hidden = false; }
  function closeSettings() { $('settingsScrim').hidden = true; renderAll(); }
  function renderSettings() {
    var d = $('settings'), st = settings(), m = match(); d.textContent = '';
    d.appendChild(h('div', { class: 'mh' }, h('h2', { text: 'Settings' }), h('button', { class: 'btn sm quiet', text: 'Done', onclick: closeSettings })));

    // account
    var nm = h('input', { value: S.profile.display_name || '', 'aria-label': 'Name', placeholder: 'Name' });
    var bc = h('select', { 'aria-label': 'Broadcaster' });
    ['', 'Premier League Studios', 'TNT Sports', 'Sky Sports', 'BBC', 'ITV', 'Amazon Prime Video', 'Other'].forEach(function (o) { bc.appendChild(h('option', { value: o, text: o || 'Broadcaster' })); });
    bc.value = S.profile.broadcaster || '';
    function saveProfile() { S.profile.display_name = nm.value.trim(); S.profile.broadcaster = bc.value; setSettings({}); }
    nm.addEventListener('change', saveProfile); bc.addEventListener('change', saveProfile);
    d.appendChild(h('div', { class: 'sec' }, h('div', { class: 'label', text: 'Account' }), nm, bc,
      h('div', { class: 'line' }, h('span', { class: 'mono', style: 'color:var(--muted);font-size:13px', text: S.email }),
        h('button', { class: 'btn sm', text: 'Sign out', onclick: function () { closeSettings(); sb.auth.signOut(); } }))));

    // tags
    var tags = allTags();
    var add = h('input', { placeholder: 'Add a tag', 'aria-label': 'Add a tag', autocomplete: 'off' });
    add.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      var v = L.canonicalTag(add.value, tags);
      if (v && !tags.some(function (t) { return L.norm(t.name) === L.norm(v); })) { setSettings({ customTags: settings().customTags.concat([v]) }); renderSettings(); }
    });
    var tsec = h('div', { class: 'sec' }, h('div', { class: 'label', text: 'Tags' }), add);
    tags.forEach(function (t) {
      var sel = h('select', { 'aria-label': 'Merge ' + t.name + ' into' }, h('option', { value: '', text: 'Merge into' }));
      tags.forEach(function (o) { if (o.name !== t.name) sel.appendChild(h('option', { value: o.name, text: o.name })); });
      sel.addEventListener('change', function () {
        if (!sel.value) return;
        var to = sel.value, from = t.name;
        S.events.forEach(function (r) { if (L.norm(r.what) === L.norm(from)) { r.what = to; queue('events', 'up', r.id, r); } });
        var s2 = settings();
        setSettings({
          customTags: s2.customTags.filter(function (n) { return L.norm(n) !== L.norm(from); }),
          removedTags: s2.removedTags.concat([from]),
          keys: s2.keys.map(function (k) { return L.norm(k.tag) === L.norm(from) ? { key: k.key, tag: to } : k; })
        });
        writeCache(); renderSettings();
      });
      tsec.appendChild(h('div', { class: 'tagrow' }, h('span', { text: t.name }), h('span', { class: 'n', text: t.uses ? String(t.uses) : '' }), sel, h('span')));
    });
    d.appendChild(tsec);

    // match
    if (m) {
      var hn = h('input', { value: m.home, 'aria-label': 'Home team' }), an = h('input', { value: m.away, 'aria-label': 'Away team' });
      function ren() { m.home = hn.value.trim() || 'Home'; m.away = an.value.trim() || 'Away'; saveMatch(m); renderTop(); }
      hn.addEventListener('change', ren); an.addEventListener('change', ren);
      function lu(i) { m.lineups = Array.isArray(m.lineups) ? m.lineups : [{ players: [] }, { players: [] }]; m.lineups[i] = m.lineups[i] || { players: [] }; return m.lineups[i]; }
      function cs(i, label) { return colorSlider(teamCt(m, i), label, function (t) { lu(i).ct = t; applyColors(); }, function () { saveMatch(m); renderAll(); }); }
      d.appendChild(h('div', { class: 'sec' }, h('div', { class: 'label', text: 'This match' }), h('div', { class: 'two', style: 'gap:8px' }, hn, an),
        h('div', { class: 'two', style: 'gap:8px' }, cs(0, 'Home team colour'), cs(1, 'Away team colour')),
        compFields(m, function () { saveMatch(m); }),
        offsetField(m),
        h('div', null, twoStep('Delete match', function () {
          S.matches = S.matches.filter(function (x) { return x.id !== m.id; });
          queue('matches', 'del', m.id);
          closeSettings(); switchMatch(S.matches[0] ? S.matches[0].id : null);
        }))));
    }
    d.appendChild(h('div', { class: 'ver', text: 'Version ' + APP_VERSION }));
  }

  function offsetField(m) {
    var sel = h('select', { 'aria-label': 'Timecode offset' });
    for (var hr = -12; hr <= 14; hr++) {
      sel.appendChild(h('option', { value: String(hr * 60), text: hr === 0 ? 'Laptop time (no offset)' : (hr > 0 ? '+' : '−') + Math.abs(hr) + ' hour' + (Math.abs(hr) > 1 ? 's' : '') }));
    }
    var cur = String(m.tc_offset_min || 0);
    if (!sel.querySelector('option[value="' + cur + '"]')) sel.appendChild(h('option', { value: cur, text: (m.tc_offset_min > 0 ? '+' : '') + m.tc_offset_min + ' minutes' }));
    sel.value = cur;
    sel.addEventListener('change', function () {
      var next = Number(sel.value) || 0, delta = (next - (m.tc_offset_min || 0)) * 60;
      /* kick-off times live in timecode, so move them with the offset to keep match minutes right */
      Object.keys(m.periods || {}).forEach(function (k) { if (m.periods[k] && m.periods[k].ko != null) m.periods[k].ko = ((m.periods[k].ko + delta) % 86400 + 86400) % 86400; });
      m.tc_offset_min = next; saveMatch(m); tick();
    });
    return h('div', { style: 'display:grid;gap:6px' }, h('span', { class: 'label', text: 'Timecode' }), sel);
  }

  /* ================= lineup import ================= */
  var MAX_SHOTS = 4;
  var imp = { step: 'input', draft: null, shots: [], text: '' };
  function clearShots() { (imp.shots || []).forEach(function (s) { URL.revokeObjectURL(s.url); }); imp.shots = []; }
  function openImport() { clearShots(); imp = { step: 'input', draft: null, shots: [], text: '' }; renderImport(); }
  function addImages(files) {
    var list = Array.prototype.filter.call(files || [], function (f) { return f && /^image\//.test(f.type); });
    if (!list.length) return;
    var room = MAX_SHOTS - imp.shots.length;
    if (list.length > room) toast('Up to ' + MAX_SHOTS + ' screenshots');
    list.slice(0, Math.max(0, room)).forEach(function (f) { imp.shots.push({ blob: f, url: URL.createObjectURL(f) }); });
    renderImport();
  }
  function removeShot(i) { URL.revokeObjectURL(imp.shots[i].url); imp.shots.splice(i, 1); renderImport(); }
  function useDraft(parsed) {
    var t = teams();
    if (!parsed || !parsed.teams || !parsed.teams.some(function (x) { return x.players && x.players.length; })) { toast('No players found'); return false; }
    imp.draft = [0, 1].map(function (i) {
      var x = parsed.teams[i] || { name: t[i].name, players: [] };
      return { name: x.name || t[i].name, formation: String(x.formation || t[i].formation || ''), players: (x.players || []).map(function (p) {
        var pos = String(p.position || '').toUpperCase();
        return { number: p.number == null ? '' : String(p.number), name: String(p.name || ''), starter: p.starter !== false, position: L.POSITIONS.indexOf(pos) >= 0 ? pos : '' };
      }) };
    });
    imp.step = 'review'; renderImport(); return true;
  }
  function shrink(shot) {
    return new Promise(function (res, rej) {
      var img = new Image();
      img.onload = function () {
        var s = Math.min(1, 1800 / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        res(c.toDataURL('image/jpeg', 0.88).split(',')[1]);
      };
      img.onerror = rej; img.src = shot.url;
    });
  }
  /* Sends screenshots to the reader; resolves to {teams:[...]} or throws an Error whose message is a short code. */
  async function fetchLineups(shots) {
    var images = await Promise.all(shots.map(shrink));
    var r = await sb.functions.invoke('read-lineup', { body: { images: images, type: 'image/jpeg' } });
    var out = r.data;
    if (r.error) { try { out = await r.error.context.json(); } catch (e) { out = { error: 'failed' }; } }
    if (out && out.error) throw new Error(out.error);
    return out;
  }
  function readErrorText(e) {
    var c = e && e.message;
    return c === 'no_key' ? 'Screenshot reading needs the Anthropic key in Supabase' : c === 'rate_limited' ? 'Busy, try again in a moment' : 'Could not read that screenshot';
  }
  /* Puts read lineups on a match. Team names only change when asked (import) or when the AP left them blank (new match). */
  function applyLineups(m, lu, nameMode) {
    var old = Array.isArray(m.lineups) ? m.lineups : [];
    m.lineups = lu.map(function (t, i) { return { ct: old[i] && old[i].ct, formation: t.formation, players: t.players }; });
    if (nameMode === 'always' || nameMode && nameMode.blankHome) m.home = lu[0].name || m.home;
    if (nameMode === 'always' || nameMode && nameMode.blankAway) m.away = lu[1].name || m.away;
    saveMatch(m);
  }
  /* Reads in the background; the lineup panels show a loading state until it lands. src: {shots} or {parsed} or {promiseOf: fn returning parsed}. */
  async function loadLineups(m, getParsed, nameMode, cleanup) {
    ui.loading[m.id] = true; if (S.matchId === m.id) renderSides();
    try {
      var lu = lineupsFromParsed(await getParsed());
      if (!lu) toast('No players found'); else applyLineups(m, lu, nameMode);
    } catch (e) { toast(readErrorText(e)); }
    delete ui.loading[m.id]; if (cleanup) cleanup();
    if (S.matchId === m.id) renderAll();
  }
  async function readScreenshot(btn) {
    if (!imp.shots.length) return;
    btn.disabled = true; btn.textContent = 'Reading\u2026';
    try {
      var out = await fetchLineups(imp.shots);
      if (useDraft(out)) return;
    } catch (e) { toast(readErrorText(e)); }
    btn.disabled = false; btn.textContent = 'Read';
  }
  /* Parsed reader output to the stored shape: [{name, formation, players:[{number,name,starter,position}]}] x2, or null if no players. */
  function lineupsFromParsed(parsed) {
    if (!parsed || !parsed.teams || !parsed.teams.some(function (x) { return x.players && x.players.length; })) return null;
    return [0, 1].map(function (i) {
      var x = parsed.teams[i] || { players: [] };
      return { name: String(x.name || ''), formation: String(x.formation || ''), players: (x.players || []).filter(function (p) { return p && String(p.name || '').trim(); }).map(function (p) {
        var pos = String(p.position || '').toUpperCase(), st = p.starter !== false;
        return { number: Number(p.number) || 0, name: String(p.name).trim(), starter: st, position: st && L.POSITIONS.indexOf(pos) >= 0 ? pos : '' };
      }) };
    });
  }
  function renderImport() {
    if (imp.step === 'input') {
      var ta = h('textarea', { class: 'ta', placeholder: 'Paste the team sheet', 'aria-label': 'Team sheet text', spellcheck: 'false' });
      ta.value = imp.text; ta.addEventListener('input', function () { imp.text = ta.value; });
      var file = h('input', { type: 'file', accept: 'image/*', multiple: true, id: 'impFile', style: 'position:absolute;left:-9999px' });
      file.addEventListener('change', function () { addImages(file.files); file.value = ''; });
      var drop;
      if (!imp.shots.length) {
        drop = h('label', { class: 'drop', for: 'impFile' }, h('span', { text: 'Drop, paste or choose screenshots (up to ' + MAX_SHOTS + ')' }));
      } else {
        drop = h('div', { class: 'drop shots' });
        imp.shots.forEach(function (s, i) {
          drop.appendChild(h('div', { class: 'shot' }, h('img', { src: s.url, alt: 'Screenshot ' + (i + 1) }),
            h('button', { class: 'shotx', 'aria-label': 'Remove screenshot ' + (i + 1), text: '\u00d7', onclick: function () { removeShot(i); } })));
        });
        if (imp.shots.length < MAX_SHOTS) drop.appendChild(h('label', { class: 'shot add', for: 'impFile', text: '+ Add' }));
      }
      ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
      ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
      drop.addEventListener('drop', function (e) { addImages(e.dataTransfer.files); });
      var readBtn = h('button', { class: 'btn primary', text: 'Read' });
      readBtn.addEventListener('click', function () {
        var m = match(); if (!m) return;
        if (imp.shots.length) {
          /* copies, because closing this pop-up releases its screenshot links */
          var shots = imp.shots.map(function (x) { return { blob: x.blob, url: URL.createObjectURL(x.blob) }; });
          closeModal();
          loadLineups(m, function () { return fetchLineups(shots); }, 'always', function () { shots.forEach(function (x) { URL.revokeObjectURL(x.url); }); });
        } else if (ta.value.trim()) {
          var parsed = L.parseLineup(ta.value); closeModal();
          loadLineups(m, function () { return Promise.resolve(parsed); }, 'always');
        } else toast('Paste the team sheet or add a screenshot');
      });
      openModal('Import lineups', h('div', { class: 'mb' }, h('div', { class: 'two' }, ta, h('div', null, drop, file))),
        [readBtn]);
      setTimeout(function () { ta.focus(); }, 0);
      return;
    }
    var cols = h('div', { class: 'two' });
    imp.draft.forEach(function (t, ti) {
      var col = h('div');
      var nm = h('input', { value: t.name, 'aria-label': 'Team name', style: 'height:36px;padding:0 10px;flex:1;min-width:0;font-weight:600;margin-bottom:8px' });
      nm.addEventListener('input', function () { t.name = nm.value; });
      var fm = h('input', { value: t.formation, 'aria-label': 'Formation', placeholder: '4-3-3', class: 'mono', style: 'height:36px;padding:0 8px;width:84px;margin-bottom:8px' });
      fm.addEventListener('input', function () { t.formation = fm.value.trim(); });
      col.appendChild(h('div', { style: 'display:flex;align-items:center;gap:8px' }, h('span', { class: 'dot t' + ti }), nm, fm));
      var list = h('div');
      (function draw() {
        list.textContent = '';
        t.players.forEach(function (p, pi) {
          var no = h('input', { value: p.number, inputmode: 'numeric', 'aria-label': 'Shirt number', class: 'mono' });
          var na = h('input', { value: p.name, 'aria-label': 'Player name' });
          var st = h('select', { 'aria-label': 'Position or bench' });
          L.POSITIONS.forEach(function (x) { st.appendChild(h('option', { value: x, text: x })); });
          st.appendChild(h('option', { value: 'XI', text: 'Starting' })); st.appendChild(h('option', { value: 'BENCH', text: 'Bench' }));
          st.value = !p.starter ? 'BENCH' : p.position || 'XI';
          no.addEventListener('input', function () { p.number = no.value.replace(/\D/g, ''); });
          na.addEventListener('input', function () { p.name = na.value; });
          st.addEventListener('change', function () { p.starter = st.value !== 'BENCH'; p.position = L.POSITIONS.indexOf(st.value) >= 0 ? st.value : ''; });
          list.appendChild(h('div', { class: 'rt' }, no, na, st, h('button', { class: 'del', 'aria-label': 'Remove player', text: '\u00d7', onclick: function () { t.players.splice(pi, 1); draw(); } })));
        });
        list.appendChild(h('button', { class: 'btn sm quiet', text: '+ Player', onclick: function () { t.players.push({ number: '', name: '', starter: false }); draw(); } }));
      })();
      col.appendChild(list); cols.appendChild(col);
    });
    openModal('Check lineups', h('div', { class: 'mb' }, cols), [
      h('button', { class: 'btn quiet', text: 'Back', onclick: function () { imp.step = 'input'; renderImport(); } }),
      h('button', { class: 'btn primary', text: 'Save', onclick: function () {
        var m = match(); if (!m) return;
        var oldLu = Array.isArray(m.lineups) ? m.lineups : [];
        m.lineups = imp.draft.map(function (t, ti) {
          return { ct: oldLu[ti] && oldLu[ti].ct, formation: t.formation || '', players: t.players.filter(function (p) { return p.name.trim(); }).map(function (p) { return { number: Number(p.number) || 0, name: p.name.trim(), starter: p.starter, position: p.starter ? p.position || '' : '' }; }) };
        });
        m.home = imp.draft[0].name.trim() || m.home; m.away = imp.draft[1].name.trim() || m.away;
        saveMatch(m); closeModal(); renderAll(); whoInp.focus();
      } })]);
  }

  /* ================= global wiring ================= */
  function overlayOpen() { return !$('settingsScrim').hidden || !$('modalScrim').hidden; }
  function bindGlobal() {
    $('authForm').addEventListener('submit', submitAuth);
    $('matchBtn').addEventListener('click', function (e) { e.stopPropagation(); if ($('matchPop').hidden) { closePops(); openMatchPop(); } else closePops(); });
    document.addEventListener('mousedown', function (e) { if (!e.target.closest('.pop') && !e.target.closest('#matchBtn')) closePops(); });
    $('settingsBtn').addEventListener('click', openSettings);
    $('settingsScrim').addEventListener('mousedown', function (e) { if (e.target === $('settingsScrim')) closeSettings(); });
    $('modalScrim').addEventListener('mousedown', function (e) { if (e.target === $('modalScrim')) closeModal(); });
    $('search').addEventListener('input', renderLog);
    document.addEventListener('paste', function (e) {
      if ($('modalScrim').hidden || imp.step !== 'input') return;
      var f = e.clipboardData && e.clipboardData.files;
      if (f && f.length && /^image\//.test(f[0].type)) { e.preventDefault(); addImages(f); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (!$('modalScrim').hidden) { closeModal(); return; }
        if (!$('settingsScrim').hidden) { closeSettings(); return; }
        if (!$('matchPop').hidden) { closePops(); return; }
      }
      if (!S.uid || e.metaKey || e.ctrlKey || overlayOpen()) return;
      var t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      /* 1-6 are always hotkeys, also while typing a name or description; only clip boxes and the filter take digits */
      var digit = (e.code || '').match(/^(?:Digit|Numpad)([1-6])$/);
      var takesDigits = t && (t === $('search') || t === $('evs') || (t.classList && t.classList.contains('evs')));
      if (digit && !e.shiftKey && (e.altKey || !takesDigits)) { e.preventDefault(); runHotkey(digit[1]); return; }
      if (e.altKey || typing) return;
      /* a letter with no box selected starts typing a name */
      if (e.key.length === 1 && /\p{L}/u.test(e.key)) {
        e.preventDefault(); whoInp.focus(); whoInp.value += e.key; whoInp.dispatchEvent(new Event('input')); return;
      }
      if (e.key === '/') { e.preventDefault(); $('search').focus(); return; }
      if (e.key === 'Enter' && !(t && t.tagName === 'BUTTON')) { e.preventDefault(); whoInp.focus(); return; }
    });
    window.addEventListener('resize', closePops);
  }

  /* ================= boot ================= */
  bindComposer(); bindGlobal(); renderAuth();
  setInterval(tick, 100);
  sb.auth.getSession().then(function (r) { onSession(r.data.session); });
  sb.auth.onAuthStateChange(function (_ev, session) { setTimeout(function () { onSession(session); }, 0); });
})();
