import { expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// Seeded demo accounts from database/nomnom.sql (password overridable for
// environments that rotate it, mirroring server smoke:roles).
export const DEMO_PASSWORD = process.env.NOMNOM_DEMO_PASSWORD || 'password123';

export const ACCOUNTS = {
  customer: 'khachhang@nomnom.local',
  merchant: 'nhahang@nomnom.local',
  admin: 'admin@nomnom.local',
};

const ORIGIN = (process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:4173').replace(/\/$/, '');

// Establish a session via the API (cookies land in the browser context).
// Per-test API login avoids reusing one refresh token across contexts:
// refresh tokens rotate on use and reuse revokes the session family, so a
// shared storageState breaks after the first boot. The app then silently
// refreshes from the cookie on the next navigation. UI login itself is
// covered separately in auth.spec.js via loginAs.
export async function loginAsRole(page, role) {
  const response = await page.request.post('/api/v1/auth/login', {
    data: { email: ACCOUNTS[role], password: DEMO_PASSWORD, rememberMe: true },
    headers: { Origin: ORIGIN },
  });
  expect(response.ok(), `${role} API login failed with ${response.status()}`).toBeTruthy();
}

// Real UI login (used by auth.spec.js to exercise the login form itself).
export async function loginAs(page, role) {
  await page.goto('/login');
  await page.getByPlaceholder('Email').fill(ACCOUNTS[role]);
  await page.getByPlaceholder('Mật khẩu').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login(\?|$)/, { timeout: 15_000 });
}

// WCAG 2.2 AA gate: fail on critical or serious violations only (the
// release acceptance bar); moderate/minor findings stay visible in the
// report but do not block. Rule IDs are listed in the failure message.
export async function expectNoCriticalOrSeriousAxeViolations(page, label) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const blocking = results.violations.filter(
    (violation) => violation.impact === 'critical' || violation.impact === 'serious',
  );
  expect(
    blocking,
    `${label}: critical/serious axe violations: ${blocking
      .map((v) => `${v.id} (${v.impact}, ${v.nodes.length} node(s))`)
      .join('; ')}`,
  ).toEqual([]);
  return results;
}
