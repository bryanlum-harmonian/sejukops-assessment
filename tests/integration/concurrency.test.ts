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

/**
 * T09: a double click, a retry or two open tabs must not apply one transition twice.
 *
 * Each case sends two identical requests at the same instant (`Promise.all`, two separate HTTP
 * requests, so two database transactions) and repeats on fresh orders. Whatever the interleaving, the
 * order row lock plus the version check must leave exactly one winner, one CONFLICT, and one copy of
 * every row the transition writes. A sequential "complete twice" test cannot show that.
 */

const enabled = isIntegrationConfigured();
const orderIds: string[] = [];
const ROUNDS = 4;

interface RpcOutcome {
  data: unknown;
  error: { message: string; details?: string | null } | null;
}

/** Split simultaneous calls into the request that won and the ones the database refused. */
function settle(results: RpcOutcome[]) {
  return {
    wins: results.filter((result) => result.error === null),
    refusals: results.filter((result) => result.error !== null),
  };
}

function expectOneLostRace(refusals: RpcOutcome[], label: string) {
  expect(refusals, `${label}: the other request is refused`).toHaveLength(1);
  expect(refusals[0].error?.details, `${label}: refusal code`).toBe("CONFLICT");
  expect(refusals[0].error?.message, `${label}: refusal message`).toMatch(
    /changed in another session/i
  );
}

function countOf(rows: Array<Record<string, unknown>> | null, key: string, value: string) {
  return (rows ?? []).filter((row) => row[key] === value).length;
}

