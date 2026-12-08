-- Jev integration (docs/jev-integration.md): size and cost metrics for every
-- chat turn (B), and the background claim check's results (A).
--
-- Written by the chat Edge Function AS THE CALLER (ctx.supabase, the user's
-- own JWT), never with the service role, after the answer stream has closed.
-- Access copies chat_events (20261012120000):
--   - insert own rows only; user_id is not in any column grant, defaults to
--     auth.uid(), and the policy re-checks it;
--   - read: operators only; no update or delete through the API;
--   - PUBLIC and anon revoked; nothing granted to mcp_reader.
-- Differences, on purpose:
--   - the two metrics tables accept inserts from ANY signed-in user,
--     pending accounts included: the chat serves pending users, and these
--     rows carry no content (counts, sizes, timings, tool names only);
--   - chat_claim_flags (the only table here with any text) accepts operator
--     and customer rows only, keeps them 30 days (pg_cron), and its
--     `reviewed` columns are set from the SQL editor, not the API.

-- ── chat_turn_metrics: one row per chat turn ────────────────────────────
create table public.chat_turn_metrics (
  id                 bigint generated always as identity primary key,
  user_id            uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at         timestamptz not null default now(),
  turn_id            uuid not null unique,
  role               text not null check (role in ('operator', 'customer', 'pending')),
  provider           text not null check (provider in ('claude', 'kimi')),
  kimi_fallback      boolean not null default false,
  model              text check (model ~ '^[a-z0-9.\-]{1,64}$'),
  iterations         integer not null check (iterations between 0 and 50),
  tool_calls         integer not null check (tool_calls between 0 and 500),
  input_tokens       integer check (input_tokens >= 0),
  output_tokens      integer check (output_tokens >= 0),
  cache_read_tokens  integer check (cache_read_tokens >= 0),
  cache_write_tokens integer check (cache_write_tokens >= 0),
  thinking_tokens    integer check (thinking_tokens >= 0),
  kimi_input_tokens  integer check (kimi_input_tokens >= 0),
  kimi_output_tokens integer check (kimi_output_tokens >= 0),
  total_ms           integer check (total_ms >= 0),
  est_cost_usd       numeric(12, 6) check (est_cost_usd >= 0),
  pricing_version    text check (pricing_version ~ '^[a-z0-9\-]{1,64}$'),
  jev_calls          integer not null default 0 check (jev_calls >= 0),
  jev_input_tokens   integer not null default 0 check (jev_input_tokens >= 0),
  jev_cost_usd       numeric(12, 6) check (jev_cost_usd >= 0),
  stop_reason        text check (stop_reason in ('end_turn', 'tool_use', 'max_tokens', 'refusal', 'stop_sequence', 'pause_turn', 'error'))
);
create index chat_turn_metrics_created_at on public.chat_turn_metrics (created_at desc);

-- ── chat_tool_metrics: one row per tool call ────────────────────────────
create table public.chat_tool_metrics (
  id              bigint generated always as identity primary key,
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at      timestamptz not null default now(),
  turn_id         uuid not null,
  iteration       integer not null check (iteration between 0 and 50),
  provider        text not null check (provider in ('claude', 'kimi')),
  tool            text not null check (tool ~ '^[a-z_]{1,64}$'),
  row_count       integer check (row_count >= 0),
  approx_tokens   integer not null check (approx_tokens >= 0),
  truncated       boolean,
  is_error        boolean not null,
  filter_mode     text not null check (filter_mode in ('off', 'shadow', 'on')),
  rows_in         integer check (rows_in >= 0),
  rows_kept       integer check (rows_kept >= 0),
  rows_forced     integer check (rows_forced >= 0),
  fallback_reason text check (fallback_reason in ('under_threshold', 'not_rows', 'jev_error', 'jev_timeout', 'needs_all_rows', 'low_confidence', 'none_relevant', 'nothing_dropped')),
  jev_ms          integer check (jev_ms >= 0),
  full_requested  boolean not null default false,
  -- full: true AFTER a filtered result of the same tool earlier in the turn.
  full_rerequest  boolean not null default false
);
create index chat_tool_metrics_created_at on public.chat_tool_metrics (created_at desc);
create index chat_tool_metrics_turn on public.chat_tool_metrics (turn_id);

