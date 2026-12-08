// archive/classic-ui/index.html: the customers' 2025 vintage notice (VINTAGE_NOTICES), the
// stage strip's title for a historical selection (vineyardStageTitle, on the
// shared vintage rule), and the block map as information only (no filter).
//
//   node --test tests/dashboard-2025-notice-map.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { HTML } from './helpers/chat-harness.mjs';
import { decl } from '../scripts/build-dashboard-guide.mjs';

const fnSrc = (name) => {
  const a = HTML.indexOf(`function ${name}(`);
  assert.ok(a > -1, `${name} not found`);
  let i = HTML.indexOf('{', a), depth = 0;
  for (; i < HTML.length; i++) { if (HTML[i] === '{') depth++; else if (HTML[i] === '}' && --depth === 0) break; }
  return HTML.slice(a, i + 1);
};
const run = (src, ctx = {}) => { vm.createContext(ctx); vm.runInContext(src, ctx); return ctx; };

// ── 2025 notice ────────────────────────────────────────────────────────────
const N = run(`${decl('VINTAGE_NOTICES')}\n${fnSrc('vintageNoticeStep')}\nthis.VINTAGE_NOTICES=VINTAGE_NOTICES; this.step=vintageNoticeStep;`);
const customer = () => { const st = {}; return { st, show: (vs) => [...N.step(st, vs, false)], dismiss: (v) => { st[v].dismissed = true; } }; };

test('2025 has a notice, with the agreed meaning', () => {
  const t = N.VINTAGE_NOTICES[2025];
  assert.match(t, /did not produce a 2025 flagship Estate Cabernet Sauvignon/);
  assert.match(t, /smoke taint/);
  assert.match(t, /highest standards/);
  assert.match(t, /completeness and consistency/);
  assert.deepEqual(Object.keys(N.VINTAGE_NOTICES), ['2025']);
});

test('shows when 2025 is selected, alone or in a comparison; not otherwise', () => {
  assert.deepEqual(customer().show([2026]), []);
  assert.deepEqual(customer().show([2025]), [2025]);       // also: a reload / new session opening on 2025
  assert.deepEqual(customer().show([2023, 2025]), [2025]);
  assert.deepEqual(customer().show([2023, 2024, 2026]), []);
});

test('dismiss hides it while 2025 stays selected (re-renders, tab switches, other vintages added)', () => {
  const c = customer();
  assert.deepEqual(c.show([2026]), []);
  assert.deepEqual(c.show([2025]), [2025]);
  c.dismiss(2025);
  assert.deepEqual(c.show([2025]), []);          // tab switch / live re-render
  assert.deepEqual(c.show([2024, 2025]), []);    // 2025 still selected
});

test('reappears every time 2025 goes from not selected to selected', () => {
  const c = customer();
  c.show([2025]); c.dismiss(2025);
  assert.deepEqual(c.show([2024]), []);
  assert.deepEqual(c.show([2025]), [2025]);
  c.dismiss(2025);
  assert.deepEqual(c.show([2025, 2026]), []);
  assert.deepEqual(c.show([2026]), []);
  assert.deepEqual(c.show([2026, 2025]), [2025]);
});

test('operators never see it', () => {
  const st = {};
  for (const vs of [[2025], [2024, 2025], [2026], [2025]]) assert.deepEqual([...N.step(st, vs, true)], []);
});

test('page wiring: a status region above the filters, vineyard only, cleared per user, calm style', () => {
  assert.match(HTML, /<section class="view on" id="view-vineyard">\s*<div id="vintage-notice" role="status"><\/div>\s*<div class="filters" id="f-vineyard">/);
  assert.match(fnSrc('renderTab'), /if\(tab==='vineyard'\) renderVintageNotices\(c\.vintages, isOperator\);/);
  const r = fnSrc('renderVintageNotices');
  assert.match(r, /<button type="button" class="vn-x" aria-label="Dismiss the \$\{v\} vintage notice">/);
  assert.match(r, /aria-hidden="true"/);
  assert.match(fnSrc('resetUserDom'), /resetVintageNotices\(\);/);
  const css = HTML.split('\n').filter((l) => /^\s*\.(vnotice|vn-)/.test(l)).join('\n');
  assert.ok(css.length > 0);
  assert.doesNotMatch(css, /--alert|--warn|animation|red\b/);
});

// ── stage strip title on the shared vintage rule ───────────────────────────
// The page's own clock + rule, with the localhost ?test_now= override (the
// production host ignores it), so CURRENT is exactly what the page computes.
const TEST_NOW_SRC = HTML.match(/^const TEST_NOW = [^;]*;/m)?.[0];   // two lines; decl() would stop at the first
assert.match(TEST_NOW_SRC ?? '', /get\('test_now'\) : null;$/);
const pageAt = (iso) => run(
  [TEST_NOW_SRC, ...['TEST_OFFSET_MS', 'appNow', 'pacificYearMonth', 'harvestVintage', 'CURRENT', 'vineyardStageTitle'].map(decl)].join('\n')
    + '\nthis.CURRENT=CURRENT; this.title=vineyardStageTitle;',
  { location: { hostname: 'localhost', search: `?test_now=${encodeURIComponent(iso)}` }, URLSearchParams });

