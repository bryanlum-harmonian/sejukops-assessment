"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { createOrderAction, type CreatedOrderSummary } from "@/lib/actions/orders";
import { formatMalaysiaDateTime, malaysiaLocalInputToUtcIso } from "@/lib/domain/dates";
import { formatMyr } from "@/lib/domain/money";
import { ORDER_STATUS_LABELS } from "@/lib/domain/state-machine";
import type { TechnicianDirectoryRow } from "@/lib/supabase/database.types";
import { CUSTOMER_PHONE_ERROR, isValidCustomerPhone } from "@/lib/validation/phone";
import {
  Alert,
  Button,
  Card,
  FieldError,
  Input,
  Label,
  PageHeader,
  Select,
  Textarea,
} from "@/components/ui/primitives";

interface Option {
  id: string;
  name: string;
}

interface FormState {
  customerName: string;
  customerPhone: string;
  serviceAddress: string;
  problemDescription: string;
  serviceTypeId: string;
  quotedPrice: string;
  assignedTechnicianId: string;
  adminNotes: string;
  branchId: string;
  scheduledAt: string;
}

const FIELD_ORDER: (keyof FormState)[] = [
  "customerName",
  "customerPhone",
  "serviceAddress",
  "problemDescription",
  "serviceTypeId",
  "quotedPrice",
  "branchId",
  "scheduledAt",
];

