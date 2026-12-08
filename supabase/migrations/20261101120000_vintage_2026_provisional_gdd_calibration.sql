-- 2026 GDD calibration, PROVISIONAL. Adds 2026's vintage_climate_calibration
-- row so its GDD sits on the same Napa Valley Grapegrowers (Angwin) scale as
-- 2022-2025 and as HARVEST_BAND in web/index.html. Before this, 2026 had no
-- row, so coalesce(scalar,1) left its "calibrated" column equal to the raw
-- Open-Meteo sum (2,979.5 on 2026-10-27), compared against a band quoted on
-- the published scale.
--
-- Not an own-year anchor. No 2026 Growing Conditions Report is published
-- (checked 2026-10-28; the latest is 2024), so 2026 borrows the average of the
-- 2023/2024 anchored scalars, 1.187192 -- the same value and method as 2022
-- and 2025 (20260824000000_climate_calibration_schema.sql). confidence stays
-- within the table's check ('anchored','borrowed'); the provisional status is
-- in reference_source and notes. Replace with an anchored row once the 2026
-- report publishes Angwin's total (scalar = Angwin total / raw season total;
-- stop and review if it falls outside 1.10-1.28).
--
-- daily_derived is a view joined to this table, so 2026's calibrated GDD
-- changes as soon as this row exists: 2,979.5 -> ~3,537 on 2026-10-27.
-- Health checks are unaffected: database.integrity.gdd_calibrated_2022_2025
-- reads 2022-2025 only, and no checksum covers this table or 2026.
--
-- Rollback: delete from public.vintage_climate_calibration where vintage = 2026;

insert into public.vintage_climate_calibration (vintage, scalar, confidence, reference_source, reference_value, notes) values
  (2026, 1.187192, 'borrowed', 'average_of_2023_2024_scalars_provisional', null,
   'PROVISIONAL. No 2026 Napa Valley Grapegrowers report published yet (checked 2026-10-28). Uses the average of the 2023/2024 anchored scalars, as for 2022/2025. Replace with an own-year Angwin anchor when the 2026 report is out.');
