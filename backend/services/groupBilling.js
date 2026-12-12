// Group billing: what each student owes per group (student_charges) and which receipts paid it
// (payment_allocations).
//
//   REGULAR group, by month    : one charge per student per month (created on the 1st, or at the
//                                join date), full month price
//   REGULAR group, by block    : one charge per student per block (BLOCK_HOURS / BLOCK_SESSIONS),
//                                full block price, due when the block opens; a block can be paid
//                                before it opens (due date BLOCK_NOT_OPEN_DUE until then)
//   by session / by hour       : one charge per student per session held (sessions of regular groups
//                                come from the weekly timetable; per-session groups schedule them)
// Price: the student's own price in the group (student_enrollments.payment_amount), else the group's.
// Reduction: only on the student's first period (month / block), or first session for per-session
// billing: group_month_students.first_reduction of the period the student joined.
//
// A group receipt (payments.is_group_payment = 1) pays charges through allocations. Money received
// above what was selected stays on the receipt as the student's credit and is used automatically on
// the next charge that falls due. A voided receipt's allocations no longer count, so what it paid is
// owed again. Group receipts keep remaining_debt = 0: their debt lives in the charges.
import { query, executeTransaction } from '../config/db.js';
import { nextDocumentNumber } from './numberingService.js';
import {
  today, currentMonth, monthOf, firstDay, addMonths, monthsBetween, isMonth, isDate,
  getBillingStart, membersOnDate, isActiveMember, runMonthlyRollover,
  isBlockPricing, isBlockKey, blockKey, BLOCK_NOT_OPEN_DUE, advanceAllBlocks, periodOfDate, currentPeriod
} from './groupService.js';

const TOL = 0.005;
const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const exec = (conn) => (conn ? async (sql, params = []) => (await conn.query(sql, params))[0] : query);

// SQL: amount already paid on charge `ref` (valid receipts only)
const paidOn = (ref) => `IFNULL((SELECT SUM(pa.amount) FROM payment_allocations pa
  JOIN payments pp ON pp.id = pa.payment_id AND pp.voided_at IS NULL WHERE pa.charge_id = ${ref}), 0)`;

// SQL: what student `ref` owes today on group charges
export const groupDebtSql = (ref = 's.id') => `IFNULL((SELECT SUM(GREATEST(0, sc.amount - sc.reduction - ${paidOn('sc.id')}))
  FROM student_charges sc WHERE sc.student_id = ${ref} AND sc.status = 'ACTIVE' AND sc.due_date <= CURDATE()), 0)`;

// SQL: what student `sRef` owes today on group `cRef`
export const groupDebtForClassSql = (sRef, cRef) => `IFNULL((SELECT SUM(GREATEST(0, sc.amount - sc.reduction - ${paidOn('sc.id')}))
  FROM student_charges sc WHERE sc.student_id = ${sRef} AND sc.class_id = ${cRef} AND sc.status = 'ACTIVE' AND sc.due_date <= CURDATE()), 0)`;

// The fee type group receipts are filed under (hidden from the manual fee list)
let groupFeeTypeId = null;
export async function ensureGroupFeeType() {
  if (groupFeeTypeId) return groupFeeTypeId;
  const [row] = await query("SELECT id FROM fee_types WHERE name_en = 'Group tuition' LIMIT 1");
  if (row) {
    groupFeeTypeId = row.id;
  } else {
    const r = await query(
      `INSERT INTO fee_types (name_ar, name_en, name_fr, default_amount, frequency, is_active)
       VALUES ('رسوم الأفواج', 'Group tuition', 'Frais de groupe', 0, 'MONTHLY', FALSE)`
    );
    groupFeeTypeId = r.insertId;
  }
  return groupFeeTypeId;
}

// ---------------------------------------------------------------- prices
// Price of a student in a group: the price agreed for the student, else the group's price.
// By hour, the session's hours multiply the price. `reduction` (first period only) is an amount.
function priceOf(cls, enrollment, hours = null, reduction = 0) {
  const unit = Number(enrollment?.payment_amount) > 0 ? Number(enrollment.payment_amount) : Number(cls.pricing_value || 0);
  const factor = cls.pricing_type === 'HOUR_BASED' ? Number(hours || 0) : 1;
  const amount = round2(unit * factor);
  return { amount, reduction: round2(Math.min(Math.max(0, Number(reduction || 0)), amount)) };
}

