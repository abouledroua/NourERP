import { Router } from 'express';
import { getClassGradeMatrix, saveGradesBatch, computeClassReportCards, getStudentReportCard } from '../controllers/gradeController.js';
import { authenticateToken, requirePermission } from '../middlewares/auth.js';

const router = Router();

router.get('/matrix', authenticateToken, getClassGradeMatrix);
router.post('/batch', authenticateToken, requirePermission('grades.save'), saveGradesBatch);
router.post('/compute-cards', authenticateToken, requirePermission('grades.compute_cards'), computeClassReportCards);
router.get('/report-card/:studentId/:termId', authenticateToken, getStudentReportCard);

export default router;
