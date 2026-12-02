// Account safety at startup:
//  - the first administrator gets a random password (never "admin123") that
//    must be changed at first login;
//  - any existing account still using a known default password is flagged so
//    its owner has to choose a new one before using the app.
import bcrypt from 'bcryptjs';
import { query } from '../config/db.js';
import { randomPassword, writePrivateFile, WEAK_DEFAULT_PASSWORDS, DATA_DIR } from '../config/secrets.js';

export async function ensureMustChangeColumn() {
  const cols = await query("SHOW COLUMNS FROM users LIKE 'must_change_password'");
  if (cols.length === 0) {
    await query('ALTER TABLE users ADD COLUMN must_change_password TINYINT(1) NOT NULL DEFAULT 0 AFTER status');
    console.log("[STARTUP-CHECK] Added column 'must_change_password' to 'users'.");
  }
}

export async function createInitialAdmin() {
  const password = randomPassword(12);
  const hash = await bcrypt.hash(password, await bcrypt.genSalt(10));
  await query(
    `INSERT INTO users (username, password_hash, full_name, email, role, status, must_change_password)
     VALUES ('admin', ?, 'الإدارة العامة للنظام', 'admin@alnour-school.edu', 'SUPER_ADMIN', 'ACTIVE', 1)`,
    [hash]
  );
  const file = writePrivateFile('INITIAL_ADMIN_PASSWORD.txt',
    `Al-Nour ERP - first administrator account\r\n\r\nUsername: admin\r\nPassword: ${password}\r\n\r\n` +
    `You will be asked to choose a new password at first login. Delete this file afterwards.\r\n`);
  console.log('================================================================');
  console.log('  First administrator account created');
  console.log(`  Username: admin   Password: ${password}`);
  console.log(`  (also saved in ${file}; change it at first login)`);
  console.log('================================================================');
}

let weakCheckDone = false;
// Runs once per server process (bcrypt is slow on purpose)
export async function flagWeakDefaultPasswords() {
  if (weakCheckDone) return;
  weakCheckDone = true;
  const users = await query("SELECT id, username, password_hash FROM users WHERE must_change_password = 0 AND status = 'ACTIVE'");
  const flagged = [];
  for (const u of users) {
    for (const weak of WEAK_DEFAULT_PASSWORDS) {
      if (u.password_hash && await bcrypt.compare(weak, u.password_hash)) {
        flagged.push(u);
        break;
      }
    }
  }
  if (flagged.length > 0) {
    await query(`UPDATE users SET must_change_password = 1 WHERE id IN (${flagged.map(() => '?').join(',')})`, flagged.map(u => u.id));
    console.warn(`[SECURITY] ${flagged.length} account(s) still use a default password and must change it at next login: ${flagged.map(u => u.username).join(', ')}`);
  }
}

export { DATA_DIR };
