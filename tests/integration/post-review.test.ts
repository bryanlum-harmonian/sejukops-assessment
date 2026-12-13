import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  cleanupOrders,
  createSyntheticOrder,
  DEMO_EMAILS,
  DEMO_PASSWORD,
  isIntegrationConfigured,
  serviceClient,
  signInAs,
} from "./helpers";
import { queryReviewQueue } from "@/lib/data/orders";

const enabled = isIntegrationConfigured();
const orderIds: string[] = [];
const temporaryUserIds: string[] = [];

describe.skipIf(!enabled)("post-review database repairs", () => {
  let admin: SupabaseClient;
  let manager: SupabaseClient;
  let ali: SupabaseClient;
  let service: SupabaseClient;
  let branchId: string;
  let penBranchId: string;
  let aliId: string;
  let balaId: string;
  let sameBranchReassigneeId: string;
  let managerId: string;

  beforeAll(async () => {
    service = serviceClient();
    // Recover from an interrupted prior run without touching the focused seed.
    const staleUsers = await service.auth.admin.listUsers({ page: 1, perPage: 100 });
    for (const user of staleUsers.data?.users ?? []) {
      if (!user.email?.startsWith("e2e-postreview-")) continue;
      const staleTech = { id: user.id, branch_id: null as string | null };
      const { data: profile } = await service
        .from("profiles")
        .select("branch_id")
        .eq("id", user.id)
        .maybeSingle();
      staleTech.branch_id = profile?.branch_id ?? null;
      if (staleTech.branch_id) {
        const { data: staleOrders } = await service
          .from("orders")
          .select("id")
          .eq("branch_id", staleTech.branch_id)
          .in("customer_name", [
            "Unassigned Reschedule Customer",
            "Reassigned Reschedule Customer",
          ]);
        await cleanupOrders(
          service,
          (staleOrders ?? []).map((order) => order.id)
        );
      }
      await service.from("profiles").delete().eq("id", user.id);
      await service.auth.admin.deleteUser(user.id);
    }
    admin = await signInAs(DEMO_EMAILS.admin);
    manager = await signInAs(DEMO_EMAILS.manager);
    ali = await signInAs(DEMO_EMAILS.ali);
    service = serviceClient();
    const { data: branch } = await admin.from("branches").select("id").eq("code", "SHA").single();
    branchId = branch?.id ?? "";
    const { data: penBranch } = await admin
      .from("branches")
      .select("id")
      .eq("code", "PEN")
      .single();
    penBranchId = penBranch?.id ?? "";
    const { data: profiles } = await admin
      .from("profiles")
      .select("id, display_name")
      .in("display_name", ["Ali", "Bala", "John", "Demo Manager"]);
    aliId = profiles?.find((profile) => profile.display_name === "Ali")?.id ?? "";
    balaId = profiles?.find((profile) => profile.display_name === "Bala")?.id ?? "";
    managerId = profiles?.find((profile) => profile.display_name === "Demo Manager")?.id ?? "";
    expect(branchId).toBeTruthy();
    expect(aliId).toBeTruthy();

    const temporary = await service.auth.admin.createUser({
      email: `e2e-postreview-${Date.now()}@sejukops.demo`,
      password: DEMO_PASSWORD,
      email_confirm: true,
    });
    expect(temporary.error).toBeNull();
    sameBranchReassigneeId = temporary.data.user!.id;
    temporaryUserIds.push(sameBranchReassigneeId);
    const { error: profileError } = await service.from("profiles").upsert({
      id: sameBranchReassigneeId,
      display_name: "E2E Same Branch Technician",
      role: "technician",
      branch_id: branchId,
      all_branches: false,
      active: true,
    });
    expect(profileError).toBeNull();
  });

  afterAll(async () => {
    // Restore the focused seed contact destination after exercising the admin
    // update path, then remove temporary orders and contacts.
    if (admin && aliId) {
      await admin.rpc("update_technician_contact", {
        p_technician_id: aliId,
        p_contact_phone: "+60120000011",
      });
    }
    if (service) {
      await cleanupOrders(service, orderIds);
      for (const userId of temporaryUserIds) {
        await service.from("profiles").delete().eq("id", userId);
        await service.auth.admin.deleteUser(userId);
      }
    }
  });

  it("formats order numbers beyond four digits without truncating", async () => {
    for (const [value, expected] of [
      [9999, "ORDER9999"],
      [10000, "ORDER10000"],
      [10001, "ORDER10001"],
      [123456, "ORDER123456"],
    ] as const) {
      const { data, error } = await service.rpc("format_order_number" as never, {
        p_value: value,
      } as never);
      expect(error).toBeNull();
      expect(data).toBe(expected);
    }
    const { data: order } = await service.from("orders").select("order_no").limit(1).single();
    expect(order?.order_no).toMatch(/^ORDER\d{4,}$/);
  });

  it("rejects punctuation-only customer phone values at the RPC boundary", async () => {
    const { data: serviceType } = await admin
      .from("service_types")
      .select("id")
      .eq("name", "Cleaning")
      .single();
    const { error } = await admin.rpc("create_order", {
      p_customer_name: "Invalid Phone Customer",
      p_customer_phone: "-------",
      p_service_address: "Test address",
      p_problem_description: "Validation test",
      p_service_type_id: serviceType?.id,
      p_quoted_price_sen: 12000,
      p_assigned_technician_id: null,
      p_admin_notes: null,
      p_branch_id: branchId,
      p_scheduled_at: null,
    });
    expect(error?.message).toMatch(/valid customer phone/i);
  });

  it("updates a technician contact through the admin-only RPC", async () => {
    const { error } = await admin.rpc("update_technician_contact", {
      p_technician_id: aliId,
      p_contact_phone: "+6012-345 6789",
    });
    expect(error).toBeNull();
    const { data } = await admin.rpc("list_technicians");
    type TechnicianContact = { id: string; contact_phone: string | null };
    expect(
      (data as TechnicianContact[] | null)?.find((tech) => tech.id === aliId)?.contact_phone
    ).toBe("+6012-345 6789");
    const { error: forbidden } = await ali.rpc("update_technician_contact", {
      p_technician_id: aliId,
      p_contact_phone: "+60120000011",
    });
    expect(forbidden?.message).toMatch(/role/i);
    const { data: managerDirectory } = await manager.rpc("list_technicians");
    expect(
      (managerDirectory as TechnicianContact[] | null)?.every(
        (tech) => tech.contact_phone === null
      )
    ).toBe(true);
    const { error: directRead } = await ali.from("technician_contacts").select("contact_phone");
    expect(directRead).not.toBeNull();
  });

  it("keeps a reviewed order in the manager queue until closure", async () => {
    const order = await createSyntheticOrder({
      admin,
      customerName: "Reviewed Queue Customer",
      technicianId: aliId,
      branchId,
    });
    orderIds.push(order.id);
    const { data: started } = await ali.rpc("start_order", {
      p_order_id: order.id,
      p_expected_version: order.version,
    });
    await ali.rpc("complete_order", {
      p_order_id: order.id,
      p_expected_version: started.version,
      p_work_done: "Completed for queue visibility test.",
      p_extra_charges_sen: 0,
      p_remarks: null,
    });
    const { data: done } = await admin
      .from("orders")
      .select("version")
      .eq("id", order.id)
      .single();
    const { error: reviewError } = await manager.rpc("review_order", {
      p_order_id: order.id,
      p_expected_version: done!.version,
      p_review_notes: "Reviewed; closure can resume later.",
    });
    expect(reviewError).toBeNull();

    const profile = { id: managerId, branchId: null, allBranches: true };
    const window = {
      startUtc: new Date(Date.now() - 86400000).toISOString(),
      endExclusiveUtc: new Date(Date.now() + 86400000).toISOString(),
    };
    // The queue is paged, oldest first, and other test files add rows of their own while they run,
    // so look through every page instead of assuming this order is on the first one.
    async function findInReviewQueue(orderId: string) {
      const limit = 100;
      for (let offset = 0; ; offset += limit) {
        const page = await queryReviewQueue(manager, profile, { ...window, limit, offset });
        const row = page.rows.find((candidate) => candidate.order.id === orderId);
        if (row || offset + limit >= page.total) return { row, summary: page.summary };
      }
    }

    const beforeClose = await findInReviewQueue(order.id);
    expect(beforeClose.row?.order.status).toBe("reviewed");
    expect(beforeClose.summary.awaitingClosure).toBeGreaterThanOrEqual(1);

    const { data: reviewedOrder } = await admin
      .from("orders")
      .select("version")
      .eq("id", order.id)
      .single();
    const { error: closeError } = await manager.rpc("close_order", {
      p_order_id: order.id,
      p_expected_version: reviewedOrder!.version,
    });
    expect(closeError).toBeNull();
    const afterClose = await findInReviewQueue(order.id);
    expect(afterClose.row).toBeUndefined();
  });

  it("counts unassigned reschedules and attributes assigned events at event time", async () => {
    const unassigned = await createSyntheticOrder({
      admin,
      customerName: "Unassigned Reschedule Customer",
      branchId,
    });
    orderIds.push(unassigned.id);
    const assigned = await createSyntheticOrder({
      admin,
      customerName: "Reassigned Reschedule Customer",
      technicianId: aliId,
      branchId,
    });
    orderIds.push(assigned.id);

    const tomorrow = new Date(Date.now() + 86400000).toISOString();
    const { error: unassignedError } = await admin.rpc("reschedule_order", {
      p_order_id: unassigned.id,
      p_expected_version: unassigned.version,
      p_scheduled_at: tomorrow,
      p_reason: "Customer requested a later unassigned slot.",
    });
    expect(unassignedError).toBeNull();
    const { data: rescheduledAssigned, error: assignedError } = await admin.rpc(
      "reschedule_order",
      {
        p_order_id: assigned.id,
        p_expected_version: assigned.version,
        p_scheduled_at: tomorrow,
        p_reason: "Customer requested a later assigned slot.",
      }
    );
    expect(assignedError).toBeNull();

    const { data: storedEvent } = await service
      .from("order_events")
      .select("metadata")
      .eq("order_id", assigned.id)
      .eq("event_type", "rescheduled")
      .single();
    expect(storedEvent?.metadata).toMatchObject({ technician_id: aliId });

    // JSON null is an intentional event-time Unassigned value. Even with an
    // earlier assignment event, it must not fall back to that technician.
    const { data: unassignedEvent } = await service
      .from("order_events")
      .select("metadata, created_at, event_seq")
      .eq("order_id", unassigned.id)
      .eq("event_type", "rescheduled")
      .single();
    expect(unassignedEvent?.metadata).toHaveProperty("technician_id", null);
    const { data: eventAttribution, error: eventAttributionError } = await service.rpc(
      "event_assigned_technician" as never,
      {
        p_metadata: unassignedEvent!.metadata,
        p_order_id: unassigned.id,
        p_event_created_at: unassignedEvent!.created_at,
        p_event_seq: unassignedEvent!.event_seq,
      } as never
    );
    expect(eventAttributionError).toBeNull();
    expect(eventAttribution).toBeNull();

    // Simulate the two recoverable legacy forms:
    //  * an assignment event whose metadata is gone but whose recipient
    //    notification preserves the assignment;
    //  * a metadata-less reschedule that must use the prior event-time tech.
    await service
      .from("order_events")
      .update({ metadata: {} })
      .eq("order_id", assigned.id)
      .eq("event_type", "assigned");
    await service.from("notifications").delete().eq("order_id", assigned.id);
    const { data: originalAssignedEvent } = await service
      .from("order_events")
      .select("created_at")
      .eq("order_id", assigned.id)
      .eq("event_type", "assigned")
      .single();
    const { error: notificationError } = await service.from("notifications").insert({
      order_id: assigned.id,
      type: "technician_assigned",
      recipient_user_id: aliId,
      message_text: "Legacy assignment notification",
      status: "unread",
      created_at: originalAssignedEvent!.created_at,
    });
    expect(notificationError).toBeNull();
    await service
      .from("order_events")
      .update({ metadata: { reason: "Legacy reschedule", scheduled_at: tomorrow } })
      .eq("order_id", assigned.id)
      .eq("event_type", "rescheduled");

    const { error: reassignError } = await admin.rpc("assign_order", {
      p_order_id: assigned.id,
      p_technician_id: sameBranchReassigneeId,
      p_expected_version: rescheduledAssigned.version,
    });
    expect(reassignError).toBeNull();

    const { error: repairError } = await service.rpc(
      "repair_legacy_order_attribution" as never
    );
    expect(repairError).toBeNull();

    const { data: repairedEvent } = await service
      .from("order_events")
      .select("metadata")
      .eq("order_id", assigned.id)
      .eq("event_type", "rescheduled")
      .single();
    expect(repairedEvent?.metadata).toMatchObject({ technician_id: aliId });

    // The focused seed has no Shah Alam reschedules, so branch scope isolates
    // these two events without mutating audit timestamps.
    const window = {
      p_start: new Date(Date.now() - 60_000).toISOString(),
      p_end: new Date(Date.now() + 60_000).toISOString(),
      p_branch_id: branchId,
    };
    const { data: summary, error: summaryError } = await manager.rpc(
      "metric_reschedule_summary",
      window
    );
    expect(summaryError).toBeNull();
    expect(summary?.[0]).toMatchObject({ total_events: 2, unassigned_events: 1 });

    const { data: leaderboard, error: leaderboardError } = await manager.rpc(
      "metric_technician_leaderboard",
      window
    );
    expect(leaderboardError).toBeNull();
    expect(
      leaderboard?.find((row: { technician_id: string }) => row.technician_id === aliId)
        ?.reschedule_events
    ).toBe(1);
    expect(
      leaderboard?.find(
        (row: { technician_id: string }) => row.technician_id === sameBranchReassigneeId
      )?.reschedule_events
    ).toBe(0);
  });

  it("does not guess legacy attribution when the latest prior assignment is unknown", async () => {
    const legacy = await createSyntheticOrder({
      admin,
      customerName: "Unresolved Legacy Reschedule Customer",
      technicianId: balaId,
      branchId: penBranchId,
    });
    orderIds.push(legacy.id);
    const tomorrow = new Date(Date.now() + 86400000).toISOString();
    const { data: rescheduled } = await admin.rpc("reschedule_order", {
      p_order_id: legacy.id,
      p_expected_version: legacy.version,
      p_scheduled_at: tomorrow,
      p_reason: "Pre-repair ambiguous history",
    });
    const { error: legacyReassignError } = await service.from("order_events").insert({
      order_id: legacy.id,
      event_type: "reassigned",
      from_status: "assigned",
      to_status: "assigned",
      actor_id: aliId,
      metadata: { technician_id: balaId },
    });
    expect(legacyReassignError).toBeNull();
    await service
      .from("order_events")
      .update({ metadata: {} })
      .eq("order_id", legacy.id)
      .in("event_type", ["assigned", "reassigned"]);
    await service
      .from("notifications")
      .delete()
      .eq("order_id", legacy.id)
      .eq("type", "technician_assigned");
    await service
      .from("order_events")
      .update({ metadata: { reason: "Legacy reschedule", scheduled_at: tomorrow } })
      .eq("order_id", legacy.id)
      .eq("event_type", "rescheduled");

    await service.rpc("repair_legacy_order_attribution" as never);
    expect(rescheduled.status).toBe("assigned");

    const { data: event } = await service
      .from("order_events")
      .select("metadata")
      .eq("order_id", legacy.id)
      .eq("event_type", "rescheduled")
      .single();
    expect(event?.metadata).toMatchObject({ attribution_unresolved: true });
    expect(event?.metadata).not.toHaveProperty("technician_id");

    const window = {
      p_start: new Date(Date.now() - 60_000).toISOString(),
      p_end: new Date(Date.now() + 60_000).toISOString(),
      p_branch_id: penBranchId,
    };
    const { data: summary } = await manager.rpc("metric_reschedule_summary", window);
    expect(summary?.[0]).toMatchObject({ total_events: 1, unassigned_events: 0 });
  });
});