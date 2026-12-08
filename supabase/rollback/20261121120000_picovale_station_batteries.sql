-- ROLLBACK for 20261121120000_picovale_station_batteries.sql (by hand, one
-- transaction). Then: supabase migration repair --status reverted 20261121120000
-- Removes only the two series this migration promoted (the landing rows in
-- picovale.readings stay) and restores the channels and domain_reality.
begin;
set local lock_timeout = '3s';
delete from public.sensor_readings where metric_key in ('station_battery_v_1077', 'station_battery_v_1078');
update picovale.channels set metric_key = null, scope = 'health', note = 'soil-station battery: landing/health only'
 where namekey in ('marssm1', 'marssm2') and field = 'BATTERY';
do $do$
declare
  v_def text := pg_get_functiondef('public.domain_reality(integer[])'::regprocedure);
  v_new constant text := $n$'soil_moisture_32in','soil_moisture_40in','soil_moisture_48in',
                                   'station_battery_v','station_battery_v_1077','station_battery_v_1078'];$n$;
begin
  if (length(v_def) - length(replace(v_def, v_new, ''))) / length(v_new) <> 1 then
    raise exception 'domain_reality: rollback anchor not found exactly once';
  end if;
  execute replace(v_def, v_new, $o$'soil_moisture_32in','soil_moisture_40in','soil_moisture_48in'];$o$);
end $do$;
delete from public.metric_registry where metric_key in ('station_battery_v_1077', 'station_battery_v_1078');
commit;
