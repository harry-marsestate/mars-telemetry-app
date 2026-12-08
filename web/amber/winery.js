// Port of the mockup's winery.js (Cellar / Harvest / Environment): same
// markup and classes. Data: the real `vessels` rows (classic's fetchVessels),
// the real harvest receipts (classic's harvest_receipts_current query) and,
// for Environment, a "coming soon" state (no cellar sensors yet).
// winery-data.js and environment-charts.js are not used. Operators and customers
// see the same page (customers' rows are scoped by RLS).
import { model } from './capture.js';
import { vesselFacts, registerSummary } from './vessels.js';
import { esc } from './util.js';
import { productionNoteHtml } from './production-notes.js';

const tabs = [['cellar', 'Cellar'], ['harvest', 'Harvest'], ['environment', 'Environment']];
const ui = { tab: 'cellar', filter: 'filled', type: 'all', query: '', view: 'grid', harvestVintage: null };
let vessels = [];
const receipts = new Map();
const num = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const typeLabel = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1).replace('_', ' ') : '—');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const pacific = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Los_Angeles', day: '2-digit', month: 'short', year: 'numeric' }).format(d).toUpperCase();
const syncDate = (resource) => { const at = innovintSyncStatus.get(resource) || innovintSyncStatus.get('vessels'); return at ? pacific(at) : 'NOT YET SYNCED'; };
const harvestYears = () => [...VINTAGES].reverse();
const defaultHarvest = () => Math.max(...[...REAL_FRUIT_VINTAGES].filter((v) => v <= CURRENT));
const note = (id, c) => { const s = SECTIONS.find((x) => x.id === id); return s ? (typeof s.note === 'function' ? s.note(c) : s.note) : ''; };

// Real vessel rows in the mockup's shape (status rules: vessels.js, as classic).
const adapt = (v) => { const x = vesselFacts(v); return { raw: v, code: v.code || '—', type: typeLabel(v.vessel_type), status: x.filled ? 'Filled' : 'Empty', contentsGal: x.filled && v.volume_gal != null ? Number(v.volume_gal) : 0, capacityGal: v.capacity_gal != null ? Number(v.capacity_gal) : null, capacityFlagged: x.capFlag, identified: x.identified, unresolved: x.unresolved, overCap: x.overCap, lotCode: v.current_lot_code, lotLabel: v.current_lot_name, review: x.review.length > 0, archived: !!v.archived }; };

// Every role sees exactly the same Winery (owner decision, 2026-11-22): Cellar, Harvest and
// Environment with the same content and layout. Customers read the same tables under RLS
// (migration 20261127120000_winery_customer_read.sql): vessels and harvest receipts of their
// accessible blocks plus the ones with no block. Everything here is read-only; the page has
// no write, edit or delete control for any role.
export function wineryMarkup() {
  return `<section class="winery-page"><div class="winery-heading"><div><h1>Winery</h1></div><div class="winery-snapshot"><b>SNAPSHOT / ${syncDate('vessels')}</b>Inventory & receipts: ${esc(note('ferm', ctxFor('winery')))}</div></div><nav class="winery-nav" role="tablist" aria-label="Winery views">${tabs.map(([id, label], i) => `<button id="winery-tab-${id}" role="tab" aria-selected="${ui.tab === id}" aria-controls="winery-content" tabindex="${ui.tab === id ? 0 : -1}" data-winery-tab="${id}"><span>0${i + 1}</span>${label}</button>`).join('')}</nav><div id="winery-content" role="tabpanel" aria-labelledby="winery-tab-${ui.tab}">${content()}</div><dialog class="vessel-dialog" id="vessel-dialog" aria-labelledby="vessel-title"></dialog></section>`;
}
function content() { return ui.tab === 'cellar' ? cellar() : ui.tab === 'harvest' ? harvest() : environment(); }

