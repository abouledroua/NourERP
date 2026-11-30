import { Router } from 'express';
import { listAuditLogs } from '../controllers/auditController.js';
import { authenticateToken, requirePermission } from '../middlewares/auth.js';

const router = Router();

router.get('/', authenticateToken, requirePermission('audit.view'), listAuditLogs);

export default router;
