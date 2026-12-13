import bcrypt from "bcryptjs";
import { query, executeTransaction } from "../config/db.js";
import { logAudit } from "../middlewares/deviceGuard.js";
import { exportToExcel } from "../services/excelService.js";
import { studentDebtSql, recalculateAllDebts } from "../services/debtService.js";
import { nextDocumentNumber } from "../services/numberingService.js";
import { addMember, removeMember, LEAVE_REASONS } from "../services/groupService.js";

function normalizeGuardianNin(nin) {
  if (!nin) return "";
  return String(nin).replace(/\s+/g, "").replace(/[-_]/g, "");
}

function generateGuardianPassword(length = 12) {
  const chars =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
  let password = "";
  for (let i = 0; i < length; i += 1) {
    password += chars[Math.floor(Math.random() * chars.length)];
  }
  return password;
}

function validateUniqueGuardianNins(parents = []) {
  const seen = new Set();
  for (const parent of parents) {
    if (!parent) continue;
    const nin = normalizeGuardianNin(parent.nin);
    if (!nin) continue;
    if (seen.has(nin)) {
      throw new Error(`لا يمكن لوليين أن يشتركا في نفس الرقم التعريفي: ${nin} / Two guardians cannot share the same NIN: ${nin}`);
    }
    seen.add(nin);
  }
  return true;
}

async function createOrUpdateGuardian(
  studentId,
  parentData,
  isPrimary = false,
) {
  const relationship = parentData.relationship || "FATHER";
  const name = parentData.name?.trim() || "ولي أمر";
  const phone = parentData.phone?.trim() || null;
  const email = parentData.email?.trim()?.toLowerCase() || null;
  const job = parentData.job?.trim() || null;
  const nin = normalizeGuardianNin(parentData.nin);

  let guardianId = null;
  let passwordHash = null;
  let passwordSet = false;
  const generatedPassword = parentData.generatedPassword || parentData.password || "";

  if (nin) {
    const [existingGuardian] = await query(
      `SELECT * FROM guardians WHERE nin = ? LIMIT 1`,
      [nin]
    );

    if (existingGuardian) {
      guardianId = existingGuardian.id;

      // If the existing guardian doesn't have a password, and we generated one, save it.
      if (!existingGuardian.password_hash && generatedPassword) {
        passwordHash = await bcrypt.hash(generatedPassword, 10);
        passwordSet = true;
      } else {
        passwordHash = existingGuardian.password_hash;
      }

      // Update guardian profile
      await query(
        `UPDATE guardians SET name = ?, phone = ?, email = ?, job = ?, password_hash = ? WHERE id = ?`,
        [name, phone, email, job, passwordHash, guardianId]
      );
    }
  }

  if (!guardianId) {
    if (generatedPassword) {
      passwordHash = await bcrypt.hash(generatedPassword, 10);
      passwordSet = true;
    } else {
      passwordHash = null;
    }
    const result = await query(
      `INSERT INTO guardians (name, nin, phone, email, job, password_hash) VALUES (?, ?, ?, ?, ?, ?)`,
      [name, nin || null, phone, email, job, passwordHash]
    );
    guardianId = result.insertId;
  }

  // Insert or update mapping
  await query(
    `INSERT INTO student_guardian_mapping (student_id, guardian_id, relationship, is_primary)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE relationship = VALUES(relationship), is_primary = VALUES(is_primary)`,
    [studentId, guardianId, relationship, isPrimary ? 1 : 0]
  );

  return { guardianId, passwordSet };
}

