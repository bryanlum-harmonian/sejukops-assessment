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
import { queryOrders, queryReviewQueue } from "@/lib/data/orders";

const enabled = isIntegrationConfigured();
const orderIds: string[] = [];

describe.skipIf(!enabled)("admin/manager list filters", () => {
  let admin: SupabaseClient;
  let manager: SupabaseClient;
  let service: SupabaseClient;
  let orderId: string;
  let branchId: string;
  let aliId: string;
  let managerId: string;

  beforeAll(async () => {
    admin = await signInAs(DEMO_EMAILS.admin);
    manager = await signInAs(DEMO_EMAILS.manager);
    service = serviceClient();
    const { data: branch } = await admin.from("branches").select("id").eq("code", "SHA").single();
    branchId = branch?.id ?? "";
    expect(branchId).toBeTruthy();
    const { data: profiles } = await admin
      .from("profiles")
      .select("id, display_name")
      .in("display_name", ["Ali", "Demo Manager"]);
    aliId = profiles?.find((profile) => profile.display_name === "Ali")?.id ?? "";
    managerId = profiles?.find((profile) => profile.display_name === "Demo Manager")?.id ?? "";
    expect(aliId).toBeTruthy();
    expect(managerId).toBeTruthy();
    const order = await createSyntheticOrder({
      admin,
      customerName: "Date Filter Customer",
      branchId,
    });
    orderId = order.id;
    orderIds.push(order.id);
  });

  afterAll(async () => {
    if (service) await cleanupOrders(service, orderIds);
  });

  it("filters admin order search by created_at with half-open bounds", async () => {
    const { data: order, error: orderError } = await admin
      .from("orders")
      .select("created_at")
      .eq("id", orderId)
      .single();
    expect(orderError).toBeNull();
    const createdAt = order?.created_at ?? "";
    const after = new Date(new Date(createdAt).getTime() + 1).toISOString();

    const { data, error } = await admin.rpc("search_orders", {
      p_status: null,
      p_branch_id: null,
      p_search: "Date Filter Customer",
      p_limit: 25,
      p_offset: 0,
      p_start: createdAt,
      p_end: after,
    });
    expect(error).toBeNull();
    expect(data?.some((row: { id: string }) => row.id === orderId)).toBe(true);

    const { data: atExclusiveEnd } = await admin.rpc("search_orders", {
      p_status: null,
      p_branch_id: null,
      p_search: "Date Filter Customer",
      p_limit: 25,
      p_offset: 0,
      p_start: after,
      p_end: new Date(new Date(after).getTime() + 1).toISOString(),
    });
    expect(atExclusiveEnd?.some((row: { id: string }) => row.id === orderId)).toBe(false);

    const { data: outside } = await admin.rpc("search_orders", {
      p_status: null,
      p_branch_id: null,
      p_search: "Date Filter Customer",
      p_limit: 25,
      p_offset: 0,
      p_start: "2020-01-01T00:00:00.000Z",
      p_end: "2020-01-02T00:00:00.000Z",
    });
    expect(outside?.some((row: { id: string }) => row.id === orderId)).toBe(false);
  });

  it("rejects partial, reversed, and overlong date bounds", async () => {
    const { error: partial } = await admin.rpc("search_orders", {
      p_status: null,
      p_branch_id: null,
      p_search: null,
      p_limit: 25,
      p_offset: 0,
      p_start: "2026-12-01T00:00:00.000Z",
      p_end: null,
    });
    expect(partial?.message).toMatch(/Both start and end/i);

    const { error: reversed } = await admin.rpc("search_orders", {
      p_status: null,
      p_branch_id: null,
      p_search: null,
      p_limit: 25,
      p_offset: 0,
      p_start: "2026-12-02T00:00:00.000Z",
      p_end: "2026-12-01T00:00:00.000Z",
    });
    expect(reversed?.message).toMatch(/between 1 and 90 days/i);

    const { error: overlong } = await admin.rpc("search_orders", {
      p_status: null,
      p_branch_id: null,
      p_search: null,
      p_limit: 25,
      p_offset: 0,
      p_start: "2026-01-01T00:00:00.000Z",
      p_end: "2026-06-01T00:00:00.000Z",
    });
    expect(overlong?.message).toMatch(/between 1 and 90 days/i);
  });

  it("blocks non-admin search and out-of-scope branch filters", async () => {
    const ali = await signInAs(DEMO_EMAILS.ali);
    const { error: roleError } = await ali.rpc("search_orders", {
      p_status: null,
      p_branch_id: null,
      p_search: null,
      p_limit: 25,
      p_offset: 0,
      p_start: null,
      p_end: null,
    });
    expect(roleError?.message).toMatch(/role/i);

    const { data: kulBranch } = await admin
      .from("branches")
      .select("id")
      .eq("code", "KUL")
      .single();
    const { error: branchError } = await manager.rpc("search_orders", {
      p_status: null,
      p_branch_id: kulBranch?.id,
      p_search: null,
      p_limit: 25,
      p_offset: 0,
      p_start: null,
      p_end: null,
    });
    // Manager is not an admin at all, so the role check fires first.
    expect(branchError?.message).toMatch(/role/i);
  });

  it("recovers the authoritative total for an out-of-range page", async () => {
    const first = await queryOrders(admin, {
      status: null,
      branchId,
      search: "Date Filter Customer",
      startUtc: null,
      endExclusiveUtc: null,
      limit: 25,
      offset: 0,
    });
    expect(first.rows.length).toBeGreaterThan(0);
    expect(first.total).toBeGreaterThan(0);

    const emptyPage = await queryOrders(admin, {
      status: null,
      branchId,
      search: "Date Filter Customer",
      startUtc: null,
      endExclusiveUtc: null,
      limit: 25,
      offset: Math.max(first.total, 1) * 25,
    });
    expect(emptyPage.rows).toHaveLength(0);
    expect(emptyPage.total).toBe(first.total);
  });

  it("orders and paginates the real review queue with an exact scoped count", async () => {
    const ali = await signInAs(DEMO_EMAILS.ali);
    const created: Array<{ id: string; completedAt: string }> = [];
    for (let index = 0; index < 26; index += 1) {
      const assigned = await createSyntheticOrder({
        admin,
        customerName: `Review Page ${String(index).padStart(2, "0")}`,
        technicianId: aliId,
        branchId,
      });
      orderIds.push(assigned.id);
      const { data: started, error: startError } = await ali.rpc("start_order", {
        p_order_id: assigned.id,
        p_expected_version: assigned.version,
      });
      expect(startError).toBeNull();
      const { error: completeError } = await ali.rpc("complete_order", {
        p_order_id: assigned.id,
        p_expected_version: started.version,
        p_work_done: `Pagination fixture ${index}`,
        p_extra_charges_sen: index,
        p_remarks: null,
      });
      expect(completeError).toBeNull();
      // Isolate this fixture from other integration files that may run concurrently.
      // A dedicated historical window makes count/data parity deterministic.
      const completedAt = new Date(Date.UTC(2020, 0, 1, 0, index)).toISOString();
      const { error: timestampError } = await service
        .from("service_completions")
        .update({ completed_at: completedAt })
        .eq("order_id", assigned.id);
      expect(timestampError).toBeNull();
      created.push({ id: assigned.id, completedAt });
    }

    const profile = {
      id: managerId,
      branchId: null,
      allBranches: true,
    };
    const fixtureWindow = {
      startUtc: "2020-01-01T00:00:00.000Z",
      endExclusiveUtc: "2020-01-01T01:00:00.000Z",
    };
    const firstPage = await queryReviewQueue(manager, profile, {
      ...fixtureWindow,
      limit: 25,
      offset: 0,
    });
    const secondPage = await queryReviewQueue(manager, profile, {
      ...fixtureWindow,
      limit: 25,
      offset: 25,
    });

    expect(firstPage.total).toBe(26);
    expect(firstPage.rows).toHaveLength(25);
    expect(secondPage.rows).toHaveLength(1);
    const ordered = [...firstPage.rows, ...secondPage.rows].filter((row) =>
      row.order.customer_name.startsWith("Review Page ")
    );
    expect(ordered).toHaveLength(created.length);
    expect(ordered.map((row) => row.order.id)).toEqual(created.map((row) => row.id));
    expect(ordered.map((row) => Date.parse(row.completedAt))).toEqual(
      created.map((row) => Date.parse(row.completedAt))
    );
    expect(ordered[0].finalAmountSen).toBe(12000);
    expect(ordered[25].finalAmountSen).toBe(12025);

    const branchScoped = await queryReviewQueue(manager, profile, {
      ...fixtureWindow,
      branchId,
      limit: 25,
      offset: 0,
    });
    expect(branchScoped.total).toBe(26);
    expect(branchScoped.rows).toHaveLength(25);

    const outOfRange = await queryReviewQueue(manager, profile, {
      ...fixtureWindow,
      branchId,
      limit: 25,
      offset: 50,
    });
    expect(outOfRange.rows).toHaveLength(0);
    expect(outOfRange.total).toBe(26);
  }, 120_000);

  it("returns the one-to-one completion with the correct amount and timestamp", async () => {
    const assigned = await createSyntheticOrder({
      admin,
      customerName: "Review Filter Customer",
      technicianId: aliId,
      branchId,
    });
    orderIds.push(assigned.id);
    const ali = await signInAs(DEMO_EMAILS.ali);
    const { data: started, error: startError } = await ali.rpc("start_order", {
      p_order_id: assigned.id,
      p_expected_version: assigned.version,
    });
    expect(startError).toBeNull();
    const { error: completeError } = await ali.rpc("complete_order", {
      p_order_id: assigned.id,
      p_expected_version: started.version,
      p_work_done: "Completed for review filter test.",
      p_extra_charges_sen: 0,
      p_remarks: null,
    });
    expect(completeError).toBeNull();

    const { data: completion, error: completionError } = await service
      .from("service_completions")
      .select("completed_at, final_amount_sen")
      .eq("order_id", assigned.id)
      .single();
    expect(completionError).toBeNull();
    const completedAt = completion?.completed_at ?? "";
    const after = new Date(new Date(completedAt).getTime() + 1).toISOString();

    const { data, error } = await manager
      .from("orders")
      .select(
        "id, service_completions!inner(completed_at, final_amount_sen), service_types!inner(name)"
      )
      .eq("status", "job_done")
      .eq("branch_id", branchId)
      .gte("service_completions.completed_at", completedAt)
      .lt("service_completions.completed_at", after);
    expect(error).toBeNull();
    const row = data?.find((candidate) => candidate.id === assigned.id);
    expect(row).toBeTruthy();
    // The unique order_id relationship is one-to-one in PostgREST.
    expect(Array.isArray(row?.service_completions)).toBe(false);
    const embedded = row?.service_completions as unknown as {
      completed_at: string;
      final_amount_sen: number;
    };
    expect(embedded.completed_at).toBe(completedAt);
    expect(embedded.final_amount_sen).toBe(12000);

    const { data: outside } = await manager
      .from("orders")
      .select("id, service_completions!inner(completed_at)")
      .eq("id", assigned.id)
      .gte("service_completions.completed_at", after)
      .lt(
        "service_completions.completed_at",
        new Date(new Date(after).getTime() + 1).toISOString()
      );
    expect(outside).toHaveLength(0);
  });
});
