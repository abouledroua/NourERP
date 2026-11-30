import jwt from 'jsonwebtoken';
import { query } from '../config/db.js';
import { effectivePermissions } from '../config/permissions.js';

const JWT_SECRET = process.env.JWT_SECRET || 'alnour_secret_key_2026_secure_jwt_token_academic';

export function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ success: false, message: 'مطلوب تسجيل الدخول للوصول / Authentication token required' });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({ success: false, message: 'جلسة العمل غير صالحة أو منتهية / Invalid or expired session' });
    }
    req.user = user;
    next();
  });
}

// ---- Fine-grained permissions -------------------------------------------
// Permissions are read from the database (cached briefly) so that changes made
// in Settings > Users apply without the user having to log in again.
const PERM_CACHE_TTL_MS = 15000;
const permCache = new Map(); // userId -> { at, status, role, perms:Set }

export function invalidateUserPermissions(userId) {
  if (userId === undefined) permCache.clear();
  else permCache.delete(Number(userId));
}

async function loadUserAccess(userId) {
  const hit = permCache.get(userId);
  if (hit && Date.now() - hit.at < PERM_CACHE_TTL_MS) return hit;
  const rows = await query('SELECT id, role, status, permissions FROM users WHERE id = ?', [userId]);
  const row = rows[0];
  const entry = row
    ? { at: Date.now(), status: row.status, role: row.role, perms: new Set(effectivePermissions(row)) }
    : { at: Date.now(), status: 'MISSING', role: null, perms: new Set() };
  permCache.set(userId, entry);
  return entry;
}

const FORBIDDEN_MSG = 'ليس لديك صلاحية لتنفيذ هذا الإجراء / You do not have permission for this action';

// Passes if the user has ANY of the listed permissions.
export function requirePermission(...perms) {
  return async (req, res, next) => {
    try {
      if (!req.user) return res.status(401).json({ success: false, message: 'Authentication required' });
      const access = await loadUserAccess(Number(req.user.id));
      if (access.status !== 'ACTIVE') {
        return res.status(403).json({ success: false, message: 'الحساب معطل / Account is deactivated' });
      }
      if (access.role === 'SUPER_ADMIN' || perms.some(p => access.perms.has(p))) {
        req.permissions = access.perms;
        return next();
      }
      return res.status(403).json({ success: false, code: 'FORBIDDEN', message: FORBIDDEN_MSG, required: perms });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  };
}

export async function requireSuperAdmin(req, res, next) {
  try {
    const access = req.user ? await loadUserAccess(Number(req.user.id)) : null;
    if (access && access.status === 'ACTIVE' && access.role === 'SUPER_ADMIN') return next();
    return res.status(403).json({ success: false, code: 'FORBIDDEN', message: FORBIDDEN_MSG });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

export function authorizeRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: 'ليس لديك صلاحية لتنفيذ هذا الإجراء / Unauthorized access for your role'
      });
    }
    next();
  };
}
