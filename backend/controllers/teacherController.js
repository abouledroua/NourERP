import { query, executeTransaction } from '../config/db.js';
import { logAudit } from '../middlewares/deviceGuard.js';

export async function listTeachers(req, res) {
  const { status, search } = req.query;

  try {
    let sql = `
      SELECT 
        t.*,
        (SELECT COUNT(DISTINCT class_id) FROM timetables WHERE teacher_id = t.id) AS classes_count,
        (SELECT COUNT(DISTINCT subject_id) FROM timetables WHERE teacher_id = t.id) AS subjects_count
      FROM teachers t
      WHERE 1=1
    `;
    const params = [];

    if (status) {
      sql += ' AND t.status = ?';
      params.push(status);
    }
    if (search) {
      sql += ` AND (
        t.first_name LIKE ? 
        OR t.last_name LIKE ? 
        OR CONCAT(t.first_name, ' ', t.last_name) LIKE ?
        OR t.specialty LIKE ? 
        OR t.grades LIKE ?
        OR t.qualification LIKE ?
        OR t.phone LIKE ? 
        OR t.email LIKE ?
        OR t.employee_code LIKE ?
        OR t.national_id LIKE ?
      )`;
      const term = `%${search}%`;
      params.push(term, term, term, term, term, term, term, term, term, term);
    }

    sql += ' ORDER BY t.last_name ASC, t.first_name ASC';
    const teachers = await query(sql, params);
    res.json({ success: true, data: teachers });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function createTeacher(req, res) {
  const { national_id, first_name, last_name, gender, email, phone, specialty, qualification, hire_date, monthly_salary, hourly_rate, payment_type, status, photo_url, grades } = req.body;
  if (!first_name || !last_name) {
    return res.status(400).json({ success: false, message: 'الاسم واللقب مطلوبان / First name and last name required' });
  }

  try {
    const [maxRow] = await query('SELECT COALESCE(MAX(id), 0) AS max_id FROM teachers');
    const code = `TEA-${(maxRow.max_id + 1).toString().padStart(3, '0')}`;

    const result = await query(`
      INSERT INTO teachers (employee_code, national_id, first_name, last_name, gender, email, phone, specialty, qualification, hire_date, monthly_salary, hourly_rate, payment_type, status, photo_url, grades)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      code, national_id || null, first_name, last_name, gender || 'MALE', email || null,
      phone || null, specialty || null, qualification || null, hire_date || new Date(),
      monthly_salary || 0.00, hourly_rate || 0.00, payment_type || 'MONTHLY', status || 'ACTIVE', photo_url || null, grades || null
    ]);

    await logAudit(req.user?.id, req.deviceId, req.workstationName, 'CREATE', 'teachers', result.insertId, { code, first_name, last_name }, req.ip);
    res.status(201).json({ success: true, message: 'تمت إضافة الأستاذ بنجاح / Teacher added successfully', id: result.insertId, employee_code: code });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function updateTeacher(req, res) {
  const { id } = req.params;
  const fields = req.body;

  try {
    const cols = [];
    const vals = [];
    const allowed = ['national_id', 'first_name', 'last_name', 'gender', 'email', 'phone', 'specialty', 'qualification', 'hire_date', 'monthly_salary', 'hourly_rate', 'payment_type', 'status', 'photo_url', 'grades'];

    for (const key of allowed) {
      if (fields[key] !== undefined) {
        cols.push(`\`${key}\` = ?`);
        vals.push(fields[key]);
      }
    }

    if (cols.length === 0) {
      return res.status(400).json({ success: false, message: 'لا توجد حقول للتعديل / No fields to update' });
    }

    vals.push(id);
    await query(`UPDATE teachers SET ${cols.join(', ')} WHERE id = ?`, vals);

    await logAudit(req.user?.id, req.deviceId, req.workstationName, 'UPDATE', 'teachers', id, fields, req.ip);
    res.json({ success: true, message: 'تم تحديث بيانات الأستاذ بنجاح / Teacher updated successfully' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function deleteTeacher(req, res) {
  const { id } = req.params;
  try {
    await query('DELETE FROM teachers WHERE id = ?', [id]);
    await logAudit(req.user?.id, req.deviceId, req.workstationName, 'DELETE', 'teachers', id, {}, req.ip);
    res.json({ success: true, message: 'تم حذف الأستاذ بنجاح / Teacher deleted successfully' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function listSubstitutions(req, res) {
  try {
    const items = await query(`
      SELECT 
        ts.*,
        CONCAT(t1.first_name, ' ', t1.last_name) AS original_teacher_name,
        CONCAT(t2.first_name, ' ', t2.last_name) AS substitute_teacher_name,
        c.name AS class_name,
        sub.name_ar AS subject_name_ar
      FROM teacher_substitutions ts
      JOIN teachers t1 ON ts.original_teacher_id = t1.id
      JOIN teachers t2 ON ts.substitute_teacher_id = t2.id
      JOIN classes c ON ts.class_id = c.id
      JOIN subjects sub ON ts.subject_id = sub.id
      ORDER BY ts.substitution_date DESC
    `);
    res.json({ success: true, data: items });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function createSubstitution(req, res) {
  const { substitution_date, original_teacher_id, substitute_teacher_id, class_id, subject_id, start_time, end_time, reason } = req.body;
  try {
    const result = await query(`
      INSERT INTO teacher_substitutions (substitution_date, original_teacher_id, substitute_teacher_id, class_id, subject_id, start_time, end_time, reason, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SCHEDULED')
    `, [substitution_date, original_teacher_id, substitute_teacher_id, class_id, subject_id, start_time, end_time, reason || null]);

    res.status(201).json({ success: true, message: 'تم تسجيل حصة الاستخلاف / Substitution registered', id: result.insertId });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function listSubjects(req, res) {
  const { trackId } = req.query;
  try {
    let sql = `
      SELECT s.*, t.name_ar AS track_name_ar 
      FROM subjects s 
      JOIN academic_tracks t ON s.academic_track_id = t.id
      WHERE 1=1
    `;
    const params = [];
    if (trackId) {
      sql += ' AND s.academic_track_id = ?';
      params.push(trackId);
    }
    sql += ' ORDER BY s.name_ar ASC';
    const subjects = await query(sql, params);
    res.json({ success: true, data: subjects });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function payTeacher(req, res) {
  // teacher id comes from the URL (/teachers/:teacher_id/pay) or, for older clients, the body
  const teacher_id = req.params.teacher_id || req.body.teacher_id;
  const { account_id, hours_taught, hourly_rate, amount, payment_type, notes, payment_date } = req.body;

  if (!teacher_id || amount === undefined) {
    return res.status(400).json({ success: false, message: 'بيانات الدفع غير مكتملة / Incomplete payment details' });
  }

  const total_amount = Number(amount);
  if (isNaN(total_amount) || total_amount <= 0) {
    return res.status(400).json({ success: false, message: 'المبلغ غير صحيح / Invalid amount' });
  }

  const date = payment_date || new Date().toISOString().slice(0, 10);
  const hrs = payment_type === 'MONTHLY' ? 0 : (Number(hours_taught) || 0);

  try {
    // One real transaction: payment, cash voucher and account deduction succeed or fail together
    const paymentId = await executeTransaction(async (conn) => {
      const [teachers] = await conn.query('SELECT id, first_name, last_name FROM teachers WHERE id = ?', [teacher_id]);
      if (teachers.length === 0) {
        const err = new Error('الأستاذ غير موجود / Teacher not found');
        err.status = 404;
        throw err;
      }
      const teacher = teachers[0];

      const [result] = await conn.query(
        'INSERT INTO teacher_payments (teacher_id, account_id, hours_taught, hourly_rate, total_amount, payment_date, notes) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [teacher_id, account_id || null, hrs, Number(hourly_rate) || 0, total_amount, date, notes || null]
      );

      if (account_id) {
        const year = new Date(date).getFullYear() || new Date().getFullYear();
        const [[countRow]] = await conn.query('SELECT COUNT(id) AS count FROM cash_transactions FOR UPDATE');
        const voucher_number = `CSH-${year}-${(Number(countRow.count) + 1).toString().padStart(4, '0')}`;
        const description = `Teacher Payment: ${teacher.first_name} ${teacher.last_name}${notes ? ' - ' + notes : ''}`;

        await conn.query(
          'INSERT INTO cash_transactions (voucher_number, transaction_type, category, amount, description, account_id, performed_by, transaction_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [voucher_number, 'EXPENSE', 'SALARY', total_amount, description, account_id, req.user?.id || null, date]
        );
        await conn.query('UPDATE financial_accounts SET balance = balance - ? WHERE id = ?', [total_amount, account_id]);
      }
      return result.insertId;
    });

    await logAudit(
      req.user?.id, req.deviceId, req.workstationName,
      'CREATE', 'teacher_payments', paymentId,
      { teacher_id: Number(teacher_id), amount: total_amount, payment_type, account_id: account_id || null },
      req.ip
    );

    res.status(201).json({ success: true, message: 'تم تسجيل دفع الأستاذ بنجاح / Teacher payment recorded', data: { id: paymentId, total_amount } });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
}

// GET /teachers/payments  ?teacher_id= &from= &to= &payment_type=MONTHLY|HOURLY &search= &page= &limit=
// Lists salary payments with teacher + account names, and totals for the whole filtered set.
export async function listTeacherPayments(req, res) {
  const { teacher_id, from, to, payment_type, search } = req.query;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(5000, Math.max(1, parseInt(req.query.limit, 10) || 25));

  const where = [];
  const params = [];
  if (teacher_id) { where.push('tp.teacher_id = ?'); params.push(teacher_id); }
  if (from) { where.push('tp.payment_date >= ?'); params.push(from); }
  if (to) { where.push('tp.payment_date <= ?'); params.push(to); }
  if (payment_type === 'HOURLY') where.push('tp.hours_taught > 0');
  if (payment_type === 'MONTHLY') where.push('(tp.hours_taught IS NULL OR tp.hours_taught = 0)');
  if (search) {
    where.push("(CONCAT(t.first_name, ' ', t.last_name) LIKE ? OR CONCAT(t.last_name, ' ', t.first_name) LIKE ? OR t.employee_code LIKE ? OR tp.notes LIKE ?)");
    const like = `%${search}%`;
    params.push(like, like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  try {
    const [totals] = await query(
      `SELECT COUNT(tp.id) AS count,
              COALESCE(SUM(tp.total_amount), 0) AS total_amount,
              COALESCE(SUM(tp.hours_taught), 0) AS total_hours,
              COUNT(DISTINCT tp.teacher_id) AS teachers_count
       FROM teacher_payments tp
       JOIN teachers t ON tp.teacher_id = t.id
       ${whereSql}`,
      params
    );

    const rows = await query(
      `SELECT tp.id, tp.teacher_id, tp.account_id, tp.hours_taught, tp.hourly_rate, tp.total_amount,
              tp.payment_date, tp.notes, tp.created_at,
              CASE WHEN tp.hours_taught > 0 THEN 'HOURLY' ELSE 'MONTHLY' END AS payment_type,
              t.employee_code, t.first_name, t.last_name, t.specialty,
              fa.name AS account_name
       FROM teacher_payments tp
       JOIN teachers t ON tp.teacher_id = t.id
       LEFT JOIN financial_accounts fa ON tp.account_id = fa.id
       ${whereSql}
       ORDER BY tp.payment_date DESC, tp.id DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    );

    res.json({
      success: true,
      data: rows,
      totals: {
        count: Number(totals.count),
        total_amount: Number(totals.total_amount),
        total_hours: Number(totals.total_hours),
        teachers_count: Number(totals.teachers_count)
      },
      pagination: { page, limit, total: Number(totals.count), pages: Math.max(1, Math.ceil(Number(totals.count) / limit)) }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}
