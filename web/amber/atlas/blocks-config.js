// The one place that ties the atlas to our data (owner-confirmed 2026-11-20):
// Block 1 = MRS-1A..1D (split by grape variety), Block 2 = MRS-2, Block 3 = MRS-3.
// Links use the durable block ids B1/B2/B3 and the atlas's own record ids
// (mrs1a...), never display labels. `ours` holds our block records, which
// win over the mockup's where they differ (DATA RULE 2); acres/rows must
// equal the engine's BLOCKS (checked by tests/amber-ui.test.mjs).
// Block 1 was replanted in 2024 (owner-confirmed 2026-11-20); our config's
// '2009–2014' (classic BLOCKS, blocks.planted) is not shown: it is known wrong.
export const ATLAS_BLOCKS = [
  { id: 'B1', block: 'Block 1', atlasIds: ['mrs1a', 'mrs1b', 'mrs1c', 'mrs1d'], subBlocks: ['MRS-1A', 'MRS-1B', 'MRS-1C', 'MRS-1D'], ours: { acres: 2.99, rows: 60, planted: '2009–2014' }, plantedShown: '2024' },
  { id: 'B2', block: 'Block 2', atlasIds: ['mrs2'], subBlocks: ['MRS-2'], ours: { acres: 2.91, rows: 29, planted: '2006' }, plantedShown: '2006' },
  { id: 'B3', block: 'Block 3', atlasIds: ['mrs3'], subBlocks: ['MRS-3'], ours: { acres: 1.45, rows: 21, planted: '2006' }, plantedShown: '2006' },
];
export const blockForAtlasId = (atlasId) => ATLAS_BLOCKS.find((b) => b.atlasIds.includes(atlasId)) ?? null;
