// Set a new password for a user (for example after copying the old app, whose passwords are encrypted).
//
//   node scripts/reset-password.js <username> [--database <name>] [--keep]
//
// The password is typed twice and never shown. By default the user must choose another one at
// their next login; --keep lets them keep this one. The database is DB_NAME from .env unless
// --database is given.
import readline from 'readline';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const username = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1] === '--database'));
const database = opt('database');
const keep = args.includes('--keep');
if (!username || (database && !/^[A-Za-z0-9_]+$/.test(database))) {
  console.error('Usage: node scripts/reset-password.js <username> [--database <name>] [--keep]');
  process.exit(1);
}
if (database) process.env.DB_NAME = database;

const { query, getPool } = await import('../config/db.js');
const bcrypt = (await import('bcryptjs')).default;

// one reader for both questions; what is typed is not echoed
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
let muted = false;
const write = rl._writeToOutput?.bind(rl);
rl._writeToOutput = (s) => { if (!muted && write) write(s); };
const lines = [];
const waiting = [];
rl.on('line', (l) => (waiting.length ? waiting.shift()(l) : lines.push(l)));
rl.on('close', () => { while (waiting.length) waiting.shift()(''); });
function askHidden(prompt) {
  process.stdout.write(prompt);
  muted = true;
  return new Promise((resolve) => {
    const done = (l) => { muted = false; process.stdout.write('\n'); resolve(l); };
    if (lines.length) done(lines.shift()); else waiting.push(done);
  });
}

async function main() {
  const [user] = await query('SELECT id, username, role, status FROM users WHERE username = ?', [username]);
  if (!user) throw new Error(`No user named '${username}' in database '${process.env.DB_NAME || 'alnour_erp_db'}'.`);
  console.log(`User '${user.username}' (${user.role}, ${user.status}) in database '${process.env.DB_NAME || 'alnour_erp_db'}'.`);
  const p1 = await askHidden('New password: ');
  if (p1.length < 6) throw new Error('The password must have at least 6 characters.');
  const p2 = await askHidden('Type it again: ');
  if (p1 !== p2) throw new Error('The two passwords are different. Nothing changed.');
  await query('UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?', [await bcrypt.hash(p1, 10), keep ? 0 : 1, user.id]);
  console.log(`Password set for '${user.username}'.${keep ? '' : ' They will be asked to choose another one at their next login.'}`);
}

try {
  await main();
  rl.close();
  await (await getPool()).end();
  process.exit(0);
} catch (err) {
  console.error(err.message);
  rl.close();
  process.exit(1);
}
