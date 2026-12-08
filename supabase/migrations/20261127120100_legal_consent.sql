-- Terms of Use and Privacy Policy consent (request from Operator B, owner
-- decision 2026-11-22; docs/SECURITY.md "Terms and Privacy consent").
--
-- public.legal_documents: which version of each document is current. Version
--   = publish date; sha256 = SHA-256 of the source .docx under legal/. Readable
--   by anyone (anon too); no client writes.
-- public.user_consents: one row per user, document and version accepted, with
--   the server's time and how (signup / google_gate / reacceptance /
--   test_seed). Users read their own rows, operators all; no update, no delete,
--   no anon. Rows are written only by the server: record_consent() (the
--   acceptance step) and the sign-up trigger (the box ticked on the form). No IP
--   address or other extra personal data is stored.
-- Enforcement: user_profiles.consent_current is kept in step with the two
--   tables by triggers, and current_role_name() treats a human account without
--   consent to every current document as 'pending', so RLS returns no data until
--   the user accepts at the acceptance step (or at sign-up). Service accounts
--   (agent keys; no person can sign in as one) are not gated. A new document
--   version (new row with is_current) clears every human account's flag, so the
--   acceptance step shows again (Terms section 12).
-- Seeded: test_seed consent for the three synthetic health accounts used by
--   P3 and the browser checks (health-{operator,customer,customer-b2}),
--   no one else.
--
-- Rollback: supabase/rollback/20261127120100_legal_consent.sql

-- ── Documents ──────────────────────────────────────────────────────────
create table public.legal_documents (
  document     text not null check (document in ('terms', 'privacy')),
  version      text not null check (version ~ '^\d{4}-\d{2}-\d{2}(\.\d+)?$'),
  sha256       text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  effective_at timestamptz not null,
  is_current   boolean not null default false,
  primary key (document, version)
);
create unique index legal_documents_one_current on public.legal_documents (document) where is_current;
alter table public.legal_documents enable row level security;
revoke all on public.legal_documents from public, anon, authenticated;
grant select on public.legal_documents to anon, authenticated;
create policy legal_documents_read on public.legal_documents for select to anon, authenticated using (true);

insert into public.legal_documents (document, version, sha256, effective_at, is_current) values
  ('terms',   '2026-11-22', '0fe3db2bdf3f2572bb7553b853a90a4bf06e89570d8a4869172530cabccd8d34', '2026-11-22 00:00:00 America/Los_Angeles', true),
  ('privacy', '2026-11-22', '798f092aeb9a5ec98e966085145c42c921342e7ccc9038630bb4308afd1f9195', '2026-11-22 00:00:00 America/Los_Angeles', true);

-- ── Consents ───────────────────────────────────────────────────────────
create table public.user_consents (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  document    text not null,
  version     text not null,
  sha256      text not null,
  accepted_at timestamptz not null default now(),
  method      text not null check (method in ('signup', 'google_gate', 'reacceptance', 'test_seed')),
  foreign key (document, version) references public.legal_documents (document, version),
  unique (user_id, document, version)
);
alter table public.user_consents enable row level security;
revoke all on public.user_consents from public, anon, authenticated;
grant select on public.user_consents to authenticated;
-- Users insert their own rows only through record_consent() (no INSERT grant);
-- the policy states the rule for any future direct path.
create policy user_consents_insert_own on public.user_consents for insert to authenticated with check (user_id = auth.uid());
create policy user_consents_read_own on public.user_consents for select to authenticated
  using (user_id = auth.uid() or public.current_role_name() = 'operator');

-- ── The flag current_role_name() reads ────────────────────────────────
alter table public.user_profiles add column consent_current boolean not null default false;

create function public.consent_is_current(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from legal_documents where is_current)
     and not exists (
       select 1 from legal_documents d
        where d.is_current
          and not exists (select 1 from user_consents c where c.user_id = p_user and c.document = d.document and c.version = d.version))
$$;
revoke all on function public.consent_is_current(uuid) from public, anon, authenticated;

create function public.consent_refresh_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update user_profiles set consent_current = consent_is_current(new.user_id) where id = new.user_id;
  return null;
end $$;
revoke all on function public.consent_refresh_user() from public, anon, authenticated;
create trigger user_consents_refresh after insert on public.user_consents
  for each row execute function public.consent_refresh_user();

create function public.consent_refresh_all() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update user_profiles p set consent_current = consent_is_current(p.id)
   where p.consent_current is distinct from consent_is_current(p.id);
  return null;
end $$;
revoke all on function public.consent_refresh_all() from public, anon, authenticated;
create trigger legal_documents_refresh after insert or update or delete on public.legal_documents
  for each statement execute function public.consent_refresh_all();

