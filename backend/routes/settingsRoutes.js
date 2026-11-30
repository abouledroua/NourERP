import { Router } from 'express';
import { getSettings, updateSettings, toggleTrack, triggerBackup, getBackupsList, restoreBackup, createAcademicYear, createTrack, editTrack, deleteTrack } from '../controllers/settingsController.js';
import { authenticateToken, requirePermission } from '../middlewares/auth.js';

const router = Router();

router.get('/', authenticateToken, getSettings);
router.post('/', authenticateToken, requirePermission('settings.edit_general'), updateSettings);
router.put('/tracks/:id', authenticateToken, requirePermission('settings.manage_tracks'), toggleTrack);

router.post('/backup', authenticateToken, requirePermission('settings.backup'), triggerBackup);
router.get('/backups', authenticateToken, requirePermission('settings.backup', 'settings.restore'), getBackupsList);
router.post('/restore', authenticateToken, requirePermission('settings.restore'), restoreBackup);
router.post('/years', authenticateToken, requirePermission('settings.manage_years'), createAcademicYear);
router.post('/tracks', authenticateToken, requirePermission('settings.manage_tracks'), createTrack);
router.put('/tracks/:id/edit', authenticateToken, requirePermission('settings.manage_tracks'), editTrack);
router.delete('/tracks/:id', authenticateToken, requirePermission('settings.manage_tracks'), deleteTrack);

export default router;
