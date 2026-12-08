-- "Send feedback" (account menu) and its weekly digest email
-- (docs/SECURITY.md, "User feedback and the weekly digest").
--
-- One table. A signed-in, approved user inserts only their own row (message,
-- page, vintage); who they are (user_id, role, customer account) and when are
-- set by the database, never by the client. A user reads only their own rows;
-- operators (admins are operators) read all. Nobody updates or deletes through
-- the API: digested_at is set only by the feedback-digest edge function with
-- the service role. No anon access. At most 5 rows per user per rolling hour.
-- The text is untrusted: it is stored as given and never rendered as HTML
-- (the dialog never echoes it; the digest email is plain text only).
--
-- Rollback (supabase/rollback/20261126120000_user_feedback.sql):
--   select cron.unschedule('feedback-digest');
--   drop table public.user_feedback;            -- drops its trigger and policies
--   drop function public.user_feedback_stamp();
--   and the ingestion_runs asset list without 'feedback-digest'.

create table public.user_feedback (
  id                  bigint generated always as identity primary key,
  created_at          timestamptz not null default now(),
  user_id             uuid not null default auth.uid() references auth.users (id) on delete cascade,
  role                text not null,
  customer_account_id text,
  -- Where the user was: the page (vineyard / winery / chat / atlas) and the
  -- vintage selected. Ids, never free text.
  page                text check (page ~ '^[a-z0-9_-]{1,32}$'),
  vintage             integer check (vintage between 2000 and 2100),
  message             text not null check (char_length(btrim(message)) between 1 and 2000),
  digested_at         timestamptz
);
create index user_feedback_undigested on public.user_feedback (created_at desc) where digested_at is null;
create index user_feedback_user_recent on public.user_feedback (user_id, created_at desc);

alter table public.user_feedback enable row level security;
revoke all on public.user_feedback from public, anon, authenticated;
-- The client may supply only these; everything else is stamped below.
grant insert (page, vintage, message) on public.user_feedback to authenticated;
grant select on public.user_feedback to authenticated;

create policy user_feedback_insert_own on public.user_feedback
  for insert to authenticated
  with check (user_id = auth.uid() and public.current_role_name() in ('operator', 'customer'));
create policy user_feedback_read_own on public.user_feedback
  for select to authenticated
  using (user_id = auth.uid() or public.current_role_name() = 'operator');
-- No update or delete policy and no such grant: nobody changes a row through the API.

-- Stamps who/when from the session (the client cannot claim another role or
-- account) and enforces the rate limit. SECURITY DEFINER only to read the
-- caller's own user_profiles row and count the caller's own recent rows.
create function public.user_feedback_stamp() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_recent int;
begin
  new.user_id := auth.uid();
  new.created_at := now();
  new.digested_at := null;
  new.role := public.current_role_name();
  select p.customer_account_id into new.customer_account_id from public.user_profiles p where p.id = new.user_id;
  select count(*) into v_recent from public.user_feedback
   where user_id = new.user_id and created_at > now() - interval '1 hour';
  if v_recent >= 5 then
    raise exception 'feedback rate limit: at most 5 messages an hour' using errcode = 'P0001', hint = 'user_feedback_rate_limit';
  end if;
  return new;
end $$;
revoke all on function public.user_feedback_stamp() from public, anon, authenticated;

create trigger user_feedback_stamp before insert on public.user_feedback
  for each row execute function public.user_feedback_stamp();

comment on table public.user_feedback is
  'Account-menu feedback. Own-row insert/read; operators read all; no API update/delete. digested_at set by the feedback-digest edge function (service role) after a successful weekly email.';
