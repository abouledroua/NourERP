import { Router } from 'express';
import { listClasses, getClassById, getClassRoster, createClass, updateClass, deleteClass, batchRolloverStudents } from '../controllers/classController.js';
import {
  listGroupMonths, getGroupMembers, addGroupMember, stopGroupMember, transferGroupMember,
  listGroupSessions, createGroupSessions, updateGroupSession, deleteGroupSession
} from '../controllers/groupController.js';
import { authenticateToken, requirePermission } from '../middlewares/auth.js';

const router = Router();

router.get('/', authenticateToken, listClasses);
router.get('/:id', authenticateToken, getClassById);
router.get('/:id/roster', authenticateToken, getClassRoster);
router.post('/', authenticateToken, requirePermission('classes.create'), createClass);
router.put('/:id', authenticateToken, requirePermission('classes.edit'), updateClass);
router.delete('/:id', authenticateToken, requirePermission('classes.delete'), deleteClass);
// monthly student lists and membership changes
router.get('/:id/months', authenticateToken, listGroupMonths);
router.get('/:id/members', authenticateToken, getGroupMembers);
router.post('/:id/members', authenticateToken, requirePermission('students.assign_class'), addGroupMember);
router.post('/:id/members/:studentId/stop', authenticateToken, requirePermission('students.remove_class'), stopGroupMember);
router.post('/:id/members/:studentId/transfer', authenticateToken, requirePermission('students.assign_class'), transferGroupMember);
// dated sessions (per-session groups; regular groups billed by session/hour get them from the timetable)
router.get('/:id/sessions', authenticateToken, listGroupSessions);
router.post('/:id/sessions', authenticateToken, requirePermission('classes.edit'), createGroupSessions);
router.put('/:id/sessions/:sessionId', authenticateToken, requirePermission('classes.edit'), updateGroupSession);
router.delete('/:id/sessions/:sessionId', authenticateToken, requirePermission('classes.edit'), deleteGroupSession);
router.post('/rollover', authenticateToken, requirePermission('classes.rollover'), batchRolloverStudents);

export default router;
