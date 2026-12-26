(function () {
  'use strict';
  var L = window.Logic, CFG = window.MATCH_LOGGER_CONFIG;
  var $ = function (id) { return document.getElementById(id); };
  /* Links in our emails come back here with the outcome in the address. Read before the sign-in library sees it: a dead link would otherwise also sign this browser out. */
  var linkMsg = '', resetting = /[#&]access_token=/.test(location.hash) && /[#&]type=recovery/.test(location.hash);
  (function () {
    var q = new URLSearchParams(location.hash.slice(1)), bad = q.get('error_code') || q.get('error');
    if (!bad && !q.get('message')) return;
    linkMsg = !bad ? 'Confirmed. Now open the link in your other inbox too.' : bad === 'otp_expired' ? 'That link has expired or was already used. Try signing in, or press Forgot password.' : 'That link did not work. Try again.';
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
  })();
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
  /* Every Undo in the app is this: the same box, 10 seconds, with a line running round it as the countdown.
     Give an anchor element to show it centred at the bottom of that panel instead of the bottom middle. */
  function toast(msg, actionLabel, action, anchor) {
    var t = $('toast'); t.textContent = ''; t.className = 'toast' + (actionLabel ? ' undo' : '');
    t.style.left = t.style.bottom = t.style.maxWidth = '';
    if (anchor) { var r = anchor.getBoundingClientRect(); t.style.left = (r.left + r.width / 2) + 'px'; t.style.bottom = '18px'; t.style.maxWidth = (r.width - 24) + 'px'; }
    if (msg) t.appendChild(h('span', { text: msg }));
    if (actionLabel) {
      t.appendChild(h('button', { text: actionLabel, onclick: function () { t.hidden = true; action(); } }));
      var ns = 'http://www.w3.org/2000/svg', sv = document.createElementNS(ns, 'svg'), rc = document.createElementNS(ns, 'rect');
      sv.setAttribute('class', 'ring'); rc.setAttribute('rx', '8'); rc.setAttribute('pathLength', '100'); sv.appendChild(rc); t.appendChild(sv);
    }
    t.hidden = false; clearTimeout(toast.t);
    toast.t = setTimeout(function () { t.hidden = true; }, actionLabel ? 10000 : 3500);
  }
  function fmtDate(iso) {
    try { return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); } catch (e) { return ''; }
  }

  /* ================= state + local cache ================= */
  var S = { uid: null, email: '', profile: null, matches: [], matchId: null, events: [] };
  var APP_VERSION = 231;  /* whole-number build counter: bump by 1 on every push. Shown as build / 10 (59 = 5.9, 60 = 6.0, 100 = 10.0). */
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
        /* the server holds every log; the laptop only keeps the open match and anything from the last 24 hours, so a dropped connection mid-session loses nothing */
        var cutoff = Date.now() - 864e5, byId = {};
        S.matches.forEach(function (x) { byId[x.id] = x; });
        Object.keys(c.events).forEach(function (id) { var x = byId[id]; if (id !== S.matchId && (!x || Date.parse(x.created_at) < cutoff)) delete c.events[id]; });
        localStorage.setItem(ck(), JSON.stringify(c));
      } catch (e) { /* storage full or blocked */ }
    }, 120);
  }
  function settings() {
    var s = (S.profile && S.profile.settings) || {};
    return {
      theme: s.theme === 'light' || s.theme === 'dark' ? s.theme : '',
      hk: (s.hk && typeof s.hk === 'object') ? s.hk : {},
      hotkeys: !!s.hotkeys,
      useHk: s.useHk !== false,
      keys: Array.isArray(s.keys) ? s.keys : clone(DEFAULT_SETTINGS.keys),
      customTags: Array.isArray(s.customTags) ? s.customTags : [],
      removedTags: Array.isArray(s.removedTags) ? s.removedTags : [],
      gnotes: typeof s.gnotes === 'string' ? s.gnotes : '',  /* general notes from the home screen */
      share: typeof s.share === 'string' ? s.share : '',  /* group last picked in New match */
      tabs: Array.isArray(s.tabs) ? s.tabs : [],  /* order of the Past matches tabs */
      tut: !!s.tut  /* has seen the tutorial */
    };
  }
  /* No saved choice = follow the device (light or dark). Choosing in Settings pins it. */
  function sysTheme() { return 'light'; }  /* the default until someone picks dark */
  function effTheme() { var t = S.profile && S.profile.settings && S.profile.settings.theme; return t === 'light' || t === 'dark' ? t : sysTheme(); }
  function applyTheme(t) {
    var tc = document.querySelector('meta[name=theme-color]'); if (tc) tc.content = t === 'light' ? '#f6f6f5' : '#191919';
    if (t === 'light') document.documentElement.setAttribute('data-theme', 'light'); else document.documentElement.removeAttribute('data-theme');
  }
  /* Phones: the timecode on the sign-in page opens this full-screen clock, for logging on paper. Always sideways: iOS lets no website turn the screen, so an upright page is turned instead (CSS). */
  function openBigTc() {
    if (document.documentElement.classList.contains('bigon')) return;
    var meta = document.querySelector('meta[name=theme-color]'), was = meta && meta.content, root = document.documentElement, dark = root.getAttribute('data-theme') !== 'light', raf, lock = null, open = true;
    try { var kept = localStorage.getItem('ml:bigtc'); if (kept) dark = kept === 'dark'; } catch (e) {}
    if (document.activeElement) document.activeElement.blur();
    var clock = h('div', { class: 'bigt' }), mode = h('button', { type: 'button' }), box = h('div', { class: 'bigtc', role: 'dialog', 'aria-label': 'Timecode' }, h('div', { class: 'bigr' }, h('div', { class: 'bigb' }, mode, h('button', { type: 'button', 'aria-label': 'Exit', title: 'Exit', text: '\u00d7', class: 'bigx', onclick: close })), clock));
    var SUN = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>', MOON = '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>';
    function paint() {
      box.classList.toggle('dark', dark); root.style.background = document.body.style.background = dark ? '#000' : '#f6f6f5'; if (meta) meta.content = dark ? '#000000' : '#f6f6f5';
      mode.setAttribute('aria-label', dark ? 'Light mode' : 'Dark mode');
      mode.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (dark ? SUN : MOON) + '</svg>';
    }
    mode.addEventListener('click', function () { dark = !dark; try { localStorage.setItem('ml:bigtc', dark ? 'dark' : 'light'); } catch (e) {}
      /* iOS reads the colour for the strip with the clock and battery only when a full-screen layer appears. So this one is taken off for a moment, with the new colour already behind it, and put back. */
      box.remove(); paint(); requestAnimationFrame(function () { requestAnimationFrame(function () { if (open) document.body.appendChild(box); }); });
    });
    /* keeps the phone awake; the lock ends whenever the page is left, so it is asked for again on return */
    async function awake() {
      if (!open || document.hidden || !navigator.wakeLock) return;
      try { var l = await navigator.wakeLock.request('screen'); if (open) lock = l; else l.release(); } catch (e) { /* e.g. low power mode */ }
    }
    function run() { clock.textContent = L.fmtTC(L.todTC(Date.now(), tcOff / 60)); raf = requestAnimationFrame(run); }
    function close() {
      open = false; cancelAnimationFrame(raf); document.removeEventListener('visibilitychange', awake); if (lock) lock.release().catch(function () {});
      box.remove(); root.classList.remove('bigon'); root.style.background = document.body.style.background = ''; if (meta) meta.content = was;
    }
    document.addEventListener('visibilitychange', awake); root.classList.add('bigon'); paint(); document.body.appendChild(box); run(); awake();
  }
  function chooseTheme(t) { try { localStorage.setItem('ml:theme', t); } catch (e) {} applyTheme(t); }
  function syncTheme() {
    var t = S.profile && S.profile.settings && S.profile.settings.theme;
    if (t === 'light' || t === 'dark') chooseTheme(t);
    else { try { localStorage.removeItem('ml:theme'); } catch (e) {} applyTheme(sysTheme()); }
  }
  function setSettings(patch) {
    var s = Object.assign(settings(), patch);
    S.profile.settings = s;
    queue('profiles', 'up', S.profile.id, { id: S.profile.id, display_name: S.profile.display_name, settings: s, updated_at: new Date().toISOString() });
    writeCache();
  }
  function match() { return S.matches.filter(function (m) { return m.id === S.matchId; })[0] || null; }
  function teams(past) {
    var m = past || match();
    if (!m) return [{ name: 'Home', players: [] }, { name: 'Away', players: [] }];
    var lu = Array.isArray(m.lineups) ? m.lineups : [];
    return [0, 1].map(function (i) { return { name: i ? m.away : m.home, formation: (lu[i] && lu[i].formation) || '', players: (lu[i] && lu[i].players) || [], subs: (lu[i] && lu[i].subs) || [] }; });
  }
  function saveMatch(m) {
    m.updated_at = new Date().toISOString();
    queue('matches', 'up', m.id, { id: m.id, user_id: S.uid, home: m.home, away: m.away, competition: m.competition || '', has_et: !!m.has_et, has_pens: !!m.has_pens, tc_offset_min: m.tc_offset_min || 0, ended_at: m.ended_at || null, score: m.score || { h: 0, a: 0 }, lineups: m.lineups, periods: m.periods, notes: m.notes || '', group_ids: m.group_ids || [], share_notes: !!m.share_notes, created_at: m.created_at, updated_at: m.updated_at });
    writeCache();
  }

  /* ================= outbox: saves survive a dropped connection ================= */
  var outbox = [], flushing = false, retryT, blockedAt = 0;
  function obKey() { return 'ml:' + S.uid + ':outbox'; }
  function loadOutbox() { try { outbox = JSON.parse(localStorage.getItem(obKey())) || []; } catch (e) { outbox = []; } }
  function saveOutbox() { try { localStorage.setItem(obKey(), JSON.stringify(outbox)); } catch (e) { /* ignore */ } }
  function queue(table, op, id, row) {
    outbox = outbox.filter(function (o) { return !(o.t === table && o.id === id); });
    outbox.push({ t: table, op: op, id: id, row: row || null });
    saveOutbox(); setSync(); flush();
  }
  var syncT = null;
  function setSync(offline) {
    var d = $('sync');
    /* a normal save takes a fraction of a second; only show the amber dot if it is still waiting after 2s */
    clearTimeout(syncT);
    if (!offline && outbox.length && !d.classList.contains('pending')) {
      d.className = 'sync';
      syncT = setTimeout(function () { if (outbox.length && !d.classList.contains('offline')) d.className = 'sync pending'; }, 2000);
    } else d.className = 'sync' + (offline ? ' offline' : outbox.length ? ' pending' : '');
    d.title = offline ? 'Offline: saved on this laptop, will upload when back online' : outbox.length ? 'Saving' : 'Saved';
  }
  function retryable(res) {
    if (!res) return true;
    var s = res.status;
    if (!s || s >= 500 || s === 401 || s === 408 || s === 429) return true;
    return /fetch|network|timeout/i.test((res.error && res.error.message) || '');
  }
  /* One device logs a live match at a time. It reports in every 30s; after 2 quiet minutes another device may resume the match.
     A match is only saved while this device is known to still have it: a check in the last 90s, or a fresh one now. Log rows always upload. */
  var DEV = (function () { var d; try { d = localStorage.getItem('ml:device'); } catch (e) {} if (!d) { d = uuid(); try { localStorage.setItem('ml:device', d); } catch (e) {} } return d; })();
  var lease = { id: null, at: 0 };
  async function pingMatch(id) {
    var t = Date.now(), r = await sb.rpc('match_ping', { mid: id, dev: DEV });
    if (!r.error && r.data && r.data.s === 'ok') lease = { id: id, at: t };
    return r;
  }
  function lostMatch(o, d) { return !!d && (d.s === 'taken' || d.s === 'ended' && d.other && o.op === 'up' && (!o.row.ended_at || Date.parse(o.row.updated_at) < Date.parse(d.u))); }
  async function flush() {
    if (flushing || !S.uid) return;
    flushing = true; clearTimeout(retryT);
    try {
      while (outbox.length) {
        var o = outbox[0], res;
        try {
          if (o.t === 'matches' && !(lease.id === o.id && Date.now() - lease.at < 90000)) {
            var own = await pingMatch(o.id);
            if (own.error && retryable(own)) { setSync(true); retryT = setTimeout(flush, 4000); return; }
            if (lostMatch(o, own.data)) { takenOver(o.id); continue; }
          }
          if (o.op === 'del') res = await sb.from(o.t).delete().eq('id', o.id);
          else res = await sb.from(o.t).upsert(o.row);
        } catch (err) { res = { error: err, status: 0 }; }
        if (res.error && /active_elsewhere|no_sessions/.test(res.error.message || '')) {
          /* nothing is thrown away: the logs wait on this laptop until the other match is ended or a pack is bought */
          setSync(true); retryT = setTimeout(flush, 15000);
          if (!overlayOpen() && Date.now() - blockedAt > 60000) { blockedAt = Date.now(); if (/no_sessions/.test(res.error.message)) openBuy('No sessions left'); else openGuard(flush); }
          return;
        }
        if (res.error) {
          if (retryable(res)) { setSync(true); retryT = setTimeout(flush, 4000); return; }
          toast('Could not save a change: ' + res.error.message);
        }
        /* only what was just sent comes off the list: a newer version added meanwhile stays and goes next */
        var at = outbox.indexOf(o); if (at >= 0) outbox.splice(at, 1); saveOutbox();
      }
      setSync();
    } finally { flushing = false; }
  }
  window.addEventListener('online', flush);

  /* ================= auth ================= */
  /* Set in the page head: tablets log in full, phones only look at past matches, share and manage groups. */
  var TOUCH = document.documentElement.classList.contains('touch'), PHONE = document.documentElement.classList.contains('phone');
  if (TOUCH) (function () {
    var root = document.documentElement, v = window.visualViewport;
    function fit() {
      root.classList.toggle('narrow', window.innerWidth < 960);
      if (!v || v.scale > 1.05) return;
      root.style.setProperty('--vvh', Math.round(v.height) + 'px');  /* what the on-screen keyboard leaves free */
      if (window.scrollY) window.scrollTo(0, 0);
      var a = document.activeElement; if (a && /INPUT|TEXTAREA/.test(a.tagName) && a.closest('.scrim')) a.scrollIntoView({ block: 'nearest' });
    }
    fit(); window.addEventListener('resize', fit); if (v) { v.addEventListener('resize', fit); v.addEventListener('scroll', fit); }
    $('nFoot').textContent = 'Close notes'; $('nFoot').addEventListener('click', function () { closeNotes(); });
  })();
  var authMode = 'in';
  /* Off until launch: switches sign-up from access codes to email confirmation and promo codes. */
  var PAID = !!window.PAID_SIGNUP, PROMO = !!window.PROMO_CODES;  /* the promo code box is off for now */
  /* The link in an invite email opens sign-up with the address filled in; an open invite stands in for the access code. */
  function mailFromUrl() {
    var m = /^#join=([^&]{3,400})$/.exec(location.hash); if (!m) return '';
    try { history.replaceState(null, '', location.pathname + location.search); m = decodeURIComponent(m[1]); } catch (e) { return ''; }
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(m) ? m : '';
  }
  var joinMail = mailFromUrl();
  /* A group link is remembered through sign-up, which may finish in another tab, for up to 7 days. */
  function linkFromUrl() {
    var m = /^#group=([0-9a-f]{32})$/.exec(location.hash); if (!m) return false;
    try { history.replaceState(null, '', location.pathname + location.search); localStorage.setItem('ml:join', JSON.stringify({ t: m[1], at: Date.now() })); } catch (e) {}
    return true;
  }
  function linkToken() { try { var j = JSON.parse(localStorage.getItem('ml:join')); return j && Date.now() - j.at < 7 * 864e5 ? j.t : ''; } catch (e) { return ''; } }
  function dropLink() { try { localStorage.removeItem('ml:join'); } catch (e) {} }
  if (linkFromUrl()) authMode = 'up';
  if (joinMail) { authMode = 'up'; $('aEmail').value = joinMail; }
  function renderAuth() {
    var up = authMode === 'up', ask = authMode === 'forgot', set = authMode === 'reset';
    $('emailRow').hidden = set; $('passRow').hidden = ask; $('aForgot').hidden = authMode !== 'in'; $('passLabel').textContent = set ? 'New password' : 'Password';
    $('authForm').hidden = false; $('inbox').hidden = true;
    $('codeRow').hidden = !up || (PAID ? !PROMO : !!(joinMail || linkToken())); $('nameRow').hidden = !up; $('authTerms').hidden = !(up && PAID);
    if (PAID) $('codeLabel').textContent = 'Promo code (optional)';
    $('authGo').textContent = up ? 'Create account' : ask ? 'Send link' : set ? 'Save password' : 'Sign in';
    $('aPass').autocomplete = up || set ? 'new-password' : 'current-password';
    var sw = $('authSwitch'); sw.textContent = '';
    if (set) return;
    if (ask) { sw.appendChild(h('button', { type: 'button', text: 'Back to sign in', onclick: function () { authMode = 'in'; $('authErr').textContent = ''; renderAuth(); } })); return; }
    sw.appendChild(document.createTextNode(up ? 'Have an account? ' : 'New user? '));
    sw.appendChild(h('button', { type: 'button', text: up ? 'Sign in' : 'Create an account', onclick: function () { authMode = up ? 'in' : 'up'; $('authErr').textContent = ''; renderAuth(); } }));
  }
  function mailBack() { return location.origin + location.pathname; }
  function sendReset(email) { return sb.auth.resetPasswordForEmail(email, { redirectTo: mailBack() }); }
  /* After sign-up: the account works once the link in the email is clicked. The same page follows a forgotten password. */
  function showInbox(email, reset) {
    $('inboxFor').textContent = reset ? 'to choose a new password.' : 'to finish creating your account.';
    $('authForm').hidden = true; $('inbox').hidden = false; $('inboxTo').textContent = email; $('inboxMsg').textContent = '';
    $('inboxBack').onclick = function () { authMode = 'in'; renderAuth(); $('aPass').value = ''; };
    var b = $('inboxAgain'); b.disabled = false;
    b.onclick = async function () {
      b.disabled = true;
      var r = reset ? await sendReset(email) : await sb.auth.resend({ type: 'signup', email: email, options: { emailRedirectTo: mailBack() } });
      $('inboxMsg').textContent = r.error ? 'Could not send. Try again in a minute.' : 'Sent again';
      setTimeout(function () { b.disabled = false; }, 60000);
    };
  }
  var PASS_SHORT = 'Use at least 6 characters for the password.';
  function mailOk(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e); }
  /* The server's own wording is written for developers. */
  function authWhy(e) {
    var m = (e && e.message) || '', c = (e && e.code) || '';
    return /rate_limit/.test(c) || /rate limit|only request this/i.test(m) ? 'Too many tries. Wait a minute and try again.' : c === 'same_password' || /different from the old/i.test(m) ? 'That is already your password.'
      : c === 'email_exists' || /already.*registered/i.test(m) ? 'Another account uses that email.' : c === 'weak_password' ? PASS_SHORT : /fetch|network|timeout/i.test(m) ? 'Check your connection and try again.' : /email/i.test(c + m) && /invalid|valid/i.test(c + m) ? 'Invalid email' : 'That did not work. Try again.';
  }
  async function submitAuth(e) {
    e.preventDefault();
    var email = $('aEmail').value.trim(), pass = $('aPass').value, err = $('authErr'), go = $('authGo');
    err.textContent = '';
    if (authMode === 'forgot') {
      if (!mailOk(email)) { err.textContent = 'Enter your email.'; return; }
      go.disabled = true;
      try { var f = await sendReset(email); if (f.error) err.textContent = authWhy(f.error); else showInbox(email, true); } catch (x) { err.textContent = authWhy(x); } finally { go.disabled = false; }
      return;
    }
    if (authMode === 'reset') {
      if (pass.length < 6) { err.textContent = PASS_SHORT; return; }
      go.disabled = true;
      try {
        var n = await sb.auth.updateUser({ password: pass }); if (n.error) { err.textContent = authWhy(n.error); return; }
        resetting = false; authMode = 'in'; $('aPass').value = ''; var now = await sb.auth.getSession(); onSession(now.data.session); toast('Password changed');
      } catch (x) { err.textContent = authWhy(x); } finally { go.disabled = false; }
      return;
    }
    if (!email || !pass) { err.textContent = 'Enter your email and password.'; return; }
    go.disabled = true;
    try {
      if (authMode === 'up') {
        var first = $('aFirst').value.trim(), last = $('aLast').value.trim();
        if (!first || !last) { err.textContent = 'Enter your first and last name.'; return; }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { err.textContent = 'Invalid email'; return; }
        var code = PAID && !PROMO ? '' : $('aCode').value.trim().toUpperCase();
        if (!code && !PAID && !joinMail && !linkToken()) { err.textContent = 'Enter your access code.'; return; }
        if (pass.length < 6) { err.textContent = PASS_SHORT; return; }
        var r = await sb.auth.signUp({ email: email, password: pass, options: { data: { access_code: PAID ? undefined : code, promo_code: PAID ? code : undefined, join_token: linkToken() || undefined, display_name: first + ' ' + last }, emailRedirectTo: location.origin + location.pathname } });
        if (r.error && (joinMail || linkToken()) && !PAID && /database error|access_code/i.test(r.error.message)) { var viaLink = !joinMail; joinMail = ''; dropLink(); renderAuth(); err.textContent = viaLink ? 'That link no longer works. Enter an access code.' : 'No open invite for this email. Enter an access code.'; $('aCode').focus(); return; }
        if (r.error) { err.textContent = /database error|access_code/i.test(r.error.message) ? (PAID ? (code ? 'Invalid promo code' : 'Could not create the account. Try again.') : 'Invalid access code') : /email/i.test(r.error.message) && /valid|format/i.test(r.error.message) ? 'Invalid email' : r.error.message; return; }
        if (!r.data.session) {
          if (r.data.user && r.data.user.identities && !r.data.user.identities.length) { err.textContent = 'An account with this email already exists.'; return; }
          showInbox(email); return;
        }
      } else {
        var r2 = await sb.auth.signInWithPassword({ email: email, password: pass });
        if (r2.error && /not confirmed/i.test(r2.error.message)) { showInbox(email); return; }
        if (r2.error) { err.style.color = ''; err.textContent = r2.error.message === 'Invalid login credentials' ? 'Wrong email or password.' : r2.error.message; }
      }
    } finally { go.disabled = false; }
  }

  /* Signs out this browser only. If the server refuses (the login was already ended elsewhere) or is out of reach, the saved login is cleared here anyway. */
  async function signOut() {
    var r; try { r = await sb.auth.signOut({ scope: 'local' }); } catch (e) { r = { error: e }; }
    if (!r || !r.error) return;
    try { Object.keys(localStorage).forEach(function (k) { if (/^sb-.+-auth-token/.test(k)) localStorage.removeItem(k); }); } catch (e) {}
    if (navigator.onLine) location.reload(); else onSession(null);  /* offline the page could not load again */
  }
  /* Signing out by hand: what is still waiting is uploaded first, then the matches and notes leave this browser. go: runs just before the sign-in page shows. */
  async function leave(btn, go) {
    if (btn) { btn.disabled = true; btn.textContent = 'Signing out\u2026'; }
    if (notesOpen()) closeNotes();
    flush();
    for (var i = 0; i < 60 && outbox.length && (flushing || i < 2); i++) await new Promise(function (r) { setTimeout(r, 100); });
    if (btn) { btn.disabled = false; btn.textContent = btn.dataset.t || 'Sign out'; }
    if (!outbox.length) return forget(true, go);
    var n = outbox.length;
    openModal(n === 1 ? '1 change hasn\u2019t been saved yet' : n + ' changes haven\u2019t been saved yet', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'Connect to the internet to save ' + (n === 1 ? 'it' : 'them') + ' before you sign out.' })),
      [h('button', { class: 'btn', text: 'Sign out anyway', onclick: function () { forget(!outbox.length, go); } }), h('button', { class: 'btn primary', text: 'Stay signed in', onclick: closeModal })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  /* saved: everything is on the server, so this browser's copy goes. Otherwise it stays here and uploads at the next sign-in. */
  async function forget(saved, go) {
    var id = S.uid, live = S.matchId;
    if (!saved) { writeCache(); await new Promise(function (r) { setTimeout(r, 200); }); }
    clearTimeout(cacheT); clearTimeout(notesT); clearTimeout(retryT);
    if (saved) try {
      ['ml:groups:' + id, usageKey(), obKey(), ck()].forEach(function (k) { localStorage.removeItem(k); });
      if (live) localStorage.setItem(ck(), JSON.stringify({ matchId: live }));  /* only which match was open, so signing in again goes back to it */
    } catch (e) {}
    S.uid = null; S.matches = []; S.events = []; S.matchId = null; outbox = []; groups = []; grpLogs = {}; evMem = {}; evLoading = {}; idle = [];
    closeModal(); $('settingsScrim').hidden = true; $('aPass').value = ''; $('aEmail').value = ''; authMode = 'in';
    if (go) go();
    await signOut();
  }
  async function onSession(session) {
    if (session && resetting) { authMode = 'reset'; $('app').hidden = true; $('auth').hidden = false; renderAuth(); $('aPass').focus(); return; }
    if (session && S.uid === session.user.id) S.email = session.user.email || S.email;
    if (linkMsg) { var said = linkMsg; linkMsg = ''; if (session || /^Confirmed/.test(said)) toast(session ? said.split('. Try')[0] : said); else setTimeout(function () { $('authErr').textContent = said; }, 0); }
    if (!session) {
      S.uid = null; document.title = 'Timecode'; $('app').hidden = true; $('auth').hidden = false; renderAuth(); $(authMode === 'up' ? 'aFirst' : 'aEmail').focus();
      return;
    }
    if (S.uid === session.user.id) return;
    S.uid = session.user.id; S.email = session.user.email || ''; homeTab = 'mine'; grpQ = ''; grpLogs = {}; groups = readGroups(); invites = []; sentTo = {}; grpBack = null;
    $('auth').hidden = true; $('app').hidden = false;
    loadOutbox();
    var c = readCache();
    S.profile = c.profile || { id: S.uid, display_name: '', settings: {} };
    syncTheme();
    S.matches = c.matches || [];
    /* Only a match that is still being logged can be the open one. A finished match goes back to the start screen (review it from Settings > Past matches). */
    S.matchId = liveMatchId(c.matchId) || (PHONE || 'matchId' in c ? null : ((S.matches.filter(function (m) { return !m.ended_at; })[0] || {}).id || null));
    S.events = (c.events && c.events[S.matchId]) || [];
    renderAll(); $('who').focus();
    fetchUsage(); paidReturn();
    flush();
    await pull(); if (S.uid !== session.user.id) return;
    if (!match() && !PHONE && c.matchId && !c.matches && liveMatchId(c.matchId)) switchMatch(c.matchId);
    if (match()) beat(); else fetchIdle();
    S.metaLink = !settings().tut && session.user.user_metadata && session.user.user_metadata.join_token || '';
    try { if (S.metaLink && localStorage.getItem('ml:joined') === S.metaLink) S.metaLink = ''; } catch (e) {}
    await fetchGroups(); await checkLink(); await fetchInvites(); await fetchShared();
    if (S.uid === session.user.id && !settings().tut && !match() && !PHONE) { if ($('modalScrim').hidden) openTutorial(true); else tutAfter = true; }  /* an invite comes first */
  }

  /* ================= account: email, password, delete ================= */
  function openAccount() {
    function row(label, value, go) { return h('div', { class: 'grow' }, h('span', { class: 'gc', text: label }), h('span', { class: 'gn', text: value, title: value }), go && h('button', { class: 'btn sm', text: 'Change', 'aria-label': 'Change ' + label.toLowerCase(), onclick: go })); }
    openModal('Account', h('div', { class: 'mb accl' }, h('div', { class: 'glist' }, row('Email', S.email), row('Password', '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022', changePass))),
      [h('button', { class: 'btn danger', style: 'margin-right:auto', text: 'Delete account', onclick: dropAccount }), h('button', { class: 'btn primary', text: 'Done', onclick: closeModal })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  /* Every change asks for the current password first. fields: [id, label, type, autocomplete]; run gets the values and returns an error text or nothing. */
  function accountForm(title, note, fields, word, danger, run) {
    var err = h('div', { class: 'err', role: 'alert' }), inps = fields.map(function (f) { return h('input', { type: f[2], id: f[0], autocomplete: f[3], spellcheck: 'false' }); });
    var go = h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), type: 'submit', form: 'accForm', text: word });
    var body = h('form', { class: 'mb accf', id: 'accForm', novalidate: true, onsubmit: async function (e) {
      e.preventDefault(); if (go.disabled) return; err.textContent = '';
      var v = inps.map(function (i) { return i.type === 'email' ? i.value.trim().toLowerCase() : i.value; }), at = inps[0];
      go.disabled = true;
      try { err.textContent = await run(v) || ''; } catch (x) { err.textContent = authWhy(x); }
      go.disabled = false; if (err.textContent && at.isConnected) at.focus();
    } }, note ? h('p', { text: note }) : null);
    fields.forEach(function (f, i) { body.appendChild(h('div', null, h('div', { class: 'label' }, h('label', { for: f[0], text: f[1] })), inps[i])); });
    body.appendChild(err);
    openModal(title, body, [h('button', { class: 'btn backb', type: 'button', text: 'Back', onclick: openAccount }), go]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))'; inps[0].focus();
  }
  async function wrongPass(p) {
    if (!p) return 'Enter your password.';
    var r = await sb.auth.signInWithPassword({ email: S.email, password: p });
    return !r.error ? '' : /invalid login|invalid_credentials/i.test(r.error.message + r.error.code) ? 'Wrong password.' : authWhy(r.error);
  }
  function changePass() {
    accountForm('Change password', '', [['acPass', 'Current password', 'password', 'current-password'], ['acNew', 'New password', 'password', 'new-password']], 'Save', false, async function (v) {
      if (v[0] && v[1].length < 6) return PASS_SHORT;
      var w = await wrongPass(v[0]); if (w) return w;
      var r = await sb.auth.updateUser({ password: v[1] }); if (r.error) return authWhy(r.error);
      closeModal(); toast('Password changed');
    });
  }
  function dropAccount() {
    var own = groups.filter(function (g) { return g.owner && g.members.length > 1; }).map(function (g) { return g.name; }), cr = credits();
    var note = 'All your matches, logs and notes will be deleted, also for anyone you shared them with. ' +
      (own.length ? (own.length > 2 ? 'The ' + own.length + ' groups you own' : own.join(' and ')) + ' will be deleted for everyone. ' : '') +
      (cr && cr.left > 0 ? 'You will lose your ' + cr.left + ' unused session' + (cr.left === 1 ? '' : 's') + '. ' : '') + 'This action cannot be undone.';
    accountForm('Delete account', note, [['acPass', 'Password', 'password', 'current-password']], 'Send code', true, async function (v) {
      return await sendCode(v[0]) || dropCode(v[0]);
    });
  }
  /* The server checks the password and emails the code. Returns an error text or nothing. */
  async function sendCode(pass) {
    if (!pass) return 'Enter your password.';
    var r = await sb.functions.invoke('delete-code', { body: { password: pass } }), e = r.error ? 'failed' : r.data && r.data.error;
    return !e ? '' : e === 'wrong_password' ? 'Wrong password.' : e === 'wait' ? 'Wait a minute before asking for another code.' : e === 'limit' ? 'Too many codes today. Try again tomorrow.' : 'The code could not be sent. Try again.';
  }
  function dropCode(pass) {
    accountForm('Delete account', 'Enter the 6-digit code we sent to ' + S.email + '. This action cannot be undone.', [['acCode', 'Code', 'text', 'one-time-code']], 'Delete account', true, async function (v) {
      var code = v[0].replace(/\D/g, ''); if (code.length !== 6) return 'Enter the 6-digit code.';
      var r = await sb.rpc('delete_account_with_code', { code: code }); if (r.error) return authWhy(r.error);
      if (r.data === 'wrong') return 'Wrong code.';
      if (r.data !== 'ok') return 'That code no longer works. Press Send again.';
      var id = S.uid; clearTimeout(retryT); clearTimeout(cacheT); clearTimeout(notesT); outbox = []; S.uid = null; S.matches = []; S.events = []; S.matchId = null;
      try { Object.keys(localStorage).forEach(function (k) { if (k.indexOf('ml:') === 0 && k.indexOf(id) >= 0) localStorage.removeItem(k); }); } catch (e) {}
      closeModal(); $('settingsScrim').hidden = true; await signOut(); toast('Account deleted');
    });
    var inp = $('acCode'); inp.inputMode = 'numeric'; inp.maxLength = 6; inp.classList.add('acode');
    inp.addEventListener('input', function () { inp.value = inp.value.replace(/\D/g, ''); });
    var again = h('button', { class: 'btn quiet', type: 'button', style: 'margin-right:auto', text: 'Send again', onclick: async function () { again.disabled = true; var e = await sendCode(pass); again.disabled = false; toast(e || 'New code sent'); } });
    $('modal').querySelector('.mf').prepend(again);
  }

  function pendingIds(table) {
    var up = {}, del = {};
    outbox.forEach(function (o) { if (o.t === table) (o.op === 'del' ? del : up)[o.id] = o; });
    return { up: up, del: del };
  }
  async function pull() {
    try {
      var p = await sb.from('profiles').select('*').eq('id', S.uid).maybeSingle();
      if (!p.error && p.data && !pendingIds('profiles').up[S.uid]) S.profile = p.data; syncTheme();
      var m = await sb.from('matches').select('*').order('created_at', { ascending: false });
      if (!m.error) {
        var pm = pendingIds('matches'), local = {};
        S.matches.forEach(function (x) { local[x.id] = x; });
        var list = m.data.filter(function (x) { return !pm.del[x.id]; }).map(function (x) { return pm.up[x.id] ? local[x.id] || x : x; });
        S.matches.forEach(function (x) { if (pm.up[x.id] && !list.some(function (y) { return y.id === x.id; })) list.unshift(x); });
        S.matches = list.sort(function (a, b) { return b.created_at.localeCompare(a.created_at); });
        if (S.matchId && !liveMatchId(S.matchId)) S.matchId = null;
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
  function usageKey() { return 'ml:usage:' + S.uid; }
  function readUsageCache() { try { return JSON.parse(localStorage.getItem(usageKey())); } catch (e) { return null; } }
  async function fetchUsage() {
    try {
      var r = await sb.functions.invoke('admin-stats', { body: {} });
      if (r && !r.error && r.data && r.data.ok) { var was = (readUsageCache() || {}).admin; try { localStorage.setItem(usageKey(), JSON.stringify(r.data)); } catch (e) {} if (was !== r.data.admin) { if (!match()) renderHome(); document.title = tabTitle(); } return r.data; }
    } catch (e) { /* offline */ }
    return null;
  }
  function liveMatchId(id) { if (PHONE) return null; var m = id && S.matches.filter(function (x) { return x.id === id; })[0]; return m && !m.ended_at ? m.id : null; }
  function switchMatch(id) {
    if (S.matchId) { delete evMem[S.matchId]; delete evLoading[S.matchId]; } if (id) { delete evMem[id]; delete evLoading[id]; }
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
    [0, 1].forEach(function (i) { var c = ctColor(teamCt(m, i)); st.setProperty(i ? '--away' : '--home', c); st.setProperty(i ? '--away-ink' : '--home-ink', inkFor(c)); });
  }
  /* white numbers on dark team colours, dark numbers on light ones */
  function inkFor(c) {
    var mm = /hsl\(([\d.]+),([\d.]+)%,([\d.]+)%\)/.exec(c); if (!mm) return '#0b0e11';
    var hh = +mm[1] / 360, ss = +mm[2] / 100, ll = +mm[3] / 100;
    function f(n) { var k = (n + hh * 12) % 12, a = ss * Math.min(ll, 1 - ll); return ll - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); }
    function lin(v) { return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    var lum = 0.2126 * lin(f(0)) + 0.7152 * lin(f(8)) + 0.0722 * lin(f(4));
    return lum < 0.15 ? '#ffffff' : '#0b0e11';
  }
  function colorSlider(t0, label, onInput, onChange) {
    var t = t0, tr = h('div', { class: 'tr' }), th = h('div', { class: 'knob' });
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
    var m = { id: d.id || uuid(), user_id: S.uid, home: d.home || 'Home', away: d.away || 'Away', competition: d.competition || '', has_et: !!d.has_et, has_pens: !!d.has_pens,
      lineups: [0, 1].map(function (i) { var l = d.lineups && d.lineups[i]; return { players: l ? l.players : [], formation: l ? l.formation : '', ct: (d.ct || DEF_CT)[i] }; }), periods: {}, group_ids: d.group_ids || [], share_notes: !!d.share_notes, created_at: new Date().toISOString() };
    S.matches.unshift(m); saveMatch(m); switchMatch(m.id);
    return m;
  }
  /* ================= session packs ================= */
  /* The server sends `credits` only to accounts on paid plans, so everything here stays hidden for everyone else. */
  var PACKS = [{ n: 50, p: 10.99 }, { n: 100, p: 12.99 }, { n: 250, p: 16.99 }];
  function credits() { return (readUsageCache() || {}).credits || null; }
  function openBuy(title) {
    var pick = 100, opts = h('div', { class: 'packs', role: 'radiogroup', 'aria-label': 'Pack' });
    PACKS.forEach(function (k) {
      opts.appendChild(h('label', { class: 'pack' }, h('input', { type: 'radio', name: 'pack', value: String(k.n), checked: k.n === pick, onchange: function () { pick = k.n; } }),
        h('b', { text: String(k.n) }), h('span', { text: 'sessions' }), h('strong', { text: '\u00a3' + k.p.toFixed(2) })));
    });
    var ok = h('input', { type: 'checkbox', id: 'buyOk' });
    var go = h('button', { class: 'btn primary', text: 'Continue to payment', disabled: true, onclick: async function () {
      go.disabled = true; go.textContent = 'Opening\u2026';
      try {
        var r = await sb.functions.invoke('create-checkout', { body: { sessions: pick, consent: true } });
        if (r && !r.error && r.data && /^https:\/\/checkout\.stripe\.com\//.test(r.data.url)) { location.href = r.data.url; return; }
      } catch (e) { /* fall through */ }
      go.disabled = !ok.checked; go.textContent = 'Continue to payment'; toast('Could not open the payment page. Try again.');
    } });
    ok.addEventListener('change', function () { go.disabled = !ok.checked; });
    openModal(title || 'Buy sessions', h('div', { class: 'mb buyb' }, opts,
      h('div', { class: 'buyval', text: 'One-off payment. Sessions are valid for 12 months.' }),
      h('label', { class: 'buyok', for: 'buyOk' }, ok, h('span', null, 'I agree to the ', h('a', { href: 'terms.html', target: '_blank', rel: 'noopener', text: 'Terms of Service' }), ', including immediate access to my sessions and losing my 14-day right to cancel once I use one.'))),
      [h('button', { class: 'btn backb', text: 'Back', onclick: closeModal }), go]);
    $('modal').classList.add('buym');
  }
  /* Back from Stripe's payment page: the payment is checked straight away rather than waiting for Stripe's own message. */
  async function paidReturn() {
    var q = /[?&]paid=(cs_[A-Za-z0-9_]+)/.exec(location.search); if (!q) return;
    history.replaceState(null, '', location.pathname);
    var n = 0;
    for (var i = 0; i < 4 && !n; i++) {
      if (i) await new Promise(function (r) { setTimeout(r, 2000); });
      try { var r = await sb.functions.invoke('stripe-webhook', { body: { type: 'checkout.session.completed', data: { object: { id: q[1] } } } }); if (!r.error && r.data && r.data.ok) n = r.data.sessions; } catch (e) { /* try again */ }
    }
    toast(n ? n + ' sessions added' : 'Your sessions will appear once the payment is confirmed');
    fetchUsage(); if (n) flush();
  }
  /* One live match per account. A match is on another device if it is live on the server and not one this laptop is holding. */
  async function otherLive() {
    try {
      var r = await sb.from('matches').select('id,ended_at').eq('user_id', S.uid), mine = pendingIds('matches');
      if (r.error) return false;
      return r.data.some(function (x) { return !x.ended_at && x.id !== S.matchId && !mine.up[x.id] && !mine.del[x.id]; });
    } catch (e) { return false; }
  }
  function openGuard(after) {
    var go = h('button', { class: 'btn danger', text: 'End match', onclick: async function () {
      go.disabled = true;
      var ok = false; try { var r = await sb.rpc('end_live_matches'); ok = !r.error; } catch (e) { /* offline */ }
      if (!ok) { go.disabled = false; toast('Could not end it. Check your connection and try again.'); return; }
      closeModal(); blockedAt = 0; fetchUsage(); await pull(); after();
    } });
    openModal('Account active on another device', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'End that session to start logging on this device.' })),
      [h('button', { class: 'btn quiet', text: 'Cancel', onclick: closeModal }), go]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  /* While logging: notice when this match has been ended from another device. */
  async function checkEnded() {
    var id = S.matchId; if (!id || !credits() || document.hidden || flushing) return;
    try {
      var r = await sb.from('matches').select('id,closed_remote').eq('id', id).maybeSingle();
      if (r.error || !r.data || !r.data.closed_remote || S.matchId !== id) return;
      await flush(); S.matches.forEach(function (x) { if (x.id === id) x.ended_at = x.ended_at || new Date().toISOString(); });
      switchMatch(null); await pull();
      openModal('Match ended on another device', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'Your logs are in Past matches.' })), [h('button', { class: 'btn primary', text: 'OK', onclick: closeModal })]);
      $('modal').style.width = 'min(420px,calc(100% - 32px))';
    } catch (e) { /* offline */ }
  }
  /* The match was resumed on another device while this one was off or offline. */
  function takenOver(id) {
    var open = S.matchId === id; if (open) closeNotes();
    outbox = outbox.filter(function (o) { return !(o.t === 'matches' && o.id === id); }); saveOutbox();
    if (!open) return;
    $('settingsScrim').hidden = true; switchMatch(null); setTimeout(pull, 0);
    openModal('Match continued on another device', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'Everything logged here is saved in the match.' })), [h('button', { class: 'btn primary', text: 'OK', onclick: closeModal })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  async function beat() {
    var id = S.matchId; if (!id || !S.uid) return;
    try {
      var r = await pingMatch(id), d = r.data; if (r.error || !d || S.matchId !== id) return;
      if (d.s === 'taken') { takenOver(id); flush(); return; }
      /* rows the previous device could only upload later */
      if (d.s === 'ok' && d.n > S.events.length && !outbox.length && !$('log').contains(document.activeElement)) { await pullEvents(); if (S.matchId === id) { writeCache(); renderAll(); } }
    } catch (e) { /* offline */ }
  }
  var idle = [];
  async function fetchIdle() {
    if (!S.uid || match() || PHONE) return;
    var uid = S.uid, r; try { r = await sb.rpc('idle_matches'); } catch (e) { return; }
    if (r.error || !Array.isArray(r.data) || S.uid !== uid || match()) return;
    var had = idle.join(); idle = r.data;
    if (idle.some(function (id) { return !S.matches.some(function (m) { return m.id === id && !m.ended_at; }); })) await pull();
    else if (idle.join() !== had && !document.querySelector('.prow.asking')) renderHome();
  }
  /* Start screen: picks up matches added, changed or deleted on another device. Only ids and times are compared, the full list loads when something differs. */
  var syncing = false;
  function homeBusy() { return !S.uid || match() || document.hidden || overlayOpen() || outbox.length || document.querySelector('.prow.asking'); }
  async function syncHome() {
    if (syncing || homeBusy()) return; syncing = true;
    try {
      var uid = S.uid, r = await sb.from('matches').select('id,updated_at').order('created_at', { ascending: false });
      if (r.error || !Array.isArray(r.data) || S.uid !== uid || homeBusy()) return;
      var here = {}, there = {}, diff = [];
      S.matches.forEach(function (m) { here[m.id] = Date.parse(m.updated_at); });
      r.data.forEach(function (m) { there[m.id] = 1; if (here[m.id] !== Date.parse(m.updated_at)) diff.push(m.id); });
      if (!diff.length && !S.matches.some(function (m) { return !there[m.id]; })) return;
      diff.forEach(function (id) { delete evMem[id]; delete evLoading[id]; });
      var hs = $('homeScr'), top = hs.scrollTop; await pull(); hs.scrollTop = top;
    } catch (e) { /* offline */ } finally { syncing = false; }
  }
  async function resumeMatch(id, btn) {
    btn.disabled = true; var r; try { r = await sb.rpc('match_resume', { mid: id, dev: DEV }); } catch (e) { r = { error: e }; }
    btn.disabled = false; if (match()) return;
    if (r.error || !r.data) {
      var why = (r.error && r.error.message) || ''; toast(/still_active/.test(why) ? 'Still being logged on another device' : /match_ended|no_match/.test(why) ? 'This match has ended' : 'Check your connection and try again.');
      idle = []; await pull(); fetchIdle(); return;
    }
    lease = { id: id, at: Date.now() - 1000 }; idle = idle.filter(function (x) { return x !== id; });
    S.matches = S.matches.map(function (m) { return m.id === id ? r.data : m; }); if (!S.matches.some(function (m) { return m.id === id; })) S.matches.unshift(r.data);
    switchMatch(id); $('who').focus();
  }
  function openNewMatch() {
    var cr = credits(); if (cr && cr.left <= 0) { openBuy('No sessions left'); return; }
    if (cr) otherLive().then(function (o) { if (o) openGuard(openNewMatch); });
    var d = { id: uuid(), competition: '', has_et: false, has_pens: false, ct: DEF_CT.slice(), shots: [], read: { status: 'idle' } };
    var hm = h('input', { id: 'nmHome', placeholder: 'Home team', autocomplete: 'off' });
    var aw = h('input', { id: 'nmAway', placeholder: 'Away team', autocomplete: 'off' });
    function go() {
      if (!d.competition) { toast('Enter the competition'); return; }
      if (d.shareBad && d.shareBad()) { toast('Choose a group, or untick Share logs'); return; }
      d.home = hm.value.trim(); d.away = aw.value.trim();
      var blank = { blankHome: !d.home, blankAway: !d.away }, rd = d.read, shots = d.shots.slice();
      var m = newMatch(d); closeModal(); $('who').focus();
      if (credits()) setTimeout(fetchUsage, 3000);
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
        zone.appendChild(h('span', { class: 'dz1', text: TOUCH ? 'Add lineup screenshots' : 'Drop lineup screenshots here' }));
        zone.appendChild(h('span', { class: 'dz2', text: TOUCH ? 'Tap to choose photos' : 'Or click to upload files' }));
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
      var wait = 2000 - (Date.now() - (d.shownAt || 0));
      if ((r.status === 'reading' || r.status === 'done') && wait > 0) { line = h('span', { class: 'dz2 busy' }, h('span', { class: 'spin sm' }), 'Reading lineups\u2026'); clearTimeout(d.doneT); d.doneT = setTimeout(drawZone, wait + 20); }
      else if (r.status === 'reading' || r.status === 'done') line = h('span', { class: 'dz2 ok' }, '\u2713 Done' + (d.shots.length < MAX_SHOTS ? ' \u00b7 click or drag more in' : ''));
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
      d.shownAt = Date.now();
      var resolve;
      if (d.read.resolve) d.read.resolve();
      d.read = { status: 'reading', token: token, promise: new Promise(function (r) { resolve = r; }) };
      d.read.resolve = resolve;
      readT = setTimeout(function () {
        fetchLineups(shots, d.id).then(function (out) {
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
    /* Team names, each with its colour on a swatch inside the box; click the swatch to change it. */
    function teamBox(inp, i, label) {
      var sw = h('button', { type: 'button', class: 'nmsw', 'aria-label': label, title: label, tabindex: '-1' });
      sw.style.background = ctColor(d.ct[i]);
      var pop = h('div', { class: 'nmpop', hidden: true }, colorSlider(d.ct[i], label, function (t) { d.ct[i] = t; sw.style.background = ctColor(t); }, function (t) { d.ct[i] = t; }));
      sw.addEventListener('click', function (e) { e.stopPropagation(); var open = pop.hidden; document.querySelectorAll('.nmpop').forEach(function (p) { p.hidden = true; }); pop.hidden = !open; });
      return h('div', { class: 'nmteam' }, sw, inp, pop);
    }
    var comp = compFields(d, null, null);
    comp.className = 'nmcomp'; comp.removeAttribute('style');
    var links = h('span', { class: 'dzlink' },
      h('a', { href: 'https://www.bbc.co.uk/sport/football/scores-fixtures', target: '_blank', rel: 'noopener noreferrer', text: 'BBC Sport fixtures' }), ' \u00b7 ',
      h('a', { href: '#', text: 'Screenshot example', onclick: function (e) { e.preventDefault(); $('exScrim').hidden = false; $('exClose').focus(); } }));
    var body = h('div', { class: 'nmx' },
      h('div', { class: 'nmrow' }, h('div', { class: 'nmlab', text: 'Teams' }),
        h('div', { class: 'nmteams' }, teamBox(hm, 0, 'Home team colour'), h('span', { class: 'nmv', text: 'vs' }), teamBox(aw, 1, 'Away team colour'))),
      h('div', { class: 'nmrow' }, h('div', { class: 'nmlab', text: 'Competition' }), comp),
      h('div', { class: 'nmrow' }, h('div', { class: 'nmlab' }, h('span', { text: 'Lineups' })), zone, fileIn));
    if (groups.length) {
      /* starts as it was left last time; with only one group there is nothing to choose */
      var last = settings().share.split(',').filter(groupById), pick = last.length ? last : groups.length === 1 ? [groups[0].id] : [];
      var gp = groupPick(pick, function (ids) { pick = ids; keep(); }, 'Choose groups'); gp.id = 'nmGroups';
      var on = h('input', { type: 'checkbox', class: 'switch', id: 'nmShare', checked: last.length > 0, onchange: function () { keep(); if (on.checked && !pick.length) gp.open(); } });
      var nt = h('input', { type: 'checkbox', class: 'switch', id: 'nmNotes', onchange: function () { keep(); } });
      var keep = function (first) {
        if (!on.checked) nt.checked = false; nt.disabled = !on.checked; gp.off(!on.checked);
        d.group_ids = on.checked ? pick.slice() : []; d.share_notes = nt.checked;
        d.shareBad = function () { if (!on.checked || pick.length) return false; gp.open(); return true; };
        if (!first) setSettings({ share: d.group_ids.join(',') });
      };
      keep(true);
      body.insertBefore(h('div', { class: 'nmrow' }, h('div', { class: 'nmlab', text: 'Share' }),
        h('div', { class: 'nmcomp nmshare' }, h('div', { class: 'checks' }, h('label', { for: 'nmShare' }, on, 'Share logs'), h('label', { for: 'nmNotes' }, nt, 'Add notes')), gp)), body.lastChild);
    }
    var x = h('button', { class: 'sx', 'aria-label': 'Close', title: 'Close', text: '\u00d7', onclick: closeModal });
    openModal('New match', body, [links, h('button', { class: 'btn quiet', text: 'Cancel', onclick: closeModal }), h('button', { class: 'btn primary', text: 'Enter', onclick: go })]);
    var mh = $('modal').querySelector('.mh'); var oldClose = mh.querySelector('button'); if (oldClose) oldClose.replaceWith(x);
    $('modal').style.width = 'min(600px,calc(100% - 32px))'; $('modal').style.overflow = 'visible'; $('modal').classList.add('nmmodal');
    $('modal').onclick = function (e) { if (!e.target.closest('.nmteam')) document.querySelectorAll('.nmpop').forEach(function (p) { p.hidden = true; }); };
    /* the whole window takes dropped screenshots (set after openModal, which clears old handlers) */
    var win = $('modal');
    win.ondragover = function (e) { e.preventDefault(); zone.classList.add('over'); };
    win.ondragleave = function (e) { if (!win.contains(e.relatedTarget)) zone.classList.remove('over'); };
    win.ondrop = function (e) { e.preventDefault(); zone.classList.remove('over'); addShots(e.dataTransfer.files); };
    hm.focus();
  }
  /* ================= groups ================= */
  /* A group sees the finished logs its members share with it. Other people's logs come from the group_* functions on the
     server, never from the matches table, and are read-only. */
  var groups = [], invites = [], sentTo = {}, homeTab = 'mine', grpQ = '', grpLogs = {};
  function readGroups() { try { var g = JSON.parse(localStorage.getItem('ml:groups:' + S.uid)); return Array.isArray(g) ? g : []; } catch (e) { return []; } }
  function groupById(id) { return groups.filter(function (g) { return g.id === id; })[0] || null; }
  async function fetchGroups() {
    var uid = S.uid;
    try {
      var r = await sb.rpc('my_groups'); if (r.error || !Array.isArray(r.data) || S.uid !== uid) return groups;
      groups = r.data;
      try { localStorage.setItem('ml:groups:' + uid, JSON.stringify(groups)); } catch (e) {}
      if (homeTab !== 'mine' && homeTab !== '@me' && !groupById(homeTab)) homeTab = 'mine';
      if (!match()) renderHome();
    } catch (e) { /* offline */ }
    return groups;
  }
  async function fetchGroupLogs(id) {
    try {
      var r = id === '@me' ? await sb.rpc('shared_with_me') : await sb.rpc('group_matches', { gid: id }); if (r.error) throw r.error;
      r.data.forEach(function (x) { x.shared = true; });
      var same = grpLogs[id] && JSON.stringify(grpLogs[id]) === JSON.stringify(r.data);
      grpLogs[id] = r.data; if (!same && homeTab === id && !match()) drawGroupLogs();
    } catch (e) { if (!grpLogs[id] && homeTab === id && !match()) drawGroupLogs(true); }
  }
  function groupNames(ids) { return (ids || []).map(groupById).filter(Boolean).map(function (g) { return g.name; }); }
  /* A box that opens a list of groups to tick. */
  function groupPick(ids, change, empty) {
    ids = ids.slice();
    var txt = h('span', { class: 'gpt' }), btn = h('button', { type: 'button', class: 'gpb', 'aria-haspopup': 'true', 'aria-expanded': 'false' }, txt), list = h('div', { class: 'gpl', hidden: true, role: 'group', 'aria-label': 'Groups' }), el = h('div', { class: 'gpick' }, btn, list);
    btn.insertAdjacentHTML('beforeend', '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.500 4.500 6 8l3.500-3.500"/></svg>');
    function label() { var n = groupNames(ids); txt.textContent = n.length > 2 ? n.length + ' groups' : n.join(', ') || empty; txt.classList.toggle('none', !n.length); btn.title = n.join(', '); }
    function away(e) { if (!el.contains(e.target)) show(false); }
    function esc(e) { if (e.key !== 'Escape') return; if (!el.isConnected) { show(false); return; } e.preventDefault(); e.stopPropagation(); show(false); btn.focus(); }
    function show(o) {
      list.hidden = !o; btn.setAttribute('aria-expanded', String(o));
      window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', esc, true);
      if (o) { window.addEventListener('pointerdown', away, true); window.addEventListener('keydown', esc, true); }
    }
    groups.forEach(function (g) {
      list.appendChild(h('label', null, h('input', { type: 'checkbox', class: 'switch', checked: ids.indexOf(g.id) >= 0, onchange: function (e) { ids = ids.filter(function (x) { return x !== g.id; }); if (e.target.checked) ids.push(g.id); label(); change(ids.slice()); } }), h('span', { text: g.name })));
    });
    btn.addEventListener('click', function () { show(list.hidden); });
    el.open = function () { show(true); }; el.off = function (no) { btn.disabled = no; el.classList.toggle('off', no); if (no) show(false); };
    label(); return el;
  }
  function savedText(m) { var n = groupNames(m.group_ids); return n.length ? 'Log saved and shared with ' + (n.length > 2 ? n.length + ' groups' : n.join(' and ')) : 'Log saved to Past matches'; }
  /* People without an account get an email; the server decides who still needs one. */
  async function mailInvites(id, log) {
    try {
      var soon = new Promise(function (go) { setTimeout(go, 1500); });  /* lets "Invited …" be read first */
      var r = await sb.functions.invoke('invite-email', { body: { id: id } }), lim = r && r.data && r.data.limit; if (!lim) return; await soon;
      toast((log ? 'Shared' : 'Invite saved') + ', but ' + (lim === 'some' ? 'not every email was' : 'no email was') + ' sent: daily limit reached');
      clearTimeout(toast.t); toast.t = setTimeout(function () { $('toast').hidden = true; }, 7000);
    } catch (e) { /* the invite itself is saved */ }
  }
  function groupIcon() { var s = h('span', { class: 'gi', 'aria-hidden': 'true' }); s.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.4"/><path d="M2.8 19.2c.5-3.4 3-5.4 6.2-5.4s5.700 2 6.200 5.400"/><path d="M15.600 4.900a3.300 3.300 0 0 1 0 6.200"/><path d="M17.700 14.200c1.900.7 3.200 2.400 3.500 5"/></svg>'; return s; }
  async function groupCall(fn, args) {
    try { var r = await sb.rpc(fn, args); if (!r.error) return { ok: true, data: r.data }; return { ok: false, why: r.error.message || '' }; } catch (e) { return { ok: false, why: '' }; }
  }
  function groupModal(title, body, footer) { var b = h('div', { class: 'mb grpb' }); body.forEach(function (x) { if (x) b.appendChild(x); }); openModal(title, b, footer); $('modal').classList.add('grpm'); }
  function gsec(title, cls) { var x = h('div', { class: 'grpsec' + (cls ? ' ' + cls : '') }, h('div', { class: 'label', text: title })); for (var i = 2; i < arguments.length; i++) if (arguments[i]) x.appendChild(arguments[i]); return x; }
  function adminBox(on, change) { return h('label', { class: 'gadm' }, h('input', { type: 'checkbox', class: 'switch', checked: on, onchange: function (e) { change(e.target.checked, e.target); } }), 'Make everyone an admin'); }
  function linkUrl(t) { return location.origin + location.pathname.replace(/index\.html$/, '') + '#group=' + t; }
  async function copyLink(t, said) { try { await navigator.clipboard.writeText(linkUrl(t)); toast(said || 'Link copied'); } catch (e) { toast('Press Copy to copy the link'); } }
  function linkBtn(go) { return h('button', { class: 'btn', text: 'Link', title: 'Create an invite link', onclick: function (e) { go(e.currentTarget); } }); }
  var GROUP_MAX = 50;
  function emailLine(word, done, max) {
    var mail = h('input', { type: 'email', placeholder: 'Email address' + (max ? ' (max ' + max + ' users)' : ''), 'aria-label': 'Email address', autocomplete: 'off', spellcheck: 'false' });
    var ok = function () { return /^\S+@\S+\.\S+$/.test(mail.value.trim()); }, b = h('button', { class: 'btn', text: word, disabled: true, onclick: function () { done(mail.value.trim().toLowerCase(), b); } });
    mail.addEventListener('input', function () { b.disabled = !ok(); });
    mail.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); if (!b.disabled) done(mail.value.trim().toLowerCase(), b); } });
    var el = h('div', { class: 'gline' }, mail, b);
    el.take = function () { return ok() ? mail.value.trim().toLowerCase() : ''; }; el.clear = function () { mail.value = ''; b.disabled = true; mail.focus(); };
    return el;
  }
  /* One window: a new group (name, people, admin setting) on top, your groups below. Nothing is saved until Create. */
  var grpNew = null, grpBack = null;
  function openGroups(keep) {
    grpBack = null;
    if (keep !== true || !grpNew) grpNew = { name: '', typed: '', mails: [], all: false };
    var d = grpNew, list = h('div', { class: 'glist' });
    function drawList() {
    list.textContent = '';
    groups.forEach(function (g) {
      var row = h('div', { class: 'grow gsplit' }); list.appendChild(row);
      function plain() {
        row.textContent = '';
        row.appendChild(h('button', { class: 'gopen', onclick: function () { openGroup(g.id); } }, h('span', { class: 'gn', text: g.name }), h('span', { class: 'gc', text: g.members.length + (g.members.length === 1 ? ' member' : ' members') }), h('span', { class: 'gar', 'aria-hidden': 'true', text: '\u203a' })));
        row.appendChild(h('button', { class: 'gx', 'aria-label': (g.owner ? 'Delete ' : 'Leave ') + g.name, title: g.owner ? 'Delete group' : 'Leave group', text: '\u00d7', onclick: ask }));
      }
      function ask() {
        row.textContent = ''; row.appendChild(h('span', { class: 'gn', text: g.owner ? 'Delete ' + g.name + ' for everyone?' : 'Leave ' + g.name + '?' }));
        var no = h('button', { class: 'btn sm quiet', text: 'Cancel', onclick: plain }), yes = h('button', { class: 'btn sm danger', text: g.owner ? 'Delete' : 'Leave', onclick: async function () { yes.disabled = true; if (!await dropGroup(g)) plain(); } });
        row.appendChild(h('span', { class: 'pqb' }, no, yes)); no.focus();
      }
      plain();
    });
    if (!groups.length) list.appendChild(h('div', { class: 'grow gnone', text: 'No groups yet' }));
    }
    drawList();
    var inv = h('div', { class: 'glist' });
    invites.forEach(function (v) {
      var join = h('button', { class: 'btn sm primary', text: 'Join', onclick: function () { answer(v, true, join); } });
      inv.appendChild(h('div', { class: 'grow' }, h('span', { class: 'gn', text: v.name }), h('span', { class: 'gc', text: 'from ' + v.by }), join, h('button', { class: 'gx', 'aria-label': 'Remove invite to ' + v.name, title: 'Remove invite', text: '\u00d7', onclick: function (e) { answer(v, false, e.currentTarget); } })));
    });
    async function answer(v, yes, btn) { btn.disabled = true; if (await answerInvite(v, yes)) { if (yes) closeModal(); else openGroups(true); } else btn.disabled = false; }
    var inp = h('input', { class: 'gname', placeholder: 'Group name', maxlength: '40', 'aria-label': 'Group name', autocomplete: 'off', spellcheck: 'false', value: d.name });
    var chips = h('div', { class: 'gchips' }), me = S.email.toLowerCase();
    var line = emailLine('Add', function (e) { if (addMail(e)) { d.typed = ''; line.clear(); } }, GROUP_MAX), mail = line.firstChild;
    line.appendChild(linkBtn(function () { if (!d.name.trim()) { toast('Enter a group name first'); inp.focus(); return; } create(true); }));
    var mk = h('button', { class: 'btn primary', text: 'Create', disabled: !d.name.trim(), onclick: function () { create(); } });
    function addMail(e) { if (e === me) { toast('You are in the group already'); return false; } if (d.mails.indexOf(e) < 0) d.mails.push(e); drawChips(); return true; }
    function drawChips() {
      chips.textContent = ''; chips.hidden = !d.mails.length;
      d.mails.forEach(function (e) { chips.appendChild(h('span', { class: 'gchip' }, h('span', { text: e }), h('button', { 'aria-label': 'Remove ' + e, title: 'Remove', text: '\u00d7', onclick: function () { d.mails = d.mails.filter(function (x) { return x !== e; }); drawChips(); } }))); });
      chips.scrollTop = chips.scrollHeight;
    }
    async function create(link) {
      var name = d.name.replace(/\s+/g, ' ').trim(); if (!name || mk.disabled) return;
      if (mail.value.trim()) { if (!line.take()) { toast('Check the email address'); mail.focus(); return; } if (!addMail(line.take())) return; d.typed = mail.value = ''; }
      mk.disabled = true; var n = d.mails.length;
      var r = await groupCall('create_group', { gname: name, everyone_admin: d.all, mails: d.mails });
      if (!r.ok) { mk.disabled = false; toast(/too_many/.test(r.why) ? 'You have reached 20 groups' : /bad_email/.test(r.why) ? 'Check the email addresses' : /full/.test(r.why) ? 'A group can have up to 50 people' : 'Could not create the group. Check your connection.'); return; }
      if (n) mailInvites(r.data);
      if (link) {
        var t = await groupCall('group_link', { gid: r.data, make: true }); grpNew = null; await fetchGroups(); openGroup(r.data);
        if (t.ok) copyLink(t.data, name + ' created, link copied'); else toast(name + ' created. Could not make the link, try again.'); return;
      }
      grpNew = null; await fetchGroups(); if ($('modal').contains(list) && !$('modalScrim').hidden) openGroups(); toast(name + ' created' + (n ? ', ' + n + ' invited' : ''));
    }
    inp.addEventListener('input', function () { d.name = inp.value; mk.disabled = !inp.value.trim(); });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); mail.focus(); } });
    mail.value = d.typed; mail.dispatchEvent(new Event('input')); mail.addEventListener('input', function () { d.typed = mail.value; });
    drawChips();
    groupModal('Groups', [gsec('Create new group', '', inp, line, chips, h('div', { class: 'gmake' }, adminBox(d.all, function (v) { d.all = v; }), mk)), invites.length ? gsec(invites.length === 1 ? 'Invite' : 'Invites', '', inv) : null, gsec('Manage existing groups', 'fill', list)]);
    var was = JSON.stringify(groups);
    fetchGroups().then(function () { if ($('modal').contains(list) && JSON.stringify(groups) !== was) drawList(); });
  }
  /* Deleting (or leaving) is only offered in the Manage groups list. */
  async function dropGroup(g) {
    var me = g.members.filter(function (u) { return u.me; })[0];
    var r = g.owner ? await groupCall('delete_group', { gid: g.id }) : await groupCall('remove_group_member', { gid: g.id, uid: me && me.id });
    if (!r.ok) { toast('That did not work. Check your connection.'); return false; }
    if (g.owner) S.matches.forEach(function (x) { if (x.group_ids) x.group_ids = x.group_ids.filter(function (y) { return y !== g.id; }); });
    delete grpLogs[g.id]; if (homeTab === g.id) homeTab = 'mine';
    await fetchGroups(); renderAll(); openGroups(true); return true;
  }
  function openGroup(id) {
    var g = groupById(id); if (!g) { openGroups(true); return; }
    var line = emailLine('Invite', async function (to, b) {
      b.disabled = true; var r = await groupCall('invite_to_group', { gid: id, mail: to });
      if (!r.ok) { b.disabled = false; toast(/already_member/.test(r.why) ? 'They are already in this group' : /bad_email/.test(r.why) ? 'Check the email address' : /full/.test(r.why) ? 'This group is full' : /not_admin/.test(r.why) ? 'You are no longer an admin of this group' : 'Could not send the invite. Check your connection.'); return; }
      mailInvites(id); await fetchGroups(); openGroup(id); toast('Invited ' + to); var again = $('modal').querySelector('input[type=email]'); if (again) again.focus();
    }, GROUP_MAX);
    line.appendChild(linkBtn(async function (b) {
      if (g.link) { copyLink(g.link); return; }
      b.disabled = true; var r = await groupCall('group_link', { gid: id, make: true }); b.disabled = false;
      if (!r.ok) { toast('Could not make the link. Check your connection.'); return; }
      await fetchGroups(); openGroup(id); copyLink(r.data);
    }));
    var lnk = g.admin && g.link ? h('div', { class: 'glink' }, h('span', { text: linkUrl(g.link).replace(/^https?:\/\//, '') }), h('button', { class: 'btn sm', text: 'Copy', onclick: function () { copyLink(g.link); } }), h('button', { class: 'gx', 'aria-label': 'Turn off link', title: 'Turn off link', text: '\u00d7', onclick: async function (e) {
      e.currentTarget.disabled = true; var r = await groupCall('group_link', { gid: id, make: false }); if (!r.ok) { toast('Could not turn it off. Check your connection.'); openGroup(id); return; }
      await fetchGroups(); openGroup(id); toast('Link turned off');
    } })) : null;
    var mem = h('div', { class: 'glist' });
    g.members.forEach(function (u) {
      var row = h('div', { class: 'grow' });
      function plain() {
        row.textContent = ''; row.appendChild(h('span', { class: 'gn', text: u.name + (u.me ? ' (you)' : '') }));
        if (u.owner || g.all_admin) row.appendChild(h('span', { class: 'gc', text: u.owner ? 'Owner' : 'Admin' }));
        if (g.admin && !u.owner && !u.me) row.appendChild(h('button', { class: 'btn sm quiet', text: 'Remove', onclick: ask }));
      }
      function ask() {
        row.textContent = ''; row.appendChild(h('span', { class: 'gn', text: 'Remove ' + u.name + '?' }));
        row.appendChild(h('span', { class: 'pqb' }, h('button', { class: 'btn sm quiet', text: 'Cancel', onclick: plain }), h('button', { class: 'btn sm danger', text: 'Remove', onclick: async function () {
          var r = await groupCall('remove_group_member', { gid: id, uid: u.id }); if (!r.ok) { plain(); toast('Could not remove them. Check your connection.'); return; }
          await fetchGroups(); openGroup(id);
        } })));
      }
      plain(); mem.appendChild(row);
    });
    (g.invited || []).forEach(function (e) {
      mem.appendChild(h('div', { class: 'grow' }, h('span', { class: 'gn gi2', text: e }), h('span', { class: 'gc', text: 'Invited' }), h('button', { class: 'gx', 'aria-label': 'Cancel invite to ' + e, title: 'Cancel invite', text: '\u00d7', onclick: async function (ev) {
        ev.currentTarget.disabled = true; var r = await groupCall('cancel_invite', { gid: id, mail: e }); if (!r.ok) { toast('Could not cancel it. Check your connection.'); return; }
        await fetchGroups(); openGroup(id);
      } })));
    });
    groupModal(g.name, [
      g.admin ? gsec('Invite people', '', line, lnk) : null,
      g.owner ? adminBox(g.all_admin, async function (v, box) {
        box.disabled = true; var r = await groupCall('set_group_admins', { gid: id, everyone: v }); box.disabled = false;
        if (!r.ok) { box.checked = !v; toast('Could not change it. Check your connection.'); return; }
        await fetchGroups(); openGroup(id);
      }) : null,
      gsec(g.members.length + (g.members.length === 1 ? ' member' : ' members') + ' (max ' + GROUP_MAX + ')', 'fill', mem)],
      [h('button', { class: 'btn backb', text: 'Back', onclick: function () { var b = grpBack; grpBack = null; if (b) b(); else openGroups(true); } }), h('button', { class: 'btn primary', text: 'Done', onclick: closeModal })]);
  }
  /* Invites arrive inside the app: a pop-up on the home screen the first time, then a dot on the Groups icon until answered. */
  function seenInvites() { try { return JSON.parse(localStorage.getItem('ml:inv:' + S.uid)) || []; } catch (e) { return []; } }
  async function fetchInvites() {
    var uid = S.uid; if (!uid) return;
    try {
      var r = await sb.rpc('my_invites'); if (r.error || !Array.isArray(r.data) || S.uid !== uid) return;
      var was = invites.length; invites = r.data;
      if (was !== invites.length) markInvites();
      showInvite();
    } catch (e) { /* offline */ }
  }
  function markInvites() { var b = $('groupsBtn'); if (b) { b.classList.toggle('dotted', invites.length > 0); b.title = invites.length ? 'Groups (' + invites.length + (invites.length === 1 ? ' invite)' : ' invites)') : 'Groups'; } }
  async function answerInvite(v, yes) {
    var r = await groupCall('answer_invite', { gid: v.id, accept: yes });
    if (!r.ok && !/no_invite/.test(r.why)) { toast('Could not reach Timecode. Check your connection.'); return false; }
    invites = invites.filter(function (x) { return x.id !== v.id; });
    if (!r.ok) toast('That invite is no longer open');
    else if (yes) { homeTab = v.id; await fetchGroups(); toast('You joined ' + v.name); }
    markInvites(); return true;
  }
  function showInvite() {
    if (!S.uid || match() || overlayOpen()) return;  /* never over a live match or another window */
    var seen = seenInvites(), v = invites.filter(function (x) { return seen.indexOf(x.id + x.at) < 0; })[0]; if (!v) return;
    try { localStorage.setItem('ml:inv:' + S.uid, JSON.stringify(seen.concat(v.id + v.at).slice(-50))); } catch (e) {}
    var go = h('button', { class: 'btn primary', text: 'Join', onclick: async function () { go.disabled = true; if (await answerInvite(v, true)) closeModal(); else go.disabled = false; } });
    openModal('Join ' + v.name + '?', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: v.by + ' invited you to join a group.' })), [go]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  /* One-off shares: sentTo is who you shared your own logs with; logs others shared with you sit under their own tab. */
  async function fetchShared() {
    var uid = S.uid; if (!uid) return;
    try {
      var r = await Promise.all([sb.rpc('my_shares'), sb.rpc('shared_with_me')]); if (S.uid !== uid) return;
      var was = JSON.stringify([sentTo, grpLogs['@me']]);
      if (!r[0].error && r[0].data) sentTo = r[0].data;
      if (!r[1].error && Array.isArray(r[1].data)) { r[1].data.forEach(function (x) { x.shared = true; }); grpLogs['@me'] = r[1].data; if (homeTab === '@me' && !r[1].data.length) homeTab = 'mine'; }
      if (!match() && JSON.stringify([sentTo, grpLogs['@me']]) !== was) renderHome();
      showShared();
    } catch (e) { /* offline */ }
  }
  function sharedLogs() { return grpLogs['@me'] || []; }
  function showShared() {
    if (!S.uid || match() || overlayOpen()) return;
    var key = 'ml:shr:' + S.uid, seen = []; try { seen = JSON.parse(localStorage.getItem(key)) || []; } catch (e) {}
    var fresh = sharedLogs().filter(function (x) { return seen.indexOf(x.id) < 0 && Date.now() - new Date(x.at) < 7 * 864e5; }), x = fresh[0]; if (!x) return;
    fresh = fresh.filter(function (y) { return y.by === x.by; });  /* one person at a time */
    try { localStorage.setItem(key, JSON.stringify(seen.concat(fresh.map(function (y) { return y.id; })).slice(-100))); } catch (e) {}
    var one = fresh.length === 1;
    var body = h('div', { class: 'mb shrl' }); fresh.slice(0, 5).forEach(function (y) { body.appendChild(h('div', null, h('span', { text: logName(y) }), h('span', { class: 'shrd', text: fmtDate(y.created_at) }))); });
    openModal(x.by + ' shared ' + (one ? 'a log' : fresh.length + ' logs') + ' with you', body,
      [h('button', { class: 'btn primary', text: 'View', onclick: function () { homeTab = '@me'; grpQ = ''; renderHome(); if (one) openSummary(x); else closeModal(); } })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  function logName(x) { return x.home + ' ' + L.scoreText(x.score) + ' ' + x.away; }
  /* "test group 2 and 3 people you shared it with", for the delete question */
  function sharedWhere(m) {
    var g = groupNames(m.group_ids), p = (sentTo[m.id] || []), out = g.length > 2 ? [g.length + ' groups'] : g.slice();
    if (p.length) out.push(p.length === 1 ? p[0] : p.length + ' people you shared it with');
    return out.length > 1 ? out.slice(0, -1).join(', ') + ' and ' + out[out.length - 1] : out[0] || '';
  }
  function sharedNames(m) { return groupNames(m.group_ids).concat(sentTo[m.id] || []); }
  /* Everything about sharing one finished log. Each choice is saved as it is made. */
  function openShare(x) {
    var mails = (sentTo[x.id] || []).slice(), here = function () { return $('modal').contains(chips) && !$('modalScrim').hidden; };
    function refresh() { if (!match()) renderHome(); }
    var tick = h('div', { class: 'gpills' });
    groups.forEach(function (g) {
      tick.appendChild(h('label', null, h('input', { type: 'checkbox', class: 'switch', checked: (x.group_ids || []).indexOf(g.id) >= 0, onchange: function (e) {
        x.group_ids = (x.group_ids || []).filter(function (y) { return y !== g.id; }); if (e.target.checked) x.group_ids.push(g.id);
        saveMatch(x); delete grpLogs[g.id]; refresh();
      } }), h('span', { text: g.name })));
    });
    var inp = h('input', { placeholder: 'Group name', maxlength: '40', 'aria-label': 'Group name', autocomplete: 'off', spellcheck: 'false' }), mk = h('button', { class: 'btn', text: 'Create', disabled: true, onclick: create });
    inp.addEventListener('input', function () { mk.disabled = !inp.value.trim(); });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); create(); } });
    async function create() {
      var name = inp.value.replace(/\s+/g, ' ').trim(); if (!name || mk.disabled) return; mk.disabled = true;
      var r = await groupCall('create_group', { gname: name, everyone_admin: false, mails: [] });
      if (!r.ok) { mk.disabled = false; toast(/too_many/.test(r.why) ? 'You have reached 20 groups' : 'Could not create the group. Check your connection.'); return; }
      x.group_ids = (x.group_ids || []).concat(r.data); saveMatch(x); await fetchGroups(); refresh();
      toast(name + ' created with this log in it'); if (here()) { grpBack = function () { openShare(x); }; openGroup(r.data); }
    }
    var line = emailLine('Share', async function (to, b) {
      if (to === S.email.toLowerCase()) { toast('This is your own log'); return; }
      if (mails.indexOf(to) >= 0) { line.clear(); return; }
      b.disabled = true; var r = await groupCall('share_match', { mid: x.id, mail: to });
      if (!r.ok) { b.disabled = false; toast(/bad_email/.test(r.why) ? 'Check the email address' : /too_many/.test(r.why) ? 'A log can be shared with up to 20 people' : 'Could not share it. Check your connection.'); return; }
      mails.push(to); sentTo[x.id] = mails.slice(); mailInvites(x.id, true); drawChips(); chips.scrollTop = chips.scrollHeight; refresh(); if (here()) line.clear(); toast('Shared with ' + to);
    });
    var chips = h('div', { class: 'gchips' });
    function drawChips() {
      chips.textContent = ''; chips.hidden = !mails.length;
      mails.forEach(function (e) { chips.appendChild(h('span', { class: 'gchip' }, h('span', { text: e }), h('button', { 'aria-label': 'Stop sharing with ' + e, title: 'Stop sharing', text: '\u00d7', onclick: async function (ev) {
        ev.currentTarget.disabled = true; var r = await groupCall('unshare_match', { mid: x.id, mail: e }); if (!r.ok) { drawChips(); toast('Could not stop sharing. Check your connection.'); return; }
        mails = mails.filter(function (y) { return y !== e; }); sentTo[x.id] = mails.slice(); if (!mails.length) delete sentTo[x.id]; drawChips(); refresh();
      } }))); });
    }
    drawChips();
    groupModal('Share ' + logName(x), [
      groups.length ? gsec('Share to existing group', '', tick) : null,
      gsec('Share to new group', '', h('div', { class: 'gline' }, inp, mk)),
      gsec('Share with individual users', '', line, chips),
      hasNotes(x) ? h('label', { class: 'gadm' }, h('input', { type: 'checkbox', class: 'switch', checked: !!x.share_notes, onchange: function (e) { x.share_notes = e.target.checked; saveMatch(x); } }), 'Add notes') : null],
      [h('button', { class: 'btn backb', text: 'Back', onclick: function () { openSummary(x); } }), h('button', { class: 'btn primary', text: 'Done', onclick: closeModal })]);
    $('modal').classList.add('shrm');
    $('modal').querySelector('.mh h2').after(h('span', { class: 'shrd', text: fmtDate(x.created_at) }));
  }
  /* Opened from a group link: ask before joining. */
  /* The link of an invite email was opened while signed in with another address. */
  function wrongMail(mail) {
    openModal('This invite is for another email', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.6;overflow-wrap:anywhere' }, 'It was sent to ', h('b', { style: 'color:var(--text);font-weight:600', text: mail }), '. You\u2019re signed in as ', h('b', { style: 'color:var(--text);font-weight:600', text: S.email }), '.')),
      [h('button', { class: 'btn', text: 'Close', onclick: closeModal }), h('button', { class: 'btn primary', 'data-t': 'Switch account', text: 'Switch account', onclick: function (e) { leave(e.currentTarget, function () { joinMail = mail; authMode = 'up'; $('aEmail').value = mail; }); } })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  async function checkLink() {
    if (joinMail && S.uid && !match() && !overlayOpen()) { var im = joinMail; joinMail = ''; if (im.toLowerCase() !== S.email.toLowerCase()) { wrongMail(im); return; } }
    var t = linkToken() || S.metaLink; if (!t || !S.uid || match() || overlayOpen()) return;
    var r = await groupCall('link_preview', { tok: t }); if (!r.ok || match() || overlayOpen()) return;
    var v = r.data; dropLink(); S.metaLink = ''; try { localStorage.setItem('ml:joined', t); } catch (e) {}
    if (!v) { toast('That group link no longer works'); return; }
    if (v.member) { homeTab = v.id; renderHome(); toast('You are already in ' + v.name); return; }
    if (v.full) { toast(v.name + ' is full'); return; }
    var go = h('button', { class: 'btn primary', text: 'Join', onclick: async function () {
      go.disabled = true; var j = await groupCall('join_by_link', { tok: t });
      if (!j.ok) { go.disabled = false; toast(/group_full/.test(j.why) ? v.name + ' is full' : /no_link/.test(j.why) ? 'That group link no longer works' : 'Could not join. Check your connection.'); return; }
      invites = invites.filter(function (x) { return x.id !== v.id; }); homeTab = v.id; await fetchGroups(); markInvites(); closeModal(); toast('You joined ' + v.name);
    } });
    openModal('Join ' + v.name + '?', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: v.by + ' invited you to join a group.' })), [go]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  window.addEventListener('hashchange', function () { var jm = mailFromUrl(); if (jm) { joinMail = jm; if (S.uid) checkLink(); else { authMode = 'up'; $('aEmail').value = jm; renderAuth(); } return; } if (!linkFromUrl()) return; if (S.uid) checkLink(); else { authMode = 'up'; renderAuth(); } });
  function firstName() { return ((S.profile && S.profile.display_name) || '').trim().split(' ')[0] || 'Mine'; }
  function groupTabs() {
    var t = h('div', { class: 'gtabs', role: 'tablist', 'aria-label': 'Past matches' }), saved = settings().tabs;
    function rank(g) { var i = saved.indexOf(g.id); return i < 0 ? 999 : i; }  /* a tab that is new goes last */
    [{ id: 'mine', name: firstName() }].concat(groups, sharedLogs().length ? [{ id: '@me', name: 'Shared with me' }] : []).map(function (g, i) { return { g: g, i: i }; }).sort(function (a, b) { return rank(a.g) - rank(b.g) || a.i - b.i; }).forEach(function (o) {
      var g = o.g;
      t.appendChild(h('button', { role: 'tab', 'data-tab': g.id, 'aria-selected': String(homeTab === g.id), text: g.name, onclick: function () { if (homeTab === g.id) return; homeTab = g.id; grpQ = ''; renderHome(); } }));
    });
    dragTabs(t);
    return t;
  }
  /* Drag a tab sideways to move it; a plain click still opens it. The order is saved with the account. */
  var tabDrag = null;
  function dragTabs(t) {
    t.addEventListener('pointerdown', function (e) {
      var b = e.target.closest('button'); if (!b || e.button || e.pointerType === 'touch' || t.children.length < 2) return;
      var x0 = e.clientX, moved = false;
      function move(ev) {
        if (!moved) { if (Math.abs(ev.clientX - x0) < 6) return; moved = true; tabDrag = {}; b.classList.add('drag'); t.classList.add('dragging'); }
        var dx = ev.clientX - x0, box = t.getBoundingClientRect(), at = b.offsetLeft + dx;
        at = Math.max(t.firstChild.offsetLeft, Math.min(at, t.lastChild.offsetLeft + t.lastChild.offsetWidth - b.offsetWidth)); dx = at - b.offsetLeft;
        var was = b.offsetLeft, p = b.previousSibling, n = b.nextSibling;
        if (p && at < p.offsetLeft + p.offsetWidth / 2) t.insertBefore(b, p);
        else if (n && at + b.offsetWidth > n.offsetLeft + n.offsetWidth / 2) t.insertBefore(n, b);
        var shift = b.offsetLeft - was; x0 += shift; b.style.transform = 'translateX(' + (dx - shift) + 'px)';
        if (ev.clientX > box.right - 20) t.scrollLeft += 8; else if (ev.clientX < box.left + 20) t.scrollLeft -= 8;
      }
      function up(ev) {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
        if (!moved) return;
        /* the click that follows a drag must not open the tab */
        window.addEventListener('click', stop, true); setTimeout(function () { window.removeEventListener('click', stop, true); }, 0);
        var again = tabDrag && tabDrag.again; tabDrag = null; b.classList.remove('drag'); t.classList.remove('dragging'); b.style.transform = '';
        var ids = Array.prototype.map.call(t.children, function (c) { return c.getAttribute('data-tab'); });
        setSettings({ tabs: ids.concat(settings().tabs.filter(function (id) { return ids.indexOf(id) < 0 && (id === '@me' || groupById(id)); })) });
        if (again) renderHome();
      }
      function stop(ev) { ev.preventDefault(); ev.stopPropagation(); }
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    });
  }
  /* Searching matches every word against the teams, competition and who logged it. */
  function findMatches(all) { var words = L.norm(grpQ).split(' ').filter(Boolean); return all.filter(function (m) { var t = L.norm([m.home, m.away, m.competition, m.by || ''].join(' ')); return words.every(function (w) { return t.indexOf(w) >= 0; }); }); }
  function drawGroupLogs(failed) {
    var box = $('glogs'); if (!box) return;
    var all = grpLogs[homeTab];
    box.textContent = '';
    if (!all) { box.appendChild(h('div', { class: 'pempty', text: failed ? 'Could not load these logs. Check your connection.' : 'Loading\u2026' })); return; }
    var list = findMatches(all);
    var cnt = document.querySelector('.phead .pcount'); if (cnt) cnt.textContent = String(list.length);
    if (!list.length) { box.appendChild(h('div', { class: 'pempty', text: all.length ? 'No matches found' : 'No shared logs yet' })); return; }
    var lastMonth = '';
    list.forEach(function (m) {
      var mon = new Date(m.created_at).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
      if (mon !== lastMonth) { box.appendChild(h('div', { class: 'pmonth', text: mon })); lastMonth = mon; }
      function pre() { loadEvents(m.id, true).catch(function () {}); }
      var row = h('div', { class: 'prow' }); box.appendChild(row);
      function plain() {
        row.textContent = ''; row.classList.remove('asking');
        row.appendChild(h('button', { class: 'pmain gmain', title: 'View log', onclick: function () { openSummary(m); }, onpointerenter: pre, onfocus: pre },
        h('span', { class: 'pdate mono', text: fmtDate(m.created_at) }), matchCell(m), h('span', { class: 'pcomp', text: m.competition || '' }), h('span', { class: 'pby', title: 'Logged by ' + m.by, text: m.mine ? 'You' : m.by }), h('span', { class: 'peye' }, eyeIcon())));
        row.appendChild(homeTab === '@me' ? h('button', { class: 'pdel', 'aria-label': 'Remove from my list', title: 'Remove from my list', text: '\u00d7', onclick: ask }) : h('span'));
      }
      function ask() {
        row.textContent = ''; row.classList.add('asking');
        row.appendChild(h('span', { class: 'pq', text: 'Remove ' + m.home + ' v ' + m.away + ' from your list?' }));
        row.appendChild(h('span', { class: 'pqb' }, h('button', { class: 'btn sm quiet', text: 'Cancel', onclick: plain }), h('button', { class: 'btn sm danger', text: 'Remove', onclick: async function () {
          var r = await groupCall('drop_shared', { mid: m.id }); if (!r.ok) { plain(); toast('Could not remove it. Check your connection.'); return; }
          grpLogs['@me'] = sharedLogs().filter(function (y) { return y.id !== m.id; }); if (!sharedLogs().length) homeTab = 'mine'; renderHome();
        } })));
      }
      plain();
    });
  }
  function matchCell(m) {
    return h('span', { class: 'pmatch' }, h('span', { class: 'pteam ph' }, h('i', { class: 'pdot', style: 'background:' + ctColor(teamCt(m, 0)) }), h('span', { class: 'ptn', text: m.home })), h('b', { class: 'pscore', text: L.scoreText(m.score) }), h('span', { class: 'pteam pa' }, h('span', { class: 'ptn', text: m.away }), h('i', { class: 'pdot', style: 'background:' + ctColor(teamCt(m, 1)) })));
  }
  /* ================= export a finished log ================= */
  function saveFile(blob, name) {
    if (TOUCH && navigator.canShare && window.File) {
      var f = new File([blob], name, { type: blob.type.split(';')[0] });
      if (navigator.canShare({ files: [f] })) {
        navigator.share({ files: [f] }).catch(function (e) { if (e && e.name === 'NotAllowedError') toast('Your file is ready', 'Open', function () { navigator.share({ files: [f] }).catch(function () {}); }); });
        return;
      }
    }
    var a = h('a', { href: URL.createObjectURL(blob), download: name }); document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 20000);
  }
  function longDate(iso) { try { return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }); } catch (e) { return ''; } }
  function fileName(x, score, ext) { return (x.home + ' ' + score + ' ' + x.away + ' ' + longDate(x.created_at)).replace(/\u2013/g, '-').replace(/[\\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) + '.' + ext; }
  function isBreak(r) { return r.min_label === L.BREAK[r.period] && r.period !== 'p'; }
  function exportCsv(x, events, score) {
    /* spreadsheets set to a decimal comma expect semicolons between the columns */
    var sep = (1.1).toLocaleString().indexOf(',') > 0 ? ';' : ',';
    function cell(v) { v = String(v == null ? '' : v); if (/^([=@\t]|[+\-].)/.test(v)) v = "'" + v; return /[",;\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }  /* never lets a description run as a formula */
    var rows = [['Timecode', 'Minute', 'Team', 'Name', 'Description', 'Clip']];
    events.forEach(function (r) {
      if (r.kind === 'marker') rows.push([tcShort(r.tc), isBreak(r) || r.min_label === '-' ? '' : r.min_label, '', '', r.what, r.evs || '']);
      else rows.push([r.tc == null ? '' : tcShort(r.tc), r.min_label === '-' ? '' : r.min_label, r.team === 0 ? x.home : r.team === 1 ? x.away : '', r.who, r.what, r.evs || '']);
    });
    saveFile(new Blob(['\ufeff' + rows.map(function (r) { return r.map(cell).join(sep); }).join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' }), fileName(x, score, 'csv'));
  }
  /* The PDF maker and its fonts are only fetched the first time someone exports one. */
  var pdfKit = null;
  function loadPdfKit() {
    function font(n) { return fetch('vendor/' + n).then(function (r) { if (!r.ok) throw 0; return r.arrayBuffer(); }).then(function (b) { var u = new Uint8Array(b), t = ''; for (var i = 0; i < u.length; i += 8192) t += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(t); }); }
    if (!pdfKit) pdfKit = Promise.all([new Promise(function (ok, no) { var s = h('script', { src: 'vendor/jspdf.umd.min.js' }); s.onload = ok; s.onerror = no; document.head.appendChild(s); }), font('pdf-regular.ttf'), font('pdf-semibold.ttf')]).catch(function (e) { pdfKit = null; throw e; });
    return pdfKit;
  }
  async function exportPdf(x, events, score) {
    var kit = await loadPdfKit(), d = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' });
    ['regular', 'semibold'].forEach(function (n, i) { d.addFileToVFS(n + '.ttf', kit[i + 1]); d.addFont(n + '.ttf', 'tc', i ? 'bold' : 'normal'); });
    var M = 40, W = d.internal.pageSize.getWidth(), H = d.internal.pageSize.getHeight(), end = H - 46, y = 0;
    var cols = [M, M + 66, M + 112, M + 246, W - M - 46], wide = [60, 40, 122, W - M - 46 - (M + 246) - 12, 46];
    function font(bold, size, c) { d.setFont('tc', bold ? 'bold' : 'normal'); d.setFontSize(size); d.setTextColor(c || '#1a1a1a'); }
    function fit(t, w) { t = String(t || ''); if (d.getTextWidth(t) <= w) return t; while (t && d.getTextWidth(t + '\u2026') > w) t = t.slice(0, -1); return t + '\u2026'; }
    function heads() { font(false, 8, '#777777'); ['TIMECODE', 'MINUTE', 'NAME', 'DESCRIPTION', 'CLIP'].forEach(function (t, i) { d.text(t, cols[i], y); }); y += 7; d.setDrawColor('#d5d5d2'); d.setLineWidth(.6); d.line(M, y, W - M, y); }
    function room(need, table) { if (y + need <= end) return; d.addPage(); y = M + 6; if (table) heads(); }
    var hex = [0, 1].map(function (i) { return cssHex(ctColor(teamCt(x, i))); });
    d.setProperties({ title: x.home + ' ' + score + ' ' + x.away, creator: 'Timecode' });
    y = M + 14; font(true, 18); d.splitTextToSize(x.home + ' ' + score + ' ' + x.away, W - 2 * M).forEach(function (t) { d.text(t, M, y); y += 22; });
    font(false, 10, '#666666'); y -= 4; d.text(fit([x.competition, longDate(x.created_at), 'Logged by ' + (x.shared ? x.by : (S.profile && S.profile.display_name) || S.email)].filter(Boolean).join('  \u00b7  '), W - 2 * M), M, y); y += 28;
    heads();
    events.forEach(function (r) {
      if (r.kind === 'marker') {
        room(30, true); d.setFillColor(isBreak(r) ? '#ecb92e' : '#38c97b'); d.rect(M, y + 3, W - 2 * M, 20, 'F');
        font(true, 9.5, '#101510'); d.text(tcShort(r.tc), M + 6, y + 16.5); if (!isBreak(r)) d.text(String(r.min_label || ''), cols[1], y + 16.5); d.text(fit(String(r.what || '').toUpperCase(), 300), cols[2], y + 16.5); y += 26; return;
      }
      font(false, 10); var lines = d.splitTextToSize(String(r.what || ''), wide[3]), need = Math.max(1, lines.length) * 13 + 9; room(need, true);
      var b = y + 14.5; font(false, 10, '#8a6900'); d.text(r.tc == null ? '' : tcShort(r.tc), cols[0], b); font(true, 10); d.text(r.min_label === '-' ? '' : String(r.min_label || ''), cols[1], b);
      if (r.team === 0 || r.team === 1) { d.setFillColor(hex[r.team]); d.setDrawColor('#bbbbbb'); d.setLineWidth(.4); d.circle(cols[2] + 3, b - 3.5, 3, 'FD'); }
      font(false, 10); d.text(fit(r.who, wide[2] - 12), cols[2] + 12, b); lines.forEach(function (t, i) { d.text(t, cols[3], b + i * 13); }); font(true, 10, '#157a47'); d.text(fit(r.evs, wide[4]), cols[4], b);
      y += need; d.setDrawColor('#e6e6e3'); d.setLineWidth(.5); d.line(M, y, W - M, y);
    });
    if (!events.length) { font(false, 10, '#666666'); d.text('Nothing was logged in this match', M, y + 18); y += 24; }
    var notes = parseNotes(x.notes);
    if (notes.length) {
      room(60); y += 28; font(true, 12); d.text('Notes', M, y); y += 6;
      notes.forEach(function (n) { font(false, 10); var lines = d.splitTextToSize(n.t, W - M - cols[2]); room(lines.length * 13 + 6); font(false, 10, '#777777'); d.text(n.tc != null ? tcShort(n.tc) : '', cols[0], y + 13); d.text(String(n.min || ''), cols[1], y + 13); font(false, 10); lines.forEach(function (t, i) { d.text(t, cols[2], y + 13 + i * 13); }); y += lines.length * 13 + 5; });
    }
    var n = d.getNumberOfPages(); for (var i = 1; i <= n; i++) { d.setPage(i); font(false, 8, '#8a8a8a'); d.text('Timecode', M, H - 24); d.text(i + ' / ' + n, W - M, H - 24, { align: 'right' }); }
    saveFile(d.output('blob'), fileName(x, score, 'pdf'));
  }
  function cssHex(c) { var k = document.createElement('canvas').getContext('2d'); k.fillStyle = c; return /^#/.test(k.fillStyle) ? k.fillStyle : '#888888'; }
  /* An icon that opens a two-line list: CSV or PDF. */
  function exportBtn(get) {
    var list = h('div', { class: 'gpl expl', hidden: true, role: 'menu' }), btn = h('button', { class: 'iconbtn shrb', 'aria-label': 'Export', title: 'Export', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: function () { show(list.hidden); } }), el = h('span', { class: 'gpick' }, btn, list);
    btn.innerHTML = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3.500M7.500 8 12 3.500 16.500 8"/><path d="M4 14.500v4A2 2 0 0 0 6 20.500h12a2 2 0 0 0 2-2v-4"/></svg>';
    function away(e) { if (!el.contains(e.target)) show(false); }
    function esc(e) { if (e.key !== 'Escape') return; if (el.isConnected) { e.preventDefault(); e.stopPropagation(); btn.focus(); } show(false); }
    function show(o) { list.hidden = !o; btn.setAttribute('aria-expanded', String(o)); window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', esc, true); if (o) { window.addEventListener('pointerdown', away, true); window.addEventListener('keydown', esc, true); } }
    [['CSV file', exportCsv], ['PDF file', exportPdf]].forEach(function (o) {
      list.appendChild(h('button', { role: 'menuitem', text: o[0], onclick: async function () {
        var g = get(); show(false); if (!g) { toast('Still loading, try again'); return; }
        try { await o[1](g.x, g.events, g.score); } catch (e) { toast('Could not make the file. Check your connection.'); }
      } }));
    });
    return el;
  }
  /* ================= clock ================= */
  /* Timecode is the time of day from the laptop clock, plus the match's offset. */
  function offset() { var m = match(); return ((m && m.tc_offset_min) || 0) + tcOff / 60; }
  /* Seconds between EVS and this device's clock, set in Sync timecode. Kept on the device, because every clock is off by its own amount. */
  var tcOff = (function () { try { var v = Number(localStorage.getItem('ml:tcoff')); return isFinite(v) ? v : 0; } catch (e) { return 0; } })(), tcSeen = 0;
  function setTcOff(v) { tcOff = v; tcSeen = Date.now() + 15000; try { if (v) localStorage.setItem('ml:tcoff', String(v)); else localStorage.removeItem('ml:tcoff'); } catch (e) { /* only for this visit */ } }
  function halfDay(s) { return ((s + 43200) % 86400 + 86400) % 86400 - 43200; }
  function shiftTc(t, by) { return t == null ? t : ((t + by) % 86400 + 86400) % 86400; }
  /* Moves kick-offs with the clock, so the minutes stay right. ids: the rows whose timecodes move too; notes: also those of the match notes. */
  function moveMatch(m, by, ids, notes) {
    Object.keys(m.periods || {}).forEach(function (k) { if (m.periods[k] && m.periods[k].ko != null) m.periods[k].ko = shiftTc(m.periods[k].ko, by); });
    S.events.forEach(function (e) { if (ids[e.id]) { e.tc = shiftTc(e.tc, by); queue('events', 'up', e.id, e); } });
    if (notes && m.notes) m.notes = notesText(parseNotes(m.notes).map(function (n) { n.tc = shiftTc(n.tc, by); return n; }));
    if (comp.stamp && comp.stamp.tc != null) comp.stamp.tc = shiftTc(comp.stamp.tc, by);
    saveMatch(m); writeCache(); renderAll();
  }
  function syncIcon() {
    var e = h('span', { class: 'synic', 'aria-hidden': 'true' });
    e.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 0 0-14.3-4L3 10"/><path d="M3 4v6h6"/><path d="M4 13a8 8 0 0 0 14.3 4l2.7-3"/><path d="M21 20v-6h-6"/></svg>';
    return e;
  }
  /* The box holds a full minute EVS is about to reach; Sync is pressed as EVS gets there. */
  function openSync() {
    if (PHONE) return; if (notesOpen()) closeNotes();
    var m = match(), rows = m ? S.events.filter(function (e) { return e.tc != null; }).length : 0, pressed = 0;
    var next = L.fmtTC(L.todTC(Date.now() + 65000, offset())).slice(0, 5);
    var inp = h('input', { id: 'syTime', value: next, inputmode: 'numeric', maxlength: '5', autocomplete: 'off', 'aria-label': 'Hours and minutes EVS is about to reach' });
    inp.addEventListener('input', function () { var d = inp.value.replace(/\D/g, '').slice(0, 4); inp.value = d.length > 2 ? d.slice(0, 2) + ':' + d.slice(2) : d; });
    var fix = rows ? h('input', { type: 'checkbox', class: 'switch', checked: true }) : null;
    var body = h('form', { class: 'mb syb', novalidate: true, onsubmit: function (e) {
      e.preventDefault(); var now = pressed && Date.now() - pressed < 2000 ? pressed : Date.now(), t = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(inp.value);
      if (!t) { toast('Enter hours and minutes, like 17:12'); inp.focus(); return; }
      applySync(halfDay(t[1] * 3600 + t[2] * 60 - L.todTC(now, (m && m.tc_offset_min) || 0)), !!fix && fix.checked);
    } }, h('p', { text: 'Type a time that EVS is about to reach. Press Sync the moment EVS shows it.' }),
      h('div', { class: 'syrow' }, h('label', { class: 'sybox' }, inp, h('i', { text: ':00:00' })),
        /* timed from the press, not the release */
        h('button', { class: 'btn primary', type: 'submit', text: 'Sync', onpointerdown: function () { pressed = Date.now(); } })),
      h('div', { class: 'sylap' }, h('span', { text: TOUCH ? 'This iPad' : 'This laptop' }), h('b', { id: 'syLap' })),
      fix ? h('label', { class: 'gadm' }, fix, h('span', { text: 'Also correct the ' + (rows === 1 ? 'row' : rows + ' rows') + ' already logged' })) : null);
    openModal('Sync timecode', body, [h('button', { class: 'btn', text: 'Cancel', onclick: closeModal })]);
    $('modal').classList.add('symodal'); $('modal').style.width = 'min(440px,calc(100% - 32px))'; tickSync(); inp.focus(); inp.select();
  }
  function tickSync() { var e = $('syLap'); if (e) e.textContent = L.fmtTC(L.todTC(Date.now(), 0)).slice(0, 8); }
  function applySync(off, all) {
    var was = tcOff, by = halfDay(off - was), m = match(), ids = {};
    if (all) S.events.forEach(function (e) { if (e.tc != null) ids[e.id] = 1; });
    setTcOff(off); if (m) moveMatch(m, by, ids, all);
    closeModal(); tick(); if (m) $('who').focus();
    toast('Timecode synced', 'Undo', function () {
      setTcOff(was); if (m && S.matchId === m.id) moveMatch(match(), -by, ids, all); tick();
    });
  }
  /* The match is live from Kick off until Full time (or the end of extra time); penalties count as live. */
  function isLive(m) {
    if (!m || m.ended_at) return false;
    var p = m.periods || {}, cur = L.currentPeriodKey(p);
    if (!cur) return false;
    if (cur === 'p') return true;
    return !((cur === 'h2' || cur === 'e2') && p[cur].ended);
  }
  function tick() {
    if (!match()) tickHome();
    if (notesOpen()) tickNotes();  /* the empty line keeps ticking until you type, in match and general notes */
    var m = match(), st = L.stampAt(m ? m.periods : {}, Date.now(), offset()), live = isLive(m);
    /* between sessions: a calm grey hours:minutes; live: the running timecode in yellow */
    /* seconds and frames also run for a moment after a sync, to compare with EVS */
    $('tcNow').textContent = live || Date.now() < tcSeen ? L.fmtTC(st.tc) : L.fmtTC(st.tc).slice(0, 5); tickSync();
    $('tcNow').className = live ? 'tc' : 'tc idle';
    /* before kick-off (also with no match open) it reads 0' so the line is never empty */
    $('minNow').textContent = st.minVal != null ? st.minLabel : (!st.period ? "0'" : '');
    renderStamp();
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
    toast(savedText(m), 'Undo', function () { m.ended_at = null; saveMatch(m); switchMatch(id); });
  }
  /* The red x next to Settings: ends the open match at any point, after a confirmation. */
  function confirmEnd() {
    var m = match(); if (!m || m.ended_at) return;
    /* not kicked off yet: leaving throws the match away instead of saving it to Past matches */
    if (!S.events.some(function (e) { return e.kind === 'marker'; })) {
      openModal('Exit this match?', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'All log entries will be deleted.' })),
        [h('button', { class: 'btn quiet', text: 'Cancel', onclick: closeModal }), h('button', { class: 'btn danger', text: 'Exit', onclick: function () {
          closeModal(); ui.endArmed = false; clearTimeout(ui.endT);
          var id = m.id; S.matches = S.matches.filter(function (x) { return x.id !== id; }); queue('matches', 'del', id);
          try { var c = readCache(); if (c.events) { delete c.events[id]; localStorage.setItem(ck(), JSON.stringify(c)); } } catch (e) {}
          switchMatch(null); flush().then(function () { if (credits()) fetchUsage(); }); toast('Match not saved');
        } })]);
      $('modal').style.width = 'min(420px,calc(100% - 32px))';
      return;
    }
    openModal('End this session?', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'Logs will be saved to Past matches.' })),
      [h('button', { class: 'btn quiet', text: 'Cancel', onclick: closeModal }), h('button', { class: 'btn danger', text: 'End session', onclick: function () {
        closeModal(); ui.endArmed = false; clearTimeout(ui.endT);
        m.ended_at = new Date().toISOString(); saveMatch(m); flush();
        var id = m.id; switchMatch(null);
        toast(savedText(m), 'Undo', function () { m.ended_at = null; saveMatch(m); switchMatch(id); });
      } })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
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
    toast(step.label + ' at ' + tcShort(tc), 'Undo', undoLast);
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

  /* Left of the log inputs: a grey live preview of the timecode; it turns yellow and freezes on the first keystroke. */
  function renderStamp() {
    var el = $('stamp'), m = match();
    if (!m) return;
    var st = comp.stamp || L.stampAt(m.periods || {}, Date.now(), offset());
    el.classList.toggle('live', !comp.stamp);
    $('stTc').textContent = tcShort(st.tc);
    $('stMin').textContent = st.minLabel && st.minLabel !== '-' ? st.minLabel : '';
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
    markDup('');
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
  /* After the name: skip the description when a hotkey already filled it in and go to the clip box. */
  function afterWho() { if (whatInp.value.trim()) evsInp.focus(); else whatInp.focus(); }
  function pickWho(it) { whoInp.value = it.label; comp.whoRef = it.ref; whoMenu.hide(); ensureStamp(); afterWho(); }
  function pickWhat(it) { whatInp.value = it.label; whatMenu.hide(); ensureStamp(); }
  function resolveWho(text, past) {  /* past: the two teams of a finished match being edited */
    if (!text) return { who: '', kind: 'other', team: null, number: null };
    var nt = L.norm(text), t = past || teams();
    if (!past && comp.whoRef && L.norm(comp.whoRef.name) === nt) {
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
  function hasDup(r) { return !!ui.dup && r.kind !== 'marker' && String(r.evs || '').trim() === ui.dup; }
  function markDup(clip) {
    if ((ui.dup || '') === clip) return;
    ui.dup = clip; evsInp.classList.toggle('dup', !!clip); evsInp.setAttribute('aria-invalid', String(!!clip));
    renderLog(); var row = clip && $('log').querySelector('.evs.dup'); if (row) row.scrollIntoView({ block: 'nearest' });
  }
  function commit() {
    var m = match();
    if (!m) { openNewMatch(); return; }
    var whoText = whoInp.value.trim(), whatText = whatInp.value.trim();
    if (!whoText && !whatText) { whoInp.focus(); return; }
    var clip = evsInp.value.trim();
    if (clip && S.events.some(function (r) { return r.kind !== 'marker' && String(r.evs || '').trim() === clip; })) {
      /* a clip number already in the log: red outline here and on the row that has it, and stay in the box to fix it */
      markDup(clip);
      evsInp.focus(); evsInp.select(); return;
    }
    var what = whatText;  /* descriptions are kept exactly as typed: no suggestions, nothing learnt */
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
        else if (e.key === 'Enter') { e.preventDefault(); afterWho(); }
      }
    });
    function showWhat() { whatMenu.hide(); }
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
        evsInp.focus();  /* the clip box is next; Enter there logs the row */
      }
    });
    evsInp.addEventListener('input', function () { markDup(''); composerChanged(); });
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
      return hasDup(r) || toks.every(function (x) { return hay.indexOf(x) >= 0; });
    });
    /* kick off, half time etc. stay visible under every filter so the AP keeps their bearings */
    if (ui.teams.length) list = list.filter(function (r) { return r.kind === 'marker' || hasDup(r) || (r.team != null && ui.teams.indexOf(r.team) >= 0); });
    if (ui.tones.length) list = list.filter(function (r) { return r.kind === 'marker' || hasDup(r) || ui.tones.indexOf(toneOfRow(r)) >= 0; });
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
    if (!match()) return;
    var rows = visible();
    box.appendChild(h('div', { class: 'lh' }, h('span', { text: 'Timecode' }), h('span', { text: 'Minute' }), h('span', { text: 'Name' }), h('span', { text: 'Description' }), h('span', { class: 'r', text: 'Clip' }), h('span')));
    if (!S.events.length) { box.appendChild(h('div', { class: 'blank' }, h('div', null, h('div', { text: 'Nothing logged yet' }), h('div', { class: 'blank2', text: settings().useHk && !TOUCH ? 'Press 1 to log kick off' : (TOUCH ? 'Tap' : 'Click') + ' Kick off when the match starts' })))); return; }
    if (!rows.length) { box.appendChild(h('div', { class: 'blank', text: 'No rows match' })); return; }
    rows.forEach(function (r) {
      if (r.kind === 'marker') { box.appendChild(markerRow(r)); return; }
      var whoCell = h('div', { class: 'who' });
      if (r.team === 0 || r.team === 1) whoCell.appendChild(h('span', { class: 'dot t' + r.team }));
      whoCell.appendChild(inlineEdit(r.who, 'Name', function (v) {
        var w = resolveWho(v); r.who = w.who; r.kind = w.kind; r.team = w.team; r.number = w.number;
        queue('events', 'up', r.id, r); writeCache(); renderAll();
      }));
      if (r.kind === 'team') whoCell.appendChild(h('span', { class: 'teamtag', text: 'Team' }));
      var evs = h('input', { class: 'evs' + (r.evs ? ' has' : ''), value: r.evs, placeholder: '', 'aria-label': 'EVS clip number', inputmode: 'numeric', autocomplete: 'off' });
      if (hasDup(r)) { evs.classList.add('dup'); evs.style.width = 'calc(' + r.evs.length + 'ch + 26px)'; }
      evs.addEventListener('change', function () {
        r.evs = evs.value.trim(); evs.classList.toggle('has', !!r.evs);
        queue('events', 'up', r.id, r); writeCache(); renderFilters();
      });
      evs.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === 'Escape') evs.blur(); });
      box.appendChild(h('div', { class: 'lr' + (ui.flash === r.id ? ' new' : '') },
        h('div', { class: 'c-tc' + (r.tc == null ? ' none' : ''), text: tcShort(r.tc) }),
        h('div', { class: 'c-min', text: r.min_label }),
        whoCell,
        descCell(r),
        evs,
        h('button', { class: 'del', 'aria-label': 'Delete row', text: '\u00d7', onclick: function () { deleteEvent(r); } })));
    });
    ui.flash = null;
  }
  /* Click a logged description to edit it: Enter or clicking away saves, Esc cancels. Typed names are matched to the AP's own list and new ones are learned. */
  /* Name and description in a logged row: plain text that shows a box on hover and edits in place. Enter or click away saves, Esc undoes. */
  /* logged rows, notes and the preview show hours:minutes:seconds; only the big clocks show frames */
  function tcShort(tc) { var t = L.fmtTC(tc); return /^\d\d:\d\d:\d\d:\d\d$/.test(t) ? t.slice(0, 8) : t; }
  function goalKeys() { var k = eventKeys(); return { goal: k[0] && k[0][1], own: k[1] && k[1][1] }; }
  function inlineEdit(value, label, onSave) {
    var inp = h('input', { class: 'ined', value: value || '', 'aria-label': label, autocomplete: 'off', spellcheck: 'false', title: 'Click to edit' });
    var orig = value || '';
    inp.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); inp.value = orig; inp.blur(); }
    });
    inp.addEventListener('blur', function () { var v = inp.value.trim(); if (v !== orig) { orig = v; onSave(v); } else inp.value = orig; });
    return inp;
  }
  function descCell(r) {
    return h('div', { class: 'desc' }, inlineEdit(r.what, 'Description', function (v) {
      r.what = v; delete r.tone;
      queue('events', 'up', r.id, r); writeCache(); renderAll();
    }));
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
      h('div', { class: 'c-tc', text: tcShort(r.tc) }),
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
    box.hidden = true; ui.teams = []; ui.tones = [];  /* team / positive / negative filters are switched off for now */
    if (box.hidden || !rows.length) return;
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
  /* Clicking a player opens a small editor to fix names or numbers the reader got wrong. It never logs anything. */
  function editPlayer(ti, p) {
    var m = match(); if (!m) return;
    var oldName = p.name, oldNo = p.number;
    var nm = h('input', { value: p.name, 'aria-label': 'Player name', autocomplete: 'off', spellcheck: 'false' });
    var no = h('input', { value: p.number ? String(p.number) : '', 'aria-label': 'Shirt number', inputmode: 'numeric', autocomplete: 'off', class: 'mono' });
    no.addEventListener('input', function () { no.value = no.value.replace(/\D/g, '').slice(0, 3); });
    /* starters can be given a position the pitch knows, which moves them from the list onto the pitch */
    var posSel = null;
    if (p.starter) {
      posSel = h('select', { 'aria-label': 'Position' }, h('option', { value: '', text: 'No position' }));
      L.POSITIONS.forEach(function (c) { var o = h('option', { value: c, text: c }); if (p.position === c) o.selected = true; posSel.appendChild(o); });
    }
    function save() {
      var name = nm.value.trim();
      if (!name) { toast('Enter a name'); return; }
      p.name = name; p.number = Number(no.value) || 0;
      if (posSel) p.position = posSel.value;
      (m.lineups[ti].subs || []).forEach(function (x) { if (x.off === oldNo) x.off = p.number; if (x.on === oldNo) x.on = p.number; });
      /* keep rows already logged for this player in step with the correction */
      S.events.forEach(function (r) {
        if (r.kind === 'player' && r.team === ti && r.number === oldNo && r.who === oldName) { r.who = p.name; r.number = p.number; queue('events', 'up', r.id, r); }
      });
      saveMatch(m); writeCache(); closeModal(); renderAll();
    }
    function remove() {
      var pl = m.lineups[ti].players, k = pl.indexOf(p);
      if (k >= 0) pl.splice(k, 1);
      m.lineups[ti].subs = (m.lineups[ti].subs || []).filter(function (x) { return x.off !== p.number && x.on !== p.number; });
      saveMatch(m); closeModal(); renderAll();
    }
    [nm, no].forEach(function (i) { i.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); save(); } }); });
    openModal((ti ? m.away : m.home) + (p.position ? ' \u00b7 ' + p.position : p.starter ? '' : ' \u00b7 Bench'),
      h('div', { class: 'mb pedit' }, h('div', { class: 'pe-no' }, h('div', { class: 'label', text: 'Number' }), no), h('div', { class: 'pe-nm' }, h('div', { class: 'label', text: 'Name' }), nm), posSel ? h('div', { class: 'pe-pos' }, h('div', { class: 'label', text: 'Position' }), posSel) : null),
      [(m.lineups[ti].subs || []).some(function (x) { return x.off === p.number || x.on === p.number; }) ? h('button', { class: 'btn quiet', style: 'margin-right:auto', text: 'Undo substitution', onclick: function () { var rs = m.lineups[ti].subs.filter(function (x) { return x.off === p.number || x.on === p.number; }), r = rs[rs.length - 1]; closeModal(); undoSub(ti, 0, r.off, r.on); } }) : null, h('button', { class: 'btn quiet', text: 'Cancel', onclick: closeModal }), h('button', { class: 'btn primary', text: 'Save', onclick: save })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
    setTimeout(function () { nm.focus(); nm.select(); }, 0);
  }

  /* A player the screenshot missed, or a whole team typed in by hand. */
  function addPlayer(ti, bench) {
    var m = match(); if (!m) return;
    m.lineups = Array.isArray(m.lineups) ? m.lineups : [{ players: [] }, { players: [] }];
    var lu = m.lineups[ti] = m.lineups[ti] || { players: [] }; lu.players = lu.players || [];
    var starter = bench == null ? lu.players.filter(function (q) { return q.starter; }).length < 11 : !bench;
    var no = h('input', { 'aria-label': 'Shirt number', inputmode: 'numeric', autocomplete: 'off', class: 'mono' }), nm = h('input', { 'aria-label': 'Player name', autocomplete: 'off', spellcheck: 'false' });
    no.addEventListener('input', function () { no.value = no.value.replace(/\D/g, '').slice(0, 3); });
    var pos = h('select', { 'aria-label': 'Position' }, h('option', { value: '', text: 'No position' }));
    L.POSITIONS.forEach(function (c) { pos.appendChild(h('option', { value: c, text: c })); });
    var on = h('button', { type: 'button', text: 'Starting', onclick: function () { side(true); } }), off = h('button', { type: 'button', text: 'Bench', onclick: function () { side(false); } });
    function side(st) { starter = st; on.setAttribute('aria-pressed', String(st)); off.setAttribute('aria-pressed', String(!st)); pos.disabled = !st; if (!st) pos.value = ''; }
    side(starter);
    function add(more) {
      var name = nm.value.trim(), n = Number(no.value) || 0;
      if (!n) { toast('Enter a number'); no.focus(); return; }
      if (!name) { toast('Enter a name'); nm.focus(); return; }
      var same = lu.players.filter(function (q) { return q.number === n; })[0]; if (same) { toast('Number ' + n + ' is already ' + same.name); no.focus(); no.select(); return; }
      lu.players.push({ number: n, name: name, starter: starter, position: starter ? pos.value : '' });
      saveMatch(m); writeCache(); renderAll();
      if (more) addPlayer(ti, lu.players.filter(function (q) { return q.starter; }).length < 11 ? !starter : true); else { closeModal(); $('who').focus(); }
    }
    [nm, no].forEach(function (i) { i.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); add(false); } }); });
    openModal((ti ? m.away : m.home) + ' \u00b7 Add player', h('div', { class: 'mb pedit padd' },
      h('div', { class: 'pe-no' }, h('div', { class: 'label', text: 'Number' }), no), h('div', { class: 'pe-nm' }, h('div', { class: 'label', text: 'Name' }), nm),
      h('div', { class: 'pe-two' }, h('div', { class: 'pside', role: 'group', 'aria-label': 'Starting or bench' }, on, off), pos)),
      [h('button', { class: 'btn', text: 'Add another', onclick: function () { add(true); } }), h('button', { class: 'btn primary', text: 'Add', onclick: function () { add(false); } })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))'; no.focus();
  }

  /* ================= substitutions: drag a bench player onto a starter ================= */
  function eyeIcon() {
    var e = document.createElement('span'); e.className = 'eyeic';
    e.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
    return e;
  }
  /* a football per goal (red-tinted for an own goal), top right of the player's circle */
  var BALL_SVG = "<svg viewBox='0 0 24 24' width='100%' height='100%' aria-hidden='true'><circle cx='12' cy='12' r='12' fill='#fff'/><circle cx='12' cy='12' r='9.4' fill='currentColor'/><clipPath id='bc'><circle cx='12' cy='12' r='9.4'/></clipPath><g clip-path='url(#bc)'><circle cx='12.2' cy='12.3' r='7.9' fill='#fff'/><g fill='currentColor'><polygon points='14.47,10.47 16.98,13.27 15.10,16.52 11.42,15.74 11.03,12.00'/><polygon points='15.88,0.98 18.16,4.12 15.88,7.26 12.19,6.06 12.19,2.18'/><polygon points='24.10,12.30 21.82,15.44 18.13,14.24 18.13,10.36 21.82,9.16'/><polygon points='15.88,23.62 12.19,22.42 12.19,18.54 15.88,17.34 18.16,20.48'/><polygon points='2.57,19.29 2.57,15.42 6.26,14.22 8.54,17.35 6.26,20.49'/><polygon points='2.57,5.31 6.26,4.11 8.54,7.25 6.26,10.38 2.57,9.18'/></g></g></svg>";
  function ballMarks(list, inline) {
    if (!list || !list.length) return null;
    var box = h('span', { class: 'balls' + (inline ? ' inl' : ''), title: list.map(function (g) { return g === 'own' ? 'Own goal' : 'Goal'; }).join(', ') });
    list.slice(0, 3).forEach(function (g) { var e = h('span', { class: 'ball' + (g === 'own' ? ' og' : '') }); e.innerHTML = BALL_SVG; box.appendChild(e); });
    if (list.length > 3) box.appendChild(h('span', { class: 'bmore', text: '+' + (list.length - 3) }));
    return box;
  }
  function swapIcon() {
    var e = document.createElement('span'); e.className = 'swic';
    e.innerHTML = '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 0 1-13.7 5.6M4 12a8 8 0 0 1 13.7-5.6"/><path d="M18 2.5v4.2h-4.2M6 21.5v-4.2h4.2"/></svg>';
    return e;
  }
  function findP(ti, no) { return teams()[ti].players.filter(function (q) { return q.number === no; })[0]; }
  /* The incoming player takes the other's place on the pitch; the other goes to the bench. */
  function swapSquad(lu, off, on, toPitch) {
    var pl = lu.players, i = pl.indexOf(off), j = pl.indexOf(on);
    if (i >= 0 && j >= 0) { pl[i] = on; pl[j] = off; }
  }
  function undoSub(ti, no, offNo, onNo) {
    var m = match(); if (!m) return;
    var lu = m.lineups[ti], subs = lu.subs || [], k = -1;
    subs.forEach(function (x, i) { if (x.off === offNo && x.on === onNo) k = i; });
    if (k < 0) return;
    if (subs.some(function (x, i) { return i > k && x.off === onNo; })) { toast('Undo the later substitution first'); return; }
    var rec = subs[k], off = findP(ti, offNo), on = findP(ti, onNo);
    if (rec.sw && off && on) {
      swapSquad(lu, on, off);
      off.starter = true; off.position = rec.pos || ''; on.starter = false; on.position = rec.onpos || '';
    }
    lu.subs = subs.filter(function (x, i) { return i !== k; });
    saveMatch(m); renderSides();
  }
  function doSub(ti, off, on) {
    var m = match(); if (!m) return;
    var st = L.stampAt(m.periods || {}, Date.now(), offset());
    if (!st.period) {
      /* before kick-off it's a late lineup change, not a substitution: swap them with no minute or sub badge */
      var lu0 = m.lineups[ti], pos0 = off.position || '', onpos0 = on.position || '';
      swapSquad(lu0, off, on);
      on.starter = true; on.position = pos0; off.starter = false; off.position = '';
      saveMatch(m); renderSides();
      toast('', 'Undo', function () { swapSquad(lu0, on, off); off.starter = true; off.position = pos0; on.starter = false; on.position = onpos0; saveMatch(m); renderSides(); }, $(ti ? 'away' : 'home'));
      return true;
    }
    var lu = m.lineups[ti], rec = { off: off.number, on: on.number, min: st.minLabel, sw: 1, pos: off.position || '', onpos: on.position || '' };
    swapSquad(lu, off, on);
    on.starter = true; on.position = off.position || ''; off.starter = false; off.position = '';
    lu.subs = (lu.subs || []).concat([rec]);
    saveMatch(m); renderSides();
    toast('', 'Undo', function () { undoSub(ti, 0, off.number, on.number); }, $(ti ? 'away' : 'home'));
    return true;
  }

  /* The other way round: drag a starter off the pitch onto a bench row. */
  /* Swap two starters' places on the pitch (any two, goalkeeper included, red-carded players too). */
  function swapPlaces(ti, a, b) {
    var m = match(); if (!m || a === b) return;
    var lu = m.lineups[ti], pl = lu.players, i = pl.indexOf(a), j = pl.indexOf(b);
    if (i < 0 || j < 0) return;
    function apply() { var pa = a.position || '', pb = b.position || ''; a.position = pb; b.position = pa; var x = pl.indexOf(a), y = pl.indexOf(b); pl[x] = b; pl[y] = a; }
    apply(); saveMatch(m); renderSides();
    toast('', 'Undo', function () { apply(); saveMatch(m); renderSides(); }, $(ti ? 'away' : 'home'));
  }
  /* A starter can be dragged onto a bench row (substitution) or onto another starter (swap places).
     A red-carded player can only swap places. */
  function wirePitchDrag(el, ti, p, isRed) {
    el.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || !match()) return;
      var sx = e.clientX, sy = e.clientY, on = false, ghost, gw = 0, gh = 0, rows = [], mates = [], hot = null, panel = $(ti ? 'away' : 'home'), lastY = sy;
      function begin() {
        on = true; el._dragged = true;
        rows = isRed ? [] : Array.prototype.slice.call(panel.querySelectorAll('.pl.drag'));
        rows.forEach(function (r) { r.classList.add('elig'); });
        mates = Array.prototype.slice.call(panel.querySelectorAll('.pp, .pl.nopos')).filter(function (x) { return x !== el; });
        mates.forEach(function (x) { x.classList.add('swapok'); });
        document.body.classList.add('dragsub'); el.classList.add('lifted');
        ghost = h('div', { class: 'subghost' }, h('span', { class: 'disc', style: 'background:var(' + (ti ? '--away' : '--home') + ');color:var(' + (ti ? '--away-ink' : '--home-ink') + ')', text: String(p.number) }), h('span', { text: p.name }));
        document.body.appendChild(ghost); gw = ghost.offsetWidth; gh = ghost.offsetHeight;
      }
      function rowAt(x, y) {
        var pr = panel.getBoundingClientRect();
        if (x < pr.left || x > pr.right || y < pr.top || y > pr.bottom) return null;
        var best = null;
        rows.forEach(function (r) { var b = r.getBoundingClientRect(); if (y >= b.top - 2 && y <= b.bottom + 2) best = r; });
        if (best) return best;
        /* nearest team-mate on the pitch (within reach), or a no-position row under the pointer */
        var bd = 46;
        mates.forEach(function (el2) {
          var dc = el2.querySelector('.disc'), b = (dc || el2).getBoundingClientRect();
          var d = dc ? Math.hypot(x - (b.left + b.width / 2), y - (b.top + b.height / 2)) : (x >= b.left && x <= b.right && y >= b.top - 2 && y <= b.bottom + 2 ? 0 : 1e9);
          if (d < bd) { bd = d; best = el2; }
        });
        return best;
      }
      function move(ev) {
        if (!on) { if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return; begin(); }
        ghost.style.transform = 'translate3d(' + (ev.clientX - gw / 2) + 'px,' + (ev.clientY - gh - 6) + 'px,0) rotate(-2deg)';
        var pr = panel.getBoundingClientRect();
        if (ev.clientX >= pr.left && ev.clientX <= pr.right) { if (ev.clientY > pr.bottom - 40) panel.scrollTop += 10; else if (ev.clientY < pr.top + 40) panel.scrollTop -= 10; }
        var t = rowAt(ev.clientX, ev.clientY);
        if (t !== hot) { if (hot) hot.classList.remove('hot'); if (t) t.classList.add('hot'); hot = t; }
      }
      function finish(commit) {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel); window.removeEventListener('keydown', key, true);
        setTimeout(function () { el._dragged = false; }, 60);
        if (!on) return;
        document.body.classList.remove('dragsub'); el.classList.remove('lifted');
        rows.forEach(function (r) { r.classList.remove('elig', 'hot'); });
        mates.forEach(function (x) { x.classList.remove('swapok', 'hot'); });
        var target = commit ? hot : null, g = ghost;
        g.style.transition = 'transform .18s cubic-bezier(.2,.8,.3,1), opacity .18s'; g.style.opacity = '0';
        if (target) {
          var r = target.getBoundingClientRect();
          g.style.transform = 'translate3d(' + (r.left + 20) + 'px,' + (r.top + r.height / 2 - gh / 2) + 'px,0) scale(.5)';
          if (target.classList.contains('pl') && target.classList.contains('drag') && target._p) doSub(ti, p, target._p);
          else if (target._sp) swapPlaces(ti, p, target._sp);
        } else {
          var rr = el.getBoundingClientRect();
          g.style.transform = 'translate3d(' + (rr.left + rr.width / 2 - gw / 2) + 'px,' + (rr.top) + 'px,0)';
        }
        setTimeout(function () { g.remove(); }, 220);
      }
      function up() { finish(true); }
      function cancel() { finish(false); }
      function key(ev) { if (ev.key === 'Escape' && on) { ev.preventDefault(); ev.stopPropagation(); finish(false); } }
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', cancel); window.addEventListener('keydown', key, true);
    });
  }
  function wireSubDrag(row, ti, p) {
    if (TOUCH) row.addEventListener('touchmove', function (e) { if (row._hold) e.preventDefault(); }, { passive: false });
    row.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || e.pointerType === 'mouse' && e.buttons !== 1) return;
      var finger = e.pointerType === 'touch', hold = finger ? setTimeout(function () { hold = 0; if (!match()) return; row._hold = true; begin(); move(e); }, 260) : 0;
      var sx = e.clientX, sy = e.clientY, on = false, ghost, gw = 0, gh = 0, pps = [], hot = null, m = match();
      function begin() {
        on = true; row._dragged = true;
        var t = teams()[ti];
        pps = Array.prototype.slice.call(document.querySelectorAll('#' + (ti ? 'away' : 'home') + ' .pp, #' + (ti ? 'away' : 'home') + ' .pl.nopos'));
        pps.forEach(function (el) { if (!el.classList.contains('redc')) el.classList.add('elig'); });
        document.body.classList.add('dragsub'); row.classList.add('lifted');
        ghost = h('div', { class: 'subghost' }, h('span', { class: 'disc', style: 'background:var(' + (ti ? '--away' : '--home') + ');color:var(' + (ti ? '--away-ink' : '--home-ink') + ')', text: String(p.number) }), h('span', { text: p.name }));
        document.body.appendChild(ghost); gw = ghost.offsetWidth; gh = ghost.offsetHeight;
        void t;
      }
      function nearest(x, y) {
        var best = null, bd = 46;
        pps.forEach(function (el) {
          if (!el.classList.contains('elig')) return;
          var dc = el.querySelector('.disc'), r = (dc || el).getBoundingClientRect(), d = dc ? Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2)) : (x >= r.left && x <= r.right && y >= r.top - 2 && y <= r.bottom + 2 ? 0 : 1e9);
          if (d < bd) { bd = d; best = el; }
        });
        return best;
      }
      function move(ev) {
        if (!on) { if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return; if (finger) { finish(false); return; } begin(); }
        ghost.style.transform = 'translate3d(' + (ev.clientX - gw / 2) + 'px,' + (ev.clientY - gh - 6) + 'px,0) rotate(-2deg)';
        var t = nearest(ev.clientX, ev.clientY);
        if (t !== hot) { if (hot) hot.classList.remove('hot'); if (t) t.classList.add('hot'); hot = t; }
      }
      function finish(commit) {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel); window.removeEventListener('keydown', key, true);
        clearTimeout(hold); row._hold = false;
        setTimeout(function () { row._dragged = false; }, 60);
        if (!on) return;
        document.body.classList.remove('dragsub'); row.classList.remove('lifted');
        pps.forEach(function (el) { el.classList.remove('elig', 'hot'); });
        var target = commit ? hot : null, g = ghost;
        g.style.transition = 'transform .18s cubic-bezier(.2,.8,.3,1), opacity .18s';
        if (target) {
          var r = (target.querySelector('.disc') || target).getBoundingClientRect();
          g.style.transform = 'translate3d(' + (r.left + r.width / 2 - gw / 2) + 'px,' + (r.top + r.height / 2 - gh / 2) + 'px,0) scale(.35)'; g.style.opacity = '0';
          var off = teams()[ti].players.filter(function (q) { return String(q.number) === target.getAttribute('data-no') && q.starter; })[0];
          if (off) doSub(ti, off, p);
        } else {
          var rr = row.getBoundingClientRect();
          g.style.transform = 'translate3d(' + rr.left + 'px,' + rr.top + 'px,0)'; g.style.opacity = '0';
        }
        setTimeout(function () { g.remove(); }, 220);
      }
      function up() { finish(true); }
      function cancel() { finish(false); }
      function key(ev) { if (ev.key === 'Escape' && on) { ev.preventDefault(); ev.stopPropagation(); finish(false); } }
      if (!m) return;
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', cancel); window.addEventListener('keydown', key, true);
    });
  }
  /* Lineup screenshots dropped on (or chosen from) a side panel are read and fill the pitch and bench. */
  /* ti: the side the screenshot was dropped on. A side that already has players is only replaced after a yes. */
  function panelShots(m, files, ti) {
    var lu = (m && m.lineups && m.lineups[ti]) || {}, full = (lu.players || []).length, sb = (lu.subs || []).length;
    if (!full || !Array.prototype.some.call(files || [], function (f) { return f && /^image\//.test(f.type); })) { readPanel(m, files, ti); return; }
    files = Array.prototype.slice.call(files);
    openModal('Replace ' + (ti ? m.away : m.home) + '\u2019s lineup?', sb ? h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: sb === 1 ? 'The substitution you made will be removed.' : 'The ' + sb + ' substitutions you made will be removed.' })) : h('span'),
      [h('button', { class: 'btn', text: 'Cancel', onclick: closeModal }), h('button', { class: 'btn primary', text: 'Replace', onclick: function () { closeModal(); toast('Reading lineup\u2026'); readPanel(m, files, ti); } })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  function readPanel(m, files, ti) {
    var list = Array.prototype.filter.call(files || [], function (f) { return f && /^image\//.test(f.type); }).slice(0, MAX_SHOTS);
    if (!list.length || !m) return;
    var shots = list.map(function (f) { return { blob: f, url: URL.createObjectURL(f) }; });
    var blank = { blankHome: !m.home || m.home === 'Home', blankAway: !m.away || m.away === 'Away' };
    loadLineups(m, function () { return fetchLineups(shots, m.id); }, blank, function () { shots.forEach(function (x) { URL.revokeObjectURL(x.url); }); }, ti);
  }
  function wirePanelDrop(box, ti) {
    if (box._drop) return; box._drop = true;
    box.addEventListener('dragover', function (e) { if (!match() || !e.dataTransfer || Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') < 0) return; e.preventDefault(); box.classList.add('dropping'); });
    box.addEventListener('dragleave', function (e) { if (!box.contains(e.relatedTarget)) box.classList.remove('dropping'); });
    box.addEventListener('drop', function (e) { if (!match()) return; e.preventDefault(); box.classList.remove('dropping'); panelShots(match(), e.dataTransfer.files, ti); });
  }
  function renderSides() {
    var t = teams(), m = match();
    var counts = L.countBy(S.events, function (r) { return r.kind === 'player' ? r.team + ':' + r.number : null; });
    /* red cards are the Red card hotkey's text logged against a player */
    var gk = goalKeys(), goals = {};
    S.events.forEach(function (r) { if (r.kind !== 'player') return; var g = L.isGoal(r.what, gk); if (g) (goals[r.team + ':' + r.number] = goals[r.team + ':' + r.number] || []).push(g); });
    var redWord = L.norm(eventKeys()[2][1]), reds = {};
    S.events.forEach(function (r) { if (r.kind === 'player' && L.norm(r.what) === redWord && !reds[r.team + ':' + r.number]) reds[r.team + ':' + r.number] = r.min_label && r.min_label !== '-' ? r.min_label : ''; });
    ['home', 'away'].forEach(function (id, ti) {
      var box = $(id); box.textContent = ''; wirePanelDrop(box, ti);
      if (!m) { box.appendChild(h('div', { class: 'ghost' }, h('span', { class: 'dot t' + ti }), h('span', { text: ti ? 'Away lineup' : 'Home lineup' }))); return; }
      var team = t[ti];
      if (ui.loading[m.id] && !team.players.length) { box.appendChild(h('div', { class: 'ghost loading' }, h('span', { class: 'spin' }), h('span', { text: 'Formatting lineup\u2026' }), h('span', { class: 'gsub', text: 'This should only take a few seconds' }))); return; }
      /* the same file picker serves an empty side and Replace lineup */
      var fid = 'pf' + ti, pf = h('input', { type: 'file', id: fid, accept: 'image/*', multiple: true, hidden: true });
      pf.addEventListener('change', function () { panelShots(m, Array.prototype.slice.call(pf.files), ti); pf.value = ''; });
      function addB() { return h('button', { text: '+ Add player', onclick: function () { addPlayer(ti); } }); }
      if (!team.players.length) {
        box.appendChild(h('label', { class: 'ghost pdz', for: fid }, h('span', { class: 'dz1', text: TOUCH ? 'Add lineup screenshots' : 'Drop lineup screenshots here' }), h('span', { class: 'dz2', text: TOUCH ? 'Tap to choose photos' : 'Or click to upload files' })));
        box.appendChild(h('div', { class: 'pfoot' }, addB())); box.appendChild(pf); return;
      }
      var starters = team.players.filter(function (p) { return p.starter; }), bench = team.players.filter(function (p) { return !p.starter; });
      var placed = L.layout(starters), placedSet = placed.map(function (x) { return x.player; });
      var pitch = h('div', { class: 'pitch s' + ti }, h('div', { class: 'mk half' }), h('div', { class: 'mk circle' }), h('div', { class: 'mk box' }), h('div', { class: 'mk six' }));
      var subOff = {}, subOn = {};
      team.subs.forEach(function (x) { subOff[x.off] = x; subOn[x.on] = x; });
      function byNo(no) { return team.players.filter(function (q) { return q.number === no; })[0]; }
      /* two players with the same shirt number (a misread) get a warning until the AP fixes one */
      var seenNo = {}; team.players.forEach(function (q) { seenNo[q.number] = (seenNo[q.number] || 0) + 1; });
      function dupW(p) { return seenNo[p.number] > 1 ? h('span', { class: 'dupw', title: 'Two players share number ' + p.number + '. Click a player to fix it.', text: '!' }) : null; }
      placed.forEach(function (x) {
        var p = x.player, n = counts[ti + ':' + p.number], came = subOn[p.number], rd = reds[ti + ':' + p.number];
        var el = h('button', { class: 'pp' + (rd != null ? ' redc' : ''), 'data-no': String(p.number), title: p.name + (p.position ? ' \u00b7 ' + p.position : ''), style: 'left:' + x.x + '%;top:' + x.y + '%', onclick: function () { if (el._dragged) return; editPlayer(ti, p); } },
          h('span', { class: 'disc', text: String(p.number) }, ballMarks(goals[ti + ':' + p.number]), rd != null ? h('span', { class: 'rcard' }) : null, came ? h('span', { class: 'sbadge' }, swapIcon()) : null),
          h('span', { class: 'pn' }, dupW(p), shortName(p.name)));
        el._sp = p; wirePitchDrag(el, ti, p, rd != null);
        pitch.appendChild(el);
      });
      box.appendChild(pitch);
      function list(label, players, nopos) {
        if (!players.length) return;
        box.appendChild(h('div', { class: 'grp label', text: label }));
        players.forEach(function (p) {
          var n = counts[ti + ':' + p.number], on = subOff[p.number], rd = reds[ti + ':' + p.number], gone = on && byNo(on.on), canDrag = !nopos && !on && rd == null;
          var row = h('button', { class: 'pl' + (on ? ' on' : '') + (canDrag ? ' drag' : '') + (nopos ? ' nopos' : '') + (rd != null ? ' redc' : ''), 'data-no': String(p.number), title: on ? 'Replaced by ' + (gone ? gone.name : '#' + on.on) + ' ' + on.min : canDrag ? 'Drag onto a starter to substitute' : nopos && rd == null ? 'Drag onto a bench player to substitute' : null,
            onclick: function () { if (row._dragged) return; editPlayer(ti, p); } },
            h('span', { class: 'n', text: String(p.number) }), h('span', null, p.name, dupW(p), nopos ? h('span', { class: 'dupw', title: 'No position. Click to add one.', text: '!' }) : null),
            h('span', { class: 'rt' }, goals[ti + ':' + p.number] ? ballMarks(goals[ti + ':' + p.number], true) : null, on ? h('span', { class: 'schip' }, swapIcon(), on.min) : null, rd != null ? h('span', { class: 'schip red' }, h('span', { class: 'rcard' }), rd) : null, null));
          if (canDrag) { row._p = p; wireSubDrag(row, ti, p); }
          if (nopos) { row._sp = p; wirePitchDrag(row, ti, p, rd != null); }
          box.appendChild(row);
        });
      }
      list('Starting, no position', starters.filter(function (p) { return placedSet.indexOf(p) < 0; }), true);
      list('Bench', bench);
      box.appendChild(h('div', { class: 'pfoot' }, addB(), h('button', { text: 'Replace lineup', onclick: function () { pf.click(); } }))); box.appendChild(pf);
    });
  }
  /* Fixed number hotkeys. Plain numbers work when no box has the cursor; hold Option (Alt) while typing. */
  var EVENT_DEFAULTS = { '2': 'goal', '3': 'own goal', '4': 'red card', '5': 'penalty conceded' };
  function cap1(t) { return t.charAt(0).toUpperCase() + t.slice(1); }
  /* Keys 2-5 can be renamed in Settings; the text is the button label and what gets filled into Description. */
  function eventKeys() {
    var hk = settings().hk;
    return ['2', '3', '4', '5'].map(function (n) {
      var t = String(hk[n] || '').trim() || EVENT_DEFAULTS[n];
      return [n, t.toLowerCase(), cap1(t)];
    });
  }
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
    var sr = $('search'); sr.disabled = !m; if (!m) sr.value = '';
    $('endBtn').hidden = !m || !!m.ended_at; $('notesBtn').hidden = !m || !!m.ended_at;
    bar.classList.toggle('nokeys', !settings().useHk);
    if (bar.hidden) return;
    function key(n, label, cls, disabled) {
      return h('button', { class: 'hkb' + (cls ? ' ' + cls : ''), 'data-key': n, disabled: !!disabled, title: 'Key ' + n, onclick: function () { runHotkey(n); } },
        h('kbd', { text: n }), h('span', { text: label }));
    }
    var peek = peekLabels(m), start = clockKey('start'), end = clockKey('end');
    bar.appendChild(key('1', start ? start.label : peek.start || 'Match over', start ? 'go' : '', !start));
    eventKeys().forEach(function (k) { bar.appendChild(key(k[0], k[2])); });
    if (!end && canEnd(m)) bar.appendChild(key('6', ui.endArmed ? 'Confirm end' : 'End session', 'endsess' + (ui.endArmed ? ' armed' : '')));
    else bar.appendChild(key('6', end ? end.label : peek.end || 'Half time', end ? 'stop' : '', !end));
  }
  function runHotkey(n) {
    if (!match()) return;
    var b = document.querySelector('.hkb[data-key="' + n + '"]');
    if (b) { b.classList.add('hit'); setTimeout(function () { b.classList.remove('hit'); }, 180); }
    var ev = eventKeys().filter(function (k) { return k[0] === n; })[0];
    if (ev) { fireHotkey(ev[1]); return; }
    if (n === '1' && clockKey('start')) doStep();
    if (n === '6') { if (clockKey('end')) doStep(); else if (canEnd(match())) endSession(); }
  }
  /* Team name, colour dot and score sit in the top panel, directly above each lineup. */
  /* Tap a big team name to rename it in place: Enter or clicking away saves, Esc cancels. */
  function editTeamName(ti) {
    var m = match(); if (!m) return;
    var el = $(ti ? 'hAway' : 'hHome'), nm = el.querySelector('.nm');
    var inp = h('input', { class: 'nm nmedit', value: ti ? m.away : m.home, maxlength: '30', 'aria-label': ti ? 'Away team name' : 'Home team name', autocomplete: 'off', spellcheck: 'false' });
    var done = false;
    ui.editingName = true;
    function finish(save) {
      if (done) return; done = true; ui.editingName = false;
      var v = inp.value.trim();
      if (save && v && v !== (ti ? m.away : m.home)) {
        if (ti) m.away = v; else m.home = v;
        saveMatch(m); renderAll(); return;
      }
      renderHeads(match());
    }
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      e.stopPropagation();
    });
    inp.addEventListener('blur', function () { finish(true); });
    nm.replaceWith(inp); inp.focus(); inp.select();
  }
  function renderHeads(m) {
    if (ui.editingName) return;
    var t = teams(), sc = L.scoreOf(S.events, goalKeys());
    [['hHome', 0], ['hAway', 1]].forEach(function (x) {
      var el = $(x[0]), ti = x[1]; el.textContent = '';
      if (!m) return;
      var goals = ti ? sc.a : sc.h, pk = ti ? sc.pa : sc.ph;
      el.appendChild(h('span', { class: 'dot t' + ti }));
      el.appendChild(h('button', { class: 'nm editable', title: 'Tap to rename', 'aria-label': 'Rename ' + (ti ? 'away' : 'home') + ' team', text: t[ti].name, onclick: function () { editTeamName(ti); } }));
      el.appendChild(h('span', { class: 'sc' }, String(goals), (sc.ph || sc.pa) ? h('span', { class: 'pk', text: '(' + pk + ')' }) : null));
    });
  }
  function tabTitle() { var n = (S.profile && S.profile.display_name || '').trim(); if ((readUsageCache() || {}).admin) n = (n.split(' ')[0] || 'Admin') + ' (admin)'; return n ? 'Timecode \u00b7 ' + n : 'Timecode'; }
  function renderTop() {
    var m = match();
    document.querySelector('.composer').hidden = !m || !!m.ended_at;
    renderHeads(m);
    if (!m) { document.title = tabTitle(); return; }
    var sc = L.scoreOf(S.events, goalKeys()), was = m.score || {};
    /* keep the saved score in step with the log so the match list can show it */
    if (['h', 'a', 'ph', 'pa'].some(function (k) { return (was[k] || 0) !== sc[k]; })) { m.score = sc; saveMatch(m); }
    document.title = tabTitle();
  }
  function renderAll() { if (notesOpen() && notesFor !== (match() ? match().id : 'home') && !(notesFor === 'home' && !match())) { $('notes').classList.remove('show'); $('notes').hidden = true; $('app').classList.remove('noting'); $('search').placeholder = 'Search logs\u2026'; $('search').value = ''; } renderHome(); applyColors(); renderTop(); renderStep(); renderFilters(); renderLog(); renderSides(); renderHotbar(); renderStamp(); tick(); }


  /* ================= home screen (no match open) ================= */
  function renderHome() {
    var on = !match(), app = $('app'), hs = $('homeScr');
    app.classList.toggle('onhome', on); hs.hidden = !on;
    if (!on) return;
    if (tabDrag) { tabDrag.again = true; return; }
    var keepFocus = document.activeElement && document.activeElement.id === 'homeSearch';
    hs.textContent = '';
    hs.appendChild(h('div', { class: 'hbar' },
      h('span', { class: 'hname' }, (S.profile && S.profile.display_name) || '', (readUsageCache() || {}).admin ? h('span', { class: 'hadm', text: ' \u00b7 admin' }) : null),
      h('button', { class: 'tcw', type: 'button', 'aria-label': 'Sync timecode', title: 'Sync timecode', onclick: openSync }, h('span', { class: 'hclock', id: 'homeTc' }), syncIcon()),
      h('span', { class: 'hbtns' }, h('button', { class: 'iconbtn', 'aria-label': 'Notes', title: 'Notes (Esc)', onclick: function () { if (notesOpen()) closeNotes(); else openNotes(); } }, noteIcon()), h('button', { class: 'iconbtn' + (invites.length ? ' dotted' : ''), id: 'groupsBtn', 'aria-label': 'Groups', title: 'Groups', onclick: openGroups }, groupIcon()), h('button', { class: 'iconbtn', 'aria-label': 'Help', title: 'Help', onclick: function () { openTutorial(false); } }, helpIcon()), h('button', { class: 'iconbtn', 'aria-label': 'Settings', title: 'Settings', onclick: openSettings }, gearIcon()))));
    var wrap = h('div', { class: 'hwrap' });
    wrap.appendChild(h('button', { class: 'newcard', onclick: openNewMatch },
      (function () { var s = h('span', { class: 'ncplus', 'aria-hidden': 'true' }); s.innerHTML = '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M10 2v16M2 10h16"/></svg>'; return s; })(),
      h('span', { class: 'nctext' }, h('span', { class: 'nct', text: 'New match' }), h('span', { class: 'ncs', text: 'Enter teams, competition and lineup screenshots' }))));

    if (PHONE && S.matches.length) wrap.appendChild(h('div', { class: 'lapnote', text: 'Log matches on a laptop or iPad' }));
    var all = S.matches.slice().sort(function (a, b) { return (b.created_at || '').localeCompare(a.created_at || ''); });
    /* the count sits right above the column of view icons */
    wrap.appendChild(h('div', { class: 'phead' }, h('div', { class: 'phin' }, h('span', { class: 'ptitle', text: 'Past matches' }), homeTab !== 'mine' ? h('span', { class: 'pcount', text: String((grpLogs[homeTab] || []).length) }) : all.length ? h('span', { class: 'pcount', text: String(all.length) }) : h('span')), h('span')));

    if (groups.length || sharedLogs().length) wrap.appendChild(groupTabs());
    var mine = homeTab === 'mine', draw = mine ? drawMine : drawGroupLogs, gq = null;
    if (!mine || all.length) {
      gq = h('input', { class: 'gsearch', id: 'homeSearch', placeholder: mine ? 'Search by team or competition' : 'Search by team, competition or user', 'aria-label': 'Search past matches', autocomplete: 'off', spellcheck: 'false', value: grpQ });
      gq.addEventListener('input', function () { grpQ = gq.value; draw(); });
      gq.addEventListener('keydown', function (e) { if (e.key === 'Escape' && grpQ) { e.stopPropagation(); gq.value = grpQ = ''; draw(); } });
      wrap.appendChild(gq);
    }
    var box = h('div', { class: 'plist', id: mine ? 'mlogs' : 'glogs' }); wrap.appendChild(box); hs.appendChild(wrap);
    draw(); if (!mine) fetchGroupLogs(homeTab);
    if (keepFocus && gq) { gq.focus(); gq.setSelectionRange(gq.value.length, gq.value.length); }
    tickHome();
    function drawMine() {
    box.textContent = ''; var list = findMatches(all), cnt = wrap.querySelector('.phead .pcount'); if (cnt) cnt.textContent = String(list.length);
    if (!all.length) box.appendChild(h('div', { class: 'pempty' }, h('div', { text: 'No matches yet' }), h('div', { class: 'pempty2', text: PHONE ? 'Log matches on a laptop or iPad and they will appear here.' : 'Matches you log will appear here.' })));
    else if (!list.length) box.appendChild(h('div', { class: 'pempty' }, h('div', { text: 'No matches found' })));
    var lastMonth = '';
    list.forEach(function (m) {
      var d = new Date(m.created_at), mon = isNaN(d) ? '' : d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
      if (mon !== lastMonth) { box.appendChild(h('div', { class: 'pmonth', text: mon })); lastMonth = mon; }
      var row = h('div', { class: 'prow' });
      function plain() {
        row.textContent = ''; row.classList.remove('asking');
        row.appendChild(h('button', { class: 'pmain', title: 'View log', onclick: function () { openSummary(m); }, onpointerenter: function () { loadEvents(m.id).catch(function () {}); }, onfocus: function () { loadEvents(m.id).catch(function () {}); } },
          h('span', { class: 'pdate mono', text: fmtDate(m.created_at) }),
          matchCell(m),
          h('span', { class: 'pcomp', text: m.competition || '' }),
          h('span', { class: 'picons' }, sharedNames(m).length ? h('span', { class: 'pnote pshare', title: 'Shared with ' + sharedNames(m).join(', ') }, groupIcon()) : null,
            hasNotes(m) ? h('span', { class: 'pnote', title: 'Has notes' }, noteIcon()) : null,
            h('span', { class: 'peye' }, eyeIcon()))));
        /* a match that is still being logged on another device can only be ended or left there */
        var off = !m.ended_at && !PHONE && idle.indexOf(m.id) >= 0; row.classList.toggle('off', off);
        if (off) row.appendChild(h('button', { class: 'btn sm primary presume', text: 'Resume', onclick: function (e) { resumeMatch(m.id, e.currentTarget); } }));
        else row.appendChild(m.ended_at ? h('button', { class: 'pdel', 'aria-label': 'Delete match', title: 'Delete match', text: '\u00d7', onclick: ask }) : h('span'));
      }
      function ask() {
        row.textContent = ''; row.classList.add('asking');
        var also = sharedWhere(m); row.appendChild(h('span', { class: 'pq' }, 'Delete ' + m.home + ' v ' + m.away + ' and its log?', h('span', { class: 'pqs', text: (also ? 'It will also be removed ' + (groupNames(m.group_ids).length ? 'from ' : 'for ') + also + '. ' : '') + 'This action cannot be undone.' })));
        row.appendChild(h('span', { class: 'pqb' }, h('button', { class: 'btn sm quiet', text: 'Cancel', onclick: plain }), h('button', { class: 'btn sm danger', text: 'Delete', onclick: function () { removeMatch(m.id); } })));
      }
      plain(); box.appendChild(row);
    });
    }
  }
  function removeMatch(id) {
    S.matches = S.matches.filter(function (x) { return x.id !== id; });
    queue('matches', 'del', id);
    try { var c = readCache(); if (c.events) { delete c.events[id]; localStorage.setItem(ck(), JSON.stringify(c)); } } catch (e) {}
    if (S.matchId === id) switchMatch(null); else { writeCache(); renderHome(); }
    toast('Match deleted');
  }
  function tickHome() { var e = $('homeTc'); if (e) e.textContent = L.fmtTC(L.stampAt({}, Date.now(), offset()).tc); }
  function gearIcon() {
    var e = document.createElement('span'); e.className = 'eyeic';
    e.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
    return e;
  }
  function noteIcon() {
    var e = document.createElement('span'); e.className = 'eyeic';
    e.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>';
    return e;
  }

  /* ================= notes: Esc opens a notepad for rogue notes, Esc again goes back to the log =================
     Each line is stamped with the timecode and minute when you start typing it, shown grey on the left like the log. */
  var notesT, nRows = [], escEmpty = true, escHadOverlay = false;
  function notesOpen() { return !$('notes').hidden; }
  function parseNotes(v) {
    if (!v) return [];
    try { var a = JSON.parse(v); if (Array.isArray(a)) return a.filter(function (r) { return r && typeof r.t === 'string'; }); } catch (e) { /* older plain text */ }
    return String(v).split('\n').filter(function (l) { return l.trim(); }).map(function (l) { return { tc: null, min: '', t: l }; });
  }
  function notesText(rows) { var k = rows.filter(function (r) { return r.t.trim(); }); return k.length ? JSON.stringify(k) : ''; }
  function hasNotes(m) { return parseNotes(m && m.notes).length > 0; }
  function liveStamp() {
    var m = match(), st = L.stampAt(m ? m.periods : {}, Date.now(), offset());
    if (!m) return { tc: st.tc, min: '' };  /* general notes: time of day only */
    return { tc: st.tc, min: st.minVal != null ? st.minLabel : (st.period ? st.minLabel : "0'") };
  }
  var notesFor = null;  /* the match the notepad belongs to, or 'home' for general notes */
  function noteRow(r, i) {
    var tc = h('span', { class: 'ntc', text: r.tc != null ? tcShort(r.tc) : '' }), mn = h('span', { class: 'nmin', text: r.min || '' });
    var inp = h('input', { class: 'nline', value: r.t, spellcheck: 'true', autocomplete: 'off', 'data-i': String(i), placeholder: i === 0 && nRows.length === 1 ? 'Notes\u2026' : '' });
    var row = h('div', { class: 'nrow' + (r.tc == null && !r.t ? ' draft' : '') }, tc, mn, inp);
    inp.addEventListener('input', function () {
      /* the timecode is caught by the first real character; clear the line again and it goes back to running */
      if (r.tc == null && inp.value.trim()) { var st = liveStamp(); r.tc = st.tc; r.min = st.min; tc.textContent = tcShort(r.tc); mn.textContent = r.min; row.classList.remove('draft'); }
      else if (r.tc != null && !inp.value.trim()) { r.tc = null; r.min = ''; row.classList.add('draft'); tickNotes(); }
      r.t = inp.value; clearTimeout(notesT); notesT = setTimeout(saveNotes, 600);
    });
    inp.addEventListener('keydown', function (e) {
      var k = nRows.indexOf(r);
      if (e.key === 'Enter') {
        e.preventDefault(); if (!r.t.trim()) return;
        var next = nRows[k + 1];
        if (!next || next.t) { next = { tc: null, min: '', t: '' }; nRows.splice(k + 1, 0, next); drawNotes(); }
        focusNote(k + 1);
      } else if (e.key === 'Backspace' && !inp.value && nRows.length > 1) {
        e.preventDefault(); nRows.splice(k, 1); drawNotes(); focusNote(Math.max(0, k - 1)); saveNotes();
      } else if (e.key === 'ArrowUp' && k > 0) { e.preventDefault(); focusNote(k - 1); }
      else if (e.key === 'ArrowDown' && k < nRows.length - 1) { e.preventDefault(); focusNote(k + 1); }
    });
    return row;
  }
  function drawNotes() {
    var box = $('nList'); box.textContent = '';
    nRows.forEach(function (r, i) { box.appendChild(noteRow(r, i)); });
    tickNotes(); filterNotes();
  }
  function focusNote(i) { var el = $('nList').querySelectorAll('.nline')[i]; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); el.scrollIntoView({ block: 'nearest' }); } }
  function tickNotes() {
    if (!notesOpen()) return;
    var st = null;
    $('nList').querySelectorAll('.nrow.draft').forEach(function (row) { st = st || liveStamp(); row.children[0].textContent = tcShort(st.tc); row.children[1].textContent = st.min; });
  }
  /* the header search follows the view: Search logs in the log, Search notes in the notepad */
  var logQ = '';
  function swapSearch(toNotes) {
    var sr = $('search'), box = sr.parentNode;
    box.classList.remove('swap'); void box.offsetWidth; box.classList.add('swap');
    if (toNotes) { logQ = sr.value; sr.value = ''; sr.placeholder = 'Search notes\u2026'; }
    else { sr.value = logQ; sr.placeholder = 'Search logs\u2026'; renderLog(); }
  }
  function filterNotes() {
    var q = L.norm($('search').value);
    $('nList').querySelectorAll('.nrow').forEach(function (row) {
      var inp = row.querySelector('.nline');
      row.hidden = !(!q || row.classList.contains('draft') || L.norm(inp.value).indexOf(q) >= 0);
    });
  }
  function openNotes() {
    var m = match(); if ((m && m.ended_at) || notesOpen()) return;
    notesFor = m ? m.id : 'home';
    nRows = parseNotes(m ? m.notes : settings().gnotes);
    nRows.push({ tc: null, min: '', t: '' });
    var n = $('notes'); n.hidden = false; void n.offsetWidth; n.classList.add('show'); $('app').classList.add('noting'); if (m) swapSearch(true);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    drawNotes();
    setTimeout(function () { focusNote(nRows.length - 1); }, 60);
  }
  function saveNotes() {
    var v = notesText(nRows);
    if (notesFor === 'home') { if (v !== settings().gnotes) setSettings({ gnotes: v }); return; }
    var m = S.matches.filter(function (x) { return x.id === notesFor; })[0]; if (!m) return;
    if (v === (m.notes || '')) return;
    m.notes = v; saveMatch(m);
  }
  function closeNotes() {
    if (!notesOpen()) return;
    clearTimeout(notesT); saveNotes();
    var n = $('notes'); n.classList.remove('show'); $('app').classList.remove('noting'); if (notesFor !== 'home') swapSearch(false);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    setTimeout(function () { if (!n.classList.contains('show')) n.hidden = true; }, 200);
  }
  function bindNotes() {
    $('notesBtn').addEventListener('click', function () { if (notesOpen()) closeNotes(); else openNotes(); });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      /* an Esc that closes a pop-up, Settings or the example screenshots only does that */
      escHadOverlay = !$('modalScrim').hidden || !$('settingsScrim').hidden || !$('exScrim').hidden || !$('tutScrim').hidden;
      if (notesOpen() && $('modalScrim').hidden && $('settingsScrim').hidden) { e.preventDefault(); e.stopPropagation(); closeNotes(); return; }
      /* remember whether the log line was empty before Esc clears it: Esc only opens notes from an empty line */
      escEmpty = !whoInp.value && !whatInp.value && !evsInp.value;
    }, true);
  }
  /* ================= tutorial ================= */
  /* Five short pages, each with a small drawing of that part of the app. Opens by itself the first
     time someone signs in, and again any time from the ? button. */
  function helpIcon() {
    var s = h('span', { 'aria-hidden': 'true' });
    s.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.2 8.9a2.9 2.9 0 0 1 5.6 1.1c0 1.9-2.8 2.4-2.8 4.1"/><circle cx="12" cy="16.9" r=".45" fill="currentColor"/></svg>';
    return s.firstChild;
  }
  var TUT = [
    { t: 'Start a match', d: 'Press <b>New match</b>, enter team names and drop in the <b>lineup screenshots</b>. The starting XIs and subs are imported in a few seconds.',
      pic: '<div class="tuc tunm"><div class="tutm"><span class="tud" style="background:#e30613"></span>Brentford</div><span class="tuv">vs</span><div class="tutm"><span class="tud" style="background:#2b2b2b;box-shadow:0 0 0 1.5px #fff inset"></span>Newcastle</div>' +
           '<div class="tudz"><span class="tushot"><i></i><i></i><i></i><i></i></span><span class="tushot"><i></i><i></i><i></i></span><span class="tudzt">Drop lineup screenshots here</span></div></div>' },
    { t: 'Log a moment', d: 'Start typing a <b>Name</b> and the timecode is recorded there and then. Add a <b>Description</b> and the <b>EVS Clip</b> number (optional), then press <b>Enter</b> to log entry. If the timecode differs from EVS, click it to sync.',
      pic: '<div class="tuc"><div class="tucomp"><span class="tutc">20:14:07</span><span class="tumin">23\'</span><span class="tuin">Schade</span><span class="tuin">Chance</span><span class="tuin tuclip">112</span><span class="tulog">Log</span></div>' +
           '<div class="turow"><span class="tutc f">20:11:52</span><span class="tumin f">21\'</span><span><span class="tud sm" style="background:#e30613"></span>Igor Thiago</span><span>Shot saved</span><span class="tuclipn">111</span></div>' +
           '<div class="turow"><span class="tutc f">20:06:31</span><span class="tumin f">15\'</span><span><span class="tud sm" style="background:#2b2b2b;box-shadow:0 0 0 1px #fff inset"></span>Barnes</span><span>Goal</span><span class="tuclipn">108</span></div></div>' },
    { t: 'Hotkeys', d: 'Use number keys to record timecodes for kick-off and half-time, and other major events. Hotkeys can be customised or turned off in Settings.',
      pic: '<div class="tuc tuhk"><span class="tukb go"><kbd>1</kbd>Kick off</span><span class="tukb hit"><kbd>2</kbd>Goal</span><span class="tukb"><kbd>3</kbd>Own goal</span><span class="tukb"><kbd>4</kbd>Red card</span><span class="tukb"><kbd>5</kbd>Penalty conceded</span><span class="tukb stop"><kbd>6</kbd>Half time</span></div>' },
    { t: 'Lineups', d: 'Drag a sub onto the pitch to log a substitution, or drag two players to swap their positions.',
      pic: '<div class="tuc tulu"><div class="tupitch"><i class="tuhalf"></i><i class="tubox"></i>' +
           '<span class="tup" style="left:50%;top:84%">1</span><span class="tup" style="left:22%;top:64%">2</span><span class="tup" style="left:41%;top:66%">5</span><span class="tup" style="left:59%;top:66%">6</span><span class="tup" style="left:78%;top:64%">3</span>' +
           '<span class="tup" style="left:32%;top:42%">8</span><span class="tup" style="left:68%;top:42%">10</span><span class="tup tuhl" style="left:50%;top:20%">9<em class="tuball"></em></span><span class="tup" style="left:20%;top:24%">7</span><span class="tup tutgt" style="left:80%;top:24%">11<em class="tusub"></em></span></div>' +
           '<svg class="tuarrow" viewBox="0 0 100 50" fill="none"><path d="M92 9 C 66 9, 40 18, 20 34" stroke="currentColor" stroke-width="2" stroke-dasharray="4 4" stroke-linecap="round"/><path d="M21 25 L18 36 L29 37" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg><div class="tubench"><div class="tubl tudrag"><span class="tup sm">19</span>Schade</div><div class="tubl"><span class="tup sm">14</span>Lewis-Potter</div><div class="tubl"><span class="tup sm">23</span>Yarmoliuk</div></div></div>' },
    { t: 'Notes', d: TOUCH ? 'Tap the <b>pencil</b> to open your notes: each line records the timecode as you start typing. Tap <b>Close notes</b> to return to log screen.' : 'Press <b>Esc</b> to open your notes: each line records the timecode as you start typing. Press <b>Esc</b> again to close notes and return to log screen.',
      pic: '<div class="tuc tunt"><div class="tuesc"><kbd>Esc</kbd></div><div class="tunotes"><div class="tunr"><span class="tutc f">20:09:12</span><span class="tumin f">18\'</span><span>Defensive line too high, space in behind</span></div><div class="tunr"><span class="tutc f">20:15:40</span><span class="tumin f">24\'</span><span>High press working, three turnovers</span></div><div class="tunr"><span class="tutc f">20:21:03</span><span class="tumin f">30\'</span><span>Check VAR angle for the handball</span></div></div></div>' },
    { t: 'Groups', d: 'Create a <b>group</b> from the home screen and invite your team by email. Shared logs and notes can be viewed by everyone in the group.',
      pic: '<div class="tuc tugp"><div class="tugh"><span class="tume"></span><span class="on">Euros 2028</span></div><div class="tugs">Euros</div><div class="tugr"><span class="tutc f">1 Jul</span><span class="tug1"><span class="tud sm" style="background:#8a8a8a"></span>Germany</span><b>2\u20131</b><span class="tug2">France<span class="tud sm" style="background:#3b6fd4"></span></span><span class="tugb">User 1</span></div><div class="tugr"><span class="tutc f">25 Jun</span><span class="tug1"><span class="tud sm" style="background:#c8323c"></span>Spain</span><b>0\u20130</b><span class="tug2">England<span class="tud sm" style="background:#b9c4d6"></span></span><span class="tugb">User 2</span></div><div class="tugr"><span class="tutc f">17 Jun</span><span class="tug1"><span class="tud sm" style="background:#e0a62a"></span>Belgium</span><b>1\u20132</b><span class="tug2">France<span class="tud sm" style="background:#3b6fd4"></span></span><span class="tugb">User 3</span></div></div>' }
  ];
  var tutI = 0, tutFirst = false;
  function tutOpen() { return !$('tutScrim').hidden; }
  function openTutorial(first) {
    closeSettings(); if (notesOpen()) closeNotes();
    tutI = 0; tutFirst = !!first; renderTut(); $('tutScrim').hidden = false;
    setTimeout(function () { var n = $('tutNext'); if (n) n.focus(); }, 30);
  }
  function closeTutorial() {
    if (!tutOpen()) return;
    $('tutScrim').hidden = true;
    if (!settings().tut) setSettings({ tut: true });
  }
  function renderTut() {
    var box = $('tut'), p = TUT[tutI], last = tutI === TUT.length - 1;
    box.textContent = '';
    box.appendChild(h('div', { class: 'mh tuh' }, h('h2', { text: 'How to use Timecode' }), h('button', { class: 'sx', 'aria-label': 'Close', title: 'Close', text: '\u00d7', onclick: closeTutorial })));
    var pic = h('div', { class: 'tupic' }); pic.innerHTML = p.pic; var me = pic.querySelector('.tume'); if (me) me.textContent = firstName(); box.appendChild(pic);
    var body = h('div', { class: 'tubody' });
    body.appendChild(h('div', { class: 'tustep', text: (tutI + 1) + ' of ' + TUT.length }));
    body.appendChild(h('h2', { class: 'tut', text: p.t }));
    var d = h('p', { class: 'tutd' }); d.innerHTML = p.d; body.appendChild(d);
    box.appendChild(body);
    var dots = h('div', { class: 'tudots' });
    TUT.forEach(function (_, i) { dots.appendChild(h('button', { class: 'tudot' + (i === tutI ? ' on' : ''), 'aria-label': 'Page ' + (i + 1), onclick: function () { tutI = i; renderTut(); } })); });
    box.appendChild(h('div', { class: 'tufoot' },
      h('button', { class: 'tuskip' + (last ? ' gone' : ''), text: 'Skip', onclick: closeTutorial, tabindex: last ? '-1' : null }),
      dots,
      h('div', { class: 'tunav' },
        tutI ? h('button', { class: 'btn', text: 'Back', onclick: function () { tutI--; renderTut(); $('tutNext').focus(); } }) : null,
        h('button', { class: 'btn primary', id: 'tutNext', text: last ? 'Get started' : 'Next', onclick: function () { if (last) closeTutorial(); else { tutI++; renderTut(); $('tutNext').focus(); } } }))));
  }
  function bindTutorial() {
    $('helpBtn').addEventListener('click', function () { openTutorial(false); });
    $('tutScrim').addEventListener('mousedown', function (e) { if (e.target === $('tutScrim')) closeTutorial(); });
    document.addEventListener('keydown', function (e) {
      if (!tutOpen()) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeTutorial(); return; }
      if (e.key === 'ArrowRight' && tutI < TUT.length - 1) { e.preventDefault(); e.stopPropagation(); tutI++; renderTut(); $('tutNext').focus(); return; }
      if (e.key === 'ArrowLeft' && tutI > 0) { e.preventDefault(); e.stopPropagation(); tutI--; renderTut(); $('tutNext').focus(); return; }
      /* keep hotkeys and typing from reaching the log behind it */
      if (e.key !== 'Tab' && e.key !== 'Enter' && e.key !== ' ') e.stopPropagation();
    }, true);
  }
  /* ================= modal + drawer ================= */
  function openModal(title, body, footer) {
    var m = $('modal'); m.className = 'modal'; m.textContent = ''; m.style.width = ''; m.style.overflow = ''; m.ondragover = m.ondragleave = m.ondrop = m.onclick = null;
    m.appendChild(h('div', { class: 'mh' }, h('h2', { text: title }), h('button', { class: 'sx', 'aria-label': 'Close', title: 'Close', text: '\u00d7', onclick: closeModal })));
    m.appendChild(body);
    if (footer) { var f = h('div', { class: 'mf' }); footer.forEach(function (b) { if (b) f.appendChild(b); }); m.appendChild(f); }
    $('modalScrim').hidden = false;
  }
  var tutAfter = false;
  function closeModal() { $('modalScrim').hidden = true; summaryOpen = false; if (tutAfter) { tutAfter = false; if (S.uid && !settings().tut && !match()) openTutorial(true); } }
  /* Read-only review of a past match, shown over whatever screen the AP was on. Close with the x (or Esc) to return there. */
  var summaryOpen = false;
  /* Past-match logs are fetched once and kept in memory; hovering a row starts the fetch, so the pop-up opens filled. */
  var evMem = {}, evLoading = {};
  function loadEvents(id, shared) {
    if (evLoading[id]) return evLoading[id];
    evLoading[id] = (async function () {
      try { var r = shared ? await sb.rpc('group_events', { mid: id }) : await sb.from('events').select('*').eq('match_id', id).order('created_at'); if (r.error) throw r.error; evMem[id] = r.data; return r.data; }
      catch (e) { delete evLoading[id]; throw e; }
    })();
    return evLoading[id];
  }
  function openSummary(x) {
    closeSettings();
    var body = h('div', { class: 'sum' }), painted = false, shown = '';
    setTimeout(function () { if (!painted && summaryOpen) body.appendChild(h('div', { class: 'blank', text: 'Loading\u2026' })); }, 400);
    openModal(x.home + ' ' + L.scoreText(x.score) + ' ' + x.away, body);
    var m = $('modal'); m.className = 'modal big sumodal'; summaryOpen = true;
    [0, 1].forEach(function (i) { var c = ctColor(teamCt(x, i)); m.style.setProperty(i ? '--away' : '--home', c); m.style.setProperty(i ? '--away-ink' : '--home-ink', inkFor(c)); });
    var xb = m.querySelector('.mh button'); xb.textContent = '\u00d7'; xb.className = 'btn quiet xbtn'; xb.setAttribute('aria-label', 'Close');
    xb.addEventListener('click', function () { summaryOpen = false; });
    var last = null, ready = false, editing = false, tools = h('span', { class: 'sumtools' });
    if (!x.shared && x.ended_at && !PHONE) { var ed = h('button', { class: 'iconbtn shrb', 'aria-label': 'Edit', title: 'Edit', 'aria-pressed': 'false', onclick: function () { if (!ready) { toast('Still loading, try again'); return; } editing = !editing; ed.setAttribute('aria-pressed', String(editing)); ed.title = editing ? 'Done editing' : 'Edit'; repaint(); } }, noteIcon()); tools.appendChild(ed); }
    if (!x.shared && x.ended_at) { var sb1 = h('button', { class: 'iconbtn shrb', 'aria-label': 'Share', title: 'Share', onclick: function () { openShare(x); } }, groupIcon()); tools.appendChild(sb1); }
    tools.appendChild(exportBtn(function () { return last && { x: x, events: last, score: L.scoreText(x.shared ? x.score : L.scoreOf(last, goalKeys())) }; }));
    xb.before(tools);
    function repaint() { shown = ''; paint(last); }
    /* Every change saves by itself, like in the live log. The score follows when an edit adds or removes a goal. */
    function change(fn) {
      var was = JSON.stringify(L.scoreOf(last, goalKeys())); fn(); evMem[x.id] = last;
      var now = L.scoreOf(last, goalKeys()), m0 = S.matches.filter(function (y) { return y.id === x.id; })[0] || x;
      x.score = m0.score = now; saveMatch(m0);  /* also tells your other devices that this log changed */
      if (JSON.stringify(now) !== was && !match()) renderHome();
      /* a moment later, so the box clicked or tabbed to next keeps the cursor */
      setTimeout(function () {
        if (!$('modal').contains(body)) return;
        var at = Array.prototype.indexOf.call(body.querySelectorAll('input'), document.activeElement); repaint();
        var next = at >= 0 && body.querySelectorAll('input')[at]; if (next) next.focus();
      }, 0);
    }
    function putRow(r) { queue('events', 'up', r.id, r); }
    function editRow(r) {
      var clip = h('input', { class: 'evs' + (r.evs ? ' has' : ''), value: r.evs || '', 'aria-label': 'EVS clip number', inputmode: 'numeric', autocomplete: 'off' });
      clip.addEventListener('change', function () { change(function () { r.evs = clip.value.trim(); putRow(r); }); });
      clip.addEventListener('keydown', function (e) { if (e.key === 'Enter') clip.blur(); });
      var who = h('div', { class: 'who' });
      if (r.team === 0 || r.team === 1) who.appendChild(h('span', { class: 'dot t' + r.team }));
      who.appendChild(inlineEdit(r.who, 'Name', function (v) { change(function () { var w = resolveWho(v, teams(x)); r.who = w.who; r.kind = w.kind; r.team = w.team; r.number = w.number; putRow(r); }); }));
      if (r.kind === 'team') who.appendChild(h('span', { class: 'teamtag', text: 'Team' }));
      return h('div', { class: 'lr' }, h('div', { class: 'c-tc' + (r.tc == null ? ' none' : ''), text: tcShort(r.tc) }), h('div', { class: 'c-min', text: r.min_label }), who,
        h('div', { class: 'desc' }, inlineEdit(r.what, 'Description', function (v) { change(function () { r.what = v; delete r.tone; putRow(r); }); })), clip,
        h('button', { class: 'del', 'aria-label': 'Delete row', title: 'Delete row', text: '\u00d7', onclick: function () {
          var i = last.indexOf(r); change(function () { last.splice(i, 1); queue('events', 'del', r.id); });
          toast('Row deleted', 'Undo', function () { change(function () { last.splice(Math.min(i, last.length), 0, r); putRow(r); }); });
        } }));
    }
    function paint(events) {
      var key = JSON.stringify(events.map(function (e) { return [e.id, e.who, e.what, e.evs, e.tc, e.min_label]; }));
      if (painted && key === shown) return;
      var keep = body.scrollTop; painted = true; shown = key;
      body.textContent = '';
      requestAnimationFrame(function () { body.scrollTop = keep; });
      last = events; var sc = x.shared ? (x.score || { h: 0, a: 0 }) : L.scoreOf(events, goalKeys()), rows = events.filter(function (r) { return r.kind !== 'marker'; });
      var pos = rows.filter(function (r) { return toneOfRow(r) === 'pos'; }).length, neg = rows.filter(function (r) { return toneOfRow(r) === 'neg'; }).length;
      m.querySelector('.mh h2').textContent = x.home + ' ' + L.scoreText(sc) + ' ' + x.away;
      var hh = m.querySelector('.mh h2'), meta = m.querySelector('.mh .summeta');
      if (!meta) { meta = h('span', { class: 'summeta' }); hh.after(meta); }
      meta.textContent = [x.competition, fmtDate(x.created_at), x.shared ? 'Logged by ' + (x.mine ? 'you' : x.by) : ''].filter(Boolean).join(' \u00b7 ');
      /* notes go below the log, so the column headings always sit right under the top panel */
      var nts = parseNotes(x.notes), nb = null;
      if (nts.length) {
        nb = h('div', { class: 'sumnotes' }, h('div', { class: 'label', text: 'Notes' }));
        nts.forEach(function (r) { nb.appendChild(h('div', { class: 'sumnr' }, h('span', { class: 'ntc', text: r.tc != null ? tcShort(r.tc) : '' }), h('span', { class: 'nmin', text: r.min || '' }), h('span', { text: r.t }))); });
      }
      if (!events.length) { body.appendChild(h('div', { class: 'blank', text: 'Nothing was logged in this match' })); if (nb) body.appendChild(nb); return; }
      body.appendChild(h('div', { class: 'lh' }, h('span', { text: 'Timecode' }), h('span', { text: 'Minute' }), h('span', { text: 'Name' }), h('span', { text: 'Description' }), h('span', { text: 'Clip' }), h('span')));
      events.forEach(function (r) {
        if (r.kind === 'marker') {
          var isEnd = r.min_label === L.BREAK[r.period] && r.period !== 'p';
          body.appendChild(h('div', { class: 'lr marker' + (isEnd ? ' end' : '') }, h('div', { class: 'c-tc', text: tcShort(r.tc) }), h('div', { class: 'c-min', text: isEnd ? '' : r.min_label }), h('div', { class: 'mlabel', text: r.what }), h('span'), h('span')));
          return;
        }
        if (editing) { body.appendChild(editRow(r)); return; }
        var who = h('div', { class: 'who' });
        if (r.team === 0 || r.team === 1) who.appendChild(h('span', { class: 'dot t' + r.team }));
        who.appendChild(h('span', { class: 'nm', text: r.who }));
        if (r.kind === 'team') who.appendChild(h('span', { class: 'teamtag', text: 'Team' }));
        body.appendChild(h('div', { class: 'lr' },
          h('div', { class: 'c-tc' + (r.tc == null ? ' none' : ''), text: tcShort(r.tc) }), h('div', { class: 'c-min', text: r.min_label }), who,
          h('div', { class: 'desc' }, r.what ? h('span', { class: 'sumdesc', text: r.what }) : null),
          h('div', { class: 'roclip', text: r.evs || '' }), h('span')));
      });
      if (nb) body.appendChild(nb);
    }
    var c = readCache(), cached = evMem[x.id] || (c.events && c.events[x.id]) || [];
    if (x.id === S.matchId) cached = S.events;
    if (cached.length || evMem[x.id]) paint(cached.slice().sort(function (a, b) { return a.created_at.localeCompare(b.created_at); }));
    loadEvents(x.id, x.shared).then(function (rows) { if (summaryOpen && $('modal').contains(body)) { paint(rows); ready = true; } })
      .catch(function () { if (!painted && summaryOpen) { body.textContent = ''; body.appendChild(h('div', { class: 'blank', text: 'Could not load this match. Check your connection.' })); } });
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && summaryOpen && !$('modalScrim').hidden) { summaryOpen = false; closeModal(); }
  });


  function openSettings() { renderSettings(); $('settingsScrim').hidden = false; }
  function closeSettings() { $('settingsScrim').hidden = true; renderAll(); }
  /* The same click-or-drag box as the New match pop-up. Dropping screenshots here re-reads the lineups for this match. */
  function bbcLink() {
    return h('div', { class: 'dzlink' }, 'Lineups: ', h('a', { href: 'https://www.bbc.co.uk/sport/football/scores-fixtures', target: '_blank', rel: 'noopener noreferrer', text: 'BBC Sport today\u2019s fixtures' }));
  }
  /* admin only: per-user lineup sessions and cost, opened from Settings */
  function openUsers(a) {
    function usd(n) { return '$' + Number(n).toFixed(2); }
    var t = h('div', { class: 'utab' }, h('div', { class: 'ur uh' }, h('span', { text: 'User' }), h('span', { text: '7 days' }), h('span', { text: 'Total' }), h('span', { text: 'Cost' })));
    (a.users || []).forEach(function (u) { t.appendChild(h('div', { class: 'ur' }, h('span', { class: 'ue', text: u.email, title: u.email }), h('span', { text: String(u.week) }), h('span', { text: String(u.reads) }), h('span', { text: usd(u.cost) }))); });
    if (!(a.users || []).length) t.appendChild(h('div', { class: 'ur' }, h('span', { text: 'No lineup sessions yet' })));
    openModal('User details', h('div', { class: 'mb usersb' }, t));
    $('modal').classList.add('usersm');
  }
  function renderSettings() {
    var d = $('settings'); d.textContent = '';
    var ver = 'Version ' + (APP_VERSION / 10).toFixed(1) + ' \u00b7 \u00a9 2026 Julian Classen';
    d.appendChild(h('div', { class: 'mh' }, h('h2', { text: 'Settings' }), h('button', { class: 'sx', 'aria-label': 'Close settings', title: 'Close', text: '\u00d7', onclick: closeSettings })));
    var body = h('div', { class: 'setb' }), colL = h('div', { class: 'scol' }), colR = h('div', { class: 'scol' }); body.appendChild(colL); body.appendChild(colR); d.appendChild(body);
    function seg(label, opts, cur, pick) {
      var g = h('div', { class: 'thm', role: 'group', 'aria-label': label });
      function draw(v) { g.textContent = ''; opts.forEach(function (o) { g.appendChild(h('button', { type: 'button', text: o[1], 'aria-pressed': String(v === o[0]), onclick: function () { pick(o[0]); draw(o[0]); } })); }); }
      draw(cur); return g;
    }
    function head(label, note) { return h('div', { class: 'shead' }, h('div', { class: 'label', text: label }), note ? h('span', { class: 'snote', text: note }) : null); }

    /* Hotkeys: on/off, then the four names */
    var curM = match(), hkLocked = !!(curM && !curM.ended_at && curM.periods && L.currentPeriodKey(curM.periods));
    var hkGrid = h('div', { class: 'hkgrid' + (settings().useHk ? '' : ' off') });
    var hk = h('div', { class: 'sgrp' }, head('Hotkeys', hkLocked ? 'Names locked during a match' : ''),
      seg('Hotkeys', [['on', 'On'], ['off', 'Off']], settings().useHk ? 'on' : 'off', function (v) { setSettings({ useHk: v === 'on' }); hkGrid.classList.toggle('off', v !== 'on'); renderAll(); }), hkGrid);
    ['2', '3', '4', '5'].forEach(function (n) {
      var cur = String(settings().hk[n] || '').trim();
      var inp = h('input', { value: cur || EVENT_DEFAULTS[n], maxlength: '16', 'aria-label': 'Hotkey ' + n, autocomplete: 'off', spellcheck: 'false', disabled: hkLocked });
      inp.addEventListener('change', function () {
        var v = inp.value.trim(), m2 = Object.assign({}, settings().hk);
        if (!v || v.toLowerCase() === EVENT_DEFAULTS[n]) { delete m2[n]; inp.value = EVENT_DEFAULTS[n]; } else m2[n] = v;
        setSettings({ hk: m2 }); renderHotbar();
      });
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') inp.blur(); e.stopPropagation(); });
      hkGrid.appendChild(h('div', { class: 'hkrow' }, h('kbd', { text: n }), inp));
    });
    colL.appendChild(hk);

    /* Appearance and Usage side by side */
    var thm = h('div', { class: 'sgrp' }, head('Appearance'), seg('Appearance', [['dark', 'Dark'], ['light', 'Light']], effTheme(), function (t) { setSettings({ theme: t }); chooseTheme(t); }));
    var useSec = h('div', { class: 'sgrp suse' });
    colR.appendChild(useSec); colR.appendChild(thm);
    /* Usage: admins see the API balance and per-user counts; everyone else sees their own monthly allowance.
       The server decides who is an admin, so nothing leaks to other accounts. */
    var lower = h('div', { class: 'sgrp sfill' }); colR.appendChild(lower);
    function usd(n) { return '$' + Number(n).toFixed(2); }
    function drawUsage(a) {
      useSec.textContent = '';
      if (!a.admin && a.credits) {
        var n = a.credits.left, ex = a.credits.expires;
        useSec.appendChild(head('Sessions', ex && n ? 'Next expiry ' + new Date(ex).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''));
        useSec.appendChild(h('div', { class: 'crow' }, h('div', { class: 'ubig' }, h('b', { text: String(n) }), h('span', { text: n === 1 ? 'session left' : 'sessions left' })),
          h('button', { class: 'btn buybtn', text: 'Buy sessions', onclick: function () { openBuy(); } })));
        drawFeedback(); return;
      }
      if (!a.admin) {
        var left = Math.max(0, a.limit - a.used), pc = a.limit ? Math.min(100, Math.round(a.used / a.limit * 100)) : 100;
        useSec.appendChild(head('Usage', 'Resets ' + resetIn(a.resets)));
        useSec.appendChild(h('div', { class: 'unum' }, h('div', { class: 'ubig' }, h('b', { text: String(left) }), h('span', { text: left === 1 ? 'session left this month' : 'sessions left this month' })),
          h('div', { class: 'ubar' + (left === 0 ? ' full' : '') }, h('i', { style: 'width:' + pc + '%' }))));
        drawFeedback(); return;
      }
      colR.insertBefore(thm, useSec);  /* admins: Appearance first */
      var full = a.topup_usd || a.balance_usd, pct = full > 0 ? Math.max(0, Math.min(100, Math.round(a.remaining_usd / full * 100))) : 0;
      useSec.appendChild(head('Usage', usd(a.remaining_usd) + ' of ' + usd(full).replace(/\.00$/, '') + ' left'));
      useSec.appendChild(h('div', { class: 'unum' }, h('div', { class: 'ubig' }, h('b', { text: a.imports_left == null ? '\u2013' : String(a.imports_left) }), h('span', { text: 'sessions left \u00b7 ' + usd(a.avg_cost_usd) + ' each' })),
        h('div', { class: 'ubar' }, h('i', { style: 'width:' + pct + '%' }))));
      /* admins get the per-user table and balance in place of Feedback */
      lower.textContent = '';
      lower.appendChild(head('Users'));
      lower.appendChild(h('button', { class: 'btn', text: 'View user details', onclick: function () { openUsers(a); } }));
      var bal = h('input', { type: 'number', step: '0.01', min: '0', placeholder: 'Balance in $', 'aria-label': 'Balance in dollars' });
      bal.addEventListener('keydown', function (e) { e.stopPropagation(); });
      var setBtn = h('button', { class: 'btn', text: 'Set balance', onclick: async function () {
        var v = parseFloat(bal.value); if (!isFinite(v) || v < 0) return;
        setBtn.disabled = true;
        try { var r = await sb.functions.invoke('admin-stats', { body: { action: 'set_balance', balance_usd: v } }); if (!r.error && r.data && r.data.ok) { drawUsage(r.data); return; } } catch (e) { /* fall through */ }
        setBtn.disabled = false;
      } });
      lower.appendChild(h('div', { class: 'srowin' }, bal, setBtn));
    }
    var fbDrawn = false;
    function drawFeedback() {
      if (fbDrawn) return; fbDrawn = true; lower.textContent = '';
      var fb = h('textarea', { maxlength: '500', placeholder: 'Bugs, improvements\u2026', 'aria-label': 'Feedback' });
      var send = h('button', { class: 'btn', text: 'Send', disabled: true }), cnt = h('span', { class: 'fbcount', text: '0 / 500' });
      fb.addEventListener('input', function () { send.disabled = !fb.value.trim(); cnt.textContent = fb.value.length + ' / 500'; });
      fb.addEventListener('keydown', function (e) { e.stopPropagation(); });
      send.addEventListener('click', async function () {
        var text = fb.value.trim().slice(0, 500); if (!text) return;
        send.disabled = true; fb.disabled = true; send.textContent = 'Sending\u2026';
        var ok = false, why = 'Could not send. Check your connection and try again.';
        try {
          var r = await sb.functions.invoke('send-feedback', { body: { message: text } });
          if (r.error) { try { var j = await r.error.context.json(); if (j && j.error === 'too_many') why = 'That is enough for now. Try again in an hour.'; } catch (e) { /* keep the default */ } }
          else ok = true;
        } catch (e) { /* keep the default */ }
        fb.disabled = false; send.textContent = 'Send';
        if (ok) { fb.value = ''; cnt.textContent = '0 / 500'; toast('Feedback sent, thank you'); } else { send.disabled = false; toast(why); }
      });
      lower.appendChild(head('Feedback', ''));
      lower.appendChild(h('div', { class: 'fbbox' }, fb, h('div', { class: 'fbside' }, cnt, send)));
    }
    /* last known figures straight away, then refresh in the background */
    var seen = readUsageCache();
    if (seen) drawUsage(seen); else drawFeedback();
    fetchUsage().then(function (a) { if (a && JSON.stringify(a) !== JSON.stringify(seen)) { var ae = document.activeElement; if (!(ae && body.contains(ae) && ae.tagName === 'INPUT')) { if (a.admin) fbDrawn = false; drawUsage(a); } } });

    d.appendChild(h('div', { class: 'mf' }, h('span', { class: 'ver' }, h('span', { text: ver + ' \u00b7 ' }), h('a', { href: 'terms.html', target: '_blank', rel: 'noopener', text: 'Terms' }), h('span', { text: ' \u00b7 ' }), h('a', { href: 'privacy.html', target: '_blank', rel: 'noopener', text: 'Privacy' }), h('span', { text: ' \u00b7 ' }), h('a', { href: 'mailto:support@timecodelog.com', text: 'Support' })), h('button', { class: 'btn', text: 'Account', onclick: openAccount }), h('button', { class: 'btn', text: 'Sign out', onclick: function (e) { leave(e.currentTarget); } })));
  }

  /* ================= lineup import ================= */
  var MAX_SHOTS = 4;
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
  async function fetchLineups(shots, session) {
    var images = await Promise.all(shots.map(shrink));
    var r = await sb.functions.invoke('read-lineup', { body: { images: images, type: 'image/jpeg', session: session || '' } });
    var out = r.data;
    if (r.error) { try { out = await r.error.context.json(); } catch (e) { out = { error: 'failed' }; } }
    if (out && out.error) throw new Error(out.error);
    return out;
  }
  /* Days until the monthly allowance resets (1st of next month, UTC). */
  function daysToReset(iso) {
    var end = iso ? Date.parse(iso) : Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1);
    return Math.max(1, Math.ceil((end - Date.now()) / 86400000));
  }
  function resetIn(iso) { var n = daysToReset(iso); return 'in ' + n + ' day' + (n === 1 ? '' : 's'); }
  function readErrorText(e) {
    var c = e && e.message;
    return c === 'no_key' ? 'Screenshot reading needs the Anthropic key in Supabase' : c === 'rate_limited' ? 'Busy, try again in a moment' : c === 'no_sessions' ? 'No sessions left' : c === 'monthly_limit' ? 'Monthly session limit reached. Limit resets ' + resetIn() + '.' : 'Could not read that screenshot';
  }
  /* Puts read lineups on a match. Only teams that actually came back with players are replaced; the other side is left alone.
     A single team goes to the side whose name matches, otherwise to its own position (first = home). */
  /* side: where a screenshot was dropped during the match. Then the other side is only filled if it is still empty. */
  function applyLineups(m, lu, nameMode, side) {
    m.lineups = Array.isArray(m.lineups) ? m.lineups : [{ players: [] }, { players: [] }];
    var old = m.lineups;
    var full = lu.filter(function (t) { return t.players.length; });
    function slotByName(name) {
      var n = L.norm(name || ''), hm = L.norm(m.home), aw = L.norm(m.away);
      if (!n) return -1;
      if (hm && (n.indexOf(hm) >= 0 || hm.indexOf(n) >= 0)) return 0;
      if (aw && (n.indexOf(aw) >= 0 || aw.indexOf(n) >= 0)) return 1;
      return -1;
    }
    lu.forEach(function (t, i) {
      if (!t.players.length) return;
      var named = slotByName(t.name), slot = full.length === 1 ? (named >= 0 ? named : side != null ? side : i) : i;
      if (side != null && slot !== side && ((old[slot] || {}).players || []).length) {
        if (full.length === 1) toast('That screenshot shows ' + (slot ? m.away : m.home) + '. Drop it on their side to replace them.');
        return;
      }
      var cur = old[slot] || { players: [] };
      m.lineups[slot] = { ct: cur.ct, formation: t.formation, players: t.players };
      var rename = nameMode === 'always' || (nameMode && (slot ? nameMode.blankAway : nameMode.blankHome));
      if (rename && t.name) { if (slot) m.away = t.name; else m.home = t.name; }
    });
    saveMatch(m);
  }
  /* Reads in the background; the lineup panels show a loading state until it lands. src: {shots} or {parsed} or {promiseOf: fn returning parsed}. */
  async function loadLineups(m, getParsed, nameMode, cleanup, side) {
    ui.loading[m.id] = true; if (S.matchId === m.id) renderSides();
    try {
      var lu = lineupsFromParsed(await getParsed());
      if (!lu) toast('No players found'); else applyLineups(m, lu, nameMode, side);
    } catch (e) { toast(readErrorText(e)); }
    delete ui.loading[m.id]; if (cleanup) cleanup();
    if (S.matchId === m.id) renderAll();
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
  /* ================= global wiring ================= */
  function overlayOpen() { return !$('settingsScrim').hidden || !$('modalScrim').hidden || !$('tutScrim').hidden || notesOpen(); }
  function bindGlobal() {
    if (PHONE) document.querySelectorAll('#auth .brand').forEach(function (b) { b.setAttribute('role', 'button'); b.setAttribute('aria-label', 'Open full-screen timecode'); b.tabIndex = 0; b.addEventListener('click', openBigTc); });
    /* test site only: which version this is, readable without signing in */
    if (document.documentElement.classList.contains('testsite')) document.querySelector('#auth .byline').appendChild(h('div', { style: 'margin-top:6px', text: 'Version ' + (APP_VERSION / 10).toFixed(1) }));
    $('tcSync').appendChild(syncIcon()); $('tcSync').addEventListener('click', openSync);
    $('authForm').addEventListener('submit', submitAuth);
    $('aForgot').addEventListener('click', function () { authMode = 'forgot'; $('authErr').textContent = ''; renderAuth(); $('aEmail').focus(); });
    /* press and hold the eye to see the password; letting go hides it again */
    (function () {
      var eye = $('pwEye'), p = $('aPass');
      function set(show) { p.type = show ? 'text' : 'password'; eye.setAttribute('aria-pressed', String(show)); }
      eye.addEventListener('pointerdown', function (e) { e.preventDefault(); try { eye.setPointerCapture(e.pointerId); } catch (x) {} set(true); });
      ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (t) { eye.addEventListener(t, function () { set(false); }); });
      eye.addEventListener('keydown', function (e) { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); set(true); } });
      eye.addEventListener('keyup', function (e) { if (e.key === ' ' || e.key === 'Enter') set(false); });
      eye.addEventListener('blur', function () { set(false); });
      eye.addEventListener('click', function (e) { e.preventDefault(); });
    })();
    $('settingsBtn').addEventListener('click', openSettings);
    $('endBtn').addEventListener('click', confirmEnd);
    $('settingsScrim').addEventListener('mousedown', function (e) { if (e.target === $('settingsScrim')) closeSettings(); });
    /* New match only closes with its own buttons, so a stray click or Esc never loses what was typed */
    function sticky() { return $('modal').classList.contains('nmmodal'); }
    $('modalScrim').addEventListener('mousedown', function (e) { if (e.target === $('modalScrim') && !sticky()) closeModal(); });
    /* example screenshots sit above the New match pop-up; Esc or click outside closes only them */
    function closeEx() { $('exScrim').hidden = true; }
    $('exClose').addEventListener('click', closeEx);
    $('exScrim').addEventListener('mousedown', function (e) { if (e.target === $('exScrim')) closeEx(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('exScrim').hidden) { e.preventDefault(); e.stopPropagation(); closeEx(); } }, true);
    $('search').addEventListener('input', function () { if (notesOpen()) filterNotes(); else renderLog(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (!$('modalScrim').hidden) { if (!sticky()) closeModal(); return; }
        if (!$('settingsScrim').hidden) { closeSettings(); return; }
        var et = e.target, inText = et && (et.tagName === 'INPUT' || et.tagName === 'TEXTAREA' || et.tagName === 'SELECT');
        if (S.uid && !escHadOverlay && match() && !match().ended_at && escEmpty && (!inText || et === whoInp || et === whatInp || et === evsInp)) { e.preventDefault(); openNotes(); return; }
      }
      if (!S.uid || e.metaKey || e.ctrlKey || overlayOpen()) return;
      var t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      /* 1-6 are always hotkeys, also while typing a name or description; only clip boxes and the filter take digits */
      var digit = (e.code || '').match(/^(?:Digit|Numpad)([1-6])$/);
      /* Description takes digits once a name is in (the AP is clearly writing a log line); Name never does */
      var takesDigits = t && (t === $('search') || t === $('evs') || (t.classList && t.classList.contains('evs')) || (t === whatInp && whoInp.value.trim() !== ''));
      if (digit && match() && settings().useHk && !e.shiftKey && (e.altKey || !takesDigits)) { e.preventDefault(); runHotkey(digit[1]); return; }
      if (e.altKey || typing) return;
      if (!match()) {
        if (e.key === 'Escape' && !overlayOpen() && !escHadOverlay) { e.preventDefault(); openNotes(); return; }
        return;
      }
      /* a letter with no box selected starts typing a name */
      if (e.key.length === 1 && /\p{L}/u.test(e.key)) {
        e.preventDefault(); whoInp.focus(); whoInp.value += e.key; whoInp.dispatchEvent(new Event('input')); return;
      }
      if (e.key === '/') { e.preventDefault(); if (!$('search').disabled) $('search').focus(); return; }
      if (e.key === 'Enter' && !(t && t.tagName === 'BUTTON')) { e.preventDefault(); whoInp.focus(); return; }
    });
  }

  /* ================= updates ================= */
  /* Looks every 15 minutes (and on coming back to the tab) whether the site has a newer version than this page. */
  var myBuild = (function () { var t = document.querySelector('script[src*="app.js?v="]'); return t ? t.src.split('?v=')[1] : ''; })(), newBuild = '', askedBuild = '', lookedAt = Date.now();
  async function lookForUpdate() {
    if (!myBuild || Date.now() - lookedAt < 5 * 60000) return; lookedAt = Date.now();
    try { var r = await fetch(location.pathname, { cache: 'no-store' }), v = r.ok && /app\.js\?v=(\d+)/.exec(await r.text()); if (v && Number(v[1]) > Number(myBuild)) { newBuild = v[1]; offerUpdate(); } } catch (e) { /* offline */ }
  }
  /* Signed out there is nothing to lose, so the sign-in page refreshes itself, unless something is typed or the phone clock is open. Once per version, so it can never loop. */
  var freshAt = 0;
  async function freshSignIn() {
    if (!myBuild || S.uid || resetting || document.hidden || Date.now() - freshAt < 30000) return; freshAt = Date.now();
    try {
      var r = await fetch(location.pathname, { cache: 'no-store' }), v = r.ok && /app\.js\?v=(\d+)/.exec(await r.text());
      if (!v || Number(v[1]) <= Number(myBuild) || S.uid || $('auth').hidden || !$('inbox').hidden || document.documentElement.classList.contains('bigon') || linkToken() || joinMail || $('authErr').textContent || ['aEmail', 'aPass', 'aFirst'].some(function (i) { return $(i) && $(i).value; })) return;
      if (sessionStorage.getItem('ml:fresh') === v[1]) return; sessionStorage.setItem('ml:fresh', v[1]);
      location.reload();
    } catch (e) { /* offline */ }
  }
  /* Everything is saved first; an open match comes back exactly where it was. */
  async function refreshNow() {
    if (notesOpen()) { clearTimeout(notesT); saveNotes(); }
    writeCache(); flush();
    for (var i = 0; i < 20 && (i < 2 || outbox.length); i++) await new Promise(function (r) { setTimeout(r, 150); });
    location.reload();
  }
  function offerUpdate() {
    if (!newBuild || askedBuild === newBuild || !S.uid || overlayOpen()) return;
    if (match()) {
      /* while logging: a small bar that takes no keys, and never over a line being typed */
      if (whoInp.value || whatInp.value || evsInp.value || !$('toast').hidden) return;
      askedBuild = newBuild;
      var bar = h('div', { class: 'toast updbar', role: 'status' }, h('span', { text: 'Update available' }), h('button', { text: 'Refresh', onclick: refreshNow }), h('button', { class: 'updx', 'aria-label': 'Close', title: 'Close', text: '\u00d7', onclick: function () { bar.remove(); } }));
      document.body.appendChild(bar); return;
    }
    askedBuild = newBuild; var old = document.querySelector('.updbar'); if (old) old.remove();
    openModal('Update available', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'Refresh to get the latest version of Timecode.' })),
      [h('button', { class: 'btn quiet', text: 'Later', onclick: closeModal }), h('button', { class: 'btn primary', text: 'Refresh', onclick: refreshNow })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  /* ================= boot ================= */
  bindComposer(); bindGlobal(); bindNotes(); bindTutorial(); renderAuth();
  setInterval(tick, 100);
  setInterval(checkEnded, 20000); setInterval(beat, 30000); setInterval(fetchIdle, 30000); setInterval(syncHome, 30000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { beat(); fetchIdle(); syncHome(); } }); window.addEventListener('online', beat);
  setInterval(function () { if (!document.hidden && S.uid && !match()) checkLink().then(fetchInvites).then(fetchShared); }, 45000);
  setInterval(function () { if (invites.length) showInvite(); }, 1500);
  setInterval(lookForUpdate, 15 * 60000); setInterval(offerUpdate, 3000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { lookForUpdate(); freshSignIn(); } });
  setTimeout(freshSignIn, 1500);
  document.addEventListener('visibilitychange', checkEnded);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && S.uid && !match()) fetchInvites().then(fetchShared); });
  sb.auth.getSession().then(function (r) { onSession(r.data.session); });
  sb.auth.onAuthStateChange(function (_ev, session) { setTimeout(function () { onSession(session); }, 0); });
})();
