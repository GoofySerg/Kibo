-- Kibo auth + subscription schema.
-- Apply with `supabase db push`, or paste into Supabase Studio → SQL Editor.
-- Safe to re-run: guarded with IF NOT EXISTS / duplicate-object handling.

-- ── Enums ───────────────────────────────────────────────────────────────────
do $$ begin
  create type public.subscription_tier as enum ('free', 'pro', 'team');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.subscription_status as enum
    ('active', 'trialing', 'past_due', 'canceled', 'incomplete', 'incomplete_expired');
exception when duplicate_object then null; end $$;

-- ── updated_at helper ────────────────────────────────────────────────────────
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end; $$;

-- ── profiles (1:1 with auth.users) ────────────────────────────────────────────
create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  email      text,
  full_name  text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

-- ── subscriptions (Stripe-ready; billing columns nullable until integrated) ────
create table if not exists public.subscriptions (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid not null unique references auth.users(id) on delete cascade,
  tier                   public.subscription_tier   not null default 'free',
  status                 public.subscription_status not null default 'active',
  stripe_customer_id     text,
  stripe_subscription_id text,
  stripe_price_id        text,
  current_period_end     timestamptz,
  cancel_at_period_end   boolean not null default false,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

create index if not exists subscriptions_user_id_idx on public.subscriptions(user_id);
create index if not exists subscriptions_stripe_customer_idx on public.subscriptions(stripe_customer_id);

drop trigger if exists subscriptions_set_updated_at on public.subscriptions;
create trigger subscriptions_set_updated_at before update on public.subscriptions
  for each row execute function public.set_updated_at();

-- ── New-user bootstrap: create profile + default free subscription ─────────────
-- SECURITY DEFINER so it runs as the table owner and bypasses RLS on insert.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name, avatar_url)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name'),
    new.raw_user_meta_data->>'avatar_url'
  )
  on conflict (id) do nothing;

  insert into public.subscriptions (user_id, tier, status)
  values (new.id, 'free', 'active')
  on conflict (user_id) do nothing;

  return new;
end; $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ── Row Level Security ─────────────────────────────────────────────────────────
alter table public.profiles      enable row level security;
alter table public.subscriptions enable row level security;

-- profiles: a user reads/updates only their own row. Inserts/deletes happen via
-- the security-definer trigger and cascade — never directly from a client.
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own" on public.profiles
  for select using (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);

-- subscriptions: a user can READ only their own row. All writes are server-side
-- (service_role / Stripe webhooks bypass RLS), so NO client write policy exists —
-- a client can never escalate its own tier.
drop policy if exists "subscriptions_select_own" on public.subscriptions;
create policy "subscriptions_select_own" on public.subscriptions
  for select using (auth.uid() = user_id);

-- Least privilege: drop broad grants, then re-grant the minimum. RLS still gates
-- every row regardless of these table grants.
revoke all on public.profiles      from anon, authenticated;
revoke all on public.subscriptions from anon, authenticated;
grant select, update on public.profiles      to authenticated;
grant select          on public.subscriptions to authenticated;