async function loadEnrollment(run, studentId, classId) {
  const [e] = await run('SELECT payment_amount, enrollment_status FROM student_enrollments WHERE student_id = ? AND class_id = ?', [studentId, classId]);
  return e || null;
}

// The first-period reduction still to apply on period `key` (the period the student joined in)
async function firstReductionOn(run, studentId, classId, key) {
  const [r] = await run('SELECT first_reduction FROM group_month_students WHERE class_id = ? AND month = ? AND student_id = ?', [classId, key, studentId]);
  return Number(r?.first_reduction || 0);
}

// ---------------------------------------------------------------- automatic charges
async function getSetting(key) {
  const [r] = await query('SELECT key_value FROM school_settings WHERE key_name = ?', [key]);
  return r ? r.key_value : null;
}
async function setSetting(key, value, desc) {
  await query(
    `INSERT INTO school_settings (key_name, key_value, description) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE key_value = VALUES(key_value)`,
    [key, value, desc]
  );
}

// Month charges of regular groups billed by month, from the billing start to this month
export async function generateMonthCharges() {
  const start = await getBillingStart();
  const cur = currentMonth();
  if (start > cur) return;
  for (const m of monthsBetween(start, cur)) {
    await query(
      `INSERT IGNORE INTO student_charges (student_id, class_id, charge_type, period_month, amount, reduction, due_date)
       SELECT x.student_id, x.class_id, 'MONTH', x.month, x.unit, LEAST(x.red, x.unit), x.due
       FROM (
         SELECT gms.student_id, gms.class_id, gms.month,
           IF(IFNULL(se.payment_amount, 0) > 0, se.payment_amount, c.pricing_value) AS unit,
           gms.first_reduction AS red,
           GREATEST(?, IFNULL(gms.joined_date, ?)) AS due
         FROM group_month_students gms
         JOIN classes c ON c.id = gms.class_id
         LEFT JOIN student_enrollments se ON se.student_id = gms.student_id AND se.class_id = gms.class_id
         WHERE gms.month = ? AND c.status = 'ACTIVE' AND c.auto_billing = 1 AND c.group_type = 'REGULAR' AND c.pricing_type = 'MONTH_BASED'
           AND NOT (gms.status <> 'ACTIVE' AND gms.join_type = 'CARRIED' AND gms.left_date IS NOT NULL AND gms.left_date <= ?)
       ) x WHERE x.unit > 0`,
      [firstDay(m), firstDay(m), m, firstDay(m)]
    );
  }
}

// Block charges: every student in a block's list (open blocks, and blocks still running when group
// billing started), due when the block opened (or on the join date). Blocks paid in advance get their
// real due date when they open.
export async function generateBlockCharges() {
  const start = firstDay(await getBillingStart());
  await query(
    `INSERT IGNORE INTO student_charges (student_id, class_id, charge_type, period_month, amount, reduction, due_date)
     SELECT x.student_id, x.class_id, 'BLOCK', x.month, x.unit, LEAST(x.red, x.unit), x.due
     FROM (
       SELECT gms.student_id, gms.class_id, gms.month,
         IF(IFNULL(se.payment_amount, 0) > 0, se.payment_amount, c.pricing_value) AS unit,
         gms.first_reduction AS red,
         GREATEST(COALESCE(gm.opened_on, gm.start_date, DATE(gm.created_at)), IFNULL(gms.joined_date, '1000-01-01')) AS due
       FROM group_month_students gms
       JOIN group_months gm ON gm.class_id = gms.class_id AND gm.month = gms.month AND gm.period_type = 'BLOCK'
       JOIN classes c ON c.id = gms.class_id
       LEFT JOIN student_enrollments se ON se.student_id = gms.student_id AND se.class_id = gms.class_id
       WHERE c.status = 'ACTIVE' AND c.auto_billing = 1 AND c.group_type = 'REGULAR' AND c.pricing_type IN ('BLOCK_HOURS', 'BLOCK_SESSIONS')
         AND (gm.end_date IS NULL OR gm.end_date >= ?)
         AND NOT (gms.status <> 'ACTIVE' AND gms.join_type = 'CARRIED' AND gms.left_date IS NOT NULL
                  AND gms.left_date <= COALESCE(gm.opened_on, gm.start_date, DATE(gm.created_at)))
     ) x WHERE x.unit > 0`,
    [start]
  );
  await query(
    `UPDATE student_charges sc
     JOIN group_months gm ON gm.class_id = sc.class_id AND gm.month = sc.period_month AND gm.period_type = 'BLOCK'
     SET sc.due_date = COALESCE(gm.opened_on, gm.start_date, DATE(gm.created_at))
     WHERE sc.charge_type = 'BLOCK' AND sc.due_date = ?`,
    [BLOCK_NOT_OPEN_DUE]
  );
}