-- ── chat_claim_flags: flagged sentences, 30 days ────────────────────────
-- Operators: every flagged sentence. Customers: only when the chat's
-- JEV_STORE_CUSTOMER_FLAGS is on (enforced in chat/turn-recorder.ts; off by
-- default, when a customer's check stores counts in chat_events only).
-- No question, no answer beyond the flagged sentence, no row content: rows
-- are referenced by id ("e0:r12" = tool result 0, row 12).
create table public.chat_claim_flags (
  id               bigint generated always as identity primary key,
  user_id          uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at       timestamptz not null default now(),
  turn_id          uuid not null,
  role             text not null check (role in ('operator', 'customer')),
  sentence         text not null check (char_length(sentence) between 1 and 1000),
  -- Which check raised the flag, so false alarms can be measured per check.
  checks           text[] not null check (cardinality(checks) between 1 and 4
                     and checks <@ array['jev_unsupported', 'jev_contradicted', 'ungrounded_number', 'scope_offer']),
  verdict          text check (verdict in ('supported', 'unsupported', 'contradicted')),
  p                numeric(4, 3) check (p between 0 and 1),
  evidence_row_ids text[] not null default '{}' check (cardinality(evidence_row_ids) <= 20
                     and array_to_string(evidence_row_ids, ',') ~ '^(e\d{1,3}:r\d{1,5}(,e\d{1,3}:r\d{1,5})*)?$'),
  -- Set by a reviewer from the SQL editor (postgres), never through the API.
  reviewed         text check (reviewed in ('true_flag', 'false_alarm', 'unclear')),
  reviewed_at      timestamptz
);
create index chat_claim_flags_created_at on public.chat_claim_flags (created_at desc);

-- ── chat_events: the claim check's counts ───────────────────────────────
-- One 'claim_check' row per checked answer, with counts in `details`
-- (numbers and booleans only). The server knows the surface only when the
-- browser sent a dashboard context, so it may be null on these rows.
alter table public.chat_events drop constraint chat_events_event_check;
alter table public.chat_events add constraint chat_events_event_check
  check (event in ('open', 'ask', 'thumb_up', 'thumb_down', 'flag_wrong', 'claim_check'));
alter table public.chat_events alter column surface drop not null;
alter table public.chat_events add constraint chat_events_surface_required
  check (surface is not null or event = 'claim_check');
alter table public.chat_events add column details jsonb;

create function public.chat_details_scalars_only(d jsonb) returns boolean
language sql immutable set search_path = public as $$
  select d is null or (jsonb_typeof(d) = 'object' and not exists (
    select 1 from jsonb_each(d) where jsonb_typeof(value) not in ('number', 'boolean', 'null')))
$$;
revoke all on function public.chat_details_scalars_only(jsonb) from public, anon;
grant execute on function public.chat_details_scalars_only(jsonb) to authenticated;
alter table public.chat_events add constraint chat_events_details_shape
  check ((details is null or event = 'claim_check') and public.chat_details_scalars_only(details));

-- ── Access ──────────────────────────────────────────────────────────────
alter table public.chat_turn_metrics enable row level security;
alter table public.chat_tool_metrics enable row level security;
alter table public.chat_claim_flags enable row level security;

revoke all on public.chat_turn_metrics, public.chat_tool_metrics, public.chat_claim_flags from public, anon, authenticated;

grant insert (turn_id, role, provider, kimi_fallback, model, iterations, tool_calls, input_tokens, output_tokens,
  cache_read_tokens, cache_write_tokens, thinking_tokens, kimi_input_tokens, kimi_output_tokens, total_ms,
  est_cost_usd, pricing_version, jev_calls, jev_input_tokens, jev_cost_usd, stop_reason)
  on public.chat_turn_metrics to authenticated;
grant insert (turn_id, iteration, provider, tool, row_count, approx_tokens, truncated, is_error, filter_mode,
  rows_in, rows_kept, rows_forced, fallback_reason, jev_ms, full_requested, full_rerequest)
  on public.chat_tool_metrics to authenticated;
grant insert (turn_id, role, sentence, checks, verdict, p, evidence_row_ids)
  on public.chat_claim_flags to authenticated;
grant insert (details) on public.chat_events to authenticated;
grant select on public.chat_turn_metrics, public.chat_tool_metrics, public.chat_claim_flags to authenticated;

create policy chat_turn_metrics_insert_own on public.chat_turn_metrics
  for insert to authenticated with check (user_id = auth.uid());
create policy chat_turn_metrics_operator_read on public.chat_turn_metrics
  for select to authenticated using (public.current_role_name() = 'operator');

create policy chat_tool_metrics_insert_own on public.chat_tool_metrics
  for insert to authenticated with check (user_id = auth.uid());
create policy chat_tool_metrics_operator_read on public.chat_tool_metrics
  for select to authenticated using (public.current_role_name() = 'operator');

create policy chat_claim_flags_insert_own on public.chat_claim_flags
  for insert to authenticated
  with check (user_id = auth.uid() and role = public.current_role_name() and public.current_role_name() in ('operator', 'customer'));
create policy chat_claim_flags_operator_read on public.chat_claim_flags
  for select to authenticated using (public.current_role_name() = 'operator');

-- ── Retention: flagged sentences are kept 30 days ───────────────────────
select cron.schedule('chat-claim-flags-retention', '25 11 * * *',
  $$delete from public.chat_claim_flags where created_at < now() - interval '30 days'$$);
