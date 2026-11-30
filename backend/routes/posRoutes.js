import { Router } from 'express';
import { 
  listProducts, 
  createProduct, 
  updateProduct, 
  createPOSSale, 
  settleStoreDebt,
  listPOSSales,
  getPOSSaleDetails
} from '../controllers/posController.js';
import { authenticateToken, requirePermission } from '../middlewares/auth.js';

const router = Router();

router.get('/products', authenticateToken, listProducts);
router.post('/products', authenticateToken, requirePermission('pos.manage_products'), createProduct);
router.put('/products/:id', authenticateToken, requirePermission('pos.manage_products'), updateProduct);
router.get('/sales', authenticateToken, requirePermission('pos.view'), listPOSSales);
router.get('/sales/:id', authenticateToken, requirePermission('pos.view'), getPOSSaleDetails);
router.post('/sales', authenticateToken, requirePermission('pos.sell'), createPOSSale);
router.post('/settle-debt', authenticateToken, requirePermission('pos.settle_debt'), settleStoreDebt);

export default router;

