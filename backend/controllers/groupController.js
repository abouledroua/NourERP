// Group membership (monthly lists, join / stop / transfer / rejoin), dated sessions and group billing.
import { query } from "../config/db.js";
import { logAudit } from "../middlewares/deviceGuard.js";
import {
  LEAVE_REASONS, currentMonth, isMonth, isDate, firstDay, lastDay, today,
  ensureCurrentMonth, addMember, removeMember, transferMember,
  isPeriodKey, isBlockKey, isBlockPricing, currentPeriod, advanceBlocks, uncountSession
} from "../services/groupService.js";
import {
  groupDebtForClassSql, studentBilling, createGroupPayment, cancelCharges,
  generateSessionCharges, applyCredit
} from "../services/groupBilling.js";

const fail = (res, err, code = 400) => res.status(code).json({ success: false, message: err.message || String(err) });
const audit = (req, action, entity, id, details) =>
  logAudit(req.user?.id, req.deviceId, req.workstationName, action, entity, id, details, req.ip);

async function loadClass(id) {
  const [cls] = await query("SELECT * FROM classes WHERE id = ?", [id]);
  if (!cls) throw Object.assign(new Error("الفوج غير موجود / Class not found"), { status: 404 });
  return cls;
}

// ---------------------------------------------------------------- monthly lists
// GET /classes/:id/months
export async function listGroupMonths(req, res) {
  try {
    const cls = await loadClass(req.params.id);
    if (["ACTIVE", "PENDING"].includes(cls.status)) await ensureCurrentMonth(cls.id);
    if (isBlockPricing(cls.pricing_type)) await advanceBlocks(cls.id);
    // a group billed by block lists its blocks; a group billed otherwise lists its months
    const rows = await query(
      `SELECT gm.month, gm.status, gm.period_type, gm.block_no, gm.opened_on, gm.start_date, gm.end_date, gm.block_size, gm.block_done,
         SUM(gms.status = 'ACTIVE') AS active_count,
         SUM(gms.status <> 'ACTIVE') AS left_count
       FROM group_months gm
       LEFT JOIN group_month_students gms ON gms.class_id = gm.class_id AND gms.month = gm.month
       WHERE gm.class_id = ? AND gm.period_type = ?
       GROUP BY gm.id ORDER BY gm.month DESC`,
      [cls.id, isBlockPricing(cls.pricing_type) ? "BLOCK" : "MONTH"]
    );
    res.json({ success: true, data: rows, current_month: await currentPeriod(cls.id), period_type: isBlockPricing(cls.pricing_type) ? "BLOCK" : "MONTH" });
  } catch (err) {
    fail(res, err, err.status || 500);
  }
}

