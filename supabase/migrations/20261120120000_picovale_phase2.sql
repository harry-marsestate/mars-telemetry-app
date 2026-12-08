-- Picovale phase 2: the cutover (docs/picovale-pipeline-plan.md §10.0, §10.11;
-- owner decisions §0, 2026-11-18). NOT APPLIED until the owner's "go".
--
-- From 2026-11-13 00:00 Pacific (08:00 UTC), the estate's real series come
-- from Picovale's on-site sensors.
-- - Earlier Picovale readings (Nov 12) stay in the landing schema only.
-- - All Open-Meteo history stays stored.
-- - No system_health object is touched here. P1, the run-log asset, the
--   promotion crons and the hourly freshness check are 20261120120100, applied
--   as postgres if the CLI role lacks access.
-- Rollback: supabase/rollback/20261120120000_picovale_phase2.sql
--
-- 1. metric_registry gains:
--    - soil_moisture_8in ... _48in, in "sensor units". The unit is
--      unconfirmed: never %VWC, never converted.
--    - station_battery_v (operator-only).
-- 2. public.metric_source_cutover and public.reading_in_force(): one series
--    per metric, never a blend. A row counts only if its source is in force
--    for its metric at its instant: Open-Meteo before the cutover, Picovale
--    from it.
--    - soil_moisture (ERA5-Land 0-7 cm, %VWC) ends at the cutover; the depth
--      keys are new series.
--    - wind: simulated before the cutover (never shown), Picovale from it.
-- 3. real_data_sources gains 'picovale'.
-- 4. Readers apply the rule:
--    - series_bucketed and latest_reading;
--    - anomalies_eval, plus soil-moisture rules suspended from the cutover
--      (no rule ever reads a depth series);
--    - refresh_daily_weather_range: any real source in force, no longer "IFS
--      if present";
--    - real_climate_as_of_ts (new) and real_climate_as_of: the current
--      vintage is live, and the required series switch to the on-site set
--      once the vintage has Picovale rows.
-- 5. domain_reality: the six depth keys become sensor domains (real where
--    rows exist).
-- 6. picovale.promote(p_fetched_since): copies landing rows from the cutover
--    on into sensor_readings.
--    - Insert-only (on conflict (metric_key, sensor_id, recorded_at) do
--      nothing).
--    - Units converted (SOILTEMP C -> F).
--    - vintage from public.harvest_vintage(recorded_at).
--    - sensor_id 'PV-<station>-<FIELD>'; estate rows have block_id null; soil
--      depths are per block.
--    - It then re-derives daily_weather for the Pacific days it touched.
--    - Catch-up: it promotes whatever was landed (fetched_at) since
--      p_fetched_since (null = everything from the cutover), so a buffered
--      outage the ingest lands late is promoted on the next run.
-- 7. vintage_climate_calibration 2027 = 1.0 (measured data; provisional).
-- 8. One full promotion, in this transaction, together with the cutover rows.

set local lock_timeout = '3s';

insert into public.metric_registry (metric_key, label, unit, decimals, source_system, scope_level, min_role, is_derived)
select 'soil_moisture_' || d || 'in', 'Soil moisture, ' || d || ' in (sensor units)', 'sensor units', 1, 'picovale', 'block', 'all', false
  from unnest(array[8, 16, 24, 32, 40, 48]) d
union all
select 'station_battery_v', 'Station battery', 'V', 2, 'picovale', 'estate', 'operator', false;

insert into public.real_data_sources (source_system, notes) values ('picovale',
  'Picovale on-site sensors (stations 1065 marsw/B1, 1078 marssm2/B2, 1077 marssm1/B3), promoted from picovale.readings from the 2026-11-13 00:00 Pacific cutover. Estate-wide from 1065; soil moisture per block and depth (sensor units, unconfirmed).');

create table public.metric_source_cutover (
  metric_key    text primary key references public.metric_registry(metric_key),
  before_source text,          -- null: simulated (never real) before the cutover
  after_source  text,          -- null: the series ends (soil_moisture -> the depth keys)
  cutover_at    timestamptz not null,
  active        boolean not null default true,  -- false rolls this metric back to before_source
  decided_at    date not null,
  note          text
);
comment on table public.metric_source_cutover is
  'Which source is in force per metric and instant (docs/picovale-pipeline-plan.md §10.0). active=false rolls a metric back to its before_source.';
