import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { query } from '../config/db.js';
import { logAudit, cleanIp, generateDeviceKey } from '../middlewares/deviceGuard.js';
import { checkAndInitializeDefaults } from '../services/startupCheck.js';
import { effectivePermissions, sanitizePermissions, catalogForClient, roleDefaultPermissions } from '../config/permissions.js';
import { invalidateUserPermissions, setSessionCookie, clearSessionCookie } from '../middlewares/auth.js';
import { WEAK_DEFAULT_PASSWORDS } from '../config/secrets.js';
import { notifyUser } from '../services/liveEvents.js';
import { JWT_SECRET } from '../config/secrets.js';


export async function login(req, res) {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ success: false, message: 'يرجى إدخال اسم المستخدم وكلمة المرور / Username and password are required' });
  }

  try {
    let users = await query('SELECT * FROM users WHERE username = ?', [username]);
    if (users.length === 0) {
      // Check if users table is empty and re-seed admin if needed
      await checkAndInitializeDefaults();
      users = await query('SELECT * FROM users WHERE username = ?', [username]);
    }
    if (users.length === 0) {
      return res.status(401).json({ success: false, message: 'اسم المستخدم أو كلمة المرور غير صحيحة / Invalid credentials' });
    }

    const user = users[0];
    if (user.status !== 'ACTIVE') {
      return res.status(403).json({ success: false, message: 'الحساب معطل حالياً من طرف الإدارة / Account is deactivated' });
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'اسم المستخدم أو كلمة المرور غير صحيحة / Invalid credentials' });
    }

    // Update last login
    await query('UPDATE users SET last_login = NOW() WHERE id = ?', [user.id]);

    const tokenPayload = {
      id: user.id,
      username: user.username,
      full_name: user.full_name,
      role: user.role,
      email: user.email
    };

    const token = jwt.sign(tokenPayload, JWT_SECRET, { expiresIn: '7d' });

    // Device identification logic
    const clientIp = cleanIp(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1');
    const rawDeviceKey = req.headers['x-device-fingerprint'] || req.body.deviceKey;
    let deviceKey = (rawDeviceKey || '').trim().toUpperCase();

    // Ensure device key format [A-Z0-9]{5,8}
    if (!/^[A-Z0-9]{5,8}$/.test(deviceKey)) {
      deviceKey = generateDeviceKey();
    }

    let devices = await query('SELECT * FROM devices WHERE device_fingerprint = ?', [deviceKey]);
    let deviceExists = devices.length > 0;
    let workstationName = deviceExists ? devices[0].workstation_name : null;

    if (deviceExists && devices[0]?.status === 'BLOCKED') {
      return res.status(403).json({
        success: false,
        code: 'DEVICE_BLOCKED',
        message: 'محطة العمل هذه محظورة من قبل الإدارة / This workstation has been blocked by administrator'
      });
    }

    if (deviceExists) {
      await query('UPDATE devices SET last_seen = NOW(), ip_address = ? WHERE device_fingerprint = ?', [clientIp, deviceKey]);
    }

    // Log audit
    await logAudit(user.id, deviceExists ? devices[0]?.id : null, workstationName || 'Unregistered Workstation', 'LOGIN', 'users', user.id, { username }, clientIp);

    setSessionCookie(res, token);
    res.json({
      success: true,
      token,
      user: { ...tokenPayload, permissions: effectivePermissions(user), must_change_password: !!Number(user.must_change_password) },
      deviceExists,
      deviceKey,
      workstationName
    });
  } catch (err) {
    console.error('[AUTH] Login error:', err);
    res.status(500).json({ success: false, message: 'خطأ في الخادم / Server error: ' + err.message });
  }
}

