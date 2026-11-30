import { expect, test } from "@playwright/test";

const MOCK_RATES = {
  result: "success",
  time_last_update_utc: "Mon, 30 Nov 2026 00:00:01 +0000",
  rates: {
    USD: 1,
    EUR: 0.92,
    GBP: 0.79,
    JPY: 150.5,
    BRL: 5.8,
  },
};

test.beforeEach(async ({ page }) => {
  await page.route("https://open.er-api.com/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(MOCK_RATES),
    });
  });

  await page.route("https://api.frankfurter.dev/**", async (route) => {
    await route.abort();
  });

  await page.goto("/");
  await expect(page.locator("#status-text")).toHaveText("Live");
});

test("converts the default amount on load", async ({ page }) => {
  await expect(page.locator("#amount")).toHaveValue("100");
  await expect(page.locator("#from-code")).toHaveText("USD");
  await expect(page.locator("#to-code")).toHaveText("EUR");
  await expect(page.locator("#result")).toHaveText("92.00");
  await expect(page.locator("#rate-line")).toHaveText("1 USD = 0.92 EUR");
});

test("rejects non-numeric characters with inline validation", async ({ page }) => {
  await page.locator("#amount").fill("12abc");

  await expect(page.locator("#amount-error")).toBeVisible();
  await expect(page.locator("#amount-error")).toContainText("Enter a valid number");
  await expect(page.locator("#result")).toHaveText("—");
  await expect(page.locator("#copy")).toBeDisabled();
});

test("swaps source and destination currencies", async ({ page }) => {
  await page.locator("#swap").click();

  await expect(page.locator("#from-code")).toHaveText("EUR");
  await expect(page.locator("#to-code")).toHaveText("USD");
  await expect(page.locator("#result")).toHaveText("108.70");
  await expect(page.locator("#rate-line")).toHaveText("1 EUR = 1.087 USD");
});

test("enforces the 9-digit limit with a toast notice", async ({ page }) => {
  await page.locator("#amount").fill("1234567890");

  await expect(page.locator("#amount")).toHaveValue("123456789");
  await expect(page.locator("#toast")).toContainText("Maximum 9 digits allowed.");
});
