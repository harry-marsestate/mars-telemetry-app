-- ROLLBACK for 20261119120000_domain_reality_solar.sql (by hand; then
-- supabase migration repair --status reverted 20261119120000).
begin;
set local lock_timeout = '3s';
do $do$
declare
  v_def text := pg_get_functiondef('public.domain_reality(integer[])'::regprocedure);
  v_pair text[];
begin
  foreach v_pair slice 1 in array array[
    [$a$'irrigation_volume','wind_speed','wind_dir','uv','solar',$a$, $a$'irrigation_volume','wind_speed','wind_dir','uv',$a$],
    [$a$(values ('lot_analyses', true), ('vessels', true)) as f(dom, real_flag)$a$, $a$(values ('lot_analyses', true), ('vessels', true), ('solar', false)) as f(dom, real_flag)$a$]
  ] loop
    if (length(v_def) - length(replace(v_def, v_pair[1], ''))) / length(v_pair[1]) <> 1 then
      raise exception 'domain_reality text not found exactly once: %', v_pair[1];
    end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;
  execute v_def;
end $do$;
commit;
