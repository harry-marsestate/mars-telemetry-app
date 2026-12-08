// The on-site soil probes' unit: %VWC (percent volumetric water content),
// confirmed by the probe vendor on 2026-11-20. Classic's page (retired, kept
// unchanged) still says "sensor units, not % water by volume (unit to be
// confirmed)". Both copies made from classic apply these replacements:
//   - scripts/amber-sync-engine.mjs (Amber's engine, as PATCHES);
//   - scripts/build-dashboard-guide.mjs (the chat's dashboard guide).
// Each `find` must occur exactly `count` times in classic, or the build stops.
export const SOIL_UNIT_FIXES = [
  {
    name: "soil-unit-vwc-provenance",
    find: "· per block, 8–48 in · sensor units (not % water by volume)",
    replace: "· per block, 8–48 in · % VWC (percent volumetric water content)",
    count: 1,
  },
  {
    name: "soil-unit-vwc-tile",
    find: "unit:c=> hasDepthSoil(c.primary) ? 'sensor units' : '% VWC'",
    replace: "unit:c=> hasDepthSoil(c.primary) ? '% VWC' : '% VWC'",
    count: 1,
  },
  {
    name: "soil-unit-vwc-panel",
    find: "`sensor units · ${soilDepth()} in`",
    replace: "`% VWC · ${soilDepth()} in`",
    count: 1,
  },
  {
    name: "soil-unit-vwc-depth",
    find: "unitEl.textContent = `sensor units · ${depth} in`",
    replace: "unitEl.textContent = `% VWC · ${depth} in`",
    count: 1,
  },
  {
    name: "soil-unit-vwc-note",
    find: "'Sensor units, not % water by volume (unit to be confirmed). ",
    replace: "'Percent volumetric water content (% VWC). ",
    count: 1,
  },
  {
    name: "soil-unit-vwc-guide",
    find: "in the probes\\' own sensor units, NOT % water by volume (unit to be confirmed), with no target band; soil-moisture alerts are off until the unit and thresholds are confirmed.",
    replace: "in % VWC (percent volumetric water content; unit confirmed by the probe vendor, 2026-11-20), with no target band; soil-moisture alerts are off until thresholds for the probes are set.",
    count: 1,
  },
  {
    name: "soil-unit-vwc-overview",
    find: "`16 in: ${fmt(sm16,1)} · sensor units`",
    replace: "`16 in: ${fmt(sm16,1)} % VWC`",
    count: 1,
  },
];

export function applySoilUnitFixes(text) {
  let out = text;
  for (const f of SOIL_UNIT_FIXES) {
    const n = out.split(f.find).length - 1;
    if (n !== f.count) throw new Error(`soil unit fix ${f.name}: expected ${f.count} match(es), found ${n}`);
    out = out.split(f.find).join(f.replace);
  }
  return out;
}