-- A profile created after its consent rows (sign-up trigger order) starts with the right flag.
create function public.consent_profile_init() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.consent_current := consent_is_current(new.id);
  return new;
end $$;
revoke all on function public.consent_profile_init() from public, anon, authenticated;
create trigger user_profiles_consent_init before insert on public.user_profiles
  for each row execute function public.consent_profile_init();

-- ── The acceptance step ───────────────────────────────────────────────
-- Records acceptance of the CURRENT versions for the signed-in user, with the
-- server's time. Any other version is refused. The method is decided here, not
-- by the client: reacceptance if the user accepted any earlier version or signs
-- in with email, google_gate for a Google account's first acceptance.
create function public.record_consent(p_terms_version text, p_privacy_version text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_method text;
  d record;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if p_terms_version is distinct from (select version from legal_documents where document = 'terms' and is_current)
     or p_privacy_version is distinct from (select version from legal_documents where document = 'privacy' and is_current) then
    raise exception 'consent: not the current version' using errcode = '22023', hint = 'reload the page';
  end if;
  select case when exists (select 1 from user_consents where user_id = v_uid) then 'reacceptance'
              when coalesce(u.raw_app_meta_data->>'provider', '') = 'google' then 'google_gate'
              else 'reacceptance' end
    into v_method from auth.users u where u.id = v_uid;
  for d in select document, version, sha256 from legal_documents where is_current loop
    insert into user_consents (user_id, document, version, sha256, method)
    values (v_uid, d.document, d.version, d.sha256, v_method)
    on conflict (user_id, document, version) do nothing;
  end loop;
  return jsonb_build_object('ok', true, 'method', v_method, 'current', consent_is_current(v_uid));
end $$;
revoke all on function public.record_consent(text, text) from public, anon;
grant execute on function public.record_consent(text, text) to authenticated;

-- What the page needs to decide whether to show the step: the current
-- versions and whether this user has accepted each.
create function public.consent_status()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'current', consent_is_current(auth.uid()),
    'documents', coalesce(jsonb_agg(jsonb_build_object('document', d.document, 'version', d.version, 'sha256', d.sha256,
      'accepted', exists (select 1 from user_consents c where c.user_id = auth.uid() and c.document = d.document and c.version = d.version))
      order by d.document), '[]'::jsonb),
    'previously', exists (select 1 from user_consents where user_id = auth.uid()))
  from legal_documents d where d.is_current and auth.uid() is not null
$$;
revoke all on function public.consent_status() from public, anon;
grant execute on function public.consent_status() to authenticated;

-- ── Sign-up (email): the box ticked on the form ───────────────────────
-- The form sends the accepted versions and hashes in the sign-up metadata.
-- Only an exact match with the current documents is recorded (server time);
-- anything else records nothing, and the account then meets the acceptance
-- step at sign-in and has no data access until it accepts.
create function public.record_signup_consent() returns trigger
language plpgsql security definer set search_path = public as $$
declare d record; m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
begin
  if not exists (select 1 from legal_documents where is_current) then return new; end if;
  for d in select document, version, sha256 from legal_documents where is_current loop
    if m->>('consent_' || d.document || '_version') is distinct from d.version
       or m->>('consent_' || d.document || '_sha256') is distinct from d.sha256 then
      return new;
    end if;
  end loop;
  insert into user_consents (user_id, document, version, sha256, method)
  select new.id, document, version, sha256, 'signup' from legal_documents where is_current
  on conflict (user_id, document, version) do nothing;
  return new;
end $$;
revoke all on function public.record_signup_consent() from public, anon, authenticated;
-- Fires after on_auth_user_created (handle_new_user creates the profile): same-event triggers run in name order.
create trigger on_auth_user_created_consent after insert on auth.users
  for each row execute function public.record_signup_consent();

-- ── current_role_name(): no current consent, no role ──────────────────
create or replace function public.current_role_name() returns text
language sql stable security definer set search_path to 'public' as $$
  select case when p.status = 'approved' and u.email_confirmed_at is not null
               and (p.consent_current or p.account_type = 'service') then p.role else 'pending' end
  from user_profiles p join auth.users u on u.id = p.id
  where p.id = auth.uid()
$$;

-- ── Synthetic health accounts only (P3, browser checks) ───────────────
insert into public.user_consents (user_id, document, version, sha256, method)
select u.id, d.document, d.version, d.sha256, 'test_seed'
  from auth.users u cross join public.legal_documents d
 where d.is_current
   and u.email in ('health-operator@example.com',
                   'health-customer@example.com',
                   'health-customer-b2@example.com')
on conflict (user_id, document, version) do nothing;

notify pgrst, 'reload schema';
