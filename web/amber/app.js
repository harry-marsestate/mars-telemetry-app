// Amber Archive: port of the mockup's archive.js (shell, vineyard, atlas,
// chat, account) on the real data/auth/chat engine. The mockup's markup and
// classes are kept; its demo state, sample data, scripted chat and preview
// sign-in are replaced by the engine (see capture.js, signin.js).
// Each page (Vineyard, Winery, Ask Mars, Atlas) is rendered once and kept
// mounted; switching pages only shows/hides them. Data is refetched only by
// the engine's own rules (vintage or range change, sign-in, its timed refresh).
import { installCapture, model, onModel, harvestText, resetPanels } from './capture.js';
import { READINGS, AMBER_PANELS } from './readings.js';
import { selector, bindSelector, syncSelector, cards, tileNote, bindChart, rangesFor, rangeOf, labour, loadLabourCost, labourStripValues, climateMode, yearLabel, windowFor, seriesFor, missingVintages, readingView, bindReading, windState, windBucketDir } from './vintages.js';
import { shiftOffset } from './period.js';
import { READING_INFO_DRAFTS } from './content.js';
import { mountExpand, openExpand } from './expand.js';
import { controlState } from './expand-layout.js';
import { seasonMarkup, bindSeason } from './season.js';
import { loadProductionNotes } from './production-notes.js';
import { wineryMarkup, bindWinery, wineryValues } from './winery.js';
import { bindSignin } from './signin.js';
import { maybeStartup } from './startup.js';
import { installConsentGate } from './consent.js';
installConsentGate(); // before AMBER_READY resolves: the engine's session gate waits for it
import { $, $$, esc, safeGet, safeSet } from './util.js';
import { startUpdateCheck } from './update-check.js';
import { blockForAtlasId } from './atlas/blocks-config.js';

installCapture();

/* ---- engine hooks ------------------------------------------------------------ */
window.__amberContract = { ui: 'amber', tabSelector: '[data-p3-tab="%s"]', shellSelector: '.platform', panels: AMBER_PANELS };
// Before the engine renders a tab: reset the captured state for the panels
// Amber shows, and drop every panel the mockup does not have (not run now,
// and not re-run by the engine's timed refresh either).
window.AMBER_LAYOUT = (tab, host, c, isOperator, pending) => {
  const keep = new Set(AMBER_PANELS[tab] || []);
  // The dashboard reading opens at the visit's chosen range (5D), with no extra render.
  if (tab === 'vineyard' && !state.range[state_.reading]) state.range[state_.reading] = state_.range;
  resetPanels([...host.querySelectorAll('.panel[data-panel-id]')].map((el) => el.dataset.panelId).filter((id) => keep.has(id)));
  for (const el of host.querySelectorAll('.panel[data-panel-id]')) {
    const id = el.dataset.panelId, run = panelRuns[id];
    if (keep.has(id) || !run) continue;
    const i = pending.indexOf(run); if (i > -1) pending.splice(i, 1);
    delete panelRuns[id];
  }
};
window.AMBER_AFTER_RENDER = (tab, host) => {
  harvestText(host);
  if (tab === 'vineyard') refreshVineyard();
  if (tab === 'winery') refreshWinery();
};

/* ---- state ------------------------------------------------------------------- */
// range: the dashboard chart's chosen range (1D/5D/30D/1Y). It stays put while the Reading changes,
// for this visit only (page state, never stored); 5D until the user picks another (Operator B QA
// 2026-11-23, item 7). Classic's per-panel defaults (30D, 1Y, ...) no longer apply on the dashboard.
export const DEFAULT_RANGE = '5D';
const state_ = { page: 'vineyard', reading: READINGS.some((r) => r.id === safeGet('amber.reading')) ? safeGet('amber.reading') : 'airtemp', range: DEFAULT_RANGE, labourMode: 'hours', role: null, mounted: new Set() };
let sidebarCollapsed = false; try { sidebarCollapsed = localStorage.getItem('mars-sidebar-collapsed') === 'true'; } catch { /* default */ }
const pages = ['vineyard', 'winery', 'chat'];
const app = $('#app');
const pageEl = (p) => document.querySelector(`.amb-page[data-page="${p}"]`);

