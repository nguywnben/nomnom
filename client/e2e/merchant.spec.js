import { test, expect } from '@playwright/test';
import { loginAsRole, expectNoCriticalOrSeriousAxeViolations } from './support.js';

test.beforeEach(async ({ page }) => {
  await loginAsRole(page, 'merchant');
});

test.describe('Merchant journey', () => {
  test('advances a live order, opens its print receipt, then opens the wallet', async ({ page }) => {
    await page.goto('/merchant/orders');
    await expect(page.getByRole('heading', { level: 1, name: /Đơn hàng/ })).toBeVisible();
    await expect(page.locator('main#main-content')).toBeVisible();
    await expectNoCriticalOrSeriousAxeViolations(page, 'merchant orders');

    // Status actions only render for today's board. In a full-suite run the
    // customer journey has just placed a COD order for this restaurant, so
    // advancing it here exercises the real transition; standalone runs skip
    // to the receipt interaction below.
    const actionButton = page
      .getByRole('button', { name: /^(Nhận đơn|Bắt đầu nấu|Sẵn sàng giao|Bắt đầu giao)$/ })
      .first();
    await actionButton.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => null);
    if (await actionButton.isVisible()) {
      await actionButton.click();
      await expect(page.locator('[role="status"][aria-live="polite"]')).toContainText('Đã cập nhật đơn', {
        timeout: 10_000,
      });
    }

    // Seeded orders are dated 2026-09-01; open the board for that date and
    // open the first order's print receipt (order-detail surface).
    await page.locator('input[type="date"]').fill('2026-09-01');
    const printButton = page.getByRole('button', { name: 'In phiếu' }).first();
    await expect(printButton).toBeVisible({ timeout: 15_000 });
    const [popup] = await Promise.all([page.waitForEvent('popup'), printButton.click()]);
    await expect(popup.getByRole('heading', { name: /Phiếu chế biến/ })).toBeVisible({
      timeout: 10_000,
    });
    await popup.close();

    await page.goto('/merchant/wallet');
    await expect(page.getByRole('heading', { level: 1, name: /Ví Doanh thu/ })).toBeVisible();
    await expectNoCriticalOrSeriousAxeViolations(page, 'merchant wallet');
  });
});