// Dated sessions of regular groups billed by session / hour / block, from their weekly timetable
export async function generateTimetableSessions() {
  const start = firstDay(await getBillingStart());
  const until = await getSetting('group_sessions_generated_until');
  const from = until && until > start ? until : start; // the last processed day is checked again
  const to = today();
  if (from > to) return;
  const slots = await query(
    `SELECT tt.class_id, tt.day_of_week, TIME_FORMAT(tt.start_time, '%H:%i') AS start_hm, tt.start_time,
            TIMESTAMPDIFF(MINUTE, tt.start_time, tt.end_time) / 60 AS hours, tt.teacher_id, tt.room
     FROM timetables tt JOIN classes c ON c.id = tt.class_id
     WHERE tt.source = 'GROUP' AND c.status = 'ACTIVE' AND c.auto_billing = 1 AND c.group_type = 'REGULAR'
       AND c.pricing_type IN ('SESSION_BASED', 'HOUR_BASED', 'BLOCK_HOURS', 'BLOCK_SESSIONS')`
  );
  if (slots.length) {
    for (let d = new Date(`${from}T00:00:00`); ; d.setDate(d.getDate() + 1)) {
      const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (ds > to) break;
      for (const s of slots.filter((x) => Number(x.day_of_week) === d.getDay())) {
        await query(
          `INSERT IGNORE INTO group_sessions (class_id, session_date, start_time, hours, teacher_id, room, status, source, slot_key)
           VALUES (?, ?, ?, ?, ?, ?, 'DONE', 'TIMETABLE', ?)`,
          [s.class_id, ds, s.start_time, round2(s.hours) || 1, s.teacher_id || null, s.room || null, `${s.day_of_week}-${s.start_hm}`]
        );
      }
    }
  }
  await setSetting('group_sessions_generated_until', to, 'Last day weekly timetables were turned into dated sessions');
}

// Charges for every session that has taken place (date reached, not cancelled)
export async function generateSessionCharges() {
  const sessions = await query(
    `SELECT gs.id, gs.class_id, gs.session_date, gs.hours, c.pricing_type, c.pricing_value
     FROM group_sessions gs JOIN classes c ON c.id = gs.class_id
     WHERE gs.charged_at IS NULL AND gs.status <> 'CANCELLED' AND gs.session_date <= CURDATE()
       AND c.status = 'ACTIVE' AND c.auto_billing = 1 AND c.pricing_type IN ('SESSION_BASED', 'HOUR_BASED')`
  );
  for (const s of sessions) {
    const date = String(s.session_date).slice(0, 10);
    const members = await membersOnDate(s.class_id, date);
    const period = await periodOfDate(s.class_id, date);
    for (const m of members) {
      const enr = await loadEnrollment(query, m.student_id, s.class_id);
      // the first-period reduction goes on the student's first session of that period
      const [prior] = await query(
        `SELECT 1 FROM student_charges sc JOIN group_month_students gms ON gms.class_id = sc.class_id AND gms.student_id = sc.student_id AND gms.month = ?
         WHERE sc.student_id = ? AND sc.class_id = ? AND sc.charge_type = 'SESSION' AND sc.due_date >= IFNULL(gms.joined_date, '1000-01-01') LIMIT 1`,
        [period, m.student_id, s.class_id]
      );
      const red = prior ? 0 : await firstReductionOn(query, m.student_id, s.class_id, period);
      const p = priceOf(s, enr, s.hours, red);
      if (p.amount <= 0) continue;
      await query(
        `INSERT IGNORE INTO student_charges (student_id, class_id, charge_type, session_id, hours, amount, reduction, due_date)
         VALUES (?, ?, 'SESSION', ?, ?, ?, ?, ?)`,
        [m.student_id, s.class_id, s.id, s.hours, p.amount, p.reduction, date]
      );
    }
    await query("UPDATE group_sessions SET charged_at = NOW(), status = IF(status = 'PLANNED', 'DONE', status) WHERE id = ?", [s.id]);
  }
}

