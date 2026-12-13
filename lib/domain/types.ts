/**
 * SejukOps canonical domain types.
 *
 * Money is always integer sen (1 MYR = 100 sen) — never floating point.
 * Timestamps are UTC ISO strings in the database and the wire format;
 * Asia/Kuala_Lumpur is used only for display and period boundaries.
 */

export const ORDER_STATUSES = [
  "new",
  "assigned",
  "in_progress",
  "job_done",
  "reviewed",
  "closed",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const USER_ROLES = ["admin", "technician", "manager"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const NOTIFICATION_STATUSES = [
  "draft_ready",
  "unread",
  "read",
  "opened",
] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

export const ATTACHMENT_PURPOSES = ["evidence", "receipt"] as const;
export type AttachmentPurpose = (typeof ATTACHMENT_PURPOSES)[number];

export const NOTIFICATION_TYPES = [
  "customer_job_done",
  "manager_job_done",
  "technician_assigned",
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** Active = still in a branch; archived history is preserved, never deleted. */
export interface Branch {
  id: string;
  code: string;
  name: string;
  active: boolean;
}

export interface Profile {
  id: string;
  displayName: string;
  role: UserRole;
  branchId: string | null;
  allBranches: boolean;
  active: boolean;
}

export interface ServiceType {
  id: string;
  name: string;
  active: boolean;
}

export interface Order {
  id: string;
  orderNo: string;
  branchId: string;
  customerName: string;
  customerPhone: string;
  serviceAddress: string;
  problemDescription: string;
  serviceTypeId: string;
  quotedPriceSen: number;
  assignedTechnicianId: string | null;
  adminNotes: string | null;
  status: OrderStatus;
  scheduledAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface ServiceCompletion {
  id: string;
  orderId: string;
  technicianId: string;
  workDone: string;
  extraChargesSen: number;
  finalAmountSen: number;
  remarks: string | null;
  completedAt: string;
}

export interface JobAttachment {
  id: string;
  orderId: string;
  objectPath: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  purpose: AttachmentPurpose;
  uploadedBy: string;
  uploadedAt: string;
}

export interface Review {
  id: string;
  orderId: string;
  reviewedBy: string;
  reviewNotes: string | null;
  reviewedAt: string;
  closedBy: string | null;
  closedAt: string | null;
}

export interface OrderEvent {
  id: string;
  orderId: string;
  eventType: string;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus | null;
  actorId: string;
  createdAt: string;
  metadata: Record<string, unknown>;
}

export interface Notification {
  id: string;
  orderId: string;
  type: NotificationType;
  recipientUserId: string | null;
  recipientPhone: string | null;
  messageText: string;
  status: NotificationStatus;
  createdAt: string;
  openedAt: string | null;
  readAt: string | null;
}

/** Result row for technician leaderboard; zero-activity technicians are included. */
export interface TechnicianMetric {
  technicianId: string;
  technicianName: string;
  jobsCompleted: number;
  totalAmountSen: number;
  rescheduleEvents: number;
}

/** Canonical error codes surfaced by the DAL/RPC boundary. */
export const DOMAIN_ERROR_CODES = [
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION",
  "CONFLICT",
  "UNAVAILABLE",
] as const;
export type DomainErrorCode = (typeof DOMAIN_ERROR_CODES)[number];

export class DomainError extends Error {
  readonly code: DomainErrorCode;

  constructor(code: DomainErrorCode, message: string) {
    super(message);
    this.name = "DomainError";
    this.code = code;
  }
}