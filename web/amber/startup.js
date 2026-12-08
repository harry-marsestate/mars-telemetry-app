// The mockup's startup console (design/amber-mockup/amber/startup.js), shown
// only after a fresh sign-in, never on a session restore, skippable (Enter,
// Escape, click). The dashboard is already loading underneath.
//
// Pacing is the mockup's, line for line (owner, 2026-11-22):
//   - five stages of 12, 10, 11, 14 and 10 lines (57), each opening with a
//     command line; the first line at 280 ms;
//   - in a stage, the first line alone, the next after 220-420 ms, then bursts
//     of 1-4 lines every 35-135 ms;
//   - 260-540 ms between stages (750 ms after the second);
//   - the log scrolls as it grows, so it descends to the bottom of the screen
//     (on a screen taller than the mockup's 57 lines, decorative rows are added
//     so the last line still reaches the bottom);
//   - the closing line prints when the sequence has finished AND the dashboard
//     has loaded (at most MAX_WAIT_MS after the start), and the screen closes
//     800 ms later, as the mockup's onReady.
// Reduced motion: every line at once (no animation), closing when the dashboard is ready.
//
// Standing rule: nothing here states anything untrue. Every line is one of:
//   real  -- true of this session when printed: who is signed in, the account
//            role, the vintages on record, each dashboard panel's status as the
//            engine reports it at that moment, and the panels-ready count;
//   decor -- a pattern row (addresses and dots) that asserts nothing.
// Every line carries data-kind="real" or "decor" (checked by
// scripts/amber-browser-check.mjs, "startup shows no fabricated lines" and --only startuplines).
import { model } from './capture.js';

const KEY = 'amber.freshSignIn';
// Set when a sign-in is started from this page (form, code, Google return).
export const markFreshSignIn = () => { try { sessionStorage.setItem(KEY, '1'); } catch { /* no storage: no startup screen */ } };
const takeFresh = () => { try { const v = sessionStorage.getItem(KEY); sessionStorage.removeItem(KEY); return v === '1'; } catch { return false; } };

// The mockup's numbers (startStartup): stage sizes and timings, in ms.
export const MOCKUP = { stages: [12, 10, 11, 14, 10], firstAt: 280, secondLine: [220, 420], burstGap: [35, 135], burstLines: [1, 4], stageGap: [260, 540], afterSecondStage: 750, closeAfterReady: 800 };
const MAX_WAIT_MS = 12000;
const STATUS = { rendering: 'loading', ok: 'ready', placeholder: 'no data for this selection', empty_view: 'no reading in this view', error: 'unavailable' };
const panelTitle = (id) => { try { return (typeof PANELS !== 'undefined' && PANELS.find((p) => p.id === id)?.title) || id; } catch { return id; } };
const dots = (label, width = 30) => `${label} ${'.'.repeat(Math.max(2, width - label.length))}`;
const hex = (n) => '0x' + n.toString(16).toUpperCase().padStart(8, '0');
// Decorative rows: addresses and dots only (no words, no numbers that count anything).
export const decorLine = (i) => { const a = 0x00a00000 + i * 0x40; return `${hex(a)}  ${'· '.repeat(4 + (i * 7) % 9)}${hex(a + 0x3f)}`; };
const vineyardPanels = () => { try { return PANELS.filter((p) => p.tab === 'vineyard').map((p) => p.id).filter((id) => model.panels[id]); } catch { return Object.keys(model.panels); } };
const panelLine = (id) => () => { const s = STATUS[model.panels[id]?.status]; return s ? [s === 'ready' ? 'ok' : s === 'unavailable' ? 'note' : 'dim', 'real', `${dots('panel ' + panelTitle(id))} ${s}`] : null; };
export const appReady = () => { const ids = vineyardPanels(); return ids.length > 0 && ids.every((id) => model.panels[id]?.status && model.panels[id].status !== 'rendering'); };

// The five stages: real lines first (computed when printed), decorative rows to the mockup's size.
export function stagesFor({ who = '', role = '', vintages = [], current = null, extra = 0 } = {}) {
  const v = [...vintages].sort((a, b) => a - b), ids = vineyardPanels();
  const fill = (lines, n, from) => { const out = [...lines]; let k = from; while (out.length < n) { const i = k++; out.push(() => ['dim', 'decor', decorLine(i)]); } return out.slice(0, Math.max(n, lines.length)); };
  const fixed = (l) => () => l;
  const s1 = [fixed(['cmd', 'real', 'root@mars:~# open /estate/telemetry']), fixed(['dim', 'real', 'Mars Estate · Howell Mountain']), fixed(['ok', 'real', `[  OK  ] Signed in${who ? ' as ' + who : ''}.`]),
    ...(role ? [fixed(['info', 'real', `account role: ${role}`])] : []), ...(v.length ? [fixed(['info', 'real', `vintages on record: ${v[0]}–${v[v.length - 1]}${current ? ` (current ${current})` : ''}`])] : [])];
  const s2 = [fixed(['cmd', 'real', 'root@mars:~# load vineyard dashboard']), ...ids.slice(0, 9).map(panelLine)];
  const s3 = [fixed(['cmd', 'real', 'root@mars:~# load vineyard dashboard --remaining']), ...ids.slice(9).map(panelLine)];
  const s4 = [fixed(['cmd', 'real', 'root@mars:~# list vintages']), ...[...v].reverse().map((y) => fixed(['info', 'real', `vintage ${y}${y === current ? ' · current' : ''}`]))];
  const s5 = [fixed(['cmd', 'real', 'root@mars:~# open vineyard']), () => { const all = vineyardPanels(), done = all.filter((id) => model.panels[id]?.status && model.panels[id].status !== 'rendering').length; return ['info', 'real', `panels loaded: ${done} of ${all.length}`]; }];
  const [n1, n2, n3, n4, n5] = MOCKUP.stages;
  return [fill(s1, n1, 0), fill(s2, n2, 20), fill(s3, n3, 40), fill(s4, n4 + extra, 60), fill(s5, n5, 120)];
}