// ---------------------------------------------------------------- credit
// Receipts of the student that still hold unallocated money, oldest first
async function receiptsWithCredit(run, studentId) {
  return run(
    `SELECT p.id, p.amount_paid - IFNULL((SELECT SUM(pa.amount) FROM payment_allocations pa WHERE pa.payment_id = p.id), 0) AS free
     FROM payments p
     WHERE p.student_id = ? AND p.is_group_payment = 1 AND p.voided_at IS NULL
     HAVING free > ${TOL} ORDER BY p.id`,
    [studentId]
  );
}

export async function creditOf(studentId, conn = null) {
  const rows = await receiptsWithCredit(exec(conn), studentId);
  return round2(rows.reduce((a, r) => a + Number(r.free), 0));
}

// charges with what is left to pay, oldest first
async function openCharges(run, studentId, { dueOnly = true, ids = null } = {}) {
  let sql = `SELECT sc.id, sc.amount - sc.reduction - ${paidOn('sc.id')} AS balance
             FROM student_charges sc WHERE sc.student_id = ? AND sc.status = 'ACTIVE'`;
  const params = [studentId];
  if (dueOnly) sql += ' AND sc.due_date <= CURDATE()';
  if (ids) {
    if (!ids.length) return [];
    sql += ` AND sc.id IN (${ids.map(() => '?').join(',')})`;
    params.push(...ids);
  }
  sql += ` HAVING balance > ${TOL} ORDER BY sc.due_date, sc.id`;
  return run(sql, params);
}

// Spend `sources` ([{id, free}]) on `charges` ([{id, balance}]) in order; returns allocations made
async function allocate(run, sources, charges) {
  const made = [];
  let ci = 0;
  for (const src of sources) {
    let free = round2(src.free);
    while (free > TOL && ci < charges.length) {
      const ch = charges[ci];
      const amt = round2(Math.min(free, Number(ch.balance)));
      if (amt > TOL) {
        await run('INSERT INTO payment_allocations (payment_id, charge_id, amount) VALUES (?, ?, ?)', [src.id, ch.id, amt]);
        made.push({ payment_id: src.id, charge_id: ch.id, amount: amt });
      }
      free = round2(free - amt);
      ch.balance = round2(Number(ch.balance) - amt);
      src.free = free;
      if (ch.balance <= TOL) ci++;
    }
  }
  return made;
}

// Use the student's credit on charges that have fallen due
export async function applyCredit(studentId, conn = null) {
  const run = exec(conn);
  const sources = await receiptsWithCredit(run, studentId);
  if (!sources.length) return [];
  const charges = await openCharges(run, studentId, { dueOnly: true });
  if (!charges.length) return [];
  return allocate(run, sources, charges);
}

export async function applyAllCredits() {
  const rows = await query(
    `SELECT DISTINCT p.student_id FROM payments p
     WHERE p.is_group_payment = 1 AND p.voided_at IS NULL
       AND p.amount_paid > IFNULL((SELECT SUM(pa.amount) FROM payment_allocations pa WHERE pa.payment_id = p.id), 0) + ${TOL}`
  );
  for (const r of rows) await applyCredit(r.student_id);
}