describe.skipIf(!enabled)("simultaneous requests cannot double-apply a transition (T09)", () => {
  let admin: SupabaseClient;
  let manager: SupabaseClient;
  let ali: SupabaseClient;
  let service: SupabaseClient;
  let aliId: string;
  let managerId: string;

  beforeAll(async () => {
    admin = await signInAs(DEMO_EMAILS.admin);
    manager = await signInAs(DEMO_EMAILS.manager);
    ali = await signInAs(DEMO_EMAILS.ali);
    service = serviceClient();
    const { data: profiles } = await admin
      .from("profiles")
      .select("id, display_name")
      .in("display_name", ["Ali", "Demo Manager"]);
    aliId = profiles!.find((profile) => profile.display_name === "Ali")!.id;
    managerId = profiles!.find((profile) => profile.display_name === "Demo Manager")!.id;
    expect(aliId).toBeTruthy();
    expect(managerId).toBeTruthy();
  });

  afterAll(async () => {
    if (service) await cleanupOrders(service, orderIds);
  });

  async function assignedOrder(customerName: string, quotedSen = 12000) {
    const order = await createSyntheticOrder({
      admin,
      customerName,
      quotedSen,
      technicianId: aliId,
    });
    orderIds.push(order.id);
    return order;
  }

  async function inProgressOrder(customerName: string, quotedSen = 12000) {
    const order = await assignedOrder(customerName, quotedSen);
    const { data: started, error } = await ali.rpc("start_order", {
      p_order_id: order.id,
      p_expected_version: order.version,
    });
    expect(error).toBeNull();
    return { order, started };
  }

  async function currentOrder(orderId: string) {
    const { data } = await service
      .from("orders")
      .select("status, version, branch_id")
      .eq("id", orderId)
      .single();
    return data!;
  }

  async function eventRows(orderId: string) {
    const { data } = await service.from("order_events").select("event_type").eq("order_id", orderId);
    return data;
  }

  it("lets exactly one of two simultaneous completions win and writes every row once", async () => {
    for (let round = 1; round <= ROUNDS; round += 1) {
      const label = `completion round ${round}`;
      const { order, started } = await inProgressOrder(`Race Completion ${round}`);

      const results = await Promise.all(
        ["first", "second"].map((request) =>
          ali.rpc("complete_order", {
            p_order_id: order.id,
            p_expected_version: started.version,
            p_work_done: `Completed by the ${request} request`,
            p_extra_charges_sen: 0,
            p_remarks: null,
          })
        )
      );
      const { wins, refusals } = settle(results);
      expect(wins, `${label}: exactly one request completes the job`).toHaveLength(1);
      expectOneLostRace(refusals, label);
      const winner = wins[0].data as { work_done: string; final_amount_sen: number };

      const [completions, notifications, flags, events, now] = await Promise.all([
        service.from("service_completions").select("work_done, final_amount_sen").eq("order_id", order.id),
        service.from("notifications").select("type, recipient_user_id").eq("order_id", order.id),
        service.from("review_flags").select("rule_code").eq("order_id", order.id),
        eventRows(order.id),
        currentOrder(order.id),
      ]);

      // One completion, and it is the winner's: the refused request overwrote nothing.
      expect(completions.data, `${label}: one completion row`).toHaveLength(1);
      expect(completions.data![0].work_done).toBe(winner.work_done);
      expect(completions.data![0].final_amount_sen).toBe(12000);
      // One customer draft; one alert for the demo manager and never two for anyone (another test file
      // can have a temporary manager alive, so the total number of managers is not asserted).
      expect(countOf(notifications.data, "type", "customer_job_done"), label).toBe(1);
      const managerAlerts = (notifications.data ?? []).filter(
        (notification) => notification.type === "manager_job_done"
      );
      expect(
        managerAlerts.filter((alert) => alert.recipient_user_id === managerId),
        `${label}: the manager's alert`
      ).toHaveLength(1);
      expect(new Set(managerAlerts.map((alert) => alert.recipient_user_id)).size, label).toBe(
        managerAlerts.length
      );
      // One audit event, one flag (no photo was attached), and exactly one version bump.
      expect(countOf(events, "event_type", "job_done"), `${label}: audit events`).toBe(1);
      expect(flags.data?.map((flag) => flag.rule_code), `${label}: flags`).toEqual(["NO_PHOTO"]);
      expect(now.status).toBe("job_done");
      expect(now.version).toBe(started.version + 1);
    }
  });

  it("records exactly one payment when a payment submission is sent twice at once", async () => {
    for (let round = 1; round <= ROUNDS; round += 1) {
      const label = `payment round ${round}`;
      const { order, started } = await inProgressOrder(`Race Payment ${round}`, 20000);

      const results = await Promise.all(
        [1, 2].map(() =>
          ali.rpc("complete_order_with_payment", {
            p_order_id: order.id,
            p_expected_version: started.version,
            p_work_done: "Completed with a payment",
            p_extra_charges_sen: 0,
            p_remarks: null,
            p_payment_amount_sen: 20000,
            p_payment_method: "cash",
            p_receipt_attachment_id: null,
          })
        )
      );
      const { wins, refusals } = settle(results);
      expect(wins, `${label}: exactly one submission wins`).toHaveLength(1);
      expectOneLostRace(refusals, label);

      const [payments, completions, events] = await Promise.all([
        service.from("payments").select("amount_sen").eq("order_id", order.id),
        service.from("service_completions").select("id").eq("order_id", order.id),
        eventRows(order.id),
      ]);
      expect(payments.data, `${label}: one payment`).toEqual([{ amount_sen: 20000 }]);
      expect(completions.data, `${label}: one completion`).toHaveLength(1);
      expect(countOf(events, "event_type", "payment_recorded"), label).toBe(1);
      expect(countOf(events, "event_type", "job_done"), label).toBe(1);
    }
  });

  it("lets exactly one of two simultaneous start requests start the job", async () => {
    for (let round = 1; round <= ROUNDS; round += 1) {
      const label = `start round ${round}`;
      const order = await assignedOrder(`Race Start ${round}`);

      const results = await Promise.all(
        [1, 2].map(() =>
          ali.rpc("start_order", { p_order_id: order.id, p_expected_version: order.version })
        )
      );
      const { wins, refusals } = settle(results);
      expect(wins, `${label}: exactly one request starts the job`).toHaveLength(1);
      expectOneLostRace(refusals, label);

      const [events, now] = await Promise.all([eventRows(order.id), currentOrder(order.id)]);
      expect(countOf(events, "event_type", "started"), label).toBe(1);
      expect(now.status).toBe("in_progress");
      expect(now.version).toBe(order.version + 1);
    }
  });

  it("lets exactly one of two simultaneous reviews win, then exactly one close", async () => {
    for (let round = 1; round <= ROUNDS; round += 1) {
      const label = `review round ${round}`;
      const { order, started } = await inProgressOrder(`Race Review ${round}`);
      const { error: completeError } = await ali.rpc("complete_order", {
        p_order_id: order.id,
        p_expected_version: started.version,
        p_work_done: "Ready for review",
        p_extra_charges_sen: 0,
        p_remarks: null,
      });
      expect(completeError).toBeNull();
      const jobDone = await currentOrder(order.id);

      const reviewResults = await Promise.all(
        [1, 2].map(() =>
          manager.rpc("review_order", {
            p_order_id: order.id,
            p_expected_version: jobDone.version,
            p_review_notes: "Looks fine",
          })
        )
      );
      const reviewed = settle(reviewResults);
      expect(reviewed.wins, `${label}: exactly one review wins`).toHaveLength(1);
      expectOneLostRace(reviewed.refusals, label);

      const reviewedOrder = await currentOrder(order.id);
      expect(reviewedOrder.status).toBe("reviewed");
      expect(reviewedOrder.version).toBe(jobDone.version + 1);

      const closeResults = await Promise.all(
        [1, 2].map(() =>
          manager.rpc("close_order", {
            p_order_id: order.id,
            p_expected_version: reviewedOrder.version,
          })
        )
      );
      const closed = settle(closeResults);
      expect(closed.wins, `${label}: exactly one close wins`).toHaveLength(1);
      expectOneLostRace(closed.refusals, `${label} (close)`);

      const [reviews, events, final] = await Promise.all([
        service.from("reviews").select("id, closed_at").eq("order_id", order.id),
        eventRows(order.id),
        currentOrder(order.id),
      ]);
      expect(reviews.data, `${label}: one review record`).toHaveLength(1);
      expect(reviews.data![0].closed_at).not.toBeNull();
      expect(countOf(events, "event_type", "reviewed"), label).toBe(1);
      expect(countOf(events, "event_type", "closed"), label).toBe(1);
      expect(final.status).toBe("closed");
      expect(final.version).toBe(reviewedOrder.version + 1);
    }
  });
});
