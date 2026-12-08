// EXPAND: all 12 climate signals (11 + the Powdery Mildew Index) on one page (overlay, like User management).
// Full controls per chart: 1D/5D/30D/1Y and ‹ › LATEST, on the same state and
// engine path as the dashboard chart for that reading (setRange/shiftPeriod
// from app.js), plus the vintage picker. Layout: classic's vineyard tab
// (expand-layout.js). Draws from the captured engine series; the only requests
// are the ones a range/period/vintage change needs, plus the soil-by-depth and
// wind-direction series if the dashboard has not loaded them yet.
// Mounted once; content and scroll position survive closing.
import { onModel } from './capture.js';
import { readingById } from './readings.js';
import { readingView, bindReading, ensureSoil, rangesFor, rangeOf, windowFor, climateMode, yearLabel, selector, bindSelector, syncSelector } from './vintages.js';
import { EXPAND_LAYOUT, HEIGHT_BY_SPAN, SOIL_DEPTH_COLUMNS, controlState } from './expand-layout.js';
import { esc } from './util.js';

let root = null, act = null, scheduled = false, savedScroll = 0, lastWidth = 0;

function controls(id) {
  const c = controlState(rangesFor(id), rangeOf(id), windowFor(id));
  const nav = c.nav ? `<div class="periods amb-shift" aria-label="Move the window"><button data-x-shift="-1" ${c.nav.backDisabled ? 'disabled' : ''} aria-label="Previous period">‹</button><span class="amb-window" aria-live="polite">${esc(c.nav.label)}</span><button data-x-shift="1" ${c.nav.fwdDisabled ? 'disabled' : ''} aria-label="Next period">›</button><button data-x-shift="latest" ${c.nav.latestDisabled ? 'disabled' : ''}>LATEST</button></div>` : '<span></span>';
  return `<div class="amb-x-controls">${nav}<div class="periods" aria-label="Chart range">${c.ranges.map((b) => `<button data-x-period="${b.p}" aria-pressed="${b.pressed}" ${b.disabled ? 'disabled' : ''}>${b.p}</button>`).join('')}</div></div>`;
}
// No value rows above the charts (owner, 2026-11-24, after Operator B's QA item 2): every card shows the
// plain chart legend only (line sample + label), every vintage. The wind compass (latest direction)
// sits in the wind card's legend, as on the dashboard chart.
function paintCard(card) {
  const id = card.dataset.x, span = Number(card.dataset.span), body = card.querySelector('.amb-x-body');
  if (id === 'soilmoist') ensureSoil(schedule);
  const css = getComputedStyle(body), w = Math.max(240, body.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight));
  const opts = { H: HEIGHT_BY_SPAN[span] || 200, depthH: 120, compact: true, depthGrid: true };
  // Soil: column width only for the per-depth charts. Until those load, the
  // reading's single chart is drawn at full width (a column-width viewBox
  // stretched across the card scaled its text about 3x).
  let view = readingView(id, w, opts), soilCols = 1, width = w;
  if (id === 'soilmoist' && !view.state && view.plots[0]?.cls === 'amb-depth') {
    soilCols = w > 700 ? SOIL_DEPTH_COLUMNS : w > 440 ? 2 : 1;
    width = Math.floor((w - (soilCols - 1) * 12) / soilCols);
    view = readingView(id, width, opts);
  }
  body.style.minHeight = body.offsetHeight ? body.offsetHeight + 'px' : ''; // no collapse while redrawing
  body.innerHTML = `${controls(id)}<div class="amb-x-chart" style="--soil-cols:${soilCols}">${view.state || view.html}</div>`;
  if (!view.state) bindReading(body.querySelector('.amb-x-chart'), id, view, width);
  body.style.minHeight = '';
}
function paint() {
  if (!root || root.hidden) return;
  root.querySelector('.amb-expand-sub').textContent = `${climateMode()} / ${yearLabel()}`;
  const pick = root.querySelector('.amb-x-picker');
  if (!pick.querySelector('details')?.open) { pick.innerHTML = selector('x-'); bindSelector(() => { act.onVintageChange(); schedule(); }, pick); }
  else syncSelector(pick.querySelector('.vintage-control'));
  root.querySelectorAll('.amb-x-card').forEach(paintCard);
  lastWidth = root.clientWidth;
}
const schedule = () => { if (scheduled || !root || root.hidden) return; scheduled = true; requestAnimationFrame(() => { scheduled = false; paint(); }); };

export function mountExpand(actions) {
  act = actions;
  root?.remove();
  root = document.createElement('main');
  root.className = 'amb-expand'; root.hidden = true; root.setAttribute('aria-label', 'Climate signals: all readings');
  const card = ([id, span]) => `<section class="telemetry-section amb-x-card" data-x="${id}" data-span="${span}" style="--span:${span}"><div class="section-header"><h2>${esc(readingById(id).label.toUpperCase())}${act.info(id)}</h2><button type="button" class="amb-x-open" data-x-pick aria-label="Show ${esc(readingById(id).label)} on the dashboard">DASHBOARD ↗</button></div><div class="amb-x-body"></div></section>`;
  root.innerHTML = `<div class="page-heading"><div><div class="eyebrow">ALL READINGS</div><h1>Climate Signals</h1><p class="micro amb-expand-sub"></p></div><div class="heading-actions"><div class="amb-x-picker"></div><button type="button" class="back-dashboard" data-close-expand>← DASHBOARD</button></div></div>${EXPAND_LAYOUT.map((s) => `<section class="amb-x-section" aria-label="${esc(s.title)}"><h2 class="eyebrow amb-x-title">${esc(s.title)}</h2><div class="amb-x-grid">${s.cards.map(card).join('')}</div></section>`).join('')}`;
  document.body.appendChild(root);
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-close-expand]')) { close(); return; }
    const c = e.target.closest('.amb-x-card'); if (!c) return;
    const id = c.dataset.x, b = e.target.closest('button'); if (!b || b.disabled) return;
    if (b.dataset.xPeriod) act.setRange(id, b.dataset.xPeriod);
    else if (b.dataset.xShift) act.shiftPeriod(id, b.dataset.xShift);
    else if (b.hasAttribute('data-x-pick')) { close(); act.pick(id); }
  });
  // Escape inside the vintage picker closes only the picker (its own handler); elsewhere it closes EXPAND.
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.target.closest('details[open], .amb-x-picker')) close(); });
  new ResizeObserver(() => { if (root.clientWidth && Math.abs(root.clientWidth - lastWidth) > 1) schedule(); }).observe(root);
  onModel(schedule);
  document.addEventListener('amber-series', schedule); // late series (wind direction)
}
export function openExpand() {
  if (!root) return;
  root.hidden = false; document.body.classList.add('amb-expand-on');
  paint(); root.scrollTop = savedScroll;
  root.querySelector('[data-close-expand]').focus({ preventScroll: true });
}
export const expandOpen = () => !!root && !root.hidden;
export const repaintExpand = schedule;
function close() { if (!root) return; savedScroll = root.scrollTop; root.hidden = true; document.body.classList.remove('amb-expand-on'); document.querySelector('[data-expand]')?.focus({ preventScroll: true }); }
