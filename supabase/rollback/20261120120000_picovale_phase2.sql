-- ROLLBACK for 20261120120000_picovale_phase2.sql (by hand, one transaction,
-- AFTER the rollbacks of 20261120120200 and 20261120120100). Then:
--   supabase migration repair --status reverted 20261120120000
-- Restores the reader definitions byte for byte and removes the promoted
-- Picovale rows from sensor_readings (the landing rows in picovale.readings
-- stay: re-promotable). daily_weather for the touched days is re-derived from
-- the restored readers (Open-Meteo). Re-enable the Open-Meteo cron (its own
-- rollback) and run ingest-climate-2026 once with start_date 2026-11-13 to
-- fill the hours written while it was off.
begin;
set local lock_timeout = '3s';
CREATE OR REPLACE FUNCTION public.series_bucketed(p_metric text, p_block text, p_vintage integer, p_start timestamp with time zone, p_end timestamp with time zone, p_bucket interval, p_agg text DEFAULT 'avg'::text)
 RETURNS TABLE(t timestamp with time zone, v numeric)
 LANGUAGE sql
 STABLE
AS $function$
  select gs.b as t,
    case when p_agg = 'sum' then sum(r.value) else avg(r.value) end as v
  from generate_series(p_start, p_end, p_bucket) as gs(b)
  left join sensor_readings r
    on r.recorded_at >= gs.b
   and r.recorded_at <  gs.b + p_bucket
   and r.metric_key = p_metric
   and (p_block is null or r.block_id = p_block)
   and (p_vintage is null or r.vintage = p_vintage)
   and (
     r.source_system in (select source_system from real_data_sources)
     -- vintage passed: unchanged from 20260826000001
     or (p_vintage is not null and not exists (
       select 1 from sensor_readings r2
       where r2.metric_key = p_metric
         and r2.vintage = p_vintage
         and r2.source_system in (select source_system from real_data_sources)
         and (p_block is null or r2.block_id = p_block or r2.block_id is null)
     ))
     -- no vintage: a mock row counts only if its OWN vintage has no real rows
     or (p_vintage is null and (r.vintage is null or r.vintage <> all (array(
       select distinct r2.vintage from sensor_readings r2
       where r2.metric_key = p_metric
         and r2.vintage is not null
         and r2.source_system in (select source_system from real_data_sources)
         and (p_block is null or r2.block_id = p_block or r2.block_id is null)
     ))))
   )
  group by gs.b
  order by gs.b