function cellar() {
  if (!vessels.length) return '<p class="vessel-empty-state">Loading vessel inventory…</p>';
  const s = registerSummary(vessels.map((v) => v.raw));
  const types = Object.entries(s.types).sort((a, b) => b[1] - a[1]).map(([t, n]) => plural(n, typeLabel(t).toLowerCase())).join(' · ');
  const reasons = [s.capFlags && plural(s.capFlags, 'capacity flag'), s.overCap && (s.overCap === 1 ? '1 volume mismatch' : `${s.overCap} volume mismatches`), s.unresolved && plural(s.unresolved, 'unresolved lot')].filter(Boolean).join(' · ');
  const totals = [[s.active, 'ACTIVE VESSELS', types, 'all'], [s.filled, 'FILLED', plural(s.empty, 'empty vessel'), 'filled'], [s.identified, 'LOT IDENTIFIED', `${s.identified} of ${s.filled} filled vessels`, 'identified'], [s.review, 'TO REVIEW', reasons || 'nothing flagged', 'review']];
  const typeOpts = ['all', ...[...new Set(active().map((v) => v.type))].sort()];
  return `<div class="cellar-totals">${totals.map(([n, l, sub, filter]) => `<button type="button" class="cellar-total ${filter === 'review' ? 'attention' : ''}" data-inventory-filter="${filter}" aria-label="Show ${l.toLowerCase()}"><span>${l}</span><strong>${n}</strong><p>${esc(sub)}</p></button>`).join('')}</div><section class="winery-workspace" aria-label="Vessel inventory"><div class="winery-toolbar"><h2>VESSEL REGISTER</h2><label class="sr-only" for="winery-search">Search vessel or lot</label><input class="winery-search" id="winery-search" type="search" placeholder="Search vessel or lot…" value="${esc(ui.query)}" autocomplete="off"><label class="sr-only" for="winery-filter">Vessel status</label><select id="winery-filter">${[['all', 'All vessels'], ['filled', 'Filled vessels'], ['empty', 'Empty vessels'], ['identified', 'Lot identified'], ['unidentified', 'Lot unidentified'], ['review', 'Needs review']].map(([v, l]) => `<option value="${v}" ${ui.filter === v ? 'selected' : ''}>${l}</option>`).join('')}</select><label class="sr-only" for="winery-type">Vessel type</label><select id="winery-type">${typeOpts.map((v) => `<option value="${esc(v)}" ${ui.type === v ? 'selected' : ''}>${v === 'all' ? 'All types' : esc(v) + 's'}</option>`).join('')}</select><div class="winery-view-switch" aria-label="Inventory display"><button data-vessel-view="grid" aria-pressed="${ui.view === 'grid'}">GRID</button><button data-vessel-view="list" aria-pressed="${ui.view === 'list'}">LIST</button></div></div><div id="winery-results">${results()}</div></section><p class="winery-footnote">${esc(note('ferm', ctxFor('winery')))} · Unverified capacities excluded from fill levels.</p>`;
}
const active = () => vessels.filter((v) => !v.archived); // classic's default: active vessels
function filtered() {
  const q = ui.query.trim().toLowerCase();
  return active().filter((v) => (ui.type === 'all' || v.type === ui.type) && (ui.filter === 'all' || (ui.filter === 'filled' && v.status === 'Filled') || (ui.filter === 'empty' && v.status === 'Empty') || (ui.filter === 'identified' && v.identified) || (ui.filter === 'unidentified' && v.unresolved) || (ui.filter === 'review' && v.review)) && (!q || [v.code, v.lotCode, v.lotLabel, v.type].some((x) => String(x ?? '').toLowerCase().includes(q))));
}
function results() {
  const rows = filtered();
  return `<div class="vessel-legend"><span><i></i>Filled</span><span class="empty"><i></i>Empty</span><span class="flagged"><i></i>Review</span><span role="status">${rows.length} OF ${active().length} VESSELS</span></div>${rows.length ? (ui.view === 'grid' ? `<div class="vessel-grid">${rows.map((v) => { const i = vessels.indexOf(v), flag = v.review; return `<button class="vessel-cell ${v.status === 'Empty' ? 'empty' : ''} ${flag ? 'flagged' : ''}" data-vessel="${i}" aria-label="View ${esc(v.code)}, ${v.status}${flag ? ', needs review' : ''}"><strong>${esc(v.code)}</strong><small>${esc(v.type)} / ${flag ? 'REVIEW' : v.status.toUpperCase()}</small><span class="vessel-volume">${num(v.contentsGal)} <small>gal</small></span>${!flag && v.capacityGal ? `<span class="vessel-fill" aria-hidden="true"><i style="width:${Math.min(100, (v.contentsGal / v.capacityGal) * 100)}%"></i></span>` : ''}</button>`; }).join('')}</div>` : `<div class="winery-table-wrap"><table class="winery-table"><thead><tr><th>VESSEL</th><th>TYPE</th><th>CONTENTS / GAL</th><th>CAPACITY / GAL</th><th>LOT</th><th>STATUS</th></tr></thead><tbody>${rows.map((v) => `<tr><td><button data-vessel="${vessels.indexOf(v)}">${esc(v.code)} ↗</button></td><td>${esc(v.type)}</td><td>${num(v.contentsGal)}</td><td>${v.capacityGal != null ? num(v.capacityGal) : '—'}${v.capacityFlagged ? ' *' : ''}</td><td>${esc(v.lotCode || '—')}</td><td><span class="winery-status ${v.review ? 'flag' : ''}">${v.review ? 'REVIEW' : v.status.toUpperCase()}</span></td></tr>`).join('')}</tbody></table></div>`) : '<p class="vessel-empty-state">No vessels match these filters.</p>'}`;
}
function detail(v) {
  const fields = [['Vessel type', v.type], ['Status', v.status], ['Contents', num(v.contentsGal) + ' gal'], ['Capacity', v.capacityGal != null ? num(v.capacityGal) + ' gal' : '—'], ['Lot code', v.lotCode || '—'], ['Lot', v.status === 'Empty' ? 'No contents' : v.unresolved ? 'Unidentified lot' : v.lotLabel || '—']];
  return `<header><div><span class="eyebrow">VESSEL / ${esc(v.type.toUpperCase())}</span><h2 id="vessel-title">${esc(v.code)}</h2></div><button data-close-vessel aria-label="Close vessel details">✕</button></header><dl>${fields.map(([k, val]) => `<div><dt>${k}</dt><dd>${esc(val)}</dd></div>`).join('')}</dl>${v.capacityFlagged ? `<p class="vessel-warning">Source capacity of ${v.capacityGal != null ? num(v.capacityGal) : '—'} gal looks like an unset placeholder, not a real vessel size; fill level unavailable.</p>` : ''}${v.overCap ? `<p class="vessel-warning">Contents (${num(v.raw.volume_gal)} gal) exceed capacity (${num(v.capacityGal)} gal). Verify source values.</p>` : ''}${v.unresolved ? '<p class="vessel-warning">The lot reference does not resolve in the source system.</p>' : ''}<span class="micro">CAPTURED INVENTORY / ${syncDate('vessels')}</span>`;
}

