import { Router } from 'express';
import { getLedgerFeed, getKPIs, createTuitionPayment, getSingleReceipt, voidTransaction, listFeeTypes, listCashTransactions, createCashTransaction, listAccounts, createAccount, updateAccount, deleteAccount, transferFunds } from '../controllers/financeController.js';
import { postGroupPayment, cancelCharge } from '../controllers/groupController.js';
import { authenticateToken, requirePermission } from '../middlewares/auth.js';

const router = Router();

router.get('/ledger', authenticateToken, requirePermission('finance.view'), getLedgerFeed);
router.get('/kpis', authenticateToken, requirePermission('finance.view'), getKPIs);
router.get('/fee-types', authenticateToken, listFeeTypes);
router.get('/receipt/:id', authenticateToken, getSingleReceipt);
router.post('/payments', authenticateToken, requirePermission('finance.collect_payment'), createTuitionPayment);
router.post('/group-payments', authenticateToken, requirePermission('finance.collect_payment'), postGroupPayment);
router.post('/charges/:id/cancel', authenticateToken, requirePermission('finance.void'), cancelCharge);
router.delete('/void/:category/:id', authenticateToken, requirePermission('finance.void'), voidTransaction);

router.get('/cash-transactions', authenticateToken, requirePermission('finance.view'), listCashTransactions);
router.post('/cash-transactions', authenticateToken, requirePermission('finance.cash_transactions'), createCashTransaction);

router.get('/accounts', authenticateToken, requirePermission('finance.view', 'teachers.pay'), listAccounts);
router.post('/accounts', authenticateToken, requirePermission('finance.manage_accounts'), createAccount);
router.put('/accounts/:id', authenticateToken, requirePermission('finance.manage_accounts'), updateAccount);
router.delete('/accounts/:id', authenticateToken, requirePermission('finance.manage_accounts'), deleteAccount);
router.post('/accounts/transfer', authenticateToken, requirePermission('finance.transfer'), transferFunds);

export default router;
