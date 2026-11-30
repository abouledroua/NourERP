import { Router } from 'express';
import { getClassAttendanceRoster, saveAttendanceBatch, toggleParentNotified } from '../controllers/attendanceController.js';
import { authenticateToken, requirePermission } from '../middlewares/auth.js';

const router = Router();

router.get('/roster', authenticateToken, getClassAttendanceRoster);
router.post('/batch', authenticateToken, requirePermission('attendance.save'), saveAttendanceBatch);
router.put('/:id/notify-parent', authenticateToken, requirePermission('attendance.notify_parent'), toggleParentNotified);

export default router;