/* ---- Harvest: real receipts (classic's query and block rule) --------------- */
async function loadReceipts(v) {
  if (receipts.has(v)) return receipts.get(v);
  let rows = null;
  if (REAL_FRUIT_VINTAGES.has(v)) {
    const { data, error } = await sb.from('harvest_receipts_current').select('block_id,lot_code,lot_name,varietal_name,weight_tons,receipt_date,source_system').eq('vintage', v).order('receipt_date', { ascending: true });
    if (error) { console.warn('harvest receipts', error); return 'error'; }
    rows = (data || []).filter((r) => r.block_id && ALL_IDS.includes(r.block_id));
  }
  receipts.set(v, rows);
  return rows;
}
// The harvest vintage picker: Mars Telemetry's own vintage control (vintages.js selector(): the
// same details/summary/fieldset markup and archive.css classes), one vintage at a time, so radios.
// Keyboard: Enter/Space on the summary opens it; arrows move the choice (and show that vintage at
// once, as the vineyard picker does); Enter or Escape closes it and returns focus to the summary;
// Tab leaves it and closes it. Never the operating system's own dropdown list.
const noRecords = (y) => (REAL_FRUIT_VINTAGES.has(y) ? '' : ' · No records');
function harvestPicker(year) {
  return `<div class="vintage-control harvest-vintage-control"><span class="eyebrow" id="harvest-vintage-label">VINTAGE</span><details id="harvest-vintage-picker"><summary aria-labelledby="harvest-vintage-label harvest-vintage-selection"><span id="harvest-vintage-selection">${year}${noRecords(year)}</span><span aria-hidden="true">▾</span></summary><fieldset><legend>Select a harvest vintage</legend>${harvestYears().map((y) => `<label><input type="radio" name="harvest-vintage" value="${y}" aria-label="Harvest vintage ${y}${REAL_FRUIT_VINTAGES.has(y) ? '' : ', no records'}" ${y === year ? 'checked' : ''}><span><b>${y}</b>${REAL_FRUIT_VINTAGES.has(y) ? '' : '<small>No records</small>'}</span></label>`).join('')}</fieldset></details></div>`;
}
// Where the receipts shown came from: InnoVint for most, a crush invoice for 2022's Cabernet
// (migration 20261201120000). One source: the section's own note, as before.
const SOURCE_LABEL = { innovint: 'InnoVint grower receipts', joseph_cellars_invoice: 'Joseph Cellars crush invoice' };
function sourceNote(h, year) {
  const src = [...new Set(h.map((r) => r.source_system || 'innovint'))];
  return src.length === 1 && src[0] === 'innovint' ? note('harvest', { primary: year }) : src.map((x) => SOURCE_LABEL[x] || x).join(' and ');
}
function harvest() {
  const year = ui.harvestVintage ?? defaultHarvest(), h = receipts.get(year);
  const header = `<div class="winery-section-header harvest-header"><h2>Harvest / ${year}</h2>${harvestPicker(year)}</div>`;
  if (h === undefined) { loadReceipts(year).then(() => repaint()); return `${header}<p class="vessel-empty-state">Loading receipts…</p>`; }
  if (h === 'error') { receipts.delete(year); return `${header}<section class="harvest-empty" role="status"><span class="eyebrow">${year} HARVEST</span><h3>Fruit intake records are temporarily unavailable.</h3></section>`; }
  if (!h || !h.length) return `${header}<section class="harvest-empty" role="status"><span class="eyebrow">${year} HARVEST</span><h3>${esc(note('harvest', { primary: year }))}</h3>${productionNoteHtml([year], 'amb-harvest-gap')}<p>Available receipts: ${[...REAL_FRUIT_VINTAGES].sort().join(', ')}.</p></section>`;
  const total = h.reduce((s, r) => s + (+r.weight_tons || 0), 0);
  // A vintage with receipts (e.g. another varietal) still says which wine was not made.
  return `${header}${productionNoteHtml([year], 'amb-harvest-gap amb-harvest-gap-top')}<div class="harvest-summary"><div><span class="eyebrow">FRUIT RECEIVED</span><strong>${fmt(total, 3)}<small>TONS</small></strong><p>${[...new Set(h.map((r) => r.varietal_name || '—'))].map(esc).join(' · ')} · ${year}</p></div><div><span class="eyebrow">INTAKE BREAKDOWN</span><div class="harvest-composition" aria-hidden="true">${h.map((r, i) => `<span style="flex:${+r.weight_tons || 0};opacity:${Math.min(1, 0.45 + i * 0.25)}"></span>`).join('')}</div><ul>${h.map((r) => `<li><span>${esc(dstr(new Date(r.receipt_date)))} / ${esc(B(r.block_id).label)}</span><b>${fmt(r.weight_tons, 3)} t</b></li>`).join('')}</ul></div></div><section class="winery-workspace"><div class="winery-toolbar"><h2>RECEIPT REGISTER</h2><span class="micro">SOURCE SYNC / ${syncDate('harvest_receipts')}</span></div><div class="winery-table-wrap"><table class="winery-table"><thead><tr><th>RECEIVED</th><th>INTAKE LOT</th><th>BLOCK</th><th>VARIETY</th><th>TONS</th></tr></thead><tbody>${h.map((r) => `<tr><td>${esc(dstr(new Date(r.receipt_date)))}</td><td>${esc(r.lot_code || r.lot_name || '—')}</td><td>${esc(B(r.block_id).label)}</td><td>${esc(r.varietal_name || '—')}</td><td>${fmt(r.weight_tons, 3)}</td></tr>`).join('')}</tbody></table></div></section><p class="winery-footnote">${esc(sourceNote(h, year))} · Receipt lots are not linked to cellar vessels.</p>`;
}

