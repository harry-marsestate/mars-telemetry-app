-- P1: one check for the daily marsestates.com copy (docs/site-knowledge.md).
-- Takes the LIVE system_health.run_p1_checks() and inserts one block before
-- its final `return v_run;`, which must occur exactly once (20261102120000
-- edited the live text in place, so no migration file holds the full current
-- definition). Nothing else in the function changes; CREATE OR REPLACE keeps
-- its owner and grants. Rollback: supabase/rollback/20261103120000_marsestates_site_knowledge.sql
-- removes exactly this block.
--   ingestion.site.last_run -- fail: no run, the newest run an error or over
--                              26 hours old, or no page stored;
--                              warn: the newest run partial.
do $do$
declare
  v_def text := pg_get_functiondef('system_health.run_p1_checks()'::regprocedure);
  v_anchor constant text := E'  return v_run;\n';
  v_block constant text := $block$  -- marsestates.com copy (ingest-marsestates-site)
  -- Daily at 11:20 UTC (migration 20261103120000). A failed run keeps the
  -- previous copy, so the chat still answers; this says it is going stale.
  begin
    select jsonb_build_object('started_at', started_at, 'status', status, 'http_status', http_status, 'rows_written', rows_written,
                              'age_hours', round(extract(epoch from now() - started_at) / 3600, 1), 'error', left(error, 300))
      into v_obs
      from system_health.ingestion_runs where asset = 'ingest-marsestates-site' order by started_at desc limit 1;
    select count(*) into v_n from public.site_pages;
    select count(*) into v_n2 from public.site_chunks;
    v_obs := coalesce(v_obs, '{}'::jsonb) || jsonb_build_object('pages_stored', v_n, 'chunks_stored', v_n2);
    v_status := case when v_obs->>'started_at' is null or v_obs->>'status' = 'error'
                       or (v_obs->>'age_hours')::numeric > 26 or v_n = 0 then 'fail'
                     when v_obs->>'status' = 'partial' then 'warn' else 'pass' end;
    perform system_health.record_result(v_run, 'ingestion', 'ingestion.site.last_run', v_status, v_obs,
      jsonb_build_object('status', 'success', 'max_age_hours', 26, 'pages_stored', '> 0'),
      case when v_obs->>'started_at' is null then 'no ingest-marsestates-site run recorded (is the cron job scheduled?)'
           when v_obs->>'status' = 'error' then 'the last marsestates.com copy failed (site unreachable or its layout changed; see ingestion_runs.error); the chat keeps the previous copy'
           when (v_obs->>'age_hours')::numeric > 26 then 'no marsestates.com copy in 26 hours: the daily job has stopped'
           when v_n = 0 then 'no marsestates.com pages stored: the chat cannot answer website questions'
           when v_obs->>'status' = 'partial' then 'the last marsestates.com copy skipped some pages (see ingestion_runs.detail)' end);
  exception when others then
    perform system_health.record_result(v_run, 'ingestion', 'ingestion.site.last_run', 'error', null, null, left(sqlerrm, 500));
  end;
  -- end marsestates.com copy
$block$;
begin
  if (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 then
    raise exception 'run_p1_checks: final "return v_run;" not found exactly once';
  end if;
  if position('ingestion.site.last_run' in v_def) > 0 then
    raise exception 'run_p1_checks already has ingestion.site.last_run';
  end if;
  execute replace(v_def, v_anchor, v_block || E'\n' || v_anchor);
end $do$;

revoke all on function system_health.run_p1_checks() from public, anon, authenticated, service_role;
