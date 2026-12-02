import jwt from 'jsonwebtoken';
import { query } from '../config/db.js';
import { effectivePermissions } from '../config/permissions.js';
import { JWT_SECRET } from '../config/secrets.js';


// ---- Session cookie ------------------------------------------------------
// Same JWT as the Authorization header, in an HttpOnly cookie, so that <img>
// requests for uploaded photos can be authenticated.
export const SESSION_COOKIE = 'alnour_session';

export function setSessionCookie(res, token, maxAgeDays = 7) {
  res.cookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: maxAgeDays * 86400000 });
}

export function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

function cookieToken(req) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i).trim() === SESSION_COOKIE) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

const bearerToken = (req) => {
  const h = req.headers['authorization'];
  return h && h.startsWith('Bearer ') ? h.slice(7) : null;
};

// Requests a user with a forced password change may still make
const PASSWORD_CHANGE_ALLOWED = ['/api/auth/profile', '/api/auth/change-password', '/api/auth/logout', '/api/auth/events'];

export async function authenticateToken(req, res, next) {
  const token = bearerToken(req);
  if (!token) {
    return res.status(401).json({ success: false, message: 'مطلوب تسجيل الدخول للوصول / Authentication token required' });
  }

  let user;
  try {
    user = jwt.verify(token, JWT_SECRET);
  } catch {
    // 401 so the app sends the user back to the login page
    return res.status(401).json({ success: false, message: 'جلسة العمل غير صالحة أو منتهية / Invalid or expired session' });
  }
  req.user = user;

  // Parent sessions may only use the parent space (which checks each child
  // belongs to the parent). Every staff endpoint is off limits to them.
  if (user.role === 'PARENT') {
    const p = req.originalUrl.split('?')[0];
    if (!p.startsWith('/api/parent/') || p.startsWith('/api/parent/lookup')) {
      return res.status(403).json({ success: false, code: 'FORBIDDEN', message: 'غير مسموح لحساب الولي / Not available to parent accounts' });
    }
    return next();
  }

  // Staff accounts: block deactivated users and enforce a pending password change
  if (user.role !== 'PARENT' && user.id) {
    try {
      const access = await loadUserAccess(Number(user.id));
      if (access.status !== 'ACTIVE') {
        return res.status(401).json({ success: false, code: 'ACCOUNT_INACTIVE', message: 'الحساب معطل / Account is deactivated' });
      }
      const path = req.originalUrl.split('?')[0];
      if (access.mustChangePassword && !PASSWORD_CHANGE_ALLOWED.includes(path)) {
        return res.status(403).json({ success: false, code: 'PASSWORD_CHANGE_REQUIRED', message: 'يجب تغيير كلمة المرور أولاً / You must change your password first' });
      }
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }
  next();
}

// Uploaded files (student / teacher photos): any signed-in staff or parent session
// Staff: any photo. Parents: only photos of their own children.
export async function requireUploadAuth(req, res, next) {
  const token = bearerToken(req) || cookieToken(req);
  if (!token) return res.status(401).send('Authentication required');
  let user;
  try {
    user = jwt.verify(token, JWT_SECRET);
  } catch {
    return res.status(401).send('Invalid or expired session');
  }
  if (user.role !== 'PARENT') return next();

  try {
    // req.path is relative to the /Uploads mount, e.g. /Students/student-123.png
    const file = decodeURIComponent(req.path.split('/').pop() || '');
    if (!file || !/^\/Students\//i.test(req.path) || !user.guardianId) return res.status(403).send('Forbidden');
    const rows = await query(
      `SELECT 1 FROM students s
       JOIN student_guardian_mapping sgm ON sgm.student_id = s.id
       WHERE sgm.guardian_id = ? AND s.photo_url LIKE ? LIMIT 1`,
      [user.guardianId, `%/${file}`]
    );
    if (rows.length === 0) return res.status(403).send('Forbidden');
    next();
  } catch (err) {
    res.status(500).send(err.message);
  }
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
  const rows = await query('SELECT id, role, status, permissions, must_change_password FROM users WHERE id = ?', [userId]);
  const row = rows[0];
  const entry = row
    ? { at: Date.now(), status: row.status, role: row.role, perms: new Set(effectivePermissions(row)), mustChangePassword: !!Number(row.must_change_password) }
    : { at: Date.now(), status: 'MISSING', role: null, perms: new Set(), mustChangePassword: false };
  permCache.set(userId, entry);
  return entry;
}

const FORBIDDEN_MSG = 'ليس لديك صلاحية لتنفيذ هذا الإجراء / You do not have permission for this action';

// Passes if the user has ANY of the listed permissions.
export function requirePermission(...perms) {
  return async (req, res, next) => {
    try {
      if (!req.user) return res.status(401).json({ success: false, message: 'مطلوب تسجيل الدخول / Authentication required' });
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
