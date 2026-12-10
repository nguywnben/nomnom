import assert from 'node:assert/strict';
import test from 'node:test';

import { findDriverBlockers } from './preflight-drop-driver.mjs';

test('findDriverBlockers: all-zero counts (pre-migration clean database) pass', () => {
  const counts = {
    'driver_profiles rows': 0,
    'driver_assignments rows': 0,
    'orders.driver_id NOT NULL': 0,
    'orders.driver_earning <> 0': 0,
    "users.primary_role = 'driver'": 0,
    "user_roles.role = 'driver'": 0,
    "wallets.owner_type = 'driver'": 0,
    "order_status_logs.changed_by_role = 'driver'": 0,
    "orders.cancelled_by_role = 'driver'": 0,
  };
  assert.deepEqual(findDriverBlockers(counts), []);
});

test('findDriverBlockers: absent objects (null, already dropped) are not blockers', () => {
  const counts = {
    'driver_profiles rows': null,
    'driver_assignments rows': null,
    'orders.driver_id NOT NULL': null,
    'orders.driver_earning <> 0': null,
    "users.primary_role = 'driver'": 0,
  };
  assert.deepEqual(findDriverBlockers(counts), []);
});

test('findDriverBlockers: any positive count blocks, with check names preserved', () => {
  const counts = {
    'driver_profiles rows': 2,
    'orders.driver_earning <> 0': 0,
    "wallets.owner_type = 'driver'": 1,
  };
  assert.deepEqual(findDriverBlockers(counts), [
    { check: 'driver_profiles rows', count: 2 },
    { check: "wallets.owner_type = 'driver'", count: 1 },
  ]);
});
