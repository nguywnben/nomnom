import { test, expect } from '@playwright/test';
import { expectNoCriticalOrSeriousAxeViolations } from './support.js';

// Journey and axe share one test per spec on purpose: the API rate-limits
// auth calls per IP (60/5min), and every fresh page load boots a silent
// refresh. Fewer, longer journeys keep the suite well under the limit.
test.describe('Landing', () => {
  test('renders hero, main landmark, skip link, persistent live region, and passes axe', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.locator('main#main-content')).toBeVisible();

    // Skip link is visually hidden until focused but present in the a11y tree.
    const skipLink = page.getByRole('link', { name: 'Bỏ qua tới nội dung chính' });
    await expect(skipLink).toHaveAttribute('href', '#main-content');

    // The aria-live region exists in the DOM even with zero toasts, so the
    // next announcement is reliably delivered.
    await expect(page.locator('[role="status"][aria-live="polite"]')).toBeAttached();

    await expectNoCriticalOrSeriousAxeViolations(page, 'landing');
  });
});
