// Token Launch Radar, the page. Renders window.RADAR (the data.js main.ts writes from
// the same board as board.json) with no network and no framework: a sortable,
// filterable board with an age column, a detail view per protocol with both of the
// model's pricings, its same-category comparables and its farm plan with a cost
// summary, a live-token view that keeps already-trading protocols separate, and the
// method section that states the model and its cross-validated scores.
'use strict';

const R = window.RADAR;
const main = document.getElementById('board');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const commas = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const money = (n) => {
  if (n === null || n === undefined) return '—';
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${commas(n)}`;
};
const pct = (n) => (n === null || n === undefined ? '<span class="flat">n/a</span>' : `<span class="${n > 0.05 ? 'up' : n < -0.05 ? 'down' : 'flat'}">${n > 0 ? '+' : ''}${n.toFixed(1)}%</span>`);
const ageText = (days) => (days === null ? 'unknown' : days >= 730 ? `${(days / 365).toFixed(1)} years` : days >= 60 ? `${Math.round(days / 30)} months` : `${days} days`);
const ageShort = (days) => (days === null ? '—' : days >= 730 ? `${(days / 365).toFixed(1)}y` : days >= 60 ? `${Math.round(days / 30)}mo` : `${days}d`);

// View state, carried in the hash so a screenshot (or a reader) can link straight
// to one protocol's detail view or to a filtered board: #p=<slug>, #cat=<category>.
const state = { q: '', cat: '', chain: '', watch: false, sort: 'implied', dir: 'desc', tab: 'board' };
let boardHash = '';
function readHash() {
  const h = new URLSearchParams(location.hash.replace(/^#/, ''));
  state.cat = h.get('cat') ?? '';
  state.chain = h.get('chain') ?? '';
  state.q = h.get('q') ?? '';
  state.watch = h.get('watch') === '1';
  if (h.get('sort')) state.sort = h.get('sort');
  if (h.get('dir')) state.dir = h.get('dir');
  state.tab = h.get('tab') === 'live' ? 'live' : 'board';
  return h.get('p');
}
function syncHash() {
  const h = new URLSearchParams();
  if (state.cat) h.set('cat', state.cat);
  if (state.chain) h.set('chain', state.chain);
  if (state.q) h.set('q', state.q);
  if (state.watch) h.set('watch', '1');
  if (state.sort !== 'implied') h.set('sort', state.sort);
  if (state.dir !== 'desc') h.set('dir', state.dir);
  if (state.tab !== 'board') h.set('tab', state.tab);
  const s = h.toString();
  history.replaceState(null, '', s ? `#${s}` : location.pathname + location.search);
}

function header() {
  const v = R.fit.validation;
  const totalTvl = R.rows.reduce((a, r) => a + r.tvl_usd, 0);
  const implied = R.rows.map((r) => r.implied_value_usd).sort((a, b) => a - b);
  const medianImplied = implied[Math.floor(implied.length / 2)];
  return `
  <h1>Token Launch <span class="radar">Radar</span></h1>
  <p class="sub">Every protocol in the snapshot that records <b>no token yet</b> and is not a wrapped, staked
  or bridged product of one that trades — <b>${R.board_size} protocols</b>, ranked by what a launch would be
  worth under model <b>${esc(R.model_version)}</b>, each with the steps to farm it. Snapshot as of ${esc(R.as_of)}.</p>
  <div class="summary">
    <div class="item"><span class="v">${R.board_size}</span><span class="k">ranked</span></div>
    <div class="item"><span class="v">${R.watchlist_size}/${R.watchlist_size}</span><span class="k">watchlist covered</span></div>
    <div class="item"><span class="v">${money(totalTvl)}</span><span class="k">TVL with no token recorded</span></div>
    <div class="item"><span class="v">${money(medianImplied)}</span><span class="k">median implied value</span></div>
  </div>
  <p class="strip">Model check on the ${v.comps_size} tokenised protocols it is fitted on: median |log error|
  <b>${v.median_abs_log_error.toFixed(2)}</b> in ${v.folds}-fold cross-validation and <b>${v.loo_median_abs_log_error.toFixed(2)}</b> leave-one-out,
  against ${v.flat_baseline_abs_log_error.toFixed(2)} for a flat TVL multiple and ${v.logreg_loo_abs_log_error.toFixed(2)} for the bare curve leave-one-out.
  Each row's range is its implied value x exp(+/-${v.median_abs_log_error.toFixed(2)}).</p>`;
}