/* ---- Environment: cellar conditions, coming soon ------------------------------ */
// No cellar sensors yet: a calm "coming soon" state, same for every role. No numbers, no vendor.
function environment() {
  return `<div class="winery-section-header"><h2>Cellar conditions</h2></div><section class="environment-instrument amb-coming" role="status"><span class="eyebrow">COMING SOON</span><p>Cellar temperature and humidity monitoring are coming soon.</p></section>`;
}

/* ---- binding (the mockup's handlers) ------------------------------------------ */
let root = null;
function repaint() { if (!root?.isConnected) return; const was = pickerState(); const panel = root.querySelector('#winery-content'); panel.innerHTML = content(); panel.setAttribute('aria-labelledby', 'winery-tab-' + ui.tab); root.querySelectorAll('[data-winery-tab]').forEach((b) => { b.setAttribute('aria-selected', String(b.dataset.wineryTab === ui.tab)); b.tabIndex = b.dataset.wineryTab === ui.tab ? 0 : -1; });  restorePicker(was); }
// A rebuild (vintage change, receipts arriving) keeps the picker as the user left it.
function pickerState() {
  const p = root.querySelector('#harvest-vintage-picker'); if (!p) return null;
  const a = document.activeElement;
  return { open: p.open, focus: p.contains(a) ? (a.matches('summary') ? 'summary' : 'radio') : null };
}
function restorePicker(was) {
  const p = root.querySelector('#harvest-vintage-picker'); if (!p || !was) return;
  if (was.open) p.open = true;
  if (was.focus === 'summary') p.querySelector('summary').focus();
  else if (was.focus === 'radio') (p.querySelector('input:checked') || p.querySelector('input'))?.focus();
}
function closePicker(p, focus = true) { p.open = false; if (focus) p.querySelector('summary').focus(); }
let outside = null, pressing = false;
document.addEventListener('pointerdown', (e) => { pressing = !!e.target.closest?.('#harvest-vintage-picker'); }, true);
document.addEventListener('pointerup', () => setTimeout(() => { pressing = false; }, 0), true);
export function bindWinery() {
  root = document.querySelector('.winery-page'); if (!root) return;
  const onTabKey = (e) => { if (e.target.matches('[data-winery-tab]') && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) { e.preventDefault(); const i = tabs.findIndex(([id]) => id === ui.tab); ui.tab = tabs[e.key === 'Home' ? 0 : e.key === 'End' ? 2 : (i + (e.key === 'ArrowRight' ? 1 : 2)) % 3][0]; repaint(); root.querySelector('#winery-tab-' + ui.tab).focus(); } };
  // The mockup's order: by vessel type, then code.
  if (!vessels.length) fetchVessels().then((rows) => { vessels = rows.map(adapt).sort((a, b) => a.type.localeCompare(b.type) || a.code.localeCompare(b.code, 'en', { numeric: true })); repaint(); }).catch((e) => console.warn('vessels', e));
  const updateResults = () => { const r = root.querySelector('#winery-results'); if (r) r.innerHTML = results(); };
  root.onclick = (e) => {
    const tab = e.target.closest('[data-winery-tab]'); if (tab) { ui.tab = tab.dataset.wineryTab; repaint(); return; }
    const filter = e.target.closest('[data-inventory-filter]'); if (filter) { ui.filter = filter.dataset.inventoryFilter; ui.query = ''; ui.type = 'all'; repaint(); root.querySelector('#winery-filter')?.focus(); return; }
    const view = e.target.closest('[data-vessel-view]'); if (view) { ui.view = view.dataset.vesselView; root.querySelectorAll('[data-vessel-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.vesselView === ui.view))); updateResults(); return; }
    const vessel = e.target.closest('[data-vessel]'); if (vessel) { const dialog = root.querySelector('#vessel-dialog'); dialog.innerHTML = detail(vessels[Number(vessel.dataset.vessel)]); dialog.showModal(); return; }
    if (e.target.closest('[data-close-vessel]')) root.querySelector('#vessel-dialog').close();
  };
  root.oninput = (e) => { if (e.target.id === 'winery-search') { ui.query = e.target.value; updateResults(); } };
  root.onchange = (e) => {
    // A tap or click chooses and closes, as a dropdown does; arrow keys keep the list open.
    if (e.target.name === 'harvest-vintage') { const tap = pressing; ui.harvestVintage = Number(e.target.value); repaint(); const p = tap && root.querySelector('#harvest-vintage-picker'); if (p) closePicker(p); return; }
    if (e.target.id === 'winery-filter') { ui.filter = e.target.value; updateResults(); }
    if (e.target.id === 'winery-type') { ui.type = e.target.value; updateResults(); }
  };
  root.onkeydown = (e) => {
    const p = e.target.closest?.('#harvest-vintage-picker');
    if (p) {
      if (e.key === 'Escape' && p.open) { e.preventDefault(); e.stopPropagation(); closePicker(p); return; }
      if (e.key === 'Enter' && e.target.matches('input[type="radio"]')) { e.preventDefault(); closePicker(p); return; }
      // From the summary, opening (Enter, Space, arrows) puts focus on the chosen vintage in the list.
      if (e.target.matches('summary') && (['ArrowDown', 'ArrowUp'].includes(e.key) || (!p.open && ['Enter', ' '].includes(e.key)))) { e.preventDefault(); p.open = true; (p.querySelector('input:checked') || p.querySelector('input'))?.focus(); return; }
      return;
    }
    onTabKey(e);
  };
  // Tab (or a click) out of the open picker closes it, as a dropdown does.
  // (A pointer press inside the list blurs to the page's <main>; that is not leaving it.)
  root.addEventListener('focusout', (e) => { const p = e.target.closest?.('#harvest-vintage-picker'); if (!p?.open || pressing || p.contains(e.relatedTarget)) return; p.open = false; });
  if (outside) document.removeEventListener('click', outside);
  outside = (e) => { const p = root?.querySelector('#harvest-vintage-picker'); if (p?.open && !p.contains(e.target)) p.open = false; };
  document.addEventListener('click', outside);
}
// Values-diff hook: what the register and harvest show, as numbers.
export async function wineryValues(vintage) {
  const rows = vessels.length ? vessels.map((v) => v.raw) : await fetchVessels();
  const r = await loadReceipts(vintage);
  return { summary: registerSummary(rows), harvest: Array.isArray(r) ? { receipts: r.length, tons: +r.reduce((s, x) => s + (+x.weight_tons || 0), 0).toFixed(3) } : r };
}
export const setHarvestVintage = (v) => { ui.harvestVintage = v; ui.tab = 'harvest'; repaint(); };
