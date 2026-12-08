-- APPLIED 2026-11-21 (owner-approved). Rollback SQL: see PR #79 description.
-- blocks.elev_ft: mean ground elevation inside each block's atlas polygon, from the
-- atlas terrain model (USGS 3DEP 1 m lidar, CA_NorthCoastRanges_B23, acquired
-- 2023-09-16 to 2023-12-15; NAVD88), sampled every ~0.35 m map pixel, equal area
-- weight. Reproduce: node scripts/amber-block-elevation.mjs
--   B1 (MRS-1A-1D): mean 644.9 m = 2,116 ft (range 2,109-2,119 ft)   was 1735
--   B2 (MRS-2):     mean 645.1 m = 2,117 ft (range 2,098-2,147 ft)   was 1665
--   B3 (MRS-3):     mean 651.3 m = 2,137 ft (range 2,108-2,167 ft)   was 1620
-- Cross-check: climate ingestion uses ELEVATION_M = 670 (~2,198 ft) for the estate
-- (supabase/functions/ingest-climate-2026/window.ts), 60-80 ft above the block means.
begin;
update blocks set elev_ft = 2116 where block_id = 'B1' and elev_ft = 1735;
update blocks set elev_ft = 2117 where block_id = 'B2' and elev_ft = 1665;
update blocks set elev_ft = 2137 where block_id = 'B3' and elev_ft = 1620;
commit;
