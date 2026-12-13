import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Opt-in live checks against real AWS and real Supabase-backed routes.
 * Required env: LIVE_AI_E2E=1, SEED_USER_PASSWORD, LIVE_AI_FIXTURES_DIR
 * containing synthetic sejuk-doc.pdf.
 * These never run in the default browser suite.
 */
const enabled = process.env.LIVE_AI_E2E === "1";
const PASSWORD = process.env.SEED_USER_PASSWORD ?? "";
const fixtures = process.env.LIVE_AI_FIXTURES_DIR ?? "";

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/(admin|technician|manager)\//);
}

test.describe("live AI routes", () => {
  test.skip(!enabled, "Set LIVE_AI_E2E=1 to run against live AWS and real Supabase.");
  test("manager query uses live Bedrock classification and canonical records", async ({ page }) => {
    await signIn(page, "manager@sejukops.demo");
    const response = await page.request.post("/api/ai/query", {
      data: { question: "How many jobs were completed today?" },
    });
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.mode).toBe("ai");
    expect(["system", "ai_checked"]).toContain(body.wording);
    expect(body.intent).toBe("completed_job_count");
    expect(typeof body.data.count).toBe("number");
    expect(body.source).toBe("System service records");
  });

  test("manager document route extracts a synthetic PDF without saving", async ({ page }) => {
    await signIn(page, "manager@sejukops.demo");
    const response = await page.request.post("/api/ai/extract-document", {
      multipart: {
        file: {
          name: "sejuk-doc.pdf",
          mimeType: "application/pdf",
          buffer: readFileSync(join(fixtures, "sejuk-doc.pdf")),
        },
      },
    });
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.mode).toBe("ai");
    expect(body.fields).not.toBeNull();
    expect(body.note).toMatch(/nothing was saved/i);
  });

  test("technician is forbidden from document AI", async ({ page }) => {
    await signIn(page, "ali@sejukops.demo");
    const docs = await page.request.post("/api/ai/extract-document", {
      multipart: {
        file: {
          name: "x.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.from("%PDF-1.4"),
        },
      },
    });
    expect(docs.status()).toBe(403);
  });
});