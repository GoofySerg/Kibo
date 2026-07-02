import Stripe from "https://esm.sh/stripe@17.7.0?target=deno&no-check";

// Single Stripe client for all functions. The secret key lives only in Edge
// Function secrets (supabase secrets set STRIPE_SECRET_KEY=...) — never in the app.
const secretKey = Deno.env.get("STRIPE_SECRET_KEY");
if (!secretKey) {
  throw new Error("STRIPE_SECRET_KEY is not set for this Edge Function");
}

// Deno has no Node http client, so use Stripe's fetch-based client.
export const stripe = new Stripe(secretKey, {
  apiVersion: "2024-12-18.acacia",
  httpClient: Stripe.createFetchHttpClient(),
});
