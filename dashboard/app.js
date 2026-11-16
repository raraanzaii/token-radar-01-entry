// Token Radar page: renders window.RADAR (rows.js, written by main.ts beside this page).
// No network, no framework: the board, its filters, the detail view and the live strip
// are all built from the one data object. Board rows carry compact keys:
// r rank, s slug, n name, c category, ch chains, tvl, g change_7d, age days tracked,
// mult category multiple, ms calibration samples, gf growth factor, tf track factor,
// iv implied value, wl watchlist flag, steps farm plan.

(function () {
  'use strict';
  var D = window.RADAR;
  if (!D) return;
  var meta = D.meta;
  var rows = D.rows;
  var live = D.live || [];

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  };

  // ------------------------------------------------------------ formatting

  function fmtUsd(v) {
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
    return '$' + v;
  }
  function fmtFull(v) { return '$' + Math.round(v).toLocaleString('en-US'); }
  function fmtPct(g) { return g == null ? '—' : (g > 0 ? '+' : '') + g.toFixed(1) + '%'; }
  function fmtMult(m) { return (m >= 1 ? m.toFixed(2) : m.toFixed(3)) + '×'; }
  function fmtFactor(f) { return f.toFixed(3) + '×'; }
  function ageText(age) { return age == null ? 'not recorded' : age.toLocaleString('en-US') + ' days'; }

  // ------------------------------------------------------------ masthead and model note

  $('m-asof').textContent = meta.as_of;
  $('m-model').textContent = meta.model_version;
  $('m-floor').textContent = fmtUsd(meta.floor_usd);
  $('n-cal').textContent = meta.calibration_samples;
  $('n-gm').textContent = meta.global_multiple.toFixed(3);
  $('n-prior').textContent = meta.shrink_prior;
  $('n-mfloor').textContent = meta.multiple_floor.toFixed(2);
  $('n-mcap').textContent = meta.multiple_cap.toFixed(2);
  $('n-gw').textContent = meta.growth_weight;
  $('n-gf').textContent = meta.growth_floor_pct;
  $('n-gc').textContent = meta.growth_cap_pct;
  $('n-tw').textContent = meta.track_weight;
  $('n-tc').textContent = meta.track_cap_days;
  $('n-tc2').textContent = meta.track_cap_days;
  $('n-aside').textContent = meta.set_aside;

  $('chips').innerHTML = [
    [meta.protocols, 'protocols scanned'],
    [meta.pre_token, 'record no token'],
    [meta.watchlist + '/' + meta.watchlist, 'watchlist ranked'],
    [meta.board, 'board rows'],
    [meta.calibration_samples, 'live tokens calibrate the model'],
    [meta.set_aside, 'wrapped products & exchanges set aside'],
  ].map(function (c) { return '<span class="chip"><b>' + esc(c[0]) + '</b>' + esc(c[1]) + '</span>'; }).join('');

  // ------------------------------------------------------------ filters

  var cats = {};
  var chains = {};
  rows.forEach(function (r) {
    if (r.c) cats[r.c] = (cats[r.c] || 0) + 1;
    r.ch.forEach(function (ch) { chains[ch] = (chains[ch] || 0) + 1; });
  });
  var catSel = $('f-cat');
  Object.keys(cats).sort().forEach(function (c) {
    var o = document.createElement('option');
    o.value = c; o.textContent = c + ' (' + cats[c] + ')';
    catSel.appendChild(o);
  });
  var chainSel = $('f-chain');
  Object.keys(chains).sort().forEach(function (c) {
    var o = document.createElement('option');
    o.value = c; o.textContent = c + ' (' + chains[c] + ')';
    chainSel.appendChild(o);
  });

  var state = { k: 'r', dir: 1, slug: rows.length ? rows[0].s : null };

  function visible() {
    var q = $('f-q').value.trim().toLowerCase();
    var cat = catSel.value;
    var chain = chainSel.value;
    var minTvl = parseFloat($('f-tvl').value) || 0;
    var wlOnly = $('f-wl').checked;
    var out = rows.filter(function (r) {
      if (wlOnly && !r.wl) return false;
      if (cat && r.c !== cat) return false;
      if (chain && r.ch.indexOf(chain) < 0) return false;
      if (r.tvl < minTvl) return false;
      if (q && r.n.toLowerCase().indexOf(q) < 0 && r.s.indexOf(q) < 0) return false;
      return true;
    });
    var k = state.k;
    var dir = state.dir;
    var val = function (r) {
      if (k === 'n') return r.n.toLowerCase();
      if (k === 'c') return (r.c || '').toLowerCase();
      if (k === 'g') return r.g == null ? -1e9 : r.g;
      return r[k];
    };
    out.sort(function (a, b) {
      var va = val(a), vb = val(b);
      if (va < vb) return -dir;
      if (va > vb) return dir;
      return a.r - b.r;
    });
    return out;
  }

  // ------------------------------------------------------------ board

  var tbody = $('rows');
  function renderBoard() {
    var list = visible();
    $('shown').innerHTML = 'showing <b>' + list.length + '</b> of ' + rows.length + ' rows';
    if (list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" class="empty">No protocol on the board matches those filters.</td></tr>';
      return;
    }
    var html = '';
    list.forEach(function (r) {
      html += '<tr data-slug="' + esc(r.s) + '"' + (r.s === state.slug ? ' class="selected"' : '') + '>' +
        '<td class="num rank">' + r.r + '</td>' +
        '<td><span class="pname">' + esc(r.n) + '</span>' +
        (r.wl ? '<span class="badge">WATCHLIST</span>' : '') +
        '<span class="pslug">' + esc(r.s) + '</span></td>' +
        '<td class="pcat">' + esc(r.c || '—') + '</td>' +
        '<td class="pchains">' + esc(r.ch.slice(0, 3).join(', ')) + (r.ch.length > 3 ? ' +' + (r.ch.length - 3) : '') + '</td>' +
        '<td class="num">' + fmtUsd(r.tvl) + '</td>' +
        '<td class="num' + (r.g != null && r.g < 0 ? ' neg' : '') + '">' + fmtPct(r.g) + '</td>' +
        '<td class="num">' + fmtMult(r.mult) + '</td>' +
        '<td class="num iv">' + fmtUsd(r.iv) + '</td>' +
        '</tr>';
    });
    tbody.innerHTML = html;
  }

  tbody.addEventListener('click', function (ev) {
    var tr = ev.target.closest ? ev.target.closest('tr[data-slug]') : null;
    if (!tr) return;
    state.slug = tr.getAttribute('data-slug');
    renderBoard();
    renderDetail();
  });

  // ------------------------------------------------------------ sorting

  var heads = document.querySelectorAll('#board th.sortable');
  function markHeads() {
    heads.forEach(function (th) {
      var label = th.getAttribute('data-label') || th.textContent.replace(/[↑↓]\s*$/, '');
      th.setAttribute('data-label', label);
      th.innerHTML = esc(label) + (th.getAttribute('data-k') === state.k
        ? ' <span class="arrow">' + (state.dir === 1 ? '↑' : '↓') + '</span>' : '');
    });
  }
  heads.forEach(function (th) {
    th.addEventListener('click', function () {
      var k = th.getAttribute('data-k');
      if (state.k === k) state.dir = -state.dir;
      else { state.k = k; state.dir = (k === 'n' || k === 'c') ? 1 : -1; }
      markHeads();
      renderBoard();
    });
  });

  // ------------------------------------------------------------ detail

  function renderDetail() {
    var r = null;
    for (var i = 0; i < rows.length; i++) if (rows[i].s === state.slug) { r = rows[i]; break; }
    if (!r) r = rows[0];
    if (!r) { $('detail').innerHTML = ''; return; }
    var base = r.tvl * r.mult;
    var growthPct = (r.gf - 1) / meta.growth_weight * 100;
    var multWhy = r.ms > 0
      ? 'median of ' + r.ms + ' live ' + (r.c || 'uncategorised') + ' ratios, shrunk toward the global median'
      : 'no live token in this category: the global median applies';
    var html = '';
    html += '<div class="d-rank">RANK ' + r.r + ' OF ' + rows.length + (r.wl ? ' · ON THE WATCHLIST' : ' · EARLY RADAR') + '</div>';
    html += '<h2>' + esc(r.n) + '</h2>';
    html += '<div class="d-slug">' + esc(r.s) + '</div>';
    html += '<div class="d-cat">' + esc(r.c || 'No category recorded') + ' · ' + esc(r.ch.join(', ') || 'no chain recorded') + '</div>';

    html += '<h3>The protocol</h3><dl class="kv">' +
      '<dt>Total value locked</dt><dd>' + fmtFull(r.tvl) + '</dd>' +
      '<dt>TVL change, 7 days</dt><dd>' + fmtPct(r.g) + '</dd>' +
      '<dt>Tracked by DefiLlama for</dt><dd>' + ageText(r.age) + '</dd>' +
      '<dt>Token</dt><dd>none recorded</dd></dl>';

    html += '<h3>How the model values it</h3><div class="calc">' +
      '<div class="row"><span>TVL</span><span>' + fmtFull(r.tvl) + '</span></div>' +
      '<div class="row"><span>&times; category multiple</span><span>' + fmtMult(r.mult) + '</span></div>' +
      '<div class="row"><span>= base value</span><span>' + fmtFull(base) + '</span></div>' +
      '<div class="row"><span>&times; growth factor (' + (growthPct > 0 ? '+' : '') + growthPct.toFixed(1) + '% over 7d)</span><span>' + fmtFactor(r.gf) + '</span></div>' +
      '<div class="row"><span>&times; track-record factor (' + ageText(r.age) + ')</span><span>' + fmtFactor(r.tf) + '</span></div>' +
      '<div class="row total"><span>Implied value</span><span>' + fmtFull(r.iv) + '</span></div>' +
      '<p class="why">Multiple: ' + esc(multWhy) + '. An unrecorded listing date counts as 365 days.</p></div>';

    html += '<h3>Farm plan</h3><ol class="steps">';
    r.steps.forEach(function (s) { html += '<li>' + esc(s) + '</li>'; });
    html += '</ol>';
    $('detail').innerHTML = html;
  }

  // ------------------------------------------------------------ live strip

  $('live-rows').innerHTML = live.map(function (l) {
    return '<tr><td>' + esc(l.n) + '</td><td>' + esc(l.c || '—') + '</td>' +
      '<td class="num">' + fmtUsd(l.tvl) + '</td><td class="num">' + fmtUsd(l.mcap) + '</td>' +
      '<td class="num' + (l.g != null && l.g < 0 ? ' neg' : '') + '">' + fmtPct(l.g) + '</td></tr>';
  }).join('');

  // ------------------------------------------------------------ wiring

  ['f-q', 'f-tvl'].forEach(function (id) { $(id).addEventListener('input', renderBoard); });
  ['f-cat', 'f-chain', 'f-wl'].forEach(function (id) { $(id).addEventListener('change', renderBoard); });
  markHeads();
  renderBoard();
  renderDetail();
})();
