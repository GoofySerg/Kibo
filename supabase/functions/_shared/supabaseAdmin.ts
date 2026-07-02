import { createClient } from "https://esm.sh/@supabase/supabase-js@2?target=deno";

// Service-role client: bypasses RLS. Use ONLY in trusted server code for writes a
// user is not allowed to make directly (subscriptions, request_usage increments).
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically into every
// Edge Function by the Supabase platform.
export const supabaseAdmin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);
