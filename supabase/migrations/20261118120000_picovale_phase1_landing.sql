-- Picovale phase 1: landing tables, the run-log asset and the comparison views
-- (docs/picovale-pipeline-plan.md §9; owner decisions §0, 2026-11-18).
--
-- Phase 1 changes nothing anyone sees. ingest-picovale writes ONLY to the
-- picovale schema (raw values, native units, Picovale's own wall-clock stamp)
-- and to system_health.ingestion_runs. Nothing here touches sensor_readings,
-- daily_weather, real_data_sources, the dashboard, chat, MCP, insights-scan or
-- the Open-Meteo ingest. Promotion into sensor_readings is phase 2 (own "go").
-- Rollback: supabase/rollback/20261118120000_picovale_phase1_landing.sql (by hand).
--
-- 1. Schema picovale: not in PostgREST's exposed schemas; no grant to anon,
--    authenticated or service_role. The Edge Function reaches it only through
--    the two SECURITY DEFINER functions in (3), executable by service_role only.
-- 2. picovale.stations / picovale.channels: the mapping tables (station ids
--    1065/1078/1077 per the owner; verified_at stays null until someone checks
--    Picovale's annotated map). channels.metric_key is the PHASE-2 target key
--    (soil_moisture_<d>in keys don't exist in metric_registry yet, so no FK).
--    picovale.readings: one row per (station, field, instant), as served.
--    No vintage column: nothing here carries a vintage. The comparison views
--    derive one through public.harvest_vintage(), so they follow whichever
--    vintage rule is live.
-- 3. public.picovale_ingest_config(): stations, channels and each station's
--    watermark (newest stored stamp) in one call. public.picovale_land():
--    insert-only (on conflict do nothing) and counts re-pulled values that
--    differ from the stored ones (revised_values; expected 0, §5).
-- 4. system_health.ingestion_runs accepts asset 'ingest-picovale'.
-- 5. picovale.vs_open_meteo_hourly / _daily: Picovale against the stored
--    Open-Meteo hours (IFS air_temp, humidity, precipitation; ERA5-Land
--    soil_temp) for the side-by-side validation. Operator-only (not exposed).

set local lock_timeout = '3s';

create schema picovale;
revoke all on schema picovale from public;
comment on schema picovale is
  'Picovale on-site sensors: phase-1 landing (raw, native units). Not exposed to PostgREST. docs/picovale-pipeline-plan.md';

create table picovale.stations (
  station_id   integer primary key,                 -- Picovale station id (owner, 2026-11-18)
  namekey      text not null unique,                -- API namekey
  block_id     text not null references public.blocks(block_id),
  role         text not null check (role in ('weather+soil', 'soil')),
  dst_mode     text not null default 'pacific_wall' check (dst_mode in ('pacific_wall', 'fixed_pst')),
  first_data_local date not null,                   -- earliest data the API has (backfill start)
  verified_at  timestamptz,                          -- null until checked against Picovale's map
  note         text
);
comment on column picovale.stations.dst_mode is
  'How the station stamps time: pacific_wall (follows DST; assumed until Picovale confirms) or fixed_pst. Open question 1.';

insert into picovale.stations (station_id, namekey, block_id, role, first_data_local, note) values
  (1065, 'marsw',   'B1', 'weather+soil', '2026-11-12', 'Weather + soil, Block 1. Its weather and soil-temperature readings represent the whole vineyard (estate-wide).'),
  (1078, 'marssm2', 'B2', 'soil',         '2026-11-12', 'Soil 2, Block 2 (name/number crossed: marssm2 is Block 2).'),
  (1077, 'marssm1', 'B3', 'soil',         '2026-11-12', 'Soil 1, Block 3 (name/number crossed: marssm1 is Block 3).');

create table picovale.channels (
  namekey       text not null references picovale.stations(namekey),
  field         text not null check (field = upper(field)),  -- API field name, upper-cased
  metric_key    text,                                        -- phase-2 target metric (null: health only)
  scope         text not null check (scope in ('estate', 'block', 'health')),
  depth_in      integer check (depth_in in (8, 16, 24, 32, 40, 48)),
  native_unit   text not null,
  stored_unit   text not null,                               -- unit after phase-2 conversion
  plausible_min numeric,
  plausible_max numeric,
  note          text,
  primary key (namekey, field)
);

insert into picovale.channels (namekey, field, metric_key, scope, depth_in, native_unit, stored_unit, plausible_min, plausible_max, note)
select 'marsw', f, m, 'estate', null, nu, su, lo, hi, n from (values
  ('AIRTEMP',         'air_temp',      'F',       'F',       -10,  125,  null),
  ('HUMIDITY',        'humidity',      '%',       '%',       0,    100,  null),
  ('WIND_SPEED',      'wind_speed',    'mph?',    'mph',     0,    120,  'unit unconfirmed (ask Steve)'),
  ('WIND_DIR',        'wind_dir',      'deg',     'deg',     0,    360,  '16-point; held when calm; meaningless when WIND_SPEED = 0'),
  ('SOLAR_RADIATION', 'solar',         'W/m2?',   'W/m2',    0,    1400, 'unit unconfirmed (ask Steve); night floor 7-11'),
  ('PRECIP',          'precipitation', 'in',      'in',      0,    2,    'per 15-min interval, not cumulative'),
  ('SOILTEMP',        'soil_temp',     'C',       'F',       -10,  45,   'stored F = C*9/5+32 in phase 2; probe depth unknown (ask Steve)'),
  ('BATTERY',         'station_battery_v', 'V',   'V',       11,   15,   'health; estate-wide per owner decision')
) v(f, m, nu, su, lo, hi, n);

insert into picovale.channels (namekey, field, metric_key, scope, depth_in, native_unit, stored_unit, plausible_min, plausible_max, note)
select s.namekey, 'SM' || d.i, 'soil_moisture_' || d.depth || 'in', 'block', d.depth, 'probe units?', 'probe units (unconfirmed)', 0, 100,
       'not %VWC; unit unconfirmed (ask Steve)'
  from picovale.stations s
  cross join (values (1, 8), (2, 16), (3, 24), (4, 32), (5, 40), (6, 48)) d(i, depth);

insert into picovale.channels (namekey, field, metric_key, scope, depth_in, native_unit, stored_unit, plausible_min, plausible_max, note)
select namekey, 'BATTERY', null, 'health', null, 'V', 'V', 11, 15, 'soil-station battery: landing/health only'
  from picovale.stations where role = 'soil';

create table picovale.readings (
  namekey      text not null,
  field        text not null,
  local_stamp  timestamp without time zone not null,   -- Picovale wall time, verbatim
  recorded_at  timestamptz not null,                   -- the instant (America/Los_Angeles, DST-guarded in ingest-picovale)
  value        numeric not null,                       -- as served, native unit
  fetched_at   timestamptz not null default now(),
  primary key (namekey, field, recorded_at),
  foreign key (namekey, field) references picovale.channels(namekey, field)
);
create index readings_namekey_recorded_idx on picovale.readings (namekey, recorded_at desc);

-- ── RPCs for ingest-picovale (service_role only) ─────────────────────────

create function public.picovale_ingest_config()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'pacific_today', (now() at time zone 'America/Los_Angeles')::date,
    'stations', coalesce(jsonb_agg(jsonb_build_object(
      'station_id', s.station_id, 'namekey', s.namekey, 'block_id', s.block_id, 'role', s.role,
      'dst_mode', s.dst_mode, 'first_data_local', s.first_data_local,
      'fields', (select jsonb_agg(jsonb_build_object('field', c.field, 'plausible_min', c.plausible_min, 'plausible_max', c.plausible_max) order by c.field)
                   from picovale.channels c where c.namekey = s.namekey),
      'watermark_local', (select max(r.local_stamp) from picovale.readings r where r.namekey = s.namekey),
      'watermark_at', (select max(r.recorded_at) from picovale.readings r where r.namekey = s.namekey))
      order by s.station_id), '[]'::jsonb))
  from picovale.stations s
$$;

create function public.picovale_land(p_namekey text, p_rows jsonb)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  with incoming as (
    select upper(r.field) as field, r.local_stamp, r.recorded_at, r.value
      from jsonb_to_recordset(p_rows) as r(field text, local_stamp timestamp, recorded_at timestamptz, value numeric)
  ),
  revised as (
    select count(*) as n
      from incoming i
      join picovale.readings x on x.namekey = p_namekey and x.field = i.field and x.recorded_at = i.recorded_at
     where x.value <> i.value
  ),
  ins as (
    insert into picovale.readings (namekey, field, local_stamp, recorded_at, value)
    select p_namekey, field, local_stamp, recorded_at, value from incoming
    on conflict (namekey, field, recorded_at) do nothing
    returning 1
  )
  select jsonb_build_object(
    'received', (select count(*) from incoming),
    'inserted', (select count(*) from ins),
    'revised_values', (select n from revised))
$$;

revoke all on function public.picovale_ingest_config() from public, anon, authenticated;
revoke all on function public.picovale_land(text, jsonb) from public, anon, authenticated;
grant execute on function public.picovale_ingest_config() to service_role;
grant execute on function public.picovale_land(text, jsonb) to service_role;

-- ── Run log ──────────────────────────────────────────────────────────────

alter table system_health.ingestion_runs drop constraint ingestion_runs_asset_check;
alter table system_health.ingestion_runs add constraint ingestion_runs_asset_check
  check (asset in ('ingest-innovint', 'ingest-climate-2026', 'ingest-ets-report', 'ingest-marsestates-site', 'backfill-climate-fullyear', 'ingest-picovale'));

-- ── Comparison against the stored Open-Meteo hours (validation) ─────────
-- Open-Meteo hourly values: air_temp/humidity/soil_temp are the state at HH:00
-- (compared with the mean of Picovale readings in [HH:00 - 30 min, HH:00 + 30 min));
-- precipitation is the total of the hour ending HH:00 (compared with the sum of
-- Picovale's 15-min totals in (HH:00 - 1 h, HH:00]). Soil temperature: Picovale
-- C -> F; probe depth unknown vs ERA5-Land 0-7 cm, so a depth offset is expected.

create view picovale.vs_open_meteo_hourly as
with pv as (
  select c.metric_key, r.recorded_at,
         case when c.native_unit = 'C' then r.value * 9 / 5 + 32 else r.value end as v
    from picovale.readings r
    join picovale.channels c using (namekey, field)
   where r.namekey = 'marsw' and r.field in ('AIRTEMP', 'HUMIDITY', 'PRECIP', 'SOILTEMP')
),
om as (
  select s.metric_key, s.source_system, s.recorded_at as hour, s.value
    from public.sensor_readings s
   where ((s.source_system = 'open_meteo_ecmwf_ifs' and s.metric_key in ('air_temp', 'humidity', 'precipitation'))
       or (s.source_system = 'open_meteo_era5_land' and s.metric_key = 'soil_temp'))
     and s.recorded_at >= (select min(recorded_at) from picovale.readings) - interval '1 hour'
)
select om.hour,
       (om.hour at time zone 'America/Los_Angeles') as hour_pacific,
       public.harvest_vintage(om.hour) as vintage,
       om.metric_key,
       om.source_system as om_source,
       om.value as om_value,
       round(p.pv_value, 3) as pv_value,
       p.pv_n,
       round(p.pv_value - om.value, 3) as diff
  from om
  cross join lateral (
    select case when om.metric_key = 'precipitation' then sum(pv.v) else avg(pv.v) end as pv_value, count(*) as pv_n
      from pv
     where pv.metric_key = om.metric_key
       and case when om.metric_key = 'precipitation'
                then pv.recorded_at > om.hour - interval '1 hour' and pv.recorded_at <= om.hour
                else pv.recorded_at >= om.hour - interval '30 minutes' and pv.recorded_at < om.hour + interval '30 minutes' end
  ) p
 where p.pv_n > 0;

create view picovale.vs_open_meteo_daily as
select (hour at time zone 'America/Los_Angeles')::date as pacific_day,
       max(vintage) as vintage,
       metric_key,
       om_source,
       count(*) as hours,
       round(avg(diff), 2) as bias,
       round(avg(abs(diff)), 2) as mean_abs_diff,
       round(corr(pv_value, om_value)::numeric, 3) as r,
       round(sum(pv_value), 2) as pv_sum,
       round(sum(om_value), 2) as om_sum
  from picovale.vs_open_meteo_hourly
 group by 1, 3, 4;

comment on view picovale.vs_open_meteo_daily is
  'Per Pacific day and metric: bias (Picovale - Open-Meteo), mean |diff|, r. pv_sum/om_sum are meaningful for precipitation only.';
