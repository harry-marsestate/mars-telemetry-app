-- Rollback of 20261128120100_p1_backup_keep_decisions.sql: restores the
-- previous retention block of system_health.run_p1_checks() byte for byte (every
-- backup older than 30 days warns again, whatever is recorded). The decisions
-- stay in health_baselines (harmless; delete the row
-- 'database.backup.retention_decision' to remove them).
--   then: supabase migration repair --status reverted 20261128120100
do $do$
declare
  v_def text := pg_get_functiondef('system_health.run_p1_checks()'::regprocedure);
  v_old constant text := $new$  -- Backups kept for a rollback need a keep/drop decision after 30 days.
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
  v_new constant text := $old$  -- Backups kept for a rollback need a keep/drop decision after 30 days.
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
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'run_p1_checks: the keep-decision retention block was not found exactly once';
  end if;
  execute replace(v_def, v_old, v_new);
end $do$;