// GET /classes/:id/members?month=YYYY-MM
export async function getGroupMembers(req, res) {
  try {
    const cls = await loadClass(req.params.id);
    if (["ACTIVE", "PENDING"].includes(cls.status)) await ensureCurrentMonth(cls.id);
    let month = isPeriodKey(req.query.month) ? req.query.month : null;
    if (!month) {
      if (isBlockPricing(cls.pricing_type)) {
        month = await currentPeriod(cls.id);
      } else {
        const [last] = await query("SELECT month FROM group_months WHERE class_id = ? AND period_type = 'MONTH' AND month <= ? ORDER BY month DESC LIMIT 1", [cls.id, currentMonth()]);
        month = last ? last.month : currentMonth();
      }
    }
    // the dates the period covers (a block: from its opening to its end, or today while open)
    const [gmRow] = await query("SELECT * FROM group_months WHERE class_id = ? AND month = ?", [cls.id, month]);
    const from = isBlockKey(month) ? String(gmRow?.start_date || gmRow?.opened_on || today()).slice(0, 10) : firstDay(month);
    const to = isBlockKey(month) ? String(gmRow?.end_date || today()).slice(0, 10) : lastDay(month);
    const rows = await query(
      `SELECT gms.student_id AS id, gms.status AS member_status, gms.join_type, gms.joined_date, gms.left_date,
         gms.leave_reason, gms.leave_note, gms.from_class_id, gms.to_class_id,
         fc.name AS from_class_name, tc.name AS to_class_name,
         s.matricule, s.first_name_ar, s.last_name_ar, s.first_name_en, s.last_name_en, s.gender, s.photo_url, s.status AS student_status,
         COALESCE((SELECT g.name FROM guardians g JOIN student_guardian_mapping sgm ON g.id = sgm.guardian_id WHERE sgm.student_id = s.id AND sgm.is_primary = 1 ORDER BY g.id LIMIT 1), '') AS parent_name,
         COALESCE((SELECT g.phone FROM guardians g JOIN student_guardian_mapping sgm ON g.id = sgm.guardian_id WHERE sgm.student_id = s.id AND sgm.is_primary = 1 ORDER BY g.id LIMIT 1), '') AS parent_phone,
         se.payment_amount, gms.first_reduction,
         ${groupDebtForClassSql("s.id", "gms.class_id")} AS group_debt,
         (SELECT sc.amount - sc.reduction - IFNULL((SELECT SUM(pa.amount) FROM payment_allocations pa JOIN payments pp ON pp.id = pa.payment_id AND pp.voided_at IS NULL WHERE pa.charge_id = sc.id), 0)
            FROM student_charges sc WHERE sc.student_id = s.id AND sc.class_id = gms.class_id AND sc.period_month = gms.month AND sc.status = 'ACTIVE') AS month_balance,
         (SELECT COUNT(*) FROM student_charges sc WHERE sc.student_id = s.id AND sc.class_id = gms.class_id AND sc.charge_type = 'SESSION'
            AND sc.status = 'ACTIVE' AND sc.due_date BETWEEN ? AND ?) AS month_sessions,
         (SELECT IFNULL(SUM(sc.hours), 0) FROM student_charges sc WHERE sc.student_id = s.id AND sc.class_id = gms.class_id AND sc.charge_type = 'SESSION'
            AND sc.status = 'ACTIVE' AND sc.due_date BETWEEN ? AND ?) AS month_hours
       FROM group_month_students gms
       JOIN students s ON s.id = gms.student_id
       LEFT JOIN student_enrollments se ON se.student_id = gms.student_id AND se.class_id = gms.class_id
       LEFT JOIN classes fc ON fc.id = gms.from_class_id
       LEFT JOIN classes tc ON tc.id = gms.to_class_id
       WHERE gms.class_id = ? AND gms.month = ?
       ORDER BY (gms.status = 'ACTIVE') DESC, s.last_name_ar, s.first_name_ar`,
      [from, to, from, to, cls.id, month]
    );
    const events = await query(
      `SELECT e.id, e.student_id, e.event_type, e.event_date, e.reason, e.note, e.related_class_id, rc.name AS related_class_name,
         u.full_name AS created_by_name
       FROM group_membership_events e
       LEFT JOIN classes rc ON rc.id = e.related_class_id
       LEFT JOIN users u ON u.id = e.created_by
       WHERE e.class_id = ? AND e.event_date BETWEEN ? AND ? ORDER BY e.event_date, e.id`,
      [cls.id, from, to]
    );
    // the student's earlier history in this group (shown in a tooltip on "rejoined")
    const history = await query(
      `SELECT e.student_id, e.event_type, e.event_date, e.reason, e.note, rc.name AS related_class_name
       FROM group_membership_events e LEFT JOIN classes rc ON rc.id = e.related_class_id
       WHERE e.class_id = ? AND e.event_date < ? ORDER BY e.event_date, e.id`,
      [cls.id, from]
    );
    const data = rows.map((r) => ({
      ...r,
      events: events.filter((e) => e.student_id === r.id),
      previous_events: r.join_type === "REJOINED" ? history.filter((e) => e.student_id === r.id) : [],
    }));
    res.json({
      success: true, month, month_status: gmRow?.status || null, data,
      period: gmRow ? {
        type: gmRow.period_type, block_no: gmRow.block_no, opened_on: gmRow.opened_on, start_date: gmRow.start_date,
        end_date: gmRow.end_date, block_size: gmRow.block_size, block_done: gmRow.block_done,
      } : null,
    });
  } catch (err) {
    fail(res, err, err.status || 500);
  }
}

