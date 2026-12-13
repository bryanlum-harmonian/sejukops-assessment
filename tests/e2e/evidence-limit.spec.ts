import { expect, test, type Page } from "@playwright/test";

/**
 * T07 in the browser. A technician on a phone adds evidence one file at a time, removes one and adds
 * another. The counter, the Evidence card and the add button must agree with the six-file limit at every
 * step. This is the flow that used to refuse a fourth photo while the counter still read 3/6, and whose
 * Evidence card used to list only the first photo.
 */

const PASSWORD = process.env.SEED_USER_PASSWORD ?? "";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/(admin|technician|manager)\//);
}

async function signOut(page: Page) {
  await page.getByRole("button", { name: /sign out/i }).first().click();
  await page.waitForURL(/\/login/);
}

test("evidence stays in step with the six-file limit while files are added and removed one at a time", async ({
  page,
}) => {
  // The admin creates a job for Ali. A reserved demo number is used, so no real chat can ever be opened.
  await signIn(page, "admin@sejukops.demo");
  await page.goto("/admin/orders/new");
  await page.getByLabel("Customer Name *").fill(`E2E Evidence ${Date.now()}`);
  await page.getByLabel("Phone *").fill("+60120000023");
  await page.getByLabel("Address *").fill("3 Jalan Bukti, Shah Alam");
  await page.getByLabel("Problem Description *").fill("E2E evidence limit");
  await page.getByLabel("Quoted Price (RM) *").fill("100.00");
  const techSelect = page.getByLabel("Assigned Technician");
  const aliOption = techSelect.locator("option", { hasText: "Ali" });
  await techSelect.selectOption((await aliOption.getAttribute("value")) ?? "");
  await page.getByRole("button", { name: "Create order" }).click();
  await expect(page.getByRole("heading", { name: "Order summary" })).toBeVisible();
  await page.getByRole("link", { name: "View order" }).click();
  await page.waitForURL(/\/admin\/orders\/[0-9a-f-]{36}$/);
  const orderId = new URL(page.url()).pathname.split("/").pop() ?? "";
  expect(orderId).toMatch(/^[0-9a-f-]{36}$/);
  await signOut(page);

  await signIn(page, "ali@sejukops.demo");
  await page.goto(`/technician/jobs/${orderId}`);
  await page.getByRole("button", { name: "Start job" }).click();
  await expect(page.getByLabel("Work Done *")).toBeVisible({ timeout: 20_000 });

  const evidenceCard = page.locator("h3", { hasText: /^Evidence/ }).locator("xpath=..");
  const addButton = page.getByRole("button", { name: "Choose files" });
  const previews = evidenceCard.getByRole("button", { name: "Preview" });

  // Six single-photo picks in a row, as on a phone camera. Each one must be counted once and listed.
  for (let n = 1; n <= 6; n += 1) {
    await expect(addButton).toBeEnabled();
    await page.locator("#evidence").setInputFiles({
      name: `evidence-${n}.png`,
      mimeType: "image/png",
      buffer: png,
    });
    await expect(page.getByText(`${n}/6 files`)).toBeVisible();
    await expect(previews).toHaveCount(n);
    await expect(evidenceCard.getByText(`evidence-${n}.png`, { exact: true })).toBeVisible();
  }
  await expect(addButton).toBeDisabled();

  // A seventh file is refused with a plain message, and nothing is added.
  await page.locator("#evidence").setInputFiles({
    name: "evidence-7.png",
    mimeType: "image/png",
    buffer: png,
  });
  await expect(page.getByText("A job can have at most 6 evidence files.")).toBeVisible();
  await expect(page.getByText("6/6 files")).toBeVisible();
  await expect(previews).toHaveCount(6);

  // Removing one frees exactly one slot everywhere: counter, card and button.
  await evidenceCard.getByRole("button", { name: "Remove" }).first().click();
  await expect(previews).toHaveCount(5);
  await expect(page.getByText("5/6 files")).toBeVisible();
  await expect(addButton).toBeEnabled();

  // The freed slot takes a PDF, and the limit applies again.
  await page.locator("#evidence").setInputFiles({
    name: "site-note.pdf",
    mimeType: "application/pdf",
    buffer: pdf,
  });
  await expect(page.getByText("6/6 files")).toBeVisible();
  await expect(previews).toHaveCount(6);
  await expect(evidenceCard.getByText("site-note.pdf", { exact: true })).toBeVisible();
  await expect(addButton).toBeDisabled();

  // With evidence attached there is no "no evidence" confirmation step.
  await page.getByLabel("Work Done *").fill("E2E evidence limit completed.");
  await page.getByRole("button", { name: "Mark Job Done" }).click();
  await expect(page.getByRole("heading", { name: "Job Done", exact: true })).toBeVisible();
  await expect(page.getByText("No evidence is attached")).toHaveCount(0);

  // After a reload the stored job shows all six files and can no longer be edited.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Job Done", exact: true })).toBeVisible();
  await expect(previews).toHaveCount(6);
  await expect(evidenceCard.getByRole("button", { name: "Remove" })).toHaveCount(0);
});
