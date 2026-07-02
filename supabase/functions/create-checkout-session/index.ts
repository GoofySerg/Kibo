import { corsHeaders, json } from "../_shared/cors.ts";
import { stripe } from "../_shared/stripe.ts";
import { supabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { getUser } from "../_shared/auth.ts";

// Creates a Stripe Checkout Session for the monthly Kibo Pro plan and returns its
// hosted URL. The desktop app opens that URL in the system browser.
//
// Lifecycle: user clicks "Upgrade" → this function → Stripe Checkout → on success
// Stripe redirects to billing-return (https) → which deep-links back to kibo://,
// and the stripe-webhook activates Pro server-side.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const user = await getUser(req);
    if (!user) return json({ error: "Not authenticated" }, 401);

    const priceId = Deno.env.get("STRIPE_PRICE_ID");
    if (!priceId) return json({ error: "Billing is not configured (STRIPE_PRICE_ID missing)" }, 500);

    const returnBase = `${Deno.env.get("SUPABASE_URL")}/functions/v1/billing-return`;

    // Reuse the user's Stripe customer if we have one; otherwise create + persist
    // it so future checkouts and the Customer Portal map to the same customer.
    const { data: sub } = await supabaseAdmin
      .from("subscriptions")
      .select("stripe_customer_id")
      .eq("user_id", user.id)
      .maybeSingle();

    let customerId = sub?.stripe_customer_id ?? null;
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: user.email ?? undefined,
        metadata: { supabase_user_id: user.id },
      });
      customerId = customer.id;
      await supabaseAdmin
        .from("subscriptions")
        .update({ stripe_customer_id: customerId })
        .eq("user_id", user.id);
    }

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer: customerId,
      line_items: [{ price: priceId, quantity: 1 }],
      allow_promotion_codes: true,
      client_reference_id: user.id,
      // Mirrored onto the subscription so the webhook can map events → our user.
      subscription_data: { metadata: { supabase_user_id: user.id } },
      // Stripe requires http(s) redirect URLs; billing-return bounces to kibo://.
      success_url: `${returnBase}?status=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${returnBase}?status=cancel`,
    });

    return json({ url: session.url });
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});