// POST /classes/:id/members  { student_id, date, payment_amount, reduction, note }
export async function addGroupMember(req, res) {
  const { student_id, date, payment_amount, reduction, note, remarks } = req.body || {};
  try {
    const cls = await loadClass(req.params.id);
    if (!student_id) throw new Error("يرجى اختيار التلميذ / Student required");
    if (cls.status === "ARCHIVED") throw new Error("الفوج مؤرشف / The group is archived");
    if (date && !isDate(date)) throw new Error("تاريخ غير صالح / Invalid date");
    if (Number(reduction || 0) > Number(payment_amount || cls.pricing_value || 0)) {
      throw new Error("لا يمكن أن يكون التخفيض أكبر من المبلغ / Reduction cannot exceed the price");
    }
    const r = await addMember(Number(student_id), cls.id, {
      date, userId: req.user?.id, note: note || remarks,
      paymentAmount: payment_amount !== undefined && payment_amount !== "" ? Number(payment_amount) : undefined,
      reduction: reduction !== undefined && reduction !== "" ? Number(reduction) : undefined,
      remarks,
    });
    await audit(req, "UPDATE", "students", student_id, { action: r.eventType || "UPDATE_ENROLLMENT", class_id: cls.id, date });
    res.json({ success: true, event: r.eventType, message: "تم إلحاق التلميذ بالفوج / Student added to the group" });
  } catch (err) {
    fail(res, err, err.status || 400);
  }
}

function leaveArgs(body) {
  const { date, reason, note } = body || {};
  if (date && !isDate(date)) throw new Error("تاريخ غير صالح / Invalid date");
  if (date && date > today()) throw new Error("لا يمكن اختيار تاريخ مستقبلي / The date cannot be in the future");
  if (!reason || !LEAVE_REASONS.includes(reason)) throw new Error("يرجى اختيار السبب / Please choose a reason");
  if (reason === "OTHER" && !String(note || "").trim()) throw new Error("يرجى كتابة السبب / Please write the reason");
  return { date, reason, note };
}

// POST /classes/:id/members/:studentId/stop  { date, reason, note }
export async function stopGroupMember(req, res) {
  try {
    const cls = await loadClass(req.params.id);
    const args = leaveArgs(req.body);
    await removeMember(Number(req.params.studentId), cls.id, { ...args, type: "STOPPED", userId: req.user?.id });
    await audit(req, "UPDATE", "students", req.params.studentId, { action: "STOP_GROUP", class_id: cls.id, ...args });
    res.json({ success: true, message: "تم إيقاف التلميذ في هذا الفوج / Student stopped in this group" });
  } catch (err) {
    fail(res, err, err.status || 400);
  }
}

// POST /classes/:id/members/:studentId/transfer  { to_class_id, date, reason, note }
export async function transferGroupMember(req, res) {
  try {
    const cls = await loadClass(req.params.id);
    const args = leaveArgs(req.body);
    const to = Number(req.body?.to_class_id);
    if (!to) throw new Error("يرجى اختيار الفوج الجديد / Please choose the new group");
    await transferMember(Number(req.params.studentId), cls.id, to, { ...args, userId: req.user?.id });
    await audit(req, "UPDATE", "students", req.params.studentId, { action: "TRANSFER_GROUP", from: cls.id, to, ...args });
    res.json({ success: true, message: "تم تحويل التلميذ / Student transferred" });
  } catch (err) {
    fail(res, err, err.status || 400);
  }
}

// GET /students/:id/group-history
export async function getStudentGroupHistory(req, res) {
  try {
    const rows = await query(
      `SELECT e.id, e.class_id, c.name AS class_name, c.matricule AS class_matricule, e.event_type, e.event_date,
         e.reason, e.note, e.related_class_id, rc.name AS related_class_name, u.full_name AS created_by_name, e.created_at
       FROM group_membership_events e
       JOIN classes c ON c.id = e.class_id
       LEFT JOIN classes rc ON rc.id = e.related_class_id
       LEFT JOIN users u ON u.id = e.created_by
       WHERE e.student_id = ? ORDER BY c.name, e.event_date, e.id`,
      [req.params.id]
    );
    res.json({ success: true, data: rows });
  } catch (err) {
    fail(res, err, 500);
  }
}