// ---------------------------------------------------------------- cancelling charges
// A cancelled charge is no longer owed; what was paid on it goes back to the student's credit.
export async function cancelCharges(chargeIds, { reason = null, userId = null } = {}) {
  if (!chargeIds.length) return;
  const ph = chargeIds.map(() => '?').join(',');
  await query(`DELETE FROM payment_allocations WHERE charge_id IN (${ph})`, chargeIds);
  await query(
    `UPDATE student_charges SET status = 'CANCELLED', cancel_reason = ?, cancelled_by = ?, cancelled_at = NOW()
     WHERE id IN (${ph}) AND status = 'ACTIVE'`,
    [reason ? String(reason).slice(0, 255) : null, userId, ...chargeIds]
  );
}

// ---------------------------------------------------------------- student overview
function chargeLabelFields() {
  return `sc.id, sc.class_id, sc.charge_type, sc.period_month, sc.session_id, sc.hours, sc.amount, sc.reduction, sc.due_date,
    gs.session_date, TIME_FORMAT(gs.start_time, '%H:%i') AS start_hm,
    gm.block_no, gm.start_date AS block_start, gm.end_date AS block_end, gm.block_size, gm.block_done,
    ${paidOn('sc.id')} AS paid`;
}
const blockJoin = `LEFT JOIN group_months gm ON sc.charge_type = 'BLOCK' AND gm.class_id = sc.class_id AND gm.month = sc.period_month`;

