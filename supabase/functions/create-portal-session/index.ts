import { corsHeaders, json } from "../_shared/cors.ts";
import { stripe } from "../_shared/stripe.ts";
import { supabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { getUser } from "../_shared/auth.ts";

// Opens the Stripe Customer Portal so a subscriber can update payment details or
// cancel. Cancelling there sets cancel_at_period_end=true — Pro keeps working
// until the period ends (see stripe-webhook). Returns the portal URL for the app.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const user = await getUser(req);
    if (!user) return json({ error: "Not authenticated" }, 401);

    const { data: sub } = await supabaseAdmin
      .from("subscriptions")
      .select("stripe_customer_id")
      .eq("user_id", user.id)
      .maybeSingle();

    if (!sub?.stripe_customer_id) {
      return json({ error: "No billing account yet. Upgrade first." }, 400);
    }

    const returnBase = `${Deno.env.get("SUPABASE_URL")}/functions/v1/billing-return`;
    const session = await stripe.billingPortal.sessions.create({
      customer: sub.stripe_customer_id,
      return_url: `${returnBase}?status=success`,
    });

    return json({ url: session.url });
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});
