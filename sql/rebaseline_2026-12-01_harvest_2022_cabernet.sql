-- Guarded re-baseline of P1 database.checksum.winery_closed_vintages after migration
-- 20261201120000_harvest_2022_cabernet.sql wrote two 2022 (closed vintage) harvest receipts:
-- Joseph Cellars invoice JC2213 weigh tags 2238 (B2, 8.073 t) and 2239 (B3, 4.206 t),
-- owner request 2026-11-30.
--
--   # 1. save the current baseline (the rollback value)
--   mkdir -p ~/mars-telemetry-rollback/harvest-2022-cabernet && psql "$DATABASE_URL" -X -At -c \
--     "begin; set transaction read only; select value from system_health.health_baselines where check_id = 'database.checksum.winery_closed_vintages'; commit;" \
--     > ~/mars-telemetry-rollback/harvest-2022-cabernet/winery-baseline-before.json
--   # 2. apply the migration, then re-baseline in one transaction:
--   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f sql/rebaseline_2026-12-01_harvest_2022_cabernet.sql
--
-- Refuses (and changes nothing) unless:
--   - run_p1_checks() still hashes harvest_receipts the way this file does;
--   - exactly the two invoice rows exist, with the values the migration wrote;
--   - with those two rows left out, every table/vintage hashes EXACTLY to the stored
--     baseline (so the two rows are the only change);
--   - the new observation differs from the baseline in harvest_receipts."2022" only.
-- Rollback: set_baseline(..., <winery-baseline-before.json>, ...) after
--   supabase/rollback/20261201120000_harvest_2022_cabernet.sql.
begin;
do $do$
declare
  c_expr constant text := $e$sum(hashtextextended((to_jsonb(t) - 'id' - 'synced_at' - 'ingested_at')::text, 0))::text s from harvest_receipts t where vintage between 2022 and 2026 group by vintage$e$;
  c_ids constant text[] := array['joseph_cellars:JC2213:2238', 'joseph_cellars:JC2213:2239'];
  v_old jsonb; v_obs jsonb; v_excl jsonb; v_rows text;
begin
  if position(c_expr in pg_get_functiondef('system_health.run_p1_checks()'::regprocedure)) = 0 then
    raise exception 'run_p1_checks() no longer hashes harvest_receipts as this script does; update the script first';
  end if;
  select string_agg(format('%s/%s/%s/%s/%s', innovint_receipt_id, block_id, weigh_tag_number, weight_tons, source_system), '; ' order by innovint_receipt_id)
    into v_rows from public.harvest_receipts where innovint_receipt_id = any (c_ids);
  if v_rows is distinct from 'joseph_cellars:JC2213:2238/B2/2238/8.073/joseph_cellars_invoice; joseph_cellars:JC2213:2239/B3/2239/4.206/joseph_cellars_invoice' then
    raise exception 'the two invoice rows are missing or differ from the migration: %', v_rows;
  end if;
  select value into v_old from system_health.health_baselines where check_id = 'database.checksum.winery_closed_vintages';
  if v_old is null then raise exception 'no stored baseline for database.checksum.winery_closed_vintages'; end if;

  -- the P1 observation (same expressions as run_p1_checks), with and without the two rows
  select jsonb_build_object(
      'harvest_receipts', (select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) from (
          select vintage, count(*) n, sum(hashtextextended((to_jsonb(t) - 'id' - 'synced_at' - 'ingested_at')::text, 0))::text s from public.harvest_receipts t where vintage between 2022 and 2026 group by vintage) x),
      'lab_samples', (select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) from (
          select vintage, count(*) n, sum(hashtextextended((to_jsonb(t) - 'id' - 'synced_at' - 'ingested_at')::text, 0))::text s from public.lab_samples t where vintage between 2022 and 2026 group by vintage) x),
      'labour_actuals', (select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) from (
          select vintage, count(*) n, sum(hashtextextended((to_jsonb(t) - 'id' - 'synced_at' - 'ingested_at')::text, 0))::text s from public.labour_actuals t where vintage between 2022 and 2026 group by vintage) x))
    into v_obs;
  v_excl := v_obs || jsonb_build_object('harvest_receipts', (select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) from (
          select vintage, count(*) n, sum(hashtextextended((to_jsonb(t) - 'id' - 'synced_at' - 'ingested_at')::text, 0))::text s from public.harvest_receipts t
           where vintage between 2022 and 2026 and not (innovint_receipt_id = any (c_ids)) group by vintage) x));

  if v_excl is distinct from v_old then
    raise exception 'closed-vintage rows differ from the baseline by more than the two invoice rows (without them: %; baseline: %)', v_excl, v_old;
  end if;
  if (v_obs #- '{harvest_receipts,2022}') is distinct from (v_old #- '{harvest_receipts,2022}')
     or (v_obs #>> '{harvest_receipts,2022,rows}')::int <> (v_old #>> '{harvest_receipts,2022,rows}')::int + 2 then
    raise exception 'expected a change in harvest_receipts."2022" only (+2 rows): new %, baseline %', v_obs, v_old;
  end if;
  raise notice 'previous harvest_receipts.2022: %; new: %', v_old #> '{harvest_receipts,2022}', v_obs #> '{harvest_receipts,2022}';
  perform system_health.set_baseline('database.checksum.winery_closed_vintages', v_obs,
    'claude (owner request 2026-11-30): migration 20261201120000 added 2022 Cabernet Sauvignon receipts from Joseph Cellars invoice JC2213 '
    '(tag 2238 B2 8.073 t, tag 2239 B3 4.206 t); without those two rows every table hashes to the previous baseline; '
    'only harvest_receipts.2022 changed (sql/rebaseline_2026-12-01_harvest_2022_cabernet.sql)');
end $do$;
commit;
