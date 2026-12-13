import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendWhatsappTemplate, toTemplateParameterText } from "@/lib/notifications/meta-whatsapp";

// Meta rejects template values with line breaks, tabs or more than four spaces in a row (132018).
describe("WhatsApp template parameter text", () => {
  it("joins a multi-line address into one line", () => {
    expect(toTemplateParameterText("No. 1 Jalan Ujian,\nTaman Sejuk,\r\n40000 Shah Alam")).toBe(
      "No. 1 Jalan Ujian, Taman Sejuk, 40000 Shah Alam"
    );
  });

  it("collapses tabs and long runs of spaces, and trims the ends", () => {
    expect(toTemplateParameterText("  Demo\tCustomer      Two  ")).toBe("Demo Customer Two");
  });

  it("leaves ordinary values unchanged", () => {
    expect(toTemplateParameterText("ORDER1240")).toBe("ORDER1240");
    expect(toTemplateParameterText("14 Dec 2026, 10:00 AM")).toBe("14 Dec 2026, 10:00 AM");
  });
});

describe("sendWhatsappTemplate parameter clean-up", () => {
  beforeEach(() => {
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "test-token");
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "123456789");
    vi.stubEnv("WHATSAPP_MESSAGING_ACCOUNT_ID", "");
    vi.stubEnv("WHATSAPP_APP_SECRET", "test-secret");
    vi.stubEnv("WHATSAPP_VERIFY_TOKEN", "test-verify");
    vi.stubEnv("WHATSAPP_TEST_RECIPIENT_ALLOWLIST", "+60129990000");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("sends one-line values to Meta without changing the template", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ messages: [{ id: "wamid.assignment" }] })
    );

    const result = await sendWhatsappTemplate({
      recipientPhone: "+60129990000",
      template: { name: "technician_job_assigned", language: "en_US" },
      parameters: [
        "ORDER1240",
        "Demo   Customer",
        "No. 1 Jalan Ujian,\nTaman Sejuk,\r\n\t40000 Shah Alam",
        "14 Dec 2026, 10:00 AM",
      ],
      fetchImpl,
    });

    expect(result).toEqual({ ok: true, providerMessageId: "wamid.assignment", accepted: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(body).toEqual({
      messaging_product: "whatsapp",
      to: "60129990000",
      type: "template",
      template: {
        name: "technician_job_assigned",
        language: { code: "en_US" },
        components: [
          {
            type: "body",
            parameters: [
              { type: "text", text: "ORDER1240" },
              { type: "text", text: "Demo Customer" },
              { type: "text", text: "No. 1 Jalan Ujian, Taman Sejuk, 40000 Shah Alam" },
              { type: "text", text: "14 Dec 2026, 10:00 AM" },
            ],
          },
        ],
      },
    });
    for (const parameter of body.template.components[0].parameters) {
      expect(parameter.text).not.toMatch(/[\n\r\t]| {5,}/);
    }
  });
});
