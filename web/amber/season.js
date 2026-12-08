// Port of the mockup's season.js: same markup and classes. It follows the
// selected vintage (the latest one when comparing): stage dates come from
// our stage calendar (VINEYARD_STAGES) on that vintage's year (Nov 1 - Oct
// 31, Pacific); for the current vintage the NOW stage is today's (Pacific)
// and the countdown is harvest.js (typical Oct 1, or the GDD estimate); a
// finished vintage shows the mockup's "complete" state. The mockup's small
// status tag after the stage name ("NOW" / "COMPLETE") is not shown: it
// repeated the stage line (Operator B QA 2026-11-23, item 5b; owner: both tags). Stage names are
// Operator B's (STAGE_NAMES); our calendar supplies the dates.
import { pacificYMD, utcDay, DAY, esc } from './util.js';
import { typical, estimate } from './harvest.js';
import { STAGE_TEXT } from './content.js';
import { productionNoteHtml } from './production-notes.js';

// Our stage (VINEYARD_STAGES name) -> Operator B's label (design/amber-mockup/amber/season.js).
export const STAGE_NAMES = {
  'Winter dormancy': 'Dormancy',
  'Budburst': 'Budburst',
  'Shoot and leaf growth': 'Growth',
  'Flowering and fruitset': 'Flowering',
  'Veraison and berry ripening': 'Veraison',
  'Harvest': 'Harvest',
};
const label = (name) => { if (!STAGE_NAMES[name]) console.warn('amber: no mockup name for stage', name); return STAGE_NAMES[name] || name; };
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
let countdown = null; // the current vintage's GDD estimate once loaded (null: typical date)

function stages(v) {
  const start = (s) => utcDay(s.start[0] >= 11 ? v - 1 : v, s.start[0], s.start[1]);
  const end = utcDay(v, 11, 1);
  return VINEYARD_STAGES.map((s, i) => {
    const a = start(s), b = (VINEYARD_STAGES[i + 1] ? start(VINEYARD_STAGES[i + 1]) : end) - DAY;
    const ma = MON[new Date(a).getUTCMonth()], mb = MON[new Date(b).getUTCMonth()];
    return { name: label(s.name), range: ma === mb ? ma : `${ma} — ${mb}`, start: a, end: b + DAY };
  });
}

export function seasonMarkup(vintages) {
  const v = Math.max(...vintages), now = appNow(), list = stages(v);
  const [y, m, d] = pacificYMD(now), today = utcDay(y, m, d);
  const first = list[0].start, last = utcDay(v, 11, 1);
  const complete = today >= last;
  const cur = complete ? -1 : v === CURRENT ? stageForDate(now) : -1;
  const progress = Math.max(0, Math.min(100, ((today - first) / (last - first)) * 100));
  let count;
  if (complete) count = `<strong>${v}</strong><span>VINTAGE COMPLETE</span>`;
  else {
    const info = countdown || typical(v, now);
    const when = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(info.date).toUpperCase();
    count = info.days > 0
      ? `<strong>${info.days}<small>${info.days === 1 ? 'day' : 'days'}</small></strong><span>${info.kind === 'estimate' ? 'TO ESTIMATED HARVEST' : 'TO TYPICAL HARVEST'}</span><small>${when} · ${info.kind === 'estimate' ? 'ESTIMATE' : 'TYPICAL'}</small>`
      : `<strong>Harvest</strong><span>${info.kind === 'estimate' ? 'ESTIMATED WINDOW' : 'TYPICAL WINDOW'}</span><small>${when}</small>`;
  }
  const phase = complete ? 'Cycle complete' : cur >= 0 ? list[cur].name : 'Upcoming season';
  return `<section class="season-overview" aria-label="${v} vintage annual cycle">${productionNoteHtml(vintages, 'amb-vintage-gap')}<div class="season-summary"><div class="season-identity"><span class="eyebrow">THE GROWING SEASON / ${v} VINTAGE</span><h2>${esc(phase)}</h2></div><div class="season-countdown">${count}</div></div><div class="season-cycle"><div class="season-progress" aria-hidden="true"><i style="width:${progress}%"></i><b style="left:${progress}%"></b></div><ol>${list.map((s, i) => `<li class="${i === cur ? 'is-current' : ''}" ${i === cur ? 'aria-current="step"' : ''} style="flex:${(s.end - s.start) / DAY}"><span>${esc(s.name)}</span><small>${s.range}</small></li>`).join('')}</ol>${cur >= 0 && STAGE_TEXT[list[cur].name] ? `<p class="amb-stage-note">${esc(STAGE_TEXT[list[cur].name])}</p>` : ''}</div></section>`;
}

// The current vintage's estimate loads lazily, never before first paint.
let asked = false;
export function bindSeason(onUpdate) {
  if (asked) return;
  asked = true;
  const later = window.requestIdleCallback || ((f) => setTimeout(f, 300));
  later(() => estimate(appNow()).then((info) => { if (info) { countdown = info; onUpdate?.(); } }).catch(() => {}));
}
