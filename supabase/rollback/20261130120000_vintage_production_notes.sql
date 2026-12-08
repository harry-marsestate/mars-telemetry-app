-- Rollback for supabase/migrations/20261130120000_vintage_production_notes.sql.
-- Drops the table, its policy, grants and the two owner-statement rows (the text is kept
-- in the migration and in web/amber/content.js, which the dashboard falls back to).
-- After running: re-baseline P1 security.policies.baseline (one policy fewer) and run
-- node tests/policy-baseline.test.mjs --write on the revert.
drop table if exists public.vintage_production_notes;
