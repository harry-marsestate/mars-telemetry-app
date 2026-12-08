-- ROLLBACK for 20261120120200_open_meteo_cron_off.sql (first, by hand). Then:
--   supabase migration repair --status reverted 20261120120200
-- To fill the days it was off, invoke ingest-climate-2026 once with
-- {"start_date": "2026-11-13"} after the cutover rows are deactivated.
select cron.alter_job((select jobid from cron.job where jobname = 'ingest-climate-2026-daily'), active := true);
