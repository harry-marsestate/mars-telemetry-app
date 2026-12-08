-- P1 ingestion.ets_report.last_run: a refused payload that the weekly ETS
-- cloud task followed with a successful (or partial) run passes, with a note.
-- Before, ANY refused payload in 10 days warned, even when the retry a few
-- seconds later succeeded (2026-10-12, 11-02, 11-09, 11-23: the heartbeat sent
-- without "source", then with it). Still warns when: no successful or partial
-- run recorded; none in 10 days; or a refused payload has no successful or
-- partial run after it (so the latest attempt failed). Thresholds unchanged.
--
-- Takes the LIVE system_health.run_p1_checks() and replaces exactly the ETS
-- last_run block (must occur exactly once and equal the text from
-- 20261006120100 / 20261018120000). Nothing else changes; CREATE OR REPLACE
-- keeps owner and grants. Uses v_n2, already declared in the function.
-- Rollback: supabase/rollback/20261128120200_p1_ets_retry_success.sql
do $do$
declare
  v_def text := pg_get_functiondef('system_health.run_p1_checks()'::regprocedure);
  v_old constant text := $old$  -- ETS PDF report ingestion (migration 20261006120000; docs/ETS-INGEST.md).
  -- Warn only: the cloud task runs weekly and sends a heartbeat when there is
  -- no new report, so 10 days without a successful or partial run means it
  -- stopped; quarantined rows are refused analytes waiting for an operator.
  begin
    select jsonb_build_object('started_at', started_at, 'status', status, 'http_status', http_status, 'rows_written', rows_written,
                              'age_days', round(extract(epoch from now() - started_at) / 86400, 1))
      into v_obs
      from system_health.ingestion_runs where asset = 'ingest-ets-report' and status in ('success', 'partial')
     order by started_at desc limit 1;
    select count(*) into v_n from system_health.ingestion_runs
     where asset = 'ingest-ets-report' and status = 'error' and started_at > now() - interval '10 days';
    v_obs := coalesce(v_obs, '{}'::jsonb) || jsonb_build_object('error_runs_10d', v_n);
    v_status := case when v_obs->>'started_at' is null or (v_obs->>'age_days')::numeric > 10 or v_n > 0 then 'warn' else 'pass' end;
    perform system_health.record_result(v_run, 'ingestion', 'ingestion.ets_report.last_run', v_status, v_obs,
      jsonb_build_object('max_age_days', 10, 'error_runs_10d', 0),
      case when v_obs->>'started_at' is null then 'no successful ingest-ets-report run recorded (has the weekly cloud task started?)'
           when (v_obs->>'age_days')::numeric > 10 then 'no successful ingest-ets-report run in 10 days: the weekly cloud task has stopped or is failing'
           when v_n > 0 then 'ingest-ets-report refused a payload in the last 10 days (see ingestion_runs.error)' end);
  exception when others then
    perform system_health.record_result(v_run, 'ingestion', 'ingestion.ets_report.last_run', 'error', null, null, left(sqlerrm, 500));
  end;
$old$;
  v_new constant text := $new$  -- ETS PDF report ingestion (migration 20261006120000; docs/ETS-INGEST.md).
  -- Warn only: the cloud task runs weekly and sends a heartbeat when there is
  -- no new report, so 10 days without a successful or partial run means it
  -- stopped; quarantined rows are refused analytes waiting for an operator.
  -- A refused payload followed by a later successful or partial run (the
  -- task retried) passes with a note; it warns when the latest attempt was
  -- refused, or there is no success in 10 days (20261128120200).
  begin
    select jsonb_build_object('started_at', started_at, 'status', status, 'http_status', http_status, 'rows_written', rows_written,
                              'age_days', round(extract(epoch from now() - started_at) / 86400, 1))
      into v_obs
      from system_health.ingestion_runs where asset = 'ingest-ets-report' and status in ('success', 'partial')
     order by started_at desc limit 1;
    select count(*) into v_n from system_health.ingestion_runs
     where asset = 'ingest-ets-report' and status = 'error' and started_at > now() - interval '10 days';
    -- refused payloads with no successful or partial run after them
    select count(*) into v_n2 from system_health.ingestion_runs e
     where e.asset = 'ingest-ets-report' and e.status = 'error' and e.started_at > now() - interval '10 days'
       and not exists (select 1 from system_health.ingestion_runs s
                        where s.asset = 'ingest-ets-report' and s.status in ('success', 'partial') and s.started_at > e.started_at);
    v_obs := coalesce(v_obs, '{}'::jsonb) || jsonb_build_object('error_runs_10d', v_n, 'errors_not_followed_by_success', v_n2,
      'latest_attempt_status', (select status from system_health.ingestion_runs where asset = 'ingest-ets-report' order by started_at desc limit 1));
    v_status := case when v_obs->>'started_at' is null or (v_obs->>'age_days')::numeric > 10 or v_n2 > 0 then 'warn' else 'pass' end;
    perform system_health.record_result(v_run, 'ingestion', 'ingestion.ets_report.last_run', v_status, v_obs,
      jsonb_build_object('max_age_days', 10, 'errors_not_followed_by_success', 0),
      case when v_obs->>'started_at' is null then 'no successful ingest-ets-report run recorded (has the weekly cloud task started?)'
           when (v_obs->>'age_days')::numeric > 10 then 'no successful ingest-ets-report run in 10 days: the weekly cloud task has stopped or is failing'
           when v_n2 > 0 then 'ingest-ets-report refused its latest payload(s) with no successful run since (see ingestion_runs.error)'
           when v_n > 0 then 'note: ' || v_n || ' refused payload(s) in the last 10 days, each followed by a successful run (the task retried)' end);
  exception when others then
    perform system_health.record_result(v_run, 'ingestion', 'ingestion.ets_report.last_run', 'error', null, null, left(sqlerrm, 500));
  end;
$new$;
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'run_p1_checks: the ETS last_run block was not found exactly once (already migrated, or the function changed)';
  end if;
  execute replace(v_def, v_old, v_new);
end $do$;
