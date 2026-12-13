import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  anonClient,
  cleanupOrders,
  createSyntheticOrder,
  DEMO_EMAILS,
  isIntegrationConfigured,
  serviceClient,
  signInAs,
} from "./helpers";

const enabled = isIntegrationConfigured();
const orderIds: string[] = [];

describe.skipIf(!enabled)("RLS and permission matrix (T03/T04/T17/T24)", () => {
  let admin: SupabaseClient;
  let manager: SupabaseClient;
  let ali: SupabaseClient;
  let john: SupabaseClient;
  let yusoff: SupabaseClient;
  let anon: SupabaseClient;
  let service: SupabaseClient;
  let aliId: string;
  let balaId: string;

  beforeAll(async () => {
    admin = await signInAs(DEMO_EMAILS.admin);
    manager = await signInAs(DEMO_EMAILS.manager);
    ali = await signInAs(DEMO_EMAILS.ali);
    john = await signInAs(DEMO_EMAILS.john);
    yusoff = await signInAs(DEMO_EMAILS.yusoff);
    anon = anonClient();
    service = serviceClient();
    const { data: profiles } = await admin
      .from("profiles")
      .select("id, display_name")
      .in("display_name", ["Ali", "Bala"]);
    aliId = profiles?.find((p) => p.display_name === "Ali")?.id ?? "";
    balaId = profiles?.find((p) => p.display_name === "Bala")?.id ?? "";
  });

  afterAll(async () => {
    if (service) await cleanupOrders(service, orderIds);
  });

  it("denies anonymous reads and writes", async () => {
    const { data: orders, error: readError } = await anon.from("orders").select("id");
    // Anonymous access is denied at the privilege layer (or returns no rows
    // where privileges exist); either is a safe outcome.
    expect(readError !== null || (orders?.length ?? 0) === 0).toBe(true);

    const { error: insertError } = await anon.from("orders").insert({
      branch_id: "00000000-0000-4000-8000-000000000000",
      customer_name: "hacker",
      customer_phone: "+60120000000",
      service_address: "x",
      problem_description: "x",
      service_type_id: "00000000-0000-4000-8000-000000000000",
      quoted_price_sen: 0,
      created_by: "00000000-0000-4000-8000-000000000000",
    });
    expect(insertError).not.toBeNull();

    const { error: rpcError } = await anon.rpc("create_order", {
      p_customer_name: "hacker",
      p_customer_phone: "+60120000000",
      p_service_address: "x",
      p_problem_description: "x",
      p_service_type_id: "00000000-0000-4000-8000-000000000000",
      p_quoted_price_sen: 0,
      p_assigned_technician_id: null,
      p_admin_notes: null,
      p_branch_id: null,
      p_scheduled_at: null,
    });
    expect(rpcError).not.toBeNull();
  });

  it("prevents technicians from reading another technician's order by direct query", async () => {
    const order = await createSyntheticOrder({
      admin,
      customerName: "Private Customer",
      technicianId: aliId,
    });
    orderIds.push(order.id);

    const { data: aliData } = await ali.from("orders").select("id").eq("id", order.id);
    expect(aliData).toHaveLength(1);

    const { data: johnData } = await john.from("orders").select("id").eq("id", order.id);
    expect(johnData).toHaveLength(0);

    const { data: yusoffData } = await yusoff.from("orders").select("id").eq("id", order.id);
    expect(yusoffData).toHaveLength(0);

    const { data: johnCompletion } = await john
      .from("service_completions")
      .select("id")
      .eq("order_id", order.id);
    expect(johnCompletion).toHaveLength(0);
  });

  it("prevents wrong-role and wrong-owner mutations", async () => {
    const order = await createSyntheticOrder({
      admin,
      customerName: "Role Customer",
      technicianId: aliId,
    });
    orderIds.push(order.id);

    // Manager cannot create orders.
    const { data: serviceType } = await admin.from("service_types").select("id").limit(1).single();
    const { error: managerCreate } = await manager.rpc("create_order", {
      p_customer_name: "x",
      p_customer_phone: "+60120000000",
      p_service_address: "x",
      p_problem_description: "x",
      p_service_type_id: serviceType!.id,
      p_quoted_price_sen: 0,
      p_assigned_technician_id: null,
      p_admin_notes: null,
      p_branch_id: null,
      p_scheduled_at: null,
    });
    expect(managerCreate?.message).toMatch(/role/i);

    // Admin cannot start.
    const { error: adminStart } = await admin.rpc("start_order", {
      p_order_id: order.id,
      p_expected_version: order.version,
    });
    expect(adminStart?.message).toMatch(/role/i);

    // John cannot start Ali's job.
    const { error: johnStart } = await john.rpc("start_order", {
      p_order_id: order.id,
      p_expected_version: order.version,
    });
    expect(johnStart).not.toBeNull();

    // Ali cannot review.
    const { error: aliReview } = await ali.rpc("review_order", {
      p_order_id: order.id,
      p_expected_version: order.version,
      p_review_notes: null,
    });
    expect(aliReview?.message).toMatch(/role/i);
  });

  it("blocks cross-branch assignment and manager visibility", async () => {
    // Admin in SHA cannot assign Penang technician Bala to a Shah Alam job.
    const order = await createSyntheticOrder({
      admin,
      customerName: "Cross Branch",
      technicianId: aliId,
    });
    orderIds.push(order.id);
    const { error } = await admin.rpc("assign_order", {
      p_order_id: order.id,
      p_technician_id: balaId,
      p_expected_version: order.version,
    });
    expect(error?.message).toMatch(/branch/i);

    // Manager (all-branch in this demo) sees it; branch-scoped manager would not.
    const { data: managerSees } = await manager.from("orders").select("id").eq("id", order.id);
    expect(managerSees).toHaveLength(1);
  });

  it("prevents profile role/scope self-escalation", async () => {
    const { data: before } = await ali.from("profiles").select("role, branch_id").eq("id", aliId).single();
    expect(before?.role).toBe("technician");

    await ali.from("profiles").update({ role: "manager", all_branches: true }).eq("id", aliId);

    const { data: after } = await ali.from("profiles").select("role, all_branches, branch_id").eq("id", aliId).single();
    expect(after?.role).toBe("technician");
    expect(after?.all_branches).toBe(false);
  });

  it("blocks direct table mutation of workflow records", async () => {
    const order = await createSyntheticOrder({
      admin,
      customerName: "Direct Mutation",
      technicianId: aliId,
    });
    orderIds.push(order.id);

    const { error: statusUpdate } = await ali
      .from("orders")
      .update({ status: "job_done" })
      .eq("id", order.id);
    expect(statusUpdate).not.toBeNull();

    const { error: completionInsert } = await ali.from("service_completions").insert({
      order_id: order.id,
      technician_id: aliId,
      work_done: "fake",
      extra_charges_sen: 0,
      final_amount_sen: 999999,
      completed_at: new Date().toISOString(),
    });
    expect(completionInsert).not.toBeNull();
  });

  it("blocks metrics and AI RPCs for technicians", async () => {
    const now = new Date();
    const start = new Date(now.getTime() - 86400000).toISOString();
    const end = new Date(now.getTime() + 86400000).toISOString();
    const { error: metricError } = await ali.rpc("metric_completed_jobs", {
      p_start: start,
      p_end: end,
      p_branch_id: null,
    });
    expect(metricError?.message).toMatch(/role|restricted/i);

    const { error: aiError } = await ali.rpc("ai_completed_jobs", {
      p_start: start,
      p_end: end,
      p_technician_id: null,
      p_branch_id: null,
      p_limit: 20,
    });
    expect(aiError?.message).toMatch(/role/i);

    const { error: adminAiError } = await admin.rpc("ai_completed_jobs", {
      p_start: start,
      p_end: end,
      p_technician_id: null,
      p_branch_id: null,
      p_limit: 20,
    });
    expect(adminAiError?.message).toMatch(/role/i);
  });

  it("rejects invalid state transitions and stale versions", async () => {
    const order = await createSyntheticOrder({
      admin,
      customerName: "Transition Customer",
      technicianId: aliId,
    });
    orderIds.push(order.id);

    // Cannot complete from Assigned (must start first).
    const { error: skip } = await ali.rpc("complete_order", {
      p_order_id: order.id,
      p_expected_version: order.version,
      p_work_done: "skip",
      p_extra_charges_sen: 0,
      p_remarks: null,
    });
    expect(skip?.message).toMatch(/In Progress/);

    // Stale version after a successful start must conflict.
    const { data: started } = await ali.rpc("start_order", {
      p_order_id: order.id,
      p_expected_version: order.version,
    });
    const { error: stale } = await ali.rpc("complete_order", {
      p_order_id: order.id,
      p_expected_version: order.version,
      p_work_done: "stale",
      p_extra_charges_sen: 0,
      p_remarks: null,
    });
    expect(stale?.message).toMatch(/changed|refresh/i);
    expect(started.status).toBe("in_progress");
  });

  it("enforces attachment count and private storage policies", async () => {
    const order = await createSyntheticOrder({
      admin,
      customerName: "Storage Customer",
      technicianId: aliId,
    });
    orderIds.push(order.id);
    const { data: started } = await ali.rpc("start_order", {
      p_order_id: order.id,
      p_expected_version: order.version,
    });

    const { data: attachmentRows } = await ali
      .from("job_attachments")
      .select("id")
      .eq("order_id", order.id);
    expect(attachmentRows).toHaveLength(0);

    // John cannot upload into Ali's folder.
    const otherPath = `orders/${order.id}/forbidden.png`;
    const blob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
    const { error: johnUpload } = await john.storage
      .from("job-evidence")
      .upload(otherPath, blob, { contentType: "image/png", upsert: false });
    expect(johnUpload).not.toBeNull();

    // Registering metadata for another tech's order also fails.
    const { error: registerError } = await john.rpc("register_attachment", {
      p_order_id: order.id,
      p_object_path: otherPath,
      p_file_name: "x.png",
      p_mime_type: "image/png",
      p_size_bytes: 4,
      p_purpose: "evidence",
    });
    expect(registerError).not.toBeNull();
    expect(started.status).toBe("in_progress");
  });

  it("isolates manager notifications by recipient", async () => {
    const { data: managerNotifs } = await manager
      .from("notifications")
      .select("id")
      .eq("type", "manager_job_done");
    const { data: aliNotifs } = await ali
      .from("notifications")
      .select("id")
      .eq("type", "manager_job_done");
    expect((managerNotifs?.length ?? 0)).toBeGreaterThan(0);
    expect(aliNotifs).toHaveLength(0);
  });
});
