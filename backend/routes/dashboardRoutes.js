import { Router } from 'express';
import { getDashboardData } from '../controllers/dashboardController.js';
import { authenticateToken, requirePermission } from '../middlewares/auth.js';

const router = Router();

router.get('/', authenticateToken, requirePermission('dashboard.view'), getDashboardData);

export default router;
