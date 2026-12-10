import { test, expect } from '@playwright/test';
import { loginAsRole, expectNoCriticalOrSeriousAxeViolations } from './support.js';

test.beforeEach(async ({ page }) => {
  await loginAsRole(page, 'merchant');
});

test.describe('Merchant journey', () => {
  test('opens the live orders board and passes axe', async ({ page }) => {
    await page.goto('/merchant/orders');
    await expect(page.getByRole('heading', { level: 1, name: /Đơn hàng/ })).toBeVisible();
    await expect(page.locator('main#main-content')).toBeVisible();
    await expectNoCriticalOrSeriousAxeViolations(page, 'merchant orders');
  });
});
