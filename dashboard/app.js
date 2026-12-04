// Token Launch Radar dashboard: renders window.RADAR (written by main.ts into ../data.js).
// No network, no framework. Board + filters + per-protocol detail + a separate live-token strip.
// Deep links for screenshots and sharing: ?slug=<slug> opens a detail, ?cat=<category>,
// ?chain=<chain>, ?wl=1, ?q=<text>, ?sort=tvl|growth|age|implied pre-apply the controls.
(function () {
  'use strict';
  var R = window.RADAR;
  var rows = R.rows.slice();
  var state = { q: '', cat: '', chain: '', mintvl: 0, wl: false, sort: 'implied', slug: null };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) {
    if (n == null) return '—';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + n;
  }
  function pct(n) {
    if (n == null) return '<span class="flat">n/a</span>';
    var cls = n > 0.05 ? 'up' : n < -0.05 ? 'down' : 'flat';
    var sign = n > 0 ? '+' : '';
    return '<span class="' + cls + '">' + sign + n.toFixed(1) + '%</span>';
  }
  function ageText(d) {
    if (d == null) return 'unknown';
    if (d >= 365) return (d / 365).toFixed(1) + 'y';
    return d + 'd';
  }

  // Header stats and the stated model.
  var totalTvl = rows.reduce(function (a, r) { return a + r.tvl_usd; }, 0);
  var totalImplied = rows.reduce(function (a, r) { return a + r.implied_value_usd; }, 0);
  $('stats').innerHTML =
    '<div class="stat"><b>' + R.protocol_count + '</b><span>protocols scanned</span></div>' +
    '<div class="stat"><b>' + R.board_size + '</b><span>pre-token ranked</span></div>' +
    '<div class="stat"><b>' + R.watchlist_size + '</b><span>watchlist covered</span></div>' +
    '<div class="stat"><b>' + money(totalImplied) + '</b><span>implied launch value</span></div>';
  var mults = Object.keys(R.category_multiples).sort().map(function (k) {
    return '<span>' + esc(k) + ' <b>×' + R.category_multiples[k].toFixed(2) + '</b></span>';
  }).join('');
  $('model').innerHTML =
    '<h2>The value model (' + esc(R.model_version) + ')</h2>' +
    '<p>Implied value = <code>TVL × category multiple × growth × maturity × breadth</code>. ' +
    'The category multiple is the median market-cap/TVL of this snapshot\'s live-token protocols in the same category ' +
    '(global median ×' + R.global_multiple.toFixed(2) + ' where a category has too few) — the market\'s own pricing, not a hand-picked list. ' +
    'Growth scales with 7-day TVL change (clamped), maturity with how long the protocol has run with no token recorded, ' +
    'breadth with the number of chains it is live on. Snapshot: ' + esc(R.source) + ' (as of ' + esc(R.as_of) + '). ' +
    'A protocol here <em>records</em> no token in DefiLlama\'s data; that is the radar\'s signal, not proof none exists.</p>' +
    '<div class="mult">' + mults + '</div>';

  // Controls.
  var cats = Array.from(new Set(rows.map(function (r) { return r.category || 'Uncategorized'; }))).sort();
  $('cat').innerHTML = '<option value="">All categories</option>' + cats.map(function (c) {
    return '<option value="' + esc(c) + '">' + esc(c) + '</option>';
  }).join('');
  var chains = Array.from(new Set(rows.flatMap(function (r) { return r.chains; }))).sort();
  $('chain').innerHTML = '<option value="">All chains</option>' + chains.map(function (c) {
    return '<option value="' + esc(c) + '">' + esc(c) + '</option>';
  }).join('');

  function filtered() {
    var out = rows.filter(function (r) {
      if (state.wl && !r.watchlist) return false;
      if (state.cat && (r.category || 'Uncategorized') !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (r.tvl_usd < state.mintvl) return false;
      if (state.q) {
        var hay = (r.name + ' ' + r.slug).toLowerCase();
        if (hay.indexOf(state.q.toLowerCase()) < 0) return false;
      }
      return true;
    });
    var key = {
      implied: function (r) { return -r.implied_value_usd; },
      tvl: function (r) { return -r.tvl_usd; },
      growth: function (r) { return -(r.change_7d == null ? -9999 : r.change_7d); },
      age: function (r) { return -(r.age_days == null ? -1 : r.age_days); },
    }[state.sort];
    out.sort(function (a, b) { return key(a) - key(b) || a.rank - b.rank; });
    return out;
  }

  var maxImplied = rows.reduce(function (a, r) { return Math.max(a, r.implied_value_usd); }, 1);

  function renderBoard() {
    var list = filtered();
    $('count').textContent = 'Showing ' + list.length + ' of ' + rows.length + ' pre-token protocols · ranked by the model, watchlist rows carry a badge';
    $('empty').hidden = list.length > 0;
    $('rows').innerHTML = list.map(function (r) {
      var w = Math.max(2, Math.round((r.implied_value_usd / maxImplied) * 100));
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === state.slug ? ' class="sel"' : '') + '>' +
        '<td class="num">' + r.rank + '</td>' +
        '<td><span class="pname">' + esc(r.name) + '</span>' + (r.watchlist ? '<span class="badge">watchlist</span>' : '') +
        '<span class="pslug">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || 'Uncategorized') + '</td>' +
        '<td class="chains">' + esc(r.chains.slice(0, 3).join(', ') + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '')) + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + ageText(r.age_days) + '</td>' +
        '<td class="num valcell">' + money(r.implied_value_usd) + '<div class="valbar"><i style="width:' + w + '%"></i></div></td></tr>';
    }).join('');
    Array.prototype.forEach.call($('rows').querySelectorAll('tr'), function (tr) {
      tr.addEventListener('click', function () { select(tr.getAttribute('data-slug'), true); });
    });
  }

  function bar(label, value, max) {
    var w = Math.max(3, Math.min(100, Math.round((value / max) * 100)));
    return '<div class="brow"><span>' + label + '</span><span class="bar"><i style="width:' + w + '%"></i></span><b>×' + value.toFixed(2) + '</b></div>';
  }

  function renderDetail(r) {
    if (!r) {
      $('detail').innerHTML = '<h2>No protocol selected</h2><p class="note">Pick any row on the board: the detail view shows why the model values it where it does, and the exact steps to farm it.</p>';
      return;
    }
    var m = r.model;
    $('detail').innerHTML =
      '<h2>' + esc(r.name) + (r.watchlist ? '<span class="badge">watchlist</span>' : '') + '</h2>' +
      '<p class="sub">' + esc(r.slug) + ' · rank #' + r.rank + ' of ' + rows.length + '</p>' +
      '<div class="biglbl">Implied launch value</div><div class="big">' + money(r.implied_value_usd) + '</div>' +
      '<div class="facts">' +
      '<div class="fact"><span>TVL</span><b>' + money(r.tvl_usd) + '</b></div>' +
      '<div class="fact"><span>7-day change</span><b>' + (r.change_7d == null ? 'n/a' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') + '</b></div>' +
      '<div class="fact"><span>Category</span><b>' + esc(r.category || 'Uncategorized') + '</b></div>' +
      '<div class="fact"><span>Running since</span><b>' + esc(r.listed_at || 'unknown') + ' (' + ageText(r.age_days) + ')</b></div>' +
      '<div class="fact"><span>Chains</span><b>' + esc(r.chains.join(', ') || '—') + '</b></div>' +
      '<div class="fact"><span>Token recorded</span><b>none yet</b></div></div>' +
      '<h3>Why this value</h3><div class="breakdown">' +
      bar('Category multiple', m.category_multiple, 2) +
      bar('Growth (7d)', m.growth_multiplier, 1.6) +
      bar('Maturity', m.maturity_multiplier, 1) +
      bar('Chain breadth', m.breadth_multiplier, 1.18) +
      '</div><p class="note">' + money(r.tvl_usd) + ' TVL × ' + m.category_multiple.toFixed(2) + ' × ' + m.growth_multiplier.toFixed(2) +
      ' × ' + m.maturity_multiplier.toFixed(2) + ' × ' + m.breadth_multiplier.toFixed(2) + ' = ' + money(r.implied_value_usd) +
      '. The category multiple is what the market already pays, per dollar of TVL, for live-token protocols like this one.</p>' +
      '<h3>How to farm it</h3><ol class="steps">' +
      r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '<p class="note">Farming is a bet that a token comes and that early users are rewarded; it can also return nothing. Never pay a fee to claim, and only use links the protocol itself publishes.</p>';
  }

  function select(slug, scroll) {
    state.slug = slug;
    renderBoard();
    renderDetail(rows.filter(function (r) { return r.slug === slug; })[0] || null);
    if (scroll && window.innerWidth <= 1020) $('detail').scrollIntoView({ behavior: 'smooth' });
  }

  // Live-token strip: already trades, shown apart and never ranked.
  $('live').innerHTML = '<h2>Already trades — not ranked</h2>' +
    '<p>These protocols already have a token; the market prices them, so the radar leaves them off the board. They are also the sample the category multiples are measured from.</p>' +
    '<div class="livegrid">' + R.live.map(function (r) {
      return '<div class="lcard"><b>' + esc(r.name) + '</b><span>' + esc(r.category || 'Uncategorized') + ' · mcap ' + money(r.mcap_usd) + ' · TVL ' + money(r.tvl_usd) + '</span></div>';
    }).join('') + '</div>';

  $('foot').textContent = 'Data: ' + R.source + '. Board: ' + R.board_size + ' pre-token protocols (watchlist floor $' +
    (R.floor_usd / 1e6) + 'M TVL, all ' + R.watchlist_size + ' watchlist protocols covered) out of ' + R.protocol_count +
    ' scanned. Implied values are this radar\'s own model claim, not a prediction that a token will launch.';

  function bind() {
    $('q').addEventListener('input', function (e) { state.q = e.target.value; renderBoard(); });
    $('cat').addEventListener('change', function (e) { state.cat = e.target.value; renderBoard(); });
    $('chain').addEventListener('change', function (e) { state.chain = e.target.value; renderBoard(); });
    $('mintvl').addEventListener('change', function (e) { state.mintvl = Number(e.target.value); renderBoard(); });
    $('sort').addEventListener('change', function (e) { state.sort = e.target.value; renderBoard(); });
    $('wl').addEventListener('change', function (e) { state.wl = e.target.checked; renderBoard(); });
    $('reset').addEventListener('click', function () {
      state = { q: '', cat: '', chain: '', mintvl: 0, wl: false, sort: 'implied', slug: state.slug };
      $('q').value = ''; $('cat').value = ''; $('chain').value = ''; $('mintvl').value = '0'; $('sort').value = 'implied'; $('wl').checked = false;
      renderBoard();
    });
  }

  // Deep-link parameters (used for the three screenshots and for sharing a view).
  var params = new URLSearchParams(window.location.search || window.__PARAMS || '');
  if (params.get('q')) { state.q = params.get('q'); $('q').value = state.q; }
  if (params.get('cat')) { state.cat = params.get('cat'); $('cat').value = state.cat; }
  if (params.get('chain')) { state.chain = params.get('chain'); $('chain').value = state.chain; }
  if (params.get('mintvl')) { state.mintvl = Number(params.get('mintvl')); $('mintvl').value = params.get('mintvl'); }
  if (params.get('sort')) { state.sort = params.get('sort'); $('sort').value = state.sort; }
  if (params.get('wl') === '1') { state.wl = true; $('wl').checked = true; }

  bind();
  renderBoard();
  select(params.get('slug') || (rows[0] && rows[0].slug), false);
})();
