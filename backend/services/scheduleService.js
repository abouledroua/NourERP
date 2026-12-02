// One place for schedules: the `timetables` table.
// A group's days/hours entered in its edit form are stored as timetable rows
// with source = 'GROUP'; sessions added on the Timetable page are 'MANUAL'.
// Saving a group's schedule replaces only its GROUP rows.
import { query } from '../config/db.js';

export async function ensureTimetableColumns() {
  const cols = await query("SHOW COLUMNS FROM timetables WHERE Field IN ('source', 'teacher_id', 'subject_id')");
  const byName = Object.fromEntries(cols.map(c => [c.Field, c]));
  if (!byName.source) {
    await query("ALTER TABLE timetables ADD COLUMN source VARCHAR(10) NOT NULL DEFAULT 'MANUAL', ADD INDEX idx_tt_day (day_of_week)");
    console.log("[STARTUP-CHECK] Added column 'source' to 'timetables'.");
  }
  // a group schedule may have no teacher (or subject) assigned yet
  if (byName.teacher_id && byName.teacher_id.Null === 'NO') {
    await query('ALTER TABLE timetables MODIFY teacher_id INT NULL');
  }
  if (byName.subject_id && byName.subject_id.Null === 'NO') {
    await query('ALTER TABLE timetables MODIFY subject_id INT NULL');
  }
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

// schedule: [{ day: 0-6, start: 'HH:MM', end: 'HH:MM', room }]
export function normalizeSchedule(schedule) {
  if (!Array.isArray(schedule)) return null;
  return schedule
    .map(s => ({
      day: Number(s.day),
      start: String(s.start || '').slice(0, 5),
      end: String(s.end || '').slice(0, 5),
      room: s.room ? String(s.room).trim().slice(0, 50) : null
    }))
    .filter(s => Number.isInteger(s.day) && s.day >= 0 && s.day <= 6 && TIME_RE.test(s.start) && TIME_RE.test(s.end) && s.start < s.end);
}

export async function syncGroupSchedule(classId, schedule, { teacherId = null, subjectId = null } = {}) {
  const rows = normalizeSchedule(schedule);
  if (rows === null) return; // nothing sent: keep the current schedule
  await query("DELETE FROM timetables WHERE class_id = ? AND source = 'GROUP'", [classId]);
  for (const r of rows) {
    await query(
      `INSERT INTO timetables (class_id, subject_id, teacher_id, day_of_week, start_time, end_time, room, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'GROUP')`,
      [classId, subjectId || null, teacherId || null, r.day, r.start, r.end, r.room]
    );
  }
}

export async function getGroupSchedule(classId) {
  const rows = await query(
    `SELECT day_of_week AS day, TIME_FORMAT(start_time, '%H:%i') AS start, TIME_FORMAT(end_time, '%H:%i') AS end, room
     FROM timetables WHERE class_id = ? AND source = 'GROUP' ORDER BY day_of_week, start_time`,
    [classId]
  );
  return rows;
}