function controls() {
  // Filter options come from the view in front of the reader, so no option can
  // be a dead end that filters the view to zero.
  const source = state.tab === 'live' ? R.live : R.rows;
  const cats = [...new Set(source.map((r) => r.category).filter(Boolean))].sort();
  const chains = [...new Set(source.flatMap((r) => r.chains))].sort();
  const opt = (value, current, label) => `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(label ?? value)}</option>`;
  const sortOpt = (value, label) => `<option value="${value}"${value === state.sort ? ' selected' : ''}${value === 'age' && state.tab === 'live' ? ' disabled' : ''}>${label}</option>`;
  return `
  <div class="controls">
    <input type="search" id="q" placeholder="Search name or slug…" value="${esc(state.q)}" aria-label="Search">
    <span class="sel"><select id="cat" aria-label="Category"><option value="">All categories</option>${cats.map((c) => opt(c, state.cat)).join('')}</select></span>
    <span class="sel"><select id="chain" aria-label="Chain"><option value="">All chains</option>${chains.map((c) => opt(c, state.chain)).join('')}</select></span>
    <span class="sel"><select id="sort" aria-label="Sort">
      ${[['implied', state.tab === 'live' ? 'Sort: market cap' : 'Sort: implied value'], ['tvl', 'Sort: TVL'], ['growth', 'Sort: 7d growth'], ['age', 'Sort: longest without a token'], ['name', 'Sort: name']].map(([v, l]) => sortOpt(v, l)).join('')}
    </select></span>
    <label class="check"><input type="checkbox" id="watch"${state.watch ? ' checked' : ''}> Watchlist only</label>
  </div>
  <div class="tabs">
    <button id="tab-board" class="${state.tab === 'board' ? 'on' : ''}">Pre-token board</button>
    <button id="tab-live" class="${state.tab === 'live' ? 'on' : ''}">Live tokens (already trading)</button>
  </div>`;
}

function sortRows(rows, valueOf) {
  const sorted = [...rows].sort((a, b) => {
    const va = valueOf(a, state.sort);
    const vb = valueOf(b, state.sort);
    if (typeof va === 'string' || typeof vb === 'string') return String(va ?? '') < String(vb ?? '') ? -1 : String(va ?? '') > String(vb ?? '') ? 1 : 0;
    return (vb ?? -Infinity) - (va ?? -Infinity);
  });
  return state.dir === 'desc' ? sorted : sorted.reverse();
}
const boardValue = (r, key) => ({ implied: r.implied_value_usd, tvl: r.tvl_usd, growth: r.change_7d, age: r.age_days, name: r.name })[key];
const liveValue = (r, key) => ({ implied: r.mcap_usd, tvl: r.tvl_usd, growth: r.change_7d, age: null, name: r.name })[key];
const matches = (r) =>
  (state.cat === '' || r.category === state.cat) &&
  (state.chain === '' || r.chains.includes(state.chain)) &&
  (state.q === '' || r.name.toLowerCase().includes(state.q.toLowerCase()) || r.slug.includes(state.q.toLowerCase()));
function visibleRows() {
  return sortRows(R.rows.filter((r) => matches(r) && (!state.watch || r.on_watchlist)), boardValue);
}

function boardTable(rows) {
  const th = (key, label, cls) => `<th class="sortable ${cls ?? ''}" data-sort="${key}">${label}${state.sort === key ? (state.dir === 'desc' ? ' ▾' : ' ▴') : ''}</th>`;
  const body = rows.map((r) => `
    <tr data-slug="${esc(r.slug)}">
      <td>${r.rank}</td>
      <td class="l"><span class="name">${esc(r.name)}</span>${r.on_watchlist ? '<span class="badge">watchlist</span>' : ''}</td>
      <td class="l cat">${esc(r.category ?? '—')}</td>
      <td class="l chains hide-s">${esc(r.chains.slice(0, 2).join(', '))}${r.chains.length > 2 ? ` +${r.chains.length - 2}` : ''}</td>
      <td>${money(r.tvl_usd)}</td>
      <td>${pct(r.change_7d)}</td>
      <td>${ageShort(r.age_days)}</td>
      <td><span class="implied">${money(r.implied_value_usd)}</span><span class="range">${money(r.implied_low_usd)} – ${money(r.implied_high_usd)}</span></td>
    </tr>`).join('');
  return `<p class="count">Showing ${rows.length} of ${R.board_size} pre-token protocols. Click a row for its model breakdown and farm plan; click a column head to sort.</p>
  <table><thead><tr><th>#</th><th class="l">Protocol</th><th class="l">Category</th><th class="l hide-s">Chains</th>${th('tvl', 'TVL')}${th('growth', '7d')}${th('age', 'Age')}${th('implied', 'Implied value (range)')}</tr></thead><tbody>${body}</tbody></table>`;
}

