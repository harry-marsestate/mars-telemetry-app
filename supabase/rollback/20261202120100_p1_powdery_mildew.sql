-- Rollback for supabase/migrations/20261202120100_p1_powdery_mildew.sql: removes the three
-- database.pmi.* checks from the live system_health.run_p1_checks() (the block between the
-- winery checksum's error line and the next check) and the season_dates baseline.
-- Run BEFORE supabase/rollback/20261202120000_powdery_mildew_index.sql.
do $do$
declare
  v_def text := pg_get_functiondef('system_health.run_p1_checks()'::regprocedure);
  v_start int := position(E'\n  -- Powdery Mildew Index (20261202120000/120100' in v_def);
  v_end_marker constant text := $m$'database.pmi.season_dates', 'error', null, null, left(sqlerrm, 500));
  end;
$m$;
  v_end int := position(v_end_marker in v_def);
begin
  if v_start = 0 or v_end = 0 or v_end < v_start then
    raise notice 'run_p1_checks: no PMI block (already rolled back)';
  else
    execute substr(v_def, 1, v_start - 1) || substr(v_def, v_end + length(v_end_marker));
  end if;
  delete from system_health.health_baselines where check_id = 'database.pmi.season_dates';
end $do$;
