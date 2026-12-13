import { DomainError, type OrderStatus, type UserRole } from "./types";

export type { OrderStatus } from "./types";

/**
 * Canonical workflow state machine (R06).
 *
 * Only the transitions below are legal. The database enforces the same rules
 * in transaction RPCs; this module keeps UI labels and unit tests aligned.
 * Reschedule is intentionally NOT a status — it is an event + scheduled_at.
 */

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  new: "New",
  assigned: "Assigned",
  in_progress: "In Progress",
  job_done: "Job Done",
  reviewed: "Reviewed",
  closed: "Closed",
};

export type TransitionAction =
  | "assign"
  | "reassign"
  | "start"
  | "complete"
  | "review"
  | "close";

interface TransitionRule {
  action: TransitionAction;
  from: OrderStatus;
  to: OrderStatus;
  role: UserRole;
}

export const TRANSITION_RULES: readonly TransitionRule[] = [
  { action: "assign", from: "new", to: "assigned", role: "admin" },
  { action: "reassign", from: "assigned", to: "assigned", role: "admin" },
  { action: "start", from: "assigned", to: "in_progress", role: "technician" },
  { action: "complete", from: "in_progress", to: "job_done", role: "technician" },
  { action: "review", from: "job_done", to: "reviewed", role: "manager" },
  { action: "close", from: "reviewed", to: "closed", role: "manager" },
] as const;

export function findTransition(action: TransitionAction, from: OrderStatus): TransitionRule | null {
  return TRANSITION_RULES.find((rule) => rule.action === action && rule.from === from) ?? null;
}

export function assertTransitionAllowed(params: {
  action: TransitionAction;
  from: OrderStatus;
  actorRole: UserRole;
  isAssignedTechnician: boolean;
}): TransitionRule {
  const rule = findTransition(params.action, params.from);
  if (!rule) {
    throw new DomainError(
      "CONFLICT",
      `Cannot ${params.action} an order in status ${ORDER_STATUS_LABELS[params.from]}.`
    );
  }
  if (rule.role !== params.actorRole) {
    throw new DomainError("FORBIDDEN", `Only ${rule.role} can ${params.action} an order.`);
  }
  if (rule.role === "technician" && !params.isAssignedTechnician) {
    throw new DomainError(
      "FORBIDDEN",
      "Only the currently assigned technician can perform this action."
    );
  }
  return rule;
}

export function isTerminalStatus(status: OrderStatus): boolean {
  return status === "job_done" || status === "reviewed" || status === "closed";
}

/** Admin may assign/reassign only before work starts. */
export function canAdminReassign(status: OrderStatus): boolean {
  return status === "new" || status === "assigned";
}

/** Job counts as completed once completion exists, regardless of later review. */
export function isCompletionStatus(status: OrderStatus): boolean {
  return status === "job_done" || status === "reviewed" || status === "closed";
}

export function statusBadgeClass(status: OrderStatus): string {
  switch (status) {
    case "new":
      return "bg-slate-100 text-slate-700 border-slate-300";
    case "assigned":
      return "bg-blue-50 text-blue-700 border-blue-300";
    case "in_progress":
      return "bg-amber-50 text-amber-800 border-amber-300";
    case "job_done":
      return "bg-teal-50 text-teal-800 border-teal-300";
    case "reviewed":
      return "bg-purple-50 text-purple-800 border-purple-300";
    case "closed":
      return "bg-gray-100 text-gray-700 border-gray-300";
  }
}