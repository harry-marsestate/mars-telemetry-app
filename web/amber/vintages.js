// Port of the mockup's vintages.js (selector, cards, chart, labour): same
// markup, classes, geometry, axes, hover and keyboard behaviour. Its demo
// generator is gone; every number comes from the engine model (capture.js).
import { model } from './capture.js';
import { READINGS, readingById, RANGES, SOIL_UNIT } from './readings.js';
import { depthSeries, loadDepthSeries, BLOCK_STYLE, byDepth, noBlocksInScope, primeScope } from './soil.js';
import { fmtV, swatch, nowSwatch, scaleOf, geometry, plotHtml, bindPlot, latestOf } from './charts.js';
export { swatch, nowSwatch };
import { labourSummary } from './labour.js';
import { BANDS } from './content.js';
import { PERIOD_DAYS, shiftable } from './period.js';
import { esc } from './util.js';
import { cardinal, circularMean, compassSvg, directionText, pairReadings } from './wind.js';
import { summaryKind, summaryLabel, openVintageNote } from './summary.js';
import { VINTAGE_SUMMARY_READINGS, loadVintageSummaries, vintageSummary } from './vintage-summary.js';

// Mockup vintage styles. The current vintage always takes the mockup's
// "current vintage" style; 2022-2025 keep their mockup colours. The mockup
// had no style for a finished 2026 or for extra series, so those reuse its
// ink colour and its other dash patterns (docs: visual-diff list).
const STYLE = { 2022: ['#d87832', ''], 2023: ['#ffe3ad', '8 5'], 2024: ['#cba46e', '2 5'], 2025: ['#ffcc50', '12 4 2 4'], 2026: ['#f0d5a9', '1 4'] };
const CURRENT_STYLE = ['#ffad66', ''];
const EXTRA = [['#ffe3ad', '8 5'], ['#cba46e', '2 5'], ['#ffcc50', '12 4 2 4'], ['#d87832', ''], ['#f0d5a9', '1 4']];
export const styleOf = (year) => (Number(year) === CURRENT ? CURRENT_STYLE : STYLE[year] || EXTRA[(Number(year) - 2027) % EXTRA.length] || CURRENT_STYLE);

const years = () => [...state.vineyard.vintages].sort((a, b) => a - b);
export const yearLabel = () => years().join(' + ');
export function climateMode() { const y = years(); return y.length > 1 ? 'COMPARING VINTAGES' : y[0] !== CURRENT ? 'HISTORICAL' : 'LIVE'; }

