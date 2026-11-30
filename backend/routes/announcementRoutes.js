import { Router } from 'express';
import { 
  listAnnouncements, 
  createAnnouncement, 
  updateAnnouncement, 
  deleteAnnouncement 
} from '../controllers/announcementController.js';
import { authenticateToken, requirePermission } from '../middlewares/auth.js';

const router = Router();

router.get('/', authenticateToken, listAnnouncements);
router.post('/', authenticateToken, requirePermission('announcements.create'), createAnnouncement);
router.put('/:id', authenticateToken, requirePermission('announcements.edit'), updateAnnouncement);
router.delete('/:id', authenticateToken, requirePermission('announcements.delete'), deleteAnnouncement);

export default router;
