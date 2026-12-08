// Amber's data adapter. The engine (engine/engine.js, generated from classic)
// renders every panel Amber needs into a hidden host, with all of classic's
// data rules. This module records what the engine draws: every chart entry it
// reports (panelHook: line, bar, and the custom wind/solar renderers), the
// labour bars, each panel's status (ok / placeholder / empty_view), its source
// subtitle and coverage note, and the overview tiles. Amber's mockup renderers
// read only this model, so the values Amber shows are the values classic shows.
// A tab render resets its panels first; a placeholder clears any series; draws
// into panels a newer render has replaced are ignored.

export const model = { panels: {}, tilesByVintage: {} };
const listeners = new Set();
export const onModel = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
let scheduled = false;
const emit = () => { if (scheduled) return; scheduled = true; queueMicrotask(() => { scheduled = false; listeners.forEach((f) => { try { f(model); } catch (e) { console.error('amber model listener', e); } }); }); };

// missing: selected vintages the engine left out because they have no data
// (patch multi-vintage-panel-vintages); Amber notes them, never zero-fills them.
const fresh = (extra = {}) => ({ status: 'rendering', charts: [], bars: {}, empties: {}, reason: null, missing: [], ...extra });
const idOf = (box) => box?.closest?.('[data-panel-id]')?.dataset.panelId || null;
const entry = (id) => (model.panels[id] ||= fresh());
// Called by app.js at the start of each tab render (engine layout hook).
export function resetPanels(ids) { ids.forEach((id) => { model.panels[id] = fresh(); }); emit(); }

function wrap(name, make) {
  const orig = window[name];
  if (typeof orig !== 'function') { console.warn('amber capture: engine function missing', name); return; }
  window[name] = make(orig);
}

export function installCapture() {
  wrap('panelStatus', (orig) => function (id, status, extra) {
    const r = orig.apply(this, arguments);
    if (status === 'rendering') model.panels[id] = fresh({ range: extra?.range ?? null, vintage: extra?.vintage ?? null, missing: (extra?.missing || []).map(Number) });
    else {
      const e = entry(id);
      e.status = status;
      if (extra?.reason) e.reason = extra.reason;
      if (extra?.vintage != null) e.vintage = extra.vintage;
      if (status === 'placeholder') { e.charts = []; e.bars = {}; } // nothing is drawn for a placeholder
    }
    emit();
    return r;
  });
  // Every chart a panel draws reports here first (lineChart, barChart, custom renderers).
  wrap('panelHook', (orig) => function (box, ent) {
    const r = orig.apply(this, arguments);
    const id = idOf(box);
    // grouped: several vintages as grouped bars (precipitation compare); one set per vintage, like line.
    if (id && box.isConnected && ent && (ent.kind === 'line' || ent.kind === 'bar' || ent.kind === 'grouped')) {
      entry(id).charts.push(ent.kind === 'bar' ? { kind: 'bar', sets: [{ name: null, pts: ent.pts }] } : { kind: ent.kind, sets: ent.sets.map((s) => ({ name: s.name, pts: s.pts })) });
      emit();
    }
    return r;
  });
  // Labour sections are filled before they are attached to the panel: tag
  // each with its panel entry and vintage when its render starts.
  for (const [fn, id] of [['renderLabHoursVintage', 'labhours'], ['renderLabCostVintage', 'labcost']]) {
    wrap(fn, (orig) => function (box, v) { if (box) { box.dataset.ambVintage = String(v); box.__ambEntry = entry(id); } return orig.apply(this, arguments); });
  }
  wrap('labourBarList', (orig) => function (box, rows, opts = {}) {
    const sec = box?.closest?.('[data-amb-vintage]') || box, e = sec?.__ambEntry;
    if (e) { e.bars[sec.dataset.ambVintage] = rows.map((r) => ({ label: r.lbl, value: r.v })); e.unit = opts.unit ?? null; e.dec = opts.dec ?? 0; emit(); }
    return orig.apply(this, arguments);
  });
  // Overview tiles, kept per vintage (realtime updates for the live vintage
  // must not overwrite a historical view), with the comparison vintage's raw
  // values that classic uses for its "vs" deltas.
  wrap('formatVineyardTiles', (orig) => function (cur, prev, other) {
    const tiles = orig.apply(this, arguments);
    if (cur?.vintage != null) { model.tilesByVintage[cur.vintage] = { tiles, prev: prev ?? null, other: other ?? null }; emit(); }
    return tiles;
  });
}

// After a render settles: read what the engine wrote as text (subtitle with
// its role-aware source label, unit, coverage note, placeholder sentence).
export function harvestText(host) {
  host.querySelectorAll('.panel[data-panel-id]').forEach((p) => {
    const e = model.panels[p.dataset.panelId];
    if (!e) return;
    const t = (s) => p.querySelector(s)?.textContent?.replace(/\s+/g, ' ').trim() || null;
    e.title = t('.p-ttl'); e.unitText = t('.p-unit'); e.sub = t('.p-sub'); e.latest = t('.p-latest');
    e.coverage = [...p.querySelectorAll('.cov-note')].map((n) => n.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' ') || null;
    const body = p.querySelector('.p-body');
    // The placeholder's own sentence (its coverage note is a child .cov-note).
    const ph = body?.querySelector('.empty');
    e.emptyText = ph ? [...ph.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim() || null : null;
    e.emptyView = !!body?.querySelector('[data-empty-view]');
    // The settled status, from the panel the newest render left (a superseded
    // render's late status call cannot win): placeholder / empty view / error.
    if (e.status !== 'rendering') {
      if (e.emptyView) e.status = 'empty_view';
      else if (body?.querySelector('[data-placeholder]') && !body.querySelector('svg')) { e.status = 'placeholder'; e.charts = []; e.bars = {}; } // a drawn chart with a part-placeholder (e.g. no UV) is not a placeholder
      else if (ph && /Panel unavailable/.test(ph.textContent)) e.status = 'error';
    }
    p.querySelectorAll('[data-amb-vintage]').forEach((s) => {
      const em = s.querySelector('.empty');
      if (em) e.empties[s.dataset.ambVintage] = em.textContent.trim();
      const cov = s.querySelector('.labour-vyr-cov');
      if (cov) (e.cov ||= {})[s.dataset.ambVintage] = cov.textContent.trim();
    });
  });
  emit();
}
