import { Router } from 'express';
import { listTeachers, createTeacher, updateTeacher, deleteTeacher, listSubstitutions, createSubstitution, listSubjects, payTeacher, listTeacherPayments } from '../controllers/teacherController.js';
import { authenticateToken, requirePermission } from '../middlewares/auth.js';

const router = Router();

router.get('/', authenticateToken, listTeachers);
router.post('/', authenticateToken, requirePermission('teachers.create'), createTeacher);
router.put('/:id', authenticateToken, requirePermission('teachers.edit'), updateTeacher);
router.delete('/:id', authenticateToken, requirePermission('teachers.delete'), deleteTeacher);
router.get('/payments', authenticateToken, requirePermission('teachers.pay', 'finance.view'), listTeacherPayments);
router.post('/:teacher_id/pay', authenticateToken, requirePermission('teachers.pay'), payTeacher);
router.post('/pay', authenticateToken, requirePermission('teachers.pay'), payTeacher);

router.get('/substitutions', authenticateToken, listSubstitutions);
router.post('/substitutions', authenticateToken, requirePermission('teachers.substitutions'), createSubstitution);
router.get('/subjects', authenticateToken, listSubjects);

export default router;