// ---------------------------------------------------------------- sessions
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const toMin = (hm) => { const [h, m] = hm.split(":").map(Number); return h * 60 + m; };
const fromMin = (n) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;

// GET /classes/:id/sessions?from=&to=
export async function listGroupSessions(req, res) {
  try {
    const cls = await loadClass(req.params.id);
    const params = [cls.id];
    let sql = `SELECT gs.id, gs.session_date, TIME_FORMAT(gs.start_time, '%H:%i') AS start_hm, gs.hours, gs.teacher_id,
         CONCAT(t.first_name, ' ', t.last_name) AS teacher_name, gs.room, gs.status, gs.source, gs.notes, gs.charged_at,
         (SELECT COUNT(*) FROM student_charges sc WHERE sc.session_id = gs.id AND sc.status = 'ACTIVE') AS charged_students,
         (SELECT COUNT(*) FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id AND p.voided_at IS NULL
            JOIN student_charges sc ON sc.id = pa.charge_id WHERE sc.session_id = gs.id) AS paid_lines
       FROM group_sessions gs LEFT JOIN teachers t ON t.id = gs.teacher_id
       WHERE gs.class_id = ?`;
    if (isDate(req.query.from)) { sql += " AND gs.session_date >= ?"; params.push(req.query.from); }
    if (isDate(req.query.to)) { sql += " AND gs.session_date <= ?"; params.push(req.query.to); }
    sql += " ORDER BY gs.session_date DESC, gs.start_time DESC LIMIT 500";
    res.json({ success: true, data: await query(sql, params) });
  } catch (err) {
    fail(res, err, err.status || 500);
  }
}

// Room / teacher clashes with other dated sessions and weekly timetables on that date
async function findConflicts(classId, s, excludeId = null) {
  if (!s.start_time) return [];
  const start = toMin(s.start_time);
  const end = start + Math.round(Number(s.hours) * 60);
  const out = [];
  const others = await query(
    `SELECT gs.id, gs.class_id, c.name AS class_name, TIME_FORMAT(gs.start_time, '%H:%i') AS start_hm, gs.hours, gs.room, gs.teacher_id
     FROM group_sessions gs JOIN classes c ON c.id = gs.class_id
     WHERE gs.session_date = ? AND gs.status <> 'CANCELLED' AND gs.start_time IS NOT NULL AND gs.source = 'MANUAL'
       AND (gs.id <> ? OR ? IS NULL)`,
    [s.session_date, excludeId, excludeId]
  );
  for (const o of others) {
    const os = toMin(o.start_hm);
    const oe = os + Math.round(Number(o.hours) * 60);
    if (os >= end || oe <= start) continue;
    if (s.room && o.room && String(o.room).trim() === String(s.room).trim()) out.push({ type: "ROOM", class_name: o.class_name, start: o.start_hm, end: fromMin(oe), room: o.room });
    if (s.teacher_id && o.teacher_id && Number(o.teacher_id) === Number(s.teacher_id)) out.push({ type: "TEACHER", class_name: o.class_name, start: o.start_hm, end: fromMin(oe) });
  }
  const dow = new Date(`${s.session_date}T00:00:00`).getDay();
  const weekly = await query(
    `SELECT tt.class_id, c.name AS class_name, TIME_FORMAT(tt.start_time, '%H:%i') AS start_hm, TIME_FORMAT(tt.end_time, '%H:%i') AS end_hm, tt.room, tt.teacher_id
     FROM timetables tt JOIN classes c ON c.id = tt.class_id
     WHERE tt.day_of_week = ? AND c.status IN ('ACTIVE', 'PENDING') AND tt.class_id <> ?`,
    [dow, classId]
  );
  for (const w of weekly) {
    if (toMin(w.start_hm) >= end || toMin(w.end_hm) <= start) continue;
    if (s.room && w.room && String(w.room).trim() === String(s.room).trim()) out.push({ type: "ROOM", class_name: w.class_name, start: w.start_hm, end: w.end_hm, room: w.room });
    if (s.teacher_id && w.teacher_id && Number(w.teacher_id) === Number(s.teacher_id)) out.push({ type: "TEACHER", class_name: w.class_name, start: w.start_hm, end: w.end_hm });
  }
  return out;
}