/* ---- shell (the mockup's) -------------------------------------------------------- */
function navIcon(page) {
  const shapes = {
    vineyard: '<path d="M12 7V4m0 1c1-3 4-3 6-2-1 3-3 4-6 2Z"/><circle cx="8" cy="9" r="2.5"/><circle cx="13" cy="9" r="2.5"/><circle cx="18" cy="9" r="2.5"/><circle cx="10.5" cy="13.5" r="2.5"/><circle cx="15.5" cy="13.5" r="2.5"/><circle cx="13" cy="18" r="2.5"/>',
    winery: '<path d="M7 3h10c4 5 4 13 0 18H7C3 16 3 8 7 3Z"/><path d="M5 7h14M5 17h14M9 3c-2 6-2 12 0 18M15 3c2 6 2 12 0 18"/><circle cx="12" cy="12" r="1"/>',
    chat: '<path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-6 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/><path d="M7 9h10M7 13h7"/>',
  };
  return `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${shapes[page]}</svg>`;
}
const accIcons = { profile: '<circle cx="12" cy="8" r="3.5"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>', feedback: '<path d="M4 5h16v11H9l-5 4V5Z"/><path d="M8 9h8M8 12h5"/>', terms: '<path d="M6 3h9l3 3v15H6Z"/><path d="M9 9h6M9 12h6M9 15h4"/>', privacy: '<path d="M12 3 5 6v5c0 4.5 3 8.5 7 10 4-1.5 7-5.5 7-10V6Z"/>', password: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>', signout: '<path d="M9 4H4v16h5m5-13 5 5-5 5m-6-5h11"/>', admin: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-1a6 6 0 0 1 12 0v1M16 11a3 3 0 1 0 0-6M21 20v-1a6 6 0 0 0-4-5.6"/>' };
const accIcon = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${accIcons[k]}</svg>`;
function accountMarkup() {
  const pw = $('#menu-password'), admin = $('#menu-queue');
  const items = [['profile', 'Profile'], ['feedback', 'Send feedback'], ...(pw && pw.style.display !== 'none' ? [['password', pw.textContent.trim() || 'Change password']] : []), ...(admin && admin.style.display !== 'none' ? [['admin', 'User management']] : []), ['terms', 'Terms of Use'], ['privacy', 'Privacy Policy'], ['signout', 'Sign out']];
  return `<div class="rail-account"><button class="account-trigger" aria-label="Account options" aria-expanded="false" aria-controls="account-options" title="Account options">${accIcon('profile')}<span>Account</span><b aria-hidden="true">⌃</b></button><div id="account-options" class="account-options" hidden>${items.map(([key, label]) => `<button data-account="${key}">${accIcon(key)}<span>${esc(label)}</span></button>`).join('')}</div></div>`;
}
const accountDialog = () => `<dialog id="account-dialog" class="account-dialog" aria-labelledby="account-title"><div class="dialog-heading"><h2 id="account-title">Profile</h2><button data-close-account aria-label="Close account settings">✕</button></div><p id="account-message"></p><button class="account-done" data-close-account>Done</button></dialog>`;
// "Send feedback" (account menu, every signed-in role): one message, max 2,000 characters, to
// public.user_feedback (own-row insert; the database stamps who/role/account/time and allows
// 5 an hour). The text is only ever a textarea value: it is never rendered as HTML here.
const FEEDBACK_MAX = 2000;
const feedbackDialog = () => `<dialog id="feedback-dialog" class="account-dialog amb-feedback" aria-labelledby="feedback-title"><form id="feedback-form" novalidate><div class="dialog-heading"><h2 id="feedback-title">Send feedback</h2><button type="button" data-close-feedback aria-label="Close feedback">✕</button></div><label for="feedback-text" class="amb-feedback-label">What is working, what is not, what you would like to see. The Mars Estate team reads every message.</label><textarea id="feedback-text" maxlength="${FEEDBACK_MAX}" rows="7" aria-describedby="feedback-count feedback-status"></textarea><div class="amb-feedback-meta"><span id="feedback-count">0 / 2,000</span></div><p id="feedback-status" class="amb-feedback-status" role="status" aria-live="polite"></p><div class="amb-feedback-actions"><button type="button" class="amb-feedback-cancel" data-close-feedback>Cancel</button><button type="submit" id="feedback-send">Send</button></div></form></dialog>`;
function shell() {
  return `<a class="skip-link" href="#main-content">Skip to dashboard content</a><div class="platform ${sidebarCollapsed ? 'rail-collapsed' : ''}"><aside class="rail"><button class="rail-toggle" aria-label="${sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}" aria-expanded="${!sidebarCollapsed}" aria-controls="rail-navigation" title="${sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}">${sidebarCollapsed ? '☰' : '‹'}</button><a class="brand" href="#vineyard" aria-label="Mars Telemetry">Mars Telemetry</a><nav id="rail-navigation" aria-label="Main navigation">${pages.map((p) => `<a href="#${p}" data-p3-tab="${p}" aria-label="${p === 'chat' ? 'Ask Mars' : p}" title="${p === 'chat' ? 'Ask Mars' : p}">${navIcon(p)}<span class="nav-label">${p === 'chat' ? 'ASK MARS' : p.toUpperCase()}</span><b>↗</b></a>`).join('')}</nav>${accountMarkup()}</aside><div class="workspace"><main id="main-content" tabindex="-1">${['vineyard', 'winery', 'chat', 'atlas'].map((p) => `<div class="amb-page" data-page="${p}" hidden></div>`).join('')}</main><footer class="platform-footer"><span>MARS ESTATE / HOWELL MOUNTAIN</span></footer></div></div>`;
}
function heading(kicker, title, desc, tools = '') { return `<div class="page-heading"><div>${kicker ? `<div class="eyebrow">${kicker}</div>` : ''}<h1>${title}</h1>${desc ? `<p>${desc}</p>` : ''}</div><div class="heading-actions">${tools}</div></div>`; }

/* ---- vineyard ------------------------------------------------------------------- */
// The 2025 smoke-taint notice (customers; dismissible, shows again on
// re-selection): the engine decides (renderVintageNotices), Amber shows it.
function notices() {
  return [...document.querySelectorAll('#vintage-notice .vnotice')].map((n) => `<div class="amb-notice" role="status"><p>${esc(n.querySelector('.vn-txt')?.textContent.replace(/^About the \d{4} vintage:\s*/, '') || '')}</p><button type="button" data-dismiss-notice="${n.dataset.vintage}" aria-label="Dismiss the ${n.dataset.vintage} vintage notice">✕</button></div>`).join('');
}
const fresh = () => typeof realClimateAsOfCurrentTs !== 'undefined' && realClimateAsOfCurrentTs && Date.now() - realClimateAsOfCurrentTs.getTime() < 3 * 3600e3;
const modeBadge = () => { const m = climateMode(); return m === 'LIVE' ? (fresh() ? '<span id="climate-status" class="badge is-live">LIVE</span>' : '<span id="climate-status" class="badge">DELAYED</span>') : `<span id="climate-status" class="badge">${m}</span>`; };
// B2: a reading's explanation is classic's panel text (with its live thresholds);
// the probe-by-depth soil view uses the draft in content.js.
function readingInfo(id) {
  if (id === 'solar') return READING_INFO_DRAFTS.solar;
  if (id === 'pmi') return READING_INFO_DRAFTS.pmi;
  if (id === 'soilmoist' && typeof hasDepthSoil === 'function' && state.vineyard.vintages.length === 1 && hasDepthSoil(state.vineyard.vintages[0])) return READING_INFO_DRAFTS.soilmoistProbes;
  const p = PANELS.find((x) => x.id === id); try { return typeof p?.info === 'function' ? p.info(THRESHOLDS) : p?.info || ''; } catch { return ''; }
}
const infoBtn = (text, label) => text ? `<button type="button" class="amb-info" data-info="${esc(text)}" aria-label="${esc(label)}">i</button>` : '';
function chartControls() {
  const id = state_.reading, r = READINGS.find((x) => x.id === id), c = controlState(rangesFor(id), rangeOf(id), windowFor(id));
  const nav = c.nav ? `<div class="periods amb-shift" aria-label="Move the window"><button data-shift="-1" ${c.nav.backDisabled ? 'disabled' : ''} aria-label="Previous period">‹</button><span class="amb-window" aria-live="polite">${esc(c.nav.label)}</span><button data-shift="1" ${c.nav.fwdDisabled ? 'disabled' : ''} aria-label="Next period">›</button><button data-shift="latest" ${c.nav.latestDisabled ? 'disabled' : ''}>LATEST</button></div>` : '';
  return `<div class="chart-controls"><div><label for="metric">READING</label><select id="metric">${READINGS.map((x) => `<option value="${x.id}" ${x.id === id ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>${infoBtn(readingInfo(id), `About ${r?.label || 'this reading'}`)}</div>${nav}<div class="periods" aria-label="Chart range">${c.ranges.map((b) => `<button data-period="${b.p}" aria-pressed="${b.pressed}" ${b.disabled ? 'disabled' : ''}>${b.p}</button>`).join('')}</div></div>`;
}
// Re-render one reading's engine panel after a range or offset change.
function rerenderReading(id) { if (SCOPED_RERENDER_SAFE.has(id)) rerenderPanel(id); else renderTab('vineyard'); }
// One state and one engine path for a reading's range and period, used by the
// dashboard chart and by EXPAND (so both always agree).
function setRange(id, p) { if (id === state_.reading) state_.range = p; if (rangeOf(id) === p) return; state.range[id] = p; rerenderReading(id); refreshVineyard(); }
// Item 7: a new Reading takes the chosen range (when it offers it), so switching never resets it.
function selectReading(id) {
  state_.reading = id; safeSet('amber.reading', id);
  if (rangesFor(id).includes(state_.range) && rangeOf(id) !== state_.range) { state.range[id] = state_.range; rerenderReading(id); }
  refreshVineyard();
}
// B4: one period back (-1) / forward (1), or 'latest'.
function shiftPeriod(id, how) {
  const w = windowFor(id); if (!w) return;
  state.scrollDays[id] = how === 'latest' ? 0 : shiftOffset(w.offset, w.range, Number(how), { maxBack: w.maxBack, minFwd: w.minFwd });
  rerenderReading(id); refreshVineyard();
}
const chartFoot = () => `<div class="chart-foot"><span id="climate-foot-label">${climateMode()} / ${yearLabel()} / ${rangeOf(state_.reading) || '—'}</span><button data-explain>EXPLAIN THIS READING ↗</button></div>`;
const telemetry = () => `<section class="telemetry-section" id="climate-signals"><div class="section-header"><h2><span class="amb-n"></span>CLIMATE SIGNALS</h2><div class="amb-head-tools"><button type="button" class="amb-expand-btn" data-expand aria-label="Expand: all readings on one page">EXPAND ↗</button>${modeBadge()}</div></div><div id="amb-tile-note" class="amb-tile-note">${tileNote()}</div><div class="metric-row">${cards()}</div>${chartControls()}<div id="climate-chart"></div><div id="amb-chart-foot">${chartFoot()}</div></section>`;
function vineyard() {
  return `<div id="amb-vy-heading">${heading('', 'Vineyard', '', selector())}</div><div id="amb-notices">${notices()}</div><div id="amb-season">${seasonMarkup(state.vineyard.vintages)}</div><section class="atlas-section atlas-preview-section" aria-labelledby="atlas-title"><div class="section-header"><div><h2 id="atlas-title"><span class="amb-n"></span>FIELD ATLAS</h2></div><a class="explore-atlas" href="#atlas">EXPLORE ATLAS <span>↗</span></a></div><div id="amb-atlas-preview-slot" class="amb-atlas-slot"></div></section>${telemetry()}<div id="amb-labour">${labour(state_.labourMode)}</div>`;
}
function numberSections() { let n = 0; $$('.amb-page[data-page="vineyard"] .amb-n').forEach((s) => { s.textContent = String(++n).padStart(2, '0') + ' / '; }); }
// Everything that depends on the selected vintage, refreshed in place (the
// atlas preview iframe is never touched). Off screen: marked dirty instead.
let vyDirty = false;
function refreshVineyard() {
  const page = pageEl('vineyard');
  if (!page || !page.firstChild) return;
  if (state_.page !== 'vineyard') { vyDirty = true; return; }
  vyDirty = false;
  if (!$('#vintage-picker')?.open) { $('#amb-vy-heading').innerHTML = heading('', 'Vineyard', '', selector()); bindSelector(onVintageChange); }
  else syncSelector($('#vintage-picker').closest('.vintage-control')); // open: keep it, but its label and boxes follow the selection
  $('#amb-season').innerHTML = seasonMarkup(state.vineyard.vintages);
  $('#amb-notices').innerHTML = notices();
  $('#climate-status').outerHTML = modeBadge();
  $('#amb-tile-note').innerHTML = tileNote();
  $('#climate-signals .metric-row').innerHTML = cards();
  $('.chart-controls').outerHTML = chartControls();
  $('#amb-chart-foot').innerHTML = chartFoot();
  bindChart(state_.reading);
  refreshLabour(true);
  bindVineyardControls(); numberSections();
}
// The labour panel keeps its height while a new vintage's figures load (no collapse).
function refreshLabour(skipBind) {
  const box = $('#amb-labour'); if (!box) return;
  const h = box.offsetHeight, html = labour(state_.labourMode), loading = /LOADING|…/.test(html);
  box.style.minHeight = loading && h ? h + 'px' : '';
  box.innerHTML = html;
  if (!skipBind) { bindVineyardControls(); numberSections(); }
}
window.AMBER_REFRESH_LABOUR = () => refreshLabour();
// Update in place: no scroll restore, no full re-render (renderTab, not renderTabPreserveScroll,
// whose delayed scrollTo would pull a user who keeps scrolling back to where they were).
function onVintageChange() { renderTab('vineyard'); refreshVineyard(); loadLabourCost().then(refreshLabour); }
function bindVineyardControls() {
  const metric = $('#metric'); if (metric) metric.onchange = (e) => selectReading(e.target.value);
  $$('.chart-controls [data-period]').forEach((b) => b.onclick = () => { if (!b.disabled) setRange(state_.reading, b.dataset.period); });
  $$('.chart-controls [data-shift]').forEach((b) => b.onclick = () => { if (!b.disabled) shiftPeriod(state_.reading, b.dataset.shift); });
  const exp = $('[data-expand]'); if (exp) exp.onclick = () => openExpand();
  const ex = $('[data-explain]'); if (ex) ex.onclick = () => explain(state_.reading);
  $$('[data-labour-mode]').forEach((b) => b.onclick = () => { state_.labourMode = b.dataset.labourMode; refreshLabour(); });
  $$('[data-dismiss-notice]').forEach((b) => b.onclick = () => { const v = Number(b.dataset.dismissNotice); if (vintageNoticeState[v]) vintageNoticeState[v].dismissed = true; document.querySelector(`#vintage-notice .vnotice[data-vintage="${v}"]`)?.remove(); $('#amb-notices').innerHTML = notices(); bindVineyardControls(); });
}
function mountVineyard() {
  pageEl('vineyard').innerHTML = vineyard();
  bindSelector(onVintageChange);
  bindSeason(() => { const s = $('#amb-season'); if (s) s.innerHTML = seasonMarkup(state.vineyard.vintages); });
  bindChart(state_.reading); bindVineyardControls(); numberSections();
  if (atlasReleased) mountPreview();
}

/* ---- winery ------------------------------------------------------------------------ */
function refreshWinery() { const page = pageEl('winery'); if (!page || !state_.mounted.has('winery')) return; page.innerHTML = wineryMarkup(); bindWinery(); }
function mountWinery() { state_.mounted.add('winery'); refreshWinery(); }

/* ---- atlas (the mockup's embed; lazy, mounted once) ---------------------------------- */
const ATLAS = '/amber/atlas/index.html';
let previewObserver = null, previewInView = true, atlasReleased = false;
function mountAtlas() { pageEl('atlas').innerHTML = `<section class="atlas-section dedicated-atlas" aria-labelledby="atlas-full-title"><div class="atlas-toolbar"><a class="back-dashboard" href="#vineyard" aria-label="Back to vineyard dashboard">← DASHBOARD</a><h2 id="atlas-full-title">FIELD ATLAS</h2></div><iframe id="estate-atlas" title="Interactive Mars Estate vineyard atlas and block inspector" src="${ATLAS}?embed=archive&view=full&layout=layers-controls-1" loading="eager"></iframe></section>`; }
function mountPreview() {
  const slot = $('#amb-atlas-preview-slot'); if (!slot || slot.firstChild) return;
  slot.innerHTML = `<iframe id="atlas-preview" title="Rotating vineyard overview; use Explore atlas for interactive controls" src="${ATLAS}?embed=archive&preview=1" tabindex="-1" loading="lazy"></iframe>`;
  const preview = $('#atlas-preview');
  previewObserver?.disconnect();
  previewObserver = new IntersectionObserver((entries) => { previewInView = entries[0].isIntersecting; preview.contentWindow?.postMessage({ type: 'mars-archive-command', action: 'preview-visible', visible: previewInView && state_.page === 'vineyard' }, location.origin); }, { threshold: 0 });
  previewObserver.observe(preview);
}
let atlasBlock = null;
window.addEventListener('message', (e) => {
  const preview = $('#atlas-preview'), full = $('#estate-atlas');
  const frame = [preview, full].find((f) => f && e.source === f.contentWindow); if (!frame || e.origin !== location.origin) return;
  const d = e.data, isPreview = frame === preview;
  if (d?.type === 'mars-atlas-ready' && isPreview) { frame.contentWindow.postMessage({ type: 'mars-archive-command', action: 'preview-rotation', rotating: !matchMedia('(prefers-reduced-motion: reduce)').matches }, location.origin); frame.contentWindow.postMessage({ type: 'mars-archive-command', action: 'preview-visible', visible: previewInView }, location.origin); }
  if (isPreview && d?.type === 'mars-atlas-height' && Number.isFinite(d.height)) frame.style.height = Math.max(320, Math.min(4000, d.height)) + 'px';
  // Selection: the atlas's record id -> our durable block id (B1-B3), for "Ask about this selection". No click-to-filter.
  if (!isPreview && d?.type === 'mars-atlas-selection') atlasBlock = blockForAtlasId(d.id)?.id ?? null;
  if (!isPreview && d?.type === 'mars-atlas-ask') { const b = atlasBlock && B(atlasBlock); askInPanel(() => cwOpenWin(), b ? `Tell me about ${b.label}` : 'Summarize the vineyard blocks'); }
});

/* ---- chat (the mockup's conversation; the engine's chat) ------------------------------- */
function mountChat() { pageEl('chat').appendChild($('#amb-chat-page')); }
// Ask now: open Ask Mars and send through the same path as pressing SEND
// (the Ask Mars view's send handler), once.
function askNow(q) {
  location.hash = 'chat';
  requestAnimationFrame(() => {
    chatDraft = q; chatSyncAllInputs();
    if (typeof chatBusy !== 'undefined' && chatBusy) return; // an answer is streaming: leave it in the box
    const send = $('#send'); if (!send.disabled) send.click();
  });
}
// B6: Explain / ask-about open the side panel (the engine's floating window,
// restyled) with the panel attached and send at once. One conversation is
// shared with the Ask Mars page.
function explain(id) { if (PANELS.find((x) => x.id === id)) askInPanel(() => cwAskAbout(id)); }
function askInPanel(open, q) {
  open(); wirePanel();
  if (q) { chatDraft = q; chatSyncAllInputs(); }
  if (typeof chatBusy !== 'undefined' && chatBusy) return; // an answer is streaming: leave the question in the box
  requestAnimationFrame(() => { const send = document.querySelector('#cw-win .chat-in .send:not(.amb-cw-stop)'); if (send && !send.disabled) send.click(); });
}
// Once the engine has built its window: its expand button goes to the Ask Mars page; add Stop.
let panelWired = false;
function wirePanel() {
  const win = document.querySelector('#cw-win'); if (!win || panelWired) return; panelWired = true;
  const exp = win.querySelector('[data-cw="expand"]'); if (exp) exp.onclick = () => { cwClose(false); location.hash = 'chat'; };
  const min = win.querySelector('[data-cw="min"]'); if (min) { min.setAttribute('aria-label', 'Close chat'); min.title = 'Close (Esc)'; } // shown as ✕ only (real.css)
  const stop = document.createElement('button'); stop.type = 'button'; stop.className = 'send amb-cw-stop'; stop.hidden = true; stop.textContent = 'STOP ■';
  stop.onclick = () => { if (chatBusy) chatBusy.ac.abort(); };
  win.querySelector('.chat-in').appendChild(stop);
}
// Four suggestions in the mockup's 2x2 start grid, same for customers and
// operators (docs/amber-ui-mapping.md, "Ask Mars suggestions"): the mockup's
// start questions in slots 1, 3 and 4; slot 2 replaces "Which residence is
// higher?" (no residence data) with an owner-approved question that passed a
// one-time chat check as a customer and as an operator (2026-11-21). A null
// slot would fall back to the engine's role-aware suggestion.
// Hidden once the conversation has questions.
export const START_SUGGESTIONS = ['Summarize the vineyard blocks', 'How much rain has fallen this vintage?', 'Explain the soil moisture reading', 'What does the winery show?'];
let suggestionGroups = [];
const origChips = window.renderChipPanel;
window.renderChipPanel = function (groups) { suggestionGroups = groups || []; const r = origChips.apply(this, arguments); paintSuggestions(); return r; };
function paintSuggestions() {
  const host = $('#amb-suggestions'); if (!host) return;
  const engine = suggestionGroups.map((g) => g.items?.[0]).filter(Boolean);
  for (const g of suggestionGroups) for (const s of g.items || []) if (!engine.includes(s)) engine.push(s);
  const picks = START_SUGGESTIONS.map((q) => q || engine.shift()).filter(Boolean);
  host.innerHTML = picks.slice(0, 4).map((s) => `<button type="button" data-suggest="${esc(s)}">${esc(s)}<span aria-hidden="true">↗</span></button>`).join('');
  host.querySelectorAll('[data-suggest]').forEach((b) => b.onclick = () => { if (!chatBusy) ask(b.dataset.suggest, { surface: 'tab', ctx: chatTabContext() }); });
  syncStop();
}
// Stop: the Send button becomes Stop while an answer streams (same style).
function syncStop() {
  const busy = typeof chatBusy !== 'undefined' && !!chatBusy; const s = $('#send'), st = $('#amb-stop');
  if (s && st) { s.hidden = busy; st.hidden = !busy; }
  const ws = document.querySelector('#cw-win .chat-in .send:not(.amb-cw-stop)'), wst = document.querySelector('#cw-win .amb-cw-stop');
  if (ws && wst) { ws.hidden = busy; wst.hidden = !busy; }
  // Item 5: the start (eyebrow, title, 2×2 suggestions) shows only before the first message.
  const st0 = $('#amb-chat-start'); if (st0) st0.hidden = typeof chatHasQuestions === 'function' && chatHasQuestions();
}
const origSync = window.chatSyncAllInputs;
window.chatSyncAllInputs = function () { const r = origSync.apply(this, arguments); syncStop(); return r; };
$('#amb-stop').addEventListener('click', () => { if (typeof chatBusy !== 'undefined' && chatBusy) chatBusy.ac.abort(); });
$('#chat-form').addEventListener('submit', (e) => { e.preventDefault(); $('#send').click(); });

/* ---- pages: mount once, then show/hide -------------------------------------------------- */
let scheduled = false;
// Whole-vintage tile figures land after the tiles are drawn: redraw only the tiles.
document.addEventListener('amber-tiles', () => requestAnimationFrame(() => { const row = $('#climate-signals .metric-row'); if (row && climateMode() !== 'LIVE') row.innerHTML = cards(); }));
onModel(() => { if (scheduled) return; scheduled = true; requestAnimationFrame(() => { scheduled = false; refreshVineyard(); }); });
// First screen done (index.html AMBER_FIRST_SCREEN): the overview tiles have arrived from the engine.
onModel(() => { if (Object.keys(model.tilesByVintage).length) window.AMBER_FIRST_SCREEN_RESOLVE?.(); });
function show(page) {
  if (!state_.mounted.has(page)) { ({ vineyard: mountVineyard, winery: mountWinery, chat: mountChat, atlas: mountAtlas })[page](); state_.mounted.add(page); }
  // A page being hidden keeps its last measured size (the atlas canvas never sees zero size).
  // A4: a hidden page keeps its size, and its atlas frames keep their exact pixel size
  // (any resize makes the atlas re-fit its camera); released when the page shows again.
  $$('.amb-page').forEach((el) => {
    const off = el.dataset.page !== page;
    if (off && !el.hidden) { el.style.setProperty('--amb-w', el.offsetWidth + 'px'); el.style.setProperty('--amb-h', el.offsetHeight + 'px'); el.querySelectorAll('iframe').forEach((f) => { f.dataset.ambKeep = JSON.stringify([f.style.width, f.style.height, f.style.flex]); f.style.width = f.clientWidth + 'px'; f.style.height = f.clientHeight + 'px'; f.style.flex = 'none'; }); }
    if (!off && el.hidden) el.querySelectorAll('iframe[data-amb-keep]').forEach((f) => { [f.style.width, f.style.height, f.style.flex] = JSON.parse(f.dataset.ambKeep); delete f.dataset.ambKeep; });
    el.hidden = off;
  });
  const plat = $('.platform'); plat.classList.toggle('atlas-mode', page === 'atlas'); plat.classList.toggle('chat-mode', page === 'chat');
  document.body.classList.toggle('amb-on-chat', page === 'chat');
  $$('#rail-navigation a').forEach((a) => { const on = a.dataset.p3Tab === page || (page === 'atlas' && a.dataset.p3Tab === 'vineyard'); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  document.title = 'Mars Telemetry'; // every page and state (owner, 2026-11-22)
  if (page === 'vineyard' && vyDirty) refreshVineyard();
  if (page === 'chat') { chatSyncViews(); const m = $('#chatlog'); m.scrollTop = chatHasQuestions() ? m.scrollHeight : 0; }
  const prev = $('#atlas-preview'); if (prev) prev.contentWindow?.postMessage({ type: 'mars-archive-command', action: 'preview-visible', visible: page === 'vineyard' && previewInView }, location.origin);
}
function mountShell() {
  app.innerHTML = shell() + accountDialog() + feedbackDialog();
  state_.mounted = new Set(); vyDirty = false;
  mountExpand({
    pick: (id) => { location.hash = 'vineyard'; selectReading(id); requestAnimationFrame(() => $('#climate-signals')?.scrollIntoView({ block: 'start' })); },
    setRange, shiftPeriod, onVintageChange, info: (id) => infoBtn(readingInfo(id), `About ${READINGS.find((x) => x.id === id)?.label || 'this reading'}`),
  });
  bindAccount();
  $('.rail-toggle')?.addEventListener('click', () => {
    sidebarCollapsed = !sidebarCollapsed;
    $('.platform').classList.toggle('rail-collapsed', sidebarCollapsed);
    const b = $('.rail-toggle'); b.textContent = sidebarCollapsed ? '☰' : '‹';
    b.setAttribute('aria-expanded', String(!sidebarCollapsed)); b.setAttribute('aria-label', sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'); b.title = b.getAttribute('aria-label');
    try { localStorage.setItem('mars-sidebar-collapsed', String(sidebarCollapsed)); } catch { /* per-viewer only */ }
  });
  $('.skip-link')?.addEventListener('click', (e) => { e.preventDefault(); $('#main-content').focus(); $('#main-content').scrollIntoView({ block: 'start' }); });
}
document.addEventListener('click', (e) => { const picker = $('#vintage-picker'); if (picker && !picker.contains(e.target)) picker.open = false; });
// "View climate signals" / "View comparison" (vintages.js) opens the expanded view (item 1).
document.addEventListener('amber-open-expand', () => openExpand());

/* ---- send feedback ---------------------------------------------------------------------------- */
function openFeedback() {
  const d = $('#feedback-dialog'); if (!d) return;
  const text = $('#feedback-text'), count = $('#feedback-count'), status = $('#feedback-status'), send = $('#feedback-send');
  const setStatus = (msg, kind = '') => { status.textContent = msg; status.dataset.kind = kind; };
  const counter = () => { count.textContent = `${text.value.length.toLocaleString('en-US')} / 2,000`; };
  if (d.dataset.sent === '1') { text.value = ''; d.dataset.sent = ''; }
  setStatus(''); send.disabled = false; send.textContent = 'Send'; counter();
  text.oninput = () => { counter(); if (status.dataset.kind === 'error') setStatus(''); };
  d.querySelectorAll('[data-close-feedback]').forEach((b) => b.onclick = () => d.close());
  $('#feedback-form').onsubmit = async (e) => {
    e.preventDefault();
    const message = text.value.trim();
    if (!message) { setStatus('Write a message first.', 'error'); text.focus(); return; }
    if (message.length > FEEDBACK_MAX) { setStatus('That is over 2,000 characters. Please shorten it.', 'error'); return; }
    send.disabled = true; send.textContent = 'Sending…'; setStatus('');
    const vs = state.vineyard?.vintages || [];
    const { error } = await sb.from('user_feedback').insert({ message, page: state_.page || null, vintage: vs.length ? Math.max(...vs) : null });
    send.disabled = false; send.textContent = 'Send';
    if (error) { setStatus(/rate limit/i.test(error.message) ? 'You have sent 5 messages in the last hour. Please try again later.' : 'Could not send your feedback. Please try again.', 'error'); return; }
    d.dataset.sent = '1'; text.value = ''; counter(); setStatus('Thanks, we got it.', 'ok');
  };
  d.onclose = () => $('.account-trigger')?.focus();
  d.showModal(); text.focus();
}

/* ---- account (the mockup's menu; the engine's actions) ------------------------------------ */
function bindAccount() {
  const trigger = $('.account-trigger'), menu = $('#account-options'), dialog = $('#account-dialog'); if (!trigger) return;
  const close = () => { menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); };
  trigger.onclick = () => { menu.hidden = !menu.hidden; trigger.setAttribute('aria-expanded', String(!menu.hidden)); };
  menu.querySelectorAll('[data-account]').forEach((button) => button.onclick = async () => {
    close();
    const k = button.dataset.account;
    if (k === 'signout') { $('#signout').click(); return; }
    if (k === 'password') { $('#menu-password').click(); return; }
    if (k === 'admin') { $('#menu-queue').click(); return; }
    if (k === 'feedback') { openFeedback(); return; }
    if (k === 'terms' || k === 'privacy') { window.open('/' + k, '_blank', 'noopener'); return; }
    const { data } = await sb.auth.getUser();
    $('#account-title').textContent = 'Profile';
    $('#account-message').innerHTML = `${esc($('.menu-name')?.textContent || '–')}<br>${esc($('.menu-role')?.textContent || '')}<br>${esc(data?.user?.email || '')}`;
    dialog.showModal();
  });
  dialog.querySelectorAll('[data-close-account]').forEach((b) => b.onclick = () => dialog.close());
  dialog.addEventListener('close', () => trigger.focus());
  trigger.onkeydown = (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); menu.hidden = false; trigger.setAttribute('aria-expanded', 'true'); menu.querySelector(e.key === 'ArrowDown' ? 'button' : 'button:last-child').focus(); } };
  $('.rail-account').onkeydown = (e) => { if (e.key === 'Escape') { close(); trigger.focus(); } if (menu.contains(e.target) && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) { e.preventDefault(); const items = [...menu.querySelectorAll('button')], i = items.indexOf(e.target); items[e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus(); } };
}
document.addEventListener('click', (e) => { if (!e.target.closest('.rail-account')) { const m = $('#account-options'); if (m) m.hidden = true; $('.account-trigger')?.setAttribute('aria-expanded', 'false'); } });

/* ---- routing: the mockup's hashes; the engine's tabs ---------------------------------------- */
function engineTab(tab) { const b = document.querySelector(`#amb-engine .tab[data-tab="${tab}"]`); if (b && !b.classList.contains('on')) b.click(); }
function route() {
  const h = location.hash.slice(1);
  state_.page = [...pages, 'atlas'].includes(h) ? h : 'vineyard';
  engineTab(state_.page === 'atlas' ? 'vineyard' : state_.page);
  show(state_.page);
  requestAnimationFrame(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
}
window.addEventListener('hashchange', () => { if (shown) route(); });

/* ---- boot: when the engine shows the dashboard ---------------------------------------------- */
const booted = () => typeof dashboardBooted !== 'undefined' && dashboardBooted;
let shown = false;
new MutationObserver(() => {
  const on = $('.wrap').style.display !== 'none' && booted();
  if (on && !shown) {
    shown = true;
    getCurrentUserRole().then((r) => {
      state_.role = r;
      if (!$('.platform')) mountShell();
      route();
      loadProductionNotes(() => { const s = $('#amb-season'); if (s) s.innerHTML = seasonMarkup(state.vineyard.vintages); refreshWinery(); });
      maybeStartup($('.menu-name')?.textContent?.trim() || '', r);
      // The atlas preview loads only after the dashboard's own data has rendered.
      const later = window.requestIdleCallback || ((f) => setTimeout(f, 400));
      later(() => { atlasReleased = true; if (state_.mounted.has('vineyard')) mountPreview(); }, { timeout: 2500 });
    });
  }
  // Dashboard hidden. Signed out (sign-in or no-access screen): drop
  // everything this user's session rendered. Admin screens: keep it mounted.
  if (!on && shown) {
    shown = false;
    if ($('#auth-view').classList.contains('on') || $('#pending-view').classList.contains('on')) { $('#amb-parking').appendChild($('#amb-chat-page')); app.innerHTML = ''; }
  }
}).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['style', 'class'] });

/* ---- B2/B3 info tooltips: hover, focus or tap; Escape closes ------------------ */
const tip = document.createElement('div'); tip.className = 'chart-tooltip amb-info-tip'; tip.setAttribute('role', 'tooltip'); tip.id = 'amb-info-tip'; tip.hidden = true; document.body.appendChild(tip);
let tipFor = null;
function showInfo(btn) { tipFor = btn; tip.textContent = btn.dataset.info; tip.hidden = false; btn.setAttribute('aria-describedby', 'amb-info-tip'); const r = btn.getBoundingClientRect(); const w = Math.min(340, innerWidth - 24); tip.style.width = w + 'px'; tip.style.left = Math.max(12, Math.min(innerWidth - w - 12, r.left)) + 'px'; tip.style.top = (r.bottom + 8 + scrollY) + 'px'; }
function hideInfo() { tip.hidden = true; if (tipFor) tipFor.removeAttribute('aria-describedby'); tipFor = null; }
document.addEventListener('mouseover', (e) => { const b = e.target.closest?.('[data-info]'); if (b) showInfo(b); });
document.addEventListener('mouseout', (e) => { if (e.target.closest?.('[data-info]') && tipFor && !tipFor.matches(':focus')) hideInfo(); });
document.addEventListener('focusin', (e) => { const b = e.target.closest?.('[data-info]'); if (b) showInfo(b); });
document.addEventListener('focusout', (e) => { if (e.target.closest?.('[data-info]')) hideInfo(); });
document.addEventListener('click', (e) => { const b = e.target.closest?.('[data-info]'); if (b) { if (tipFor === b && !tip.hidden) hideInfo(); else showInfo(b); } else if (!tip.hidden) hideInfo(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !tip.hidden) hideInfo(); });

bindSignin();
startUpdateCheck();
// Hooks for scripts/amber-values.mjs and amber-browser-check.mjs.
window.__amberView = { model, readingIds: READINGS.map((r) => r.id), wineryValues, labourStrip: labourStripValues, page: () => state_.page,
  // Wind direction (browser-check group wind, P3 frontend.amber.wind_compass): the latest direction shown, bucket i's circular mean.
  windState, windBucketDir,
  // Several vintages (scripts/amber-browser-check.mjs, group multivintage): select a set as the picker
  // does, then read which vintages a reading draws and which it notes as having no data.
  selectVintages: (vs) => { state.vineyard.vintages = vs.map(Number); onVintageChange(); },
  readingVintages: (id) => { const e = model.panels[id], v = readingView(id, 800); return { status: e?.status ?? null, empty: !!v.state, state: v.state ? v.state.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : null, drawn: v.state ? [] : seriesFor(id).map((s) => parseInt(s.year, 10)).filter((y) => y > 1900 && !(v.html || '').includes(`data-vintage-blank="${y}"`)), missing: missingVintages(id), noted: [...(v.html || '').matchAll(/data-vintage-missing="(\d{4})"/g)].map((m) => Number(m[1])), blank: [...(v.html || '').matchAll(/data-vintage-blank="(\d{4})"/g)].map((m) => Number(m[1])), blankText: [...(v.html || '').matchAll(/data-vintage-blank="\d{4}"[^>]*>([^<]*)</g)].map((m) => m[1]) , labels: (() => { const d = document.createElement('div'); d.innerHTML = v.html || ''; return [...seriesFor(id).map((x) => String(x.year)), ...[...d.querySelectorAll('.vintage-legend > span, .amb-depth-label')].map((x) => x.textContent.trim())]; })() }; },
  // The end marker as rendered (P3 frontend.latest.consistent, amber-browser-check): each ring's
  // value and time, by the engine set it belongs to, and the newest point's tooltip lead line.
  // null for a placeholder or the per-block probe view (its lines are blocks, not the chip's series).
  endMarkers: (id) => {
    const v = readingView(id, 800); if (v.state || v.plots?.[0]?.cls === 'amb-depth') return null;
    const sets = model.panels[id]?.charts?.[model.panels[id].charts.length - 1]?.sets || [];
    const box = document.createElement('div'); box.style.cssText = 'position:fixed;left:-9999px;top:0;width:800px'; box.innerHTML = v.html; document.body.appendChild(box);
    try {
      bindReading(box, id, v, 800); box.querySelector('svg.vintage-chart')?.dispatchEvent(new FocusEvent('focus'));
      return { digits: v.digits, markers: [...box.querySelectorAll('.amb-latest')].map((g) => ({ name: sets[Number(g.dataset.latestSeries)]?.name ?? 'bar', v: Number(g.dataset.latestV), t: g.dataset.latestT })), lead: box.querySelector('[data-latest-lead]')?.textContent ?? null };
    } finally { box.remove(); }
  },
  labourVintages: () => ({ rows: [...new Set([...document.querySelectorAll('#amb-labour .labour-year')].map((n) => Number(n.dataset.labourYear)))], noted: [...document.querySelectorAll('#amb-labour [data-vintage-missing]')].map((n) => Number(n.dataset.vintageMissing)), placeholder: document.querySelector('#amb-labour .amb-placeholder')?.textContent ?? null, loading: !!document.querySelector('#amb-labour .micro') }),
  cards: () => [...document.querySelectorAll('.amb-page[data-page="vineyard"] .metric-row > div')].map((d) => ({ label: d.querySelector(':scope > span')?.textContent, values: [...d.querySelectorAll('.vintage-card-values b')].map((b) => b.childNodes[0]?.textContent?.trim()) })),
  vintageText: () => ({ picker: $('#vintage-selection')?.textContent, season: $('.season-overview .eyebrow')?.textContent, stage: $('.season-identity h2')?.childNodes[0]?.textContent, countdown: $('.season-countdown')?.textContent.replace(/\s+/g, ' ').trim(), caption: $('#climate-caption')?.textContent, foot: $('#climate-foot-label')?.textContent, legend: $('.telemetry-section .vintage-legend')?.textContent, labour: $('.labour-comparison-caption')?.textContent }) };
window.AMBER_READY_RESOLVE?.();
