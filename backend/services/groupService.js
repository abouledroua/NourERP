// Groups: types, membership history, monthly lists and dated sessions.
//
// Group types (classes.group_type)
//   REGULAR : fixed weekly timetable; billed by month, by session or by hour (classes.pricing_type)
//   SESSION : sessions are scheduled one by one on dates (group_sessions); each session is billed,
//             by session or by hour; there are no months in its billing
//
// Membership history
//   group_membership_events : every join / stop / transfer / rejoin, never edited or deleted
//   group_months            : one list per group per month (OPEN = current month, CLOSED = past)
//   group_month_students    : the students of that month with their status (ACTIVE / STOPPED /
//                             TRANSFERRED), how they arrived (carried, joined, rejoined, transferred in)
//                             and, when they left, the date, reason and destination group.
// At the end of a month every group that is not stopped or archived gets the next month's list and
// every student still ACTIVE is carried into it. student_enrollments stays the "current state" used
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
export const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v));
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

// ---------------------------------------------------------------- monthly lists
const RUNNING = ['ACTIVE', 'PENDING'];

async function openMonth(classId, month) {
  await query(
    `INSERT INTO group_months (class_id, month, status) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE id = id`,
    [classId, month, month < currentMonth() ? 'CLOSED' : 'OPEN']
  );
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
async function bootstrapGroup(classId, month) {
  await openMonth(classId, month);
  const members = await currentMembers(classId);
  for (const m of members) {
    const since = m.since ? String(m.since).slice(0, 10) : null;
    const joinedThisMonth = since && monthOf(since) === month;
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

// Copy the ACTIVE students of `fromMonth` into `toMonth`
async function carryOver(classId, fromMonth, toMonth) {
  await openMonth(classId, toMonth);
  await query(
    `INSERT IGNORE INTO group_month_students (class_id, month, student_id, status, join_type)
     SELECT class_id, ?, student_id, 'ACTIVE', 'CARRIED'
     FROM group_month_students WHERE class_id = ? AND month = ? AND status = 'ACTIVE'`,
    [toMonth, classId, fromMonth]
  );
}

// Make sure a running group has its list for the current month (and every month since its
// last list: catches up when the server was off over a month change)
export async function ensureCurrentMonth(classId, { resume = false } = {}) {
  const cur = currentMonth();
  const [last] = await query('SELECT month FROM group_months WHERE class_id = ? ORDER BY month DESC LIMIT 1', [classId]);
  if (!last) {
    await bootstrapGroup(classId, cur);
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
  await query("UPDATE group_months SET status = 'CLOSED', closed_at = NOW() WHERE status = 'OPEN' AND month < ?", [cur]);
  const groups = await query(`SELECT id FROM classes WHERE status IN (${RUNNING.map(() => '?').join(',')})`, RUNNING);
  for (const g of groups) await ensureCurrentMonth(g.id);
}

// ---------------------------------------------------------------- membership changes
async function monthRow(classId, month, studentId) {
  const [row] = await query('SELECT * FROM group_month_students WHERE class_id = ? AND month = ? AND student_id = ?', [classId, month, studentId]);
  return row || null;
}

async function setEnrollment(studentId, classId, status, { paymentAmount, reduction, remarks } = {}) {
  const [cls] = await query('SELECT academic_year_id FROM classes WHERE id = ?', [classId]);
  if (!cls) throw new Error('الفوج غير موجود / Class not found');
  await query(
    `INSERT INTO student_enrollments (student_id, class_id, academic_year_id, enrollment_status, payment_amount, reduction, remarks)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE enrollment_status = VALUES(enrollment_status),
       payment_amount = COALESCE(?, payment_amount),
       reduction = COALESCE(?, reduction),
       remarks = COALESCE(VALUES(remarks), remarks)`,
    [studentId, classId, cls.academic_year_id, status, paymentAmount ?? 0, reduction ?? 0, remarks || null,
      paymentAmount ?? null, reduction ?? null]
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
  const m = monthOf(d);
  await ensureCurrentMonth(classId);
  if (await isActiveMember(studentId, classId)) {
    // already in the group: only update the price / remarks
    await setEnrollment(studentId, classId, 'ACTIVE', { paymentAmount, reduction, remarks });
    return { eventType: null };
  }

  const [before] = await query('SELECT id FROM group_membership_events WHERE student_id = ? AND class_id = ? LIMIT 1', [studentId, classId]);
  const eventType = fromClassId ? 'TRANSFERRED_IN' : (before ? 'REJOINED' : 'JOINED');

  await setEnrollment(studentId, classId, 'ACTIVE', { paymentAmount, reduction, remarks });
  await query('UPDATE students SET current_class_id = COALESCE(current_class_id, ?) WHERE id = ?', [classId, studentId]);

  await openMonth(classId, m);
  const existing = await monthRow(classId, m, studentId);
  if (existing) {
    // left earlier this month and came back: one row, both events (left fields kept for history)
    await query(
      `UPDATE group_month_students SET status = 'ACTIVE', join_type = ?, joined_date = ?, from_class_id = COALESCE(?, from_class_id)
       WHERE id = ?`,
      [eventType, d, fromClassId, existing.id]
    );
  } else {
    await query(
      `INSERT INTO group_month_students (class_id, month, student_id, status, join_type, joined_date, from_class_id)
       VALUES (?, ?, ?, 'ACTIVE', ?, ?, ?)`,
      [classId, m, studentId, eventType, d, fromClassId]
    );
  }
  // back-dated join: the student is also in the lists of the following months
  const cur = currentMonth();
  if (m < cur) {
    for (const later of monthsBetween(addMonths(m, 1), cur)) {
      const [gm] = await query('SELECT id FROM group_months WHERE class_id = ? AND month = ?', [classId, later]);
      if (!gm) continue;
      await query(
        `INSERT INTO group_month_students (class_id, month, student_id, status, join_type) VALUES (?, ?, ?, 'ACTIVE', 'CARRIED')
         ON DUPLICATE KEY UPDATE status = IF(left_date IS NULL, 'ACTIVE', status)`,
        [classId, later, studentId]
      );
    }
  }

  // a month charge cancelled when the student left this month comes back (if nothing was paid on it)
  await query(
    `UPDATE student_charges sc SET sc.status = 'ACTIVE', sc.cancel_reason = NULL, sc.cancelled_by = NULL, sc.cancelled_at = NULL
     WHERE sc.student_id = ? AND sc.class_id = ? AND sc.charge_type = 'MONTH' AND sc.period_month >= ? AND sc.status = 'CANCELLED'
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
  const m = monthOf(d);
  const status = type === 'TRANSFERRED' ? 'TRANSFERRED' : 'STOPPED';
  const why = LEAVE_REASONS.includes(reason) ? reason : 'OTHER';
  const text = note ? String(note).slice(0, 255) : null;
  await ensureCurrentMonth(classId);

  await query(
    "UPDATE student_enrollments SET enrollment_status = ? WHERE student_id = ? AND class_id = ?",
    [status === 'TRANSFERRED' ? 'TRANSFERRED' : 'STOPPED', studentId, classId]
  );
  // student only linked through current_class_id: keep a STOPPED enrollment row as history
  const [enr] = await query('SELECT id FROM student_enrollments WHERE student_id = ? AND class_id = ?', [studentId, classId]);
  if (!enr) await setEnrollment(studentId, classId, status === 'TRANSFERRED' ? 'TRANSFERRED' : 'STOPPED');
  await refreshCurrentClass(studentId, classId);

  await openMonth(classId, m);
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
       AND ((sc.charge_type = 'MONTH' AND sc.period_month > ?) OR (sc.charge_type = 'SESSION' AND sc.due_date > ?))`,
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

// Was the student in the group on `date`? (from that month's list)
export async function membersOnDate(classId, date) {
  const m = monthOf(date);
  return query(
    `SELECT student_id FROM group_month_students
     WHERE class_id = ? AND month = ?
       AND (joined_date IS NULL OR joined_date <= ?)
       AND (status = 'ACTIVE' OR (left_date IS NOT NULL AND left_date > ?))`,
    [classId, m, date, date]
  );
}
