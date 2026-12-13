// Groups: types, membership history, monthly lists and dated sessions.
//
// Group types (classes.group_type)
//   REGULAR : fixed weekly timetable; billed (classes.pricing_type) by month, by session, by hour,
//             or by block: BLOCK_HOURS / BLOCK_SESSIONS = one price for every `block_size` hours /
//             sessions studied. A block ends at the session that reaches its size (extra hours are
//             dropped) and the next block opens at once; a block may run across several months.
//   SESSION : sessions are scheduled one by one on dates (group_sessions); each session is billed,
//             by session or by hour; there are no months in its billing
//
// Membership history
//   group_membership_events : every join / stop / transfer / rejoin, never edited or deleted
//   group_months            : one list per group per month (OPEN = current month, CLOSED = past)
//   group_month_students    : the students of that month with their status (ACTIVE / STOPPED /
//                             TRANSFERRED), how they arrived (carried, joined, rejoined, transferred in)
//                             and, when they left, the date, reason and destination group.
// Periods: group_months holds one row per period of a group. A period is a calendar month
// (period_type MONTH, key 'YYYY-MM') or, for groups billed by block, a numbered block (period_type
// BLOCK, key 'B000012' = block 12, with its start / end dates and how many hours or sessions are done).
// The `month` columns of group_months / group_month_students / student_charges.period_month hold that key.
// At the end of a month (or of a block) every group that is not stopped or archived gets the next
// period's list and every student still ACTIVE is carried into it.
// Reductions apply to the student's first period only (group_month_students.first_reduction, on the
// row of the period they joined); a lasting discount is a lower price for the student
// (student_enrollments.payment_amount). student_enrollments stays the "current state" used
// by the rest of the app (ACTIVE = in the group now).
import { query } from '../config/db.js';

export const LEAVE_REASONS = ['MOVED', 'FINANCIAL', 'SCHEDULE', 'LEVEL', 'HEALTH', 'NO_SHOW', 'OTHER'];

