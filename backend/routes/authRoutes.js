import { Router } from 'express';
import { 
  login, 
  getProfile, 
  listUsers, 
  createUser, 
  updateUser,
  getPermissionCatalog,
  changeOwnPassword,
  logout,
  listDevices, 
  updateDeviceStatus,
  getDeviceIdentity,
  registerDevice
} from '../controllers/authController.js';
import { streamUserEvents } from '../services/liveEvents.js';
import { authenticateToken, requirePermission, requireSuperAdmin } from '../middlewares/auth.js';

const router = Router();

router.post('/login', login);
router.get('/device-identity', getDeviceIdentity);
router.post('/register-device', registerDevice);
router.get('/profile', authenticateToken, getProfile);
router.get('/events', streamUserEvents);
router.post('/change-password', authenticateToken, changeOwnPassword);
router.post('/logout', logout);
router.get('/users', authenticateToken, requireSuperAdmin, listUsers);
router.post('/users', authenticateToken, requireSuperAdmin, createUser);
router.put('/users/:id', authenticateToken, requireSuperAdmin, updateUser);
router.get('/permissions-catalog', authenticateToken, requireSuperAdmin, getPermissionCatalog);
router.get('/devices', authenticateToken, requirePermission('settings.manage_devices'), listDevices);
router.put('/devices/:id', authenticateToken, requirePermission('settings.manage_devices'), updateDeviceStatus);

export default router;
