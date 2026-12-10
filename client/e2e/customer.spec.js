import { test, expect } from '@playwright/test';
import { loginAsRole, expectNoCriticalOrSeriousAxeViolations } from './support.js';

// Mock geolocation at the first seeded restaurant (Pizza Bếp Gạch, Cần Thơ)
// so menu add buttons enable (they require a current location in range).
// One merged journey+axe test: see landing.spec.js for why (auth rate limit).
test.use({
  geolocation: { latitude: 10.021, longitude: 105.761 },
  permissions: ['geolocation'],
});

test.beforeEach(async ({ page }) => {
  await loginAsRole(page, 'customer');
});

test.describe('Customer journey', () => {
  test('home → restaurant → add dish → dish detail → checkout, with axe at each step', async ({ page }) => {
    await page.goto('/app');
    await expect(page.getByRole('main')).toBeVisible();
    await expectNoCriticalOrSeriousAxeViolations(page, 'customer home');

    const restaurantLink = page.locator('a[href^="/app/restaurant/"]').first();
    await expect(restaurantLink).toBeVisible();
    await restaurantLink.click();
    await expect(page).toHaveURL(/\/app\/restaurant\//);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectNoCriticalOrSeriousAxeViolations(page, 'customer restaurant');

    // Add a dish (or bump quantity if the persisted cart already has it):
    // either way the card must show its quantity stepper afterwards.
    const addButton = page.locator('button[aria-label^="Thêm "][aria-label$=" vào giỏ"]:not([disabled])').first();
    const increaseButton = page.getByRole('button', { name: /^Tăng số lượng / }).first();
    // Wait for either affordance (fresh cart vs persisted cart), then act.
    await page
      .locator('button[aria-label^="Thêm "][aria-label$=" vào giỏ"]:not([disabled]), button[aria-label^="Tăng số lượng "]')
      .first()
      .waitFor({ state: 'visible', timeout: 15_000 });
    let dishName;
    if (await addButton.isVisible()) {
      dishName = (await addButton.getAttribute('aria-label')).replace('Thêm ', '').replace(' vào giỏ', '');
      await addButton.click();
    } else {
      dishName = (await increaseButton.getAttribute('aria-label')).replace('Tăng số lượng ', '');
      await increaseButton.click();
    }
    await expect(page.getByRole('button', { name: `Tăng số lượng ${dishName}` })).toBeVisible({
      timeout: 10_000,
    });

    // Opening the dish navigates to its detail page.
    await page.getByText(dishName, { exact: true }).first().click();
    await expect(page).toHaveURL(/\/app\/dish\//);
    await expect(page.getByRole('main')).toBeVisible();

    await page.goto('/app/checkout');
    await expect(page.getByRole('main')).toBeVisible();
    await expectNoCriticalOrSeriousAxeViolations(page, 'customer checkout');

    // Submit the COD order (default payment method): the built client must
    // drive CSRF + Idempotency-Key through to order creation and land on
    // the order-success page.
    await page.getByRole('button', { name: /Đặt hàng/ }).first().click();
    await expect(page).toHaveURL(/\/app\/order\/success\//, { timeout: 20_000 });
    await expect(page.getByRole('main')).toBeVisible();
  });
});
