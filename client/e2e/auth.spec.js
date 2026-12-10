import { test, expect } from '@playwright/test';
import { loginAs, expectNoCriticalOrSeriousAxeViolations } from './support.js';

test.describe('Login', () => {
  test('renders the form with landmarks and passes axe', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { level: 1, name: 'Đăng nhập' })).toBeVisible();
    await expect(page.locator('main#main-content')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Bỏ qua tới nội dung chính' })).toBeAttached();
    await expect(page.getByPlaceholder('Email')).toBeVisible();
    await expectNoCriticalOrSeriousAxeViolations(page, 'login');
  });

  test('customer login lands on the customer home', async ({ page }) => {
    await loginAs(page, 'customer');
    await expect(page).toHaveURL(/\/app\/?$/);
    await expect(page.getByRole('main')).toBeVisible();
  });

  test('merchant login lands on the merchant dashboard', async ({ page }) => {
    await loginAs(page, 'merchant');
    await expect(page).toHaveURL(/\/merchant\/?$/);
    await expect(page.getByRole('heading', { level: 1, name: /Bảng điều khiển/ })).toBeVisible();
  });

  test('admin login lands on the admin overview', async ({ page }) => {
    await loginAs(page, 'admin');
    await expect(page).toHaveURL(/\/admin\/?$/);
    await expect(page.getByRole('heading', { level: 1, name: /Nền tảng/ })).toBeVisible();
  });
});
