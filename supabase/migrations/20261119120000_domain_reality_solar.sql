-- No simulated data (owner decision 2026-11-18; docs/SECURITY.md, "No
-- simulated data"): solar becomes data-driven in domain_reality().
--
-- domain_reality() hard-coded ('solar', false) because the dashboard's solar
-- panel never read the database (it drew a simulated curve). The panel now
-- plots the stored real model solar (Open-Meteo ECMWF IFS: 2022-2025 in full,
-- Nov 1 - Dec 31 2025 of vintage 2026), so solar is real for a vintage exactly
-- when a real source has rows for it -- the same rule as every other sensor
-- domain (real_metric_vintage_counts over real_data_sources).
-- Nothing else changes: same signature, return type, volatility, security and
-- grants (create or replace). No stored row and no P1 baseline changes.
-- Rollback: supabase/rollback/20261119120000_domain_reality_solar.sql
set local lock_timeout = '3s';

do $do$
declare
  v_def text := pg_get_functiondef('public.domain_reality(integer[])'::regprocedure);
  v_pair text[];
begin
  foreach v_pair slice 1 in array array[
    [$a$'irrigation_volume','wind_speed','wind_dir','uv',$a$, $a$'irrigation_volume','wind_speed','wind_dir','uv','solar',$a$],
    [$a$(values ('lot_analyses', true), ('vessels', true), ('solar', false)) as f(dom, real_flag)$a$, $a$(values ('lot_analyses', true), ('vessels', true)) as f(dom, real_flag)$a$]
  ] loop
    if (length(v_def) - length(replace(v_def, v_pair[1], ''))) / length(v_pair[1]) <> 1 then
      raise exception 'domain_reality text not found exactly once: %', v_pair[1];
    end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;
  execute v_def;
end $do$;
