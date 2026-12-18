(function () {
  'use strict';
  var L = window.Logic, CFG = window.MATCH_LOGGER_CONFIG;
  var $ = function (id) { return document.getElementById(id); };
  var sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey);

  var TAG_GROUPS = [
    ['Match events', ['goal', 'yellow card', 'red card', 'substitution', 'penalty', 'injury']],
    ['In possession', ['good chance', 'good cross', 'good finish', 'good combination']],
    ['Out of possession', ['good press', 'good block', 'defensive shape']],
    ['Transitions', ['counter-press', 'counter-attack', 'lost ball in bad area']],
    ['Set pieces', ['corner', 'free kick', 'throw-in', 'set piece routine']],
    ['General', ['good save', 'big mistake', 'tactical note']]
  ];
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
  var ui = { noClip: false, tag: null, flash: null };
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
    return [{ name: m.home, players: (lu[0] && lu[0].players) || [] }, { name: m.away, players: (lu[1] && lu[1].players) || [] }];
  }
  function saveMatch(m) {
    m.updated_at = new Date().toISOString();
    queue('matches', 'up', m.id, { id: m.id, user_id: S.uid, home: m.home, away: m.away, lineups: m.lineups, periods: m.periods, created_at: m.created_at, updated_at: m.updated_at });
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
    sw.appendChild(document.createTextNode(up ? 'Have an account? ' : 'New here? '));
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
    S.matchId = c.matchId && S.matches.some(function (m) { return m.id === c.matchId; }) ? c.matchId : (S.matches[0] && S.matches[0].id) || null;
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
        if (!S.matches.some(function (x) { return x.id === S.matchId; })) S.matchId = S.matches[0] ? S.matches[0].id : null;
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
    clearComposer(); ui.tag = null; ui.noClip = false;
    writeCache(); renderAll(); tick();
    pullEvents().then(function () { writeCache(); renderAll(); });
  }
  function newMatch(home, away) {
    var m = { id: uuid(), user_id: S.uid, home: home || 'Home', away: away || 'Away', lineups: [{ players: [] }, { players: [] }], periods: {}, created_at: new Date().toISOString() };
    S.matches.unshift(m); saveMatch(m); switchMatch(m.id);
  }
  function openNewMatch() {
    var hm = h('input', { id: 'nmHome', placeholder: 'Home team', autocomplete: 'off' });
    var aw = h('input', { id: 'nmAway', placeholder: 'Away team', autocomplete: 'off' });
    function go() { newMatch(hm.value.trim(), aw.value.trim()); closeModal(); $('who').focus(); }
    [hm, aw].forEach(function (i) { i.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); go(); } }); });
    openModal('New match', h('div', { class: 'mb', style: 'max-width:420px' }, hm, aw),
      [h('button', { class: 'btn quiet', text: 'Cancel', onclick: closeModal }), h('button', { class: 'btn primary', text: 'Create', onclick: go })]);
    $('modal').style.width = 'min(460px,calc(100% - 32px))';
    hm.focus();
  }
  function placePop(pop, anchor) {
    var r = anchor.getBoundingClientRect();
    pop.style.top = (r.bottom + 6) + 'px';
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
  }
  function closePops() { $('clockPop').hidden = true; $('matchPop').hidden = true; }
  function openMatchPop() {
    var pop = $('matchPop'); pop.textContent = '';
    var list = h('div', { class: 'mlist' });
    S.matches.forEach(function (m) {
      list.appendChild(h('button', { class: 'mrow' + (m.id === S.matchId ? ' on' : ''), onclick: function () { closePops(); switchMatch(m.id); $('who').focus(); } },
        h('span', { text: m.home + ' v ' + m.away }), h('span', { class: 'd', text: fmtDate(m.created_at) })));
    });
    pop.appendChild(list);
    pop.appendChild(h('div', { style: 'padding:6px 4px 2px' }, h('button', { class: 'btn sm', text: 'New match', onclick: function () { closePops(); openNewMatch(); } })));
    pop.hidden = false; placePop(pop, $('matchBtn'));
  }

  /* ================= clock ================= */
  function tick() {
    var m = match(), c = m ? L.tcAt(m.periods || {}, Date.now()) : null;
    if (!c) {
      $('tcNow').textContent = '--:--:--:--'; $('tcNow').className = 'tc idle';
      $('minNow').textContent = ''; $('perNow').textContent = m ? 'Set kickoff' : '';
      return;
    }
    $('tcNow').textContent = L.fmtTC(c.tc); $('tcNow').className = 'tc';
    $('minNow').textContent = L.minuteInfo(c.key, c.tc, c.ko).label;
    $('perNow').textContent = L.periodDef(c.key).short;
  }
  function openClockPop() {
    var m = match();
    if (!m) { openNewMatch(); return; }
    m.periods = m.periods || {};
    var pop = $('clockPop'); pop.textContent = '';
    var firstEmpty = null;
    L.PERIODS.forEach(function (p) {
      var cur = m.periods[p.key];
      var inp = h('input', { placeholder: 'HH:MM:SS:FF', 'aria-label': p.label + ' timecode', autocomplete: 'off', inputmode: 'numeric' });
      if (!cur && !firstEmpty) firstEmpty = inp;
      function go() {
        var tc = L.parseTC(inp.value);
        if (tc == null) { inp.style.borderColor = 'var(--bad)'; inp.focus(); return; }
        m.periods[p.key] = { ko: cur ? cur.ko : tc, refTc: tc, refAt: Date.now() };
        saveMatch(m); tick(); openClockPop();
        if (!cur) { closePops(); $('who').focus(); }
      }
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      pop.appendChild(h('div', { class: 'prow' },
        h('div', null, p.label, cur ? h('span', { class: 'ko', text: 'KO ' + L.fmtTC(cur.ko) }) : null),
        inp,
        h('button', { class: cur ? 'btn sm' : 'btn sm primary', text: cur ? 'Re-sync' : 'Kick off', onclick: go }),
        cur ? h('button', { class: 'btn sm quiet', text: 'Clear', onclick: function () { delete m.periods[p.key]; saveMatch(m); tick(); openClockPop(); } }) : h('span')));
    });
    pop.hidden = false; placePop(pop, $('clockBtn'));
    (firstEmpty || pop.querySelector('input')).focus();
  }

  /* ================= tags ================= */
  function allTags() {
    var st = settings(), uses = L.countBy(S.events, function (r) { return L.norm(r.what); });
    var removed = st.removedTags.map(L.norm), out = [], seen = {};
    function add(name, group) {
      var n = L.norm(name);
      if (!n || seen[n] || removed.indexOf(n) >= 0) return;
      seen[n] = 1; out.push({ name: name, group: group, uses: uses[n] || 0 });
    }
    TAG_GROUPS.forEach(function (g) { g[1].forEach(function (n) { add(n, g[0]); }); });
    st.customTags.forEach(function (n) { add(n, 'Custom'); });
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
    if (comp.stamp) {
      el.className = 'stamp on';
      el.appendChild(document.createTextNode(L.fmtTC(comp.stamp.tc)));
      el.appendChild(h('small', { text: comp.stamp.minLabel }));
    } else {
      el.className = 'stamp';
      el.appendChild(document.createTextNode('--:--:--:--'));
      el.appendChild(h('small', { text: '\u00a0' }));
    }
  }
  function ensureStamp() {
    if (!comp.stamp) { var m = match(); comp.stamp = m ? L.stampAt(m.periods || {}, Date.now()) : null; }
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
    var who = resolveWho(whoText), stp = comp.stamp || L.stampAt(m.periods || {}, Date.now());
    var ev = {
      id: uuid(), match_id: m.id, user_id: S.uid,
      tc: stp ? stp.tc : null, period: stp ? stp.period : null, min_label: stp ? stp.minLabel : '-', min_val: stp ? stp.minVal : null,
      who: who.who, kind: who.kind, team: who.team, number: who.number,
      what: what, evs: evsInp.value.trim(), created_at: new Date().toISOString()
    };
    S.events.push(ev); ui.flash = ev.id;
    queue('events', 'up', ev.id, ev); writeCache();
    clearComposer(); renderAll(); whoInp.focus(); $('log').scrollTop = 0;
  }
  function fireHotkey(tag) {
    if (!match()) return;
    ensureStamp(); whatInp.value = tag; whatMenu.hide(); whoInp.focus();
    var b = document.querySelector('.hkb[data-tag="' + CSS.escape(tag) + '"]');
    if (b) { b.classList.add('hit'); setTimeout(function () { b.classList.remove('hit'); }, 180); }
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
    if (ui.noClip) list = list.filter(function (r) { return !r.evs; });
    if (ui.tag) list = list.filter(function (r) { return L.norm(r.what) === L.norm(ui.tag); });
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
      box.appendChild(h('div', { class: 'blank' }, h('button', { class: 'btn primary', text: 'New match', onclick: openNewMatch })));
      return;
    }
    var rows = visible();
    if (!S.events.length) { box.appendChild(h('div', { class: 'blank', text: 'Nothing logged yet' })); return; }
    if (!rows.length) { box.appendChild(h('div', { class: 'blank', text: 'No rows match' })); return; }
    rows.forEach(function (r) {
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
      var evs = h('input', { class: 'evs' + (r.evs ? ' has' : ''), value: r.evs, placeholder: '\u2013', 'aria-label': 'EVS clip number', inputmode: 'numeric', autocomplete: 'off' });
      evs.addEventListener('change', function () {
        r.evs = evs.value.trim(); evs.classList.toggle('has', !!r.evs);
        queue('events', 'up', r.id, r); writeCache(); renderFilters();
        if (ui.noClip && r.evs) renderLog();
      });
      evs.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === 'Escape') evs.blur(); });
      box.appendChild(h('div', { class: 'lr' + (ui.flash === r.id ? ' new' : '') },
        h('div', { class: 'c-tc' + (r.tc == null ? ' none' : ''), text: L.fmtTC(r.tc) }),
        h('div', { class: 'c-min', text: r.min_label }),
        whoCell,
        r.what ? h('button', { class: 'tag', text: r.what, onclick: function () { ui.tag = ui.tag && L.norm(ui.tag) === L.norm(r.what) ? null : r.what; renderLog(); renderFilters(); } }) : h('span'),
        evs,
        h('button', { class: 'del', 'aria-label': 'Delete row', text: '\u00d7', onclick: function () { deleteEvent(r); } })));
    });
    ui.flash = null;
  }
  function renderFilters() {
    var box = $('filters'); box.textContent = '';
    box.hidden = !S.events.length;
    if (!S.events.length) return;
    var noClip = S.events.filter(function (r) { return !r.evs; }).length;
    box.appendChild(h('button', { class: 'chip', 'aria-pressed': String(ui.noClip), onclick: function () { ui.noClip = !ui.noClip; renderLog(); renderFilters(); } }, 'No clip', h('b', { text: String(noClip) })));
    box.appendChild(h('span', { class: 'sep' }));
    var counts = {}, names = {};
    S.events.forEach(function (r) { if (!r.what) return; var n = L.norm(r.what); counts[n] = (counts[n] || 0) + 1; names[n] = r.what; });
    Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a] || a.localeCompare(b); }).forEach(function (n) {
      var on = !!ui.tag && L.norm(ui.tag) === n;
      box.appendChild(h('button', { class: 'chip', 'aria-pressed': String(on), onclick: function () { ui.tag = on ? null : names[n]; renderLog(); renderFilters(); } }, names[n], h('b', { text: String(counts[n]) })));
    });
  }
  function renderLineups() {
    var box = $('lineups'); box.textContent = '';
    var t = teams(), has = t[0].players.length || t[1].players.length;
    $('importBtn').hidden = !match();
    if (!match()) return;
    var counts = L.countBy(S.events, function (r) { return r.kind === 'player' ? r.team + ':' + r.number : null; });
    t.forEach(function (team, ti) {
      var wrap = h('div', { class: 'team' }, h('div', { class: 'tname' }, h('span', { class: 'dot t' + ti }), team.name));
      function group(label, list) {
        if (!list.length) return;
        wrap.appendChild(h('div', { class: 'grp label', text: label }));
        list.forEach(function (p) {
          var n = counts[ti + ':' + p.number];
          wrap.appendChild(h('button', { class: 'pl', onclick: function () {
            whoInp.value = p.name; comp.whoRef = { type: 'player', teamIdx: ti, name: p.name, number: p.number }; ensureStamp(); whatInp.focus();
          } }, h('span', { class: 'n', text: String(p.number) }), h('span', { text: p.name }), n ? h('span', { class: 'k', text: String(n) }) : h('span')));
        });
      }
      group('Starting', team.players.filter(function (p) { return p.starter; }));
      group('Bench', team.players.filter(function (p) { return !p.starter; }));
      if (has) box.appendChild(wrap);
    });
  }
  function renderHotbar() {
    var st = settings(), bar = $('hotbar'); bar.textContent = '';
    bar.hidden = !st.hotkeys;
    if (!st.hotkeys) return;
    st.keys.forEach(function (k) {
      if (k.key && k.tag) bar.appendChild(h('button', { class: 'hkb', 'data-tag': k.tag, onclick: function () { fireHotkey(k.tag); } }, h('kbd', { text: k.key }), k.tag));
    });
  }
  function renderTop() {
    var m = match();
    $('matchName').textContent = m ? m.home + ' v ' + m.away : 'No match';
    document.title = m ? m.home + ' v ' + m.away + ' \u00b7 Match Logger' : 'Match Logger';
  }
  function renderAll() { renderTop(); renderFilters(); renderLog(); renderLineups(); renderHotbar(); renderStamp(); tick(); }

  /* ================= modal + drawer ================= */
  function openModal(title, body, footer) {
    var m = $('modal'); m.textContent = ''; m.style.width = '';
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

    // hotkeys
    var sw = h('input', { type: 'checkbox', class: 'switch', id: 'hkOn', 'aria-label': 'Hotkeys' });
    sw.checked = st.hotkeys;
    sw.addEventListener('change', function () { setSettings({ hotkeys: sw.checked }); renderSettings(); renderHotbar(); });
    var hk = h('div', { class: 'sec' }, h('div', { class: 'line' }, h('span', { class: 'label', text: 'Hotkeys' }), sw));
    if (st.hotkeys) {
      var dl = h('datalist', { id: 'tagList' });
      allTags().forEach(function (t) { dl.appendChild(h('option', { value: t.name })); });
      hk.appendChild(dl);
      st.keys.forEach(function (k, i) {
        var ki = h('input', { maxlength: '1', value: k.key, 'aria-label': 'Key ' + (i + 1) });
        var ti = h('input', { value: k.tag, list: 'tagList', 'aria-label': 'Tag for key ' + (i + 1), autocomplete: 'off' });
        function upd() { var keys = clone(settings().keys); keys[i] = { key: ki.value.trim().toLowerCase().slice(0, 1), tag: ti.value.trim() }; ki.value = keys[i].key; setSettings({ keys: keys }); }
        ki.addEventListener('change', upd); ti.addEventListener('change', upd);
        hk.appendChild(h('div', { class: 'keyrow' }, ki, ti));
      });
    }
    d.appendChild(hk);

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
      d.appendChild(h('div', { class: 'sec' }, h('div', { class: 'label', text: 'This match' }), h('div', { class: 'two', style: 'gap:8px' }, hn, an),
        h('div', null, twoStep('Delete match', function () {
          S.matches = S.matches.filter(function (x) { return x.id !== m.id; });
          queue('matches', 'del', m.id);
          closeSettings(); switchMatch(S.matches[0] ? S.matches[0].id : null);
        }))));
    }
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
      return { name: x.name || t[i].name, players: (x.players || []).map(function (p) { return { number: p.number == null ? '' : String(p.number), name: String(p.name || ''), starter: p.starter !== false }; }) };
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
  async function readScreenshot(btn) {
    if (!imp.shots.length) return;
    btn.disabled = true; btn.textContent = 'Reading\u2026';
    try {
      var images = await Promise.all(imp.shots.map(shrink));
      var r = await sb.functions.invoke('read-lineup', { body: { images: images, type: 'image/jpeg' } });
      var out = r.data;
      if (r.error) {
        try { out = await r.error.context.json(); } catch (e) { out = { error: 'failed' }; }
      }
      if (out && out.error) {
        toast(out.error === 'no_key' ? 'Screenshot reading needs the Anthropic key in Supabase' : out.error === 'rate_limited' ? 'Busy, try again in a moment' : 'Could not read that screenshot');
      } else if (useDraft(out)) return;
    } catch (e) { toast('Could not read that screenshot'); }
    btn.disabled = false; btn.textContent = imp.shots.length > 1 ? 'Read screenshots' : 'Read screenshot';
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
      var readImg = h('button', { class: imp.shots.length ? 'btn primary' : 'btn', text: imp.shots.length > 1 ? 'Read screenshots' : 'Read screenshot', disabled: !imp.shots.length });
      readImg.addEventListener('click', function () { readScreenshot(readImg); });
      openModal('Import lineups', h('div', { class: 'mb' }, h('div', { class: 'two' }, ta, h('div', null, drop, file))),
        [readImg, h('button', { class: imp.shots.length ? 'btn' : 'btn primary', text: 'Read text', onclick: function () { useDraft(L.parseLineup(ta.value)); } })]);
      setTimeout(function () { ta.focus(); }, 0);
      return;
    }
    var cols = h('div', { class: 'two' });
    imp.draft.forEach(function (t, ti) {
      var col = h('div');
      var nm = h('input', { value: t.name, 'aria-label': 'Team name', style: 'height:36px;padding:0 10px;width:100%;font-weight:600;margin-bottom:8px' });
      nm.addEventListener('input', function () { t.name = nm.value; });
      col.appendChild(h('div', { style: 'display:flex;align-items:center;gap:8px' }, h('span', { class: 'dot t' + ti }), nm));
      var list = h('div');
      (function draw() {
        list.textContent = '';
        t.players.forEach(function (p, pi) {
          var no = h('input', { value: p.number, inputmode: 'numeric', 'aria-label': 'Shirt number', class: 'mono' });
          var na = h('input', { value: p.name, 'aria-label': 'Player name' });
          var st = h('select', { 'aria-label': 'Starting or bench' }, h('option', { value: '1', text: 'Starting' }), h('option', { value: '0', text: 'Bench' }));
          st.value = p.starter ? '1' : '0';
          no.addEventListener('input', function () { p.number = no.value.replace(/\D/g, ''); });
          na.addEventListener('input', function () { p.name = na.value; });
          st.addEventListener('change', function () { p.starter = st.value === '1'; });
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
        m.lineups = imp.draft.map(function (t) {
          return { players: t.players.filter(function (p) { return p.name.trim(); }).map(function (p) { return { number: Number(p.number) || 0, name: p.name.trim(), starter: p.starter }; }) };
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
    $('clockBtn').addEventListener('click', function (e) { e.stopPropagation(); if ($('clockPop').hidden) { closePops(); openClockPop(); } else closePops(); });
    document.addEventListener('mousedown', function (e) { if (!e.target.closest('.pop') && !e.target.closest('#matchBtn') && !e.target.closest('#clockBtn')) closePops(); });
    $('settingsBtn').addEventListener('click', openSettings);
    $('importBtn').addEventListener('click', openImport);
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
        if (!$('clockPop').hidden || !$('matchPop').hidden) { closePops(); return; }
      }
      if (!S.uid || e.metaKey || e.ctrlKey || e.altKey || overlayOpen()) return;
      var t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.key === '/') { e.preventDefault(); $('search').focus(); return; }
      if (e.key === 'Enter' && !(t && t.tagName === 'BUTTON')) { e.preventDefault(); whoInp.focus(); return; }
      var st = settings();
      if (st.hotkeys && e.key.length === 1) {
        var k = st.keys.filter(function (x) { return x.key && x.tag && x.key.toLowerCase() === e.key.toLowerCase(); })[0];
        if (k) { e.preventDefault(); fireHotkey(k.tag); }
      }
    });
    window.addEventListener('resize', closePops);
  }

  /* ================= boot ================= */
  bindComposer(); bindGlobal(); renderAuth();
  setInterval(tick, 100);
  sb.auth.getSession().then(function (r) { onSession(r.data.session); });
  sb.auth.onAuthStateChange(function (_ev, session) { setTimeout(function () { onSession(session); }, 0); });
})();
