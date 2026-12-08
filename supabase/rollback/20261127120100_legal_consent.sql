-- Rollback for 20261127120100_legal_consent.sql: current_role_name() without
-- the consent condition (as before), then the triggers, functions, flag and the
-- two tables (consent records are removed with them; export them first if they
-- must be kept: select * from public.user_consents).
begin;
create or replace function public.current_role_name() returns text
language sql stable security definer set search_path to 'public' as $$
  select case when p.status = 'approved' and u.email_confirmed_at is not null then p.role else 'pending' end
  from user_profiles p join auth.users u on u.id = p.id
  where p.id = auth.uid()
$$;
drop trigger if exists on_auth_user_created_consent on auth.users;
drop trigger if exists user_profiles_consent_init on public.user_profiles;
drop function if exists public.record_signup_consent();
drop function if exists public.consent_status();
drop function if exists public.record_consent(text, text);
drop function if exists public.consent_profile_init();
drop table if exists public.user_consents;
drop table if exists public.legal_documents;
drop function if exists public.consent_refresh_all();
drop function if exists public.consent_refresh_user();
drop function if exists public.consent_is_current(uuid);
alter table public.user_profiles drop column if exists consent_current;
commit;
