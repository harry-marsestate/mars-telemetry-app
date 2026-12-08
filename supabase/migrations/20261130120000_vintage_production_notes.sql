-- Which wines were (not) made in a vintage, as the owner states it (owner, 2026-11-24).
-- Vintage 2025: Chardonnay WAS made; Estate Cabernet Sauvignon was NOT made, because of
-- the Pickett Fire. Two rows only: no receipts, tons, vessels or any number.
--
-- Read by the dashboard (web/amber/production-notes.js): the note on top of the season
-- timeline (THE GROWING SEASON panel) whenever 2025 is in view, and on the Winery
-- Harvest view for 2025. If the read fails the dashboard shows the same sentence from
-- web/amber/content.js. Ask Mars states the same facts in its prompt (VINTAGE_FACTS in
-- supabase/functions/chat/site-knowledge.ts); no new chat or MCP tool reads this table.
--
-- Access: RLS on. SELECT for signed-in dashboard roles (current_role_name() 'operator',
-- which includes admins, or 'customer'); nothing for 'pending' or anon. No INSERT,
-- UPDATE or DELETE for any API role: changes go through a migration (owner / service).
-- No function. Not part of the closed-vintage checksums (it is owner-stated text, not
-- measured data; docs/SECURITY.md).
--
-- Rollback: supabase/rollback/20261130120000_vintage_production_notes.sql

create table public.vintage_production_notes (
  vintage    integer     not null check (vintage between 2022 and 2100),
  varietal   text        not null check (length(varietal) between 1 and 80),
  produced   boolean     not null,
  reason     text        check (reason is null or length(reason) <= 200),
  note       text        check (note is null or length(note) <= 500),
  source     text        not null,
  created_at timestamptz not null default now(),
  primary key (vintage, varietal),
  check (produced or (reason is not null and note is not null))
);
comment on table public.vintage_production_notes is
  'Owner-stated production facts per vintage and varietal (e.g. 2025: no Estate Cabernet Sauvignon, Pickett Fire). Text only; read-only for dashboard roles.';

alter table public.vintage_production_notes enable row level security;
revoke all on table public.vintage_production_notes from public, anon, authenticated;
grant select on table public.vintage_production_notes to authenticated;

create policy vintage_production_notes_read on public.vintage_production_notes
  for select to authenticated
  using (public.current_role_name() in ('operator', 'customer'));

insert into public.vintage_production_notes (vintage, varietal, produced, reason, note, source) values
  (2025, 'Chardonnay', true, null, null, 'owner statement 2026-11-24'),
  (2025, 'Estate Cabernet Sauvignon', false, 'Pickett Fire',
   'We did not produce a 2025 Estate Cabernet Sauvignon because of the Pickett Fire.', 'owner statement 2026-11-24');
