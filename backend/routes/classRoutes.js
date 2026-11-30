import { Router } from 'express';
import { listClasses, getClassById, getClassRoster, createClass, updateClass, deleteClass, batchRolloverStudents } from '../controllers/classController.js';
import { authenticateToken, requirePermission } from '../middlewares/auth.js';

const router = Router();

router.get('/', authenticateToken, listClasses);
router.get('/:id', authenticateToken, getClassById);
router.get('/:id/roster', authenticateToken, getClassRoster);
router.post('/', authenticateToken, requirePermission('classes.create'), createClass);
router.put('/:id', authenticateToken, requirePermission('classes.edit'), updateClass);
router.delete('/:id', authenticateToken, requirePermission('classes.delete'), deleteClass);
router.post('/rollover', authenticateToken, requirePermission('classes.rollover'), batchRolloverStudents);

export default router;
