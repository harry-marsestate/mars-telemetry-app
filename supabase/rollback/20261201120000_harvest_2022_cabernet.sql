-- Rollback for supabase/migrations/20261201120000_harvest_2022_cabernet.sql.
-- Before the migration there was NO 2022 receipt for Block 2 or 3 (live check 2026-11-30:
-- the only 2022 row was InnoVint tag 2229, Zinfandel, B1, 4.802 t), so there is no old
-- value to restore: the two invoice rows and their provenance are removed and the
-- InnoVint id columns are NOT NULL again (refuses if another non-InnoVint row needs NULLs).
-- After running: restore P1 database.checksum.winery_closed_vintages from the value saved
-- by sql/rebaseline_2026-12-01_harvest_2022_cabernet.sql step 1:
--   select system_health.set_baseline('database.checksum.winery_closed_vintages',
--     '<winery-baseline-before.json>'::jsonb, 'rollback of 20261201120000 harvest 2022 cabernet');
begin;
drop table if exists public.harvest_receipt_provenance;
delete from public.harvest_receipts
 where innovint_receipt_id in ('joseph_cellars:JC2213:2238', 'joseph_cellars:JC2213:2239')
   and source_system = 'joseph_cellars_invoice';
alter table public.harvest_receipts
  alter column innovint_action_id set not null,
  alter column innovint_lot_id    set not null,
  alter column innovint_block_id  set not null;
comment on column public.harvest_receipts.innovint_receipt_id is null;
commit;
