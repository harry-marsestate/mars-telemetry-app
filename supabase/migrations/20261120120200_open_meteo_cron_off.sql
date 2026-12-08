-- Open-Meteo retired per metric at the Picovale cutover (docs/picovale-pipeline-plan.md
-- §10.0.8, §10.11). NOT APPLIED until the owner's "go".
-- Every metric ingest-climate-2026 writes (air_temp, humidity, precipitation,
-- soil_moisture, soil_temp) is cut over in metric_source_cutover, so the daily
-- job is paused. Nothing is dropped: the job, the function and all stored
-- Open-Meteo rows stay. Open-Meteo serves nothing the estate still needs that
-- Picovale does not (solar was never ingested live).
-- Rollback: supabase/rollback/20261120120200_open_meteo_cron_off.sql (one line: active := true).
select cron.alter_job((select jobid from cron.job where jobname = 'ingest-climate-2026-daily'), active := false);