insert into public.metric_source_cutover (metric_key, before_source, after_source, cutover_at, decided_at, note)
select m, b, a, timestamptz '2026-11-13 00:00 America/Los_Angeles', date '2026-11-18', n from (values
  ('air_temp', 'open_meteo_ecmwf_ifs', 'picovale', 'Picovale 1065 AIRTEMP'),
  ('humidity', 'open_meteo_ecmwf_ifs', 'picovale', 'Picovale 1065 HUMIDITY'),
  ('precipitation', 'open_meteo_ecmwf_ifs', 'picovale', 'Picovale 1065 PRECIP'),
  ('soil_temp', 'open_meteo_era5_land', 'picovale', 'Picovale 1065 SOILTEMP, C -> F; probe depth unconfirmed'),
  ('soil_moisture', 'open_meteo_era5_land', null, 'ERA5-Land 0-7 cm %VWC ends; Picovale soil moisture is soil_moisture_<d>in (sensor units)'),
  ('solar', 'open_meteo_ecmwf_ifs', 'picovale', 'Picovale 1065 SOLAR_RADIATION'),
  ('wind_speed', null, 'picovale', 'Picovale 1065 WIND_SPEED (simulated before the cutover: never shown)'),
  ('wind_dir', null, 'picovale', 'Picovale 1065 WIND_DIR (simulated before the cutover: never shown)')
) v(m, b, a, n);
-- No API role reads the table: the readers use reading_in_force(), whose
-- body is generated from it (below), and the page uses
-- metric_source_cutovers(). So mcp_reader's privileges, and P1's
-- security.mcp_reader.grants, are unchanged.
revoke all on public.metric_source_cutover from public, anon, authenticated, service_role;

-- reading_in_force(): the cutover rules written into a small plpgsql body (no
-- table read, so no privilege on the table is needed). Deliberately opaque
-- to the planner: an inlined OR expression (or a per-row table lookup) made
-- the planner drop series_bucketed's per-bucket index scan, and in the dry run
-- a 1Y series ran 8x slower and an hourly month 50x slower. Opaque, the index
-- plan stays and the rule runs only on the rows each bucket matches.
-- A trigger regenerates it whenever metric_source_cutover changes: an
-- "update ... set active = false" rolls a metric back immediately.
create function public.refresh_reading_in_force()
returns void
language plpgsql
security definer
set search_path = ''
as $f$
declare
  v_expr text;
begin
  select coalesce(string_agg(format(
           '(p_metric = %L and (%s or %s))', c.metric_key,
           case when c.before_source is null then 'false' else format('(p_source = %L and p_at >= %L::timestamptz)', c.before_source, c.cutover_at) end,
           case when c.after_source is null then 'false' else format('(p_source = %L and p_at < %L::timestamptz)', c.after_source, c.cutover_at) end),
           E'\n       or ' order by c.metric_key), 'false')
    into v_expr
    from public.metric_source_cutover c where c.active;
  execute format($sql$
create or replace function public.reading_in_force(p_metric text, p_source text, p_at timestamptz)
returns boolean
language plpgsql
stable
parallel safe
cost 1
as $body$
-- GENERATED by public.refresh_reading_in_force() from public.metric_source_cutover; do not edit.
begin
  return not (%s);
end
$body$;
grant execute on function public.reading_in_force(text, text, timestamptz) to authenticated, service_role, mcp_reader;
$sql$, v_expr);
end $f$;
revoke all on function public.refresh_reading_in_force() from public, anon, authenticated, service_role;

create function public.metric_source_cutover_changed() returns trigger
language plpgsql security definer set search_path = '' as $f$
begin
  perform public.refresh_reading_in_force();
  return null;
end $f$;
create trigger metric_source_cutover_refresh after insert or update or delete or truncate on public.metric_source_cutover
  for each statement execute function public.metric_source_cutover_changed();
select public.refresh_reading_in_force();

