// Wind direction: pure helpers (unit-tested in tests/amber-ui.test.mjs).
// Convention (the engine's renderWind): direction is where the wind blows FROM,
// in compass degrees (0 = N, 90 = E); the needle points at that bearing.
const POINTS16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const norm = (deg) => ((deg % 360) + 360) % 360;
export const cardinal = (deg) => POINTS16[Math.round(norm(deg) / 22.5) % 16];

// Direction of several readings: the circular mean (mean of unit vectors), never
// the arithmetic mean of degrees (350° and 10° average to 0°, not 180°).
// Calm readings (speed 0) carry no direction: the on-site vane rests at a fixed
// bearing when still, so they are left out. rows: [{ dir, spd }] (spd null =
// no paired speed reading: left out too, it may have been calm).
// -> { deg, n } | { calm: true } (only calm readings) | null (no readings, or
// directions that cancel out exactly).
export function circularMean(rows) {
  let s = 0, c = 0, n = 0, calm = 0;
  for (const r of rows) {
    if (r?.dir == null || !Number.isFinite(+r.dir) || r.spd == null) continue;
    if (+r.spd === 0) { calm++; continue; }
    const a = (+r.dir * Math.PI) / 180; s += Math.sin(a); c += Math.cos(a); n++;
  }
  if (!n) return calm ? { calm: true } : null;
  if (Math.hypot(s, c) / n < 1e-6) return null;
  return { deg: Math.round(norm((Math.atan2(s, c) * 180) / Math.PI)) % 360, n };
}

// Pair direction and speed readings taken at the same instant.
export function pairReadings(dirRows, spdRows) {
  const spd = new Map(spdRows.map((r) => [+new Date(r.t), r.v]));
  return dirRows.map((r) => ({ t: +new Date(r.t), dir: r.v, spd: spd.has(+new Date(r.t)) ? spd.get(+new Date(r.t)) : null }));
}

// One reading's text: "FROM NW · 315°"; "–" with no direction ("CALM" when the
// reading is calm). { deg } | { calm } | null.
export function directionText(d) {
  if (d && d.deg != null) return { main: `${cardinal(d.deg)} · ${d.deg}°`, note: 'FROM' };
  return { main: '–', note: d?.calm ? 'CALM' : '' };
}

// A compact compass: a ring with N/E/S/W ticks (N in the accent colour) and ONE
// needle at the bearing, or no needle when there is no direction. Colours come
// from real.css (.amb-compass) so the stylesheet tokens apply.
export function compassSvg(deg, { label = '' } = {}) {
  const has = deg != null && Number.isFinite(+deg);
  const ticks = [0, 90, 180, 270].map((a) => `<path class="${a ? 'amb-cmp-tick' : 'amb-cmp-n'}" d="M12 1.6V4.4" transform="rotate(${a} 12 12)"/>`).join('');
  const needle = has ? `<path class="amb-cmp-needle" data-deg="${Math.round(+deg) % 360}" d="M12 4.2 14.3 13 12 11.7 9.7 13Z" transform="rotate(${Math.round(+deg) % 360} 12 12)"/>` : '';
  return `<svg class="amb-compass" viewBox="0 0 24 24" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'} data-has-needle="${has}"><circle class="amb-cmp-ring" cx="12" cy="12" r="10"/>${ticks}${needle}<circle class="amb-cmp-hub" cx="12" cy="12" r="1.3"/></svg>`;
}
