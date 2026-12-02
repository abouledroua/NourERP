// Who belongs to a group?
// A student can be enrolled in many groups (student_enrollments); students.current_class_id
// is only their latest / main group. A student is in a group when they have an
// ACTIVE enrollment in it, or it is their current group.

// SQL condition on students alias `s`; needs the class id TWICE in the params.
export const IN_GROUP = `(s.current_class_id = ? OR EXISTS (SELECT 1 FROM student_enrollments ge WHERE ge.student_id = s.id AND ge.class_id = ? AND ge.enrollment_status = 'ACTIVE'))`;

// Derived table: (class_id, cnt) = number of ACTIVE students in each group
export const GROUP_COUNTS = `(
  SELECT m.class_id, COUNT(DISTINCT m.student_id) AS cnt FROM (
    SELECT se.class_id, se.student_id FROM student_enrollments se
      JOIN students st ON st.id = se.student_id AND st.status = 'ACTIVE'
      WHERE se.enrollment_status = 'ACTIVE'
    UNION
    SELECT current_class_id AS class_id, id AS student_id FROM students
      WHERE status = 'ACTIVE' AND current_class_id IS NOT NULL
  ) m GROUP BY m.class_id
)`;

// Number of ACTIVE students in one group; needs the class id TWICE in the params.
export const GROUP_COUNT_ONE = `(SELECT COUNT(*) FROM students s WHERE s.status = 'ACTIVE' AND ${IN_GROUP})`;

// Number of ACTIVE students in the group whose id is the SQL expression `classRef` (e.g. "c.id")
export const groupCountFor = (classRef) => `(SELECT COUNT(*) FROM students gs WHERE gs.status = 'ACTIVE' AND (gs.current_class_id = ${classRef} OR EXISTS (SELECT 1 FROM student_enrollments ge2 WHERE ge2.student_id = gs.id AND ge2.class_id = ${classRef} AND ge2.enrollment_status = 'ACTIVE')))`;
