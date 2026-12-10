// Read-only startup schema verification (Slice 7, PAND-15).
//
// The web server used to ALTER/CREATE its schema on every boot. That DDL now
// lives in database/migrations/ (see 20261211_boot_ddl_catchup.sql) and is
// applied by `npm run db:migrate` as a pre-deploy step. At startup the server
// only SELECTs from information_schema: zero DDL, so concurrent boots are
// safe, and a database that skipped migrations fails fast with the fix.

export const REQUIRED_TABLES = [
  'home_page_settings',
  'vouchers',
  'customer_saved_vouchers',
  'customer_dismissed_vouchers',
  'voucher_redemptions',
  'payment_refunds',
  'order_checkout_idempotency',
  'uploaded_assets',
  'conversations',
  'chat_messages',
  'audit_logs',
  'registration_pending',
];

export const REQUIRED_COLUMNS = {
  users: ['suspension_expires_at', 'suspension_reason'],
  vouchers: ['restaurant_id', 'is_public'],
  orders: ['voucher_id', 'voucher_code_snapshot', 'delivering_at'],
  payments: ['gateway_reference', 'gateway_created_at'],
  restaurants: [
    'approved_at',
    'approved_by_admin_id',
    'rejection_reason',
    'bank_account_no',
    'bank_name',
    'bank_account_holder',
  ],
  reviews: ['menu_item_id', 'is_edited'],
  refresh_tokens: ['is_remembered'],
  payment_refunds: [
    'reconcile_attempts',
    'last_reconciled_at',
    'next_reconcile_at',
    'reconciled_by_admin_id',
    'reconcile_note',
  ],
  restaurant_address_change_requests: [
    'current_latitude',
    'current_longitude',
    'proposed_latitude',
    'proposed_longitude',
  ],
};

export const REQUIRED_INDEXES = {
  payments: ['uq_payments_gateway_reference'],
  reviews: ['unique_order_item'],
  wallet_transactions: ['uq_wallet_tx_reference'],
  payment_refunds: ['idx_payment_refunds_reconcile'],
};

export const REQUIRED_ENUM_VALUES = {
  'orders.status': ['payment_failed', 'expired'],
  'notifications.type': ['order_delivering', 'late_payment_requires_refund'],
};

export const SCHEMA_MIGRATE_HINT =
  'Run `npm run db:migrate` (pre-deploy step, see docs/RELEASE_RUNBOOK.md section 3) before starting the server.';

async function queryRows(queryable, sql, params) {
  const [rows] = await queryable.query(sql, params);
  return rows;
}

const norm = (value) => String(value).toLowerCase();

export async function collectMissingSchema(queryable) {
  const missing = [];

  const tableRows = await queryRows(
    queryable,
    "SELECT TABLE_NAME AS table_name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'",
  );
  // Normalize case: lower_case_table_names / driver casing must never cause
  // false negatives against the (lowercase) required names below.
  const existingTables = new Set(tableRows.map((row) => norm(row.table_name)));
  for (const table of REQUIRED_TABLES) {
    if (!existingTables.has(table)) missing.push(`table ${table}`);
  }

  const columnRows = await queryRows(
    queryable,
    'SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()',
  );
  const existingColumns = new Set(columnRows.map((row) => `${norm(row.table_name)}.${norm(row.column_name)}`));
  for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
    for (const column of columns) {
      if (!existingColumns.has(`${table}.${column}`)) missing.push(`column ${table}.${column}`);
    }
  }

  const indexRows = await queryRows(
    queryable,
    'SELECT TABLE_NAME AS table_name, INDEX_NAME AS index_name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE()',
  );
  const existingIndexes = new Set(indexRows.map((row) => `${norm(row.table_name)}.${norm(row.index_name)}`));
  for (const [table, indexes] of Object.entries(REQUIRED_INDEXES)) {
    for (const index of indexes) {
      if (!existingIndexes.has(`${table}.${index}`)) missing.push(`index ${table}.${index}`);
    }
  }

  for (const [qualified, values] of Object.entries(REQUIRED_ENUM_VALUES)) {
    const [table, column] = qualified.split('.');
    const rows = await queryRows(
      queryable,
      'SELECT COLUMN_TYPE AS column_type FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
      [table, column],
    );
    const columnType = norm(rows[0]?.column_type ?? '');
    for (const value of values) {
      if (!columnType.includes(`'${value}'`)) missing.push(`enum value ${qualified}='${value}'`);
    }
  }

  return missing;
}

export async function assertRequiredSchema(queryable) {
  const missing = await collectMissingSchema(queryable);
  if (missing.length > 0) {
    throw new Error(
      `[DB] Required schema is missing: ${missing.join(', ')}. ${SCHEMA_MIGRATE_HINT}`,
    );
  }
}