export async function listStudents(req, res) {
  const {
    trackId,
    classId,
    status,
    search,
    debtStatus,
    limit = 100,
    offset = 0,
  } = req.query;

  try {
    let sql = `
      SELECT 
        s.*,
        c.name AS class_name,
        c.grade_level,
        t.code AS track_code,
        t.name_ar AS track_name_ar,
        t.name_en AS track_name_en,
        (
          SELECT JSON_ARRAYAGG(
            JSON_OBJECT(
              'id', g.id,
              'student_id', sgm.student_id,
              'relationship', sgm.relationship,
              'name', g.name,
              'nin', g.nin,
              'phone', g.phone,
              'email', g.email,
              'job', g.job,
              'is_primary', sgm.is_primary
            )
          )
          FROM student_guardian_mapping sgm
          JOIN guardians g ON sgm.guardian_id = g.id
          WHERE sgm.student_id = s.id
        ) AS guardians_json,
        (
          SELECT GROUP_CONCAT(DISTINCT cl.name ORDER BY cl.name SEPARATOR ', ')
          FROM student_enrollments se2
          JOIN classes cl ON se2.class_id = cl.id
          WHERE se2.student_id = s.id AND se2.enrollment_status NOT IN ('STOPPED', 'TRANSFERRED')
        ) AS all_classes_names,
        ${studentDebtSql("s.id")} AS total_debt
      FROM students s
      LEFT JOIN classes c ON s.current_class_id = c.id
      JOIN academic_tracks t ON s.academic_track_id = t.id
      WHERE 1=1
    `;
    const params = [];

    if (trackId) {
      sql += " AND s.academic_track_id = ?";
      params.push(trackId);
    }
    if (classId) {
      sql +=
        " AND (s.current_class_id = ? OR EXISTS (SELECT 1 FROM student_enrollments se WHERE se.student_id = s.id AND se.class_id = ? AND se.enrollment_status NOT IN ('STOPPED', 'TRANSFERRED')))";
      params.push(classId, classId);
    }
    if (status) {
      sql += " AND s.status = ?";
      params.push(status);
    }
    if (debtStatus === "DEBT" || debtStatus === "HAS_DEBT") {
      sql += ` AND (
        ${studentDebtSql("s.id")}
      ) > 0`;
    } else if (debtStatus === "CLEARED" || debtStatus === "NO_DEBT") {
      sql += ` AND (
        ${studentDebtSql("s.id")}
      ) <= 0`;
    }
    if (search) {
      sql += ` AND (
        s.matricule LIKE ? 
        OR s.first_name_ar LIKE ? 
        OR s.last_name_ar LIKE ? 
        OR s.first_name_en LIKE ? 
        OR s.last_name_en LIKE ? 
        OR s.phone LIKE ?
        OR s.email LIKE ?
        OR EXISTS (
          SELECT 1 FROM student_guardian_mapping sgm 
          JOIN guardians g ON sgm.guardian_id = g.id
          WHERE sgm.student_id = s.id 
          AND (g.name LIKE ? OR g.phone LIKE ? OR g.nin LIKE ?)
        )
      )`;
      const term = `%${search}%`;
      params.push(term, term, term, term, term, term, term, term, term, term);
    }

    sql += " ORDER BY s.created_at DESC LIMIT ? OFFSET ?";
    params.push(parseInt(limit, 10), parseInt(offset, 10));

    const students = await query(sql, params);
    res.json({ success: true, data: students });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function getStudentDossier(req, res) {
  const { id } = req.params;

  try {
    // 1. Basic Student Info
    const students = await query(
      `
      SELECT 
        s.*,
        c.name AS class_name,
        c.grade_level,
        t.code AS track_code,
        t.name_ar AS track_name_ar,
        t.name_en AS track_name_en
      FROM students s
      LEFT JOIN classes c ON s.current_class_id = c.id
      JOIN academic_tracks t ON s.academic_track_id = t.id
      WHERE s.id = ?
    `,
      [id],
    );

    if (students.length === 0) {
      return res.status(404).json({
        success: false,
        message: "التلميذ غير موجود / Student not found",
      });
    }
    const student = students[0];
    const [debtRow] = await query(`SELECT ${studentDebtSql('dbt.sid')} AS total_debt FROM (SELECT ? AS sid) dbt`, [id]);
    student.total_debt = Number(debtRow.total_debt) || 0;

    // 1.1 Guardians (Multiple Parents & Emergency Contacts)
    const guardiansRaw = await query(
      `
      SELECT g.id, sgm.student_id, sgm.relationship, g.name, g.nin, g.phone, g.email, g.job, sgm.is_primary
      FROM student_guardian_mapping sgm
      JOIN guardians g ON sgm.guardian_id = g.id
      WHERE sgm.student_id = ?
      ORDER BY sgm.is_primary DESC, g.id ASC
    `,
      [id],
    );

    const guardians = guardiansRaw.length > 0 ? guardiansRaw : [];

    // 2. Assigned Classes / Groups (Multi-class enrollment)
    const assignedClasses = await query(
      `
      SELECT 
        c.id,
        c.name,
        c.id AS class_id,
        c.name AS class_name,
        c.grade_level,
        c.section,
        c.classroom,
        c.capacity,
        c.status AS class_status,
        c.matricule AS class_matricule,
        c.pricing_type,
        c.pricing_value,
        c.schedule_info,
        y.name AS academic_year_name,
        t.code AS track_code,
        t.name_ar AS track_name_ar,
        t.name_en AS track_name_en,
        t.name_fr AS track_name_fr,
        sub.name_ar AS subject_name_ar,
        sub.name_en AS subject_name_en,
        sub.name_fr AS subject_name_fr,
        CONCAT(tea.first_name, ' ', tea.last_name) AS homeroom_teacher_name,
        tea.phone AS homeroom_teacher_phone,
        COALESCE(se.enrollment_status, 'ACTIVE') AS enrollment_status,
        se.roll_number,
        se.enrolled_at,
        se.remarks
      FROM classes c
      JOIN academic_tracks t ON c.academic_track_id = t.id
      JOIN academic_years y ON c.academic_year_id = y.id
      LEFT JOIN teachers tea ON c.homeroom_teacher_id = tea.id
      LEFT JOIN subjects sub ON c.subject_id = sub.id
      LEFT JOIN student_enrollments se ON se.class_id = c.id AND se.student_id = ?
      -- groups the student left (stopped / transferred) are in the group history, not here
      WHERE (se.student_id = ? AND se.enrollment_status NOT IN ('STOPPED', 'TRANSFERRED')) OR c.id = ?
      ORDER BY c.grade_level ASC, c.name ASC
    `,
      [id, id, student.current_class_id || 0],
    );

    // 3. Grades & Terms
    const grades = await query(
      `
      SELECT 
        g.*,
        sub.name_ar AS subject_name_ar,
        sub.name_en AS subject_name_en,
        sub.code AS subject_code,
        term.name AS term_name
      FROM grades g
      JOIN subjects sub ON g.subject_id = sub.id
      JOIN academic_terms term ON g.academic_term_id = term.id
      WHERE g.student_id = ?
      ORDER BY term.term_number ASC, sub.name_ar ASC
    `,
      [id],
    );

    // 4. Attendance Records Summary
    const [attendanceSummary] = await query(
      `
      SELECT 
        COUNT(id) AS total_sessions,
        SUM(CASE WHEN status = 'PRESENT' THEN 1 ELSE 0 END) AS present_count,
        SUM(CASE WHEN status LIKE 'ABSENT%' THEN 1 ELSE 0 END) AS absent_count,
        SUM(CASE WHEN status = 'LATE' THEN 1 ELSE 0 END) AS late_count
      FROM attendance
      WHERE student_id = ?
    `,
      [id],
    );

    // 5. Financial Statement (Tuition + Store)
    const tuitionPayments = await query(
      `
      SELECT p.*, ft.name_ar AS fee_name_ar
      FROM payments p
      JOIN fee_types ft ON p.fee_type_id = ft.id
      WHERE p.student_id = ? AND p.voided_at IS NULL
      ORDER BY p.payment_date DESC
    `,
      [id],
    );

    const storePurchases = await query(
      `
      SELECT ps.*
      FROM product_sales ps
      WHERE ps.student_id = ? AND ps.voided_at IS NULL
      ORDER BY ps.created_at DESC
    `,
      [id],
    );

    // 6. Preschool Milestones (if preschool)
    const milestones = await query(
      `
      SELECT pm.*, term.name AS term_name
      FROM preschool_milestones pm
      JOIN academic_terms term ON pm.academic_term_id = term.id
      WHERE pm.student_id = ?
      ORDER BY term.term_number DESC
    `,
      [id],
    );

    res.json({
      success: true,
      data: {
        student,
        guardians,
        assignedClasses,
        grades,
        attendance: attendanceSummary,
        financials: {
          tuitionPayments,
          storePurchases,
        },
        milestones,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function createStudent(req, res) {
  let {
    national_id,
    first_name_ar,
    last_name_ar,
    first_name_en,
    last_name_en,
    gender,
    birth_date,
    birth_place,
    blood_group,
    current_class_id,
    academic_track_id,
    parent_name,
    parent_phone,
    phone,
    email,
    parent_email,
    parent_job,
    parents,
    address,
    maladies,
    medical_notes,
    photo_url,
  } = req.body;

  if (!first_name_ar || !last_name_ar || !birth_date || !academic_track_id) {
    return res.status(400).json({
      success: false,
      message:
        "يرجى ملء جميع الحقول الإلزامية للتلميذ / Required fields missing",
    });
  }

  try {
    // Check for potential duplicate student (same name and birth date)
    const existing = await query(
      `
      SELECT id, matricule FROM students 
      WHERE first_name_ar = ? AND last_name_ar = ? AND birth_date = ?
    `,
      [first_name_ar.trim(), last_name_ar.trim(), birth_date],
    );

    if (existing.length > 0) {
      return res.status(409).json({
        success: false,
        message: `يوجد تلميذ مسجل مسبقاً بنفس الاسم وتاريخ الميلاد (رقم القيد: ${existing[0].matricule}) / A student with the same name and date of birth already exists (ID: ${existing[0].matricule})`,
      });
    }

    const year = new Date().getFullYear();

    // If multiple parents are sent, synchronize the primary one to the main record
    if (Array.isArray(parents) && parents.length > 0) {
      const validParents = parents.filter(
        (p) => p && (p.name?.trim() || p.phone?.trim() || p.nin?.trim()),
      );
      if (validParents.length > 0) {
        const primaryParent =
          validParents.find((p) => p.is_primary) || validParents[0];
        parent_name = primaryParent.name?.trim() || parent_name || null;
        parent_phone = primaryParent.phone?.trim() || parent_phone || null;
        parent_email =
          primaryParent.email?.trim()?.toLowerCase() || parent_email || null;
        parent_job = primaryParent.job?.trim() || parent_job || null;
      }
    }

    // Get Track Code
    let trackShort = "GEN";
    if (academic_track_id) {
      const [track] = await query(
        "SELECT code FROM academic_tracks WHERE id = ?",
        [academic_track_id],
      );
      if (track) {
        const trackShortNames = {
          PRE_SCHOOL: "PRE",
          K12_PRIMARY: "PRI",
          K12_MIDDLE: "MID",
          K12_HIGH: "HIG",
          ACADEMIC_TUTORING: "TUT",
        };
        trackShort =
          trackShortNames[track.code] ||
          track.code.substring(0, 3).toUpperCase();
      }
    }

    // One counter per prefix + year (several tracks can share a prefix, e.g.
    // TRK-1 / TRK-10 -> "TRK"), so codes never repeat, even after a deletion.
    const matricule = await nextDocumentNumber(trackShort, year, null, ["students", "matricule"]);

    const result = await query(
      `
      INSERT INTO students (
        matricule, national_id, first_name_ar, last_name_ar, first_name_en, last_name_en,
        gender, birth_date, birth_place, blood_group, current_class_id, academic_track_id,
        enrollment_date, status, phone, email, address, maladies, medical_notes, photo_url
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURDATE(), 'ACTIVE', ?, ?, ?, ?, ?, ?)
    `,
      [
        matricule,
        national_id || null,
        first_name_ar,
        last_name_ar,
        first_name_en ? first_name_en.trim().toUpperCase() : null,
        last_name_en ? last_name_en.trim().toUpperCase() : null,
        gender || "MALE",
        birth_date,
        birth_place || null,
        blood_group || null,
        current_class_id || null,
        academic_track_id,
        phone || null,
        email ? email.trim().toLowerCase() : null,
        address || null,
        maladies || null,
        medical_notes || null,
        photo_url || null,
      ],
    );

    const newStudentId = result.insertId;

    const preparedParents = Array.isArray(parents) ? parents : [];
    const validParents = preparedParents.filter(
      (p) => p && (p.name?.trim() || p.phone?.trim() || p.nin?.trim()),
    );

    validateUniqueGuardianNins(validParents);

    // Save multiple guardians in student_guardian_mapping
    const generatedPasswords = [];
    if (validParents.length > 0) {
      for (const [index, p] of validParents.entries()) {
        const normalizedNin = normalizeGuardianNin(p.nin);

        let generatedPassword = p.generatedPassword || p.password || "";
        if (!generatedPassword && normalizedNin) {
          generatedPassword = generateGuardianPassword();
        }

        const { passwordSet } = await createOrUpdateGuardian(
          newStudentId,
          { ...p, generatedPassword },
          Boolean(p.is_primary || index === 0),
        );

        if (passwordSet && normalizedNin) {
          generatedPasswords.push({
            nin: normalizedNin,
            password: generatedPassword,
            name: p.name || 'ولي أمر',
          });
        }
      }
      res.locals.generatedPasswords = generatedPasswords;
    } else if (parent_name?.trim() || parent_phone?.trim()) {
      await createOrUpdateGuardian(
        newStudentId,
        {
          relationship: "FATHER",
          name: parent_name,
          phone: parent_phone,
          email: parent_email,
          job: parent_job,
          nin: "",
        },
        true,
      );
    }

    // If assigned to class, record the enrollment (and the group's monthly list / history)
    if (current_class_id) {
      const [cls] = await query("SELECT id FROM classes WHERE id = ?", [current_class_id]);
      if (cls) {
        await addMember(newStudentId, Number(current_class_id), { userId: req.user?.id });
      }
    }

    await logAudit(
      req.user?.id,
      req.deviceId,
      req.workstationName,
      "CREATE",
      "students",
      newStudentId,
      { matricule, first_name_ar, last_name_ar },
      req.ip,
    );

    const finalGeneratedPasswords = res.locals.generatedPasswords || generatedPasswords || [];

    res.status(201).json({
      success: true,
      message: "تم تسجيل التلميذ بنجاح / Student enrolled successfully",
      data: { id: newStudentId, matricule },
      generatedPasswords: finalGeneratedPasswords,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function updateStudent(req, res) {
  const { id } = req.params;
  const fields = req.body;

  try {
    // Handle multiple guardians update
    const generatedPasswords = [];
    if (fields.parents !== undefined && Array.isArray(fields.parents)) {
      const validParents = fields.parents.filter(
        (p) => p && (p.name?.trim() || p.phone?.trim() || p.nin?.trim()),
      );
      validateUniqueGuardianNins(validParents);
      await query("DELETE FROM student_guardian_mapping WHERE student_id = ?", [id]);

      if (validParents.length > 0) {
        for (const [index, p] of validParents.entries()) {
          const normalizedNin = normalizeGuardianNin(p.nin);

          let generatedPassword = p.generatedPassword || p.password || "";
          if (!generatedPassword && normalizedNin) {
            generatedPassword = generateGuardianPassword();
          }

          const { passwordSet } = await createOrUpdateGuardian(
            id,
            { ...p, generatedPassword },
            Boolean(p.is_primary || index === 0),
          );

          if (passwordSet && normalizedNin) {
            generatedPasswords.push({
              nin: normalizedNin,
              password: generatedPassword,
              name: p.name || 'ولي أمر'
            });
          }
        }
      }
      res.locals.generatedPasswords = generatedPasswords;
    }

    const updateCols = [];
    const updateVals = [];

    const allowed = [
      "national_id",
      "first_name_ar",
      "last_name_ar",
      "first_name_en",
      "last_name_en",
      "gender",
      "birth_date",
      "birth_place",
      "blood_group",
      "current_class_id",
      "academic_track_id",
      "status",
      "phone",
      "email",
      "address",
      "maladies",
      "medical_notes",
      "photo_url",
    ];

    for (const key of allowed) {
      if (fields[key] !== undefined) {
        let val = fields[key];
        if (
          (key === "first_name_en" || key === "last_name_en") &&
          typeof val === "string"
        ) {
          val = val.trim().toUpperCase();
        } else if (key === "email" && typeof val === "string") {
          val = val.trim() ? val.trim().toLowerCase() : null;
        }
        updateCols.push(`\`${key}\` = ?`);
        updateVals.push(val);
      }
    }

    if (updateCols.length === 0) {
      return res.status(400).json({
        success: false,
        message: "لا توجد حقول للتعديل / No fields to update",
      });
    }

    updateVals.push(id);
    await query(
      `UPDATE students SET ${updateCols.join(", ")} WHERE id = ?`,
      updateVals,
    );

    if (fields.current_class_id) {
      const [cls] = await query("SELECT id FROM classes WHERE id = ?", [fields.current_class_id]);
      if (cls) {
        await addMember(Number(id), Number(fields.current_class_id), { userId: req.user?.id });
      }
    }

    await logAudit(
      req.user?.id,
      req.deviceId,
      req.workstationName,
      "UPDATE",
      "students",
      id,
      fields,
      req.ip,
    );
    res.json({
      success: true,
      message: "تم تحديث بيانات التلميذ بنجاح / Student updated successfully",
      generatedPasswords,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function deleteStudent(req, res) {
  const { id } = req.params;
  try {
    await query("DELETE FROM students WHERE id = ?", [id]);
    await logAudit(
      req.user?.id,
      req.deviceId,
      req.workstationName,
      "DELETE",
      "students",
      id,
      {},
      req.ip,
    );
    res.json({
      success: true,
      message: "تم حذف ملف التلميذ بنجاح / Student record deleted",
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

// Column titles and values of the students Excel file, in the interface language (x-lang header)
const EXPORT_TEXT = {
  ar: {
    sheet: "التلاميذ",
    cols: ["رقم التسجيل", "الاسم بالعربية", "اللقب بالعربية", "الجنس", "تاريخ الميلاد", "الفوج الحالي", "المسار الدراسي", "هاتف التلميذ", "بريد التلميذ", "اسم الولي", "هاتف الولي", "الحالة"],
    gender: { MALE: "ذكر", M: "ذكر", FEMALE: "أنثى", F: "أنثى" },
    status: { ACTIVE: "نشط مداوم", SUSPENDED: "معلق", EXPELLED: "مفصول", GRADUATED: "متخرج", TRANSFERRED: "محول" },
  },
  fr: {
    sheet: "Élèves",
    cols: ["Matricule", "Prénom (arabe)", "Nom (arabe)", "Sexe", "Date de naissance", "Groupe actuel", "Cycle", "Téléphone de l'élève", "E-mail de l'élève", "Nom du tuteur", "Téléphone du tuteur", "Statut"],
    gender: { MALE: "Masculin", M: "Masculin", FEMALE: "Féminin", F: "Féminin" },
    status: { ACTIVE: "Inscrit / Actif", SUSPENDED: "Suspendu", EXPELLED: "Exclu", GRADUATED: "Diplômé", TRANSFERRED: "Transféré" },
  },
  en: {
    sheet: "Students",
    cols: ["Student ID", "First name (Arabic)", "Last name (Arabic)", "Gender", "Date of birth", "Current group", "Track", "Student phone", "Student email", "Guardian name", "Guardian phone", "Status"],
    gender: { MALE: "Male", M: "Male", FEMALE: "Female", F: "Female" },
    status: { ACTIVE: "Enrolled / Active", SUSPENDED: "Suspended", EXPELLED: "Expelled", GRADUATED: "Graduated", TRANSFERRED: "Transferred" },
  },
};
const ddmmyyyy = (d) => {
  if (!d) return "";
  const x = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(x.getTime())) return String(d);
  return `${String(x.getDate()).padStart(2, "0")}/${String(x.getMonth() + 1).padStart(2, "0")}/${x.getFullYear()}`;
};

export async function exportStudentsExcel(req, res) {
  try {
    const lang = ["ar", "fr", "en"].includes(req.headers["x-lang"]) ? req.headers["x-lang"] : "ar";
    const L = EXPORT_TEXT[lang];
    const rows = await query(`
      SELECT
        s.matricule, s.first_name_ar, s.last_name_ar, s.gender, s.birth_date,
        c.name AS class_name, t.name_ar AS track_ar, t.name_fr AS track_fr, t.name_en AS track_en,
        s.phone, s.email,
        COALESCE((SELECT g.name FROM student_guardian_mapping sgm JOIN guardians g ON sgm.guardian_id = g.id WHERE sgm.student_id = s.id AND sgm.is_primary = 1 ORDER BY g.id LIMIT 1), '') AS guardian_name,
        COALESCE((SELECT g.phone FROM student_guardian_mapping sgm JOIN guardians g ON sgm.guardian_id = g.id WHERE sgm.student_id = s.id AND sgm.is_primary = 1 ORDER BY g.id LIMIT 1), '') AS guardian_phone,
        s.status
      FROM students s
      LEFT JOIN classes c ON s.current_class_id = c.id
      JOIN academic_tracks t ON s.academic_track_id = t.id
      ORDER BY s.matricule ASC
    `);
    const students = rows.map((r) => {
      const values = [
        r.matricule, r.first_name_ar, r.last_name_ar,
        L.gender[String(r.gender || "").toUpperCase()] || r.gender || "",
        ddmmyyyy(r.birth_date), r.class_name || "",
        r[`track_${lang}`] || r.track_ar || "",
        r.phone || "", r.email || "", r.guardian_name, r.guardian_phone,
        L.status[r.status] || r.status || "",
      ];
      return Object.fromEntries(L.cols.map((c, k) => [c, values[k]]));
    });

    const excelBuffer = exportToExcel(students, L.sheet);
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader(
      "Content-Disposition",
      "attachment; filename=students_directory.xlsx",
    );
    res.send(excelBuffer);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function assignStudentToClass(req, res) {
  const { id } = req.params;
  const { class_id, remarks, payment_amount, reduction, date } = req.body;

  if (!class_id) {
    return res.status(400).json({
      success: false,
      message: "يرجى تحديد الفوج / Class ID required",
    });
  }

  try {
    const [cls] = await query("SELECT id, name, status FROM classes WHERE id = ?", [class_id]);
    if (!cls) {
      return res
        .status(404)
        .json({ success: false, message: "الفوج غير موجود / Class not found" });
    }
    if (cls.status === "ARCHIVED") {
      return res.status(400).json({ success: false, message: "الفوج مؤرشف / The group is archived" });
    }

    // joins (or rejoins) the group: enrollment + monthly list + history
    const r = await addMember(Number(id), Number(class_id), {
      date,
      userId: req.user?.id,
      note: remarks || null,
      remarks: remarks || null,
      paymentAmount: payment_amount !== undefined && payment_amount !== "" ? Number(payment_amount) : undefined,
      reduction: reduction !== undefined && reduction !== "" ? Number(reduction) : undefined,
    });

    await logAudit(
      req.user?.id,
      req.deviceId,
      req.workstationName,
      "UPDATE",
      "students",
      id,
      { action: r.eventType || "ASSIGN_CLASS", class_id, className: cls.name },
      req.ip,
    );

    res.json({
      success: true,
      message:
        "تم إلحاق التلميذ بهذا القسم بنجاح / Student assigned to class successfully",
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

// The student leaves the group. Never deleted: kept in the group's lists as "stopped", with the reason.
export async function removeStudentFromClass(req, res) {
  const { id, classId } = req.params;
  const { date, reason, note } = req.body || {};

  try {
    await removeMember(Number(id), Number(classId), {
      date,
      type: "STOPPED",
      reason: LEAVE_REASONS.includes(reason) ? reason : "OTHER",
      note: note || null,
      userId: req.user?.id,
    });

    await logAudit(
      req.user?.id,
      req.deviceId,
      req.workstationName,
      "UPDATE",
      "students",
      id,
      { action: "UNASSIGN_CLASS", classId, reason: reason || "OTHER", note: note || null },
      req.ip,
    );

    res.json({
      success: true,
      message:
        "تم إيقاف التلميذ في هذا الفوج / Student stopped in this group",
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

// POST /students/recalculate-debts : rebuild installment chains for every student
export async function recalculateDebts(req, res) {
  try {
    const report = await recalculateAllDebts();
    await logAudit(req.user?.id, req.deviceId, req.workstationName, "UPDATE", "payments", null,
      { action: "RECALCULATE_DEBTS", before: report.before, after: report.after,
        superseded: report.receipts_superseded, excluded: report.receipts_excluded }, req.ip);
    res.json({ success: true, message: "تمت إعادة حساب الديون / Debts recalculated", data: report });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}
