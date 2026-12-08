-- Mailing-list sign-in (docs/SECURITY.md, "Mailing-list sign-in").
--
-- People who joined the marsestates.com mailing list (OFFSET Commerce) can
-- sign in with a 6-digit emailed code. offset-sync copies the list here from
-- OFFSET's read-only Reporting API; mailing-list-signin checks it before
-- sending a Supabase email OTP.
--
-- mailing_list_members is personal data (names, emails). It is never exposed
-- to the browser, the chat tools or the MCP gateway:
--   - RLS on, NO policies, no grant to anon, authenticated, mcp_reader or
--     service_role. Only the definer functions below touch the tables, and
--     only service_role may execute them (the two Edge Functions).
--   - Rows are never deleted when someone unsubscribes: the dashboard is not
--     marketing, so unsubscribed members keep access. Telemetry never uses
--     this data for marketing.
--
-- Also here: a per-email/per-IP throttle for code requests (hashes only,
-- kept 24 hours), and the one-time "create a password" prompt state on
-- user_profiles (password_status / record_password_prompt, own row only).
--
-- Down:
--   select cron.unschedule('offset-sync');
--   drop function public.mailing_list_upsert(jsonb), public.mailing_list_sync_cursor(),
--     public.mailing_list_sync_finish(timestamptz, text, jsonb), public.mailing_list_claim_live_sync(),
--     public.mailing_list_signin_lookup(text), public.mailing_list_signin_throttle(text, text),
--     public.mailing_list_clear_unconfirmed_password(uuid), public.password_status(),
--     public.record_password_prompt(text);
--   drop table public.mailing_list_members, public.mailing_list_sync_state, public.mailing_list_signin_attempts;
--   alter table public.user_profiles drop column password_prompt, drop column password_prompt_at;

create table public.mailing_list_members (
  email              text not null unique check (email = lower(btrim(email)) and position('@' in email) > 1 and char_length(email) <= 254),
  first_name         text,
  last_name          text,
  offset_customer_id text primary key,
  -- OFFSET's marketing_opt_in ("Yes"/"No"); null if OFFSET didn't send it.
  opted_in           boolean,
  -- OFFSET's "created", read as Pacific time (OFFSET does not state a zone).
  signed_up_at       timestamptz,
  synced_at          timestamptz not null default now()
);

-- One row: where the next incremental sync starts, and the last outcome
-- (counts and status only).
create table public.mailing_list_sync_state (
  id              int primary key default 1 check (id = 1),
  cursor_at       timestamptz,
  last_run_at     timestamptz,
  last_status     text,
  last_counts     jsonb,
  last_live_at    timestamptz
);
insert into public.mailing_list_sync_state (id) values (1);

-- Code requests, for throttling. SHA-256 hashes only, never the email or IP.
create table public.mailing_list_signin_attempts (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  email_hash  text not null check (email_hash ~ '^[0-9a-f]{64}$'),
  ip_hash     text not null check (ip_hash ~ '^[0-9a-f]{64}$')
);
create index mailing_list_signin_attempts_email on public.mailing_list_signin_attempts (email_hash, created_at desc);
create index mailing_list_signin_attempts_ip on public.mailing_list_signin_attempts (ip_hash, created_at desc);

alter table public.mailing_list_members enable row level security;
alter table public.mailing_list_sync_state enable row level security;
alter table public.mailing_list_signin_attempts enable row level security;
revoke all on public.mailing_list_members, public.mailing_list_sync_state, public.mailing_list_signin_attempts
  from public, anon, authenticated, service_role;

-- ── offset-sync ─────────────────────────────────────────────────────────

