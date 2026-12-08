-- Weekly feedback digest (supabase/functions/feedback-digest): every Monday at
-- 08:00 America/New_York. pg_cron runs in UTC, so the job fires at 12:00 and
-- 13:00 UTC on Mondays and the function proceeds only on the call that is
-- 08:xx in New York (EDT: 12:00 UTC; EST: 13:00 UTC); the other call returns
-- without sending or logging. Same call shape as the other jobs: the key is
-- read from Vault by name at call time, never embedded.
-- Every real run (sent / skipped: no new feedback / failed) is logged to
-- system_health.ingestion_runs as asset 'feedback-digest'.
-- Disable: select cron.unschedule('feedback-digest');

alter table system_health.ingestion_runs drop constraint ingestion_runs_asset_check;
alter table system_health.ingestion_runs add constraint ingestion_runs_asset_check
  check (asset in ('ingest-innovint', 'ingest-climate-2026', 'ingest-ets-report', 'ingest-marsestates-site',
                   'backfill-climate-fullyear', 'ingest-picovale', 'promote-picovale', 'feedback-digest'));

select cron.schedule('feedback-digest', '0 12,13 * * 1', $cmd$
  select net.http_post(
    url := 'https://wwdpunaefaiazsjamrkc.supabase.co/functions/v1/feedback-digest',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', (
        select decrypted_secret from vault.decrypted_secrets
        where name = 'edge_functions_secret_key'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
$cmd$);