// ---------------------------------------------------------------- dates
const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => ymd(new Date());
export const monthOf = (date) => String(date).slice(0, 7);
export const currentMonth = () => monthOf(today());
export const firstDay = (month) => `${month}-01`;
export const lastDay = (month) => {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${pad(new Date(y, m, 0).getDate())}`;
};
export const addMonths = (month, n) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
};
export const isMonth = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || ''));
// A real calendar date in YYYY-MM-DD (Date.parse alone accepts 2027-02-30 and rolls it over)
export const isDate = (v) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || ''));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};
export function monthsBetween(from, to) {
  const out = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}
const dateOrToday = (d) => (isDate(d) ? String(d).slice(0, 10) : today());

// ---------------------------------------------------------------- schema
async function hasColumn(table, column) {
  const rows = await query(`SHOW COLUMNS FROM ${table} LIKE ?`, [column]);
  return rows[0] || null;
}

export async function ensureGroupTables() {
  if (!(await hasColumn('classes', 'group_type'))) {
    await query("ALTER TABLE classes ADD COLUMN group_type ENUM('REGULAR', 'SESSION') NOT NULL DEFAULT 'REGULAR' AFTER pricing_value");
    console.log("[STARTUP-CHECK] Added column 'group_type' to 'classes'.");
  }
  if (!(await hasColumn('classes', 'auto_billing'))) {
    // automatic charges (months / sessions). Off for the groups that existed before this feature:
    // their price type was never checked (most say "by session" with a whole-course price), so they
    // keep being collected by hand until someone checks the group and turns it on.
    await query('ALTER TABLE classes ADD COLUMN auto_billing TINYINT(1) NOT NULL DEFAULT 1 AFTER group_type');
    await query('UPDATE classes SET auto_billing = 0');
    console.log("[STARTUP-CHECK] Added column 'auto_billing' to 'classes' (off for existing groups).");
  }
  const enr = await hasColumn('student_enrollments', 'enrollment_status');
  if (enr && !String(enr.Type).includes("'STOPPED'")) {
    await query(`ALTER TABLE student_enrollments MODIFY enrollment_status
      ENUM('ACTIVE', 'PROMOTED', 'RETAINED', 'TRANSFERRED', 'GRADUATED', 'STOPPED') DEFAULT 'ACTIVE'`);
    console.log("[STARTUP-CHECK] Added 'STOPPED' to student_enrollments.enrollment_status.");
  }
  const pt = await hasColumn('classes', 'pricing_type');
  if (pt && !String(pt.Type).includes("'BLOCK_HOURS'")) {
    await query(`ALTER TABLE classes MODIFY pricing_type
      ENUM('MONTH_BASED', 'SESSION_BASED', 'HOUR_BASED', 'BLOCK_HOURS', 'BLOCK_SESSIONS') DEFAULT 'MONTH_BASED'`);
    console.log("[STARTUP-CHECK] Added block billing types to classes.pricing_type.");
  }
  if (!(await hasColumn('classes', 'block_size'))) {
    // hours (BLOCK_HOURS) or sessions (BLOCK_SESSIONS) in one paid block
    await query('ALTER TABLE classes ADD COLUMN block_size DECIMAL(6,2) NULL AFTER pricing_value');
    console.log("[STARTUP-CHECK] Added column 'block_size' to 'classes'.");
  }
  if (!(await hasColumn('payments', 'is_group_payment'))) {
    // receipts paid against group charges (their debt lives in student_charges, not remaining_debt)
    await query('ALTER TABLE payments ADD COLUMN is_group_payment TINYINT(1) NOT NULL DEFAULT 0');
    console.log("[STARTUP-CHECK] Added column 'is_group_payment' to 'payments'.");
  }

  await query(`
    CREATE TABLE IF NOT EXISTS group_membership_events (
      id INT AUTO_INCREMENT PRIMARY KEY,
      student_id INT NOT NULL,
      class_id INT NOT NULL,
      event_type ENUM('JOINED', 'REJOINED', 'STOPPED', 'TRANSFERRED_OUT', 'TRANSFERRED_IN') NOT NULL,
      event_date DATE NOT NULL,
      reason VARCHAR(30) NULL,
      note VARCHAR(255) NULL,
      related_class_id INT NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE,
      INDEX idx_gme_student (student_id, event_date),
      INDEX idx_gme_class (class_id, event_date)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await query(`
    CREATE TABLE IF NOT EXISTS group_months (
      id INT AUTO_INCREMENT PRIMARY KEY,
      class_id INT NOT NULL,
      month CHAR(7) NOT NULL,
      status ENUM('OPEN', 'CLOSED') NOT NULL DEFAULT 'OPEN',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      closed_at DATETIME NULL,
      FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE,
      UNIQUE KEY uk_group_month (class_id, month)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await query(`
    CREATE TABLE IF NOT EXISTS group_month_students (
      id INT AUTO_INCREMENT PRIMARY KEY,
      class_id INT NOT NULL,
      month CHAR(7) NOT NULL,
      student_id INT NOT NULL,
      status ENUM('ACTIVE', 'STOPPED', 'TRANSFERRED') NOT NULL DEFAULT 'ACTIVE',
      join_type ENUM('CARRIED', 'JOINED', 'REJOINED', 'TRANSFERRED_IN') NOT NULL DEFAULT 'CARRIED',
      joined_date DATE NULL,
      from_class_id INT NULL,
      left_date DATE NULL,
      leave_reason VARCHAR(30) NULL,
      leave_note VARCHAR(255) NULL,
      to_class_id INT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      UNIQUE KEY uk_gms (class_id, month, student_id),
      INDEX idx_gms_student (student_id, month)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await query(`
    CREATE TABLE IF NOT EXISTS group_sessions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      class_id INT NOT NULL,
      session_date DATE NOT NULL,
      start_time TIME NULL,
      hours DECIMAL(5,2) NOT NULL DEFAULT 1.00,
      teacher_id INT NULL,
      room VARCHAR(50) NULL,
      status ENUM('PLANNED', 'DONE', 'CANCELLED') NOT NULL DEFAULT 'PLANNED',
      source ENUM('MANUAL', 'TIMETABLE') NOT NULL DEFAULT 'MANUAL',
      slot_key VARCHAR(20) NULL,
      notes VARCHAR(255) NULL,
      charged_at DATETIME NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE,
      FOREIGN KEY (teacher_id) REFERENCES teachers(id) ON DELETE SET NULL,
      UNIQUE KEY uk_group_session_slot (class_id, session_date, slot_key),
      INDEX idx_gs_date (session_date)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await query(`
    CREATE TABLE IF NOT EXISTS student_charges (
      id INT AUTO_INCREMENT PRIMARY KEY,
      student_id INT NOT NULL,
      class_id INT NOT NULL,
      charge_type ENUM('MONTH', 'SESSION') NOT NULL,
      period_month CHAR(7) NULL,
      session_id INT NULL,
      hours DECIMAL(5,2) NULL,
      amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
      reduction DECIMAL(10,2) NOT NULL DEFAULT 0.00,
      due_date DATE NOT NULL,
      status ENUM('ACTIVE', 'CANCELLED') NOT NULL DEFAULT 'ACTIVE',
      cancel_reason VARCHAR(255) NULL,
      cancelled_by INT NULL,
      cancelled_at DATETIME NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE,
      FOREIGN KEY (session_id) REFERENCES group_sessions(id) ON DELETE CASCADE,
      UNIQUE KEY uk_charge_month (student_id, class_id, period_month),
      UNIQUE KEY uk_charge_session (student_id, session_id),
      INDEX idx_charge_due (student_id, due_date)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await query(`
    CREATE TABLE IF NOT EXISTS payment_allocations (
      id INT AUTO_INCREMENT PRIMARY KEY,
      payment_id INT NOT NULL,
      charge_id INT NOT NULL,
      amount DECIMAL(10,2) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE,
      FOREIGN KEY (charge_id) REFERENCES student_charges(id) ON DELETE CASCADE,
      INDEX idx_alloc_charge (charge_id),
      INDEX idx_alloc_payment (payment_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // ---- blocks and first-period reductions
  if (!(await hasColumn('group_months', 'period_type'))) {
    await query(`ALTER TABLE group_months
      ADD COLUMN period_type ENUM('MONTH', 'BLOCK') NOT NULL DEFAULT 'MONTH' AFTER month,
      ADD COLUMN block_no INT NULL AFTER period_type,
      ADD COLUMN opened_on DATE NULL AFTER block_no,
      ADD COLUMN start_date DATE NULL AFTER opened_on,
      ADD COLUMN end_date DATE NULL AFTER start_date,
      ADD COLUMN block_size DECIMAL(6,2) NULL AFTER end_date,
      ADD COLUMN block_done DECIMAL(7,2) NOT NULL DEFAULT 0 AFTER block_size`);
    console.log("[STARTUP-CHECK] Added block columns to 'group_months'.");
  }
  if (!(await hasColumn('group_month_students', 'first_reduction'))) {
    await query('ALTER TABLE group_month_students ADD COLUMN first_reduction DECIMAL(10,2) NOT NULL DEFAULT 0 AFTER to_class_id');
    console.log("[STARTUP-CHECK] Added column 'first_reduction' to 'group_month_students'.");
  }
  if (!(await hasColumn('group_sessions', 'period_key'))) {
    // the block a held session was counted in
    await query('ALTER TABLE group_sessions ADD COLUMN period_key CHAR(7) NULL AFTER charged_at, ADD INDEX idx_gs_period (class_id, period_key)');
    console.log("[STARTUP-CHECK] Added column 'period_key' to 'group_sessions'.");
  }
  // attendance: one mark per student, group and day (a student can have two groups the same day)
  const attKey = await query("SHOW INDEX FROM attendance WHERE Key_name = 'uk_student_date'");
  if (attKey.length === 2) {
    await query('ALTER TABLE attendance DROP INDEX uk_student_date, ADD UNIQUE KEY uk_student_date (student_id, date, class_id)');
    console.log("[STARTUP-CHECK] Attendance is now kept per student, group and day.");
  }
  const ct = await hasColumn('student_charges', 'charge_type');
  if (ct && !String(ct.Type).includes("'BLOCK'")) {
    await query("ALTER TABLE student_charges MODIFY charge_type ENUM('MONTH', 'SESSION', 'BLOCK') NOT NULL");
    console.log("[STARTUP-CHECK] Added 'BLOCK' to student_charges.charge_type.");
  }

  await ensureBillingStart();
}

// Automatic month charges and sessions generated from weekly timetables start at this month.
// Set once, at the first start after this feature was installed: the next month, because the
// current month was already collected the old way (the cashier can still add it by hand).
async function ensureBillingStart() {
  const rows = await query("SELECT key_value FROM school_settings WHERE key_name = 'group_billing_start'");
  if (rows.length === 0) {
    await query(
      "INSERT INTO school_settings (key_name, key_value, description) VALUES ('group_billing_start', ?, 'First month of automatic group charges (YYYY-MM)')",
      [addMonths(currentMonth(), 1)]
    );
  }
}

export async function getBillingStart() {
  const rows = await query("SELECT key_value FROM school_settings WHERE key_name = 'group_billing_start'");
  const v = rows[0]?.key_value;
  return isMonth(v) ? v : addMonths(currentMonth(), 1);
}

// ---------------------------------------------------------------- periods (months / blocks)
const RUNNING = ['ACTIVE', 'PENDING'];
const TOL = 0.005;
export const BLOCK_TYPES = ['BLOCK_HOURS', 'BLOCK_SESSIONS'];
export const isBlockPricing = (pricingType) => BLOCK_TYPES.includes(pricingType);
export const blockKey = (n) => `B${String(n).padStart(6, '0')}`;
export const isBlockKey = (v) => /^B\d{6}$/.test(String(v || ''));
export const isPeriodKey = (v) => isMonth(v) || isBlockKey(v);
export const BLOCK_NOT_OPEN_DUE = '2099-12-31'; // due date of a block paid in advance, until it opens

async function groupInfo(classId) {
  const [c] = await query('SELECT id, status, pricing_type, block_size FROM classes WHERE id = ?', [classId]);
  return c || null;
}

async function openMonth(classId, month) {
  await query(
    `INSERT INTO group_months (class_id, month, period_type, status) VALUES (?, ?, 'MONTH', ?)
     ON DUPLICATE KEY UPDATE id = id`,
    [classId, month, month < currentMonth() ? 'CLOSED' : 'OPEN']
  );
}

async function openBlock(classId, no, openedOn, size) {
  await query(
    `INSERT INTO group_months (class_id, month, period_type, block_no, opened_on, block_size, status)
     VALUES (?, ?, 'BLOCK', ?, ?, ?, 'OPEN') ON DUPLICATE KEY UPDATE id = id`,
    [classId, blockKey(no), no, openedOn, size]
  );
}

async function blocksOf(classId) {
  return query(
    `SELECT month, block_no, status, opened_on, start_date, end_date, block_size, block_done
     FROM group_months WHERE class_id = ? AND period_type = 'BLOCK' ORDER BY block_no`,
    [classId]
  );
}

// The block a date falls in: the last block that had started on that date (a block not started yet
// begins the day after the previous one ended)
function blockForDate(blocks, date) {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    const from = String(b.start_date || b.opened_on || blocks[i - 1]?.end_date || '0000-00-00').slice(0, 10);
    if (from <= date) return b;
  }
  return blocks[0] || null;
}

// The current period of a group (this month, or its open block)
export async function currentPeriod(classId) {
  const cls = await groupInfo(classId);
  if (!cls || !isBlockPricing(cls.pricing_type)) return currentMonth();
  const blocks = await blocksOf(classId);
  return blocks.length ? blocks[blocks.length - 1].month : blockKey(1);
}

// The period of a group a date belongs to (its month, or the block running on that date)
export async function periodOfDate(classId, date) {
  const cls = await groupInfo(classId);
  if (!cls || !isBlockPricing(cls.pricing_type)) return monthOf(date);
  const blocks = await blocksOf(classId);
  const b = blockForDate(blocks, String(date).slice(0, 10));
  return b ? b.month : blockKey(1);
}

// Students in the group now (student_enrollments ACTIVE or current_class_id)
async function currentMembers(classId) {
  return query(
    `SELECT s.id AS student_id, DATE(COALESCE(se.enrolled_at, s.enrollment_date, NOW())) AS since
     FROM students s
     LEFT JOIN student_enrollments se ON se.student_id = s.id AND se.class_id = ?
     WHERE s.status = 'ACTIVE' AND (
       (se.id IS NOT NULL AND se.enrollment_status = 'ACTIVE')
       OR (s.current_class_id = ? AND (se.id IS NULL OR se.enrollment_status = 'ACTIVE'))
     )`,
    [classId, classId]
  );
}

// First list of a group (when this feature starts, or a new group): today's members
async function bootstrapGroup(classId, month, { block = false } = {}) {
  if (!block) await openMonth(classId, month);
  const members = await currentMembers(classId);
  for (const m of members) {
    const since = m.since ? String(m.since).slice(0, 10) : null;
    const joinedThisMonth = !block && since && monthOf(since) === month;
    await query(
      `INSERT IGNORE INTO group_month_students (class_id, month, student_id, status, join_type, joined_date)
       VALUES (?, ?, ?, 'ACTIVE', ?, ?)`,
      [classId, month, m.student_id, joinedThisMonth ? 'JOINED' : 'CARRIED', joinedThisMonth ? since : null]
    );
    const [ev] = await query('SELECT id FROM group_membership_events WHERE student_id = ? AND class_id = ? LIMIT 1', [m.student_id, classId]);
    if (!ev) {
      await query(
        `INSERT INTO group_membership_events (student_id, class_id, event_type, event_date, note)
         VALUES (?, ?, 'JOINED', ?, NULL)`,
        [m.student_id, classId, since || firstDay(month)]
      );
    }
  }
}

// Copy the ACTIVE students of period `fromMonth` into period `toMonth` (a block is opened beforehand)
async function carryOver(classId, fromMonth, toMonth) {
  if (isMonth(toMonth)) await openMonth(classId, toMonth);
  await query(
    `INSERT IGNORE INTO group_month_students (class_id, month, student_id, status, join_type)
     SELECT class_id, ?, student_id, 'ACTIVE', 'CARRIED'
     FROM group_month_students WHERE class_id = ? AND month = ? AND status = 'ACTIVE'`,
    [toMonth, classId, fromMonth]
  );
}

// A group billed by block has an open block (the first one opens today, with the current members;
// a group that was billed by month carries its last month's students into it)
async function ensureOpenBlock(cls) {
  const blocks = await blocksOf(cls.id);
  if (blocks.length) {
    const last = blocks[blocks.length - 1];
    if (last.status === 'OPEN') return last.month;
    // last block closed without a next one (e.g. the group was stopped): open the next one
    await openBlock(cls.id, last.block_no + 1, today(), cls.block_size);
    await carryOver(cls.id, last.month, blockKey(last.block_no + 1));
    return blockKey(last.block_no + 1);
  }
  await openBlock(cls.id, 1, today(), cls.block_size);
  const [lastMonth] = await query("SELECT month FROM group_months WHERE class_id = ? AND period_type = 'MONTH' ORDER BY month DESC LIMIT 1", [cls.id]);
  if (lastMonth) await carryOver(cls.id, lastMonth.month, blockKey(1));
  else await bootstrapGroup(cls.id, blockKey(1), { block: true });
  return blockKey(1);
}

// Make sure a running group has its list for the current period: this month (and every month since
// its last list: catches up when the server was off over a month change), or its open block
export async function ensureCurrentMonth(classId, { resume = false } = {}) {
  const cls = await groupInfo(classId);
  if (cls && isBlockPricing(cls.pricing_type)) {
    await ensureOpenBlock(cls);
    return;
  }
  const cur = currentMonth();
  const [last] = await query("SELECT month FROM group_months WHERE class_id = ? AND period_type = 'MONTH' ORDER BY month DESC LIMIT 1", [classId]);
  if (!last) {
    // a group billed by block before: its last block's students start the month
    const [lastBlock] = await query("SELECT month FROM group_months WHERE class_id = ? AND period_type = 'BLOCK' ORDER BY block_no DESC LIMIT 1", [classId]);
    if (lastBlock) await carryOver(classId, lastBlock.month, cur);
    else await bootstrapGroup(classId, cur);
    return;
  }
  if (last.month >= cur) return;
  if (resume) {
    // group restarted after a stop: no lists for the months it was stopped
    await carryOver(classId, last.month, cur);
  } else {
    let prev = last.month;
    for (const m of monthsBetween(addMonths(last.month, 1), cur)) {
      await carryOver(classId, prev, m);
      prev = m;
    }
  }
}

export async function runMonthlyRollover() {
  const cur = currentMonth();
  await query("UPDATE group_months SET status = 'CLOSED', closed_at = NOW() WHERE status = 'OPEN' AND period_type = 'MONTH' AND month < ?", [cur]);
  const groups = await query(`SELECT id FROM classes WHERE status IN (${RUNNING.map(() => '?').join(',')})`, RUNNING);
  for (const g of groups) await ensureCurrentMonth(g.id);
}

// ---------------------------------------------------------------- blocks
// Count the held sessions of a group billed by block (date reached, not cancelled) into its open
// block, in date order. The session that reaches the block size closes the block (extra hours are
// dropped) and the next block opens with the ACTIVE students carried.
export async function advanceBlocks(classId) {
  const cls = await groupInfo(classId);
  if (!cls || !isBlockPricing(cls.pricing_type)) return;
  await ensureOpenBlock(cls);
  const sessions = await query(
    `SELECT id, session_date, hours FROM group_sessions
     WHERE class_id = ? AND period_key IS NULL AND status <> 'CANCELLED' AND session_date <= CURDATE()
     ORDER BY session_date, start_time, id`,
    [classId]
  );
  const openBlockRow = async () => (await query(
    "SELECT * FROM group_months WHERE class_id = ? AND period_type = 'BLOCK' AND status = 'OPEN' ORDER BY block_no DESC LIMIT 1",
    [classId]
  ))[0];
  for (const s of sessions) {
    let blk = await openBlockRow();
    const date = String(s.session_date).slice(0, 10);
    // an open block that is already full (block size lowered, data copied from the old app):
    // it ends at its last session and this session starts the next block
    const fullSize = Number(blk.block_size || cls.block_size || 0);
    if (fullSize > 0 && Number(blk.block_done) + TOL >= fullSize) {
      const [last] = await query(
        "SELECT MAX(session_date) d FROM group_sessions WHERE class_id = ? AND period_key = ? AND status <> 'CANCELLED'",
        [classId, blk.month]
      );
      const end = String(last?.d || blk.start_date || blk.opened_on || date).slice(0, 10);
      await query("UPDATE group_months SET end_date = ?, status = 'CLOSED', closed_at = NOW() WHERE id = ?", [end, blk.id]);
      await openBlock(classId, blk.block_no + 1, date, cls.block_size);
      await carryOver(classId, blk.month, blockKey(blk.block_no + 1));
      blk = await openBlockRow();
    }
    const units = cls.pricing_type === 'BLOCK_HOURS' ? Number(s.hours || 0) : 1;
    const done = Math.round((Number(blk.block_done) + units) * 100) / 100;
    const size = Number(blk.block_size || cls.block_size || 0);
    await query("UPDATE group_sessions SET period_key = ?, status = IF(status = 'PLANNED', 'DONE', status) WHERE id = ?", [blk.month, s.id]);
    if (size > 0 && done + TOL >= size) {
      await query(
        `UPDATE group_months SET block_done = ?, start_date = COALESCE(start_date, ?), end_date = ?, status = 'CLOSED', closed_at = NOW()
         WHERE id = ?`,
        [done, date, date, blk.id]
      );
      await openBlock(classId, blk.block_no + 1, date, cls.block_size);
      await carryOver(classId, blk.month, blockKey(blk.block_no + 1));
    } else {
      await query('UPDATE group_months SET block_done = ?, start_date = COALESCE(start_date, ?) WHERE id = ?', [done, date, blk.id]);
    }
  }
}

// A session cancelled (or moved to a later date) after it was counted: an open block gives it back
export async function uncountSession(sessionId) {
  const [s] = await query('SELECT id, class_id, period_key FROM group_sessions WHERE id = ?', [sessionId]);
  if (!s?.period_key) return;
  const [blk] = await query("SELECT id, status FROM group_months WHERE class_id = ? AND month = ?", [s.class_id, s.period_key]);
  if (!blk || blk.status !== 'OPEN') return; // a closed block stays as it was paid
  await query('UPDATE group_sessions SET period_key = NULL WHERE id = ?', [s.id]);
  const cls = await groupInfo(s.class_id);
  await query(
    `UPDATE group_months gm SET gm.block_done = (
       SELECT IFNULL(${cls.pricing_type === 'BLOCK_HOURS' ? 'SUM(gs.hours)' : 'COUNT(*)'}, 0) FROM group_sessions gs
       WHERE gs.class_id = ? AND gs.period_key = gm.month AND gs.status <> 'CANCELLED'),
     gm.start_date = (SELECT MIN(gs.session_date) FROM group_sessions gs WHERE gs.class_id = ? AND gs.period_key = gm.month AND gs.status <> 'CANCELLED')
     WHERE gm.id = ?`,
    [s.class_id, s.class_id, blk.id]
  );
}

export async function advanceAllBlocks() {
  const groups = await query(
    `SELECT id FROM classes WHERE status IN (${RUNNING.map(() => '?').join(',')}) AND pricing_type IN ('BLOCK_HOURS', 'BLOCK_SESSIONS')`,
    RUNNING
  );
  for (const g of groups) await advanceBlocks(g.id);
}

// ---------------------------------------------------------------- membership changes
async function monthRow(classId, month, studentId) {
  const [row] = await query('SELECT * FROM group_month_students WHERE class_id = ? AND month = ? AND student_id = ?', [classId, month, studentId]);
  return row || null;
}

// The student's own price in the group (payment_amount; 0 = the group's price). The enrollment's
// reduction column is no longer used: reductions belong to the first period only.
async function setEnrollment(studentId, classId, status, { paymentAmount, remarks } = {}) {
  const [cls] = await query('SELECT academic_year_id FROM classes WHERE id = ?', [classId]);
  if (!cls) throw new Error('الفوج غير موجود / Class not found');
  await query(
    `INSERT INTO student_enrollments (student_id, class_id, academic_year_id, enrollment_status, payment_amount, reduction, remarks)
     VALUES (?, ?, ?, ?, ?, 0, ?)
     ON DUPLICATE KEY UPDATE enrollment_status = VALUES(enrollment_status),
       payment_amount = COALESCE(?, payment_amount),
       remarks = COALESCE(VALUES(remarks), remarks)`,
    [studentId, classId, cls.academic_year_id, status, paymentAmount ?? 0, remarks || null, paymentAmount ?? null]
  );
}

async function refreshCurrentClass(studentId, leftClassId) {
  const [st] = await query('SELECT current_class_id FROM students WHERE id = ?', [studentId]);
  if (!st || Number(st.current_class_id) !== Number(leftClassId)) return;
  const [other] = await query(
    "SELECT class_id FROM student_enrollments WHERE student_id = ? AND enrollment_status = 'ACTIVE' AND class_id <> ? ORDER BY enrolled_at DESC LIMIT 1",
    [studentId, leftClassId]
  );
  await query('UPDATE students SET current_class_id = ? WHERE id = ?', [other ? other.class_id : null, studentId]);
}

export async function isActiveMember(studentId, classId) {
  const [row] = await query(
    `SELECT 1 FROM students s
     LEFT JOIN student_enrollments se ON se.student_id = s.id AND se.class_id = ?
     WHERE s.id = ? AND ((se.id IS NOT NULL AND se.enrollment_status = 'ACTIVE')
       OR (s.current_class_id = ? AND (se.id IS NULL OR se.enrollment_status = 'ACTIVE')))`,
    [classId, studentId, classId]
  );
  return !!row;
}

// A student joins (or comes back to) a group on `date`.
export async function addMember(studentId, classId, {
  date, userId = null, note = null, fromClassId = null, paymentAmount, reduction, remarks
} = {}) {
  const d = dateOrToday(date);
  await ensureCurrentMonth(classId);
  const m = await periodOfDate(classId, d);
  const firstReduction = Math.max(0, Number(reduction || 0));
  if (await isActiveMember(studentId, classId)) {
    // already in the group: only update the price / remarks
    await setEnrollment(studentId, classId, 'ACTIVE', { paymentAmount, remarks });
    return { eventType: null };
  }

  const [before] = await query('SELECT id FROM group_membership_events WHERE student_id = ? AND class_id = ? LIMIT 1', [studentId, classId]);
  const eventType = fromClassId ? 'TRANSFERRED_IN' : (before ? 'REJOINED' : 'JOINED');

  await setEnrollment(studentId, classId, 'ACTIVE', { paymentAmount, remarks });
  await query('UPDATE students SET current_class_id = COALESCE(current_class_id, ?) WHERE id = ?', [classId, studentId]);

  if (isMonth(m)) await openMonth(classId, m);
  const existing = await monthRow(classId, m, studentId);
  if (existing) {
    // left earlier this period and came back: one row, both events (left fields kept for history)
    await query(
      `UPDATE group_month_students SET status = 'ACTIVE', join_type = ?, joined_date = ?, from_class_id = COALESCE(?, from_class_id),
         first_reduction = ? WHERE id = ?`,
      [eventType, d, fromClassId, firstReduction, existing.id]
    );
  } else {
    await query(
      `INSERT INTO group_month_students (class_id, month, student_id, status, join_type, joined_date, from_class_id, first_reduction)
       VALUES (?, ?, ?, 'ACTIVE', ?, ?, ?, ?)`,
      [classId, m, studentId, eventType, d, fromClassId, firstReduction]
    );
  }
  // back-dated join: the student is also in the lists of the following periods
  {
    const laterPeriods = await query(
      'SELECT month FROM group_months WHERE class_id = ? AND period_type = ? AND month > ? ORDER BY month',
      [classId, isBlockKey(m) ? 'BLOCK' : 'MONTH', m]
    );
    for (const { month: later } of laterPeriods) {
      await query(
        `INSERT INTO group_month_students (class_id, month, student_id, status, join_type) VALUES (?, ?, ?, 'ACTIVE', 'CARRIED')
         ON DUPLICATE KEY UPDATE status = IF(left_date IS NULL, 'ACTIVE', status)`,
        [classId, later, studentId]
      );
    }
  }

  // a month / block charge cancelled when the student left comes back (if nothing was paid on it)
  await query(
    `UPDATE student_charges sc SET sc.status = 'ACTIVE', sc.cancel_reason = NULL, sc.cancelled_by = NULL, sc.cancelled_at = NULL
     WHERE sc.student_id = ? AND sc.class_id = ? AND sc.charge_type IN ('MONTH', 'BLOCK') AND sc.period_month >= ? AND sc.status = 'CANCELLED'
       AND sc.cancel_reason = 'LEFT_GROUP'`,
    [studentId, classId, m]
  );

  await query(
    `INSERT INTO group_membership_events (student_id, class_id, event_type, event_date, note, related_class_id, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [studentId, classId, eventType, d, note ? String(note).slice(0, 255) : null, fromClassId, userId]
  );
  return { eventType };
}

// A student leaves a group on `date` (stopped, or transferred to `toClassId`).
export async function removeMember(studentId, classId, {
  date, type = 'STOPPED', reason = 'OTHER', note = null, toClassId = null, userId = null
} = {}) {
  const d = dateOrToday(date);
  const status = type === 'TRANSFERRED' ? 'TRANSFERRED' : 'STOPPED';
  const why = LEAVE_REASONS.includes(reason) ? reason : 'OTHER';
  const text = note ? String(note).slice(0, 255) : null;
  await ensureCurrentMonth(classId);
  const m = await periodOfDate(classId, d);

  await query(
    "UPDATE student_enrollments SET enrollment_status = ? WHERE student_id = ? AND class_id = ?",
    [status === 'TRANSFERRED' ? 'TRANSFERRED' : 'STOPPED', studentId, classId]
  );
  // student only linked through current_class_id: keep a STOPPED enrollment row as history
  const [enr] = await query('SELECT id FROM student_enrollments WHERE student_id = ? AND class_id = ?', [studentId, classId]);
  if (!enr) await setEnrollment(studentId, classId, status === 'TRANSFERRED' ? 'TRANSFERRED' : 'STOPPED');
  await refreshCurrentClass(studentId, classId);

  if (isMonth(m)) await openMonth(classId, m);
  const existing = await monthRow(classId, m, studentId);
  if (existing) {
    await query(
      `UPDATE group_month_students SET status = ?, left_date = ?, leave_reason = ?, leave_note = ?, to_class_id = ? WHERE id = ?`,
      [status, d, why, text, toClassId, existing.id]
    );
  } else {
    await query(
      `INSERT INTO group_month_students (class_id, month, student_id, status, join_type, left_date, leave_reason, leave_note, to_class_id)
       VALUES (?, ?, ?, ?, 'CARRIED', ?, ?, ?, ?)`,
      [classId, m, studentId, status, d, why, text, toClassId]
    );
  }
  // later months (back-dated stop): the student was carried there by mistake
  await query(
    `DELETE FROM group_month_students WHERE class_id = ? AND student_id = ? AND month > ? AND join_type = 'CARRIED' AND left_date IS NULL`,
    [classId, studentId, m]
  );
  // charges after the leaving date that nothing was paid on are cancelled
  await query(
    `UPDATE student_charges sc
     LEFT JOIN (SELECT pa.charge_id, SUM(pa.amount) AS paid FROM payment_allocations pa
                JOIN payments p ON p.id = pa.payment_id AND p.voided_at IS NULL GROUP BY pa.charge_id) a ON a.charge_id = sc.id
     SET sc.status = 'CANCELLED', sc.cancel_reason = 'LEFT_GROUP', sc.cancelled_by = ?, sc.cancelled_at = NOW()
     WHERE sc.student_id = ? AND sc.class_id = ? AND sc.status = 'ACTIVE' AND IFNULL(a.paid, 0) = 0
       AND ((sc.charge_type IN ('MONTH', 'BLOCK') AND sc.period_month > ?) OR (sc.charge_type = 'SESSION' AND sc.due_date > ?))`,
    [userId, studentId, classId, m, d]
  );

  await query(
    `INSERT INTO group_membership_events (student_id, class_id, event_type, event_date, reason, note, related_class_id, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [studentId, classId, status === 'TRANSFERRED' ? 'TRANSFERRED_OUT' : 'STOPPED', d, why, text, toClassId, userId]
  );
}

export async function transferMember(studentId, fromClassId, toClassId, { date, reason, note, userId, paymentAmount, reduction } = {}) {
  if (Number(fromClassId) === Number(toClassId)) throw new Error('نفس الفوج / Same group');
  const [to] = await query('SELECT id, status FROM classes WHERE id = ?', [toClassId]);
  if (!to) throw new Error('الفوج غير موجود / Class not found');
  if (['STOPPED', 'ARCHIVED'].includes(to.status)) throw new Error('الفوج المستهدف متوقف / The target group is stopped');
  await removeMember(studentId, fromClassId, { date, type: 'TRANSFERRED', reason, note, toClassId, userId });
  await addMember(studentId, toClassId, { date, userId, note, fromClassId, paymentAmount, reduction });
}

// Was the student in the group on `date`? (from that period's list)
export async function membersOnDate(classId, date) {
  const m = await periodOfDate(classId, date);
  return query(
    `SELECT student_id FROM group_month_students
     WHERE class_id = ? AND month = ?
       AND (joined_date IS NULL OR joined_date <= ?)
       AND (status = 'ACTIVE' OR (left_date IS NOT NULL AND left_date > ?))`,
    [classId, m, date, date]
  );
}
