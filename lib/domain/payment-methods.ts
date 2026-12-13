/** Display names for the stored payment method codes (see PAYMENT_METHODS in the schemas). */
const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: "Cash",
  bank_transfer: "Bank transfer",
  card: "Card",
  e_wallet: "E-wallet",
  other: "Other",
};

export function paymentMethodLabel(method: string | null | undefined): string {
  if (!method) return "Not stated";
  return PAYMENT_METHOD_LABELS[method] ?? method.replaceAll("_", " ");
}
