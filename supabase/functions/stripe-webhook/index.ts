import Stripe from "https://esm.sh/stripe@17.7.0?target=deno&no-check";
import { stripe } from "../_shared/stripe.ts";
import { supabaseAdmin } from "../_shared/supabaseAdmin.ts";

// Stripe → Kibo webhook. MUST verify the signature so a forged request cannot
// grant Pro. Deploy with verify_jwt=false (Stripe sends no Supabase JWT) — see
// supabase/config.toml. Handles the three lifecycle events the task requires
// (plus subscription.updated to keep cancel/renew state in sync).
const webhookSecret = Deno.env.get("STRIPE_WEBHOOK_SECRET");

Deno.serve(async (req) => {
  const signature = req.headers.get("stripe-signature");
  const body = await req.text();

  if (!webhookSecret || !signature) {
    return new Response("Webhook not configured", { status: 400 });
  }

  // Signature verification — the security boundary for the entire billing system.
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(body, signature, webhookSecret);
  } catch (e) {
    return new Response(`Signature verification failed: ${(e as Error).message}`, { status: 400 });
  }

  try {
    switch (event.type) {
      // Initial purchase: fetch the subscription and activate Pro.
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        const userId = session.metadata?.supabase_user_id ?? session.client_reference_id ?? null;
        if (userId && session.subscription) {
          const subscription = await stripe.subscriptions.retrieve(session.subscription as string);
          await applySubscription(userId, subscription);
        }
        break;
      }

      // Renewal (and first invoice): re-sync. Advancing current_period_end rolls
      // the usage window forward, which resets the monthly counter implicitly.
      case "invoice.paid": {
        const invoice = event.data.object as Stripe.Invoice;
        if (invoice.subscription) {
          const subscription = await stripe.subscriptions.retrieve(invoice.subscription as string);
          const userId = await resolveUserId(subscription);
          if (userId) await applySubscription(userId, subscription);
        }
        break;
      }

      // Keep cancel_at_period_end / status changes in sync (e.g. cancel scheduled).
      case "customer.subscription.updated": {
        const subscription = event.data.object as Stripe.Subscription;
        const userId = await resolveUserId(subscription);
        if (userId) await applySubscription(userId, subscription);
        break;
      }

      // Final cancellation (paid period ended): revert to the free tier.
      case "customer.subscription.deleted": {
        const subscription = event.data.object as Stripe.Subscription;
        const userId = await resolveUserId(subscription);
        if (userId) {
          await supabaseAdmin.from("subscriptions").update({
            tier: "free",
            status: "canceled",
            stripe_subscription_id: null,
            stripe_price_id: null,
            cancel_at_period_end: false,
            current_period_end: null,
          }).eq("user_id", userId);
        }
        break;
      }
    }
  } catch (e) {
    // 500 makes Stripe retry — safe because every handler here is idempotent.
    return new Response(`Handler error: ${(e as Error).message}`, { status: 500 });
  }

  return new Response(JSON.stringify({ received: true }), {
    headers: { "Content-Type": "application/json" },
  });
});

// Maps Stripe's subscription status to our enum, derives the tier, and updates the
// subscription row. While a subscription is active/trialing/past_due (even with
// cancel_at_period_end=true) the user keeps Pro — they finish the paid period.
async function applySubscription(userId: string, subscription: Stripe.Subscription) {
  const isPaidActive = ["active", "trialing", "past_due"].includes(subscription.status);
  await supabaseAdmin.from("subscriptions").update({
    tier: isPaidActive ? "pro" : "free",
    status: mapStatus(subscription.status),
    stripe_subscription_id: subscription.id,
    stripe_customer_id: subscription.customer as string,
    stripe_price_id: subscription.items.data[0]?.price?.id ?? null,
    current_period_end: subscription.current_period_end
      ? new Date(subscription.current_period_end * 1000).toISOString()
      : null,
    cancel_at_period_end: subscription.cancel_at_period_end ?? false,
  }).eq("user_id", userId);
}

// Stripe status → public.subscription_status enum (0001_init.sql).
function mapStatus(stripeStatus: Stripe.Subscription.Status): string {
  switch (stripeStatus) {
    case "active": return "active";
    case "trialing": return "trialing";
    case "past_due":
    case "unpaid": return "past_due";
    case "incomplete": return "incomplete";
    case "incomplete_expired": return "incomplete_expired";
    case "paused":
    case "canceled":
    default: return "canceled";
  }
}

// Prefer the user id we stamped on the subscription metadata; fall back to the
// stripe_customer_id we persisted at checkout.
async function resolveUserId(subscription: Stripe.Subscription): Promise<string | null> {
  const fromMeta = subscription.metadata?.supabase_user_id;
  if (fromMeta) return fromMeta;
  const { data } = await supabaseAdmin
    .from("subscriptions")
    .select("user_id")
    .eq("stripe_customer_id", subscription.customer as string)
    .maybeSingle();
  return data?.user_id ?? null;
}
