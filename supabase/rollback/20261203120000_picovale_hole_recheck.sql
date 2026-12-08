-- ROLLBACK for 20261203120000_picovale_hole_recheck.sql (run by hand).
-- Restores picovale_ingest_config() without 'hole_days'. The deployed
-- ingest-picovale treats a missing hole_days as none, so the function can stay;
-- redeploy it from the pre-change commit to remove the re-check code too.
-- Then: supabase migration repair --status reverted 20261203120000
begin;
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
      'watermark_at', (select max(r.recorded_at) from picovale.readings r where r.namekey = s.namekey))
      order by s.station_id), '[]'::jsonb))
  from picovale.stations s
$$;

revoke all on function public.picovale_ingest_config() from public, anon, authenticated;
grant execute on function public.picovale_ingest_config() to service_role;

commit;