export async function studentBilling(studentId) {
  const cur = currentMonth();
  const groups = await query(
    `SELECT c.id, c.name, c.matricule, c.group_type, c.pricing_type, c.pricing_value, c.block_size, c.status AS class_status,
            se.enrollment_status, se.payment_amount
     FROM classes c
     LEFT JOIN student_enrollments se ON se.class_id = c.id AND se.student_id = ?
     WHERE se.id IS NOT NULL
        OR c.id = (SELECT current_class_id FROM students WHERE id = ?)
        OR EXISTS (SELECT 1 FROM student_charges x WHERE x.student_id = ? AND x.class_id = c.id)
     ORDER BY c.name`,
    [studentId, studentId, studentId]
  );
  const charges = await query(
    `SELECT ${chargeLabelFields()}
     FROM student_charges sc LEFT JOIN group_sessions gs ON gs.id = sc.session_id ${blockJoin}
     WHERE sc.student_id = ? AND sc.status = 'ACTIVE'
     ORDER BY sc.due_date, sc.id`,
    [studentId]
  );
  const t = today();
  const out = [];
  for (const g of groups) {
    const active = await isActiveMember(studentId, g.id);
    const mine = charges
      .filter((c) => Number(c.class_id) === Number(g.id))
      .map((c) => {
        const net = round2(Number(c.amount) - Number(c.reduction));
        const balance = round2(Math.max(0, net - Number(c.paid)));
        return { ...c, net, paid: round2(c.paid), balance, is_future: String(c.due_date).slice(0, 10) > t,
          block_not_open: String(c.due_date).slice(0, 10) === BLOCK_NOT_OPEN_DUE };
      });
    // paid charges older than 6 months are not shown
    const horizon = addMonths(cur, -6);
    const shown = mine.filter((c) => c.balance > TOL || monthOf(c.due_date) >= horizon);

    const upcoming = [];
    if (active && !['STOPPED', 'ARCHIVED'].includes(g.class_status)) {
      if (g.group_type === 'REGULAR' && g.pricing_type === 'MONTH_BASED') {
        const allCharged = new Set((await query(
          "SELECT period_month FROM student_charges WHERE student_id = ? AND class_id = ? AND charge_type = 'MONTH'", [studentId, g.id]
        )).map((r) => r.period_month));
        for (let i = 0, m = cur; upcoming.length < 12 && i < 24; i++, m = addMonths(m, 1)) {
          if (allCharged.has(m)) continue;
          const p = priceOf(g, g, null, await firstReductionOn(query, studentId, g.id, m));
          upcoming.push({ kind: 'MONTH', period_month: m, amount: p.amount, reduction: p.reduction, net: round2(p.amount - p.reduction) });
        }
      } else if (g.group_type === 'REGULAR' && isBlockPricing(g.pricing_type)) {
        // the open block (if not charged yet) and the next blocks, to pay in advance
        const allCharged = new Set((await query(
          "SELECT period_month FROM student_charges WHERE student_id = ? AND class_id = ? AND charge_type = 'BLOCK'", [studentId, g.id]
        )).map((r) => r.period_month));
        const curKey = await currentPeriod(g.id);
        const curNo = Number(String(curKey).slice(1)) || 1;
        for (let n = curNo; upcoming.length < 6 && n < curNo + 12; n++) {
          const key = blockKey(n);
          if (allCharged.has(key)) continue;
          const p = priceOf(g, g, null, await firstReductionOn(query, studentId, g.id, key));
          upcoming.push({ kind: 'BLOCK', period_month: key, block_no: n, block_size: g.block_size, is_open: n === curNo,
            amount: p.amount, reduction: p.reduction, net: round2(p.amount - p.reduction) });
        }
      } else if (g.pricing_type !== 'MONTH_BASED') {
        const sessions = await query(
          `SELECT gs.id, gs.session_date, TIME_FORMAT(gs.start_time, '%H:%i') AS start_hm, gs.hours
           FROM group_sessions gs
           WHERE gs.class_id = ? AND gs.status <> 'CANCELLED' AND gs.session_date >= CURDATE()
             AND NOT EXISTS (SELECT 1 FROM student_charges x WHERE x.session_id = gs.id AND x.student_id = ?)
           ORDER BY gs.session_date, gs.start_time LIMIT 30`,
          [g.id, studentId]
        );
        for (const s of sessions) {
          const p = priceOf(g, g, s.hours);
          upcoming.push({ kind: 'SESSION', session_id: s.id, session_date: s.session_date, start_hm: s.start_hm, hours: s.hours,
            amount: p.amount, reduction: p.reduction, net: round2(p.amount - p.reduction) });
        }
      }
    }
    if (!active && !shown.some((c) => c.balance > TOL)) continue; // left and nothing owed: not shown
    out.push({
      class_id: g.id, name: g.name, matricule: g.matricule, group_type: g.group_type, pricing_type: g.pricing_type,
      block_size: g.block_size,
      class_status: g.class_status, enrollment_status: active ? 'ACTIVE' : (g.enrollment_status || 'STOPPED'),
      unit_price: Number(g.payment_amount) > 0 ? Number(g.payment_amount) : Number(g.pricing_value || 0),
      charges: shown,
      due_total: round2(shown.filter((c) => !c.is_future).reduce((a, c) => a + c.balance, 0)),
      upcoming
    });
  }
  const [legacy] = await query(
    `SELECT IFNULL(SUM(remaining_debt), 0) AS d FROM payments
     WHERE student_id = ? AND superseded_by IS NULL AND debt_excluded = 0 AND voided_at IS NULL AND is_group_payment = 0`,
    [studentId]
  );
  return {
    groups: out,
    credit: await creditOf(studentId),
    due_total: round2(out.reduce((a, g) => a + g.due_total, 0)),
    legacy_debt: round2(legacy.d),
    billing_start: await getBillingStart()
  };
}

