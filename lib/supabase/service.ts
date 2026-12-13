import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";

/**
 * Server-only service-role client for administrative webhooks and delivery
 * workers. Never import this module into a client component or expose the key.
 */
export function createSupabaseServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) {
    throw new Error("Supabase service-role configuration is missing.");
  }
  return createClient<Database>(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}