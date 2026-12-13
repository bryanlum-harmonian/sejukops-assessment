/**
 * Hand-maintained database contract for the app's RPC boundary.
 * Regenerate/extend with `supabase gen types typescript` once a local DB is
 * available, then reconcile. Strict typing is kept deliberately (no `any`).
 */

export type Json = string | number | boolean | null | { [key: string]: Json } | Json[];

export type UserRole = "admin" | "technician" | "manager";
export type OrderStatus =
  | "new"
  | "assigned"
  | "in_progress"
  | "job_done"
  | "reviewed"
  | "closed";
export type NotificationStatus = "draft_ready" | "unread" | "read" | "opened";
export type NotificationType = "customer_job_done" | "manager_job_done" | "technician_assigned";
export type AttachmentPurpose = "evidence" | "receipt";

export type BranchRow = {
  id: string;
  code: string;
  name: string;
  active: boolean;
  created_at: string;
};

export type ProfileRow = {
  id: string;
  display_name: string;
  role: UserRole;
  branch_id: string | null;
  all_branches: boolean;
  active: boolean;
  created_at: string;
  updated_at: string;
};

export type ServiceTypeRow = {
  id: string;
  name: string;
  active: boolean;
  created_at: string;
};

export type OrderRow = {
  id: string;
  order_no: string;
  branch_id: string;
  customer_name: string;
  customer_phone: string;
  service_address: string;
  problem_description: string;
  service_type_id: string;
  quoted_price_sen: number;
  assigned_technician_id: string | null;
  admin_notes: string | null;
  status: OrderStatus;
  scheduled_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  version: number;
};

export type CompletionRow = {
  id: string;
  order_id: string;
  technician_id: string;
  work_done: string;
  extra_charges_sen: number;
  final_amount_sen: number;
  remarks: string | null;
  completed_at: string;
  created_at: string;
};

export type ReviewRow = {
  id: string;
  order_id: string;
  reviewed_by: string;
  review_notes: string | null;
  reviewed_at: string;
  closed_by: string | null;
  closed_at: string | null;
};

export type AttachmentRow = {
  id: string;
  order_id: string;
  object_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  purpose: AttachmentPurpose;
  uploaded_by: string;
  uploaded_at: string;
};

export type EventRow = {
  id: string;
  order_id: string;
  event_type: string;
  from_status: OrderStatus | null;
  to_status: OrderStatus | null;
  actor_id: string;
  created_at: string;
  metadata: Json;
  event_seq: number;
};

export type NotificationRow = {
  id: string;
  order_id: string;
  type: NotificationType;
  recipient_user_id: string | null;
  recipient_phone: string | null;
  message_text: string;
  status: NotificationStatus;
  created_at: string;
  opened_at: string | null;
  read_at: string | null;
};

export type FlagRow = {
  id: string;
  order_id: string;
  rule_code: string;
  severity: string;
  explanation: string;
  state: string;
  created_at: string;
  acknowledged_by: string | null;
  acknowledged_at: string | null;
};

export type PaymentMethod = "cash" | "bank_transfer" | "card" | "e_wallet" | "other";

export type PaymentRow = {
  id: string;
  order_id: string;
  amount_sen: number;
  method: PaymentMethod;
  receipt_attachment_id: string | null;
  recorded_by: string;
  recorded_at: string;
};

export type DailyCompletionRow = {
  day: string;
  jobs_completed: number;
  total_amount_sen: number;
};

export type WorkloadInsightRow = {
  technician_id: string;
  technician_name: string;
  active_jobs: number;
  scheduled_jobs: number;
  completed_jobs: number;
  potential_overload: boolean;
  team_mean_active: number;
  technician_count: number;
  threshold_multiplier: number;
  min_active_jobs: number;
};

export type OrderSearchRow = {
  id: string;
  order_no: string;
  customer_name: string;
  service_type: string;
  status: OrderStatus;
  quoted_price_sen: number;
  assigned_technician_name: string | null;
  branch_id: string;
  branch_name: string;
  created_at: string;
  scheduled_at: string | null;
  version: number;
  total_count: number;
};

export type TechnicianDirectoryRow = {
  id: string;
  display_name: string;
  branch_id: string;
  branch_name: string;
  contact_phone: string | null;
};

