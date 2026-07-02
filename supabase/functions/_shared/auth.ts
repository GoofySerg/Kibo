import { createClient } from "https://esm.sh/@supabase/supabase-js@2?target=deno";

// Resolves the calling user from the bearer token. Returns null when the request
// is unauthenticated so callers can reply 401. Uses the anon key + the caller's
// own token, so getUser validates the JWT exactly as RLS would.
export async function getUser(req: Request) {
  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "");
  if (!token) return null;

  const client = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user) return null;
  return data.user;
}
