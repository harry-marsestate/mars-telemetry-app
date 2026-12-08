-- Rollback for 20261126120000_user_feedback.sql, 20261126120100_feedback_digest_cron.sql and 20261126120200_feedback_digest_grants.sql.
-- Removes the weekly job, the table (with its trigger, policies and any feedback
-- rows), the trigger function, and 'feedback-digest' from the run-log asset list
-- (its past run rows are removed first so the narrower check can be added).
-- Also undeploy the edge function: supabase functions delete feedback-digest
begin;
select cron.unschedule('feedback-digest') where exists (select 1 from cron.job where jobname = 'feedback-digest');
revoke select (id, full_name, first_name, last_name) on public.user_profiles from service_role;
drop table if exists public.user_feedback;
drop function if exists public.user_feedback_stamp();
delete from system_health.ingestion_runs where asset = 'feedback-digest';
alter table system_health.ingestion_runs drop constraint ingestion_runs_asset_check;
alter table system_health.ingestion_runs add constraint ingestion_runs_asset_check
  check (asset in ('ingest-innovint', 'ingest-climate-2026', 'ingest-ets-report', 'ingest-marsestates-site',
                   'backfill-climate-fullyear', 'ingest-picovale', 'promote-picovale'));
commit;
