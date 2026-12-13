import type { SupabaseClient } from "@supabase/supabase-js";
import { queryOptional, queryRows } from "../data/rpc";
import type {
  AttachmentRow,
  CompletionRow,
  Database,
  FlagRow,
  OrderRow,
} from "../supabase/database.types";
import { buildSupervisorEvidence } from "./supervisor-data";
import type { SupervisorEvidence } from "./supervisor";

export interface SupervisorEvidenceContext {
  order: OrderRow;
  completion: CompletionRow;
  evidence: SupervisorEvidence;
}

type ScopedSupabase = Pick<SupabaseClient<Database>, "from">;

/**
 * Load evidence through the caller's RLS-scoped client. API routes use this to
 * prove a manager may see the order before any service-role persistence.
 * Returns null when a completion does not exist yet.
 */
export async function loadSupervisorEvidenceContext(
  supabase: ScopedSupabase,
  orderId: string
): Promise<SupervisorEvidenceContext | null> {
  const order = await queryRows<OrderRow>(
    supabase.from("orders").select("*").eq("id", orderId).maybeSingle()
  );
  const [completion, flags, attachments] = await Promise.all([
    queryOptional<CompletionRow | null>(
      supabase.from("service_completions").select("*").eq("order_id", order.id).maybeSingle()
    ),
    queryRows<FlagRow[]>(
      supabase.from("review_flags").select("*").eq("order_id", order.id)
    ),
    queryRows<AttachmentRow[]>(
      supabase.from("job_attachments").select("*").eq("order_id", order.id)
    ),
  ]);
  if (!completion) return null;
  return {
    order,
    completion,
    evidence: buildSupervisorEvidence({ order, completion, flags, attachments }),
  };
}