// CORS + JSON helpers shared by every Kibo Edge Function. The desktop app calls
// these from the Electron main process (origin null/file://), so we allow any
// origin — authorization is enforced per-request via the Supabase JWT, not origin.
export const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
