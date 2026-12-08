-- P1 checks for the Powdery Mildew Index (migration 20261202120000,
-- docs/POWDERY-MILDEW-INDEX.md). Three checks, all [database], fail on mismatch:
--   database.pmi.dmi_table     the 110 Table 1 cells (low_from|high_from|printed|dmi) hash
--                              to the snapshot taken from the UC IPM page on 2026-12-05
--                              (docs/sources/ucipm-grape-powdery-mildew-table1.txt):
--                              md5 f9157f072fab41244f60337c25e9cdb1;
--   database.pmi.worked_example pmi_daily(2026) for 2026-06-20 .. 2026-07-01 gives DMI
--                              0.091 0.083 0.083 0.083 0.083 0.083 0.100 0.100 0.091 0.091
--                              0.091 0.083 (sum 1.062) from daily_weather;
--   database.pmi.season_dates  hash of the closed vintages' (2022-2026) pmi_season_dates
--                              rows (all columns except created_at) against its baseline
--                              (initialised by the first run): a silent edit fails. A
--                              deliberate replacement (recorded dates) re-baselines it.
--                              The table is NOT part of the four closed-vintage checksums.
--
-- Takes the LIVE system_health.run_p1_checks() and inserts the block right after the
-- winery closed-vintage checksum block (anchor: its error line, exactly once). Nothing
-- else changes; CREATE OR REPLACE keeps owner and grants. Uses v_obs, v_base, v_status,
-- v_run, already declared.
-- Rollback: supabase/rollback/20261202120100_p1_powdery_mildew.sql
do $do$
declare
  v_def text := pg_get_functiondef('system_health.run_p1_checks()'::regprocedure);
  v_anchor constant text := $a$    perform system_health.record_result(v_run, 'database', 'database.checksum.winery_closed_vintages', 'error', null, null, left(sqlerrm, 500));
  end;
$a$;
  v_block constant text := $b$
  -- Powdery Mildew Index (20261202120000/120100; docs/POWDERY-MILDEW-INDEX.md).
  begin
    select jsonb_build_object('cells', count(*),
             'md5', md5(string_agg(format('%s|%s|%s|%s', low_from, high_from, printed, coalesce(dmi::text, '')), E'\n' order by low_from, high_from)))
      into v_obs from public.pmi_dmi_table;
    perform system_health.record_result(v_run, 'database', 'database.pmi.dmi_table',
      case when v_obs = '{"cells": 110, "md5": "f9157f072fab41244f60337c25e9cdb1"}'::jsonb then 'pass' else 'fail' end, v_obs,
      '{"cells": 110, "md5": "f9157f072fab41244f60337c25e9cdb1"}'::jsonb,
      case when v_obs <> '{"cells": 110, "md5": "f9157f072fab41244f60337c25e9cdb1"}'::jsonb
           then 'pmi_dmi_table differs from the UC IPM Table 1 snapshot (docs/sources/ucipm-grape-powdery-mildew-table1.txt)' end);
  exception when others then
    perform system_health.record_result(v_run, 'database', 'database.pmi.dmi_table', 'error', null, null, left(sqlerrm, 500));
  end;

  begin
    select jsonb_build_object('dmi', jsonb_agg(dmi order by day), 'sum', sum(dmi), 'days', count(*))
      into v_obs from public.pmi_daily(2026)
     where day >= timestamptz '2026-06-20 00:00+00' and day <= timestamptz '2026-07-01 00:00+00';
    v_status := case when v_obs = '{"dmi": [0.091, 0.083, 0.083, 0.083, 0.083, 0.083, 0.100, 0.100, 0.091, 0.091, 0.091, 0.083], "sum": 1.062, "days": 12}'::jsonb
                     then 'pass' else 'fail' end;
    perform system_health.record_result(v_run, 'database', 'database.pmi.worked_example', v_status, v_obs,
      '{"dmi": [0.091, 0.083, 0.083, 0.083, 0.083, 0.083, 0.100, 0.100, 0.091, 0.091, 0.091, 0.083], "sum": 1.062, "days": 12}'::jsonb,
      case when v_status = 'fail' then 'pmi_daily(2026) no longer reproduces the worked example for 2026-06-20 .. 2026-07-01' end);
  exception when others then
    perform system_health.record_result(v_run, 'database', 'database.pmi.worked_example', 'error', null, null, left(sqlerrm, 500));
  end;

  begin
    select jsonb_build_object('rows', count(*),
             'md5', md5(string_agg((to_jsonb(t) - 'created_at')::text, E'\n' order by vintage)))
      into v_obs from public.pmi_season_dates t where vintage between 2022 and 2026;
    v_base := system_health.baseline_or_init('database.pmi.season_dates', v_obs);
    perform system_health.record_result(v_run, 'database', 'database.pmi.season_dates',
      case when v_base is null or v_base = v_obs then 'pass' else 'fail' end, v_obs, v_base,
      case when v_base is null then 'baseline initialised'
           when v_base <> v_obs then 'pmi_season_dates for a closed vintage (2022-2026) changed: re-baseline only if a migration replaced it deliberately' end);
  exception when others then
    perform system_health.record_result(v_run, 'database', 'database.pmi.season_dates', 'error', null, null, left(sqlerrm, 500));
  end;
$b$;
begin
  if (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 then
    raise exception 'run_p1_checks: the winery checksum error line was not found exactly once (the function changed)';
  end if;
  if position('database.pmi.' in v_def) > 0 then
    raise exception 'run_p1_checks: the PMI checks are already present';
  end if;
  execute replace(v_def, v_anchor, v_anchor || v_block);
end $do$;