// ---------------------------------------------------------------- paying
// items: [{ charge_id }] | [{ class_id, period_month }] (a month 'YYYY-MM' or a block 'B000012') | [{ class_id, session_id }]
export async function createGroupPayment({
  studentId, items = [], amountReceived, paymentDate, paymentMethod, accountId, notes, userId
}) {
  const received = round2(amountReceived);
  if (!(received >= 0)) throw new Error('المبلغ غير صالح / Invalid amount');
  if (!items.length && received <= 0) throw new Error('لم يتم اختيار أي شيء للدفع / Nothing selected to pay');
  const feeTypeId = await ensureGroupFeeType();

  return executeTransaction(async (conn) => {
    const run = exec(conn);
    const [student] = await run('SELECT id FROM students WHERE id = ? FOR UPDATE', [studentId]);
    if (!student) throw new Error('التلميذ غير موجود / Student not found');

    // 1. the charges selected (creating future months / sessions on the way)
    const chargeIds = [];
    const months = new Set();
    for (const it of items) {
      if (it.charge_id) {
        const [c] = await run("SELECT id, period_month FROM student_charges WHERE id = ? AND student_id = ? AND status = 'ACTIVE'", [it.charge_id, studentId]);
        if (!c) throw new Error('المستحق غير موجود / Charge not found');
        chargeIds.push(c.id);
        if (isMonth(c.period_month)) months.add(c.period_month);
        continue;
      }
      const [cls] = await run('SELECT id, group_type, pricing_type, pricing_value, block_size FROM classes WHERE id = ?', [it.class_id]);
      if (!cls) throw new Error('الفوج غير موجود / Class not found');
      const enr = await loadEnrollment(run, studentId, cls.id);
      if (!enr) throw new Error('التلميذ ليس في هذا الفوج / Student is not in this group');

      if (it.period_month && isBlockKey(it.period_month)) {
        if (!isBlockPricing(cls.pricing_type) || cls.group_type !== 'REGULAR') throw new Error('فترة غير صالحة / Invalid block');
        const [ex] = await run("SELECT id, status FROM student_charges WHERE student_id = ? AND class_id = ? AND period_month = ?", [studentId, cls.id, it.period_month]);
        let id = ex?.id;
        if (ex && ex.status !== 'ACTIVE') {
          await run("UPDATE student_charges SET status = 'ACTIVE', cancel_reason = NULL, cancelled_by = NULL, cancelled_at = NULL WHERE id = ?", [ex.id]);
        } else if (!ex) {
          const [blk] = await run("SELECT opened_on, start_date, created_at FROM group_months WHERE class_id = ? AND month = ?", [cls.id, it.period_month]);
          const due = blk ? String(blk.opened_on || blk.start_date || blk.created_at).slice(0, 10) : BLOCK_NOT_OPEN_DUE;
          const p = priceOf(cls, enr, null, await firstReductionOn(run, studentId, cls.id, it.period_month));
          const r = await run(
            `INSERT INTO student_charges (student_id, class_id, charge_type, period_month, amount, reduction, due_date, created_by)
             VALUES (?, ?, 'BLOCK', ?, ?, ?, ?, ?)`,
            [studentId, cls.id, it.period_month, p.amount, p.reduction, due, userId]
          );
          id = r.insertId;
        }
        chargeIds.push(id);
      } else if (it.period_month) {
        if (!isMonth(it.period_month) || cls.pricing_type !== 'MONTH_BASED' || cls.group_type !== 'REGULAR') {
          throw new Error('شهر غير صالح / Invalid month');
        }
        const [ex] = await run("SELECT id, status FROM student_charges WHERE student_id = ? AND class_id = ? AND period_month = ?", [studentId, cls.id, it.period_month]);
        let id = ex?.id;
        if (ex && ex.status !== 'ACTIVE') {
          await run("UPDATE student_charges SET status = 'ACTIVE', cancel_reason = NULL, cancelled_by = NULL, cancelled_at = NULL WHERE id = ?", [ex.id]);
        } else if (!ex) {
          const p = priceOf(cls, enr, null, await firstReductionOn(run, studentId, cls.id, it.period_month));
          const r = await run(
            `INSERT INTO student_charges (student_id, class_id, charge_type, period_month, amount, reduction, due_date, created_by)
             VALUES (?, ?, 'MONTH', ?, ?, ?, ?, ?)`,
            [studentId, cls.id, it.period_month, p.amount, p.reduction, firstDay(it.period_month), userId]
          );
          id = r.insertId;
        }
        chargeIds.push(id);
        months.add(it.period_month);
      } else if (it.session_id) {
        const [s] = await run("SELECT id, session_date, hours FROM group_sessions WHERE id = ? AND class_id = ? AND status <> 'CANCELLED'", [it.session_id, cls.id]);
        if (!s) throw new Error('الحصة غير موجودة / Session not found');
        const [ex] = await run('SELECT id, status FROM student_charges WHERE student_id = ? AND session_id = ?', [studentId, s.id]);
        let id = ex?.id;
        if (ex && ex.status !== 'ACTIVE') {
          await run("UPDATE student_charges SET status = 'ACTIVE', cancel_reason = NULL, cancelled_by = NULL, cancelled_at = NULL WHERE id = ?", [ex.id]);
        } else if (!ex) {
          const p = priceOf(cls, enr, s.hours);
          const r = await run(
            `INSERT INTO student_charges (student_id, class_id, charge_type, session_id, hours, amount, reduction, due_date, created_by)
             VALUES (?, ?, 'SESSION', ?, ?, ?, ?, ?, ?)`,
            [studentId, cls.id, s.id, s.hours, p.amount, p.reduction, String(s.session_date).slice(0, 10), userId]
          );
          id = r.insertId;
        }
        chargeIds.push(id);
      } else {
        throw new Error('عنصر دفع غير صالح / Invalid payment item');
      }
    }

    const selected = await openCharges(run, studentId, { dueOnly: false, ids: [...new Set(chargeIds)] });
    // 2. existing credit first, then the new money
    await allocate(run, await receiptsWithCredit(run, studentId), selected);
    const stillDue = round2(selected.reduce((a, c) => a + Math.max(0, Number(c.balance)), 0));

    const receiptNumber = await nextDocumentNumber('REC', new Date().getFullYear(), conn);
    const ins = await run(
      `INSERT INTO payments (receipt_number, student_id, fee_type_id, amount_due, discount_type, discount_value, amount_paid,
         remaining_debt, payment_date, payment_method, status, covered_months, account_id, cashier_id, notes, is_group_payment)
       VALUES (?, ?, ?, ?, 'NONE', 0, ?, 0, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [receiptNumber, studentId, feeTypeId, stillDue, received,
        isDate(paymentDate) ? paymentDate : today(), paymentMethod || 'CASH',
        received + TOL >= stillDue ? 'PAID' : 'PARTIAL',
        months.size ? JSON.stringify([...months].sort()) : null,
        accountId || null, userId || null, notes ? String(notes).slice(0, 255) : null]
    );
    const paymentId = ins.insertId;
    await allocate(run, [{ id: paymentId, free: received }], selected.filter((c) => c.balance > TOL));
    // 3. anything left over pays charges already due elsewhere, then stays as credit
    await applyCredit(studentId, conn);

    const left = round2(selected.reduce((a, c) => a + Math.max(0, Number(c.balance)), 0));
    return {
      id: paymentId, receipt_number: receiptNumber, amount_paid: received, selected_due: stillDue,
      still_owed_on_selection: left, credit: await creditOf(studentId, conn)
    };
  });
}

// Lines of a group receipt (what it paid)
export async function receiptLines(paymentId) {
  return query(
    `SELECT pa.amount, sc.charge_type, sc.period_month, sc.hours, gs.session_date, c.name AS class_name,
       gm.block_no, gm.start_date AS block_start, gm.end_date AS block_end
     FROM payment_allocations pa
     JOIN student_charges sc ON sc.id = pa.charge_id
     JOIN classes c ON c.id = sc.class_id
     LEFT JOIN group_sessions gs ON gs.id = sc.session_id
     ${blockJoin}
     WHERE pa.payment_id = ? ORDER BY sc.due_date, sc.id`,
    [paymentId]
  );
}

// ---------------------------------------------------------------- jobs
let running = false;
export async function runGroupJobs() {
  if (running) return;
  running = true;
  try {
    await runMonthlyRollover();
    await generateTimetableSessions();
    await advanceAllBlocks();
    await generateMonthCharges();
    await generateBlockCharges();
    await generateSessionCharges();
    await applyAllCredits();
  } catch (err) {
    console.error('[GROUP-JOBS] Failed:', err.message);
  } finally {
    running = false;
  }
}

let timer = null;
export function startGroupScheduler() {
  if (timer) return;
  runGroupJobs();
  timer = setInterval(runGroupJobs, 60 * 60 * 1000); // hourly; every step is safe to repeat
  if (timer.unref) timer.unref();
}
