-- ROLLBACK for 20261118120200_ingest_picovale_cron.sql (run first, by hand).
-- Then: supabase migration repair --status reverted 20261118120200
select cron.unschedule('ingest-picovale');