function normalizeSession(raw, cls) {
  const session_date = String(raw.date || raw.session_date || "").slice(0, 10);
  if (!isDate(session_date)) throw new Error("تاريخ الحصة غير صالح / Invalid session date");
  const hours = Number(raw.hours);
  if (!(hours > 0 && hours <= 12)) throw new Error("عدد الساعات غير صالح / Invalid number of hours");
  const start_time = raw.start_time ? String(raw.start_time).slice(0, 5) : null;
  if (start_time && !TIME_RE.test(start_time)) throw new Error("وقت البداية غير صالح / Invalid start time");
  if (start_time && toMin(start_time) + hours * 60 > 24 * 60) throw new Error("الحصة تتجاوز منتصف الليل / The session goes past midnight");
  // teacher and room are required for every dated session
  const teacher_id = Number(raw.teacher_id);
  if (!(Number.isInteger(teacher_id) && teacher_id > 0)) throw new Error("يجب اختيار أستاذ لكل حصة / Each session needs a teacher");
  const room = raw.room ? String(raw.room).trim().slice(0, 50) : "";
  if (!room) throw new Error("يجب اختيار قاعة لكل حصة / Each session needs a room");
  return {
    session_date, hours: Math.round(hours * 100) / 100, start_time, teacher_id, room,
    notes: raw.notes ? String(raw.notes).slice(0, 255) : null,
  };
}

