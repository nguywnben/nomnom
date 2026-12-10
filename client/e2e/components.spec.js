import { test, expect } from '@playwright/test';
import { loginAsRole } from './support.js';

// Targeted WCAG pattern checks beyond the axe sweeps: drawer dialog focus
// management (WCAG 2.4.3 / 2.4.7, 4.1.2) and tabs↔panel wiring (4.1.2).
test.describe('Drawer dialog (merchant mobile nav)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ page }) => {
    await loginAsRole(page, 'merchant');
  });

  test('opens as a modal dialog, traps initial focus inside, closes on Escape', async ({ page }) => {
    await page.goto('/merchant/orders');

    await page.getByRole('button', { name: 'Mở danh mục' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');

    const focusInsideDialog = await page.evaluate(() => {
      const active = document.activeElement;
      return Boolean(active?.closest?.('[role="dialog"]'));
    });
    expect(focusInsideDialog).toBe(true);

    // Focus trap: Tab from the last control wraps to the first.
    const wrapped = await page.evaluate(async () => {
      const panel = document.querySelector('[role="dialog"]');
      const focusables = [...panel.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])')]
        .filter((el) => el.offsetParent !== null);
      focusables[focusables.length - 1]?.focus();
      return true;
    });
    expect(wrapped).toBe(true);
    await page.keyboard.press('Tab');
    const focusWrappedToFirst = await page.evaluate(() => {
      const panel = document.querySelector('[role="dialog"]');
      const focusables = [...panel.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])')]
        .filter((el) => el.offsetParent !== null);
      return document.activeElement === focusables[0];
    });
    expect(focusWrappedToFirst).toBe(true);

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    // Focus restored to the invoker.
    await expect(page.getByRole('button', { name: 'Mở danh mục' })).toBeFocused();
  });
});

test.describe('Tabs panel wiring (admin content)', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsRole(page, 'admin');
  });

  test('selected tab controls its panel and the inactive panel stays hidden in the DOM', async ({ page }) => {
    await page.goto('/admin/content');

    const cuisinesTab = page.getByRole('tab', { name: 'Loại hình ẩm thực' });
    await expect(cuisinesTab).toBeVisible();
    await cuisinesTab.click();

    await expect(cuisinesTab).toHaveAttribute('aria-selected', 'true');
    const panelId = await cuisinesTab.getAttribute('aria-controls');
    expect(panelId).toBeTruthy();

    const activePanel = page.locator(`#${panelId}`);
    await expect(activePanel).toBeVisible();
    await expect(activePanel).toHaveAttribute('role', 'tabpanel');

    // The other panel remains mounted but hidden so its tab's
    // aria-controls reference always resolves.
    const homeTab = page.getByRole('tab', { name: 'Bố cục trang chủ' });
    const homePanelId = await homeTab.getAttribute('aria-controls');
    expect(homePanelId).toBeTruthy();
    await expect(page.locator(`#${homePanelId}`)).toBeAttached();
    await expect(page.locator(`#${homePanelId}`)).toBeHidden();
  });
});
