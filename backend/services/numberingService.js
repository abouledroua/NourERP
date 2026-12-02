// Document numbers (receipts, vouchers, invoices) from a per-prefix, per-year
// counter. Replaces "COUNT(rows) + 1", which reused numbers after a delete and
// could hand the same number to two cashiers at once.
//   REC-2026-0001, CSH-2026-0001, POS-2026-0001, STL-2026-0001
import { getPool, query } from '../config/db.js';

// prefix -> table/column holding issued numbers (used to seed the counter)
const SOURCES = {
  REC: ['payments', 'receipt_number'],
  CSH: ['cash_transactions', 'voucher_number'],
  POS: ['product_sales', 'invoice_number'],
  STL: ['product_sale_payments', 'receipt_number']
};

export async function ensureSequenceTable() {
  await query(`
    CREATE TABLE IF NOT EXISTS document_sequences (
      prefix VARCHAR(10) NOT NULL,
      year INT NOT NULL,
      last_value INT NOT NULL DEFAULT 0,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (prefix, year)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

// Highest number already issued for prefix-year (so the counter never goes backwards)
async function issuedMax(db, prefix, year, source) {
  const src = source || SOURCES[prefix];
  if (!src) return 0;
  const [table, col] = src;
  const [rows] = await db.query(
    `SELECT IFNULL(MAX(CAST(SUBSTRING_INDEX(${col}, '-', -1) AS UNSIGNED)), 0) AS mx
     FROM ${table} WHERE ${col} LIKE ?`,
    [`${prefix}-${year}-%`]
  );
  return Number(rows[0].mx) || 0;
}

const format = (prefix, year, n) => `${prefix}-${year}-${String(n).padStart(4, '0')}`;

// Returns the next number. Pass `conn` (from executeTransaction) to stay in the
// caller's transaction; otherwise a pooled connection is used. `source` =
// [table, column] for prefixes not listed in SOURCES (e.g. student codes).
export async function nextDocumentNumber(prefix, year = new Date().getFullYear(), conn = null, source = null) {
  const pool = conn ? null : await getPool();
  const db = conn || await pool.getConnection();
  try {
    const seed = await issuedMax(db, prefix, year, source);
    // create the counter on first use; never let it fall below what was issued
    await db.query(
      `INSERT INTO document_sequences (prefix, year, last_value) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE last_value = GREATEST(last_value, VALUES(last_value))`,
      [prefix, year, seed]
    );
    // atomic increment; LAST_INSERT_ID(expr) is per-connection, so no race
    await db.query(
      'UPDATE document_sequences SET last_value = LAST_INSERT_ID(last_value + 1) WHERE prefix = ? AND year = ?',
      [prefix, year]
    );
    const [rows] = await db.query('SELECT LAST_INSERT_ID() AS n');
    return format(prefix, year, Number(rows[0].n));
  } finally {
    if (!conn) db.release();
  }
}
