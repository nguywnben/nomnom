import assert from 'node:assert/strict';
import test from 'node:test';

import {
  REQUIRED_COLUMNS,
  REQUIRED_ENUM_VALUES,
  REQUIRED_INDEXES,
  REQUIRED_TABLES,
  SCHEMA_MIGRATE_HINT,
  assertRequiredSchema,
  collectMissingSchema,
} from './schemaCheck.js';

function stubQueryable({ missingTables = [], missingColumns = [], missingIndexes = [], enumTypes = {}, uppercase = false } = {}) {
  const shout = (value) => (uppercase ? String(value).toUpperCase() : value);
  const missingTableSet = new Set(missingTables);
  const missingColumnSet = new Set(missingColumns);
  const missingIndexSet = new Set(missingIndexes);
  const queries = [];
  return {
    queries,
    async query(sql, params) {
      queries.push(sql);
      if (sql.includes('FROM information_schema.TABLES')) {
        return [REQUIRED_TABLES.filter((t) => !missingTableSet.has(t)).map((t) => ({ table_name: shout(t) }))];
      }
      if (sql.includes('FROM information_schema.STATISTICS')) {
        const rows = [];
        for (const [table, indexes] of Object.entries(REQUIRED_INDEXES)) {
          for (const index_name of indexes) {
            if (!missingIndexSet.has(`${table}.${index_name}`)) rows.push({ table_name: shout(table), index_name: shout(index_name) });
          }
        }
        return [rows];
      }
      if (sql.includes('COLUMN_TYPE')) {
        const [table, column] = params;
        const type = enumTypes[`${table}.${column}`] ?? '';
        return [type ? [{ column_type: type }] : []];
      }
      if (sql.includes('FROM information_schema.COLUMNS')) {
        const rows = [];
        for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
          for (const column_name of columns) {
            if (!missingColumnSet.has(`${table}.${column_name}`)) rows.push({ table_name: shout(table), column_name: shout(column_name) });
          }
        }
        return [rows];
      }
      throw new Error(`Unexpected SQL in stub: ${sql}`);
    },
  };
}

const FULL_ENUMS = {
  'orders.status': "enum('pending_payment','payment_failed','placed','delivering','expired')",
  'notifications.type': "enum('order_delivering','late_payment_requires_refund','system')",
};

test('collectMissingSchema returns nothing when the schema is complete', async () => {
  const missing = await collectMissingSchema(stubQueryable({ enumTypes: FULL_ENUMS }));
  assert.deepEqual(missing, []);
});

test('collectMissingSchema is case-insensitive for information_schema names', async () => {
  const missing = await collectMissingSchema(stubQueryable({ uppercase: true, enumTypes: FULL_ENUMS }));
  assert.deepEqual(missing, []);
});

test('collectMissingSchema reports missing tables, columns, indexes and enum values', async () => {
  const missing = await collectMissingSchema(stubQueryable({
    missingTables: ['payment_refunds'],
    missingColumns: ['orders.delivering_at', 'users.suspension_reason'],
    missingIndexes: ['wallet_transactions.uq_wallet_tx_reference'],
    enumTypes: { 'orders.status': "enum('placed')", 'notifications.type': "enum('system')" },
  }));
  assert.deepEqual(missing, [
    'table payment_refunds',
    'column users.suspension_reason',
    'column orders.delivering_at',
    'index wallet_transactions.uq_wallet_tx_reference',
    "enum value orders.status='payment_failed'",
    "enum value orders.status='expired'",
    "enum value notifications.type='order_delivering'",
    "enum value notifications.type='late_payment_requires_refund'",
  ]);
  // Every required enum value is covered by the expectations above.
  for (const values of Object.values(REQUIRED_ENUM_VALUES)) {
    for (const value of values) {
      assert.ok(missing.some((entry) => entry.includes(`='${value}'`)));
    }
  }
});

test('assertRequiredSchema throws an actionable error naming db:migrate', async () => {
  await assert.rejects(
    () => assertRequiredSchema(stubQueryable({
      missingColumns: ['orders.delivering_at'],
      enumTypes: FULL_ENUMS,
    })),
    (error) => {
      assert.match(error.message, /orders\.delivering_at/);
      assert.ok(error.message.includes(SCHEMA_MIGRATE_HINT));
      assert.match(error.message, /npm run db:migrate/);
      return true;
    },
  );
});

test('assertRequiredSchema only issues read-only information_schema SELECTs', async () => {
  const stub = stubQueryable({ enumTypes: FULL_ENUMS });
  await assertRequiredSchema(stub);
  assert.ok(stub.queries.length >= 4);
  for (const sql of stub.queries) {
    assert.match(sql, /^\s*SELECT\b/i);
    assert.doesNotMatch(sql, /\b(ALTER|CREATE|DROP|INSERT|UPDATE|DELETE)\b/i);
  }
});