// The teachers named in the rows must exist
async function checkTeachersExist(rows) {
  const ids = [...new Set(rows.map((r) => r.teacher_id))];
  const found = await query(`SELECT id FROM teachers WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  if (found.length !== ids.length) throw new Error("الأستاذ غير موجود / Teacher not found");
}

// POST /classes/:id/sessions  { sessions: [{ date, hours, start_time, teacher_id, room, notes }], force }
// Room / teacher clashes come back as { success: false, code: 'CONFLICTS' } (HTTP 200, so the page can
// show them and ask); sending force: true saves anyway.
export async function createGroupSessions(req, res) {
  try {
    const cls = await loadClass(req.params.id);
    if (cls.group_type !== "SESSION") throw new Error("هذا الفوج ليس فوج حصص / This group is not a per-session group");
    if (["STOPPED", "ARCHIVED"].includes(cls.status)) throw new Error("الفوج متوقف / The group is stopped");
    const list = Array.isArray(req.body?.sessions) ? req.body.sessions : [];
    if (!list.length) throw new Error("أضف حصة واحدة على الأقل / Add at least one session");
    if (list.length > 100) throw new Error("100 حصة كحد أقصى / 100 sessions at most");
    const rows = list.map((s) => normalizeSession(s, cls));
    await checkTeachersExist(rows);

    if (!req.body?.force) {
      const conflicts = [];
      for (const [i, r] of rows.entries()) {
        const c = await findConflicts(cls.id, r);
        if (c.length) conflicts.push({ index: i, date: r.session_date, conflicts: c });
        // clashes between the new rows themselves
        rows.forEach((o, j) => {
          if (j <= i || o.session_date !== r.session_date || !o.start_time || !r.start_time) return;
          const a = toMin(r.start_time), b = a + r.hours * 60, x = toMin(o.start_time), y = x + o.hours * 60;
          if (x < b && y > a) conflicts.push({ index: j, date: o.session_date, conflicts: [{ type: "SELF", start: r.start_time }] });
        });
      }
      if (conflicts.length) {
        return res.json({ success: false, code: "CONFLICTS", conflicts, message: "يوجد تعارض في القاعة أو الأستاذ / Room or teacher clash" });
      }
    }

    const ids = [];
    for (const r of rows) {
      const ins = await query(
        `INSERT INTO group_sessions (class_id, session_date, start_time, hours, teacher_id, room, status, source, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, 'PLANNED', 'MANUAL', ?, ?)`,
        [cls.id, r.session_date, r.start_time, r.hours, r.teacher_id, r.room, r.notes, req.user?.id || null]
      );
      ids.push(ins.insertId);
    }
    // sessions entered for a past date are billed at once
    await generateSessionCharges();
    await audit(req, "CREATE", "group_sessions", cls.id, { count: ids.length, dates: rows.map((r) => r.session_date) });
    res.status(201).json({ success: true, ids, message: "تمت برمجة الحصص / Sessions scheduled" });
  } catch (err) {
    fail(res, err, err.status || 400);
  }
}

async function sessionChargeIds(sessionId) {
  return (await query("SELECT id FROM student_charges WHERE session_id = ? AND status = 'ACTIVE'", [sessionId])).map((r) => r.id);
}

// PUT /classes/:id/sessions/:sessionId  { date, hours, start_time, teacher_id, room, notes, status, force }
export async function updateGroupSession(req, res) {
  try {
    const cls = await loadClass(req.params.id);
    const [s] = await query("SELECT * FROM group_sessions WHERE id = ? AND class_id = ?", [req.params.sessionId, cls.id]);
    if (!s) throw Object.assign(new Error("الحصة غير موجودة / Session not found"), { status: 404 });
    const body = req.body || {};

    if (body.status === "CANCELLED") {
      if (s.status === "CANCELLED") throw new Error("الحصة ملغاة مسبقاً / Session already cancelled");
      const charges = await sessionChargeIds(s.id);
      await cancelCharges(charges, { reason: "SESSION_CANCELLED", userId: req.user?.id });
      await query("UPDATE group_sessions SET status = 'CANCELLED' WHERE id = ?", [s.id]);
      await uncountSession(s.id); // a block still open gets the hours back
      const students = await query("SELECT DISTINCT student_id FROM student_charges WHERE session_id = ?", [s.id]);
      for (const st of students) await applyCredit(st.student_id);
      await audit(req, "UPDATE", "group_sessions", s.id, { action: "CANCEL", charges: charges.length });
      return res.json({ success: true, message: "تم إلغاء الحصة / Session cancelled" });
    }

    if (s.source !== "MANUAL") throw new Error("هذه الحصة من التوقيت الأسبوعي / This session comes from the weekly timetable");
    if (s.status === "CANCELLED") throw new Error("الحصة ملغاة / Session is cancelled");
    const r = normalizeSession({
      date: body.date ?? s.session_date, hours: body.hours ?? s.hours,
      start_time: body.start_time !== undefined ? body.start_time : (s.start_time ? String(s.start_time).slice(0, 5) : null),
      teacher_id: body.teacher_id !== undefined ? body.teacher_id : s.teacher_id,
      room: body.room !== undefined ? body.room : s.room, notes: body.notes !== undefined ? body.notes : s.notes,
    }, cls);
    await checkTeachersExist([r]);
    if (!body.force) {
      const conflicts = await findConflicts(cls.id, r, s.id);
      if (conflicts.length) {
        return res.json({ success: false, code: "CONFLICTS", conflicts: [{ index: 0, date: r.session_date, conflicts }], message: "يوجد تعارض في القاعة أو الأستاذ / Room or teacher clash" });
      }
    }
    await uncountSession(s.id); // counted again below with its new date / hours
    await query(
      "UPDATE group_sessions SET session_date = ?, start_time = ?, hours = ?, teacher_id = ?, room = ?, notes = ? WHERE id = ?",
      [r.session_date, r.start_time, r.hours, r.teacher_id, r.room, r.notes, s.id]
    );
    await advanceBlocks(cls.id);
    // unpaid charges follow the new date / hours
    if (s.charged_at) {
      await query(
        `UPDATE student_charges sc SET sc.due_date = ?,
           sc.amount = IF(?, IFNULL(ROUND(sc.amount / NULLIF(sc.hours, 0) * ?, 2), sc.amount), sc.amount),
           sc.reduction = IF(?, IFNULL(ROUND(sc.reduction / NULLIF(sc.hours, 0) * ?, 2), sc.reduction), sc.reduction),
           sc.hours = ?
         WHERE sc.session_id = ? AND sc.status = 'ACTIVE'
           AND NOT EXISTS (SELECT 1 FROM payment_allocations pa WHERE pa.charge_id = sc.id)`,
        [r.session_date, cls.pricing_type === "HOUR_BASED", r.hours, cls.pricing_type === "HOUR_BASED", r.hours, r.hours, s.id]
      );
    }
    await generateSessionCharges();
    await audit(req, "UPDATE", "group_sessions", s.id, r);
    res.json({ success: true, message: "تم تعديل الحصة / Session updated" });
  } catch (err) {
    fail(res, err, err.status || 400);
  }
}

// DELETE /classes/:id/sessions/:sessionId  (only while nothing was paid on it)
export async function deleteGroupSession(req, res) {
  try {
    const cls = await loadClass(req.params.id);
    const [s] = await query("SELECT * FROM group_sessions WHERE id = ? AND class_id = ?", [req.params.sessionId, cls.id]);
    if (!s) throw Object.assign(new Error("الحصة غير موجودة / Session not found"), { status: 404 });
    if (s.source !== "MANUAL") throw new Error("هذه الحصة من التوقيت الأسبوعي / This session comes from the weekly timetable");
    const [paid] = await query(
      `SELECT COUNT(*) AS n FROM payment_allocations pa JOIN student_charges sc ON sc.id = pa.charge_id
       JOIN payments p ON p.id = pa.payment_id AND p.voided_at IS NULL WHERE sc.session_id = ?`,
      [s.id]
    );
    if (Number(paid.n) > 0) throw new Error("تم دفع هذه الحصة، يمكن إلغاؤها فقط / This session was paid; it can only be cancelled");
    await query("DELETE FROM group_sessions WHERE id = ?", [s.id]);
    await audit(req, "DELETE", "group_sessions", s.id, { date: s.session_date });
    res.json({ success: true, message: "تم حذف الحصة / Session deleted" });
  } catch (err) {
    fail(res, err, err.status || 400);
  }
}

// ---------------------------------------------------------------- billing
// GET /students/:id/billing
export async function getStudentBilling(req, res) {
  try {
    const [st] = await query("SELECT id FROM students WHERE id = ?", [req.params.id]);
    if (!st) return fail(res, new Error("التلميذ غير موجود / Student not found"), 404);
    res.json({ success: true, data: await studentBilling(Number(req.params.id)) });
  } catch (err) {
    fail(res, err, 500);
  }
}

// POST /finance/group-payments
export async function postGroupPayment(req, res) {
  const { student_id, items, amount_received, payment_date, payment_method, account_id, notes } = req.body || {};
  try {
    if (!student_id) throw new Error("يرجى اختيار التلميذ / Student required");
    const r = await createGroupPayment({
      studentId: Number(student_id), items: Array.isArray(items) ? items : [], amountReceived: Number(amount_received),
      paymentDate: payment_date, paymentMethod: payment_method, accountId: account_id, notes, userId: req.user?.id,
    });
    await audit(req, "CREATE", "payments", r.id, { receipt_number: r.receipt_number, amount_paid: r.amount_paid, group_payment: true, items });
    res.status(201).json({ success: true, message: "تم إصدار وصل السداد بنجاح / Receipt generated successfully", data: r });
  } catch (err) {
    fail(res, err, 400);
  }
}

// POST /finance/charges/:id/cancel  { reason }
export async function cancelCharge(req, res) {
  try {
    const reason = String(req.body?.reason || "").trim();
    if (!reason) throw new Error("يرجى كتابة السبب / Please write the reason");
    const [c] = await query("SELECT id, student_id, status FROM student_charges WHERE id = ?", [req.params.id]);
    if (!c) return fail(res, new Error("المستحق غير موجود / Charge not found"), 404);
    if (c.status !== "ACTIVE") throw new Error("المستحق ملغى مسبقاً / Charge already cancelled");
    await cancelCharges([c.id], { reason, userId: req.user?.id });
    await applyCredit(c.student_id);
    await audit(req, "VOID_PAYMENT", "student_charges", c.id, { reason });
    res.json({ success: true, message: "تم إلغاء المستحق / Charge cancelled" });
  } catch (err) {
    fail(res, err, 400);
  }
}

