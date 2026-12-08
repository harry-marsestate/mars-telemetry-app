-- Public marsestates.com knowledge for the chat (docs/site-knowledge.md,
-- docs/SECURITY.md "marsestates.com in the chat").
--
-- ingest-marsestates-site copies the PUBLIC pages of marsestates.com (and
-- only those: the domain lock and path allowlist are in
-- supabase/functions/_shared/site-crawl.ts) into site_pages / site_chunks once
-- a day. The chat's search_marsestates_site tool reads them through
-- search_site_pages().
--
-- Access, the same pattern as labour_hours() and the mailing list:
--   - RLS on, NO policies, and no table grant to anon, authenticated,
--     mcp_reader or service_role. Nothing reads or writes the tables directly
--     through the API.
--   - search_site_pages(): SECURITY DEFINER, EXECUTE for authenticated only;
--     operators and approved, confirmed customers get rows (role checked
--     inside with current_role_name()); pending, rejected and profile-less
--     callers get none.
--   - site_ingest_apply(): SECURITY DEFINER, EXECUTE for service_role only
--     (the ingest function, called with the project's secret key). Customers
--     and operators cannot call it.
-- The database repeats the domain lock: a URL that is not
-- https://marsestates.com/<path>/ cannot be stored.
--
-- Down: supabase/rollback/20261103120000_marsestates_site_knowledge.sql

create table public.site_pages (
  url           text primary key check (url ~ '^https://marsestates\.com/([a-z0-9]+(-[a-z0-9]+)*/)*$'),
  path          text not null check (url = 'https://marsestates.com' || path),
  section       text not null check (section in ('home', 'wines', 'wine', 'land', 'notes', 'shipping')),
  title         text not null check (char_length(title) between 1 and 300),
  content_hash  text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  chars         int not null check (chars >= 0),
  first_seen_at timestamptz not null default now(),
  -- Last successful fetch, and the last time the text changed.
  fetched_at    timestamptz not null,
  changed_at    timestamptz not null
);

create table public.site_chunks (
  url        text not null references public.site_pages (url) on delete cascade,
  seq        int not null check (seq >= 0),
  page_title text not null,
  heading    text,
  content    text not null check (char_length(content) between 1 and 4000),
  tsv        tsvector generated always as (
               setweight(to_tsvector('english'::regconfig, page_title || ' ' || coalesce(heading, '')), 'A')
               || setweight(to_tsvector('english'::regconfig, content), 'B')) stored,
  primary key (url, seq)
);
create index site_chunks_tsv on public.site_chunks using gin (tsv);

alter table public.site_pages enable row level security;
alter table public.site_chunks enable row level security;
revoke all on public.site_pages, public.site_chunks from public, anon, authenticated, service_role, mcp_reader;

-- ── Ingest ──────────────────────────────────────────────────────────────
-- p_pages: [{url, path, section, title, content_hash, chars,
--            chunks: [{seq, heading, content}]}]
-- p_gone: URLs that answered 404/410 this run (always removed).
-- p_complete: the crawl had no errors, so a stored page it did not reach is
--             gone from the site and is removed too. An incomplete run (a
--             timeout, a 500) removes only p_gone.
-- An unchanged page (same content_hash) keeps its chunks; only fetched_at
-- moves. Re-running with the same input changes nothing else. Refuses (and
-- writes nothing) if it would remove more than half of the stored pages:
-- that is a broken crawl, not a smaller site.
create function public.site_ingest_apply(p_pages jsonb, p_gone text[], p_complete boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r jsonb; c jsonb; v_old text;
  n_new int := 0; n_changed int := 0; n_same int := 0; n_chunks int := 0; n_removed int := 0;
  v_seen text[] := '{}';
  v_stored int; v_remove text[];
begin
  if jsonb_typeof(coalesce(p_pages, '[]'::jsonb)) <> 'array' then raise exception 'p_pages must be an array'; end if;
  for r in select * from jsonb_array_elements(coalesce(p_pages, '[]'::jsonb)) loop
    if coalesce(r->>'url', '') !~ '^https://marsestates\.com/([a-z0-9]+(-[a-z0-9]+)*/)*$' then
      raise exception 'refusing a URL outside https://marsestates.com/';
    end if;
    if jsonb_typeof(r->'chunks') <> 'array' or jsonb_array_length(r->'chunks') = 0 then
      raise exception 'page % has no chunks', r->>'url';
    end if;
    v_seen := v_seen || (r->>'url');
    select content_hash into v_old from public.site_pages where url = r->>'url';
    if found and v_old = r->>'content_hash' then
      update public.site_pages set fetched_at = now() where url = r->>'url';
      n_same := n_same + 1;
      continue;
    end if;
    insert into public.site_pages as p (url, path, section, title, content_hash, chars, fetched_at, changed_at)
    values (r->>'url', r->>'path', r->>'section', r->>'title', r->>'content_hash', (r->>'chars')::int, now(), now())
    on conflict (url) do update
      set path = excluded.path, section = excluded.section, title = excluded.title, content_hash = excluded.content_hash,
          chars = excluded.chars, fetched_at = now(), changed_at = now();
    if v_old is null then n_new := n_new + 1; else n_changed := n_changed + 1; end if;
    delete from public.site_chunks where url = r->>'url';
    for c in select * from jsonb_array_elements(r->'chunks') loop
      insert into public.site_chunks (url, seq, page_title, heading, content)
      values (r->>'url', (c->>'seq')::int, r->>'title', nullif(c->>'heading', ''), c->>'content');
      n_chunks := n_chunks + 1;
    end loop;
  end loop;

  select count(*) into v_stored from public.site_pages;
  select coalesce(array_agg(url), '{}') into v_remove from public.site_pages
   where url = any(coalesce(p_gone, '{}'))
      or (p_complete and not (url = any(v_seen)));
  if cardinality(v_remove) > greatest(2, v_stored / 2) then
    raise exception 'refusing to remove % of % stored pages', cardinality(v_remove), v_stored;
  end if;
  delete from public.site_pages where url = any(v_remove);
  get diagnostics n_removed = row_count;

  return jsonb_build_object('pages_new', n_new, 'pages_changed', n_changed, 'pages_unchanged', n_same,
    'chunks_written', n_chunks, 'pages_removed', n_removed,
    'pages_stored', (select count(*) from public.site_pages), 'chunks_stored', (select count(*) from public.site_chunks));
end $$;

revoke all on function public.site_ingest_apply(jsonb, text[], boolean) from public, anon, authenticated, mcp_reader;
grant execute on function public.site_ingest_apply(jsonb, text[], boolean) to service_role;

-- ── Search (the chat tool) ──────────────────────────────────────────────
-- Full-text search over the chunks: every word of the query counts (OR), a
-- chunk containing all of them ranks first, then ts_rank_cd. At most 8
-- excerpts; a query of up to 200 characters.
create function public.search_site_pages(p_query text, p_limit int default 5)
returns table (url text, title text, heading text, content text, fetched_at timestamptz, changed_at timestamptz, rank real)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_q text := left(btrim(coalesce(p_query, '')), 200);
  v_and tsquery;
  v_or tsquery;
  v_terms text;
begin
  -- coalesce: current_role_name() is NULL for a caller with no profile, and
  -- "NULL not in (...)" would not stop them.
  if coalesce(public.current_role_name(), '') not in ('operator', 'customer') or v_q = '' then return; end if;
  v_and := websearch_to_tsquery('english'::regconfig, v_q);
  select string_agg(quote_literal(l), ' | ') into v_terms
    from unnest(tsvector_to_array(to_tsvector('english'::regconfig, v_q))) l;
  if v_terms is null then return; end if;
  v_or := to_tsquery('simple'::regconfig, v_terms);
  return query
    select c.url, c.page_title, c.heading, c.content, p.fetched_at, p.changed_at,
           (ts_rank_cd(c.tsv, v_or) + case when c.tsv @@ v_and then 1 else 0 end)::real
      from public.site_chunks c
      join public.site_pages p on p.url = c.url
     where c.tsv @@ v_or
     order by 7 desc, c.url, c.seq
     limit greatest(1, least(coalesce(p_limit, 5), 8));
end $$;

revoke all on function public.search_site_pages(text, int) from public, anon, service_role, mcp_reader;
grant execute on function public.search_site_pages(text, int) to authenticated;

-- ── Run log ─────────────────────────────────────────────────────────────
alter table system_health.ingestion_runs drop constraint ingestion_runs_asset_check;
alter table system_health.ingestion_runs add constraint ingestion_runs_asset_check
  check (asset in ('ingest-innovint', 'ingest-climate-2026', 'ingest-ets-report', 'ingest-marsestates-site'));

-- ── Schedule ────────────────────────────────────────────────────────────
-- Daily at 11:20 UTC (04:20 PDT / 03:20 PST): before P1 at 12:00 checks the
-- run, and clear of the 12:00-12:45 health slots. About 15 pages, one
-- request a second. Same call shape as the other jobs: the key is read from
-- Vault by name at call time, never embedded.
-- Disable: select cron.unschedule('ingest-marsestates-site');
select cron.schedule('ingest-marsestates-site', '20 11 * * *', $cmd$
  select net.http_post(
    url := 'https://wwdpunaefaiazsjamrkc.supabase.co/functions/v1/ingest-marsestates-site',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', (
        select decrypted_secret from vault.decrypted_secrets
        where name = 'edge_functions_secret_key'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
$cmd$);

notify pgrst, 'reload schema';
