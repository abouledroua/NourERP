// Student debt rules.
//
// A tuition receipt stores the debt LEFT AFTER that payment. When a fee is paid
// in installments, each later receipt continues the previous one, e.g.
//   fee 15 500: paid 2 000 -> 13 500 left, paid 2 000 -> 11 500 left, paid 11 500 -> 0 left
// Only the LAST receipt of such a chain is the current debt; earlier ones are
// marked `superseded_by` (the id of the receipt that continued them).
// Receipts with an impossible placeholder amount (imported as 99 999 999.99)
// are marked `debt_excluded` and not counted until someone corrects them.
import { query } from '../config/db.js';
import { groupDebtSql } from './groupBilling.js';

const TOL = 0.01;
export const PLACEHOLDER_AMOUNT = 99999999; // DECIMAL(10,2) max ~ 99 999 999.99

// SQL condition for receipts that count as debt (alias = payments table alias)
export const openTuitionCondition = (alias = '') => {
  const p = alias ? `${alias}.` : '';
  return `${p}superseded_by IS NULL AND ${p}debt_excluded = 0 AND ${p}voided_at IS NULL`;
};

// SQL expression: current total debt of student `studentRef` (e.g. "s.id"):
// old-style receipts + group charges due (see groupBilling.js) + store sales
export const studentDebtSql = (studentRef = 's.id') => `(
  IFNULL((SELECT SUM(pd.remaining_debt) FROM payments pd WHERE pd.student_id = ${studentRef} AND ${openTuitionCondition('pd')}), 0) +
  ${groupDebtSql(studentRef)} +
  IFNULL((SELECT SUM(sd.remaining_debt) FROM product_sales sd WHERE sd.student_id = ${studentRef} AND sd.voided_at IS NULL), 0)
)`;

// Voided receipts/invoices are kept (for the audit trail and so numbers are never reused)
export async function ensureVoidColumns() {
  for (const table of ['payments', 'product_sales']) {
    const cols = await query(`SHOW COLUMNS FROM ${table} WHERE Field = 'voided_at'`);
    if (cols.length === 0) {
      await query(`ALTER TABLE ${table}
        ADD COLUMN voided_at DATETIME NULL,
        ADD COLUMN voided_by INT NULL,
        ADD COLUMN void_reason VARCHAR(255) NULL,
        ADD INDEX idx_${table}_voided (voided_at)`);
      console.log(`[STARTUP-CHECK] Added void columns to '${table}'.`);
    }
  }
}

export async function ensureDebtColumns() {
  const cols = await query("SHOW COLUMNS FROM payments WHERE Field IN ('superseded_by', 'debt_excluded')");
  const have = new Set(cols.map(c => c.Field));
  if (!have.has('superseded_by')) {
    await query('ALTER TABLE payments ADD COLUMN superseded_by INT NULL AFTER remaining_debt, ADD INDEX idx_payment_superseded (superseded_by)');
    console.log("[STARTUP-CHECK] Added column 'superseded_by' to 'payments'.");
  }
  if (!have.has('debt_excluded')) {
    await query('ALTER TABLE payments ADD COLUMN debt_excluded TINYINT(1) NOT NULL DEFAULT 0 AFTER superseded_by');
    console.log("[STARTUP-CHECK] Added column 'debt_excluded' to 'payments'.");
  }
}

const isPlaceholder = (r) => Number(r.amount_due) >= PLACEHOLDER_AMOUNT || Number(r.remaining_debt) >= PLACEHOLDER_AMOUNT;

// rows must be ordered by student_id, fee_type_id, payment_date, id
export function linkChains(rows) {
  const supersededBy = new Map(); // receipt id -> id of the receipt continuing it
  const excluded = new Set();
  let prev = null;
  for (const r of rows) {
    if (isPlaceholder(r)) {
      excluded.add(r.id);
      continue; // a placeholder never starts or continues a chain
    }
    const sameGroup = prev && prev.student_id === r.student_id && prev.fee_type_id === r.fee_type_id;
    const prevRem = sameGroup ? Number(prev.remaining_debt) : 0;
    const continues = sameGroup && prevRem > TOL &&
      Math.abs(prevRem - Number(r.amount_paid) - Number(r.remaining_debt)) <= TOL;
    if (continues) supersededBy.set(prev.id, r.id);
    prev = r;
  }
  return { supersededBy, excluded };
}

async function totals() {
  const [row] = await query(`
    SELECT COUNT(*) AS students_with_debt, IFNULL(SUM(d), 0) AS total_debt FROM (
      SELECT s.id, ${studentDebtSql('s.id')} AS d FROM students s
    ) x WHERE d > ${TOL}`);
  return { students_with_debt: Number(row.students_with_debt), total_debt: Number(row.total_debt) };
}

async function applyFlags(rows, { supersededBy, excluded }) {
  const ids = rows.map(r => r.id);
  for (let i = 0; i < ids.length; i += 2000) {
    const chunk = ids.slice(i, i + 2000);
    await query(`UPDATE payments SET superseded_by = NULL, debt_excluded = 0 WHERE id IN (${chunk.map(() => '?').join(',')})`, chunk);
  }
  const pairs = [...supersededBy.entries()];
  for (let i = 0; i < pairs.length; i += 1000) {
    const chunk = pairs.slice(i, i + 1000);
    await query(
      `UPDATE payments SET superseded_by = CASE id ${chunk.map(() => 'WHEN ? THEN ?').join(' ')} END
       WHERE id IN (${chunk.map(() => '?').join(',')})`,
      [...chunk.flat(), ...chunk.map(([id]) => id)]
    );
  }
  const ex = [...excluded];
  for (let i = 0; i < ex.length; i += 2000) {
    const chunk = ex.slice(i, i + 2000);
    await query(`UPDATE payments SET debt_excluded = 1 WHERE id IN (${chunk.map(() => '?').join(',')})`, chunk);
  }
}

const loadRows = (studentIds) => query(
  `SELECT id, student_id, fee_type_id, amount_due, amount_paid, remaining_debt, payment_date
   FROM payments WHERE voided_at IS NULL AND is_group_payment = 0 ${studentIds ? `AND student_id IN (${studentIds.map(() => '?').join(',')})` : ''}
   ORDER BY student_id, fee_type_id, payment_date, id`,
  studentIds || []
);

// Re-link one or a few students (after a receipt is created or voided)
export async function relinkStudents(studentIds) {
  const ids = [...new Set(studentIds.filter(Boolean).map(Number))];
  if (ids.length === 0) return;
  const rows = await loadRows(ids);
  await applyFlags(rows, linkChains(rows));
}

// Recalculate every student's debt; returns a before/after report
export async function recalculateAllDebts() {
  const before = await totals();
  const rows = await loadRows(null);
  const links = linkChains(rows);
  await applyFlags(rows, links);
  const after = await totals();

  const excludedReceipts = links.excluded.size === 0 ? [] : await query(
    `SELECT p.id, p.receipt_number, p.student_id, p.amount_due, p.amount_paid, p.remaining_debt, p.payment_date,
            s.matricule, s.first_name_ar, s.last_name_ar, s.first_name_en, s.last_name_en
     FROM payments p JOIN students s ON s.id = p.student_id
     WHERE p.debt_excluded = 1 AND p.voided_at IS NULL ORDER BY p.student_id, p.payment_date, p.id`
  );

  return {
    receipts_checked: rows.length,
    receipts_superseded: links.supersededBy.size,
    receipts_excluded: links.excluded.size,
    before,
    after,
    excluded_receipts: excludedReceipts
  };
}