-- The page's "Source changed" marker: metric and instant only, no source names.
create function public.metric_source_cutovers()
returns table (metric_key text, cutover_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$ select metric_key, cutover_at from public.metric_source_cutover where active order by metric_key $$;
revoke all on function public.metric_source_cutovers() from public, anon;
grant execute on function public.metric_source_cutovers() to authenticated, service_role, mcp_reader;

-- ── Readers (live definitions + the in-force rule; rollback restores them) ──
CREATE OR REPLACE FUNCTION public.series_bucketed(p_metric text, p_block text, p_vintage integer, p_start timestamp with time zone, p_end timestamp with time zone, p_bucket interval, p_agg text DEFAULT 'avg'::text)
 RETURNS TABLE(t timestamp with time zone, v numeric)
 LANGUAGE sql
 STABLE
AS $function$
  select gs.b as t,
    -- Only the source in force for this metric at this instant
    -- (metric_source_cutover). Applied in the aggregate, not the join: in the
    -- join condition it made the planner drop the per-bucket index scan.
    case when p_agg = 'sum' then sum(r.value) filter (where public.reading_in_force(r.metric_key, r.source_system, r.recorded_at))
         else avg(r.value) filter (where public.reading_in_force(r.metric_key, r.source_system, r.recorded_at)) end as v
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
      and public.reading_in_force(r.metric_key, r.source_system, r.recorded_at)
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
      and public.reading_in_force(metric_key, source_system, recorded_at)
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
      -- Soil-moisture rules are suspended from the Picovale cutover until the
      -- sensor unit and thresholds are confirmed (owner, 2026-11-18); no rule
      -- may ever read the per-depth Picovale series.
      and not (t.metric_key = 'soil_moisture' and not public.reading_in_force('soil_moisture', 'open_meteo_era5_land', p_as_of))
      and t.metric_key not like 'soil\_moisture\_%in'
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
    select vintage, source_system, recorded_at,
      (recorded_at at time zone 'America/Los_Angeles')::date::timestamptz as day,
      metric_key, value
    from sensor_readings
    where vintage = p_vintage
      and metric_key in ('air_temp','humidity','solar','wind_speed')
      and recorded_at >= pad_start and recorded_at < pad_end
  ),
  real_scope as (
    select distinct vintage, metric_key
    from hourly_raw where source_system in (select source_system from real_data_sources)
  ),
  hourly as (
    select h.vintage, h.day, h.metric_key, h.value
    from hourly_raw h
    left join real_scope rs on rs.vintage = h.vintage and rs.metric_key = h.metric_key
    where rs.vintage is null
       or (h.source_system in (select source_system from real_data_sources)
           and public.reading_in_force(h.metric_key, h.source_system, h.recorded_at))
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
    where rs.vintage is null
       or (h.source_system in (select source_system from real_data_sources)
           and public.reading_in_force(h.metric_key, h.source_system, h.recorded_at))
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

CREATE OR REPLACE FUNCTION public.domain_reality(p_vintages integer[])
 RETURNS TABLE(domain text, vintage integer, is_real boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  sensor_domains text[] := array['air_temp','humidity','precipitation','soil_moisture','soil_temp',
                                  'irrigation_volume','wind_speed','wind_dir','uv','solar',
                                  'cellar_temp','cellar_rh','ferment_temp','ferment_brix',
                                  'soil_moisture_8in','soil_moisture_16in','soil_moisture_24in',
                                  'soil_moisture_32in','soil_moisture_40in','soil_moisture_48in'];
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

create or replace function public.real_climate_as_of_ts(p_vintage integer)
returns timestamptz
language sql
stable
as $function$
  -- The newest instant every required series has reached: the minimum over
  -- series of each one's newest in-force real reading. Once a vintage has
  -- Picovale rows, the required set is the on-site one (headline soil depths,
  -- per block).
  with pv as (
    select exists (select 1 from sensor_readings where vintage = p_vintage and source_system = 'picovale') as on_site
  ),
  required as (
    select unnest(case when (select on_site from pv)
      then array['air_temp','humidity','precipitation','soil_temp','soil_moisture_8in','soil_moisture_16in']
      else array['air_temp','humidity','precipitation','soil_moisture','soil_temp'] end) as metric_key
  ),
  per_series as (
    select s.metric_key, s.block_id, max(s.recorded_at) as max_ts
      from sensor_readings s
      join required r using (metric_key)
     where s.vintage = p_vintage
       and s.source_system in (select source_system from real_data_sources)
       and public.reading_in_force(s.metric_key, s.source_system, s.recorded_at)
     group by 1, 2
  ),
  per_metric as (
    select r.metric_key, min(ps.max_ts) as max_ts from required r left join per_series ps using (metric_key) group by 1
  )
  select case when bool_and(max_ts is not null) then min(max_ts) else null end from per_metric
$function$;
grant execute on function public.real_climate_as_of_ts(integer) to authenticated, service_role, mcp_reader;

create or replace function public.real_climate_as_of(p_vintage integer)
 returns date
 language sql
 stable
as $function$
  select (public.real_climate_as_of_ts(p_vintage) at time zone 'America/Los_Angeles')::date
$function$;

-- ── Promotion ────────────────────────────────────────────────────────────
create function picovale.promote(p_fetched_since timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cut timestamptz := (select min(cutover_at) from public.metric_source_cutover where after_source = 'picovale' and active);
  v_n bigint;
  v_by jsonb;
  v_ranges jsonb;
  v_rec record;
begin
  if v_cut is null then
    return jsonb_build_object('inserted', 0, 'reason', 'no active Picovale cutover');
  end if;
  with cand as (
    select c.metric_key,
           'PV-' || s.station_id || '-' || r.field as sensor_id,
           case when c.scope = 'block' then s.block_id end as block_id,
           r.recorded_at,
           case when c.native_unit = 'C' then round(r.value * 9 / 5 + 32, 3) else r.value end as value,
           public.harvest_vintage(r.recorded_at) as vintage
      from picovale.readings r
      join picovale.channels c on c.namekey = r.namekey and c.field = r.field
      join picovale.stations s on s.namekey = r.namekey
     where c.metric_key is not null
       and c.scope in ('estate', 'block')
       and r.recorded_at >= v_cut
       and (p_fetched_since is null or r.fetched_at >= p_fetched_since)
  ),
  ins as (
    insert into public.sensor_readings (metric_key, sensor_id, block_id, recorded_at, value, source_system, vintage)
    select metric_key, sensor_id, block_id, recorded_at, value, 'picovale', vintage from cand
    on conflict (metric_key, sensor_id, recorded_at) do nothing
    returning metric_key, recorded_at, vintage
  ),
  agg as (select metric_key, count(*) n from ins group by 1),
  rng as (
    select vintage, min((recorded_at at time zone 'America/Los_Angeles')::date) d0, max((recorded_at at time zone 'America/Los_Angeles')::date) d1
      from ins where metric_key in ('air_temp', 'humidity', 'solar', 'wind_speed') group by vintage
  )
  select (select coalesce(sum(n), 0) from agg),
         (select jsonb_object_agg(metric_key, n) from agg),
         (select jsonb_agg(jsonb_build_object('vintage', vintage, 'from', d0, 'to', d1)) from rng)
    into v_n, v_by, v_ranges;
  -- daily_weather (and so daily_derived: GDD, DTR, VPD, ET0) for the days touched.
  for v_rec in select (e->>'vintage')::int v, (e->>'from')::date d0, (e->>'to')::date d1
                 from jsonb_array_elements(coalesce(v_ranges, '[]'::jsonb)) e loop
    perform public.refresh_daily_weather_range(v_rec.v, v_rec.d0, v_rec.d1);
  end loop;
  return jsonb_build_object('inserted', v_n, 'by_metric', coalesce(v_by, '{}'::jsonb), 'daily_weather', coalesce(v_ranges, '[]'::jsonb));
end $$;
revoke all on function picovale.promote(timestamptz) from public;

create function public.picovale_promote(p_fetched_since timestamptz default null)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$ select picovale.promote(p_fetched_since) $$;
revoke all on function public.picovale_promote(timestamptz) from public, anon, authenticated;
grant execute on function public.picovale_promote(timestamptz) to service_role;

-- ── Calibration: measured data from 2027 ─────────────────────────────────
-- 'measured': no scalar fitted, the measurement is the reference (a new
-- confidence value; the existing ones are 'anchored' and 'borrowed').
alter table public.vintage_climate_calibration drop constraint vintage_climate_calibration_confidence_check;
alter table public.vintage_climate_calibration add constraint vintage_climate_calibration_confidence_check
  check (confidence = any (array['anchored', 'borrowed', 'measured']));
insert into public.vintage_climate_calibration (vintage, scalar, confidence, reference_source, notes)
values (2027, 1.0, 'measured', 'measured_on_site_picovale_provisional',
  'PROVISIONAL. Measured on-site air temperature (Picovale station 1065, shielded and well placed: owner 2026-11-18) is the reference, so no IFS-fitted scalar is applied. Re-check against the 2027 Napa Valley Grapegrowers report when it is published.')
on conflict (vintage) do nothing;

-- ── The first promotion, with the cutover rows ───────────────────────────
do $$
declare r jsonb := picovale.promote(null);
begin
  raise notice 'picovale.promote(null): %', r;
end $$;
