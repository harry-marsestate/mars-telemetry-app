-- P1 database.backup.retention_decision: honour recorded keep decisions.
--
-- The check warned for every table in schema backup older than 30 days, and its
-- expected value said "or a decision recorded", but nothing read a decision.
-- Decisions now live in system_health.health_baselines under the check's own id,
-- set with system_health.set_baseline() (the documented P1 mechanism; it records
-- who set it, why, and when):
--   {"decisions": {"backup.<table>": {"decision": "keep", "review_by": "YYYY-MM-DD",
--                                    "protects": "...", "decided_by": "..."}}}
-- A table older than 30 days passes while it has decision "keep" and review_by is
-- today or later; once review_by passes it warns again. Nothing is ever dropped
-- automatically. The observed value lists each backup's decision and review date.
--
-- Takes the LIVE system_health.run_p1_checks() and replaces exactly the
-- retention block (it must occur exactly once and equal the text from
-- 20261001140000 / 20261018120000). Nothing else in the function changes;
-- CREATE OR REPLACE keeps its owner and grants.
-- Rollback: supabase/rollback/20261128120100_p1_backup_keep_decisions.sql
do $do$
declare
  v_def text := pg_get_functiondef('system_health.run_p1_checks()'::regprocedure);
  v_old constant text := $old$  -- Backups kept for a rollback need a keep/drop decision after 30 days.
  -- Never dropped automatically. Age from the table name's _YYYYMMDD suffix.
  begin
    select coalesce(jsonb_agg(jsonb_build_object('table', 'backup.' || c.relname,
             'taken', to_date(substring(c.relname from '_(\d{8})$'), 'YYYYMMDD'),
             'age_days', current_date - to_date(substring(c.relname from '_(\d{8})$'), 'YYYYMMDD')) order by c.relname), '[]')
      into v_obs
      from pg_class c
     where c.relnamespace = to_regnamespace('backup') and c.relkind = 'r' and c.relname ~ '_\d{8}$';
    select count(*) into v_n from jsonb_array_elements(v_obs) e where (e->>'age_days')::int > 30;
    perform system_health.record_result(v_run, 'database', 'database.backup.retention_decision',
      case when v_n > 0 then 'warn' else 'pass' end, jsonb_build_object('backups', v_obs), '{"age_days": "<= 30, or a decision recorded"}'::jsonb,
      case when v_n > 0 then v_n || ' backup table(s) older than 30 days are due a keep/drop decision (never auto-dropped; docs/SECURITY.md)' end);
  exception when others then
    perform system_health.record_result(v_run, 'database', 'database.backup.retention_decision', 'error', null, null, left(sqlerrm, 500));
  end;
$old$;
  v_new constant text := $new$  -- Backups kept for a rollback need a keep/drop decision after 30 days.
  -- Never dropped automatically. Age from the table name's _YYYYMMDD suffix.
  -- A keep decision (health_baselines 'database.backup.retention_decision',
  -- value->'decisions'->'backup.<table>', set with system_health.set_baseline)
  -- passes the table until its review_by date (20261128120100).
  declare
    v_dec jsonb;
  begin
    select coalesce(value->'decisions', '{}') into v_dec
      from system_health.health_baselines where check_id = 'database.backup.retention_decision';
    v_dec := coalesce(v_dec, '{}');
    select coalesce(jsonb_agg(jsonb_build_object('table', 'backup.' || c.relname,
             'taken', to_date(substring(c.relname from '_(\d{8})$'), 'YYYYMMDD'),
             'age_days', current_date - to_date(substring(c.relname from '_(\d{8})$'), 'YYYYMMDD'),
             'decision', v_dec->('backup.' || c.relname)->>'decision',
             'review_by', v_dec->('backup.' || c.relname)->>'review_by') order by c.relname), '[]')
      into v_obs
      from pg_class c
     where c.relnamespace = to_regnamespace('backup') and c.relkind = 'r' and c.relname ~ '_\d{8}$';
    select count(*) into v_n from jsonb_array_elements(v_obs) e
     where (e->>'age_days')::int > 30
       and not coalesce(e->>'decision' = 'keep' and (e->>'review_by')::date >= current_date, false);
    perform system_health.record_result(v_run, 'database', 'database.backup.retention_decision',
      case when v_n > 0 then 'warn' else 'pass' end, jsonb_build_object('backups', v_obs),
      '{"age_days": "<= 30, or a keep decision whose review_by date has not passed"}'::jsonb,
      case when v_n > 0 then v_n || ' backup table(s) older than 30 days have no current keep decision (none recorded, or its review date passed); never auto-dropped; docs/SECURITY.md' end);
  exception when others then
    perform system_health.record_result(v_run, 'database', 'database.backup.retention_decision', 'error', null, null, left(sqlerrm, 500));
  end;
$new$;
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'run_p1_checks: the retention_decision block was not found exactly once (already migrated, or the function changed)';
  end if;
  execute replace(v_def, v_old, v_new);
end $do$;
