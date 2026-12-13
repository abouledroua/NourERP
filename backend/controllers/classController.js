import { query, executeTransaction } from "../config/db.js";
import { logAudit } from "../middlewares/deviceGuard.js";
import { studentDebtSql } from "../services/debtService.js";
import { syncGroupSchedule, getGroupSchedule } from "../services/scheduleService.js";
import { IN_GROUP, GROUP_COUNTS, groupCountFor } from "../services/groupMembership.js";
import { ensureCurrentMonth, addMember } from "../services/groupService.js";

const VALID_CLASS_STATUS_TRANSITIONS = {
  PENDING: ["PENDING", "ACTIVE"],
  ACTIVE: ["ACTIVE", "STOPPED"],
  STOPPED: ["STOPPED", "ACTIVE", "ARCHIVED"],
  ARCHIVED: ["ARCHIVED"],
};

function normalizeClassStatus(status) {
  return status && VALID_CLASS_STATUS_TRANSITIONS[status] ? status : "PENDING";
}

function validateClassStatusTransition(currentStatus, nextStatus) {
  const safeCurrentStatus = normalizeClassStatus(currentStatus);
  const safeNextStatus = normalizeClassStatus(nextStatus ?? safeCurrentStatus);
  const allowedStatuses = VALID_CLASS_STATUS_TRANSITIONS[safeCurrentStatus] || [
    safeCurrentStatus,
  ];

  if (!allowedStatuses.includes(safeNextStatus)) {
    throw new Error(
      "لا يمكن تغيير حالة الفوج بهذا الشكل / Status transition is not allowed",
    );
  }

  return safeNextStatus;
}

function normalizePricingType(value) {
  const normalized = String(value || "MONTH_BASED").trim();
  const mapping = {
    MONTHLY: "MONTH_BASED",
    SESSION: "SESSION_BASED",
    HOURLY: "HOUR_BASED",
    MONTH_BASED: "MONTH_BASED",
    SESSION_BASED: "SESSION_BASED",
    HOUR_BASED: "HOUR_BASED",
    BLOCK_HOURS: "BLOCK_HOURS",
    BLOCK_SESSIONS: "BLOCK_SESSIONS",
  };

  return mapping[normalized] || "MONTH_BASED";
}

// hours / sessions in one paid block (groups billed by block)
function normalizeBlockSize(pricingType, value) {
  if (!["BLOCK_HOURS", "BLOCK_SESSIONS"].includes(pricingType)) return null;
  const n = Math.round(Number(value) * 100) / 100;
  if (!(n > 0 && n <= 1000)) {
    throw new Error("يرجى تحديد عدد الساعات أو الحصص في كل فترة / Please set the hours or sessions per block");
  }
  return n;
}

// REGULAR = weekly timetable; SESSION = sessions scheduled on dates, never billed by month
function normalizeGroupType(value) {
  return value === "SESSION" ? "SESSION" : "REGULAR";
}
function pricingForType(groupType, pricingType) {
  // a per-session group has no months and no blocks: each session is paid
  return groupType === "SESSION" && ["MONTH_BASED", "BLOCK_HOURS", "BLOCK_SESSIONS"].includes(pricingType) ? "SESSION_BASED" : pricingType;
}

function canDeleteClass(classRow) {
  if (!classRow) return false;
  return (
    classRow.status === "PENDING" || Number(classRow.student_count || 0) === 0
  );
}

