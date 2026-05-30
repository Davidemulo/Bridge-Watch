import { test, expect } from "@playwright/test";

test.describe("E2E Smoke Tests", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("Home page loads successfully", async ({ page }) => {
    await expect(page.locator("h1")).toContainText("Bridge Watch");
    await expect(page.locator("nav")).toBeVisible();
  });

  test("Dashboard navigation works", async ({ page }) => {
    await page.click("nav >> text=Dashboard");
    await expect(page).toHaveURL(/.*\/dashboard/);
    await expect(page.locator("h2")).toContainText("System Dashboard");
  });

  test("Search flow returns results", async ({ page }) => {
    await page.fill('input[type="search"]', "bitcoin");
    await page.press('input[type="search"]', "Enter");
    await expect(page.locator(".search-results")).toBeVisible();
    await expect(page.locator(".search-results .result-item")).toHaveCount(1);
  });

  test("Asset detail page loads", async ({ page }) => {
    await page.click(".asset-list .asset-item:first-child");
    await expect(page).toHaveURL(/.*\/asset\/.*/);
    await expect(page.locator(".asset-details")).toBeVisible();
  });

  test("Alerts page loads and shows recent alerts", async ({ page }) => {
    await page.click("nav >> text=Alerts");
    await expect(page).toHaveURL(/.*\/alerts/);
    await expect(page.locator(".alert-list")).toBeVisible();
    await expect(page.locator(".alert-list .alert-item")).not.toHaveCount(0);
  });
});
