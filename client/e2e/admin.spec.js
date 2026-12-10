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

    await page.goto('/admin/restaurants');
    await expect(page.getByRole('heading', { level: 1, name: 'Quán ăn & Đối tác' })).toBeVisible();
    await expectNoCriticalOrSeriousAxeViolations(page, 'admin restaurants');

    // Audit-log surface (Slice 6 reconciliation actions land here too).
    await page.goto('/admin/system?tab=logs');
    await expect(page.getByRole('tab', { name: 'Nhật ký hoạt động' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expectNoCriticalOrSeriousAxeViolations(page, 'admin system logs');
  });
});