export type LeaderboardRow = {
  technician_id: string;
  technician_name: string;
  jobs_completed: number;
  total_amount_sen: number;
  reschedule_events: number;
};

export type RescheduleSummaryRow = {
  total_events: number;
  unassigned_events: number;
};

export type WhatsappDeliveryStatus =
  | "sending"
  | "accepted"
  | "sent"
  | "delivered"
  | "read"
  | "failed"
  | "unknown";

export type WhatsappDeliveryRow = {
  id: string;
  notification_id: string;
  order_id: string;
  recipient_phone: string;
  template_name: string;
  template_language: string;
  message_text: string;
  status: WhatsappDeliveryStatus;
  idempotency_key: string;
  send_token: string;
  provider_message_id: string | null;
  provider_error_code: string | null;
  provider_error_title: string | null;
  requested_by: string;
  requested_at: string;
  provider_timestamp: string | null;
  updated_at: string;
};

/** Manager/admin-safe delivery projection: never contains a phone destination. */
export type WhatsappDeliveryStatusRow = Pick<
  WhatsappDeliveryRow,
  | "id"
  | "notification_id"
  | "order_id"
  | "template_name"
  | "status"
  | "requested_at"
  | "updated_at"
>;

export type SupervisorAssessmentRow = {
  id: string;
  order_id: string;
  evidence_hash: string;
  prompt_version: string;
  mode: "ai" | "system_fallback";
  source: "Amazon Bedrock" | "Deterministic rules";
  model_id: string | null;
  summary: string;
  explanations: Array<{ code: string; text: string }>;
  review_checks: Array<{ code: string; text: string }>;
  requested_by: string;
  created_at: string;
};

export type WhatsappWebhookEventRow = {
  event_key: string;
  provider_message_id: string | null;
  delivery_id: string | null;
  status: string;
  received_at: string;
  provider_timestamp: string | null;
  error_code: string | null;
  error_title: string | null;
};

export type WhatsappTestSessionStatus =
  | "waiting"
  | "received"
  | "sending"
  | "accepted"
  | "sent"
  | "delivered"
  | "read"
  | "failed"
  | "unknown"
  | "unsupported"
  | "expired";

export type WhatsappTestSessionRow = {
  id: string;
  code: string;
  status: WhatsappTestSessionStatus;
  sender_wa_id: string | null;
  sender_user_id: string | null;
  inbound_message_id: string | null;
  inbound_provider_timestamp: string | null;
  received_at: string | null;
  reply_provider_message_id: string | null;
  reply_status: "accepted" | "sent" | "delivered" | "read" | "failed" | "unknown" | null;
  reply_error_code: string | null;
  reply_error_title: string | null;
  replied_at: string | null;
  provider_timestamp: string | null;
  requested_by: string;
  created_at: string;
  expires_at: string;
  updated_at: string;
};

export type AiJobsRow = {
  total_count: number;
  shown_count: number;
  truncated: boolean;
  jobs: Array<{
    orderNo: string;
    serviceType: string;
    technicianName: string;
    completedAt: string;
    finalAmountSen: number;
  }>;
};

export type AiTopRow = {
  total_completed: number;
  leaders: Array<{ technicianName: string; jobsCompleted: number }>;
  rows: Array<{
    technicianName: string;
    jobsCompleted: number;
    totalAmountSen: number;
  }>;
};

type TableDef<Row> = {
  Row: Row;
  Insert: Partial<Row>;
  Update: Partial<Row>;
  Relationships: [];
};

