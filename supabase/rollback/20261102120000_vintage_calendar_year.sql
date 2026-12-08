-- ROLLBACK for 20261102120000_vintage_calendar_year.sql (run by hand, in one
-- transaction; then: supabase migration repair --status reverted 20261102120000).
-- Restores the Nov 1 harvest-year rule, relabels the same row sets back
-- (Nov-Dec rows our rule assigned -> next year's vintage, which must be in
-- public.vintages), the old daily_derived, the 07:05 UTC sync and the P1 text.
begin;

create or replace function public.harvest_vintage(p_ts timestamp with time zone)
 returns integer
 language sql
 immutable
 set search_path to 'public'
as $function$
  select extract(year from p_ts at time zone 'America/Los_Angeles')::int
       + case when extract(month from p_ts at time zone 'America/Los_Angeles') >= 11 then 1 else 0 end
$function$;

update public.sensor_readings
   set vintage = public.harvest_vintage(recorded_at)
 where source_system in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land')
   and vintage is distinct from public.harvest_vintage(recorded_at);

update public.daily_weather
   set vintage = extract(year from day at time zone 'UTC')::int + 1
 where extract(month from day at time zone 'UTC') >= 11
   and vintage = extract(year from day at time zone 'UTC')::int;

-- Lab samples: only those the forward migration relabelled can be told apart
-- by date; a wine-lot vintage is never dated Nov-Dec of the year before it.
-- If the forward run relabelled any (its dry-run prints the count), list
-- their ids from the dry-run output and set them back by id.

create or replace view public.daily_derived with (security_invoker = true) as
 WITH d AS (
         SELECT daily_weather.vintage,
            daily_weather.day,
            daily_weather.tmax_f,
            daily_weather.tmin_f,
            daily_weather.tavg_f,
            daily_weather.dtr_f,
            daily_weather.rh_avg,
            daily_weather.solar_avg,
            daily_weather.wind_avg,
            daily_weather.vpd_peak_kpa
           FROM daily_weather
        ), gdd AS (
         SELECT d.vintage,
            d.day,
            GREATEST(0::numeric, (d.tmax_f + d.tmin_f) / 2::numeric - 50::numeric) AS gdd_day,
            d.dtr_f,
            0.6108 * exp(17.27 * ((d.tavg_f - 32::numeric) * 5::numeric / 9::numeric) / ((d.tavg_f - 32::numeric) * 5::numeric / 9::numeric + 237.3)) * (1::numeric - d.rh_avg / 100.0) AS vpd_kpa,
            0.0023 * ((d.tavg_f - 32::numeric) * 5::numeric / 9::numeric + 17.8) * sqrt(GREATEST(0::numeric, (d.tmax_f - d.tmin_f) * 5::numeric / 9::numeric)) * 15.0 / 25.4 AS et0_in,
            d.vpd_peak_kpa
           FROM d
          WHERE EXTRACT(doy FROM d.day) >= 91::numeric AND EXTRACT(year FROM (d.day AT TIME ZONE 'UTC'::text)) = d.vintage::numeric
        )
 SELECT gdd.vintage,
    gdd.day,
    gdd.gdd_day,
    gdd.dtr_f,
    gdd.vpd_kpa,
    gdd.et0_in,
    sum(gdd.gdd_day) OVER (PARTITION BY gdd.vintage ORDER BY gdd.day) AS gdd_cumulative,
    gdd.gdd_day * COALESCE(c.scalar, 1::numeric) AS gdd_day_calibrated,
    sum(gdd.gdd_day * COALESCE(c.scalar, 1::numeric)) OVER (PARTITION BY gdd.vintage ORDER BY gdd.day) AS gdd_cumulative_calibrated,
    gdd.dtr_f * COALESCE(c.scalar, 1::numeric) AS dtr_f_calibrated,
    gdd.vpd_peak_kpa
   FROM gdd
     LEFT JOIN vintage_climate_calibration c ON c.vintage = gdd.vintage;

select cron.alter_job((select jobid from cron.job where jobname = 'vintage-current-sync'), schedule := '5 7 * * *');
select public.sync_current_vintage();

do $$
declare
  v_def text := pg_get_functiondef('system_health.run_p1_checks()'::regprocedure);
  v_pair text[];
begin
  foreach v_pair slice 1 in array array[
    ['-- Vintage = calendar year, Pacific (public.harvest_vintage).', '-- Vintage = harvest year, starting Nov 1 Pacific (public.harvest_vintage).'],
    ['hours); warn from 14 days before Jan 1 if the next vintage is missing.', 'hours); warn from 14 days before Nov 1 if the next vintage is missing.'],
    ['real climate rows whose vintage breaks the vintage rule (the Pacific calendar year)', 'real climate rows whose vintage breaks the harvest-year rule (Nov 1 Pacific starts next vintage)'],
    ['the current vintage is not in public.vintages', 'the current harvest vintage is not in public.vintages'],
    ['the next vintage starts Jan 1 and is not in public.vintages yet', 'the next vintage starts Nov 1 and is not in public.vintages yet']
  ] loop
    if (length(v_def) - length(replace(v_def, v_pair[1], ''))) / length(v_pair[1]) <> 1 then
      raise exception 'run_p1_checks text not found exactly once: %', v_pair[1];
    end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;
  execute v_def;
end $$;

commit;
