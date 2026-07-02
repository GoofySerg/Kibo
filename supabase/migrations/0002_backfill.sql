-- Backfill profiles + default free subscriptions for users that already existed
-- before the handle_new_user trigger was installed (0001_init.sql).
-- The trigger only fires on NEW auth.users inserts, so accounts created during
-- earlier testing have no public.profiles / public.subscriptions row.
--
-- Apply with `supabase db push`, or paste into Supabase Studio → SQL Editor.
-- Safe to re-run: every insert is guarded with ON CONFLICT DO NOTHING.

insert into public.profiles (id, email, full_name, avatar_url)
select
  u.id,
  u.email,
  coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name'),
  u.raw_user_meta_data->>'avatar_url'
from auth.users u
on conflict (id) do nothing;

insert into public.subscriptions (user_id, tier, status)
select u.id, 'free', 'active'
from auth.users u
on conflict (user_id) do nothing;
