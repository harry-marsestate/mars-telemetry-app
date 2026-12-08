// One plot (the mockup's vintage chart: grid, lines, x labels, crosshair,
// markers, tooltip) that can appear many times on a page: the dashboard
// reading, each soil depth, each EXPAND card. Class-based, no ids.
import { esc } from './util.js';

export const fmtV = (v, d) => (v == null ? '–' : Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
export function swatch(color, dash) { return `<svg class="vintage-swatch" viewBox="0 0 28 8" aria-hidden="true"><path d="M0 4H28" stroke="${color}" stroke-width="2" stroke-dasharray="${dash}"/></svg>`; }
// "NOW" (the live value) is the current point, not a line: its sample is the chart's latest-reading
// marker in miniature (a filled dot in a ring, plotHtml's .amb-latest), so it never reads as the
// vintage's line, which shares its colour (Operator B QA 2026-11-23, item 3).
export function nowSwatch(color) { return `<svg class="vintage-swatch amb-now-swatch" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5.6" fill="#100b07" stroke="${color}" stroke-width="1.4"/><circle cx="7" cy="7" r="2.6" fill="${color}"/></svg>`; }

// Value range over several series (plus an optional band), with the mockup's padding.
export function scaleOf(datas, band = null) {
  // The latest-reading marker (s.latest) is drawn too, so it is inside the scale (1Y: it can sit off the month means).
  const values = datas.flat().flatMap((s) => s.points.map((p) => p.value).concat(s.latest ? [s.latest.v] : [])).concat(band ? band.filter((v) => v != null) : []).filter((v) => v != null && Number.isFinite(v));
  if (!values.length) return null;
  const min = Math.min(...values), max = Math.max(...values), pad = Math.max((max - min) * 0.12, Math.abs(max) * 0.03, 0.01);
  return { lo: min - pad < 0 && min >= 0 ? 0 : min - pad, hi: max + pad };
}
// Plot geometry: viewBox width × H, plot area from y=30 to H-40 (250 → 30..210, as the mockup).
export function geometry(data, width, { band = null, H = 250, scale = null } = {}) {
  const { lo, hi } = scale || scaleOf([data], band), left = 48, right = 22, n = Math.max(1, (data[0]?.points.length || 1) - 1);
  const top = 30, bottom = H - 40;
  return { lo, hi, left, right, H, x: (i) => left + (i / n) * (width - left - right), y: (v) => bottom - ((v - lo) / (hi - lo)) * (bottom - top) };
}
// The latest stored reading the engine attached to a series (withLatest: pts.latest, the bucket
// that holds it as idx), for the end marker and the newest point's tooltip. A single vintage only:
// comparison charts share an aligned axis and carry none (unchanged). The lead text is the
// engine's own (latestLead / latestWhen), as on the panel's latest chip.
export function latestOf(pts) {
  const l = pts?.latest;
  if (!l || !(l.idx >= 0) || l.idx >= pts.length || l.v == null || !Number.isFinite(+l.v)) return null;
  const t = new Date(l.t), lead = typeof latestLead === 'function' && typeof latestWhen === 'function' ? `${latestLead(l)} · ${latestWhen({ ...l, t })}` : `Latest · ${t.toISOString()}`;
  return { v: +l.v, idx: l.idx, iso: t.toISOString(), lead };
}
// Axis labels that never collide (unit-tested in tests/amber-ui.test.mjs; checked on the
// rendered page by scripts/amber-chart-labels.mjs). Text is IBM Plex Mono (0.6 em advance) at
// up to 14 user units (phone CSS), so a label's width is estimated conservatively.
export const LABEL_CHAR_W = 8.4, LABEL_GAP = 8;
const extent = (text, x, anchor, charW) => { const w = text.length * charW; return anchor === 'start' ? [x, x + w] : anchor === 'end' ? [x - w, x] : [x - w / 2, x + w / 2]; };
// X labels: candidate points at fixed fractions of the series, one per point (a one-point
// series gets a single label), then thinned left to right so neighbours keep LABEL_GAP at this
// width and never repeat the text before them. The first label is always kept, the last
// whenever it fits next to the first. Returns [{ i, text, x, anchor }].
export function xTicks(labels, width, x, { charW = LABEL_CHAR_W, gap = LABEL_GAP } = {}) {
  const last = labels.length - 1; if (last < 0) return [];
  const idx = [...new Set((width < 500 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]).map((t) => Math.round(t * last)))];
  const cand = idx.map((i) => { const text = String(labels[i] ?? ''), anchor = i === 0 ? 'start' : i === last ? 'end' : 'middle', [x0, x1] = extent(text, x(i), anchor, charW); return { i, text, x: x(i), anchor, x0, x1 }; }).filter((t) => t.text);
  if (!cand.length) return [];
  const keep = [cand[0]], end = cand.length > 1 ? cand[cand.length - 1] : null;
  const fits = (t) => t.text !== keep[keep.length - 1].text && t.x0 >= keep[keep.length - 1].x1 + gap;
  for (const t of cand.slice(1, -1)) if (fits(t) && (!end || t.x1 + gap <= end.x0)) keep.push(t);
  if (end && fits(end)) keep.push(end);
  return keep.map(({ i, text, x: px, anchor }) => ({ i, text, x: px, anchor }));
}
// Y labels: grid values, with as many more decimals as it takes (up to 3) for neighbours to differ
// (a flat series would otherwise print "49 49 50"); any repeat left is not printed.
export function yTicks(lo, hi, grid, digits) {
  const vals = Array.from({ length: grid }, (_, i) => lo + ((hi - lo) * i) / (grid - 1));
  let d = digits; while (d < digits + 3 && new Set(vals.map((v) => fmtV(v, d))).size < vals.length) d++;
  return vals.map((v, i, a) => ({ v, text: i && fmtV(a[i - 1], d) === fmtV(v, d) ? '' : fmtV(v, d) }));
}
// Polyline points, broken where the series has no value (real gaps stay gaps).
const segments = (pts, x, y) => { const out = []; let cur = []; pts.forEach((p, i) => { if (p.value == null) { if (cur.length) out.push(cur); cur = []; } else cur.push(`${x(i).toFixed(2)},${y(p.value).toFixed(2)}`); }); if (cur.length) out.push(cur); return out; };

