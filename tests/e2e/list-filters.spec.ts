import { expect, test, type Page } from "@playwright/test";

const PASSWORD = process.env.SEED_USER_PASSWORD ?? "";

function malaysiaDateParam(offsetDays = 0): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kuala_Lumpur",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(Date.now() + offsetDays * 86_400_000));
  const value = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${value("year")}-${value("month")}-${value("day")}`;
}

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/(admin|technician|manager)\//);
}

test("admin order list applies Malaysia-day created filters and honest empty states", async ({
  page,
}) => {
  await signIn(page, "admin@sejukops.demo");
  await page.goto("/admin/orders");
  await expect(page.getByRole("heading", { name: "Orders", exact: true })).toBeVisible();
  await expect(page.getByLabel("Created from (Malaysia)")).toBeVisible();
  await expect(page.getByLabel("Created to (Malaysia)")).toBeVisible();

  await page.getByLabel("Created from (Malaysia)").fill("2020-01-01");
  await page.getByLabel("Created to (Malaysia)").fill("2020-01-02");
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(page).toHaveURL(/startDate=2020-01-01/);
  await expect(page).toHaveURL(/endDate=2020-01-02/);
  await expect(page.getByText("No orders match these filters")).toBeVisible();

  await page.goto("/admin/orders?startDate=2026-12-12&endDate=2026-12-01&page=999");
  await expect(page.getByText(/End date must be on or after start date/)).toBeVisible();
  await expect(page.getByText(/Showing results without a date filter/)).toBeVisible();
  await expect(page.getByText("Page 1 of 1")).toBeVisible();

  await page.goto("/admin/orders?status=job_done&page=999");
  await expect(page.getByText("Page 1 of 1")).toBeVisible();
  await expect(page.getByText(/\d+ orders? found/)).toBeVisible();
  await expect(page.getByText("Demo Chong").filter({ visible: true })).toBeVisible();
  await expect(page.getByText("Demo Kumar").filter({ visible: true })).toBeVisible();

  await page.goto("/admin/orders?branch=out-of-scope");
  await expect(page.getByText("Unknown or out-of-scope branch.")).toBeVisible();
  await expect(page.getByText(/Showing your permitted branch scope instead/)).toBeVisible();
});

test("manager review queue applies completion and branch filters", async ({ page }) => {
  await signIn(page, "manager@sejukops.demo");
  await page.goto("/manager/review");
  await expect(page.getByRole("heading", { name: "Review queue" })).toBeVisible();
  await expect(page.getByLabel("Completed from (Malaysia)")).toBeVisible();
  await expect(page.getByLabel("Completed to (Malaysia)")).toBeVisible();
  await expect(page.getByLabel("Branch")).toBeVisible();

  // `.first()`: on the live demo more than one queued job can share a customer or an amount.
  await expect(page.getByText("Demo Chong").first()).toBeVisible();
  await expect(page.getByText("Demo Kumar").first()).toBeVisible();
  await expect(page.getByText("RM 280.00").first()).toBeVisible();
  await expect(page.getByText("RM 105.00").first()).toBeVisible();
  await expect(page.getByText(/\d+ open jobs?$/)).toBeVisible();
  await expect(page.getByText(/\d+ awaiting review/)).toBeVisible();
  await expect(page.getByText(/\d+ awaiting closure/)).toBeVisible();
  await expect(page.getByText(/Completed .+\d{4}/, { exact: false }).first()).toBeVisible();

  // Use a valid trailing 90-day window so the test does not depend on the day
  // the focused synthetic seed was provisioned.
  await page.getByLabel("Branch").selectOption({ label: "Kuala Lumpur" });
  await page.getByLabel("Completed from (Malaysia)").fill(malaysiaDateParam(-89));
  await page.getByLabel("Completed to (Malaysia)").fill(malaysiaDateParam());
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(page).toHaveURL(/startDate=/);
  await expect(page).toHaveURL(/branch=/);
  await expect(page.getByText("Demo Chong")).toBeVisible();
  await expect(page.getByText("Demo Kumar")).toHaveCount(0);
  await expect(page.getByText("RM 280.00")).toBeVisible();

  await page.getByLabel("Completed from (Malaysia)").fill("2020-01-01");
  await page.getByLabel("Completed to (Malaysia)").fill("2020-01-02");
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(page.getByText("No jobs waiting for review or closure")).toBeVisible();

  await page.goto("/manager/review?branch=out-of-scope");
  await expect(page.getByText("Unknown or out-of-scope branch.")).toBeVisible();
});
