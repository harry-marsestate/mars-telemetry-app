// Harvest countdown (owner decision, docs/amber-ui-mapping.md "Harvest estimate").
// "Typical harvest: Oct 1" until a GDD-based estimate qualifies; then
// "Estimated harvest: <date>". Browser only, from the engine's own
// derived-series read (getDerivedSeries, memoized), loaded after first paint.
import { pacificYMD, utcDay, DAY, fmtDate } from './util.js';

export const MIN_IN_SEASON_DAYS = 30;
const FIELD = 'gdd_cumulative_calibrated';

// Days from "today" (Pacific) to a UTC calendar day; 0 when it is today.
export const daysUntil = (todayMs, targetMs) => Math.round((targetMs - todayMs) / DAY);

export function typical(vintage, now) {
  const [y, m, d] = pacificYMD(now);
  const today = utcDay(y, m, d), target = utcDay(vintage, 10, 1);
  return { kind: 'typical', label: 'Typical harvest', date: target, days: daysUntil(today, target) };
}

// Pure projection, unit-tested in tests/amber-harvest-estimate.test.mjs.
// current: [{t:'YYYY-MM-DD...', v}] cumulative GDD for the current vintage.
// history: Map vintage -> same shape for completed vintages.
// Returns {date (UTC ms), basisVintages} or null when it does not qualify.
export function projectHarvest(current, history, threshold, vintage) {
  const apr1 = utcDay(vintage, 4, 1), oct31 = utcDay(vintage, 10, 31);
  const dayIdx = (t, y) => Math.round((Date.parse(String(t).slice(0, 10) + 'T00:00:00Z') - utcDay(y, 4, 1)) / DAY);
  // Current vintage: in-season points with a value.
  const cur = current.filter((p) => p.v != null && dayIdx(p.t, vintage) >= 0);
  if (cur.length < MIN_IN_SEASON_DAYS) return null;
  const last = cur[cur.length - 1];
  let total = Number(last.v), idx = dayIdx(last.t, vintage);
  if (!(total >= 0)) return null;
  if (total >= threshold) return { date: apr1 + idx * DAY, basisVintages: [], reached: true };
  // Average daily accrual by day of season over completed vintages.
  const sums = new Map(), counts = new Map(), used = new Set();
  for (const [y, pts] of history) {
    const byIdx = new Map(pts.filter((p) => p.v != null).map((p) => [dayIdx(p.t, y), Number(p.v)]));
    for (const [i, v] of byIdx) {
      if (i < 1 || !byIdx.has(i - 1)) continue;
      const inc = Math.max(0, v - byIdx.get(i - 1));
      sums.set(i, (sums.get(i) || 0) + inc); counts.set(i, (counts.get(i) || 0) + 1); used.add(y);
    }
  }
  if (!used.size) return null;
  while (total < threshold) {
    idx += 1;
    const t = apr1 + idx * DAY;
    if (t > oct31) return null;          // does not reach the band this season
    if (!counts.get(idx)) return null;   // no history for that day: don't guess
    total += sums.get(idx) / counts.get(idx);
  }
  return { date: apr1 + idx * DAY, basisVintages: [...used].sort() };
}

// Reads what projectHarvest needs through the engine (lazy; never blocks paint).
export async function estimate(now) {
  const vintage = CURRENT;
  if (!seasonStarted(vintage, now)) return null;
  const completed = [...CALIBRATED_GDD_VINTAGES].filter((v) => v < vintage && seasonEnded(v, now));
  if (!completed.length) return null;
  const season = (v) => ({ start: new Date(v, 3, 1), end: new Date(v, 9, 31, 23, 59) });
  const read = (v) => getDerivedSeries({ field: FIELD, vintage: v, range: '1Y', ...season(v) }).then((r) => r?.points ?? []);
  const [current, ...hist] = await Promise.all([read(vintage), ...completed.map(read)]);
  const res = projectHarvest(current, new Map(completed.map((v, i) => [v, hist[i]])), HARVEST_BAND[0], vintage);
  if (!res) return null;
  const [y, m, d] = pacificYMD(now);
  return { kind: 'estimate', label: 'Estimated harvest', date: res.date, days: daysUntil(utcDay(y, m, d), res.date), basis: res.basisVintages, reached: !!res.reached };
}

export function countdownHtml(info) {
  const when = fmtDate(info.date, { day: 'numeric', month: 'short', year: 'numeric' });
  const days = info.days > 0 ? `<strong>${info.days}<small>${info.days === 1 ? 'day' : 'days'}</small></strong>`
    : info.days === 0 ? '<strong>Today</strong>' : '<strong>Passed</strong>';
  const basis = info.kind === 'estimate'
    ? `Based on GDD to date and the ${info.basis[0]}–${info.basis[info.basis.length - 1]} average daily accrual, projected to the lower edge of the harvest window (${HARVEST_BAND[0].toLocaleString('en-US')} GDD). An estimate, not a forecast.`
    : `Oct 1 is this site's typical harvest date. A GDD-based estimate replaces it once the season has started and ${MIN_IN_SEASON_DAYS} days of in-season GDD exist.`;
  return `<div class="amb-countdown">${days}<span class="amb-countdown-lbl">${info.label}: ${info.kind === 'typical' ? 'Oct 1' : when}${info.kind === 'estimate' ? ' · estimate' : ''}</span>
    <button type="button" class="info-ic amb-info" aria-label="How this date is worked out" data-tip="${basis.replace(/"/g, '&quot;')}">i</button></div>`;
}
