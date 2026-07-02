# Stripe subscriptions + usage limits — setup

This wires a monthly Stripe subscription into Kibo with a per-month OpenAI request
limit. Free users run on a **hosted** OpenAI key (via an Edge Function proxy) and
are capped; Pro users get a higher cap; users who enter **their own** OpenAI key
are never metered.

| Decision | Value |
| --- | --- |
| Free cap | **20** generate-replies / calendar month |
| Pro cap | **200** generate-replies / billing cycle |
| What counts | a **successful "generate replies"** call only (refine/suggest/validate are free) |
| Reset | Pro = Stripe billing cycle, Free = calendar month (implicit, no cron) |
| On limit | **hard block** + upgrade prompt |
| Checkout | opens in the **system browser**, returns via the `kibo://` deep link |
| On cancel | keeps Pro until period end, then reverts to Free |

Limits live in **one place**: the `public.plan_limits` table (migration `0003`).
Change a cap with one SQL `UPDATE` — no code change or redeploy.

## 1. Database

Apply the migrations (creates `plan_limits`, `request_usage`, RLS, and the
`get_request_state` / `consume_request` RPCs):

```bash
supabase db push
# or paste supabase/migrations/0003_usage_billing.sql into Studio → SQL Editor
```

## 2. Stripe dashboard (test mode first)

1. **Products → Add product** → name it "Kibo Pro".
2. Add a **recurring monthly Price** (e.g. $X/month). Copy the **Price ID**
   (`price_...`).
3. **Developers → API keys** → copy the **Secret key** (`sk_test_...`).
4. **Developers → Webhooks → Add endpoint**:
   - URL: `https://<PROJECT_REF>.supabase.co/functions/v1/stripe-webhook`
   - Events: `checkout.session.completed`, `invoice.paid`,
     `customer.subscription.updated`, `customer.subscription.deleted`
   - Copy the **Signing secret** (`whsec_...`).

## 3. Edge Function secrets

All secrets stay server-side — none ship in the desktop app.

```bash
supabase secrets set \
  STRIPE_SECRET_KEY=sk_test_xxx \
  STRIPE_WEBHOOK_SECRET=whsec_xxx \
  STRIPE_PRICE_ID=price_xxx \
  OPENAI_API_KEY=sk-proj-xxx          # the HOSTED key for free/Pro users
# optional: OPENAI_HOSTED_MODEL=gpt-5-mini  (defaults to gpt-5-mini)
```

`SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` are injected
into Edge Functions automatically.

## 4. Deploy functions

`stripe-webhook` and `billing-return` must skip Supabase JWT verification (Stripe
and the browser don't send a Supabase JWT). `supabase/config.toml` already sets
this; deploy with:

```bash
supabase functions deploy create-checkout-session
supabase functions deploy create-portal-session
supabase functions deploy openai-proxy
supabase functions deploy stripe-webhook   --no-verify-jwt
supabase functions deploy billing-return   --no-verify-jwt
```

## 5. How it fits together (lifecycle)

```
Upgrade click ─▶ create-checkout-session ─▶ Stripe Checkout (system browser)
   └─ success ─▶ billing-return (https) ─▶ kibo://billing/success ─▶ app refocus + refresh
Stripe ─▶ stripe-webhook (verifies signature):
   checkout.session.completed ─▶ tier=pro, store stripe ids + current_period_end
   invoice.paid               ─▶ advance current_period_end (rolls usage window ⇒ reset)
   customer.subscription.deleted ─▶ tier=free
Generate replies (no personal key) ─▶ openai-proxy:
   get_request_state ─▶ if used >= cap → 402 LIMIT_REACHED (paywall)
   else call OpenAI (hosted key) ─▶ consume_request (+1) ─▶ return replies + usage
Generate replies (personal key) ─▶ app calls OpenAI directly, unmetered.
```

## 6. Local testing

```bash
stripe listen --forward-to https://<PROJECT_REF>.supabase.co/functions/v1/stripe-webhook
stripe trigger checkout.session.completed
```

Use Stripe test card `4242 4242 4242 4242`, any future expiry/CVC.

## Notes

- The `kibo://` scheme is registered by the app at startup
  (`electron/main.ts` → `registerDeepLinks`). In a packaged build this works once
  the app has been launched at least once.
- To change limits later: `update public.plan_limits set monthly_limit = 500 where tier = 'pro';`
