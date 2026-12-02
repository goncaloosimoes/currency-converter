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

test("uses a logo that matches the selected color scheme", async ({ page }) => {
  const logo = page.locator(".brand-mark img");

  await page.emulateMedia({ colorScheme: "light" });
  await expect
    .poll(() => logo.evaluate((image) => image.currentSrc))
    .toContain("logo_light_mode_256.jpg");

  await page.emulateMedia({ colorScheme: "dark" });
  await expect
    .poll(() => logo.evaluate((image) => image.currentSrc))
    .toContain("logo_dark_mode_256.jpg");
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

test("selects the amount on focus and clears it without losing focus", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const amount = page.locator("#amount");
  await amount.focus();
  await expect
    .poll(() => amount.evaluate((input) => input.selectionEnd - input.selectionStart))
    .toBe(3);

  await page.locator("#amount-clear").click();
  await expect(amount).toHaveValue("");
  await expect(amount).toBeFocused();
  await expect(page.locator("#amount-clear")).toBeHidden();
});

test("copies the result when its value is activated", async ({ page }) => {
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async () => {} },
    });
  });

  await page.locator("#result").click();
  await expect(page.locator("#toast")).toHaveText("Copied to clipboard");
  await expect(page.locator("#copy")).toHaveAttribute("aria-label", "Copied");
});

test("announces the active frequent pair and localized full update date", async ({ page }) => {
  const pairs = page.locator(".pair-btn");
  await expect(pairs.nth(0)).toHaveAttribute("aria-pressed", "true");
  await expect(pairs.nth(1)).toHaveAttribute("aria-pressed", "false");

  await pairs.nth(1).click();
  await expect(pairs.nth(0)).toHaveAttribute("aria-pressed", "false");
  await expect(pairs.nth(1)).toHaveAttribute("aria-pressed", "true");

  const meta = page.locator("#meta-line");
  await expect(meta).toContainText("Updated");
  await expect(meta).toHaveAttribute("title", /2026/);
  await expect(meta).toHaveAttribute("aria-label", /2026/);
});

test("uses the desktop split layout without overflowing on long amounts", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(page.locator("#converter")).toHaveCSS("display", "grid");
  await expect(page.locator(".secondary-band")).toHaveCSS("display", "grid");
  await expect(page.locator("#swap svg")).toHaveCSS("rotate", "90deg");

  await page.locator("#amount").fill("123456789.99");
  await expect(page.locator("#result")).toHaveText("113,580,246.79");
  await expect.poll(() => page.locator("html").evaluate((root) => root.scrollWidth)).toBe(1024);
});