export function CreateOrderForm({
  branches,
  serviceTypes,
  technicians,
  defaultBranchId,
  allowBranchSelect,
}: {
  branches: Option[];
  serviceTypes: Option[];
  technicians: TechnicianDirectoryRow[];
  defaultBranchId: string | null;
  allowBranchSelect: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<CreatedOrderSummary | null>(null);

  const initial: FormState = {
    customerName: "",
    customerPhone: "",
    serviceAddress: "",
    problemDescription: "",
    serviceTypeId: serviceTypes[0]?.id ?? "",
    quotedPrice: "",
    assignedTechnicianId: "",
    adminNotes: "",
    // An all-branch admin starts with no branch: choosing a technician fills it in.
    branchId: allowBranchSelect ? "" : (defaultBranchId ?? ""),
    scheduledAt: "",
  };
  const [form, setForm] = useState<FormState>(initial);

  const sortedTechnicians = useMemo(
    () => [...technicians].sort((a, b) => a.display_name.localeCompare(b.display_name)),
    [technicians]
  );
  // An all-branch admin sees every technician with their branch, and the branch follows the
  // choice. A branch admin only sees their own branch's technicians.
  const eligibleTechnicians = useMemo(
    () =>
      allowBranchSelect
        ? sortedTechnicians
        : sortedTechnicians.filter((tech) => tech.branch_id === form.branchId),
    [sortedTechnicians, form.branchId, allowBranchSelect]
  );

  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => ({ ...prev, [key]: "" }));
  }

  function chooseTechnician(technicianId: string) {
    const tech = technicians.find((t) => t.id === technicianId);
    setForm((prev) => ({
      ...prev,
      assignedTechnicianId: technicianId,
      // A technician can only take jobs in their own branch, so the branch follows the choice.
      branchId: tech && allowBranchSelect ? tech.branch_id : prev.branchId,
    }));
    setFieldErrors((prev) => ({ ...prev, assignedTechnicianId: "", branchId: "" }));
  }

  function chooseBranch(branchId: string) {
    setForm((prev) => {
      const current = technicians.find((t) => t.id === prev.assignedTechnicianId);
      return {
        ...prev,
        branchId,
        assignedTechnicianId: current && current.branch_id === branchId ? prev.assignedTechnicianId : "",
      };
    });
    setFieldErrors((prev) => ({ ...prev, branchId: "" }));
  }

  function validateClient(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!form.customerName.trim()) errors.customerName = "Customer name is required.";
    if (!isValidCustomerPhone(form.customerPhone)) {
      errors.customerPhone = CUSTOMER_PHONE_ERROR;
    }
    if (!form.serviceAddress.trim()) errors.serviceAddress = "Address is required.";
    if (!form.problemDescription.trim()) errors.problemDescription = "Problem description is required.";
    if (!form.serviceTypeId) errors.serviceTypeId = "Select a service type.";
    if (!/^\d+(\.\d{1,2})?$/.test(form.quotedPrice.trim())) {
      errors.quotedPrice = "Enter the price in RM, for example 120 or 120.50.";
    }
    if (!form.branchId) errors.branchId = "Select a branch, or choose a technician to fill it in.";
    if (form.scheduledAt && !malaysiaLocalInputToUtcIso(form.scheduledAt)) {
      errors.scheduledAt = "Enter a valid date and time.";
    }
    return errors;
  }

  function focusFirstError(errors: Record<string, string>) {
    const first = FIELD_ORDER.find((key) => errors[key]);
    if (!first) return;
    const element = document.getElementById(first);
    element?.scrollIntoView({ block: "center", behavior: "smooth" });
    element?.focus({ preventScroll: true });
  }

  if (result) {
    const serviceName = serviceTypes.find((s) => s.id === result.serviceTypeId)?.name ?? "";
    const technician = technicians.find((t) => t.id === result.assignedTechnicianId);
    const branchName =
      branches.find((b) => b.id === result.branchId)?.name ?? technician?.branch_name ?? "";
    return (
      <div>
        <PageHeader eyebrow="Admin Portal" title="Order summary" description="Saved. These details come from the stored order." />
        <Card>
          <Alert tone="success">
            <strong>{result.orderNo}</strong> was created.
          </Alert>
          <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
            <SummaryItem label="Order No" value={result.orderNo} />
            <SummaryItem label="Status" value={ORDER_STATUS_LABELS[result.status]} />
            <SummaryItem label="Customer Name" value={result.customerName} />
            <SummaryItem label="Phone" value={result.customerPhone} />
            <SummaryItem label="Address" value={result.serviceAddress} />
            <SummaryItem label="Service Type" value={serviceName} />
            <SummaryItem label="Quoted Price" value={formatMyr(result.quotedPriceSen)} />
            <SummaryItem
              label="Assigned Technician"
              value={technician ? `${technician.display_name} (${technician.branch_name})` : "Not assigned yet"}
            />
            {branchName ? <SummaryItem label="Branch" value={branchName} /> : null}
            <SummaryItem
              label="Appointment"
              value={result.scheduledAt ? `${formatMalaysiaDateTime(result.scheduledAt)} (Malaysia time)` : "Not scheduled"}
            />
            <SummaryItem
              label="Next step"
              value={
                result.assignedTechnicianId
                  ? `${technician?.display_name ?? "The technician"} sees this job under My Jobs and can start it.`
                  : "Assign a technician from the order page."
              }
            />
          </dl>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link href={`/admin/orders/${result.id}`}>
              <Button>View order</Button>
            </Link>
            <Button
              variant="secondary"
              onClick={() => {
                setResult(null);
                setForm(initial);
                setSubmitted(false);
              }}
            >
              Create another
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        eyebrow="Admin Portal"
        title="Order Submission"
        description="Fields marked * are required. The order number is created when you save."
      />
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (pending || submitted) return;
          const errors = validateClient();
          // A half-typed date/time reads as an empty value, so ask the browser whether the field is incomplete.
          const scheduledField = event.currentTarget.elements.namedItem("scheduledAt");
          if (scheduledField instanceof HTMLInputElement && scheduledField.validity.badInput) {
            errors.scheduledAt = "Enter a complete date and time, or clear the field.";
          }
          setFieldErrors(errors);
          if (Object.keys(errors).length > 0) {
            focusFirstError(errors);
            return;
          }
          setSubmitted(true);
          setError(null);
          startTransition(async () => {
            try {
              const response = await createOrderAction({
                customerName: form.customerName,
                customerPhone: form.customerPhone,
                serviceAddress: form.serviceAddress,
                problemDescription: form.problemDescription,
                serviceTypeId: form.serviceTypeId,
                quotedPrice: form.quotedPrice,
                assignedTechnicianId: form.assignedTechnicianId || null,
                adminNotes: form.adminNotes || null,
                branchId: form.branchId || null,
                // The field is a Malaysia wall-clock value, whatever zone this browser is in.
                scheduledAt: form.scheduledAt ? malaysiaLocalInputToUtcIso(form.scheduledAt) : null,
              });
              if (response.ok && response.data) {
                setResult(response.data);
                window.scrollTo({ top: 0 });
              } else {
                setError(response.error?.message ?? "Could not create the order.");
                setSubmitted(false);
              }
            } catch {
              // A dropped connection rejects the action instead of returning an error result, and the
              // order may already have been saved. There is no duplicate guard, so ask for a check first.
              setError(
                "Connection problem: could not confirm that the order was saved. Check the Orders list before trying again, so it is not entered twice."
              );
              setSubmitted(false);
            }
          });
        }}
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <h2 className="mb-4 text-base font-semibold text-slate-900">Customer details</h2>
            <div className="space-y-4">
              <div>
                <Label htmlFor="orderNo">Order No</Label>
                <Input
                  id="orderNo"
                  readOnly
                  aria-readonly="true"
                  value="Auto-generated when you save"
                  className="bg-slate-50 text-slate-500"
                />
              </div>
              <div>
                <Label htmlFor="customerName">Customer Name *</Label>
                <Input
                  id="customerName"
                  autoComplete="off"
                  maxLength={120}
                  value={form.customerName}
                  onChange={(e) => update("customerName", e.target.value)}
                  aria-invalid={Boolean(fieldErrors.customerName)}
                />
                <FieldError message={fieldErrors.customerName} />
              </div>
              <div>
                <Label htmlFor="customerPhone">Phone *</Label>
                <Input
                  id="customerPhone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  maxLength={20}
                  value={form.customerPhone}
                  onChange={(e) => update("customerPhone", e.target.value)}
                  placeholder="+60123456789"
                  aria-invalid={Boolean(fieldErrors.customerPhone)}
                />
                <FieldError message={fieldErrors.customerPhone} />
              </div>
              <div>
                <Label htmlFor="serviceAddress">Address *</Label>
                <Textarea
                  id="serviceAddress"
                  maxLength={500}
                  value={form.serviceAddress}
                  onChange={(e) => update("serviceAddress", e.target.value)}
                  aria-invalid={Boolean(fieldErrors.serviceAddress)}
                />
                <FieldError message={fieldErrors.serviceAddress} />
              </div>
            </div>
          </Card>

          <Card>
            <h2 className="mb-4 text-base font-semibold text-slate-900">Service details</h2>
            <div className="space-y-4">
              <div>
                <Label htmlFor="problemDescription">Problem Description *</Label>
                <Textarea
                  id="problemDescription"
                  maxLength={2000}
                  value={form.problemDescription}
                  onChange={(e) => update("problemDescription", e.target.value)}
                  aria-invalid={Boolean(fieldErrors.problemDescription)}
                />
                <FieldError message={fieldErrors.problemDescription} />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="serviceTypeId">Service Type *</Label>
                  <Select
                    id="serviceTypeId"
                    value={form.serviceTypeId}
                    onChange={(e) => update("serviceTypeId", e.target.value)}
                  >
                    {serviceTypes.map((type) => (
                      <option key={type.id} value={type.id}>
                        {type.name}
                      </option>
                    ))}
                  </Select>
                  <FieldError message={fieldErrors.serviceTypeId} />
                </div>
                <div>
                  <Label htmlFor="quotedPrice">Quoted Price (RM) *</Label>
                  <Input
                    id="quotedPrice"
                    inputMode="decimal"
                    autoComplete="off"
                    maxLength={12}
                    value={form.quotedPrice}
                    onChange={(e) => update("quotedPrice", e.target.value)}
                    placeholder="120.00"
                    aria-invalid={Boolean(fieldErrors.quotedPrice)}
                  />
                  <FieldError message={fieldErrors.quotedPrice} />
                </div>
              </div>
              <div>
                <Label htmlFor="assignedTechnicianId">Assigned Technician</Label>
                <Select
                  id="assignedTechnicianId"
                  value={form.assignedTechnicianId}
                  onChange={(e) => chooseTechnician(e.target.value)}
                >
                  <option value="">Not assigned yet (status stays New)</option>
                  {eligibleTechnicians.map((tech) => (
                    <option key={tech.id} value={tech.id}>
                      {tech.display_name} ({tech.branch_name})
                    </option>
                  ))}
                </Select>
                <p className="mt-1 text-xs text-slate-500">
                  {allowBranchSelect
                    ? "Choosing a technician sets the branch to theirs."
                    : "Only active technicians in your branch are listed."}
                </p>
              </div>
              {allowBranchSelect ? (
                <div>
                  <Label htmlFor="branchId">Branch *</Label>
                  <Select
                    id="branchId"
                    value={form.branchId}
                    onChange={(e) => chooseBranch(e.target.value)}
                    aria-invalid={Boolean(fieldErrors.branchId)}
                  >
                    <option value="">Select a branch</option>
                    {branches.map((branch) => (
                      <option key={branch.id} value={branch.id}>
                        {branch.name}
                      </option>
                    ))}
                  </Select>
                  <FieldError message={fieldErrors.branchId} />
                  {form.branchId && !technicians.some((tech) => tech.branch_id === form.branchId) ? (
                    <p className="mt-1 text-xs text-amber-800">
                      No active technicians in this branch yet. The order stays New until one is
                      added.
                    </p>
                  ) : null}
                </div>
              ) : null}
              <div>
                <Label htmlFor="scheduledAt">Appointment, Malaysia time (optional)</Label>
                <Input
                  id="scheduledAt"
                  type="datetime-local"
                  value={form.scheduledAt}
                  onChange={(e) => update("scheduledAt", e.target.value)}
                  aria-invalid={Boolean(fieldErrors.scheduledAt)}
                />
                <FieldError message={fieldErrors.scheduledAt} />
              </div>
              <div>
                <Label htmlFor="adminNotes">Admin Notes</Label>
                <Textarea
                  id="adminNotes"
                  maxLength={2000}
                  value={form.adminNotes}
                  onChange={(e) => update("adminNotes", e.target.value)}
                />
              </div>
            </div>
          </Card>
        </div>

        {error ? (
          <div className="mt-4">
            <Alert tone="error">{error}</Alert>
          </div>
        ) : null}

        <div className="mt-5 flex gap-2">
          <Button type="submit" disabled={pending || submitted}>
            {pending ? "Saving…" : "Create order"}
          </Button>
          <Link href="/admin/orders">
            <Button type="button" variant="secondary">
              Cancel
            </Button>
          </Link>
        </div>
      </form>
    </div>
  );
}

function SummaryItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-words font-medium text-slate-900">{value}</dd>
    </div>
  );
}