export async function listClasses(req, res) {
  const { academicYearId, trackId, status, search } = req.query;

  try {
    let sql = `
      SELECT 
        c.*,
        y.name AS academic_year_name,
        t.code AS track_code,
        t.name_ar AS track_name_ar,
        t.name_en AS track_name_en,
        sub.code AS subject_code,
        sub.name_ar AS subject_name_ar,
        sub.name_en AS subject_name_en,
        sub.name_fr AS subject_name_fr,
        sub.color_code AS subject_color_code,
        CONCAT(tea.first_name, ' ', tea.last_name) AS homeroom_teacher_name,
        tea.phone AS homeroom_teacher_phone,
        COALESCE(sc.cnt, 0) AS enrolled_students_count
      FROM classes c
      JOIN academic_years y ON c.academic_year_id = y.id
      JOIN academic_tracks t ON c.academic_track_id = t.id
      LEFT JOIN subjects sub ON c.subject_id = sub.id
      LEFT JOIN teachers tea ON c.homeroom_teacher_id = tea.id
      LEFT JOIN ${GROUP_COUNTS} sc ON sc.class_id = c.id
      WHERE 1=1
    `;
    const params = [];

    if (academicYearId) {
      sql += " AND c.academic_year_id = ?";
      params.push(academicYearId);
    }
    if (trackId) {
      sql += " AND c.academic_track_id = ?";
      params.push(trackId);
    }
    if (status) {
      sql += " AND c.status = ?";
      params.push(status);
    }
    if (search) {
      sql += ` AND (
        c.name LIKE ?
        OR c.matricule LIKE ?
        OR c.grade_level LIKE ?
        OR c.section LIKE ?
        OR c.classroom LIKE ?
        OR t.name_ar LIKE ?
        OR t.name_en LIKE ?
        OR sub.name_ar LIKE ?
        OR sub.name_en LIKE ?
        OR sub.name_fr LIKE ?
        OR CONCAT(tea.first_name, ' ', tea.last_name) LIKE ?
      )`;
      const term = `%${search}%`;
      params.push(term, term, term, term, term, term, term, term, term, term, term);
    }

    sql += " ORDER BY c.grade_level ASC, c.section ASC, c.name ASC";
    const classes = await query(sql, params);
    res.json({ success: true, data: classes });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function getClassById(req, res) {
  const { id } = req.params;
  try {
    const [cls] = await query(
      `
      SELECT 
        c.*,
        y.name AS academic_year_name,
        t.code AS track_code,
        t.name_ar AS track_name_ar,
        t.name_en AS track_name_en,
        sub.code AS subject_code,
        sub.name_ar AS subject_name_ar,
        sub.name_en AS subject_name_en,
        sub.name_fr AS subject_name_fr,
        sub.color_code AS subject_color_code,
        CONCAT(tea.first_name, ' ', tea.last_name) AS homeroom_teacher_name,
        tea.phone AS homeroom_teacher_phone,
        ${groupCountFor("c.id")} AS enrolled_students_count
      FROM classes c
      JOIN academic_years y ON c.academic_year_id = y.id
      JOIN academic_tracks t ON c.academic_track_id = t.id
      LEFT JOIN subjects sub ON c.subject_id = sub.id
      LEFT JOIN teachers tea ON c.homeroom_teacher_id = tea.id
      WHERE c.id = ?
    `,
      [id],
    );

    if (!cls) {
      return res
        .status(404)
        .json({ success: false, message: "الفوج غير موجود / Class not found" });
    }

    cls.schedule = await getGroupSchedule(cls.id);
    res.json({ success: true, data: cls });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function getClassRoster(req, res) {
  const { id } = req.params;
  try {
    const students = await query(
      `
      SELECT 
        s.id,
        s.matricule,
        s.first_name_ar,
        s.last_name_ar,
        s.first_name_en,
        s.last_name_en,
        s.gender,
        s.photo_url,
        s.birth_date,
        COALESCE((SELECT g.name FROM guardians g JOIN student_guardian_mapping sgm ON g.id = sgm.guardian_id WHERE sgm.student_id = s.id AND sgm.is_primary = 1 ORDER BY g.id LIMIT 1), 'ولي أمر') AS parent_name,
        COALESCE((SELECT g.phone FROM guardians g JOIN student_guardian_mapping sgm ON g.id = sgm.guardian_id WHERE sgm.student_id = s.id AND sgm.is_primary = 1 ORDER BY g.id LIMIT 1), '') AS parent_phone,
        s.status,
        se.enrolled_at AS assigned_at,
        ${studentDebtSql("s.id")} AS total_debt
      FROM students s
      LEFT JOIN student_enrollments se ON se.student_id = s.id AND se.class_id = ?
      WHERE ${IN_GROUP}
      ORDER BY s.last_name_ar ASC, s.first_name_ar ASC
    `,
      [id, id, id],
    );

    res.json({ success: true, data: students });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function createClass(req, res) {
  const {
    academic_year_id,
    academic_track_id,
    name,
    grade_level,
    section,
    capacity,
    pricing_type,
    pricing_value,
    schedule_info,
    homeroom_teacher_id,
    subject_id,
    classroom,
    schedule,
    group_type,
    auto_billing,
    block_size,
  } = req.body;
  const groupType = normalizeGroupType(group_type);
  const normalizedPricingType = pricingForType(groupType, normalizePricingType(pricing_type));
  if (!academic_year_id || !academic_track_id || !name || !subject_id) {
    return res.status(400).json({
      success: false,
      message: "يرجى ملء كافة بيانات القسم الإلزامية / Required fields missing",
    });
  }
  let blockSize;
  try {
    blockSize = normalizeBlockSize(normalizedPricingType, block_size);
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }

  try {
    const year = new Date().getFullYear();
    const [maxRow] = await query(
      "SELECT COALESCE(MAX(CAST(SUBSTRING_INDEX(matricule, '-', -1) AS UNSIGNED)), 0) AS max_num FROM classes WHERE matricule LIKE ?",
      [`GRP-${year}-%`],
    );
    const nextNum = (Number(maxRow.max_num) + 1).toString().padStart(3, "0");
    const matricule = `GRP-${year}-${nextNum}`;

    const result = await query(
      `
      INSERT INTO classes (matricule, academic_year_id, academic_track_id, name, grade_level, section, capacity, pricing_type, pricing_value, block_size, group_type, auto_billing, schedule_info, homeroom_teacher_id, subject_id, classroom, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      [
        matricule,
        academic_year_id,
        academic_track_id,
        name,
        grade_level,
        section || "A",
        capacity || 30,
        normalizedPricingType,
        pricing_value || 0,
        blockSize,
        groupType,
        auto_billing === false || auto_billing === 0 || auto_billing === "0" ? 0 : 1,
        schedule_info || null,
        homeroom_teacher_id || null,
        subject_id ? Number(subject_id) : null,
        classroom || null,
        "PENDING",
      ],
    );

    await logAudit(
      req.user?.id,
      req.deviceId,
      req.workstationName,
      "CREATE",
      "classes",
      result.insertId,
      { name, grade_level },
      req.ip,
    );
    // a per-session group has no weekly timetable: its sessions are scheduled on dates
    if (groupType === "REGULAR") {
      await syncGroupSchedule(result.insertId, schedule, { teacherId: homeroom_teacher_id, subjectId: subject_id });
    }
    await ensureCurrentMonth(result.insertId);
    res.status(201).json({
      success: true,
      message: "تم إنشاء الفوج/القسم بنجاح / Class created successfully",
      id: result.insertId,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function updateClass(req, res) {
  const { id } = req.params;
  const {
    name,
    grade_level,
    section,
    capacity,
    pricing_type,
    pricing_value,
    schedule_info,
    homeroom_teacher_id,
    subject_id,
    classroom,
    status,
    schedule,
    group_type,
    auto_billing,
    block_size,
  } = req.body;

  try {
    const [existingClass] = await query("SELECT * FROM classes WHERE id = ?", [
      id,
    ]);

    if (!existingClass) {
      return res.status(404).json({
        success: false,
        message: "الفوج غير موجود / Class not found",
      });
    }

    const groupType = group_type !== undefined ? normalizeGroupType(group_type) : (existingClass.group_type || "REGULAR");
    const normalizedPricingType = pricingForType(groupType, normalizePricingType(pricing_type ?? existingClass.pricing_type));
    if (groupType !== (existingClass.group_type || "REGULAR")) {
      const [used] = await query(
        "SELECT (SELECT COUNT(*) FROM student_charges WHERE class_id = ?) + (SELECT COUNT(*) FROM group_sessions WHERE class_id = ? AND source = 'MANUAL') AS n",
        [id, id],
      );
      if (Number(used.n) > 0) {
        throw new Error("لا يمكن تغيير نوع الفوج بعد بدء الفوترة أو برمجة الحصص / The group type cannot change once it has charges or sessions");
      }
    }

    const blockSize = normalizeBlockSize(normalizedPricingType, block_size ?? existingClass.block_size);

    const nextStatus = validateClassStatusTransition(
      existingClass.status,
      status ?? existingClass.status,
    );

    await query(
      `
      UPDATE classes 
      SET name = ?, grade_level = ?, section = ?, capacity = ?, pricing_type = ?, pricing_value = ?, block_size = ?, group_type = ?, auto_billing = ?, schedule_info = ?, homeroom_teacher_id = ?, subject_id = ?, classroom = ?, status = ?
      WHERE id = ?
    `,
      [
        name ?? existingClass.name,
        grade_level ?? existingClass.grade_level,
        section ?? existingClass.section,
        capacity ?? existingClass.capacity,
        normalizedPricingType,
        pricing_value ?? existingClass.pricing_value ?? 0,
        blockSize,
        groupType,
        auto_billing !== undefined ? (auto_billing === true || auto_billing === 1 || auto_billing === "1" ? 1 : 0) : existingClass.auto_billing ?? 0,
        schedule_info ?? existingClass.schedule_info ?? null,
        homeroom_teacher_id ?? existingClass.homeroom_teacher_id ?? null,
        subject_id !== undefined ? (subject_id ? Number(subject_id) : null) : (existingClass.subject_id ?? null),
        classroom ?? existingClass.classroom ?? null,
        nextStatus,
        id,
      ],
    );

    await logAudit(
      req.user?.id,
      req.deviceId,
      req.workstationName,
      "UPDATE",
      "classes",
      id,
      req.body,
      req.ip,
    );
    // the group's days/hours live in the timetable (teacher/subject follow the group)
    const teacherAfter = homeroom_teacher_id ?? existingClass.homeroom_teacher_id ?? null;
    const subjectAfter = subject_id !== undefined ? (subject_id || null) : (existingClass.subject_id ?? null);
    if (groupType === "SESSION") {
      await query("DELETE FROM timetables WHERE class_id = ? AND source = 'GROUP'", [id]);
    } else if (schedule !== undefined) {
      await syncGroupSchedule(id, schedule, { teacherId: teacherAfter, subjectId: subjectAfter });
    } else {
      await query("UPDATE timetables SET teacher_id = ?, subject_id = ? WHERE class_id = ? AND source = 'GROUP'", [teacherAfter, subjectAfter, id]);
    }
    // the group (re)starts: it gets its list for this month (no lists for the months it was stopped)
    if (["ACTIVE", "PENDING"].includes(nextStatus)) {
      await ensureCurrentMonth(id, { resume: existingClass.status === "STOPPED" });
    }
    res.json({
      success: true,
      message: "تم تعديل بيانات القسم بنجاح / Class updated successfully",
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
}

export async function deleteClass(req, res) {
  const { id } = req.params;
  try {
    const [classRecord] = await query(
      `
      SELECT c.status, ${groupCountFor("c.id")} AS student_count
      FROM classes c
      WHERE c.id = ?
    `,
      [id],
    );

    if (!classRecord) {
      return res
        .status(404)
        .json({ success: false, message: "الفوج غير موجود / Class not found" });
    }

    if (!canDeleteClass(classRecord)) {
      return res.status(400).json({
        success: false,
        message:
          "لا يمكن حذف هذا الفوج إلا إذا كان في حالة 'En lancement' أو خاليًا من التلاميذ / Only pending groups or empty groups can be deleted",
      });
    }

    await query("DELETE FROM classes WHERE id = ?", [id]);

    await logAudit(
      req.user?.id,
      req.deviceId,
      req.workstationName,
      "DELETE",
      "classes",
      id,
      {},
      req.ip,
    );
    res.json({ success: true, message: "تم حذف الفوج بنجاح / Class deleted" });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

/**
 * Multi-Year Rollover & Student Promotion Wizard
 * Batch actions: PROMOTE, RETAIN, GRADUATE, REASSIGN
 */
export async function batchRolloverStudents(req, res) {
  const { studentIds, action, targetClassId, targetAcademicYearId, remarks } =
    req.body;

  if (
    !studentIds ||
    !Array.isArray(studentIds) ||
    studentIds.length === 0 ||
    !action
  ) {
    return res.status(400).json({
      success: false,
      message:
        "يرجى تحديد التلاميذ والإجراء المطلوب / Please specify students and action",
    });
  }

  try {
    const joins = [];
    const result = await executeTransaction(async (conn) => {
      let updatedCount = 0;

      for (const studentId of studentIds) {
        if (action === "PROMOTE" || action === "REASSIGN") {
          if (!targetClassId)
            throw new Error(
              "القسم المستهدف مطلوب للترقية أو إعادة التوجيه / Target class required",
            );

          joins.push([studentId, targetClassId]);
          // Update student current class
          await conn.query(
            'UPDATE students SET current_class_id = ?, status = "ACTIVE" WHERE id = ?',
            [targetClassId, studentId],
          );

          // Record or update enrollment
          if (targetAcademicYearId) {
            await conn.query(
              `
              INSERT INTO student_enrollments (student_id, class_id, academic_year_id, enrollment_status, remarks)
              VALUES (?, ?, ?, 'PROMOTED', ?)
              ON DUPLICATE KEY UPDATE class_id = VALUES(class_id), enrollment_status = 'PROMOTED', remarks = VALUES(remarks)
            `,
              [studentId, targetClassId, targetAcademicYearId, remarks || null],
            );
          }
        } else if (action === "RETAIN") {
          // Keep current class, update enrollment status
          if (targetAcademicYearId && targetClassId) {
            await conn.query(
              "UPDATE students SET current_class_id = ? WHERE id = ?",
              [targetClassId, studentId],
            );
            await conn.query(
              `
              INSERT INTO student_enrollments (student_id, class_id, academic_year_id, enrollment_status, remarks)
              VALUES (?, ?, ?, 'RETAINED', ?)
              ON DUPLICATE KEY UPDATE enrollment_status = 'RETAINED', remarks = VALUES(remarks)
            `,
              [studentId, targetClassId, targetAcademicYearId, remarks || null],
            );
          }
        } else if (action === "GRADUATE") {
          await conn.query(
            'UPDATE students SET current_class_id = NULL, status = "GRADUATED" WHERE id = ?',
            [studentId],
          );
          if (targetAcademicYearId) {
            await conn.query(
              `
              UPDATE student_enrollments SET enrollment_status = 'GRADUATED'
              WHERE student_id = ? AND academic_year_id = ?
            `,
              [studentId, targetAcademicYearId],
            );
          }
        }
        updatedCount++;
      }

      return updatedCount;
    });

    // membership history / monthly list of the target group
    for (const [studentId, classId] of joins) {
      await addMember(Number(studentId), Number(classId), { userId: req.user?.id, note: remarks || null });
    }

    await logAudit(
      req.user?.id,
      req.deviceId,
      req.workstationName,
      "UPDATE",
      "students_rollover",
      null,
      { action, studentCount: result },
      req.ip,
    );

    res.json({
      success: true,
      message: `تم تنفيذ عملية الترحيل/الترقية بنجاح على ${result} تلميذ / Rollover executed successfully on ${result} students`,
      affectedStudents: result,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}
