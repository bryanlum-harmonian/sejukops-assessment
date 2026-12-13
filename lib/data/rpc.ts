import { createSupabaseServerClient } from "../supabase/server";
import { mapRpcError } from "../auth/session";
import type { Database } from "../supabase/database.types";

type Functions = Database["public"]["Functions"];
type FunctionName = keyof Functions;
type FunctionArgs<N extends FunctionName> = Functions[N]["Args"];
type FunctionReturn<N extends FunctionName> = Functions[N]["Returns"];

/**
 * Typed RPC caller. The database remains the authority; errors are sanitized
 * into DomainError without leaking SQL details.
 */
export async function callRpc<N extends FunctionName>(
  name: N,
  args: FunctionArgs<N>
): Promise<FunctionReturn<N>> {
  const supabase = await createSupabaseServerClient();
  // The hand-maintained Database contract guarantees Args/Returns shape.
  // Cast is isolated to this boundary and re-checked by callers.
  const { data, error } = await supabase.rpc(
    name as never,
    args as never
  );
  if (error) {
    throw mapRpcError({
      message: (error as { message?: string }).message,
      details: (error as { details?: string }).details ?? undefined,
      code: (error as { code?: string }).code,
    });
  }
  return data as unknown as FunctionReturn<N>;
}

export async function queryRows<T>(query: PromiseLike<{ data: T | null; error: unknown }>): Promise<T> {
  const { data, error } = await query;
  if (error) {
    const e = error as { message?: string; details?: string; code?: string };
    throw mapRpcError(e);
  }
  if (data === null) {
    throw mapRpcError({ message: "NOT_FOUND", code: "PGRST116" });
  }
  return data;
}

/** Read an optional one-to-one row; absence is null, not a route-level 404. */
export async function queryOptional<T>(
  query: PromiseLike<{ data: T | null; error: unknown }>
): Promise<T | null> {
  const { data, error } = await query;
  if (error) {
    const e = error as { message?: string; details?: string; code?: string };
    throw mapRpcError(e);
  }
  return data;
}