// Powdery Mildew Index extras (one vintage; docs/POWDERY-MILDEW-INDEX.md): the day's DMI as thin bars
// along the bottom on their own fixed 0-0.2 scale (Table 1 tops out at 0.167; at most a quarter of
// the plot height, behind the line), and a hollow marker on each in-season day the model's table has
// no value for (that day adds nothing). Nothing is drawn outside the season (no value, no point).
export const DMI_BAR_MAX = 0.2;
export function pmiExtrasSvg(data, g, width, opts) {
  if (!opts) return { bars: '', hollow: '' };
  const v = data[0]; if (!v) return { bars: '', hollow: '' };
  const n = Math.max(1, v.points.length - 1), step = (width - g.left - g.right) / n, bw = Math.max(1, Math.min(10, step * 0.55));
  const bottom = g.H - 40, maxH = (bottom - 30) * 0.25;
  const bars = opts.bars ? v.points.map((p, i) => (p.dmi != null && p.value != null ? `<rect class="amb-dmi-bar" data-dmi="${p.dmi}" x="${(g.x(i) - bw / 2).toFixed(2)}" y="${(bottom - (p.dmi / DMI_BAR_MAX) * maxH).toFixed(2)}" width="${bw.toFixed(2)}" height="${((p.dmi / DMI_BAR_MAX) * maxH).toFixed(2)}" fill="${v.color}" fill-opacity=".35"/>` : '')).join('') : '';
  const hollow = opts.hollow ? v.points.map((p, i) => (p.hollow && p.value != null ? `<circle class="amb-no-dmi" data-no-dmi="${i}" cx="${g.x(i).toFixed(2)}" cy="${g.y(p.value).toFixed(2)}" r="3.4" fill="#100b07" stroke="${v.color}" stroke-width="1.4" vector-effect="non-scaling-stroke"/>` : '')).join('') : '';
  return { bars, hollow };
}
export function plotHtml({ data, width, g, digits, label, band = null, xLabels = true, grid = 5, cls = '', tag = '', pmi = null }) {
  const { lo, hi, x, y, H } = g, last = data[0].points.length - 1;
  const bandSvg = band ? (() => { const top = y(band[1] ?? hi), bot = y(band[0] ?? lo); return `<rect class="amb-band" x="48" y="${Math.min(top, bot).toFixed(2)}" width="${width - 70}" height="${Math.abs(bot - top).toFixed(2)}"/>`; })() : '';
  const gridSvg = yTicks(lo, hi, grid, digits).map(({ v, text }) => `<path d="M48 ${y(v)}H${width - 22}" stroke="#50341e" stroke-width=".6"/>${text ? `<text x="40" y="${y(v) + 4}" text-anchor="end">${text}</text>` : ''}`).join('');
  // A reading with no neighbour (e.g. a vintage's only month on 1Y) has no line to draw: mark it with a dot.
  const lines = data.map((v) => segments(v.points, x, y).map((seg) => seg.length === 1 ? `<circle data-series="${v.key}" cx="${seg[0].split(',')[0]}" cy="${seg[0].split(',')[1]}" r="3" fill="${v.color}"/>` : `<polyline data-series="${v.key}" points="${seg.join(' ')}" fill="none" stroke="${v.color}" stroke-dasharray="${v.dash}" stroke-width="2" vector-effect="non-scaling-stroke"/>`).join('')).join('');
  const xs = xLabels ? xTicks(data[0].points.map((p) => p.label), width, x).map((t) => `<text x="${t.x}" y="${H - 10}" text-anchor="${t.anchor}">${esc(t.text)}</text>`).join('') : '';
  // The latest stored reading (single vintage, every range): a ring at the line's right end, on the
  // bucket that holds it. On 1D/5D/30D it sits on the newest point; on 1Y the line keeps the month's
  // aggregate and the ring shows the reading itself. data-latest-* are read by the checks.
  const rings = data.filter((v) => v.latest).map((v) => { const cx = x(v.latest.idx).toFixed(2), cy = y(v.latest.v).toFixed(2); return `<g class="amb-latest" data-latest-series="${esc(v.key)}" data-latest-v="${v.latest.v}" data-latest-t="${esc(v.latest.iso)}" pointer-events="none"><circle cx="${cx}" cy="${cy}" r="6" fill="#100b07" stroke="${v.color}" stroke-width="1.6" vector-effect="non-scaling-stroke"/><circle cx="${cx}" cy="${cy}" r="2.2" fill="${v.color}"/></g>`; }).join('');
  const px = pmiExtrasSvg(data, g, width, pmi);
  return `<div class="climate-plot amb-plot ${cls}">${tag}<svg tabindex="0" class="vintage-chart" viewBox="0 0 ${width} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(label)}. Hover or use the arrow keys to inspect values.">${bandSvg}${gridSvg}${px.bars}${lines}${px.hollow}${xs}${rings}<line class="amb-crosshair" x1="${width - 22}" x2="${width - 22}" y1="25" y2="${H - 35}" stroke="#f0d5a9" stroke-opacity=".45" stroke-dasharray="3 4"/><g class="amb-markers">${data.map((v) => `<circle data-point-series="${v.key}" r="4" fill="#100b07" stroke="${v.color}" stroke-width="1.8" vector-effect="non-scaling-stroke"/>`).join('')}</g></svg><div class="chart-tooltip" role="status" hidden></div></div>`;
}

