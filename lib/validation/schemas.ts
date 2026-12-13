import { z } from "zod";
import { MAX_ALLOWED_SEN } from "../domain/money";
import { CUSTOMER_PHONE_ERROR, isValidCustomerPhone } from "./phone";

/**
 * Shared input validation (client + server). Server routes/DAL must always
 * re-validate; browser validation is a UX courtesy, never a trust boundary.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const uuidSchema = z.string().regex(UUID_RE, "Invalid identifier.");

/** Human-formatted phone with 8–15 actual digits, not punctuation alone. */
export const phoneSchema = z
  .string()
  .trim()
  .min(7, "Phone number is too short.")
  .max(20, "Phone number is too long.")
  .refine(isValidCustomerPhone, CUSTOMER_PHONE_ERROR);

/** Decimal MYR string validated exactly; converted to sen in the domain layer. */
export const myrStringSchema = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, "Enter a valid amount (e.g. 120 or 120.50).")
  .refine((value) => Number(value) * 100 <= MAX_ALLOWED_SEN, "Amount is too large.");

export const createOrderSchema = z.object({
  customerName: z.string().trim().min(1, "Customer name is required.").max(120, "Customer name must be 120 characters or fewer."),
  customerPhone: phoneSchema,
  serviceAddress: z.string().trim().min(1, "Address is required.").max(500, "Address must be 500 characters or fewer."),
  problemDescription: z
    .string()
    .trim()
    .min(1, "Problem description is required.")
    .max(2000, "Problem description must be 2,000 characters or fewer."),
  serviceTypeId: uuidSchema,
  quotedPrice: myrStringSchema,
  assignedTechnicianId: uuidSchema.optional().nullable(),
  adminNotes: z.string().trim().max(2000, "Admin notes must be 2,000 characters or fewer.").optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  scheduledAt: z.string().datetime({ offset: true }).optional().nullable(),
});

export const technicianContactSchema = z.object({
  technicianId: uuidSchema,
  contactPhone: z
    .string()
    .trim()
    .max(20, "Phone number is too long.")
    .refine(
      (value) => value === "" || isValidCustomerPhone(value),
      CUSTOMER_PHONE_ERROR
    ),
});

export const assignOrderSchema = z.object({
  orderId: uuidSchema,
  technicianId: uuidSchema,
  expectedVersion: z.number().int().positive(),
});

export const startOrderSchema = z.object({
  orderId: uuidSchema,
  expectedVersion: z.number().int().positive(),
});

export const PAYMENT_METHODS = ["cash", "bank_transfer", "card", "e_wallet", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const completeOrderSchema = z
  .object({
    orderId: uuidSchema,
    expectedVersion: z.number().int().positive(),
    workDone: z
      .string()
      .trim()
      .min(1, "Work done is required.")
      .max(4000, "Work done must be 4,000 characters or fewer."),
    extraCharges: myrStringSchema.default("0"),
    remarks: z.string().trim().max(2000, "Remarks must be 2,000 characters or fewer.").optional().nullable(),
    paymentAmount: myrStringSchema.optional().nullable(),
    paymentMethod: z.enum(PAYMENT_METHODS).optional().nullable(),
    receiptAttachmentId: uuidSchema.optional().nullable(),
  })
  .superRefine((value, ctx) => {
    const hasAmount = Boolean(value.paymentAmount && Number(value.paymentAmount) > 0);
    if (value.paymentAmount && !hasAmount) {
      ctx.addIssue({
        code: "custom",
        path: ["paymentAmount"],
        message: "Payment amount must be greater than zero.",
      });
    }
    if (hasAmount && !value.paymentMethod) {
      ctx.addIssue({
        code: "custom",
        path: ["paymentMethod"],
        message: "Select a payment method.",
      });
    }
    if (!hasAmount && (value.paymentMethod || value.receiptAttachmentId)) {
      ctx.addIssue({
        code: "custom",
        path: ["paymentAmount"],
        message: "Enter a payment amount before selecting a method or receipt.",
      });
    }
  });

export const reviewOrderSchema = z.object({
  orderId: uuidSchema,
  expectedVersion: z.number().int().positive(),
  reviewNotes: z.string().trim().max(2000, "Review notes must be 2,000 characters or fewer.").optional().nullable(),
});

export const closeOrderSchema = z.object({
  orderId: uuidSchema,
  expectedVersion: z.number().int().positive(),
});

export const rescheduleSchema = z.object({
  orderId: uuidSchema,
  expectedVersion: z.number().int().positive(),
  scheduledAt: z.string().datetime({ offset: true }),
  reason: z.string().trim().min(1, "Reason is required.").max(500, "Reason must be 500 characters or fewer."),
});

export const registerAttachmentSchema = z.object({
  orderId: uuidSchema,
  objectPath: z.string().trim().min(10).max(300),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(3).max(120),
  sizeBytes: z.number().int().positive(),
  purpose: z.enum(["evidence", "receipt"]).default("evidence"),
});

export const aiQuerySchema = z
  .object({
    question: z.string().trim().min(1, "Question is required.").max(500, "Questions can be up to 500 characters."),
    context: z
      .object({
        period: z.enum(["today", "this_week", "last_week", "custom"]).optional(),
        startDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        endDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        branchId: uuidSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** Strict allowlisted AI intent. Unknown fields/values are rejected. */
export const dateRangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("today") }).strict(),
  z.object({ kind: z.literal("this_week") }).strict(),
  z.object({ kind: z.literal("last_week") }).strict(),
  z
    .object({
      kind: z.literal("custom"),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    })
    .strict(),
]);

export const intentSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("completed_jobs_by_technician"),
      technicianName: z.string().trim().min(1).max(80),
      period: dateRangeSchema,
    })
    .strict(),
  z
    .object({ type: z.literal("top_technicians"), period: dateRangeSchema })
    .strict(),
  z
    .object({ type: z.literal("completed_job_count"), period: dateRangeSchema })
    .strict(),
  z
    .object({ type: z.literal("completed_job_amount"), period: dateRangeSchema })
    .strict(),
  z
    .object({ type: z.literal("workload_insight"), period: dateRangeSchema })
    .strict(),
  z
    .object({
      type: z.literal("clarification"),
      reason: z.string().trim().min(1).max(300),
    })
    .strict(),
  z
    .object({
      type: z.literal("unsupported"),
      reason: z.string().trim().min(1).max(300),
    })
    .strict(),
]);

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type CompleteOrderInput = z.infer<typeof completeOrderSchema>;
export type AiQueryInput = z.infer<typeof aiQuerySchema>;
export type Intent = z.infer<typeof intentSchema>;