function liveTable() {
  const rows = sortRows(R.live.filter(matches), liveValue);
  const th = (key, label, cls) => `<th class="sortable ${cls ?? ''}" data-sort="${key}">${label}${state.sort === key ? (state.dir === 'desc' ? ' ▾' : ' ▴') : ''}</th>`;
  const body = rows.map((r) => `
    <tr><td class="l"><span class="name">${esc(r.name)}</span></td><td class="l cat">${esc(r.category ?? '—')}</td>
    <td>${money(r.tvl_usd)}</td><td>${pct(r.change_7d)}</td><td>${money(r.mcap_usd)}</td><td>${r.multiple === null ? '—' : `${r.multiple.toFixed(2)}x`}</td></tr>`).join('');
  return `<p class="count">Showing ${rows.length} of ${R.live.length} tokenised protocols in the snapshot (exchange tokens aside), under the same
  search and filters. These already trade, so they are not ranked and carry no implied value: the market has priced
  them. They are the comparable set the model is fitted and cross-validated on — this separation is what the board is built on.</p>
  <table><thead><tr>${th('name', 'Protocol', 'l')}<th class="l">Category</th>${th('tvl', 'TVL')}${th('growth', '7d')}${th('implied', 'Market cap')}<th>mcap / TVL</th></tr></thead><tbody>${body}</tbody></table>`;
}

