import { Router } from 'express';
import { 
  listStudents, 
  getStudentDossier, 
  createStudent, 
  updateStudent, 
  deleteStudent, 
  exportStudentsExcel,
  assignStudentToClass,
  removeStudentFromClass,
  recalculateDebts
} from '../controllers/studentController.js';
import { authenticateToken, requirePermission } from '../middlewares/auth.js';

const router = Router();

router.get('/', authenticateToken, listStudents);
router.post('/recalculate-debts', authenticateToken, requirePermission('students.recalculate_debts'), recalculateDebts);
router.get('/export/excel', authenticateToken, requirePermission('students.export'), exportStudentsExcel);
router.get('/:id', authenticateToken, getStudentDossier);
router.post('/', authenticateToken, requirePermission('students.create'), createStudent);
router.put('/:id', authenticateToken, requirePermission('students.edit'), updateStudent);
router.delete('/:id', authenticateToken, requirePermission('students.delete'), deleteStudent);

// Multi-class enrollment management
router.post('/:id/classes', authenticateToken, requirePermission('students.assign_class'), assignStudentToClass);
router.delete('/:id/classes/:classId', authenticateToken, requirePermission('students.remove_class'), removeStudentFromClass);

export default router;
