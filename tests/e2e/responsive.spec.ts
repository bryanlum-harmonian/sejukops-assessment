import { expect, test } from "@playwright/test";

const PASSWORD = process.env.SEED_USER_PASSWORD ?? "";

async function signIn(page: import("@playwright/test").Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/(admin|technician|manager)\//);
}

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "These checks target the 390px mobile project.");
});

test("technician mobile layout has no horizontal overflow at 390px", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await signIn(page, "ali@sejukops.demo");
  await page.goto("/technician/jobs");
  await expect(page.getByRole("heading", { name: "My Jobs" })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
  );
  expect(overflow).toBe(false);

  const job = page.locator("a", { hasText: "Demo Tan" }).first();
  await expect(job).toBeVisible();
  await job.click();
  await expect(page.getByText("Complete service")).toBeVisible();
  await expect(page.getByText("Payment received (optional)")).toBeVisible();
  await expect(page.getByLabel("Payment Amount (RM)")).toBeVisible();
  await expect(page.getByLabel("Payment Method", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add receipt" })).toBeVisible();
  const formOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
  );
  expect(formOverflow).toBe(false);
  expect(pageErrors).toEqual([]);
});

test("manager mobile navigation is usable at 390px", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await signIn(page, "manager@sejukops.demo");
  await page.goto("/manager/dashboard");
  await expect(page.getByRole("heading", { name: "KPI Dashboard" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Mobile primary" })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
  );
  expect(overflow).toBe(false);

  await page.getByRole("navigation", { name: "Mobile primary" }).getByRole("link", { name: "AI Query" }).click();
  await expect(page.getByRole("heading", { name: "Operations Query Window" })).toBeVisible();
  const aiConfigured = await page.getByText("Bedrock is configured").isVisible();
  await expect(
    page.getByText(aiConfigured ? "Bedrock is configured" : "System query mode")
  ).toBeVisible();
  expect(pageErrors).toEqual([]);
});