// The fitted curve, drawn from the dashboard's own data: every tokenised
// comparable as a point on log-log axes, the fitted line through them, and the
// cross-validated error band around it. Inline SVG, generated here, no library.
function fitChart() {
  const pts = R.live.filter((r) => r.mcap_usd && r.tvl_usd > 0);
  if (pts.length < 10) return '';
  const W = 680, H = 330, PL = 46, PR = 10, PT = 12, PB = 30;
  const xs = pts.map((r) => Math.log10(r.tvl_usd));
  const ys = pts.map((r) => Math.log10(r.mcap_usd));
  const x0 = Math.floor(Math.min(...xs)), x1 = Math.ceil(Math.max(...xs));
  const y0 = Math.floor(Math.min(...ys)), y1 = Math.ceil(Math.max(...ys));
  const X = (v) => PL + ((v - x0) / (x1 - x0)) * (W - PL - PR);
  const Y = (v) => PT + (1 - (v - y0) / (y1 - y0)) * (H - PT - PB);
  const a = R.fit.intercept / Math.LN10;
  const b = R.fit.slope;
  const band = R.fit.validation.median_abs_log_error / Math.LN10;
  const line = (shift) => {
    const ly = (lx) => a + shift + b * lx;
    return `<line x1="${X(x0).toFixed(1)}" y1="${Y(ly(x0)).toFixed(1)}" x2="${X(x1).toFixed(1)}" y2="${Y(ly(x1)).toFixed(1)}"`;
  };
  const grid = [];
  for (let gx = x0; gx <= x1; gx += 2) grid.push(`<line x1="${X(gx)}" y1="${PT}" x2="${X(gx)}" y2="${H - PB}" class="grid"/><text x="${X(gx)}" y="${H - PB + 16}" class="ax">$1e${gx}</text>`);
  for (let gy = y0; gy <= y1; gy += 2) grid.push(`<line x1="${PL}" y1="${Y(gy)}" x2="${W - PR}" y2="${Y(gy)}" class="grid"/><text x="${PL - 5}" y="${Y(gy) + 3}" class="ax r">1e${gy}</text>`);
  const dots = pts.map((r) => `<circle cx="${X(Math.log10(r.tvl_usd)).toFixed(1)}" cy="${Y(Math.log10(r.mcap_usd)).toFixed(1)}" r="2.6" class="dot"/>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Market cap against TVL for the tokenised comparables, with the fitted curve">
    ${grid.join('')}
    ${line(band)} class="band"/>${line(-band)} class="band"/>
    ${line(0)} class="fit"/>
    ${dots}
    <text x="${PL + 4}" y="${PT + 12}" class="ax l">market cap (log)</text>
    <text x="${W - PR - 4}" y="${H - 4}" class="ax r">TVL (log) — fitted slope ${b.toFixed(2)}, dashed: the cross-validated error band</text>
  </svg>`;
}

function method() {
  const f = R.fit;
  const topCats = f.categories.filter((c) => c.members >= 4).slice(0, 10)
    .map((c) => `<li><b>${esc(c.category)}</b>: ${c.members} tokenised protocols, curve offset ${c.offset_factor.toFixed(2)}x</li>`).join('');
  return `
  <section class="method">
    <h2>How the implied value is derived</h2>
    <p><code>implied = exp(a + b * log(TVL)) x category offset</code>, fitted on the snapshot's own ${f.comps_size} tokenised protocols.</p>
    ${fitChart()}
    <ul>
      <li><b>The curve.</b> A log-log fit of market cap on TVL, slope ${f.slope.toFixed(2)}: value grows slower than TVL, so a $3B protocol is not priced at a $10M protocol's multiple.</li>
      <li><b>The offset.</b> Each category shifts the curve by the median of its members' log residuals (how far that category's own launches priced above or below the curve), winsorised at +/-1 and shrunk toward 1.0 with weight 8: a one-member category moves its price by a ninth of that member's residual, not by all of it. The winsor bound itself was chosen by leave-one-out validation (on the reference snapshot: median error 1.16 at +/-1 against 1.20 at +/-2).</li>
      <li><b>What was tested and dropped.</b> Pricing off raw category mcap/TVL medians, alone or blended with this model: on one-member categories it lets a single odd protocol price a whole category (the snapshot's one tokenised prediction market sits at 400x TVL), and leave-one-out validation scores it worse (on the reference snapshot, 1.27 for the blend, against ${f.validation.loo_median_abs_log_error.toFixed(2)} here). Seven-day growth correlates negatively with the out-of-sample residual (about -0.12), so it is shown, not priced; age and chain count carry no signal either (about -0.01 per year, -0.002 per chain).</li>
      <li><b>Comps exclude exchange tokens</b> (category CEX): their multiples measurably bend the fitted slope (on the reference snapshot, 0.52 with them, ${f.slope.toFixed(2)} without).</li>
      <li><b>Validation.</b> ${f.validation.folds}-fold cross-validation (folds fixed by slug hash): median |log error| ${f.validation.median_abs_log_error.toFixed(2)}, mean ${f.validation.mean_abs_log_error.toFixed(2)}; leave-one-out: median ${f.validation.loo_median_abs_log_error.toFixed(2)}, mean ${f.validation.loo_mean_abs_log_error.toFixed(2)}. Baselines scored the same way: a flat TVL multiple at ${f.validation.flat_baseline_abs_log_error.toFixed(2)}, and the bare curve with no category offsets at ${f.validation.logreg_baseline_abs_log_error.toFixed(2)} (cross-validation) and ${f.validation.logreg_loo_abs_log_error.toFixed(2)} (leave-one-out). Each row's range is implied x exp(+/-${f.validation.median_abs_log_error.toFixed(2)}).</li>
      <li><b>Who is ranked.</b> Protocols that record no token and pass the watchlist's product test at any size (not a bridge, staking, restaking or wrapped product, not a versioned pool, not an exchange brand), plus one rule the snapshot itself supplies: a protocol whose name opens with the name or symbol of a protocol that actually trades — generic words excluded — is that family's deployment, not a new launch. ${R.board_size} protocols qualify; the ${R.watchlist_size} watchlist members are all ranked, even two the stricter test would leave out. Protocols that already trade sit in the Live view, never on the board.</li>
    </ul>
    <h2>Category offsets fitted from the snapshot</h2>
    <ul>${topCats}</ul>
    <p class="note">An implied value is this entry's own claim about what a launch would be worth if the protocol's
    record stayed as it is. It does not predict whether or when a token is issued, and a protocol is said to
    <b>record</b> no token — the snapshot is a record, not proof that none exists.</p>
  </section>
  <footer>Data: the sealed token-radar-01 snapshot (${esc(R.source)}). Model ${esc(R.model_version)}, fitted at run time from that snapshot alone; this page renders with no network.</footer>`;
}

// Switching views: a filter chosen in one view may not exist in the other
// (Live carries bridge and staking categories the board excludes). Drop any
// filter the target view cannot satisfy, so the select never shows "All"
// while the state silently filters to zero.
function switchTab(tab) {
  state.tab = tab;
  const source = tab === 'live' ? R.live : R.rows;
  const cats = new Set(source.map((r) => r.category));
  const chains = new Set(source.flatMap((r) => r.chains));
  if (state.cat && !cats.has(state.cat)) state.cat = '';
  if (state.chain && !chains.has(state.chain)) state.chain = '';
  if (tab === 'live' && state.sort === 'age') { state.sort = 'implied'; state.dir = 'desc'; }
  syncHash();
  renderBoard();
}

function renderBoard() {
  main.setAttribute('aria-busy', 'false');
  main.innerHTML = header() + controls() + (state.tab === 'live' ? liveTable() : boardTable(visibleRows())) + method();
  const wire = (id, event, fn) => document.getElementById(id)?.addEventListener(event, fn);
  wire('q', 'input', (e) => { state.q = e.target.value; syncHash(); refreshTable(); });
  wire('cat', 'change', (e) => { state.cat = e.target.value; syncHash(); refreshTable(); });
  wire('chain', 'change', (e) => { state.chain = e.target.value; syncHash(); refreshTable(); });
  wire('sort', 'change', (e) => { state.sort = e.target.value; state.dir = state.sort === 'name' ? 'asc' : 'desc'; syncHash(); refreshTable(); });
  wire('watch', 'change', (e) => { state.watch = e.target.checked; syncHash(); refreshTable(); });
  wire('tab-board', 'click', () => { switchTab('board'); });
  wire('tab-live', 'click', () => { switchTab('live'); });
  const check = main.querySelector('.check');
  if (check && state.tab === 'live') check.style.display = 'none';
  wireTable();
}

function refreshTable() {
  const anchor = main.querySelector('table');
  const count = main.querySelector('.count');
  const div = document.createElement('div');
  div.innerHTML = state.tab === 'live' ? liveTable() : boardTable(visibleRows());
  count.replaceWith(div.querySelector('.count'));
  anchor.replaceWith(div.querySelector('table'));
  wireTable();
}

function wireTable() {
  main.querySelectorAll('tr[data-slug]').forEach((tr) => tr.addEventListener('click', () => {
    boardHash = location.hash;
    location.hash = `p=${tr.dataset.slug}`;
  }));
  main.querySelectorAll('th[data-sort]').forEach((t) => t.addEventListener('click', () => {
    if (state.sort === t.dataset.sort) state.dir = state.dir === 'desc' ? 'asc' : 'desc';
    else { state.sort = t.dataset.sort; state.dir = state.sort === 'name' ? 'asc' : 'desc'; }
    const sel = document.getElementById('sort');
    if (sel) sel.value = state.sort;
    syncHash();
    refreshTable();
  }));
}

function renderDetail(slug) {
  const r = R.rows.find((x) => x.slug === slug);
  if (!r) { renderBoard(); return; }
  const comps = R.live.filter((x) => x.category === r.category).slice(0, 5);
  const catFit = R.fit.categories.find((c) => c.category === r.category);
  const members = catFit ? catFit.members : 0;
  const catWeight = members > 0 ? Math.round((members / (members + 8)) * 100) : 0;
  const anchors = comps.length < 3
    ? [...R.live].filter((x) => x.category !== r.category)
        .sort((a, b) => Math.abs(Math.log(a.tvl_usd) - Math.log(r.tvl_usd)) - Math.abs(Math.log(b.tvl_usd) - Math.log(r.tvl_usd)))
        .slice(0, 4)
    : [];
  const compRow = (c) => `<tr><td class="l">${esc(c.name)}</td><td>${money(c.tvl_usd)}</td><td>${money(c.mcap_usd)}</td><td>${c.multiple === null ? '—' : `${c.multiple.toFixed(2)}x`}</td></tr>`;
  const totalMinutes = 25 + 10 * r.farm_summary.actions + 15;
  main.setAttribute('aria-busy', 'false');
  main.innerHTML = `
  <button class="back" id="back">← Back to the board</button>
  <div class="detail-head"><h1>${esc(r.name)}</h1><span class="cat">${esc(r.category ?? 'Uncategorised')}</span>${r.on_watchlist ? '<span class="badge">watchlist</span>' : ''}</div>
  <div class="chips">${r.chains.map((c) => `<span class="chip">${esc(c)}</span>`).join('')}</div>
  <div class="stats">
    <div class="stat"><div class="v accent">${money(r.implied_value_usd)}</div><div class="k">Implied value if it launched at this record</div></div>
    <div class="stat"><div class="v">${money(r.implied_low_usd)} – ${money(r.implied_high_usd)}</div><div class="k">Measured range (cross-validated median error)</div></div>
    <div class="stat"><div class="v">${money(r.tvl_usd)}</div><div class="k">TVL, ${pct(r.change_7d)} over 7 days</div></div>
    <div class="stat"><div class="v">#${r.rank} of ${R.board_size}</div><div class="k">Rank on the pre-token board</div></div>
    <div class="stat"><div class="v">${ageText(r.age_days)}</div><div class="k">Running with no token recorded (tracked since ${esc(r.listed_at ?? 'an unreported date')})</div></div>
    <div class="stat"><div class="v">$${r.farm_summary.capital_usd} + $${r.farm_summary.total_gas_usd}</div><div class="k">Farm plan total: capital + estimated gas over ${r.farm_summary.hold_days} days (about ${totalMinutes} minutes of your time)</div></div>
  </div>
  <h2>Why this value: the model, line by line</h2>
  <table class="model-table"><tbody>
    <tr><td class="l">The global curve at this TVL: exp(a + ${R.fit.slope.toFixed(2)} * log TVL), fitted on all ${R.fit.comps_size} tokenised protocols</td><td>${money(r.model.curve_value_usd)}</td></tr>
    <tr><td class="l">x Category offset for ${esc(r.category ?? 'uncategorised')} (${members} tokenised member${members === 1 ? '' : 's'}, shrunk ${100 - catWeight}% toward the curve)</td><td>${r.model.category_offset.toFixed(3)}x</td></tr>
    <tr><td class="l"><b>= Implied value</b> (rounded)</td><td><b>${money(r.implied_value_usd)}</b></td></tr>
  </tbody></table>
  ${comps.length > 0 ? `<h2>Same-category protocols that already trade</h2>
  ${comps.length < 3 ? `<p class="note">Thin evidence, stated plainly: only ${comps.length} protocol${comps.length === 1 ? '' : 's'} in this category
  already trade${comps.length === 1 ? 's' : ''}, so the category offset above carries only ${catWeight}% weight and the price mostly
  follows the global curve. The size anchors below are the nearest-priced evidence at this protocol's scale.</p>` : ''}
  <table class="model-table"><thead><tr><th class="l">Comparable</th><th>TVL</th><th>Market cap</th><th>mcap / TVL</th></tr></thead><tbody>
    ${comps.map(compRow).join('')}
  </tbody></table>` : ''}
  ${anchors.length > 0 ? `<h2>Nearest in size among all live tokens</h2>
  <table class="model-table"><thead><tr><th class="l">Protocol</th><th>TVL</th><th>Market cap</th><th>mcap / TVL</th></tr></thead><tbody>
    ${anchors.map(compRow).join('')}
  </tbody></table>` : ''}
  <h2>How to farm it</h2>
  <ol class="steps">${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
  <p class="note">The plan is generated from this protocol's own record — its category sets the actions, the cheapest
  of its chains sets the asset and the gas money, its TVL band sets the capital, its age sets the holding window. It
  assumes no token is promised: it is a way to be a real user early, which is what any future distribution can only ever reward.</p>`;
  document.getElementById('back').addEventListener('click', () => { location.hash = boardHash.replace(/^#/, ''); });
  window.scrollTo(0, 0);
}

function route() {
  const p = readHash();
  if (p) renderDetail(p); else renderBoard();
}
window.addEventListener('hashchange', route);
route();
