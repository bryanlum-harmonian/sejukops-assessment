import { describe, expect, it } from "vitest";
import {
  assertTransitionAllowed,
  canAdminReassign,
  isCompletionStatus,
} from "@/lib/domain/state-machine";
import { DomainError } from "@/lib/domain/types";

describe("workflow state machine (T03/T05)", () => {
  it("allows only canonical forward transitions", () => {
    expect(
      assertTransitionAllowed({
        action: "assign",
        from: "new",
        actorRole: "admin",
        isAssignedTechnician: false,
      }).to
    ).toBe("assigned");
    expect(
      assertTransitionAllowed({
        action: "start",
        from: "assigned",
        actorRole: "technician",
        isAssignedTechnician: true,
      }).to
    ).toBe("in_progress");
    expect(
      assertTransitionAllowed({
        action: "complete",
        from: "in_progress",
        actorRole: "technician",
        isAssignedTechnician: true,
      }).to
    ).toBe("job_done");
    expect(
      assertTransitionAllowed({
        action: "review",
        from: "job_done",
        actorRole: "manager",
        isAssignedTechnician: false,
      }).to
    ).toBe("reviewed");
    expect(
      assertTransitionAllowed({
        action: "close",
        from: "reviewed",
        actorRole: "manager",
        isAssignedTechnician: false,
      }).to
    ).toBe("closed");
  });

  it("rejects skipping, reversing and wrong-role transitions", () => {
    const cases: Array<Parameters<typeof assertTransitionAllowed>[0]> = [
      { action: "start", from: "new", actorRole: "technician", isAssignedTechnician: true },
      { action: "complete", from: "assigned", actorRole: "technician", isAssignedTechnician: true },
      { action: "review", from: "in_progress", actorRole: "manager", isAssignedTechnician: false },
      { action: "close", from: "job_done", actorRole: "manager", isAssignedTechnician: false },
      { action: "assign", from: "in_progress", actorRole: "admin", isAssignedTechnician: false },
      { action: "complete", from: "job_done", actorRole: "technician", isAssignedTechnician: true },
      { action: "review", from: "job_done", actorRole: "admin", isAssignedTechnician: false },
    ];
    for (const input of cases) {
      expect(() => assertTransitionAllowed(input)).toThrow(DomainError);
    }
  });

  it("denies non-assigned technicians", () => {
    expect(() =>
      assertTransitionAllowed({
        action: "complete",
        from: "in_progress",
        actorRole: "technician",
        isAssignedTechnician: false,
      })
    ).toThrow(/assigned technician/);
  });

  it("allows reassignment only before start", () => {
    expect(canAdminReassign("new")).toBe(true);
    expect(canAdminReassign("assigned")).toBe(true);
    expect(canAdminReassign("in_progress")).toBe(false);
    expect(canAdminReassign("job_done")).toBe(false);
  });

  it("counts reviewed/closed as completion statuses", () => {
    expect(isCompletionStatus("job_done")).toBe(true);
    expect(isCompletionStatus("reviewed")).toBe(true);
    expect(isCompletionStatus("closed")).toBe(true);
    expect(isCompletionStatus("in_progress")).toBe(false);
  });
});
