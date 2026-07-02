-- Kibo usage metering + billing limits.
-- Builds on 0001_init.sql (profiles, subscriptions, enums) and 0002_backfill.sql.
-- Apply with `supabase db push`, or paste into Supabase Studio → SQL Editor.
-- Safe to re-run: guarded with IF NOT EXISTS / CREATE OR REPLACE / ON CONFLICT.
--
-- Subscription lifecycle (where usage fits in):
--   1. New user        → handle_new_user() seeds a 'free' subscription (0001).
--   2. Free usage       → metered against plan_limits('free') per CALENDAR month.
--   3. Upgrade (Stripe) → stripe-webhook sets tier='pro' + current_period_end.
--   4. Pro usage        → metered against plan_limits('pro') per BILLING cycle.
--   5. Renewal          → invoice.paid advances current_period_end, which rolls
--                         the usage window forward to a fresh (count 0) period —
--                         so the monthly counter "resets" with no cron job.
--   6. Cancel           → kept on 'pro' until period end (cancel_at_period_end),
--                         then subscription.deleted reverts to 'free'.

-- ── plan_limits: single source of truth for monthly request caps per tier ──────
-- NULL monthly_limit = unlimited. To change a tier's cap later, UPDATE one row.
create table if not exists public.plan_limits (
  tier          public.subscription_tier primary key,
  monthly_limit integer  -- null = unlimited
);

insert into public.plan_limits (tier, monthly_limit) values
  ('free', 20),
  ('pro', 200),
  ('team', null)
on conflict (tier) do update set monthly_limit = excluded.monthly_limit;

-- ── request_usage: one row per user per active period ──────────────────────────
-- A new period (calendar rollover for free, Stripe renewal for pro) yields a new
-- period_start, hence a fresh row with count 0. Usage therefore resets implicitly
-- and no scheduled reset job is required.
create table if not exists public.request_usage (
  user_id      uuid not null references auth.users(id) on delete cascade,
  period_start timestamptz not null,
  period_end   timestamptz not null,
  count        integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (user_id, period_start)
);

create index if not exists request_usage_user_idx on public.request_usage(user_id);

drop trigger if exists request_usage_set_updated_at on public.request_usage;
create trigger request_usage_set_updated_at before update on public.request_usage
  for each row execute function public.set_updated_at();

-- ── current_usage_period: the active [start, end) window for a user ────────────
-- Internal helper (SECURITY DEFINER, not granted to clients). Paid tiers follow
-- the Stripe billing cycle; everyone else follows the calendar month.
create or replace function public.current_usage_period(p_user_id uuid)
returns table(period_start timestamptz, period_end timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tier   public.subscription_tier;
  v_status public.subscription_status;
  v_end    timestamptz;
begin
  select s.tier, s.status, s.current_period_end
    into v_tier, v_status, v_end
    from public.subscriptions s
   where s.user_id = p_user_id;

  if v_tier in ('pro', 'team')
     and v_status in ('active', 'trialing', 'past_due')
     and v_end is not null
     and v_end > now() then
    -- Active paid cycle: window ends at the Stripe period end, one month back.
    period_end := v_end;
    period_start := v_end - interval '1 month';
  else
    -- Free tier (or no/expired/cancelled paid sub): calendar month.
    period_start := date_trunc('month', now());
    period_end := period_start + interval '1 month';
  end if;

  return next;
end;
$$;

-- ── get_request_state: usage snapshot for the gate + the UI ────────────────────
-- Returns the caller's tier, cap, and usage for the active period. SECURITY
-- DEFINER. A non-service caller can ONLY read its own row: p_user_id is ignored
-- unless the caller is the service role (the Edge Function proxy).
create or replace function public.get_request_state(p_user_id uuid default null)
returns table(
  tier          public.subscription_tier,
  status        public.subscription_status,
  monthly_limit integer,
  used          integer,
  remaining     integer,
  period_start  timestamptz,
  period_end    timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  uid        uuid;
  v_tier     public.subscription_tier;
  v_status   public.subscription_status;
  v_limit    integer;
  v_count    integer;
  v_start    timestamptz;
  v_end      timestamptz;
begin
  if auth.role() = 'service_role' then
    uid := coalesce(p_user_id, auth.uid());
  else
    uid := auth.uid();  -- clients can never read another user's usage
  end if;

  if uid is null then
    raise exception 'not authenticated';
  end if;

  select cp.period_start, cp.period_end
    into v_start, v_end
    from public.current_usage_period(uid) cp;

  select s.tier, s.status into v_tier, v_status
    from public.subscriptions s where s.user_id = uid;
  v_tier := coalesce(v_tier, 'free');
  v_status := coalesce(v_status, 'active');

  select pl.monthly_limit into v_limit
    from public.plan_limits pl where pl.tier = v_tier;

  select ru.count into v_count
    from public.request_usage ru
   where ru.user_id = uid and ru.period_start = v_start;
  v_count := coalesce(v_count, 0);

  tier := v_tier;
  status := v_status;
  monthly_limit := v_limit;
  used := v_count;
  remaining := case when v_limit is null then null else greatest(v_limit - v_count, 0) end;
  period_start := v_start;
  period_end := v_end;
  return next;
end;
$$;

-- ── consume_request: atomic increment for the active period ────────────────────
-- Service-role only — only the server-side proxy may record usage. Called AFTER a
-- successful generate so failed/blocked requests never consume the user's quota.
create or replace function public.consume_request(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_start     timestamptz;
  v_end       timestamptz;
  v_new_count integer;
begin
  select cp.period_start, cp.period_end
    into v_start, v_end
    from public.current_usage_period(p_user_id) cp;

  insert into public.request_usage (user_id, period_start, period_end, count)
  values (p_user_id, v_start, v_end, 1)
  on conflict (user_id, period_start)
  do update set count = public.request_usage.count + 1,
               period_end = excluded.period_end
  returning count into v_new_count;

  return v_new_count;
end;
$$;

-- ── Row Level Security ─────────────────────────────────────────────────────────
alter table public.request_usage enable row level security;
alter table public.plan_limits   enable row level security;

-- request_usage: a user can READ only their own usage. All writes happen via the
-- service-role proxy (consume_request), so there is NO client write policy.
drop policy if exists "request_usage_select_own" on public.request_usage;
create policy "request_usage_select_own" on public.request_usage
  for select using (auth.uid() = user_id);

-- plan_limits: non-sensitive reference data, readable by any signed-in user so the
-- UI can show the cap. Never client-writable.
drop policy if exists "plan_limits_select_all" on public.plan_limits;
create policy "plan_limits_select_all" on public.plan_limits
  for select using (true);

-- Least privilege on tables.
revoke all on public.request_usage from anon, authenticated;
revoke all on public.plan_limits   from anon, authenticated;
grant select on public.request_usage to authenticated;
grant select on public.plan_limits   to authenticated;

-- Function privileges. get_request_state is safe for clients (self-only via the
-- auth.role() guard above). consume_request and the period helper are server-only.
revoke all on function public.current_usage_period(uuid) from public, anon, authenticated;
revoke all on function public.consume_request(uuid)      from public, anon, authenticated;
grant execute on function public.get_request_state(uuid) to authenticated, service_role;
grant execute on function public.current_usage_period(uuid) to service_role;
grant execute on function public.consume_request(uuid)      to service_role;
