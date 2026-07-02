import { corsHeaders, json } from "../_shared/cors.ts";
import { supabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { getUser } from "../_shared/auth.ts";

// Server-side OpenAI proxy for users WITHOUT their own API key. It holds the
// hosted key (never shipped in the app), enforces the monthly request gate, and
// only counts metered "generate" calls. Users with their own key never reach
// here — the app calls OpenAI directly for them (unmetered).
// Hosted key. Canonical name is OPENAI_API_KEY; OPENAI_SECRET_KEY is accepted as a
// fallback because that alias is easy to set by mistake in the Supabase dashboard.
const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY") ?? Deno.env.get("OPENAI_SECRET_KEY");
const HOSTED_MODEL = Deno.env.get("OPENAI_HOSTED_MODEL") ?? "gpt-5-mini";
const GENERATE_TOKEN_CEILING = 2000;
const ASSIST_TOKEN_CEILING = 600;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const user = await getUser(req);
    if (!user) return json({ error: "Not authenticated", code: "NOT_AUTHENTICATED" }, 401);
    if (!OPENAI_API_KEY) return json({ error: "Hosted AI is not configured", code: "NO_HOSTED_KEY" }, 500);

    const payload = await req.json().catch(() => ({}));
    const kind: "generate" | "assist" = payload.kind === "generate" ? "generate" : "assist";
    const input = payload.input;
    const instructions = typeof payload.instructions === "string" ? payload.instructions : undefined;
    const reasoning = Boolean(payload.reasoning);
    const requestedTokens = Number(payload.maxOutputTokens) || 800;

    if (input === undefined || input === null) {
      return json({ error: "Missing input", code: "BAD_REQUEST" }, 400);
    }

    // Gate: only metered "generate" calls count toward the cap. Pre-check so we
    // never spend an OpenAI call when the user is already at their limit.
    if (kind === "generate") {
      const { data, error } = await supabaseAdmin.rpc("get_request_state", { p_user_id: user.id });
      if (error) return json({ error: error.message, code: "STATE_ERROR" }, 500);
      const row = Array.isArray(data) ? data[0] : data;
      const limit: number | null = row?.monthly_limit ?? null;
      const used: number = row?.used ?? 0;
      if (limit !== null && used >= limit) {
        return json({
          error: "Monthly request limit reached.",
          code: "LIMIT_REACHED",
          usage: { tier: row?.tier, used, limit, remaining: 0, periodEnd: row?.period_end },
        }, 402);
      }
    }

    // Clamp model + tokens server-side so a tampered client cannot request an
    // expensive model or oversized completion against our hosted key.
    const ceiling = kind === "generate" ? GENERATE_TOKEN_CEILING : ASSIST_TOKEN_CEILING;
    const maxOutputTokens = Math.min(Math.max(requestedTokens, 1), ceiling);

    const openaiResp = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${OPENAI_API_KEY}` },
      body: JSON.stringify({
        model: HOSTED_MODEL,
        ...(instructions ? { instructions } : {}),
        input,
        max_output_tokens: maxOutputTokens,
        store: false,
        ...(reasoning ? { reasoning: { effort: "low" } } : {}),
      }),
    });

    const data = await openaiResp.json();
    if (!openaiResp.ok) {
      return json({ error: data?.error?.message ?? "OpenAI request failed", code: "OPENAI_ERROR" }, 502);
    }

    // Count the request only after a successful generate, then return fresh usage.
    let usage: unknown = undefined;
    if (kind === "generate") {
      await supabaseAdmin.rpc("consume_request", { p_user_id: user.id });
      const { data: state } = await supabaseAdmin.rpc("get_request_state", { p_user_id: user.id });
      const row = Array.isArray(state) ? state[0] : state;
      usage = {
        tier: row?.tier,
        used: row?.used ?? 0,
        limit: row?.monthly_limit ?? null,
        remaining: row?.remaining ?? null,
        periodEnd: row?.period_end ?? null,
      };
    }

    return json({ data, usage });
  } catch (e) {
    return json({ error: (e as Error).message, code: "PROXY_ERROR" }, 500);
  }
});