// Hover / keyboard inspection for one plot (the mockup's behaviour).
export function bindPlot(plot, { data, g, width, digits, unit, extraTip = () => '' }) {
  const svg = plot.querySelector('.vintage-chart'); if (!svg) return;
  const tooltip = plot.querySelector('.chart-tooltip'), line = plot.querySelector('.amb-crosshair'), markers = plot.querySelector('.amb-markers');
  const last = data[0].points.length - 1; let active = last;
  const hide = () => { tooltip.hidden = true; line.style.visibility = 'hidden'; markers.style.visibility = 'hidden'; };
  function inspect(index) {
    active = Math.max(0, Math.min(last, Math.round(index)));
    const x = g.x(active);
    // The point holding the latest reading leads with it ("Latest · 22 Nov 14:00 · 47.0 °F"); when
    // its bucket shows an aggregate instead (1Y month, a flux total) the bucket's label follows.
    const own = data.find((v) => v.latest && v.latest.idx === active), lt = own?.latest, label = esc(data[0].points[active]?.label ?? '');
    const head = lt ? `<div class="chart-tooltip-date" data-latest-lead>${esc(lt.lead)} · ${fmtV(lt.v, digits)} ${esc(unit)}</div>${own.points[active]?.value !== lt.v ? `<div class="chart-tooltip-date">${label}</div>` : ''}` : `<div class="chart-tooltip-date">${label}</div>`;
    tooltip.innerHTML = `${head}${data.map((v) => `<div class="chart-tooltip-value" style="color:${v.color}">${swatch(v.color, v.dash)}<span>${esc(v.year)}</span><b>${fmtV(v.points[active]?.value, digits)} <small>${esc(unit)}${v.points[active]?.note && v.points[active]?.value != null ? ` · ${esc(v.points[active].note)}` : ''}</small></b></div>`).join('')}${extraTip(active)}`;
    tooltip.hidden = false; line.style.visibility = 'visible'; markers.style.visibility = 'visible';
    line.setAttribute('x1', x); line.setAttribute('x2', x);
    data.forEach((v) => { const dot = plot.querySelector(`[data-point-series="${v.key}"]`), val = v.points[active]?.value; dot.style.visibility = val == null ? 'hidden' : ''; dot.setAttribute('cx', x); if (val != null) dot.setAttribute('cy', g.y(val)); });
    const pixelX = (x / width) * plot.clientWidth, tw = tooltip.offsetWidth;
    tooltip.style.left = `${Math.max(0, Math.min(plot.clientWidth - tw, pixelX + tw + 18 > plot.clientWidth ? pixelX - tw - 18 : pixelX + 18))}px`;
  }
  const pointer = (ev) => { const rc = svg.getBoundingClientRect(); inspect(((((ev.clientX - rc.left) / rc.width) * width - g.left) / (width - g.left - g.right)) * last); };
  svg.onpointermove = pointer; svg.onpointerdown = pointer; svg.onpointerleave = hide; svg.onpointercancel = hide;
  const newest = Math.max(-1, ...data.map((v) => v.latest?.idx ?? -1));
  svg.onfocus = () => inspect(newest >= 0 ? newest : last); svg.onblur = hide;
  svg.onkeydown = (ev) => { if (ev.key === 'Escape') { hide(); return; } if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) return; ev.preventDefault(); inspect(ev.key === 'Home' ? 0 : ev.key === 'End' ? last : active + (ev.key === 'ArrowLeft' ? -1 : 1)); };
  hide();
}
