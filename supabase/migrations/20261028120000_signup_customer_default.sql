-- Open sign-up (docs/SECURITY.md, "Sign-up: customer by default"). Every new
-- account is created as an approved customer; confirming the email is the
-- only gate. Existing pending and rejected rows are not touched.
--
-- handle_new_user(): status 'approved' at insert (role was already always
-- 'customer'; neither is ever read from sign-up metadata).
-- current_role_name(): an account counts as approved only once
-- auth.users.email_confirmed_at is set, so an unconfirmed account reads
-- 'pending' and reaches no data even if it somehow held a session. Every
-- approved account on 2026-10-26 is confirmed (16 human, 1 service).
--
-- Down: restore both bodies from 20260926180000 (handle_new_user) and
-- 20260810153422 (current_role_name).

create or replace function handle_new_user() returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_full_name text := new.raw_user_meta_data->>'full_name';
  v_name      text := coalesce(v_full_name, new.raw_user_meta_data->>'name');
  v_space     int  := 0;
  v_first     text := nullif(trim(coalesce(new.raw_user_meta_data->>'first_name', new.raw_user_meta_data->>'given_name')), '');
  v_last      text := nullif(trim(coalesce(new.raw_user_meta_data->>'last_name',  new.raw_user_meta_data->>'family_name')), '');
  v_type      text := case when new.raw_app_meta_data->>'account_type' = 'service' then 'service' else 'human' end;
begin
  if v_name is not null then
    v_space := position(' ' in v_name);
  end if;
  if v_first is null then
    v_first := case when v_space > 0 then split_part(v_name, ' ', 1) else v_name end;
  end if;
  if v_last is null and v_space > 0 then
    v_last := trim(substring(v_name from v_space + 1));
  end if;

  insert into user_profiles (id, full_name, role, status, first_name, last_name, account_type)
  values (new.id, v_full_name, 'customer', 'approved', nullif(trim(v_first), ''), nullif(trim(v_last), ''), v_type);
  return new;
end $$;

create or replace function current_role_name() returns text
language sql stable security definer
set search_path = public
as $$
  select case when p.status = 'approved' and u.email_confirmed_at is not null then p.role else 'pending' end
  from user_profiles p join auth.users u on u.id = p.id
  where p.id = auth.uid()
$$;