export interface Database {
  public: {
    Tables: {
      branches: TableDef<BranchRow>;
      profiles: TableDef<ProfileRow>;
      service_types: TableDef<ServiceTypeRow>;
      orders: TableDef<OrderRow>;
      service_completions: TableDef<CompletionRow>;
      reviews: TableDef<ReviewRow>;
      job_attachments: TableDef<AttachmentRow>;
      order_events: TableDef<EventRow>;
      notifications: TableDef<NotificationRow>;
      review_flags: TableDef<FlagRow>;
      payments: TableDef<PaymentRow>;
      technician_contacts: TableDef<{
        technician_id: string;
        contact_phone: string;
        updated_at: string;
      }>;
      whatsapp_deliveries: TableDef<WhatsappDeliveryRow>;
      whatsapp_webhook_events: TableDef<WhatsappWebhookEventRow>;
      whatsapp_test_sessions: TableDef<WhatsappTestSessionRow>;
      supervisor_assessments: TableDef<SupervisorAssessmentRow>;
    };
    Views: Record<string, never>;
    Enums: {
      user_role: UserRole;
      order_status: OrderStatus;
      notification_status: NotificationStatus;
      notification_type: NotificationType;
      attachment_purpose: AttachmentPurpose;
    };
    CompositeTypes: Record<string, never>;
    Functions: {
      create_order: {
        Args: {
          p_customer_name: string;
          p_customer_phone: string;
          p_service_address: string;
          p_problem_description: string;
          p_service_type_id: string;
          p_quoted_price_sen: number;
          p_assigned_technician_id: string | null;
          p_admin_notes: string | null;
          p_branch_id: string | null;
          p_scheduled_at: string | null;
        };
        Returns: OrderRow;
      };
      assign_order: {
        Args: { p_order_id: string; p_technician_id: string; p_expected_version: number };
        Returns: OrderRow;
      };
      start_order: {
        Args: { p_order_id: string; p_expected_version: number };
        Returns: OrderRow;
      };
      complete_order: {
        Args: {
          p_order_id: string;
          p_expected_version: number;
          p_work_done: string;
          p_extra_charges_sen: number;
          p_remarks: string | null;
        };
        Returns: CompletionRow;
      };
      complete_order_with_payment: {
        Args: {
          p_order_id: string;
          p_expected_version: number;
          p_work_done: string;
          p_extra_charges_sen: number;
          p_remarks: string | null;
          p_payment_amount_sen: number | null;
          p_payment_method: PaymentMethod | null;
          p_receipt_attachment_id: string | null;
        };
        Returns: CompletionRow;
      };
      metric_daily_completions: {
        Args: { p_start: string; p_end: string; p_branch_id: string | null };
        Returns: DailyCompletionRow[];
      };
      ai_workload_insight: {
        Args: {
          p_start: string;
          p_end: string;
          p_branch_id: string | null;
          p_limit?: number;
        };
        Returns: WorkloadInsightRow[];
      };
      review_order: {
        Args: { p_order_id: string; p_expected_version: number; p_review_notes: string | null };
        Returns: ReviewRow;
      };
      close_order: {
        Args: { p_order_id: string; p_expected_version: number };
        Returns: ReviewRow;
      };
      reschedule_order: {
        Args: {
          p_order_id: string;
          p_expected_version: number;
          p_scheduled_at: string;
          p_reason: string;
        };
        Returns: OrderRow;
      };
      register_attachment: {
        Args: {
          p_order_id: string;
          p_object_path: string;
          p_file_name: string;
          p_mime_type: string;
          p_size_bytes: number;
          p_purpose: AttachmentPurpose;
        };
        Returns: AttachmentRow;
      };
      remove_attachment: { Args: { p_attachment_id: string }; Returns: boolean };
      acknowledge_flag: { Args: { p_flag_id: string }; Returns: FlagRow };
      list_technicians: { Args: Record<string, never>; Returns: TechnicianDirectoryRow[] };
      update_technician_contact: {
        Args: { p_technician_id: string; p_contact_phone: string | null };
        Returns: undefined;
      };
      list_scoped_branches: {
        Args: Record<string, never>;
        Returns: Array<{ id: string; code: string; name: string }>;
      };
      search_orders: {
        Args: {
          p_status: OrderStatus | null;
          p_branch_id: string | null;
          p_search: string | null;
          p_limit: number;
          p_offset: number;
          p_start: string | null;
          p_end: string | null;
        };
        Returns: OrderSearchRow[];
      };
      metric_completed_jobs: {
        Args: { p_start: string; p_end: string; p_branch_id: string | null };
        Returns: number;
      };
      metric_completed_amount_sen: {
        Args: { p_start: string; p_end: string; p_branch_id: string | null };
        Returns: number;
      };
      metric_technician_leaderboard: {
        Args: { p_start: string; p_end: string; p_branch_id: string | null };
        Returns: LeaderboardRow[];
      };
      metric_reschedule_summary: {
        Args: { p_start: string; p_end: string; p_branch_id: string | null };
        Returns: RescheduleSummaryRow[];
      };
      format_order_number: { Args: { p_value: number }; Returns: string };
      event_assigned_technician: {
        Args: {
          p_metadata: Json;
          p_order_id: string;
          p_event_created_at: string;
          p_event_seq: number;
        };
        Returns: string | null;
      };
      repair_legacy_order_attribution: {
        Args: Record<string, never>;
        Returns: number;
      };
      expire_whatsapp_test_sessions: {
        Args: Record<string, never>;
        Returns: number;
      };
      create_whatsapp_test_session: {
        Args: { p_code: string; p_expires_at: string };
        Returns: WhatsappTestSessionRow;
      };
      record_whatsapp_inbound_test: {
        Args: {
          p_provider_message_id: string;
          p_code: string;
          p_sender_wa_id: string | null;
          p_sender_user_id: string | null;
          p_provider_timestamp: string;
          p_reply_allowed: boolean;
          p_unsupported_reason?: string | null;
        };
        Returns: WhatsappTestSessionRow | null;
      };
      claim_whatsapp_test_reply: {
        Args: { p_session_id: string };
        Returns: WhatsappTestSessionRow | null;
      };
      record_whatsapp_test_reply_result: {
        Args: {
          p_session_id: string;
          p_status: string;
          p_provider_message_id: string | null;
          p_error_code: string | null;
          p_error_title: string | null;
        };
        Returns: WhatsappTestSessionRow | null;
      };
      record_whatsapp_test_status: {
        Args: {
          p_provider_message_id: string;
          p_status: string;
          p_provider_timestamp: string | null;
          p_error_code: string | null;
          p_error_title: string | null;
        };
        Returns: string | null;
      };
      resolve_whatsapp_recipient: {
        Args: { p_notification_id: string; p_order_id: string };
        Returns: string;
      };
      claim_whatsapp_delivery: {
        Args: {
          p_notification_id: string;
          p_order_id: string;
          p_recipient_phone: string;
          p_template_name: string;
          p_template_language: string;
          p_message_text: string;
          p_idempotency_key: string;
          p_attempt_id: string;
        };
        Returns: WhatsappDeliveryRow;
      };
      record_whatsapp_delivery_result: {
        Args: {
          p_delivery_id: string;
          p_attempt_id: string;
          p_status: "accepted" | "failed" | "unknown";
          p_provider_message_id: string | null;
          p_error_code: string | null;
          p_error_title: string | null;
        };
        Returns: WhatsappDeliveryRow;
      };
      record_whatsapp_webhook: {
        Args: {
          p_event_key: string;
          p_provider_message_id: string;
          p_status: "sent" | "delivered" | "read" | "failed";
          p_provider_timestamp: string;
          p_error_code: string | null;
          p_error_title: string | null;
        };
        Returns: string | null;
      };
      list_whatsapp_deliveries: {
        Args: { p_order_id: string };
        Returns: WhatsappDeliveryStatusRow[];
      };
      save_supervisor_assessment_service: {
        Args: {
          p_order_id: string;
          p_evidence_hash: string;
          p_prompt_version: string;
          p_mode: "ai" | "system_fallback";
          p_source: "Amazon Bedrock" | "Deterministic rules";
          p_model_id: string | null;
          p_summary: string;
          p_explanations: Json;
          p_review_checks: Json;
          p_requested_by: string;
        };
        Returns: SupervisorAssessmentRow;
      };
      ai_resolve_technician: {
        Args: { p_name: string; p_branch_id: string | null };
        Returns: Array<{ id: string; display_name: string }>;
      };
      ai_completed_jobs: {
        Args: {
          p_start: string;
          p_end: string;
          p_technician_id: string | null;
          p_branch_id: string | null;
          p_limit: number;
        };
        Returns: AiJobsRow[];
      };
      ai_top_technicians: {
        Args: { p_start: string; p_end: string; p_branch_id: string | null; p_limit: number };
        Returns: AiTopRow[];
      };
      mark_notification_read: {
        Args: { p_notification_id: string };
        Returns: NotificationRow;
      };
    };
  };
}