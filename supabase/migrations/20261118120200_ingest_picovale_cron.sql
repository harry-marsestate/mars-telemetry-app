-- ingest-picovale every 15 minutes (docs/picovale-pipeline-plan.md §9.2).
-- 13,28,43,58: stations stamp between :02 and :14 past each quarter and
-- publish 3-16 min later; this also staggers it off offset-sync (*/10) and the
-- daily jobs. Same call shape as offset-sync: the key is read from Vault by
-- name at call time, never embedded. 288 Picovale calls a day (approved).
-- Rollback: supabase/rollback/20261118120200_ingest_picovale_cron.sql
select cron.schedule('ingest-picovale', '13,28,43,58 * * * *', $cmd$
  select net.http_post(
    url := 'https://wwdpunaefaiazsjamrkc.supabase.co/functions/v1/ingest-picovale',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', (
        select decrypted_secret from vault.decrypted_secrets
        where name = 'edge_functions_secret_key'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 150000
  );
$cmd$);
