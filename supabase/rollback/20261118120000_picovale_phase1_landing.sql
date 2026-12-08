-- ROLLBACK for 20261118120000_picovale_phase1_landing.sql (run by hand, after
-- the cron job and the function are gone -- see docs/picovale-pipeline-plan.md
-- §9.6). Then: supabase migration repair --status reverted 20261118120000
-- Drops the landing data (raw Picovale readings: re-fetchable from the API for
-- as long as Picovale keeps them) and the ingest-picovale run-log rows.
begin;
set local lock_timeout = '3s';

drop view if exists picovale.daily_completeness;
drop view if exists picovale.vs_open_meteo_daily;
drop view if exists picovale.vs_open_meteo_hourly;
drop function if exists public.picovale_land(text, jsonb);
drop function if exists public.picovale_ingest_config();
drop table if exists picovale.readings;
drop table if exists picovale.channels;
drop table if exists picovale.stations;
drop schema if exists picovale;

delete from system_health.ingestion_runs where asset = 'ingest-picovale';
alter table system_health.ingestion_runs drop constraint ingestion_runs_asset_check;
alter table system_health.ingestion_runs add constraint ingestion_runs_asset_check
  check (asset in ('ingest-innovint', 'ingest-climate-2026', 'ingest-ets-report', 'ingest-marsestates-site', 'backfill-climate-fullyear'));

commit;