test('current vintage only: the existing title', () => {
  // Vintage = Nov 1 - Oct 31: on 2026-11-12 the current vintage is 2027.
  const p = pageAt('2026-11-12T10:00:00-08:00');
  assert.equal(p.CURRENT, 2027);
  assert.equal(p.title([2027], p.CURRENT), 'Where we are in this vintage');
});

test('historical vintage (or a comparison) names the current vintage', () => {
  const p = pageAt('2026-11-12T10:00:00-08:00');
  assert.equal(p.title([2024], p.CURRENT), 'Where we are in the 2027 vintage');
  assert.equal(p.title([2026], p.CURRENT), 'Where we are in the 2027 vintage');
  assert.equal(p.title([2024, 2027], p.CURRENT), 'Where we are in the 2027 vintage');
});

test('fake clock: Oct 31 2026 -> 2026, Nov 1 2026 -> 2027 (Pacific), Jan 1 no change, historical vintage selected', () => {
  const oct31 = pageAt('2026-10-31T23:59:00-07:00');
  assert.equal(oct31.CURRENT, 2026);
  assert.equal(oct31.title([2024], oct31.CURRENT), 'Where we are in the 2026 vintage');
  const utcNov1 = pageAt('2026-11-01T05:00:00Z');   // still Oct 31 in Napa
  assert.equal(utcNov1.title([2024], utcNov1.CURRENT), 'Where we are in the 2026 vintage');
  const nov1 = pageAt('2026-11-01T00:01:00-07:00');
  assert.equal(nov1.CURRENT, 2027);
  assert.equal(nov1.title([2024], nov1.CURRENT), 'Where we are in the 2027 vintage');
  assert.equal(nov1.title([2027], nov1.CURRENT), 'Where we are in this vintage');
  const jan1 = pageAt('2027-01-01T00:01:00-08:00');
  assert.equal(jan1.CURRENT, 2027);
});

test('the strip passes the selection and CURRENT (no hardcoded year)', () => {
  assert.match(fnSrc('vineyardStagePanel'), /\$\{vineyardStageTitle\(vintages, CURRENT\)\}/);
  assert.match(fnSrc('renderTab'), /vineyardStagePanel\(appNow\(\), c\.vintages\)/);
  assert.doesNotMatch(fnSrc('vineyardStageTitle'), /20\d\d/);
});

// ── block map: information only ────────────────────────────────────────────
test('the map neither reads nor writes the block selection', () => {
  const m = fnSrc('renderMap');
  assert.match(m, /^function renderMap\(box\)\{/);
  for (const bad of [/\bclick\b/, /keydown/, /state\[/, /\.blocks\b/, /rerenderVineyardBlocks/, /renderTabPreserveScroll/, /role="button"/, /\bsel\b/, /\bdim\b/]) {
    assert.doesNotMatch(m, bad, String(bad));
  }
  assert.match(HTML, /The block map is informational for now \(richer soil analysis is planned/);
});

test('hover, tap and keyboard focus all show the same details', () => {
  const m = fnSrc('renderMap');
  for (const ev of ['pointermove', 'pointerleave', 'pointerup', 'focus', 'blur']) assert.match(m, new RegExp(`addEventListener\\('${ev}'`), ev);
  assert.match(m, /tabindex="0"/);
  assert.doesNotMatch(m, /'mouse(move|leave)'/);   // emulated after a tap: would hide a tapped tip
  assert.equal((m.match(/blockTipHtml\(b\)/g) || []).length, 3);
});

test('no pointer cursor or selected/dimmed styling left', () => {
  assert.doesNotMatch(HTML, /\.blk\{cursor:pointer|\.blk\.dim|\.blk\.sel/);
  assert.doesNotMatch(HTML, /click a block to filter/);
});

test('the block filter beside the vintage selector is still the one writer, and still re-renders', () => {
  const writers = [...HTML.matchAll(/\bst\.blocks\s*=/g)].map((x) => x.index);
  const f = HTML.indexOf('function renderFilters('), fEnd = f + fnSrc('renderFilters').length;
  assert.ok(writers.length > 0 && writers.every((i) => i > f && i < fEnd), 'only renderFilters writes st.blocks');
  assert.match(fnSrc('renderFilters'), /if\(tab==='vineyard'\) rerenderVineyardBlocks\(\);/);
  const r = fnSrc('rerenderVineyardBlocks');
  assert.doesNotMatch(r, /'map'/);
  assert.match(r, /renderFilters\('vineyard'\)/);
  assert.match(r, /p\.sect==='soil'/);
});
