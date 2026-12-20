/* Pure logic for the match logger: timecode, match minute, lineup parsing, suggestions, tag merging. */
(function (root) {
  'use strict';

  var FPS = 25;
  var PERIODS = [
    { key: 'h1', label: '1st half', short: '1H', base: 0, cap: 45 },
    { key: 'h2', label: '2nd half', short: '2H', base: 45, cap: 90 },
    { key: 'e1', label: 'Extra time 1', short: 'ET1', base: 90, cap: 105 },
    { key: 'e2', label: 'Extra time 2', short: 'ET2', base: 105, cap: 120 },
    { key: 'p', label: 'Penalties', short: 'Pens', base: 120, cap: 120 }
  ];
  /* What the minute column shows once a period has ended. */
  var BREAK = { h1: 'HT', h2: 'FT', e1: 'ET HT', e2: 'AET', p: 'Pens' };
  var END_LABEL = { h1: 'Half time', h2: 'Full time', e1: 'ET half time', e2: 'End of extra time' };
  var START_LABEL = { h1: 'Kick off', h2: '2nd half', e1: 'Extra time', e2: 'ET 2nd half', p: 'Penalties' };

  var POSITIONS = ['GK', 'LB', 'LWB', 'CB', 'RB', 'RWB', 'CDM', 'CM', 'CAM', 'LW', 'RW', 'ST'];

  function norm(s) {
    return String(s == null ? '' : s)
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/ø/gi, 'o').replace(/æ/gi, 'ae').replace(/ß/g, 'ss').replace(/[đð]/gi, 'd').replace(/þ/gi, 'th').replace(/ı/g, 'i').replace(/ł/gi, 'l')
      .toLowerCase();
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function fmtTC(sec) {
    if (sec == null || isNaN(sec)) return '--:--:--:--';
    var t = ((sec % 86400) + 86400) % 86400;
    var whole = Math.floor(t + 1e-9);
    var f = Math.min(FPS - 1, Math.floor((t - whole) * FPS + 1e-6));
    return pad(Math.floor(whole / 3600)) + ':' + pad(Math.floor(whole / 60) % 60) + ':' + pad(whole % 60) + ':' + pad(f);
  }

  function parseTC(str) {
    if (str == null) return null;
    var s = String(str).trim();
    if (!s) return null;
    var parts;
    if (/[:;.,\s]/.test(s)) {
      parts = s.split(/[:;.,\s]+/).filter(function (x) { return x !== ''; });
    } else {
      if (!/^\d+$/.test(s)) return null;
      var d = s.length % 2 ? '0' + s : s;
      parts = d.match(/\d{2}/g);
      if (parts.length > 4) parts = parts.slice(-4);
    }
    if (!parts.every(function (p) { return /^\d{1,2}$/.test(p); })) return null;
    var n = parts.map(Number), h = 0, m = 0, sec = 0, f = 0;
    if (n.length === 4) { h = n[0]; m = n[1]; sec = n[2]; f = n[3]; }
    else if (n.length === 3) { h = n[0]; m = n[1]; sec = n[2]; }
    else if (n.length === 2) { m = n[0]; sec = n[1]; }
    else return null;
    if (h > 23 || m > 59 || sec > 59 || f >= FPS) return null;
    return h * 3600 + m * 60 + sec + f / FPS;
  }

  function periodDef(key) {
    for (var i = 0; i < PERIODS.length; i++) if (PERIODS[i].key === key) return PERIODS[i];
    return null;
  }

  /* Match minute as a pundit says it: 45', 45+2', 90+4'. */
  function minuteInfo(key, tc, ko) {
    var p = periodDef(key);
    if (!p || tc == null || ko == null) return { label: '-', value: null };
    var d = tc - ko;
    if (d < -3600) d += 86400;
    if (d < 0) d = 0;
    var m = Math.floor(d / 60) + 1;
    var abs = p.base + m;
    if (abs > p.cap) return { label: p.cap + '+' + (abs - p.cap) + "'", value: abs };
    return { label: abs + "'", value: abs };
  }

  function currentPeriodKey(periods) {
    var cur = null;
    PERIODS.forEach(function (p) { if (periods && periods[p.key]) cur = p.key; });
    return cur;
  }

  /* Running timecode at wall-clock time nowMs, from the latest period's sync point. */
  function tcAt(periods, nowMs) {
    var key = currentPeriodKey(periods);
    if (!key) return null;
    var p = periods[key];
    return { key: key, tc: p.refTc + (nowMs - p.refAt) / 1000, ko: p.ko };
  }

  /* Time-of-day timecode from the laptop clock, shifted by offsetMin minutes. */
  function todTC(nowMs, offsetMin) {
    var d = new Date(nowMs);
    var t = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000 + (offsetMin || 0) * 60;
    return ((t % 86400) + 86400) % 86400;
  }

  /* Timecode and match minute for a row logged at nowMs. */
  function stampAt(periods, nowMs, offsetMin) {
    periods = periods || {};
    var tc = todTC(nowMs, offsetMin), key = currentPeriodKey(periods);
    if (!key) return { tc: tc, period: null, minLabel: '-', minVal: null };
    if (key === 'p' || periods[key].ended) return { tc: tc, period: key, minLabel: BREAK[key], minVal: null };
    var mi = minuteInfo(key, tc, periods[key].ko);
    return { tc: tc, period: key, minLabel: mi.label, minVal: mi.value };
  }

  /* The one thing the AP can do next with the clock.
     opts: {et: bool, pens: bool} from the competition. */
  function nextStep(periods, opts) {
    periods = periods || {}; opts = opts || {};
    var cur = currentPeriodKey(periods);
    if (!cur) return { action: 'start', key: 'h1', label: START_LABEL.h1 };
    if (cur === 'p') return null;
    if (!periods[cur].ended) return { action: 'end', key: cur, label: END_LABEL[cur] };
    var after = { h1: 'h2', h2: opts.et ? 'e1' : opts.pens ? 'p' : null, e1: 'e2', e2: opts.pens ? 'p' : null }[cur];
    return after ? { action: 'start', key: after, label: START_LABEL[after] } : null;
  }

  /* Undo the last clock step: reopen an ended period, or remove the latest one. */
  function undoStep(periods) {
    var out = JSON.parse(JSON.stringify(periods || {})), cur = currentPeriodKey(out);
    if (!cur) return out;
    if (out[cur].ended) delete out[cur].ended; else delete out[cur];
    return out;
  }

  function statusLabel(periods) {
    var cur = currentPeriodKey(periods || {});
    if (!cur) return 'Pre-match';
    if (cur !== 'p' && periods[cur].ended) return BREAK[cur];
    return periodDef(cur).short;
  }

  /* ---------- Positions ---------- */

  /* Turn BBC position words into our positions, left to right from the team's point of view. */
  function assignPositions(cats) {
    var out = new Array(cats.length), groups = {};
    cats.forEach(function (c, i) {
      if (POSITIONS.indexOf(c) >= 0) { out[i] = c; return; }
      (groups[c] = groups[c] || []).push(i);
    });
    function put(idx, list) { idx.forEach(function (ix, k) { out[ix] = list[Math.min(k, list.length - 1)]; }); }
    var g = function (k) { return groups[k] || []; };
    put(g('GKP'), ['GK']);
    var d = g('DEF');
    put(d, d.length === 4 ? ['LB', 'CB', 'CB', 'RB'] : d.length === 5 ? ['LWB', 'CB', 'CB', 'CB', 'RWB'] : d.map(function () { return 'CB'; }));
    put(g('DM'), ['CDM']);
    var mid = g('MID'), hasWide = g('AM').length || g('FWD').length >= 3;
    put(mid, mid.length === 4 && !hasWide ? ['LW', 'CM', 'CM', 'RW'] : mid.length === 5 ? ['LW', 'CM', 'CM', 'CM', 'RW'] : ['CM']);
    var am = g('AM');
    put(am, am.length === 3 ? ['LW', 'CAM', 'RW'] : ['CAM']);
    var fw = g('FWD');
    put(fw, fw.length === 3 ? ['LW', 'ST', 'RW'] : ['ST']);
    return out;
  }

  function categoryOf(posText) {
    var t = String(posText || '').toLowerCase().trim(), up = t.toUpperCase();
    if (POSITIONS.indexOf(up) >= 0) return up;
    var side = /\bleft\b/.test(t) ? 'L' : /\bright\b/.test(t) ? 'R' : '';
    if (/goal/.test(t)) return 'GKP';
    if (/wing[\s-]*back/.test(t)) return side ? side + 'WB' : 'DEF';
    if (/back|defender/.test(t)) return side ? side + 'B' : /centre|center/.test(t) ? 'CB' : 'DEF';
    if (/defensive mid/.test(t)) return 'DM';
    if (/attacking mid/.test(t)) return 'AM';
    if (/wing/.test(t)) return side ? side + 'W' : 'FWD';
    if (/mid/.test(t)) return 'MID';
    if (/striker|forward|attack/.test(t)) return 'FWD';
    return '';
  }

  /* ---------- Lineup text parsing ---------- */

  var RE_STARTING = /^(starting\s*(xi|11|eleven|line-?up)?|starters?|line-?ups?)\s*:?\s*$/i;
  var RE_BENCH = /^(subs?|substitutes?|bench|on the bench|replacements?)\s*:?\s*$/i;
  var RE_VS = /^(.+?)\s+(?:v|vs\.?|v\.)\s+(.+)$/i;

  function cleanName(s) {
    return s.replace(/\((c|gk|captain)\)/ig, '').replace(/\s+/g, ' ').replace(/[,;]+$/, '').trim();
  }

  function parsePlayerLine(line) {
    var m = line.match(/^#?\s*(\d{1,2})\s*[.\-\u2013)]?\s+(.+?)\s*$/);
    if (m && /[a-z\u00c0-\u024f]/i.test(m[2])) return { number: Number(m[1]), name: cleanName(m[2]) };
    m = line.match(/^(.+?)\s+#?(\d{1,2})\s*$/);
    if (m && /[a-z\u00c0-\u024f]/i.test(m[1])) return { number: Number(m[2]), name: cleanName(m[1]) };
    return null;
  }

  /* BBC Sport match page copied as text: "22, Palmisani, Goalkeeper" then "L. Palmisani". */
  var RE_BBC_ROW = /^(\d{1,3}),\s*([^,]+?),\s*(.+)$/;
  var RE_BBC_SIDE = /^(home|away)\s+team\s*,\s*(.+)$/i;
  function cleanBBCName(s) {
    return s.replace(/\s*\(c\).*$/i, '').replace(/,?\s*Captain.*$/i, '').replace(/\s*\d+'.*$/, '')
      .replace(/\s+/g, ' ').trim();
  }
  function isBBC(lines) {
    var n = 0;
    lines.forEach(function (l) { if (RE_BBC_ROW.test(l)) n++; });
    return n >= 3;
  }
  function parseBBC(lines) {
    var teams = [{ name: '', players: [], order: [], formation: '' }, { name: '', players: [], order: [], formation: '' }], side = 0;
    for (var i = 0; i < lines.length; i++) {
      var sm = lines[i].match(RE_BBC_SIDE);
      if (sm) { side = /^away/i.test(sm[1]) ? 1 : 0; teams[side].name = sm[2].trim(); continue; }
      var fm = lines[i].match(/^formation\s*:\s*([\d\s-]+)$/i);
      if (fm) { teams[side].formation = fm[1].replace(/\s+/g, ''); continue; }
      if (/^starting\s*(line-?up|xi)\s*$/i.test(lines[i])) { teams[side].order = []; continue; }
      var m = lines[i].match(RE_BBC_ROW);
      if (!m) continue;
      var number = Number(m[1]), surname = m[2].trim(), pos = m[3];
      var next = lines[i + 1] || '', full = '';
      if (next && !RE_BBC_ROW.test(next) && !/^\*?\s*(number\s*)?\d*$/i.test(next) && !RE_BBC_SIDE.test(next)) full = cleanBBCName(next);
      var name = full || surname, starter = !/substitute/i.test(pos);
      var list = teams[side].players, found = null;
      for (var k = 0; k < list.length; k++) if (list[k].number === number) found = list[k];
      if (found) { if (name.length > found.name.length) found.name = name; }
      else list.push(found = { number: number, name: name, starter: starter, cat: categoryOf(pos) });
      if (starter && teams[side].order.indexOf(number) < 0) teams[side].order.push(number);
    }
    teams.forEach(function (t, i) {
      if (!t.name) t.name = i ? 'Away' : 'Home';
      var starters = t.players.filter(function (p) { return p.starter; });
      starters.sort(function (a, b) {
        var ia = t.order.indexOf(a.number), ib = t.order.indexOf(b.number);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      });
      var pos = assignPositions(starters.map(function (p) { return p.cat; }));
      starters.forEach(function (p, k) { p.position = pos[k] || ''; });
      t.players = starters.concat(t.players.filter(function (p) { return !p.starter; }));
      t.players.forEach(function (p) { delete p.cat; if (!p.starter) p.position = ''; });
      delete t.order;
    });
    return { teams: teams.filter(function (t) { return t.players.length; }) };
  }

  function parseLineup(text) {
    var all = String(text || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
    if (isBBC(all)) return parseBBC(all);
    var teams = [];
    var mode = 'starting';
    var defaults = [];
    var cur = null;
    String(text || '').split(/\r?\n/).forEach(function (raw) {
      var line = raw.replace(/^[\s\u2022*\-]+(?=\D)/, '').trim();
      if (!line) return;
      if (RE_STARTING.test(line)) {
        if (cur && cur.players.length && mode === 'bench') cur = null;
        mode = 'starting';
        return;
      }
      if (RE_BENCH.test(line)) { mode = 'bench'; return; }
      var pl = parsePlayerLine(line);
      if (pl) {
        if (!cur) {
          cur = { name: defaults[teams.length] || (teams.length ? 'Away' : 'Home'), players: [] };
          teams.push(cur);
        }
        cur.players.push({ number: pl.number, name: pl.name, starter: mode !== 'bench' });
        return;
      }
      var vs = line.match(RE_VS);
      if (vs && !teams.length) { defaults = [vs[1].trim(), vs[2].trim()]; return; }
      /* a plain text line is a team heading */
      if (cur && cur.players.length) { cur = null; mode = 'starting'; }
      if (!cur) {
        cur = { name: line.replace(/[:\-\u2013]+$/, '').trim(), players: [] };
        teams.push(cur);
      } else {
        cur.name = line.replace(/[:\-\u2013]+$/, '').trim();
      }
    });
    return { teams: teams.filter(function (t) { return t.players.length; }).slice(0, 2) };
  }

  /* ---------- Suggestions ---------- */

  function lev(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    var prev = [], i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      var cur = [i];
      for (j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[b.length];
  }

  function suggestWho(q, teams) {
    var nq = norm(q).trim();
    if (!nq) return [];
    var out = [];
    teams.forEach(function (t, ti) {
      var tn = norm(t.name);
      if (tn.indexOf(nq) === 0) out.push({ type: 'team', teamIdx: ti, label: t.name, score: 100 });
      else if (nq.length >= 2 && tn.split(/\s+/).some(function (w) { return w.indexOf(nq) === 0; })) out.push({ type: 'team', teamIdx: ti, label: t.name, score: 80 });
      t.players.forEach(function (p) {
        var pn = norm(p.name), words = pn.split(/[\s\-']+/), score = 0;
        if (String(p.number) === nq) score = 95;
        else if (pn.indexOf(nq) === 0) score = 92;
        else if (words.length && words[words.length - 1].indexOf(nq) === 0) score = 90;
        else if (words.some(function (w) { return w.indexOf(nq) === 0; })) score = 85;
        else if (nq.length >= 3 && pn.indexOf(nq) >= 0) score = 50;
        if (score) out.push({ type: 'player', teamIdx: ti, player: p, label: p.name, score: score + (p.starter ? 1 : 0) });
      });
    });
    out.sort(function (a, b) { return b.score - a.score || (a.player && b.player ? a.player.number - b.player.number : 0); });
    return out.slice(0, 8);
  }

  /* tags: [{name, group, uses}] -> {items:[{tag, kind:'match'|'fuzzy'}]} */
  function suggestWhat(q, tags) {
    var nq = norm(q).trim().replace(/\s+/g, ' ');
    if (!nq) return { items: [] };
    var scored = [];
    tags.forEach(function (t) {
      var n = norm(t.name), s = 0;
      if (n === nq) s = 100;
      else if (n.indexOf(nq) === 0) s = 90;
      else if (n.split(/\s+/).some(function (w) { return w.indexOf(nq) === 0; })) s = 70;
      else if (nq.length >= 3 && n.indexOf(nq) >= 0) s = 40;
      if (s) scored.push({ tag: t, kind: 'match', score: s + Math.min(t.uses || 0, 9) / 10 });
    });
    if (scored.length) {
      scored.sort(function (a, b) { return b.score - a.score; });
      return { items: scored.slice(0, 8) };
    }
    var maxd = nq.length >= 8 ? 2 : 1;
    tags.forEach(function (t) {
      var n = norm(t.name);
      var d = Math.min(lev(nq, n), lev(nq, n.slice(0, nq.length)));
      n.split(/\s+/).forEach(function (w) { d = Math.min(d, lev(nq, w)); });
      if (nq.length >= 3 && d <= maxd) scored.push({ tag: t, kind: 'fuzzy', score: 10 - d });
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    return { items: scored.slice(0, 4) };
  }

  function canonicalTag(text, tags) {
    var t = String(text || '').trim().replace(/\s+/g, ' ');
    var n = norm(t);
    for (var i = 0; i < tags.length; i++) if (norm(tags[i].name) === n) return tags[i].name;
    return t;
  }

  function mergeTagInRows(rows, from, to) {
    var nf = norm(from);
    return rows.map(function (r) {
      return norm(r.what) === nf ? Object.assign({}, r, { what: to }) : r;
    });
  }

  function countBy(rows, fn) {
    var m = {};
    rows.forEach(function (r) { var k = fn(r); if (k) m[k] = (m[k] || 0) + 1; });
    return m;
  }

  /* Where each player sits on a pitch drawn with the team attacking upwards.
     x, y in percent of width and height from the top left. */
  var ROW_Y = { GK: 91, LB: 70, CB: 76, RB: 70, LWB: 56, RWB: 56, CDM: 58, CM: 45, CAM: 31, LW: 22, RW: 22, ST: 9 };
  var WIDE_X = { LB: 15, RB: 85, LWB: 14, RWB: 86, LW: 17, RW: 83, GK: 50 };
  var SPREAD = { 1: [50], 2: [36, 64], 3: [22, 50, 78], 4: [14, 38, 62, 86], 5: [12, 31, 50, 69, 88] };
  function layout(starters) {
    var byPos = {}, out = [];
    starters.forEach(function (p) { if (p.position && ROW_Y[p.position] != null) (byPos[p.position] = byPos[p.position] || []).push(p); });
    Object.keys(byPos).forEach(function (pos) {
      var list = byPos[pos], y = ROW_Y[pos];
      if (WIDE_X[pos] != null) {
        list.forEach(function (p, k) { var dx = pos.charAt(0) === 'R' ? -18 : 18; out.push({ player: p, x: WIDE_X[pos] + (pos === 'GK' ? 0 : dx * k), y: y + (pos === 'GK' ? 0 : 6 * k) }); });
      } else {
        var xs = SPREAD[list.length] || list.map(function (_, k) { return 10 + k * 80 / (list.length - 1); });
        /* rows of three or more alternate up and down so names never touch */
        list.forEach(function (p, k) { out.push({ player: p, x: xs[k], y: list.length >= 3 && k % 2 === 1 ? y + (pos === 'ST' ? 6 : pos === 'CB' ? 4 : 7) : y }); });
      }
    });
    return out;
  }

  /* Positive or negative for the row's own player or team. */
  var TONE = {
    'goal': 'pos', 'good chance': 'pos', 'good cross': 'pos', 'good finish': 'pos', 'good combination': 'pos',
    'good press': 'pos', 'good block': 'pos', 'counter-press': 'pos', 'counter-attack': 'pos', 'good save': 'pos',
    'yellow card': 'neg', 'red card': 'neg', 'own goal': 'neg', 'penalty conceded': 'neg', 'lost ball in bad area': 'neg', 'big mistake': 'neg'
  };
  var POS_WORDS = /\b(good|great|excellent|brilliant|nice|clever|smart|strong|well|top|quality|sharp|goal|save|winner|assist)\b/;
  var NEG_WORDS = /\b(bad|poor|mistake|error|lost|loses|lose|miss|missed|misses|sloppy|weak|wrong|late|caught|beaten|own goal|card|foul|gift|turnover|switched off|ball watching)\b/;
  function toneOf(text) {
    var n = norm(text).trim();
    if (!n) return 'none';
    if (TONE[n]) return TONE[n];
    var neg = NEG_WORDS.test(n) || /\b(not|no|never|didn't|didnt|doesn't|doesnt|fails?|failed)\b/.test(n), pos = POS_WORDS.test(n);
    if (neg && (!/\b(good|great|excellent)\b/.test(n) || /\b(not|no|never|fails?|failed)\b/.test(n))) return 'neg';
    if (pos) return 'pos';
    return 'none';
  }

  /* Goals per team from the log. A goal counts for the row's team; an own goal for the other team.
     Goals in the shoot-out are kept apart as the penalty score. */
  function isGoal(text, keys) {
    var n = norm(text).trim();
    /* the Goal and Own goal hotkey texts always count, whatever they've been renamed to */
    if (keys && keys.own && n === norm(keys.own).trim()) return 'own';
    if (keys && keys.goal && n === norm(keys.goal).trim()) return 'goal';
    if (/goal\s*(kick|line|keeper|side|mouth|post)|goalkeeper|no goal|disallowed|ruled out|offside goal/.test(n)) return null;
    if (/\bown goal\b|^og\b/.test(n)) return 'own';
    if (/^(goal|scores?|scored)\b/.test(n) || /\bgoal$/.test(n) && !/\b(near|chance|attempt|shot)\b/.test(n)) return 'goal';
    return null;
  }
  function scoreOf(events, keys) {
    var sc = { h: 0, a: 0, ph: 0, pa: 0 };
    (events || []).forEach(function (r) {
      if (r.kind === 'marker' || (r.team !== 0 && r.team !== 1)) return;
      var g = isGoal(r.what, keys);
      if (!g) return;
      var side = g === 'own' ? 1 - r.team : r.team, pens = r.period === 'p';
      sc[(pens ? 'p' : '') + (side === 0 ? 'h' : 'a')]++;
    });
    return sc;
  }
  function scoreText(sc) {
    sc = sc || {};
    var t = (sc.h || 0) + '\u2013' + (sc.a || 0);
    if (sc.ph || sc.pa) t += ' (' + (sc.ph || 0) + '\u2013' + (sc.pa || 0) + ' pens)';
    return t;
  }

  var api = {
    isGoal: isGoal, scoreOf: scoreOf, scoreText: scoreText,
    toneOf: toneOf,
    POSITIONS: POSITIONS, BREAK: BREAK, todTC: todTC, nextStep: nextStep, undoStep: undoStep, statusLabel: statusLabel,
    assignPositions: assignPositions, categoryOf: categoryOf, layout: layout,
    FPS: FPS, PERIODS: PERIODS, norm: norm, fmtTC: fmtTC, parseTC: parseTC, periodDef: periodDef,
    minuteInfo: minuteInfo, currentPeriodKey: currentPeriodKey, tcAt: tcAt, stampAt: stampAt,
    parseLineup: parseLineup, suggestWho: suggestWho, suggestWhat: suggestWhat, canonicalTag: canonicalTag,
    mergeTagInRows: mergeTagInRows, countBy: countBy, lev: lev
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Logic = api;
})(typeof self !== 'undefined' ? self : this);
