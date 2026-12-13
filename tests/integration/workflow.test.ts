import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  cleanupOrders,
  createSyntheticOrder,
  DEMO_EMAILS,
  isIntegrationConfigured,
  serviceClient,
  signInAs,
} from "./helpers";

const enabled = isIntegrationConfigured();
const orderIds: string[] = [];

describe.skipIf(!enabled)("real Supabase workflow integration (T01/T03/T05/T08/T09)", () => {
  let admin: SupabaseClient;
  let manager: SupabaseClient;
  let ali: SupabaseClient;
  let john: SupabaseClient;
  let service: SupabaseClient;
  let aliId: string;
  let johnId: string;
  let managerId: string;

  beforeAll(async () => {
    admin = await signInAs(DEMO_EMAILS.admin);
    manager = await signInAs(DEMO_EMAILS.manager);
    ali = await signInAs(DEMO_EMAILS.ali);
    john = await signInAs(DEMO_EMAILS.john);
    service = serviceClient();

    const { data: profiles } = await admin
      .from("profiles")
      .select("id, display_name")
      .in("display_name", ["Ali", "John"]);
    aliId = profiles?.find((p) => p.display_name === "Ali")?.id ?? "";
    johnId = profiles?.find((p) => p.display_name === "John")?.id ?? "";
    const { data: managerProfile } = await manager
      .from("profiles")
      .select("id")
      .eq("display_name", "Demo Manager")
      .single();
    managerId = managerProfile?.id ?? "";
    expect(aliId).toBeTruthy();
    expect(johnId).toBeTruthy();
    expect(managerId).toBeTruthy();
  });

  afterAll(async () => {
    if (service) await cleanupOrders(service, orderIds);
  });

  it("creates an order with DB-generated order number and persists all fields", async () => {
    const order = await createSyntheticOrder({
      admin,
      customerName: "Integration Customer",
      quotedSen: 12000,
    });
    orderIds.push(order.id);
    expect(order.order_no).toMatch(/^ORDER\d{4,}$/);
    expect(order.status).toBe("new");
    expect(order.quoted_price_sen).toBe(12000);
    expect(order.assigned_technician_id).toBeNull();

    const { data: reloaded } = await admin
      .from("orders")
      .select("order_no, customer_name, customer_phone, service_address, status, version")
      .eq("id", order.id)
      .single();
    expect(reloaded?.customer_name).toBe("Integration Customer");
    expect(reloaded?.version).toBe(1);
  });

  it("creates and assigns atomically, then enforces technician ownership", async () => {
    const order = await createSyntheticOrder({
      admin,
      customerName: "Assigned Customer",
      quotedSen: 10000,
      technicianId: aliId,
    });
    orderIds.push(order.id);
    expect(order.status).toBe("assigned");
    expect(order.version).toBe(2);

    const { data: events } = await admin
      .from("order_events")
      .select("event_type, from_status, to_status")
      .eq("order_id", order.id)
      .order("created_at", { ascending: true });
    expect(events?.map((e) => e.event_type)).toEqual(["order_created", "assigned"]);

    const { data: aliSees } = await ali.from("orders").select("id").eq("id", order.id);
    expect(aliSees).toHaveLength(1);

    // Another technician must not see it (RLS).
    const { data: johnSees } = await john.from("orders").select("id").eq("id", order.id);
    expect(johnSees).toHaveLength(0);

    // Admin cannot assign a technician from another branch.
    const { data: otherBranchTech } = await admin
      .from("profiles")
      .select("id")
      .eq("display_name", "Bala")
      .single();
    const { error: crossBranch } = await admin.rpc("assign_order", {
      p_order_id: order.id,
      p_technician_id: otherBranchTech?.id,
      p_expected_version: order.version,
    });
    expect(crossBranch?.message).toMatch(/branch/i);
  });

  it("runs start -> complete with authoritative total and atomic notifications", async () => {
    const order = await createSyntheticOrder({
      admin,
      customerName: "Complete Customer",
      quotedSen: 12000,
      technicianId: aliId,
    });
    orderIds.push(order.id);

    const { data: started, error: startError } = await ali.rpc("start_order", {
      p_order_id: order.id,
      p_expected_version: order.version,
    });
    expect(startError).toBeNull();
    expect(started.status).toBe("in_progress");

    const { data: completion, error: completeError } = await ali.rpc("complete_order", {
      p_order_id: order.id,
      p_expected_version: started.version,
      p_work_done: "Cleaned coils and tested.",
      p_extra_charges_sen: 3050,
      p_remarks: "Integration remarks",
    });
    expect(completeError).toBeNull();
    expect(completion.final_amount_sen).toBe(15050);
    expect(completion.technician_id).toBe(aliId);

    const { data: reloaded } = await admin
      .from("orders")
      .select("status, version")
      .eq("id", order.id)
      .single();
    expect(reloaded?.status).toBe("job_done");

    const { data: notifications } = await admin
      .from("notifications")
      .select("type, status, message_text, recipient_user_id")
      .eq("order_id", order.id);
    expect(notifications?.filter((n) => n.type === "customer_job_done")).toHaveLength(1);
    // One alert per active manager in scope. Another test file can have a temporary manager alive at
    // the same moment, so check the demo manager's own alert and that nobody got a second one.
    const managerAlerts = notifications?.filter((n) => n.type === "manager_job_done") ?? [];
    expect(managerAlerts.filter((n) => n.recipient_user_id === managerId)).toHaveLength(1);
    expect(new Set(managerAlerts.map((n) => n.recipient_user_id)).size).toBe(managerAlerts.length);
    const customer = notifications?.find((n) => n.type === "customer_job_done");
    expect(customer?.status).toBe("draft_ready");
    expect(customer?.message_text).toContain("Complete Customer");
    expect(customer?.message_text).toContain(order.order_no);

    // Duplicate completion must conflict, not duplicate rows.
    const { error: duplicate } = await ali.rpc("complete_order", {
      p_order_id: order.id,
      p_expected_version: started.version,
      p_work_done: "Duplicate",
      p_extra_charges_sen: 0,
      p_remarks: null,
    });
    expect(duplicate?.message).toMatch(/changed|In Progress|done/i);

    const { count } = await admin
      .from("service_completions")
      .select("id", { count: "exact", head: true })
      .eq("order_id", order.id);
    expect(count).toBe(1);
  });

  it("allows manager review then close, and counts completion after close", async () => {
    const order = await createSyntheticOrder({
      admin,
      customerName: "Review Customer",
      quotedSen: 12000,
      technicianId: aliId,
    });
    orderIds.push(order.id);
    const { data: started } = await ali.rpc("start_order", {
      p_order_id: order.id,
      p_expected_version: order.version,
    });
    await ali.rpc("complete_order", {
      p_order_id: order.id,
      p_expected_version: started.version,
      p_work_done: "Done",
      p_extra_charges_sen: 3050,
      p_remarks: null,
    });
    const { data: jobDone } = await admin
      .from("orders")
      .select("version")
      .eq("id", order.id)
      .single();

    const { data: review, error: reviewError } = await manager.rpc("review_order", {
      p_order_id: order.id,
      p_expected_version: jobDone!.version,
      p_review_notes: "Looks good",
    });
    expect(reviewError).toBeNull();
    expect(review.reviewed_by).toBe(managerId);

    const { data: reviewed } = await admin
      .from("orders")
      .select("version, status")
      .eq("id", order.id)
      .single();
    expect(reviewed?.status).toBe("reviewed");

    const { error: closeError } = await manager.rpc("close_order", {
      p_order_id: order.id,
      p_expected_version: reviewed!.version,
    });
    expect(closeError).toBeNull();

    const { data: closed } = await admin
      .from("orders")
      .select("status")
      .eq("id", order.id)
      .single();
    expect(closed?.status).toBe("closed");

    const now = new Date();
    const start = new Date(now.getTime() - 86400000).toISOString();
    const end = new Date(now.getTime() + 86400000).toISOString();
    const { data: count } = await manager.rpc("metric_completed_jobs", {
      p_start: start,
      p_end: end,
      p_branch_id: null,
    });
    expect(Number(count)).toBeGreaterThanOrEqual(1);
  });
});
