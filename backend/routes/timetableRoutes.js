import { Router } from 'express';
import { getTimetable, addTimetableSlot, deleteTimetableSlot } from '../controllers/timetableController.js';
import { authenticateToken, requirePermission } from '../middlewares/auth.js';

const router = Router();

router.get('/', authenticateToken, getTimetable);
router.post('/', authenticateToken, requirePermission('timetable.edit'), addTimetableSlot);
router.delete('/:id', authenticateToken, requirePermission('timetable.edit'), deleteTimetableSlot);

export default router;