/* ---- vintage selector (mockup markup; classic's selection rule) ---------- */
// prefix: a second picker on the page (EXPAND) gets its own ids, and no "View climate signals"
// link (that page is the view the link opens).
export function selector(prefix = '') {
  const sel = years(), cap = VINTAGE_SELECT_CAP;
  const html = `<div class="vintage-control"><span class="eyebrow" id="vintage-label">VINTAGES / COMPARE</span><details id="vintage-picker"><summary aria-labelledby="vintage-label vintage-selection"><span id="vintage-selection">${yearLabel()}</span><span aria-hidden="true">▾</span></summary><fieldset><legend>Select one or more vintages</legend>${[...VINTAGES].reverse().map((y) => { const [c, d] = styleOf(y), on = sel.includes(y); return `<label><input type="checkbox" aria-label="Vintage ${y}" value="${y}" ${on ? 'checked' : ''} ${!on && sel.length >= cap ? 'disabled' : ''}>${swatch(c, d)}<span><b>${y}</b>${y === CURRENT ? '<small>Current vintage</small>' : ''}</span></label>`; }).join('')}</fieldset></details>${prefix ? '' : `<a class="comparison-jump" href="#climate-signals" data-climate-jump>VIEW ${sel.length > 1 ? 'COMPARISON' : 'CLIMATE SIGNALS'} ↗</a>`}</div>`;
  return prefix ? html.replace(/id="vintage-/g, `id="${prefix}vintage-`).replace('aria-labelledby="vintage-label vintage-selection"', `aria-labelledby="${prefix}vintage-label ${prefix}vintage-selection"`) : html;
}
// Brings an already-drawn picker in line with the selection, in place: the label in its
// summary, each box's tick and cap-disabled state, the link text. The pages rebuild a picker
// only while it is closed (so a click inside it is not lost), so without this an open picker
// kept its old label ("2027" after ticking 2026) until some later refresh found it closed.
export function syncSelector(control) {
  if (!control) return;
  const sel = years(), cap = VINTAGE_SELECT_CAP;
  const label = control.querySelector('summary span:first-child'); if (label && label.textContent !== yearLabel()) label.textContent = yearLabel();
  control.querySelectorAll('fieldset input[type="checkbox"]').forEach((i) => { const on = sel.includes(Number(i.value)); i.checked = on; i.disabled = !on && sel.length >= cap; });
  const jump = control.querySelector('[data-climate-jump]'); if (jump) jump.textContent = `VIEW ${sel.length > 1 ? 'COMPARISON' : 'CLIMATE SIGNALS'} ↗`;
}
export function bindSelector(rerender, root = null) {
  const picker = root ? root.querySelector('.vintage-control details') : document.querySelector('#vintage-picker'); if (!picker) return;
  const control = picker.closest('.vintage-control');
  picker.addEventListener('toggle', () => syncSelector(control));
  picker.onkeydown = (e) => { if (e.key === 'Escape') { picker.open = false; picker.querySelector('summary').focus(); } };
  picker.querySelectorAll('input').forEach((input) => input.onchange = () => {
    const y = Number(input.value); let v = [...state.vineyard.vintages];
    if (input.checked) { if (v.length < VINTAGE_SELECT_CAP) v.push(y); }
    else if (v.length > 1) v = v.filter((x) => x !== y);
    else { input.checked = true; return; }
    state.vineyard.vintages = v;
    syncSelector(control); // the label follows at once, picker open or not
    PANELS.filter((p) => p.tab === 'vineyard').forEach((p) => delete state.scrollDays[p.id]); // as classic
    rerender();
  });
  const jump = (root || document).querySelector('[data-climate-jump]');
  // Opens the expanded Climate Signals view (EXPAND; app.js listens), as the EXPAND button does (Operator B QA 2026-11-23, item 1).
  if (jump) jump.onclick = (e) => { e.preventDefault(); picker.open = false; document.dispatchEvent(new Event('amber-open-expand')); };
}

/* ---- several vintages, some without data ----------------------------------- */
// The rule (docs/amber-ui-mapping.md, "Empty states with several vintages"): a
// panel shows every selected vintage that has data and is empty only when none
// has. A vintage without data is left out of the series and totals (never
// zero-filled) and named in a quiet note in the legend, in the placeholder's
// own words. The engine decides which vintages have data (patch
// multi-vintage-panel-vintages) and reports the rest as `missing`.
export const missingVintages = (id) => { const sel = years(); return (model.panels[id]?.missing || []).filter((y) => sel.includes(y)).sort((a, b) => a - b); };
const noteSpan = (y, text, attr = 'data-vintage-missing') => `<span class="amb-vintage-missing" ${attr}="${y}" style="color:var(--muted)">${y}: ${esc(text)}</span>`;
export const missingNote = (ys) => ys.map((y) => noteSpan(y, y === CURRENT ? 'no data yet' : 'data not available')).join('');
// Comparing: a vintage with data, but no reading inside the window shown.
const blankNote = (id, y) => noteSpan(y, soilNoBlocks(id) && y === CURRENT ? 'no block readings for this account' : 'no reading in this view', 'data-vintage-blank');
// Live soil moisture is measured per block: an account with no blocks has none to see.
export const NO_BLOCKS_TEXT = 'Soil moisture is measured by probes in each block. No block is assigned to this account yet, so there are no live readings to show.';
const soilNoBlocks = (id) => id === 'soilmoist' && noBlocksInScope() && years().some((v) => typeof hasDepthSoil === 'function' && hasDepthSoil(v));

/* ---- cards (the six overview tiles) --------------------------------------- */
const TILE = { t: ['AIR TEMPERATURE', 1], rh: ['HUMIDITY', 0], g: ['GDD TO DATE', 0], sm: ['SOIL MOISTURE', 1], vp: ['VPD', 2], dt: ['DIURNAL RANGE', 1] };
const tileUnit = (x) => x.key === 'g' ? '°F·d' : x.key === 'sm' ? SOIL_UNIT : x.u;
// Tile key -> the reading it summarises away from the live view (summary.js, vintage-summary.js).
const TILE_READING = { t: 'airtemp', rh: 'rh', g: 'gdd', sm: 'soilmoist', vp: 'vpd', dt: 'dtr' };
const TILE_UNIT = { t: '°F', rh: '%', g: '°F·d', sm: SOIL_UNIT, vp: 'kPa', dt: '°F' };
// A finished vintage alone, or several vintages: each selected vintage's whole-vintage summary
// (vintage-summary.js; the open vintage to date). '…' while it loads, '–' when there is no value.
function summaryCards(sel) {
  const blocks = [...state.vineyard.blocks];
  loadVintageSummaries(VINTAGE_SUMMARY_READINGS, sel, blocks, () => document.dispatchEvent(new Event('amber-tiles')));
  return Object.keys(TILE).map((k) => {
    const [label, digits] = TILE[k], id = TILE_READING[k], kind = summaryKind(id);
    const vals = [...sel].sort((a, b) => b - a).map((y) => [y, vintageSummary(id, y, blocks)]);
    const rows = vals.map(([y, r]) => { const [c, d] = styleOf(y), v = r?.v ?? null; return `<div style="color:${c}" data-tile-vintage="${y}" data-tile-kind="${kind}">${swatch(c, d)}<span>${y} · ${summaryLabel(kind, y === CURRENT)}</span><b>${r ? fmtV(v, digits) : '…'}<small>${v == null ? '' : esc(TILE_UNIT[k])}</small></b></div>`; }).join('');
    // Withheld in real-only mode for every vintage shown: the engine's own reason.
    const blocked = vals.every(([, r]) => r?.blocked), foot = k === 'g' ? 'Base 50 °F' : blocked && typeof noDataReason === 'function' ? esc(noDataReason(Math.max(...sel))) : '';
    return `<div><span>${label}</span><div class="vintage-card-values">${rows}</div>${foot ? `<p>${foot}</p>` : ''}</div>`;
  }).join('');
}
// The open vintage compared with finished ones: its figures cover part of a season (note above the tiles).
export function tileNote() {
  const sel = years();
  return sel.length > 1 && sel.includes(CURRENT) ? `<p class="amb-vintage-gap" role="note" data-open-vintage-note="${CURRENT}">${esc(openVintageNote(CURRENT))}</p>` : '';
}
export function cards() {
  const mode = climateMode(), sel = years(), primary = Math.max(...sel);
  if (mode !== 'LIVE') return summaryCards(sel);
  const rec = model.tilesByVintage[primary], tiles = rec?.tiles;
  if (!tiles) return Object.keys(TILE).map((k) => `<div><span>${TILE[k][0]}</span><div class="vintage-card-values"><div><b>–</b></div></div></div>`).join('');
  // LIVE: the current vintage's latest readings, as the engine's overview tiles give them.
  return tiles.map((x) => {
    const [label] = TILE[x.key] || [x.l.toUpperCase(), 1];
    const rows = [[primary, x.v, x.na ? '' : tileUnit(x)]];
    const vals = rows.map(([y, v, u]) => { const [c, d] = styleOf(y); return `<div style="color:${c}">${mode === 'LIVE' ? nowSwatch(c) : swatch(c, d)}<span>${mode === 'LIVE' ? 'NOW' : y}</span><b>${esc(v)}<small>${esc(u || '')}</small></b></div>`; }).join('');
    const foot = x.na ? esc(x.d) : x.key === 'g' ? 'Base 50 °F' : '';
    return `<div><span>${label}</span><div class="vintage-card-values">${vals}</div>${foot ? `<p>${foot}</p>` : ''}</div>`;
  }).join('');
}

/* ---- the chart -------------------------------------------------------------- */
// Series for a reading from the captured engine draw: one entry per set,
// styled by vintage (compare sets are named by year) or as an extra series.
// Soil moisture with on-site probes (one vintage): every block and depth.
// Comparing vintages: the engine's one estate line per vintage, vintage colours.
const soilView = () => { const v = years(); return v.length === 1 && typeof hasDepthSoil === 'function' && hasDepthSoil(v[0]) ? { v: v[0], range: state.range.soilmoist || PANELS.find((p) => p.id === 'soilmoist')?.range, sd: state.scrollDays.soilmoist || 0 } : null; };
function soilDepthData() { const sv = soilView(); return sv ? depthSeries(sv.v, sv.range, sv.sd) : null; }
// 1Y: the current vintage's newest month is still running; its value is the mean (or total)
// of the readings so far, so its tooltip says "month to date".
function monthToDate(id, year, points) {
  if (year !== CURRENT || (state.range[id] || PANELS.find((p) => p.id === id)?.range) !== '1Y') return points;
  let last = -1; points.forEach((p, i) => { if (p.value != null) last = i; });
  return last < 0 ? points : points.map((p, i) => (i === last ? { ...p, note: 'month to date' } : p));
}
// Engine series names shown under Amber's own words (display only; the engine, its checks and
// the data keep the engine's name). Solar's reference curve is the clear-sky POTENTIAL: the most
// sunlight the site could receive with no clouds (Operator B QA 2026-11-23, item 6). The line is unchanged.
export const CLEAR_SKY_LABEL = 'Clear-sky potential';
export const CLEAR_SKY_NOTE = 'Clear-sky potential is the most sunlight this site could receive with no clouds. The gap down to the Solar line is sunlight lost to cloud, haze or smoke.';
const DISPLAY_NAMES = { 'Clear-sky expected': CLEAR_SKY_LABEL };
const displayName = (name) => DISPLAY_NAMES[name] ?? name;
// Powdery Mildew Index (docs/POWDERY-MILDEW-INDEX.md): each in-season day carries its daily mildew
// index (DMI) for the tooltip and the 30D bars, or, when the model's table has no value for that
// day's high and low, a hollow marker and "Outside the model's table" (the day adds nothing).
export const PMI_NO_DMI = "Outside the model's table";
export function pmiPoint(p) {
  const x = p?.x; if (!x) return {};
  return x.dmi != null ? { dmi: x.dmi, note: `DMI ${fmtV(x.dmi, 3)}` } : { dmi: null, hollow: true, note: x.note || PMI_NO_DMI };
}
export function seriesFor(id) {
  if (id === 'soilmoist') {
    const d = soilDepthData();
    // Probe view: only the scoped per-depth series, never the engine's own draw (which covers
    // every block id, so it would name blocks a customer cannot see) while they load.
    if (!d && soilView()) return [];
    if (d) return d.series.map((s, i) => ({ key: `s${i}`, year: `${B(s.block).label.replace('Block ', 'B')} · ${s.depth} in`, color: s.color, dash: s.dash, points: s.pts.map((p) => ({ value: p.v, label: p.lbl })) }));
  }
  const e = model.panels[id];
  const ch = e?.charts?.[e.charts.length - 1];
  if (!ch) return [];
  const sel = years(), primary = Math.max(...sel);
  let extra = 0;
  return ch.sets.map((s, i) => {
    // Compare sets are named by year, optionally with what they measure ("2027 · probes 8 in").
    const y = /^\d{4}(?![\d])/.test(String(s.name)) ? Number(String(s.name).slice(0, 4)) : null;
    const [color, dash] = y ? styleOf(y) : i === 0 ? styleOf(primary) : EXTRA[extra++ % EXTRA.length];
    const label = y ? String(s.name) : (ch.sets.length > 1 ? displayName(s.name) : String(primary));
    return { key: `${i}`, year: label, color, dash, latest: sel.length === 1 ? latestOf(s.pts) : null, points: monthToDate(id, y ?? (i === 0 ? primary : null), s.pts.map((p) => ({ value: p.v, label: p.lbl, ...pmiPoint(p) }))) };
  });
}
// Everything one reading draws, at a given width: a loading/empty state, or the
// legend and its plots. Soil with on-site probes (single vintage): one plot per
// depth on a shared %VWC scale, the blocks as lines. Used by the dashboard and EXPAND.
const bandNum = (v, d) => (Number.isInteger(v) ? String(v) : fmtV(v, d));
export function readingView(id, width, { H = 250, depthH = 130, compact = false, depthGrid = false } = {}) {
  const r = readingById(id), e = model.panels[id], all = seriesFor(id);
  // Several vintages: a vintage line with no reading in this window is left out and noted, never drawn flat.
  const cmp = years().length > 1, blank = cmp ? all.filter((x) => /^\d{4}(?!\d)/.test(x.year) && !x.points.some((p) => p.value != null)) : [];
  const data = all.filter((x) => !blank.includes(x));
  const unit = r.engineUnit ? (e?.unitText || '') : r.unit;
  const sd = id === 'soilmoist' ? soilDepthData() : null;
  // Probe view still loading: start (or join) the load from here too, so any caller (chart,
  // EXPAND, a hook) gets the scoped series and every view showing soil redraws when it lands.
  const soilLoading = id === 'soilmoist' && !sd && soilView() && !soilNoBlocks(id);
  if (soilLoading) ensureSoil(() => { if (document.querySelector('#metric')?.value === 'soilmoist') bindChart('soilmoist'); document.dispatchEvent(new Event('amber-series')); });
  if (!e || e.status === 'rendering' || soilLoading) return { unit, state: `<div class="climate-plot amb-chart-state" aria-busy="true"><p class="micro">LOADING…</p></div>` };
  if (e.status === 'placeholder' || e.emptyView || !(sd ? sd.series.length : data.some((x) => x.points.some((p) => p.value != null)))) {
    const text = soilNoBlocks(id) ? NO_BLOCKS_TEXT : e.emptyText || (e.status === 'placeholder' ? (e.reason || NO_DATA_TEXT) : EMPTY_VIEW_TEXT + '.');
    return { unit, state: `<div class="climate-plot amb-chart-state" role="status"><span class="badge dim">${e.emptyView ? 'NO READING IN THIS VIEW' : 'NO DATA'}</span><p>${esc(text)}</p></div>` };
  }
  // A probe line in a soil comparison: the 0-7 cm target band does not apply to it (as the probe view).
  const d = r.digits, band = bandFor(id, !!sd || data.some((x) => /probes/.test(x.year)));
  let plots, legend;
  if (sd) {
    const charts = byDepth(sd).map((c) => ({ depth: c.depth, data: c.series.map((x) => ({ key: x.block, year: B(x.block).label, color: x.color, dash: x.dash, points: x.pts.map((p) => ({ value: p.v, label: p.lbl })) })) }));
    const scale = scaleOf(charts.map((c) => c.data));
    plots = charts.map((c, i) => ({ data: c.data, g: geometry(c.data, width, { H: depthH, scale }), grid: 3, xLabels: depthGrid || i === charts.length - 1, cls: 'amb-depth', tag: `<span class="amb-depth-label">${c.depth} IN</span>`, label: `${r.label} at ${c.depth} in` }));
    legend = Object.keys(BLOCK_STYLE).filter((b) => sd.series.some((x) => x.block === b)).map((b) => `<span data-series-key="${b}" style="color:${BLOCK_STYLE[b].hue}">${swatch(BLOCK_STYLE[b].hue, BLOCK_STYLE[b].dash)}${esc(B(b).label)}</span>`).join('')
      // A block whose probes went quiet: its true last reading time, never drawn as current.
      + (sd.stale || []).map((x) => `<span class="amb-vintage-missing" data-block-stale="${x.block}" style="color:var(--muted)">${esc(B(x.block).label)}: no reading since ${esc(staleWhen(x.t))}</span>`).join('');
  } else {
    // PMI, one vintage: hollow markers on in-season days with no DMI (every range); the day's DMI as
    // thin bars on 30D only (a year of daily bars, or several vintages', would not stay legible).
    const pmiOne = id === 'pmi' && !cmp, pmi = pmiOne ? { hollow: true, bars: (state.range.pmi || PANELS.find((p) => p.id === 'pmi')?.range) === '30D' } : null;
    plots = [{ data, g: geometry(data, width, { band: band?.range, H }), band: band?.range, grid: compact ? 3 : 5, xLabels: true, label: `${r.label} for ${yearLabel()}`, pmi }];
    legend = data.map((v) => `<span data-series-key="${esc(v.key)}" style="color:${v.color}">${swatch(v.color, v.dash)}${esc(v.year)}</span>`).join('') + missingNote(missingVintages(id)) + blank.map((x) => blankNote(id, Number(x.year.slice(0, 4)))).join('');
  }
  // Open-ended bands read naturally ("21 or more", "up to 88"); closed ones as "lo–hi". Same data.
  const bandText = !band ? '' : band.range[0] == null ? `up to ${bandNum(band.range[1], d)}` : band.range[1] == null ? `${bandNum(band.range[0], d)} or more` : band.range.map((v) => fmtV(v, d)).join('–');
  const bandLegend = band ? `<span class="amb-band-key"><i aria-hidden="true"></i>${esc(band.label)} ${bandText}</span>` : '';
  const body = plots.map((p) => plotHtml({ ...p, width, digits: d })).join('');
  const skyNote = id === 'solar' && data.some((x) => x.year === CLEAR_SKY_LABEL) ? `<p class="amb-legend-note" data-clear-sky-note>${esc(CLEAR_SKY_NOTE)}</p>` : '';
  const html = `<div class="vintage-legend" aria-label="Series legend">${legend}${bandLegend}${id === 'wind' ? windCaption() : ''}</div>${skyNote}${sd ? `<div class="amb-soil-depths">${body}</div>` : body}`;
  return { unit, html, plots, digits: d };
}
const staleWhen = (t) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Los_Angeles', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(t) + ' PT';
export function bindReading(container, id, view, width) {
  if (id === 'wind') ensureWind();
  container.querySelectorAll('.amb-plot').forEach((el, i) => { const p = view.plots?.[i]; if (p) bindPlot(el, { data: p.data, g: p.g, width, digits: view.digits, unit: view.unit, extraTip: id === 'wind' ? windTip : () => '' }); });
}
// The soil probe series load on demand; redraw whoever shows soil when they arrive.
export function ensureSoil(then) {
  const sv = soilView(); if (!sv || depthSeries(sv.v, sv.range, sv.sd)) return;
  loadDepthSeries(sv.v, sv.range, sv.sd, ALL_IDS).then(then).catch((e) => console.warn('soil depths', e));
}
const caption = (unit, id) => `<div class="comparison-caption"><span id="climate-caption">${climateMode() === 'LIVE' ? 'CURRENT CONDITIONS' : `${climateMode()} / ${yearLabel()} · SAME CALENDAR DATES`}</span><span>${esc(unit)}${id === 'solar' ? ' · solar irradiance' : ''}</span></div>`;
export function chart(readingId, width = 1000) { const v = readingView(readingId, width); return caption(v.unit, readingId) + (v.state || v.html); }
let scopeAsked = false; // the block scope is read once; a no-block account redraws soil once it is known
let chartObserver = null, observedChart = null, lastChartWidth = 0;
export function bindChart(readingId) {
  const container = document.querySelector('#climate-chart'); if (!container) return;
  if (readingId === 'soilmoist') { ensureSoil(() => { if (document.querySelector('#metric')?.value === 'soilmoist') bindChart('soilmoist'); }); if (!scopeAsked) { scopeAsked = true; primeScope().then((none) => { if (none && document.querySelector('#metric')?.value === 'soilmoist') bindChart('soilmoist'); }); } }
  const style = getComputedStyle(container), width = Math.max(250, container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
  lastChartWidth = width;
  const view = readingView(readingId, width);
  container.innerHTML = caption(view.unit, readingId) + (view.state || view.html);
  if (observedChart !== container) { chartObserver?.disconnect(); observedChart = container; chartObserver = new ResizeObserver(() => { if (!container.clientWidth) return; /* page hidden: keep the chart as drawn */ const css = getComputedStyle(container), w = container.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight); if (Math.abs(w - lastChartWidth) > 1) bindChart(readingId); }); chartObserver.observe(container); }
  if (!view.state) bindReading(container, readingId, view, width);
}
// Which of 1D/5D/30D/1Y the reading's panel offers (classic's own options).
// Wind has no range buttons in classic, but its renderer honours state.range.wind (default 5D).
export function rangesFor(id) {
  const p = PANELS.find((x) => x.id === id);
  if (id === 'wind') return RANGES;
  if (!p?.range) return [];
  return p.rangeOptions || RANGES;
}
export const rangeOf = (id) => state.range[id] || PANELS.find((x) => x.id === id)?.range || (id === 'wind' ? '5D' : null);

/* ---- labour ----------------------------------------------------------------- */
// Hours: what classic's hours panel draws (captured). Cost (operators): the
// same source classic's cost panel reads, getLabourByCategory(vintage), total
// cost per operation (labour + expenses; 2022-2024 have labour only, as
// classic notes). Nothing is estimated: a missing value shows "–".
const costRows = new Map(); // vintage -> rows | null (no records); operators: labour_actuals_by_category, customers: labour_hours
export async function loadLabourCost() {
  const op = chatRole === 'operator';
  await Promise.all(years().map(async (v) => {
    if (costRows.has(v)) return;
    costRows.set(v, REAL_LABOUR_VINTAGES.has(v) ? (op ? await getLabourByCategory(v) : (await getLabourHours(v)).rows) : null);
  }));
}
// The summary strip, in the climate tiles' format (operators: five figures; customers: crew hours).
// Labour has no live reading: each row is labelled by its vintage with the vintage's line, in every
// mode, never "NOW" or the live-reading marker (owner, 2026-11-24).
export function labourStrip() {
  const sel = years(), op = chatRole === 'operator';
  const sums = Object.fromEntries(sel.map((y) => [y, costRows.has(y) ? labourSummary(costRows.get(y), LABOUR_ONLY_VINTAGES.has(y)) : undefined]));
  const tiles = [['CREW HOURS', 'hours', 'hrs', (v) => fmt(v, 0)], ...(op ? [['LABOR COST', 'labour', '', (v) => '$' + fmt(v, 0)], ['EXPENSE COST', 'expense', '', (v) => '$' + fmt(v, 0)], ['TOTAL COST', 'total', '', (v) => '$' + fmt(v, 0)], ['BLENDED RATE', 'rate', '$/hr', (v) => '$' + fmt(v, 0)]] : [])];
  return `<div class="metric-row amb-labour-tiles" style="grid-template-columns:repeat(${tiles.length},1fr)">${tiles.map(([label, key, unit, f]) => `<div><span>${label}</span><div class="vintage-card-values">${sel.map((y) => { const [c, d] = styleOf(y), sm = sums[y], v = sm ? sm[key] : null; return `<div style="color:${c}">${swatch(c, d)}<span>${y}</span><b>${sm === undefined ? '…' : v == null ? '–' : esc(f(v))}${v == null || !unit ? '' : `<small>${unit}</small>`}</b></div>`; }).join('')}</div></div>`).join('')}</div>`;
}
export const labourStripValues = () => Object.fromEntries(years().map((y) => [y, costRows.has(y) ? labourSummary(costRows.get(y), LABOUR_ONLY_VINTAGES.has(y)) : undefined]));
function costBars(v) {
  const rows = costRows.get(v);
  if (!rows) return null;
  return [...rows].sort((a, b) => b.total_cost - a.total_cost).map((r) => ({ label: r.job_category, value: r.total_cost == null ? null : Number(r.total_cost) }));
}
export function labour(mode = 'hours') {
  const isOp = chatRole === 'operator', cost = isOp && mode === 'cost', sel = years();
  const e = model.panels.labhours;
  const barsFor = (y) => (cost ? costBars(y) : e?.bars?.[y]) || [];
  const loading = cost ? sel.some((y) => !costRows.has(y)) : (!e || e.status === 'rendering');
  if (sel.some((y) => !costRows.has(y))) loadLabourCost().then(() => window.AMBER_REFRESH_LABOUR?.());
  // Several vintages: only those with data get rows; the rest are noted (missingNote).
  const shown = sel.filter((y) => barsFor(y).length), missing = loading ? [] : sel.filter((y) => !shown.includes(y));
  const ops = []; shown.forEach((y) => barsFor(y).forEach((b) => { if (!ops.includes(b.label)) ops.push(b.label); }));
  // Order by the primary (latest shown) vintage's values, as classic's lists are sorted.
  const primary = Math.max(...(shown.length ? shown : sel)), rank = new Map(barsFor(primary).map((b, i) => [b.label, i]));
  ops.sort((a, b) => (rank.get(a) ?? 99) - (rank.get(b) ?? 99));
  const max = Math.max(1, ...sel.flatMap((y) => barsFor(y).map((b) => b.value || 0)));
  const step = Math.pow(10, Math.floor(Math.log10(max))), top = Math.ceil(max / step) * step;
  const fmtV = (v) => (v == null ? '–' : cost ? '$' + fmt(v, 0) : fmt(v, e?.dec ?? 0));
  const toggle = isOp ? `<div class="periods amb-labour-mode" aria-label="Labour measure"><button data-labour-mode="hours" aria-pressed="${!cost}">HOURS</button><button data-labour-mode="cost" aria-pressed="${cost}">COST</button></div>` : '';
  // The panel's quiet empty state: classic's own sentence for the vintage.
  const emptyText = () => sel.map((y) => e?.empties?.[y]).find(Boolean) || e?.emptyText || e?.reason || NO_DATA_TEXT;
  const body = loading ? '<p class="micro">LOADING…</p>'
    : !ops.length ? `<p class="amb-placeholder">${esc(emptyText())}</p>`
    : `<div class="labour-comparison-grid">${ops.map((name) => `<section class="labour-operation"><h3>${esc(name)}</h3><div class="labour-hour-axis"><span>0</span><span>${cost ? '$' : ''}${fmt(top / 2, 0)}</span><span>${cost ? '$' + fmt(top, 0) : fmt(top, 0) + ' H'}</span></div>${shown.map((y) => { const b = barsFor(y).find((x) => x.label === name), [c] = styleOf(y); return `<div class="labour-year" data-labour-year="${y}" style="--vintage-color:${c}"><span>${y}</span><div class="labour-bar" aria-hidden="true"><i style="width:${b?.value != null ? (b.value / top) * 100 : 0}%"></i></div><strong>${fmtV(b?.value)}${cost ? '' : ' <small>h</small>'}</strong></div>`; }).join('')}</section>`).join('')}</div>`;
  return `<section class="labour panel"><div class="section-header"><h2><span class="amb-n"></span>LABOUR BY OPERATION</h2>${toggle}</div>${labourStrip()}<div class="labour-comparison-caption"><span>${sel.length > 1 ? 'COMPARING' : 'VIEWING'} ${yearLabel()}</span><span>${cost ? 'ANNUAL COST' : 'ANNUAL HOURS'}</span></div><div class="vintage-legend" aria-label="Labour vintage legend">${(ops.length ? shown : sel).map((y) => { const [c, d] = styleOf(y); return `<span style="color:${c}">${swatch(c, d)}${y}</span>`; }).join('')}${ops.length ? missingNote(missing) : ''}</div>${body}</section>`;
}
export const labourCostValues = (v) => costBars(v);

/* ---- B1 bands --------------------------------------------------------------- */
// The band for a reading (content.js BANDS), or null. The soil band applies to
// the estate model layer only, never the probe-by-depth view (as classic).
export function bandFor(id, probeView = false) {
  const b = BANDS[id]; if (!b || (b.notForProbes && probeView)) return null;
  try { const range = b.fn(); return range && (range[0] != null || range[1] != null) ? { range, label: b.label } : null; } catch { return null; }
}

/* ---- B4 the window shown, and the arrows' limits (classic's scrollBounds) ---- */
const DAYMS = 864e5;
export function windowFor(id) {
  const c = ctxFor('vineyard'), rng = rangeOf(id), m = CLIMATE_PANEL_METRIC[id];
  if (!m || !rng) return null;
  const base = realClimateSeriesEnd(m, c.primary, c.compare), o = { fullYear: true, align: !!c.compare };
  const fixedYear = !!calendarYearWindow(m, c.primary, rng);
  const sd = state.scrollDays[id] || 0, lim = ambScrollLimits(base, c.primary, rng, o);
  // Comparing on 30D: never before the vintage year's first day (engine patch compare-30d-vintage-start).
  const raw = applyScroll(base, c.primary, rng, sd, o), end = ambCompare30dFloor(raw, c.primary, rng, o.align);
  const floored = +end !== +raw; // a midnight end: label its last day (1 Nov – 30 Nov), not the next
  const maxBack = Math.max(0, Math.floor((+base - +lim.lo) / DAYMS)), minFwd = -Math.ceil(Math.max(0, +lim.hi - +base) / DAYMS);
  const R = (0, eval)('RANGES')[rng], start = new Date(+end - R.n * R.stepH * 3600e3);
  const can = shiftable(rng) && !fixedYear;
  const f = (d, withYear) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Los_Angeles', day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), ...(rng === '1D' ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}) }).format(d);
  // 1Y is the vintage year (Nov 1 - Oct 31; the current vintage up to its latest reading): label that span.
  const yr = fixedYear ? calendarYearWindow(m, c.primary, rng) : null;
  const label = yr ? `${f(yr.start, true)} – ${f(c.compare ? new Date(+yr.end - 1) : new Date(Math.min(+yr.end - 1, +base)), true)}` : `${f(start, false)} – ${f(floored ? new Date(+end - 1) : end, true)}`;
  return { range: rng, offset: sd, maxBack, minFwd, canBack: can && +end > +lim.lo && sd < maxBack, canFwd: can && sd > minFwd, latest: sd === 0, label };
}

/* ---- B5 wind direction: compass with the latest reading + direction per point on hover ---- */
// Follows the newest selected vintage (the one the headline shows, also when comparing).
// Real data only: a vintage whose wind is not from a real source (2022-2026 rows are
// simulated) shows "–" and no needle; the RPCs would otherwise fall back to those rows.
// The latest direction is the reading at the headline's instant (latest-reading rule);
// a calm reading (0 mph) has no direction (the vane rests at a fixed bearing).
// Per point: the circular mean of the bucket's raw readings (calm ones left out), read
// on first hover for the window shown (1Y: the hovered month), never an average of degrees.
const windCache = new Map(), rowsCache = new Map(), rowsDone = new Map();
export const windVintage = () => Math.max(...years());
const windKey = () => `${windVintage()}|${rangeOf('wind')}|${state.scrollDays.wind || 0}`;
// The engine's real-source registry; before it has loaded it holds a fallback set, so wait for it.
const windRegistryReady = () => typeof realClimateDerivationInputs !== 'undefined' && realClimateDerivationInputs !== null;
const realWind = (v) => typeof isRealClimateVintage === 'function' && isRealClimateVintage('wind_dir', v) && isRealClimateVintage('wind_speed', v);
const repaintWind = () => { if (document.querySelector('#metric')?.value === 'wind') bindChart('wind'); document.dispatchEvent(new Event('amber-series')); };
// What the headline shows for the wind vintage: the latest stored reading (the chart's end
// ring, one vintage) or, without one (an earlier window, comparing), the newest bucket.
function windHeadline() {
  const b = windBuckets(); if (!b) return null;
  const l = b.pts.latest;
  if (years().length === 1 && l && l.t && l.v != null && Number.isFinite(+l.v)) return { kind: 'reading', t: new Date(l.t), v: +l.v, sig: `r${+new Date(l.t)}` };
  let j = -1; b.pts.forEach((p, i) => { if (p.v != null) j = i; });
  return j < 0 ? { kind: 'none', sig: 'none' } : { kind: 'bucket', idx: j, sig: `b${+new Date(b.pts[j].t)}` };
}
let registryWait = null; // one poller: redraw once the engine's real-source registry has loaded (60 s cap)
function waitRegistry() { if (registryWait) return; const t0 = Date.now(); registryWait = setInterval(() => { if (windRegistryReady() || Date.now() - t0 > 60e3) { clearInterval(registryWait); registryWait = null; if (windRegistryReady()) repaintWind(); } }, 250); }
const headKey = () => { const h = windHeadline(); return h ? `${windKey()}|${h.sig}` : null; };
function ensureWind() {
  const h = windHeadline(); if (!h) return; // the engine has not drawn the wind chart yet
  const k = `${windKey()}|${h.sig}`; if (windCache.has(k)) return;
  if (!windRegistryReady()) { waitRegistry(); return; }
  const v = windVintage(), done = (latest, extra = {}) => { windCache.set(k, { latest, ...extra }); repaintWind(); };
  if (!realWind(v) || h.kind === 'none') { windCache.set(k, { latest: null }); return; }
  windCache.set(k, null);
  if (h.kind === 'reading') {
    if (h.v === 0) { windCache.set(k, { latest: { calm: true }, t: h.t.toISOString() }); return; }
    // The direction reading at the headline's instant (the engine's own memoized read).
    latestFor({ metric: 'wind_dir', scope: 'estate' }, v, h.t)
      .then((dir) => done(dir && Math.abs(+dir.t - +h.t) <= 20 * 60e3 ? { deg: Math.round(((dir.v % 360) + 360) % 360) % 360 } : null, { t: h.t.toISOString() }))
      .catch((e) => { windCache.delete(k); console.warn('wind direction', e); });
  } else {
    windBucketDir(h.idx).then((r) => done(r?.dir ?? null, { bucket: r ? [r.from, r.to] : null }))
      .catch((e) => { windCache.delete(k); console.warn('wind direction', e); });
  }
}
// The latest direction as drawn: compass + "FROM NW · 315°" ("–" without one). compact: EXPAND's headline.
export function windBadge() {
  const v = windVintage(), hk = headKey(), w = hk ? windCache.get(hk) : null, loading = !w;
  const d = w?.latest ?? null, txt = directionText(d), cmp = years().length > 1;
  const label = d?.deg != null ? `Wind from ${cardinal(d.deg)}, ${d.deg} degrees` : loading ? 'Wind direction loading' : d?.calm ? 'Calm: no wind direction' : 'No wind direction reading';
  return `<span class="amb-wind" data-wind-vintage="${v}" data-wind-deg="${d?.deg ?? ''}" data-wind-state="${loading ? 'loading' : d?.deg != null ? 'dir' : d?.calm ? 'calm' : 'none'}" title="${label}">${compassSvg(loading ? null : d?.deg, { label })}${cmp ? `<span class="amb-wind-note">${v}</span>` : ''}${txt.note && !loading ? `<span class="amb-wind-note">${txt.note}</span>` : ''}<b>${loading ? '…' : esc(txt.main)}</b></span>`;
}
function windCaption() { ensureWind(); return windBadge(); }
// Raw readings for [from, to) of vintage v, paged (PostgREST returns 1,000 rows a request).
// Kept 60 s (the engine's DATA_TTL_MS), so the running bucket picks up new readings.
const ROWS_TTL_MS = 60e3;
const rowsFresh = (k) => { const at = rowsCache.get(k)?.at; if (at && Date.now() - at < ROWS_TTL_MS) return true; rowsCache.delete(k); rowsDone.delete(k); return false; };
function windRows(v, from, to) {
  const k = `${v}|${+from}|${+to}`; if (rowsFresh(k)) return rowsCache.get(k).p;
  const p = (async () => {
    const out = { wind_dir: [], wind_speed: [] };
    for (let i = 0; ; i += 1000) {
      const { data, error } = await sb.from('sensor_readings').select('metric_key, recorded_at, value')
        .in('metric_key', ['wind_dir', 'wind_speed']).eq('vintage', v).is('block_id', null)
        .gte('recorded_at', from.toISOString()).lt('recorded_at', to.toISOString())
        .order('recorded_at').order('id').range(i, i + 999);
      if (error) throw error;
      data.forEach((r) => out[r.metric_key].push({ t: r.recorded_at, v: +r.value }));
      if (data.length < 1000) break;
    }
    const rows = pairReadings(out.wind_dir, out.wind_speed); rowsDone.set(k, rows); return rows;
  })();
  rowsCache.set(k, { p, at: Date.now() }); p.catch(() => { rowsCache.delete(k); rowsDone.delete(k); });
  return p;
}
// Bucket i of the wind chart for the headline vintage: [t_i, t_i+1), the RPC's own buckets.
const STEP_MS = { '1D': 36e5, '5D': 3 * 36e5, '30D': 864e5 };
function windBuckets() {
  const e = model.panels.wind, ch = e?.charts?.[e.charts.length - 1]; if (!ch) return null;
  const v = windVintage(), set = years().length > 1 ? ch.sets.find((s) => String(s.name).startsWith(String(v))) : ch.sets[0];
  const pts = set?.pts; if (!pts?.length || !pts[0].t) return null;
  const rng = rangeOf('wind');
  const end = (j) => { if (pts[j + 1]?.t) return new Date(pts[j + 1].t); const t = new Date(pts[j].t); return rng === '1Y' ? new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes())) : new Date(+t + STEP_MS[rng]); };
  return { v, rng, pts, n: pts.length, at: (j) => (pts[j]?.t ? { from: new Date(pts[j].t), to: end(j) } : null) };
}
const tipRow = (label, d) => { const t = directionText(d); return `<span>${esc(label)}</span><b>${esc(t.main)}${t.note === 'CALM' ? ' <small>CALM</small>' : ''}</b>`; };
function windTip(i) {
  const b = windBuckets(); if (!b) return '';
  const label = `${years().length > 1 ? b.v + ' ' : ''}FROM`;
  if (!windRegistryReady() || !realWind(b.v)) return `<div class="chart-tooltip-value amb-wind-tip">${tipRow(label, null)}</div>`;
  const bk = b.at(i); if (!bk) return '';
  // Window rows (1Y: the month alone, up to ~3,000 readings).
  const win = b.rng === '1Y' ? bk : { from: b.at(0).from, to: b.at(b.n - 1).to };
  const key = `${b.v}|${+win.from}|${+win.to}`, inBucket = (rows) => rows.filter((r) => r.t >= +bk.from && r.t < +bk.to);
  if (rowsFresh(key) && rowsDone.has(key)) return `<div class="chart-tooltip-value amb-wind-tip" data-wind-tip="${i}">${tipRow(label, circularMean(inBucket(rowsDone.get(key))))}</div>`;
  windRows(b.v, win.from, win.to).then((rows) => {
    document.querySelectorAll(`.amb-wind-tip[data-wind-tip="${i}"]`).forEach((el) => { el.innerHTML = tipRow(label, circularMean(inBucket(rows))); el.removeAttribute('aria-busy'); });
  }).catch((e) => console.warn('wind direction readings', e));
  return `<div class="chart-tooltip-value amb-wind-tip" data-wind-tip="${i}" aria-busy="true"><span>${esc(label)}</span><b>…</b></div>`;
}
// For the checks: the latest direction this view shows, and bucket i's direction once loaded.
export const windState = () => { const hk = headKey(), h = windHeadline(); return { vintage: windVintage(), key: hk, head: h ? { kind: h.kind, t: h.t?.toISOString() ?? null, v: h.v ?? null, idx: h.idx ?? null } : null, real: windRegistryReady() ? realWind(windVintage()) : null, ...((hk && windCache.get(hk)) || { loading: true }) }; };
export async function windBucketDir(i) {
  const b = windBuckets(); if (!b) return null; const bk = b.at(i); if (!bk) return null;
  if (!realWind(b.v)) return { none: true };
  const win = b.rng === '1Y' ? bk : { from: b.at(0).from, to: b.at(b.n - 1).to };
  const rows = await windRows(b.v, win.from, win.to);
  return { from: bk.from.toISOString(), to: bk.to.toISOString(), dir: circularMean(rows.filter((r) => r.t >= +bk.from && r.t < +bk.to)) };
}
