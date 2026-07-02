import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { createClient, type SupabaseClient, type SupportedStorage } from "@supabase/supabase-js";
import WebSocket from "ws";
import { SecureSessionStore } from "./secureSessionStore";
import { logger } from "../logger";

// The anon (publishable) key is public by design — access is enforced by RLS — so
// it is safe to ship in a desktop build. The service_role key must NEVER appear
// in this app.
let client: SupabaseClient | null = null;
let cachedConfig: { url: string; anonKey: string } | null = null;

// Resolve credentials from environment first (dev), then a JSON file beside the
// app. Packaged builds have no env vars, so the file fallback is what makes auth
// work in production: { "url": "https://xxx.supabase.co", "anonKey": "..." }.
function getConfig(): { url: string; anonKey: string } {
  if (cachedConfig) {
    return cachedConfig;
  }

  let url = process.env.SUPABASE_URL ?? "";
  let anonKey = process.env.SUPABASE_ANON_KEY ?? "";

  if (!url || !anonKey) {
    try {
      const file = path.join(app.getAppPath(), "supabase.config.json");
      if (fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { url?: string; anonKey?: string };
        url = url || parsed.url || "";
        anonKey = anonKey || parsed.anonKey || "";
      }
    } catch (error) {
      logger.warn(`[kibo-auth] could not read supabase.config.json: ${(error as Error).message}`);
    }
  }

  cachedConfig = { url, anonKey };
  return cachedConfig;
}

export function isSupabaseConfigured(): boolean {
  const { url, anonKey } = getConfig();
  return Boolean(url && anonKey);
}

// Single main-process client. PKCE flow is the correct choice for a desktop app;
// detectSessionInUrl is off because we exchange the OAuth code manually. Tokens
// are persisted through SecureSessionStore (encrypted at rest).
export function getSupabaseClient(): SupabaseClient | null {
  if (client) {
    return client;
  }

  if (!isSupabaseConfigured()) {
    logger.warn("[kibo-auth] Supabase not configured; auth disabled until SUPABASE_URL/SUPABASE_ANON_KEY are set.");
    return null;
  }

  const { url, anonKey } = getConfig();
  client = createClient(url, anonKey, {
    auth: {
      storage: new SecureSessionStore() as unknown as SupportedStorage,
      storageKey: "kibo-auth",
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      flowType: "pkce"
    },
    // Electron's main process runs Node 20, which has no native WebSocket.
    // supabase-js spins up a Realtime client when the auth token is set, and it
    // throws "Node.js 20 detected without native WebSocket support" on connect —
    // crashing startup. Kibo never uses Realtime, but the client still needs a
    // WebSocket implementation, so we hand it `ws`.
    realtime: {
      transport: WebSocket as unknown as typeof globalThis.WebSocket
    }
  });

  return client;
}
