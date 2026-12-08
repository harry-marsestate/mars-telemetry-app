// Period shifting (B4). One step moves the window by one period of the
// selected range: 1D = 1 day, 5D = 5 days, 30D = 30 days. 1Y is the fixed
// vintage year (Nov 1 - Oct 31) in the engine, so it does not shift: pick
// another vintage instead. The offset is the engine's state.scrollDays[id]
// (days back from the latest), clamped with the engine's own limits
// (scrollLimits/applyScroll); it resets on a vintage change, as in classic.
export const PERIOD_DAYS = { '1D': 1, '5D': 5, '30D': 30 };
export const shiftable = (range) => range in PERIOD_DAYS;
// New offset after one step back (dir = -1) or forward (dir = +1).
// maxBack: the largest offset the data allows; minFwd: the smallest (<= 0).
export function shiftOffset(offset, range, dir, { maxBack = Infinity, minFwd = 0 } = {}) {
  if (!shiftable(range)) return offset || 0;
  const next = (offset || 0) - dir * PERIOD_DAYS[range];
  return Math.max(minFwd, Math.min(maxBack, next));
}