-- p_rows: [{email, first_name, last_name, offset_customer_id, opted_in, created}]
-- ("created" is OFFSET's 'YYYY-MM-DD HH:MM:SS'). A row whose email belongs to
-- a different OFFSET customer already stored is skipped, not merged.
create function public.mailing_list_upsert(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r jsonb; v_email text; v_created timestamptz; v_inserted boolean;
  n_ins int := 0; n_upd int := 0; n_skip int := 0;
begin
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_email := lower(btrim(r->>'email'));
    if v_email is null or position('@' in v_email) < 2 or char_length(v_email) > 254 or coalesce(r->>'offset_customer_id', '') = '' then
      n_skip := n_skip + 1; continue;
    end if;
    begin
      v_created := (r->>'created')::timestamp at time zone 'America/Los_Angeles';
    exception when others then v_created := null;
    end;
    begin
      insert into public.mailing_list_members as m (email, first_name, last_name, offset_customer_id, opted_in, signed_up_at, synced_at)
      values (v_email, nullif(btrim(r->>'first_name'), ''), nullif(btrim(r->>'last_name'), ''), r->>'offset_customer_id',
              (r->>'opted_in')::boolean, v_created, now())
      on conflict (offset_customer_id) do update
        set email = excluded.email, first_name = excluded.first_name, last_name = excluded.last_name,
            opted_in = excluded.opted_in, signed_up_at = coalesce(excluded.signed_up_at, m.signed_up_at), synced_at = now()
      returning (xmax = 0) into v_inserted;
      if v_inserted then n_ins := n_ins + 1; else n_upd := n_upd + 1; end if;
    exception when unique_violation then
      n_skip := n_skip + 1;
    end;
  end loop;
  return jsonb_build_object('inserted', n_ins, 'updated', n_upd, 'skipped', n_skip);
end $$;

create function public.mailing_list_sync_cursor() returns timestamptz
language sql stable security definer set search_path = ''
as $$ select cursor_at from public.mailing_list_sync_state where id = 1 $$;

-- p_cursor is null for a failed run: the cursor stays where it was.
create function public.mailing_list_sync_finish(p_cursor timestamptz, p_status text, p_counts jsonb) returns void
language sql security definer set search_path = ''
as $$
  update public.mailing_list_sync_state
     set cursor_at = coalesce(p_cursor, cursor_at), last_run_at = now(), last_status = left(p_status, 200), last_counts = p_counts
   where id = 1
$$;

-- The live fallback (an email not in the table yet) runs an incremental sync
-- at most once a minute, whoever asks.
create function public.mailing_list_claim_live_sync() returns boolean
language sql security definer set search_path = ''
as $$
  with c as (
    update public.mailing_list_sync_state set last_live_at = now()
     where id = 1 and (last_live_at is null or last_live_at < now() - interval '60 seconds')
    returning 1)
  select exists (select 1 from c)
$$;

-- ── mailing-list-signin ─────────────────────────────────────────────────

-- Everything the function needs to decide, for one normalised email. Names
-- are returned only for a member with no Telemetry account (the new user's
-- metadata); an existing account's names are never touched.
create function public.mailing_list_signin_lookup(p_email text) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_email text := lower(btrim(p_email));
  m public.mailing_list_members;
  u record;
begin
  select * into m from public.mailing_list_members where email = v_email;
  if not found then return jsonb_build_object('member', false); end if;
  select au.id, au.email_confirmed_at is not null as confirmed,
         coalesce(au.encrypted_password, '') <> '' as has_password,
         p.status, p.account_type
    into u
    from auth.users au left join public.user_profiles p on p.id = au.id
   where lower(au.email) = v_email
   limit 1;
  if not found then
    return jsonb_build_object('member', true, 'user_exists', false, 'first_name', m.first_name, 'last_name', m.last_name);
  end if;
  return jsonb_build_object('member', true, 'user_exists', true, 'user_id', u.id, 'confirmed', u.confirmed,
    'has_password', u.has_password, 'blocked', coalesce(u.status = 'rejected', false), 'service', coalesce(u.account_type = 'service', false));
end $$;

-- Records one code request and says whether it may proceed: 60-second
-- cooldown and 5 an hour per email, 20 an hour per IP. Rows older than a day
-- are pruned here.
create function public.mailing_list_signin_throttle(p_email_hash text, p_ip_hash text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_last timestamptz; n_email int; n_ip int;
begin
  delete from public.mailing_list_signin_attempts where created_at < now() - interval '24 hours';
  select max(created_at), count(*) filter (where created_at > now() - interval '1 hour')
    into v_last, n_email from public.mailing_list_signin_attempts where email_hash = p_email_hash;
  select count(*) into n_ip from public.mailing_list_signin_attempts
   where ip_hash = p_ip_hash and created_at > now() - interval '1 hour';
  if v_last is not null and v_last > now() - interval '60 seconds' then
    return jsonb_build_object('ok', false, 'reason', 'cooldown', 'retry_after', ceil(extract(epoch from v_last + interval '60 seconds' - now()))::int);
  end if;
  if n_email >= 5 then return jsonb_build_object('ok', false, 'reason', 'email_limit', 'retry_after', 3600); end if;
  if n_ip >= 20 then return jsonb_build_object('ok', false, 'reason', 'ip_limit', 'retry_after', 3600); end if;
  insert into public.mailing_list_signin_attempts (email_hash, ip_hash) values (p_email_hash, p_ip_hash);
  return jsonb_build_object('ok', true);
end $$;

-- Someone can sign up with a member's email and a password of their own and
-- never confirm. A code sign-in confirms the email, which would make that
-- stranger's password valid. So before a code goes to an UNCONFIRMED
-- account, any password on it is removed. Confirmed accounts are never
-- touched.
create function public.mailing_list_clear_unconfirmed_password(p_user_id uuid) returns boolean
language sql security definer set search_path = ''
as $$
  with c as (
    update auth.users set encrypted_password = ''
     where id = p_user_id and email_confirmed_at is null and coalesce(encrypted_password, '') <> ''
    returning 1)
  select exists (select 1 from c)
$$;

revoke all on function public.mailing_list_upsert(jsonb), public.mailing_list_sync_cursor(),
  public.mailing_list_sync_finish(timestamptz, text, jsonb), public.mailing_list_claim_live_sync(),
  public.mailing_list_signin_lookup(text), public.mailing_list_signin_throttle(text, text),
  public.mailing_list_clear_unconfirmed_password(uuid)
  from public, anon, authenticated;
grant execute on function public.mailing_list_upsert(jsonb), public.mailing_list_sync_cursor(),
  public.mailing_list_sync_finish(timestamptz, text, jsonb), public.mailing_list_claim_live_sync(),
  public.mailing_list_signin_lookup(text), public.mailing_list_signin_throttle(text, text),
  public.mailing_list_clear_unconfirmed_password(uuid)
  to service_role;

-- ── Optional password after a code sign-in ──────────────────────────────

alter table public.user_profiles
  add column password_prompt text check (password_prompt in ('skipped', 'completed')),
  add column password_prompt_at timestamptz;

-- The caller's own account only.
create function public.password_status() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('has_password', coalesce(au.encrypted_password, '') <> '', 'prompt', p.password_prompt)
    from auth.users au left join public.user_profiles p on p.id = au.id
   where au.id = auth.uid()
$$;

create function public.record_password_prompt(p_outcome text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_outcome not in ('skipped', 'completed') then raise exception 'invalid outcome'; end if;
  update public.user_profiles set password_prompt = p_outcome, password_prompt_at = now() where id = auth.uid();
end $$;

revoke all on function public.password_status(), public.record_password_prompt(text) from public, anon;
grant execute on function public.password_status(), public.record_password_prompt(text) to authenticated;

-- ── Schedule ────────────────────────────────────────────────────────────

-- Every 10 minutes: one Reporting API request per run unless there is more
-- than a page of changes. Same call shape as the other jobs: the key is read
-- from Vault by name at call time, never embedded.
select cron.schedule('offset-sync', '*/10 * * * *', $cmd$
  select net.http_post(
    url := 'https://wwdpunaefaiazsjamrkc.supabase.co/functions/v1/offset-sync',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', (
        select decrypted_secret from vault.decrypted_secrets
        where name = 'edge_functions_secret_key'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
$cmd$);