$function$;
CREATE OR REPLACE FUNCTION public.latest_reading(p_metric text, p_block text, p_vintage integer, p_as_of timestamp with time zone, p_agg text DEFAULT 'avg'::text)
 RETURNS TABLE(t timestamp with time zone, v numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with eligible as (
    select r.recorded_at, r.value
    from public.sensor_readings r
    where r.metric_key = p_metric
      and (p_block is null or r.block_id = p_block)
      and (p_vintage is null or r.vintage = p_vintage)
      and r.recorded_at <= p_as_of
      and r.value is not null
      and (
        r.source_system in (select source_system from public.real_data_sources)
        or (p_vintage is not null and not exists (
          select 1 from public.sensor_readings r2
          where r2.metric_key = p_metric
            and r2.vintage = p_vintage
            and r2.source_system in (select source_system from public.real_data_sources)
            and (p_block is null or r2.block_id = p_block or r2.block_id is null)
        ))
        or (p_vintage is null and (r.vintage is null or r.vintage <> all (array(
          select distinct r2.vintage from public.sensor_readings r2
          where r2.metric_key = p_metric
            and r2.vintage is not null
            and r2.source_system in (select source_system from public.real_data_sources)
            and (p_block is null or r2.block_id = p_block or r2.block_id is null)
        ))))
      )
  ), newest as (
    select max(recorded_at) as t from eligible
  )
  select n.t,
    case when p_agg = 'sum' then sum(e.value) else avg(e.value) end as v
  from newest n
  join eligible e on e.recorded_at = n.t
  group by n.t
$function$;
CREATE OR REPLACE FUNCTION public.anomalies_eval(p_vintage integer, p_as_of timestamp with time zone, p_tab text DEFAULT 'vineyard'::text)
 RETURNS TABLE(rule_key text, tab text, severity text, title text, message text, metric_key text, block_id text, tank_id text, observed_value numeric, evaluated_at timestamp with time zone)
 LANGUAGE sql
 STABLE
AS $function$
  with latest_sensor as materialized (
    select distinct on (metric_key, coalesce(block_id,''), coalesce(tank_id,''))
      metric_key, block_id, tank_id, value, recorded_at
    from sensor_readings
    where vintage = p_vintage
      and recorded_at <= p_as_of
      -- not the hours the full-calendar-year backfill added (20261111120000):
      -- Open-Meteo hours outside Apr - Oct from before the live ingest began
      -- (2026-04-01 Pacific). None existed before it, so winter snapshots of
      -- 2022 - 2026 evaluate exactly what they did; the live ingest's own
      -- hours (Nov 2026 on) are evaluated as before.
      and not (source_system in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land')
               and recorded_at < timestamptz '2026-04-01 00:00 America/Los_Angeles'
               and extract(month from recorded_at at time zone 'America/Los_Angeles') not between 4 and 10)
    order by metric_key, coalesce(block_id,''), coalesce(tank_id,''), recorded_at desc
  ),
  latest_derived_row as materialized (
    select gdd_cumulative, dtr_f, vpd_kpa, et0_in, vpd_peak_kpa, day
    from daily_derived
    where vintage = p_vintage
      and day <= p_as_of
      -- the days daily_derived returned before 20261111120000 (it dropped
      -- day-of-year < 91), less the days the backfill adds or fills
      -- (outside Apr - Oct, before 2026-04-01)
      and extract(doy from day) >= 91
      and not (day < timestamptz '2026-04-01 00:00 UTC' and extract(month from day at time zone 'UTC') not between 4 and 10)
    order by day desc
    limit 1
  ),
  derived_unpivot as (
    select 'gdd'::text as metric_key, null::text as block_id, null::text as tank_id, gdd_cumulative as value, day::timestamptz as recorded_at from latest_derived_row
    union all
    select 'dtr', null, null, dtr_f, day::timestamptz from latest_derived_row
    union all
    select 'vpd', null, null, vpd_kpa, day::timestamptz from latest_derived_row
    union all
    select 'et0', null, null, et0_in, day::timestamptz from latest_derived_row
    union all
    select 'vpd_peak', null, null, vpd_peak_kpa, day::timestamptz from latest_derived_row
  ),
  all_latest as (
    select * from latest_sensor
    union all
    select * from derived_unpivot
  ),
  evaluated as (
    select
      t.rule_key, t.tab, t.severity, t.title, t.message,
      t.metric_key, a.block_id, a.tank_id,
      a.value as observed_value, a.recorded_at as evaluated_at,
      case
        when t.operator = 'lt' then a.value < t.threshold
        when t.operator = 'gt' then a.value > t.threshold
      end as breached
    from anomaly_thresholds t
    join all_latest a on a.metric_key = t.metric_key
    where t.enabled
      and t.tab = p_tab
      and a.recorded_at >= p_as_of - (t.window_hours || ' hours')::interval
      and (
        case
          when t.valid_from_doy is null and t.valid_to_doy is null then true
          when coalesce(t.valid_from_doy,1) <= coalesce(t.valid_to_doy,366)
            then extract(doy from p_as_of) between coalesce(t.valid_from_doy,1) and coalesce(t.valid_to_doy,366)
          else extract(doy from p_as_of) >= t.valid_from_doy or extract(doy from p_as_of) <= t.valid_to_doy
        end
      )
  )
  select rule_key, tab, severity, title, message, metric_key, block_id, tank_id,
         observed_value, evaluated_at
  from evaluated
  where breached
$function$;
CREATE OR REPLACE FUNCTION public.refresh_daily_weather_range(p_vintage integer, p_start date, p_end date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  pad_start timestamptz := (p_start::timestamp - interval '1 day') at time zone 'America/Los_Angeles';
  pad_end   timestamptz := (p_end::timestamp + interval '2 days') at time zone 'America/Los_Angeles';
begin
  with hourly_raw as (
    select vintage, source_system,
      (recorded_at at time zone 'America/Los_Angeles')::date::timestamptz as day,
      metric_key, value
    from sensor_readings
    where vintage = p_vintage
      and metric_key in ('air_temp','humidity','solar','wind_speed')
      and recorded_at >= pad_start and recorded_at < pad_end
  ),
  real_scope as (
    select distinct vintage, metric_key
    from hourly_raw where source_system = 'open_meteo_ecmwf_ifs'
  ),
  hourly as (
    select h.vintage, h.day, h.metric_key, h.value
    from hourly_raw h
    left join real_scope rs on rs.vintage = h.vintage and rs.metric_key = h.metric_key
    where rs.vintage is null or h.source_system = 'open_meteo_ecmwf_ifs'
  ),
  hourly_raw_ts as (
    select vintage, source_system, recorded_at, metric_key, value
    from sensor_readings
    where vintage = p_vintage
      and metric_key in ('air_temp','humidity')
      and recorded_at >= pad_start and recorded_at < pad_end
  ),
  hourly_ts as (
    select h.vintage, h.recorded_at, h.metric_key, h.value
    from hourly_raw_ts h
    left join real_scope rs on rs.vintage = h.vintage and rs.metric_key = h.metric_key
    where rs.vintage is null or h.source_system = 'open_meteo_ecmwf_ifs'
  ),
  hourly_vpd as (
    select
      t.vintage,
      (t.recorded_at at time zone 'America/Los_Angeles')::date::timestamptz as day,
      (0.6108 * exp(17.27 * ((t.value - 32) * 5.0/9) / (((t.value - 32) * 5.0/9) + 237.3)))
        * (1 - h.value / 100.0) as vpd_kpa_hourly
    from hourly_ts t
    join hourly_ts h
      on h.vintage = t.vintage and h.recorded_at = t.recorded_at and h.metric_key = 'humidity'
    where t.metric_key = 'air_temp'
  ),
  daily_vpd_peak as (
    select vintage, day, max(vpd_kpa_hourly) as vpd_peak_kpa
    from hourly_vpd
    group by vintage, day
  ),
  computed as (
    select
      hourly.vintage, hourly.day,
      max(value) filter (where metric_key='air_temp')  as tmax_f,
      min(value) filter (where metric_key='air_temp')  as tmin_f,
      avg(value) filter (where metric_key='air_temp')  as tavg_f,
      max(value) filter (where metric_key='air_temp') - min(value) filter (where metric_key='air_temp') as dtr_f,
      avg(value) filter (where metric_key='humidity')  as rh_avg,
      avg(value) filter (where metric_key='solar')     as solar_avg,
      avg(value) filter (where metric_key='wind_speed') as wind_avg,
      max(dvp.vpd_peak_kpa) as vpd_peak_kpa
    from hourly
    left join daily_vpd_peak dvp on dvp.vintage = hourly.vintage and dvp.day = hourly.day
    where hourly.day >= p_start::timestamptz and hourly.day < (p_end + 1)::timestamptz
    group by hourly.vintage, hourly.day
  )
  insert into daily_weather (vintage, day, tmax_f, tmin_f, tavg_f, dtr_f, rh_avg, solar_avg, wind_avg, vpd_peak_kpa)
  select vintage, day, tmax_f, tmin_f, tavg_f, dtr_f, rh_avg, solar_avg, wind_avg, vpd_peak_kpa
  from computed
  on conflict (vintage, day) do update set
    tmax_f = excluded.tmax_f, tmin_f = excluded.tmin_f, tavg_f = excluded.tavg_f,
    dtr_f = excluded.dtr_f, rh_avg = excluded.rh_avg, solar_avg = excluded.solar_avg,
    wind_avg = excluded.wind_avg, vpd_peak_kpa = excluded.vpd_peak_kpa;
end;
$function$;
CREATE OR REPLACE FUNCTION public.real_climate_as_of(p_vintage integer)
 RETURNS date
 LANGUAGE sql
 STABLE
AS $function$
  with required as (
    select unnest(array['air_temp','humidity','precipitation','soil_moisture','soil_temp']) as metric_key
  ),
  per_metric as (
    select r.metric_key,
      (select max(recorded_at at time zone 'America/Los_Angeles')
       from sensor_readings
       where vintage = p_vintage and source_system in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land') and metric_key = r.metric_key
      ) as max_ts
    from required r
  )
  select case when bool_and(max_ts is not null) then min(max_ts)::date else null end
  from per_metric
$function$;
CREATE OR REPLACE FUNCTION public.domain_reality(p_vintages integer[])
 RETURNS TABLE(domain text, vintage integer, is_real boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  sensor_domains text[] := array['air_temp','humidity','precipitation','soil_moisture','soil_temp',
                                  'irrigation_volume','wind_speed','wind_dir','uv','solar',
                                  'cellar_temp','cellar_rh','ferment_temp','ferment_brix'];
begin
  return query
    select c.metric_key, c.vintage, true
    from real_metric_vintage_counts(sensor_domains, p_vintages) c
  union all
    select d, v, false
    from unnest(sensor_domains) d, unnest(p_vintages) v
    where not exists (
      select 1 from real_metric_vintage_counts(sensor_domains, p_vintages) c
      where c.metric_key = d and c.vintage = v
    )
  union all
    select bridge.domain, v.vintage, bool_and(coalesce(t1.is_real, false))
    from (values
      ('gdd_cumulative_calibrated','gdd_day'),
      ('dtr_f','dtr'),
      ('vpd_kpa','vpd_kpa'),
      ('vpd_peak_kpa','vpd_peak_kpa'),
      ('et0_in','et0_in')
    ) as bridge(domain, derivation_key)
    cross join unnest(p_vintages) as v(vintage)
    join metric_derivation md on md.metric_key = bridge.derivation_key
    left join (
      select c.metric_key, c.vintage, true as is_real
      from real_metric_vintage_counts(sensor_domains, p_vintages) c
    ) t1 on t1.metric_key = md.derived_from and t1.vintage = v.vintage
    group by bridge.domain, v.vintage
  union all
    select 'harvest_receipts', v.vintage,
      exists(select 1 from harvest_receipts_current h where h.vintage = v.vintage and h.source_system = 'innovint')
    from unnest(p_vintages) as v(vintage)
  union all
    select 'labour', v.vintage,
      exists(select 1 from labour_actuals la where la.vintage = v.vintage)
    from unnest(p_vintages) as v(vintage)
  union all
    -- Fixed: scoped to berry sample_types only, not "any lab_samples row."
    select 'berry_sampling', v.vintage,
      exists(
        select 1 from lab_samples ls
        where ls.vintage = v.vintage
          and ls.sample_type in ('berry_maturity', 'berry_smoke', 'trial_ferment')
      )
    from unnest(p_vintages) as v(vintage)
  union all
    -- New: winery ETS lab data (must/wine/ferment/stability_trial),
    -- existence-based, mirroring berry_sampling's own pattern exactly.
    -- Never gated by real-only mode (no application code checks this
    -- domain today, same as lot_analyses/vessels) -- added for
    -- completeness and symmetry with berry_sampling, not because
    -- anything currently depends on it.
    select 'wine_lab_results', v.vintage,
      exists(
        select 1 from lab_samples ls
        where ls.vintage = v.vintage
          and ls.sample_type in ('must', 'wine', 'ferment', 'stability_trial')
      )
    from unnest(p_vintages) as v(vintage)
  union all
    select dom, v.vintage, real_flag
    from unnest(p_vintages) as v(vintage),
         (values ('lot_analyses', true), ('vessels', true)) as f(dom, real_flag);
end;
$function$;

drop function if exists public.real_climate_as_of_ts(integer);
drop function if exists public.picovale_promote(timestamptz);
drop function if exists picovale.promote(timestamptz);
drop function if exists public.metric_source_cutovers();
drop function if exists public.reading_in_force(text, text, timestamptz);
drop table if exists public.metric_source_cutover;
drop function if exists public.metric_source_cutover_changed();
drop function if exists public.refresh_reading_in_force();
delete from public.sensor_readings where source_system = 'picovale';
delete from public.real_data_sources where source_system = 'picovale';
delete from public.vintage_climate_calibration where vintage = 2027 and reference_source = 'measured_on_site_picovale_provisional';
alter table public.vintage_climate_calibration drop constraint vintage_climate_calibration_confidence_check;
alter table public.vintage_climate_calibration add constraint vintage_climate_calibration_confidence_check
  check (confidence = any (array['anchored', 'borrowed']));
delete from public.metric_registry where metric_key in ('soil_moisture_8in','soil_moisture_16in','soil_moisture_24in','soil_moisture_32in','soil_moisture_40in','soil_moisture_48in','station_battery_v');
-- Complete days only (as the Open-Meteo daily ingest writes them): re-derive
-- through yesterday (Pacific), and drop today's partial row, which only the
-- Picovale promotion wrote.
select public.refresh_daily_weather_range(2027, date '2026-11-13', (now() at time zone 'America/Los_Angeles')::date - 1);
delete from public.daily_weather
 where vintage = 2027 and (day at time zone 'UTC')::date >= (now() at time zone 'America/Los_Angeles')::date; -- day holds the Pacific date at 00:00 UTC
commit;
