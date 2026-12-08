// Vessel register logic (pure; unit-tested in tests/amber-ui.test.mjs).
// "To review" is derived only from fields the vessels table has:
//   capacity_suspect                       -> capacity flag (classic's ⚠)
//   volume_gal > capacity_gal (not flagged) -> volume over capacity
//   filled but the lot reference does not resolve -> unresolved lot (classic's ⚠)
export function vesselFacts(v) {
  const filled = v.current_lot_id != null;
  const identified = filled && v.current_lot_name != null;
  const capFlag = !!v.capacity_suspect;
  const overCap = !capFlag && v.capacity_gal != null && v.volume_gal != null && Number(v.volume_gal) > Number(v.capacity_gal);
  const unresolved = filled && !identified;
  const review = [capFlag && 'capacity flag', overCap && 'volume over capacity', unresolved && 'unresolved lot reference'].filter(Boolean);
  return { filled, identified, capFlag, overCap, unresolved, review };
}
export function registerSummary(rows) {
  const active = rows.filter((v) => !v.archived);
  const f = active.map((v) => [v, vesselFacts(v)]);
  const types = {};
  active.forEach((v) => { types[v.vessel_type] = (types[v.vessel_type] || 0) + 1; });
  const filled = f.filter(([, x]) => x.filled).length;
  return {
    active: active.length, archived: rows.length - active.length, types,
    filled, empty: active.length - filled,
    identified: f.filter(([, x]) => x.identified).length,
    capFlags: f.filter(([, x]) => x.capFlag).length,
    overCap: f.filter(([, x]) => x.overCap).length,
    unresolved: f.filter(([, x]) => x.unresolved).length,
    review: f.filter(([, x]) => x.review.length).length,
  };
}

