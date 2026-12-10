import { test, expect } from '@playwright/test';
import { loginAsRole, expectNoCriticalOrSeriousAxeViolations } from './support.js';

test.beforeEach(async ({ page }) => {
  await loginAsRole(page, 'admin');
});

test.describe('Admin journey', () => {
  test('opens the platform orders list and passes axe', async ({ page }) => {
    await page.goto('/admin/orders');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Đơn hàng toàn hệ thống' }),
    ).toBeVisible();
    await expect(page.locator('main#main-content')).toBeVisible();
    await expectNoCriticalOrSeriousAxeViolations(page, 'admin orders');
  });
});
