-- Picovale: every station's battery on the dashboard (operators only).
-- docs/picovale-pipeline-plan.md §10.12. CLI-safe (no system_health object).
-- Rollback: supabase/rollback/20261121120000_picovale_station_batteries.sql.
--
-- Before: only the weather station's battery (marsw 1065) was promoted, as
-- station_battery_v; the two soil stations' batteries (marssm1 1077 = Block 3,
-- marssm2 1078 = Block 2) stayed in picovale.readings ("health only").
-- After:
--  1. Per-station keys station_battery_v_1077 and station_battery_v_1078,
--     operators only, like station_battery_v (which stays the key for 1065:
--     its rows are not renamed).
--  2. picovale.channels maps the two soil-station BATTERY channels to them
--     (scope 'estate': a station-health series, not a block measurement).
--  3. domain_reality() reports the three battery keys, so the chat and MCP
--     (which fail closed on an unreported domain) can return them to
--     operators. Customers are unaffected: RLS hides operator-only metrics,
--     so their domain_reality shows them as not available.
--  4. Promote once: the two new series from the 2026-11-13 cutover.
set local lock_timeout = '3s';

insert into public.metric_registry (metric_key, label, unit, decimals, source_system, scope_level, min_role, is_derived)
values ('station_battery_v_1077', 'Station battery, soil station Block 3', 'V', 2, 'picovale', 'estate', 'operator', false),
       ('station_battery_v_1078', 'Station battery, soil station Block 2', 'V', 2, 'picovale', 'estate', 'operator', false);

update picovale.channels set metric_key = 'station_battery_v_1077', scope = 'estate',
       note = 'soil-station battery; promoted as station_battery_v_1077 (operators only) since 20261121120000'
 where namekey = 'marssm1' and field = 'BATTERY';
update picovale.channels set metric_key = 'station_battery_v_1078', scope = 'estate',
       note = 'soil-station battery; promoted as station_battery_v_1078 (operators only) since 20261121120000'
 where namekey = 'marssm2' and field = 'BATTERY';

do $do$
declare
  v_def text := pg_get_functiondef('public.domain_reality(integer[])'::regprocedure);
  v_old constant text := $o$'soil_moisture_32in','soil_moisture_40in','soil_moisture_48in'];$o$;
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'domain_reality: domain list anchor not found exactly once';
  end if;
  execute replace(v_def, v_old, $n$'soil_moisture_32in','soil_moisture_40in','soil_moisture_48in',
                                   'station_battery_v','station_battery_v_1077','station_battery_v_1078'];$n$);
end $do$;

do $$
declare r jsonb := picovale.promote(null);
begin
  raise notice 'picovale.promote(null): %', r;
end $$;
