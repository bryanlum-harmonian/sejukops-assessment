import { mapRpcError } from "../auth/session";

/**
 * Narrow helper for hand-maintained Supabase types.
 *
 * The installed postgrest-js infers subset selects as `never` with a manually
 * maintained schema. We keep the Database contract strict for RPCs and use
 * these helpers to validate/cast selected rows. Runtime RLS remains the
 * authorization boundary; no service-role access is used here.
 */

export async function selectOne<T>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T | null> {
  const { data, error } = await query;
  if (error) throw mapRpcError(error as { message?: string; details?: string; code?: string });
  return (data as T | null) ?? null;
}

export async function selectMany<T>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw mapRpcError(error as { message?: string; details?: string; code?: string });
  return (data as T[] | null) ?? [];
}