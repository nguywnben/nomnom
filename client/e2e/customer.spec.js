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

    // Add the first available dish: the card swaps to a quantity stepper.
    const addButton = page.getByRole('button', { name: /Thêm .*vào giỏ/ }).first();
    await expect(addButton).toBeEnabled();
    const dishName = (await addButton.getAttribute('aria-label')).replace('Thêm ', '').replace(' vào giỏ', '');
    await addButton.click();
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
  });
});