export async function getDeviceIdentity(req, res) {
  try {
    const clientIp = cleanIp(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1');
    const requestedKey = (req.query.key || req.headers['x-device-fingerprint'] || '').trim().toUpperCase();

    // 1. If incoming key is valid and exists in DB
    if (/^[A-Z0-9]{5,8}$/.test(requestedKey)) {
      const devices = await query('SELECT * FROM devices WHERE device_fingerprint = ?', [requestedKey]);
      if (devices.length > 0) {
        return res.json({
          success: true,
          deviceKey: requestedKey,
          exists: true,
          workstationName: devices[0].workstation_name,
          status: devices[0].status
        });
      }
    }

    // 2. Cross-browser preservation: check if valid device exists for this machine IP
    const ipDevices = await query('SELECT * FROM devices WHERE ip_address = ? AND CHAR_LENGTH(device_fingerprint) BETWEEN 5 AND 8 ORDER BY last_seen DESC LIMIT 1', [clientIp]);
    if (ipDevices.length > 0) {
      return res.json({
        success: true,
        deviceKey: ipDevices[0].device_fingerprint,
        exists: true,
        workstationName: ipDevices[0].workstation_name,
        status: ipDevices[0].status
      });
    }

    // 3. Brand new device
    const finalKey = /^[A-Z0-9]{5,8}$/.test(requestedKey) ? requestedKey : generateDeviceKey();
    res.json({
      success: true,
      deviceKey: finalKey,
      exists: false,
      workstationName: null
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function registerDevice(req, res) {
  const { deviceKey, workstationName } = req.body;
  const clientIp = cleanIp(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1');

  const cleanKey = (deviceKey || '').trim().toUpperCase();
  const cleanName = (workstationName || '').trim();

  if (!cleanName || cleanName.length < 2) {
    return res.status(400).json({
      success: false,
      message: 'اسم محطة العمل إجباري (حرفين على الأقل) / Workstation name is mandatory (at least 2 characters)'
    });
  }

  if (!/^[A-Z0-9]{5,8}$/.test(cleanKey)) {
    return res.status(400).json({
      success: false,
      message: 'رمز الجهاز غير صالح (يجب أن يتكون من 5 إلى 8 أحرف وأرقام كبيرة) / Invalid device key (must be 5-8 uppercase alphanumeric characters)'
    });
  }

  try {
    await query(
      `INSERT INTO devices (device_fingerprint, workstation_name, ip_address, status, last_seen)
       VALUES (?, ?, ?, 'APPROVED', NOW())
       ON DUPLICATE KEY UPDATE 
         workstation_name = VALUES(workstation_name),
         last_seen = NOW(),
         ip_address = VALUES(ip_address)`,
      [cleanKey, cleanName, clientIp]
    );

    const [device] = await query('SELECT * FROM devices WHERE device_fingerprint = ?', [cleanKey]);
    await logAudit(req.user?.id || null, device?.id || null, cleanName, 'CREATE', 'devices', cleanKey, { workstation_name: cleanName, deviceKey: cleanKey }, clientIp);

    res.json({
      success: true,
      message: 'تم تسجيل وتسمية محطة العمل بنجاح / Workstation registered successfully',
      device: {
        device_fingerprint: cleanKey,
        workstation_name: cleanName,
        status: device?.status || 'APPROVED'
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function getProfile(req, res) {
  try {
    const users = await query('SELECT id, username, full_name, email, phone, role, permissions, status, must_change_password, last_login, created_at FROM users WHERE id = ?', [req.user.id]);
    if (users.length === 0) {
      return res.status(404).json({ success: false, message: 'المستخدم غير موجود / User not found' });
    }
    const { permissions, must_change_password, ...profile } = users[0];
    const bearer = (req.headers.authorization || '').split(' ')[1];
    if (bearer) setSessionCookie(res, bearer);
    res.json({ success: true, user: { ...profile, permissions: effectivePermissions(users[0]), must_change_password: !!Number(must_change_password) } });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function listUsers(req, res) {
  try {
    const users = await query('SELECT id, username, full_name, email, phone, role, permissions, status, must_change_password, last_login, created_at FROM users ORDER BY created_at DESC');
    res.json({
      success: true,
      data: users.map(u => {
        const perms = effectivePermissions(u);
        const defaults = roleDefaultPermissions(u.role);
        const custom = u.permissions != null && (perms.length !== defaults.length || perms.some(p => !defaults.includes(p)));
        return { ...u, permissions: perms, custom_permissions: custom };
      })
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function createUser(req, res) {
  const { username, password, full_name, email, phone, role, permissions, require_password_change } = req.body;
  const mustChange = require_password_change === undefined ? 1 : (require_password_change ? 1 : 0);
  if (password && WEAK_DEFAULT_PASSWORDS.includes(String(password))) {
    return res.status(400).json({ success: false, code: 'PASSWORD_TOO_WEAK', message: 'كلمة المرور هذه معروفة وغير مسموح بها / This password is publicly known and not allowed' });
  }
  if (!username || !password || !full_name) {
    return res.status(400).json({ success: false, message: 'الحقول الأساسية مطلوبة / Required fields missing' });
  }

  if (role && !VALID_ROLES.includes(role)) {
    return res.status(400).json({ success: false, message: 'دور غير صالح / Invalid role' });
  }
  if (role === 'SUPER_ADMIN' && req.user.role !== 'SUPER_ADMIN') {
    return res.status(403).json({ success: false, message: 'ليس لديك صلاحية لإنشاء هذا الدور / Not allowed to create this role' });
  }

  try {
    const salt = await bcrypt.genSalt(10);
    const hash = await bcrypt.hash(password, salt);
    const result = await query(
      `INSERT INTO users (username, password_hash, full_name, email, phone, role, permissions, status, must_change_password)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)`,
      [username, hash, full_name, email || null, phone || null, role || 'TEACHER', permsToStore(permissions), mustChange]
    );

    await logAudit(req.user.id, req.deviceId, req.workstationName, 'CREATE', 'users', result.insertId, { username, role, permissions: sanitizePermissions(permissions) }, req.ip);
    res.status(201).json({ success: true, message: 'تم إنشاء المستخدم بنجاح / User created successfully', id: result.insertId });
  } catch (err) {
    res.status(400).json({ success: false, message: 'اسم المستخدم موجود مسبقاً أو حدث خطأ / Username already exists or error: ' + err.message });
  }
}

// null/undefined => role defaults; array => explicit list
function permsToStore(permissions) {
  const clean = sanitizePermissions(permissions);
  return clean ? JSON.stringify(clean) : null;
}

export function getPermissionCatalog(req, res) {
  res.json({ success: true, data: catalogForClient() });
}

const VALID_ROLES = ['SUPER_ADMIN', 'ADMIN', 'DIRECTOR', 'TEACHER', 'CASHIER', 'SUPERVISOR'];

export async function updateUser(req, res) {
  const { id } = req.params;
  const { username, password, full_name, email, phone, role, status, permissions, require_password_change } = req.body;
  if (password && WEAK_DEFAULT_PASSWORDS.includes(String(password))) {
    return res.status(400).json({ success: false, code: 'PASSWORD_TOO_WEAK', message: 'كلمة المرور هذه معروفة وغير مسموح بها / This password is publicly known and not allowed' });
  }
  const targetId = parseInt(id, 10);

  try {
    const existing = await query('SELECT id, role FROM users WHERE id = ?', [targetId]);
    if (existing.length === 0) {
      return res.status(404).json({ success: false, message: 'المستخدم غير موجود / User not found' });
    }

    // Only a SUPER_ADMIN may modify a SUPER_ADMIN account or grant that role
    if ((existing[0].role === 'SUPER_ADMIN' || role === 'SUPER_ADMIN') && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ success: false, message: 'ليس لديك صلاحية لتعديل هذا الحساب / Not allowed to modify this account' });
    }
    if (role !== undefined && !VALID_ROLES.includes(role)) {
      return res.status(400).json({ success: false, message: 'دور غير صالح / Invalid role' });
    }
    if (status !== undefined && !['ACTIVE', 'INACTIVE'].includes(status)) {
      return res.status(400).json({ success: false, message: 'حالة غير صالحة / Invalid status' });
    }
    // Prevent locking yourself out
    if (targetId === req.user.id && ((status && status !== 'ACTIVE') || (role && role !== existing[0].role))) {
      return res.status(400).json({ success: false, message: 'لا يمكنك تعطيل حسابك أو تغيير دورك / You cannot deactivate your own account or change your own role' });
    }

    const cols = [];
    const vals = [];
    if (username !== undefined && username.trim()) { cols.push('username = ?'); vals.push(username.trim()); }
    if (full_name !== undefined && full_name.trim()) { cols.push('full_name = ?'); vals.push(full_name.trim()); }
    if (email !== undefined) { cols.push('email = ?'); vals.push(email || null); }
    if (phone !== undefined) { cols.push('phone = ?'); vals.push(phone || null); }
    if (role !== undefined) { cols.push('role = ?'); vals.push(role); }
    if (status !== undefined) { cols.push('status = ?'); vals.push(status); }
    if (permissions !== undefined) { cols.push('permissions = ?'); vals.push(permsToStore(permissions)); }
    // only for other people's accounts (your own is changed from the password screen)
    if (require_password_change !== undefined && targetId !== req.user.id) {
      cols.push('must_change_password = ?');
      vals.push(require_password_change ? 1 : 0);
    }
    if (password) {
      const hash = await bcrypt.hash(password, await bcrypt.genSalt(10));
      cols.push('password_hash = ?');
      vals.push(hash);
    }

    if (cols.length === 0) {
      return res.status(400).json({ success: false, message: 'لا توجد حقول للتعديل / No fields to update' });
    }

    vals.push(targetId);
    await query(`UPDATE users SET ${cols.join(', ')} WHERE id = ?`, vals);
    invalidateUserPermissions(targetId);
    notifyUser(targetId, 'access-changed', { status: status || null });

    await logAudit(req.user.id, req.deviceId, req.workstationName, 'UPDATE', 'users', targetId,
      { username, role, status, password_changed: !!password, permissions: permissions === undefined ? undefined : sanitizePermissions(permissions) }, req.ip);
    res.json({ success: true, message: 'تم تحديث المستخدم بنجاح / User updated successfully' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({ success: false, message: 'اسم المستخدم موجود مسبقاً / Username already exists' });
    }
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function listDevices(req, res) {
  try {
    const devices = await query('SELECT * FROM devices ORDER BY last_seen DESC');
    res.json({ success: true, data: devices });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

export async function updateDeviceStatus(req, res) {
  const { id } = req.params;
  const { status, workstation_name } = req.body;

  try {
    await query(
      `UPDATE devices SET status = ?, workstation_name = IFNULL(?, workstation_name), approved_by = ?, approved_at = NOW() WHERE id = ?`,
      [status, workstation_name, req.user.id, id]
    );
    await logAudit(req.user.id, req.deviceId, req.workstationName, 'UPDATE', 'devices', id, { status, workstation_name }, req.ip);
    res.json({ success: true, message: 'تم تحديث حالة محطة العمل بنجاح / Workstation status updated' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

// POST /auth/change-password  { current_password, new_password }  (the signed-in user)
export async function changeOwnPassword(req, res) {
  const { current_password, new_password } = req.body || {};
  if (!current_password || !new_password) {
    return res.status(400).json({ success: false, message: 'كلمة المرور الحالية والجديدة مطلوبتان / Current and new password are required' });
  }
  if (String(new_password).length < 8) {
    return res.status(400).json({ success: false, code: 'PASSWORD_TOO_SHORT', message: 'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل / Password must be at least 8 characters' });
  }
  if (WEAK_DEFAULT_PASSWORDS.includes(String(new_password)) || new_password === current_password) {
    return res.status(400).json({ success: false, code: 'PASSWORD_REUSED', message: 'اختر كلمة مرور جديدة مختلفة / Choose a different, new password' });
  }
  try {
    const [user] = await query('SELECT id, password_hash FROM users WHERE id = ?', [req.user.id]);
    if (!user || !(await bcrypt.compare(String(current_password), user.password_hash))) {
      return res.status(400).json({ success: false, code: 'WRONG_PASSWORD', message: 'كلمة المرور الحالية غير صحيحة / Current password is incorrect' });
    }
    const hash = await bcrypt.hash(String(new_password), await bcrypt.genSalt(10));
    await query('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', [hash, user.id]);
    invalidateUserPermissions(user.id);
    await logAudit(user.id, req.deviceId, req.workstationName, 'UPDATE', 'users', user.id, { action: 'CHANGE_OWN_PASSWORD' }, req.ip);
    res.json({ success: true, message: 'تم تغيير كلمة المرور / Password changed' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

// POST /auth/logout : clears the photo session cookie
export function logout(req, res) {
  clearSessionCookie(res);
  res.json({ success: true });
}
