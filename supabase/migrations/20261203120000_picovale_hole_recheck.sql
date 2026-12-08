-- Picovale: self-healing ingest -- re-request days that still have holes.
-- docs/picovale-pipeline-plan.md §9.7.
-- Rollback: supabase/rollback/20261203120000_picovale_hole_recheck.sql
--
-- Before: ingest-picovale fetched only from each station's watermark (its
-- newest stored stamp) day to today. Once a station resumed, the watermark
-- jumped past the outage, so readings Picovale received LATER for the outage
-- days (a logger uploading its buffer after its live readings) were never
-- requested again.
-- After: picovale_ingest_config() also returns, per station, 'hole_days':
-- every Pacific day in the 31-day look-back (the ingest's LOOKBACK_CAP_DAYS)
-- touched by a gap of at least one missing 15-min slot between consecutive
-- stored stamps (the same gap rule as picovale.daily_completeness and the
-- ingest's missingSlots). ingest-picovale re-requests one 3-day chunk of hole
-- days per station per run, rotating, so a hole is re-checked every few runs
-- until it fills or ages out of the look-back.
--
-- Nothing else changes: picovale_land() is still insert-only (primary key
-- (namekey, field, recorded_at), on conflict do nothing); picovale.promote()
-- still promotes by fetched_at into sensor_readings (unique (metric_key,
-- sensor_id, recorded_at), on conflict do nothing) and refreshes daily_weather
-- for the weather days it touches. No grant, policy, vintage or checksum is
-- touched.

set local lock_timeout = '3s';

create or replace function public.picovale_ingest_config()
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
      'watermark_at', (select max(r.recorded_at) from picovale.readings r where r.namekey = s.namekey),
      'hole_days', (
        with ts as (
          select distinct r.recorded_at from picovale.readings r
           where r.namekey = s.namekey
             -- one day before the look-back, so a gap crossing its start is seen
             and r.recorded_at >= (((now() at time zone 'America/Los_Angeles')::date - 32)::timestamp at time zone 'America/Los_Angeles')),
        g as (select recorded_at, lag(recorded_at) over (order by recorded_at) as prev from ts)
        select coalesce(jsonb_agg(distinct d.d::date order by d.d::date), '[]'::jsonb)
          from g
          cross join lateral generate_series((g.prev at time zone 'America/Los_Angeles')::date,
                                             (g.recorded_at at time zone 'America/Los_Angeles')::date, interval '1 day') d(d)
         where g.prev is not null
           and round(extract(epoch from g.recorded_at - g.prev) / 900) - 1 >= 1
           and d.d::date >= (now() at time zone 'America/Los_Angeles')::date - 31
           and d.d::date >= s.first_data_local))
      order by s.station_id), '[]'::jsonb))
  from picovale.stations s
$$;

revoke all on function public.picovale_ingest_config() from public, anon, authenticated;
grant execute on function public.picovale_ingest_config() to service_role;
