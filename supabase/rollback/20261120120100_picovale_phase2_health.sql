-- ROLLBACK for 20261120120100_picovale_phase2_health.sql (by hand, as
-- postgres, one transaction, AFTER 20261120120200's rollback and BEFORE
-- 20261120120000's). Then:
--   supabase migration repair --status reverted 20261120120100
begin;
set local lock_timeout = '3s';
select cron.unschedule('picovale-freshness-hourly');
select cron.unschedule('picovale-promote');
select cron.unschedule('picovale-promote-sweep');
do $$
begin
  execute (select value from backup.picovale_phase2_20261120 where kind = 'function' and key = 'system_health.run_p1_checks()');
  execute (select value from backup.picovale_phase2_20261120 where kind = 'function' and key = 'public.health_system_status()');
end $$;
drop function if exists system_health.run_picovale_freshness();
drop function if exists picovale.promote_logged(interval);
delete from system_health.health_runs where producer = 'p1_picovale_hourly';
alter table system_health.health_runs drop constraint health_runs_producer_check;
alter table system_health.health_runs add constraint health_runs_producer_check
  check (producer = any (array['p1_database', 'p2_probes', 'p3_frontend', 'p3_backup']));
delete from system_health.ingestion_runs where asset = 'promote-picovale';
alter table system_health.ingestion_runs drop constraint ingestion_runs_asset_check;
alter table system_health.ingestion_runs add constraint ingestion_runs_asset_check
  check (asset in ('ingest-innovint', 'ingest-climate-2026', 'ingest-ets-report', 'ingest-marsestates-site', 'backfill-climate-fullyear', 'ingest-picovale'));
commit;