export function maybeStartup(who, role = '') {
  if (!takeFresh()) return;
  const root = document.createElement('main');
  root.className = 'computer-startup amb-startup-overlay';
  root.setAttribute('aria-label', 'Mars Estate telemetry startup');
  root.innerHTML = `<div class="computer-console-label">SYSTEM CONSOLE / STDOUT</div><div class="computer-log" data-boot-log aria-hidden="true"></div><span class="sr-only" role="status" aria-live="polite">Opening the dashboard. Press Enter to skip.</span><form id="terminal-entry"><button type="submit" class="terminal-enter computer-enter" aria-label="Skip and open the dashboard"><span class="computer-prompt">MARS:~#</span> <span data-boot-entry>PRESS ENTER TO SKIP</span> <span class="computer-caret" aria-hidden="true">█</span></button></form>`;
  document.body.appendChild(root);
  const log = root.querySelector('[data-boot-log]'), start = performance.now(), timers = [];
  const later = (fn, ms) => timers.push(setTimeout(fn, ms));
  const close = () => { timers.forEach(clearTimeout); root.remove(); window.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); close(); } };
  window.addEventListener('keydown', onKey, true);
  root.querySelector('#terminal-entry').addEventListener('submit', (e) => { e.preventDefault(); close(); });
  root.querySelector('.terminal-enter').focus({ preventScroll: true });
  const append = (make) => {
    const l = typeof make === 'function' ? make() : make; if (!l) return;
    const [cls, kind, text] = l;
    const line = document.createElement('div'); line.className = 'computer-logline ' + cls; line.dataset.kind = kind; line.dataset.t = String(Math.round(performance.now() - start));
    const stamp = document.createElement('span'); stamp.className = 'computer-timestamp'; stamp.textContent = '[' + ((performance.now() - start) / 1000).toFixed(3).padStart(8, '0') + ']';
    const c = document.createElement('span'); c.textContent = text; line.append(stamp, c); log.append(line); log.scrollTop = log.scrollHeight;
  };
  // Lines that fit on this screen: on a screen taller than the mockup's 57 lines, more decorative rows.
  const probe = document.createElement('div'); probe.className = 'computer-logline'; probe.textContent = 'x'; log.append(probe);
  const lineH = probe.getBoundingClientRect().height || 22; probe.remove();
  const total = MOCKUP.stages.reduce((a, b) => a + b, 0) + 1, extra = Math.max(0, Math.floor(log.clientHeight / lineH) - total + 1);
  const stages = stagesFor({ who, role, vintages: typeof VINTAGES !== 'undefined' ? [...VINTAGES] : [], current: typeof CURRENT !== 'undefined' ? CURRENT : null, extra });
  let finished = false;
  const ready = () => {
    append(['ready', 'real', 'WELCOME TO THE ESTATE.']);
    root.dataset.ready = 'true'; root.querySelector('[data-boot-entry]').textContent = 'OPENING VINEYARD…';
    later(close, MOCKUP.closeAfterReady);
  };
  // The closing line waits for the dashboard (every vineyard panel past "loading"), at most MAX_WAIT_MS.
  const whenReady = () => { if (appReady() || performance.now() - start >= MAX_WAIT_MS) ready(); else later(whenReady, 100); };
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { stages.flat().forEach(append); finished = true; whenReady(); return; }
  const rnd = ([a, b]) => a + Math.random() * (b - a);
  function stageAt(index) {
    const stage = stages[index]; if (!stage) { finished = true; whenReady(); return; }
    let i = 0;
    const burst = () => {
      const count = i === 0 ? 1 : MOCKUP.burstLines[0] + Math.floor(Math.random() * MOCKUP.burstLines[1]);
      for (let k = 0; k < count && i < stage.length; k++) append(stage[i++]);
      if (i < stage.length) later(burst, i === 1 ? rnd(MOCKUP.secondLine) : rnd(MOCKUP.burstGap));
      else later(() => stageAt(index + 1), index === 1 ? MOCKUP.afterSecondStage : rnd(MOCKUP.stageGap));
    };
    burst();
  }
  later(() => stageAt(0), MOCKUP.firstAt);
}
