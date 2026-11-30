import { Router } from 'express';
import { listRooms, createRoom, updateRoom, deleteRoom } from '../controllers/roomController.js';
import { authenticateToken, requirePermission } from '../middlewares/auth.js';

const router = Router();

router.get('/', authenticateToken, listRooms);
router.post('/', authenticateToken, requirePermission('rooms.create'), createRoom);
router.put('/:id', authenticateToken, requirePermission('rooms.edit'), updateRoom);
router.delete('/:id', authenticateToken, requirePermission('rooms.delete'), deleteRoom);

export default router;
