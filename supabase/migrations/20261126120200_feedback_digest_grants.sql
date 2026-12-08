-- The feedback-digest edge function runs as service_role, which in this project
-- has no default table privileges (as for chat_events). It needs exactly:
--   - read the undigested feedback and mark it digested (digested_at only);
--   - read who sent it: the name columns of user_profiles (no role, status,
--     account, email or any other column).
-- Server-only (the secret key); no change for anon, authenticated or customers.
grant select on public.user_feedback to service_role;
grant update (digested_at) on public.user_feedback to service_role;
grant select (id, full_name, first_name, last_name) on public.user_profiles to service_role;
