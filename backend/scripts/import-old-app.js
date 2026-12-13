// Copy every record of the old application's database (a_ecole) into an EMPTY database of this app.
//
//   node scripts/import-old-app.js --source a_ecole --target alnour_erp_db [--report <folder>]
//
// The target must hold no students, groups or receipts (a cleared database): the script prepares it
// like a first start of the app (tables + defaults), removes the starter users / cash account the
// app creates on an empty database, then copies the old data. Both databases must be on the same
// MySQL server (the copy uses cross-database SQL). Nothing is written to the source database.
//
// Old app -> this app
//   niveau / matiere / enseignant / salle  -> academic_tracks / subjects / teachers / rooms (same ids)
//   eleve                                  -> students (same ids; Arabic text re-decoded: the old
//                                             database stored it double-encoded)
//   groupe (regular groups)                -> classes REGULAR billed by block of hours
//                                             (block size = VOL_HOR, block price = MONTANT)
//   details_horaire_session                -> weekly timetable (current block of running groups)
//   session                                -> the group's blocks (group_months, period_type BLOCK)
//   details_eleve_session                  -> each block's student list + one charge per student and
//                                             block (TOTAL, REDUCTION). Students who left a block
//                                             (ETAT 2 stopped / 3 transferred) stay listed and their
//                                             charge is cancelled: the old app did not count it.
//   seance + details_eleve_seance          -> sessions held (counted in their block) + attendance
//   groupe_fp / seance_fp / details_eleve_fp -> per-session groups (price per hour), their dated
//                                             sessions and one charge per student and session
//   paiement / paiement_fp                 -> group receipts paying those charges (ETAT 2 = voided)
//   avance_eleve                           -> receipts kept as the student's credit; paiement.AVANCE
//                                             is paid from that credit
//   rembours_eleve(_fp)                    -> cash out "student refund"
//   paiement_ens / details / avance_ens    -> teacher payments
//   transaction / charge / source / compte -> cash in / out, transfers between accounts, accounts
//   userse                                 -> users, without a usable password: the old app kept them encrypted
//                                             (WinDev), they cannot be read back. Set one with scripts/reset-password.js
//   parametre                              -> school name, phones, address, e-mail
// Not copied (kept in the old database as an archive): certificates (attestation*), entry slips
// (bon_entree), logs, app versions, posts.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), [])
);
const SRC = args.source || 'a_ecole';
const TARGET = args.target;
const REPORT_DIR = args.report || path.join(__dirname, '..', '..', 'import-report');
const IDENT = /^[A-Za-z0-9_]+$/;
if (!TARGET || !IDENT.test(TARGET) || !IDENT.test(SRC)) {
  console.error('Usage: node scripts/import-old-app.js --source a_ecole --target <empty database> [--report <folder>]');
  process.exit(1);
}
process.env.DB_NAME = TARGET; // read by config/db.js (dotenv does not override it)

const { query, getPool } = await import('../config/db.js');
const { initializeDatabase } = await import('../database/initDb.js');
const bcrypt = (await import('bcryptjs')).default;
const { blockKey } = await import('../services/groupService.js');

const S = (table) => `\`${SRC}\`.\`${table}\``;
// old text columns hold UTF-8 bytes stored again as latin1: decode them
const FX = (col) => `NULLIF(TRIM(CONVERT(BINARY CONVERT(${col} USING latin1) USING utf8mb4)), '')`;
const today = new Date().toISOString().slice(0, 10);
const nowMonth = today.slice(0, 7);
const log = (...m) => console.log(`[IMPORT ${new Date().toISOString().slice(11, 19)}]`, ...m);
const report = { started_at: new Date().toISOString(), source: SRC, target: TARGET, steps: [], warnings: [] };
const step = (name, data) => { report.steps.push({ name, ...data }); log(name, JSON.stringify(data)); };
const warn = (msg, data) => { report.warnings.push({ msg, ...(data ? { data } : {}) }); log('WARNING', msg); };
const one = async (sql, p = []) => (await query(sql, p))[0] || {};
const n = (v) => Number(v || 0);
const round2 = (v) => Math.round(Number(v || 0) * 100) / 100;

// ------------------------------------------------------------------ 0. target
async function prepareTarget() {
  await initializeDatabase(); // creates the database if needed, tables, defaults (as a first start)
  const [{ c }] = await query(
    `SELECT (SELECT COUNT(*) FROM students) + (SELECT COUNT(*) FROM classes) + (SELECT COUNT(*) FROM payments) AS c`
  );
  if (Number(c) > 0) {
    throw new Error(`The target database '${TARGET}' is not empty (students, groups or receipts found). Clear it first.`);
  }
  // starter rows the app creates on an empty database: replaced by the old app's
  await query('DELETE FROM users');
  await query('DELETE FROM financial_accounts');
  for (const t of ['academic_tracks', 'subjects', 'teachers', 'rooms', 'academic_years', 'fee_types']) {
    await query(`DELETE FROM ${t}`);
  }
}

// ------------------------------------------------------------------ 1. reference data
async function importReference() {
  // school years: every EXERCICE used, the current one current
  const years = (await query(
    `SELECT DISTINCT y FROM (
       SELECT EXERCICE_GROUPE AS y FROM ${S('groupe')} UNION SELECT EXERCICE_GROUPE FROM ${S('groupe_fp')}
       UNION SELECT EXERCICE_PAIEMENT FROM ${S('paiement')} UNION SELECT ? ) x WHERE y BETWEEN 2000 AND 2100 ORDER BY y`,
    [Number(today.slice(0, 4))]
  )).map((r) => Number(r.y));
  const curYear = Math.max(...years.filter((y) => y <= Number(today.slice(0, 4))));
  for (const y of years) {
    await query(
      `INSERT INTO academic_years (id, name, start_date, end_date, is_current, status) VALUES (?, ?, ?, ?, ?, ?)`,
      [y, String(y), `${y}-01-01`, `${y}-12-31`, y === curYear ? 1 : 0, y === curYear ? 'ACTIVE' : 'ARCHIVED']
    );
  }
  step('school years', { count: years.length, current: curYear });

  await query(
    `INSERT INTO academic_tracks (id, code, name_ar, name_en, name_fr, is_active)
     SELECT ID_NIVEAU, LEFT(${FX('DESIGNATION')}, 20), ${FX('LONG_DESIGNATION')}, ${FX('LONG_DESIGNATION')}, ${FX('LONG_DESIGNATION')}, 1
     FROM ${S('niveau')}`
  );
  await query(`INSERT INTO academic_tracks (id, code, name_ar, name_en, name_fr, is_active) VALUES (999, 'AUTRE', 'أخرى', 'Other', 'Autre', 1)`);
  step('levels', { old: n((await one(`SELECT COUNT(*) c FROM ${S('niveau')}`)).c), new: n((await one('SELECT COUNT(*) c FROM academic_tracks')).c) });

  await query(
    `INSERT INTO subjects (id, code, name_ar, name_en, name_fr, academic_track_id)
     SELECT ID_MATIERE, LEFT(COALESCE(${FX('DESIGNATION')}, CONCAT('MAT', ID_MATIERE)), 30),
       LEFT(COALESCE(${FX('LONG_DESIGNATION')}, ${FX('DESIGNATION')}, CONCAT('MAT', ID_MATIERE)), 100),
       LEFT(COALESCE(${FX('LONG_DESIGNATION')}, ${FX('DESIGNATION')}, CONCAT('MAT', ID_MATIERE)), 100),
       LEFT(COALESCE(${FX('LONG_DESIGNATION')}, ${FX('DESIGNATION')}, CONCAT('MAT', ID_MATIERE)), 100), 999
     FROM ${S('matiere')}`
  );
  step('subjects', { old: n((await one(`SELECT COUNT(*) c FROM ${S('matiere')}`)).c), new: n((await one('SELECT COUNT(*) c FROM subjects')).c) });

  await query(
    `INSERT INTO teachers (id, employee_code, first_name, last_name, phone, specialty, status, payment_type, hourly_rate)
     SELECT ID_ENSEIGNANT, CONCAT('ENS-', ID_ENSEIGNANT), LEFT(IFNULL(${FX('PRENOM_ENS')}, ''), 50), LEFT(IFNULL(${FX('NOM_ENS')}, ''), 50),
       LEFT(${FX('TEL_ENS')}, 20), LEFT(${FX('MATIERE_ENSEIGNE')}, 100), IF(ETAT = 1, 'ACTIVE', 'RESIGNED'), 'HOURLY', 0
     FROM ${S('enseignant')}`
  );
  step('teachers', { old: n((await one(`SELECT COUNT(*) c FROM ${S('enseignant')}`)).c), new: n((await one('SELECT COUNT(*) c FROM teachers')).c) });

  await query(
    `INSERT INTO rooms (id, name, code, capacity, building, floor)
     SELECT ID_SALLE, LEFT(IFNULL(${FX('DESIGNATION')}, CONCAT('SALLE ', ID_SALLE)), 100), NULL, IF(NB_MAX > 0, NB_MAX, 30),
       LEFT(${FX('BLOC')}, 100), LEFT(${FX('ETAGE')}, 50)
     FROM ${S('salle')}`
  );
  step('rooms', { old: n((await one(`SELECT COUNT(*) c FROM ${S('salle')}`)).c), new: n((await one('SELECT COUNT(*) c FROM rooms')).c) });

  // cash accounts: same ids and balances; accounts still referenced but deleted in the old app are recreated (empty)
  await query(
    `INSERT INTO financial_accounts (id, name, balance, currency, is_default)
     SELECT ID_COMPTE, LEFT(IFNULL(${FX('DESIGNATION')}, CONCAT('COMPTE ', ID_COMPTE)), 100), ROUND(MONTANT, 2), 'DZD', ID_COMPTE = 1
     FROM ${S('compte')}`
  );
  const missingAccounts = await query(
    `SELECT DISTINCT a AS id FROM (
       SELECT ID_COMPTE a FROM ${S('paiement')} UNION SELECT ID_COMPTE FROM ${S('paiement_fp')} UNION SELECT ID_COMPTE FROM ${S('avance_eleve')}
       UNION SELECT ID_COMPTE FROM ${S('rembours_eleve')} UNION SELECT ID_COMPTE FROM ${S('paiement_ens')} UNION SELECT ID_COMPTE FROM ${S('avance_ens')}
       UNION SELECT ID_COMPTE_DU FROM ${S('transaction')} UNION SELECT ID_COMPTE_VERS FROM ${S('transaction')}) x
     WHERE a > 0 AND a NOT IN (SELECT ID_COMPTE FROM ${S('compte')})`
  );
  for (const a of missingAccounts) {
    await query(`INSERT INTO financial_accounts (id, name, balance, currency, is_default) VALUES (?, ?, 0, 'DZD', 0)`, [a.id, `ANCIEN COMPTE ${a.id} (supprimé)`]);
  }
  if (!(await one('SELECT id FROM financial_accounts WHERE is_default = 1')).id) {
    await query('UPDATE financial_accounts SET is_default = 1 ORDER BY id LIMIT 1');
  }
  step('cash accounts', { old: n((await one(`SELECT COUNT(*) c FROM ${S('compte')}`)).c), deleted_recreated: missingAccounts.length });

  // users: the old passwords are WinDev-encrypted and cannot be read back. Each user gets a random
  // password nobody knows; an administrator sets a real one with scripts/reset-password.js
  const users = await query(`SELECT ID_USER, USERNAME, TYPE FROM ${S('userse')}`);
  for (const u of users) {
    const name = String(u.USERNAME || `user${u.ID_USER}`).trim().slice(0, 50);
    await query(
      `INSERT INTO users (id, username, password_hash, full_name, role, status, must_change_password) VALUES (?, ?, ?, ?, ?, 'ACTIVE', 1)`,
      [u.ID_USER, name, await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10), name,
        Number(u.TYPE) === 1 || name.toLowerCase() === 'sadmin' ? 'SUPER_ADMIN' : 'ADMIN']
    );
  }
  step('users', { count: users.length, note: 'no usable password (old ones are encrypted): set them with scripts/reset-password.js' });

  // fee types used by old receipts (same ids as the first import) + the group tuition type
  await query(
    `INSERT INTO fee_types (id, name_ar, name_en, name_fr, default_amount, frequency, is_active) VALUES
     (9001, 'رسوم الدورة', 'Session fee', 'Frais de session', 0, 'ONCE', 0),
     (9002, 'رسوم الحصة', 'Per-class fee (FP)', 'Frais par séance (FP)', 0, 'ONCE', 0),
     (9003, 'تسبيق', 'Student advance', 'Avance élève', 0, 'ONCE', 0),
     (9004, 'رسوم الأفواج', 'Group tuition', 'Frais de groupe', 0, 'MONTHLY', 0)`
  );

  const [p] = await query(`SELECT ${FX('NOM_ECOLE')} AS name, ${FX('ADRESSE')} AS addr, ${FX('VILLE')} AS city, TEL, FIXE, ${FX('EMAIL')} AS email FROM ${S('parametre')} LIMIT 1`);
  if (p) {
    const set = async (k, v) => v && query(
      `INSERT INTO school_settings (key_name, key_value, description) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE key_value = VALUES(key_value)`,
      [k, v, k]
    );
    await set('school_name_fr', p.name); await set('school_name_en', p.name); await set('school_name_ar', p.name);
    await set('school_address', [p.addr, p.city].filter(Boolean).join(' - '));
    await set('school_phone', [p.TEL, p.FIXE].filter((x) => x && String(x).trim()).join(' / '));
    await set('school_email', p.email);
  }
  step('school settings', { school: p?.name || null });
}

// ------------------------------------------------------------------ 2. students
async function importStudents() {
  // first date each student appears (registration date)
  await query(`DROP TABLE IF EXISTS _old_first`);
  await query(
    `CREATE TABLE _old_first (id INT PRIMARY KEY, d DATE) SELECT ID_ELEVE AS id, MIN(d) AS d FROM (
       SELECT ID_ELEVE, DATE_CREATION d FROM ${S('details_eleve_session')} UNION ALL
       SELECT ID_ELEVE, DATE_CREATION FROM ${S('details_eleve_fp')} UNION ALL
       SELECT ID_ELEVE, DATE_PAIEMENT FROM ${S('paiement')}) x WHERE d > '1990-01-01' GROUP BY ID_ELEVE`
  );
  await query(
    `INSERT INTO students (id, matricule, first_name_ar, last_name_ar, first_name_en, last_name_en, gender, birth_date, birth_place,
       academic_track_id, enrollment_date, status, phone, email, address, maladies, medical_notes, created_at)
     SELECT e.ID_ELEVE,
       IF(dup.first_id = e.ID_ELEVE OR e.MATRICULE = '', IF(e.MATRICULE = '', CONCAT('OLD-', e.ID_ELEVE), e.MATRICULE), CONCAT(e.MATRICULE, '-', e.ID_ELEVE)),
       LEFT(COALESCE(${FX('e.PRENOM_ELEVE')}, ${FX('e.PRENOM_FR')}, '-'), 50), LEFT(COALESCE(${FX('e.NOM_ELEVE')}, ${FX('e.NOM_FR')}, '-'), 50),
       LEFT(${FX('e.PRENOM_FR')}, 50), LEFT(${FX('e.NOM_FR')}, 50), 'MALE',
       IF(e.DN_ELEVE > '1900-01-01', e.DN_ELEVE, '2000-01-01'), LEFT(${FX('e.LIEU_NAISSANCE')}, 100),
       IF(e.ID_NIVEAU IN (SELECT ID_NIVEAU FROM ${S('niveau')}), e.ID_NIVEAU, 999),
       COALESCE(f.d, CURDATE()), IF(e.ETAT = 1, 'ACTIVE', 'SUSPENDED'),
       LEFT(${FX('e.TEL_ELEVE')}, 30), LEFT(${FX('e.EMAIL_ELEVE')}, 100), ${FX('e.ADRESSE_ELEVE')}, ${FX('e.MALADIES')},
       NULLIF(CONCAT_WS(' | ',
         IF(${FX('e.OBS')} IS NULL, NULL, CONCAT('Obs: ', ${FX('e.OBS')})),
         IF(${FX('e.ECOLE')} IS NULL, NULL, CONCAT('Ecole: ', ${FX('e.ECOLE')})),
         IF(${FX('e.ACTIVITE')} IS NULL, NULL, CONCAT('Activité: ', ${FX('e.ACTIVITE')})),
         IF(${FX('e.SITUATION_SOCIAL')} IS NULL, NULL, CONCAT('Situation: ', ${FX('e.SITUATION_SOCIAL')})),
         IF(e.NB_FRERE > 0, CONCAT('Frères/soeurs: ', e.NB_FRERE), NULL),
         IF(${FX('e.NOM_AGENT')} IS NULL, NULL, CONCAT('Agent: ', ${FX('e.NOM_AGENT')})),
         IF(${FX('e.FACEBOOK')} IS NULL, NULL, CONCAT('Facebook: ', ${FX('e.FACEBOOK')})),
         IF(TRIM(e.CODE_BARRE) = '', NULL, CONCAT('Code barre: ', TRIM(e.CODE_BARRE)))), ''),
       COALESCE(f.d, CURDATE())
     FROM ${S('eleve')} e
     LEFT JOIN (SELECT MATRICULE, MIN(ID_ELEVE) first_id FROM ${S('eleve')} GROUP BY MATRICULE) dup ON dup.MATRICULE = e.MATRICULE
     LEFT JOIN _old_first f ON f.id = e.ID_ELEVE`
  );
  const renamed = n((await one(
    `SELECT COUNT(*) c FROM ${S('eleve')} e JOIN (SELECT MATRICULE, MIN(ID_ELEVE) first_id FROM ${S('eleve')} GROUP BY MATRICULE) d ON d.MATRICULE = e.MATRICULE WHERE d.first_id <> e.ID_ELEVE AND e.MATRICULE <> ''`
  )).c);
  step('students', {
    old: n((await one(`SELECT COUNT(*) c FROM ${S('eleve')}`)).c), new: n((await one('SELECT COUNT(*) c FROM students')).c),
    duplicate_matricules_renamed: renamed,
  });
  if (renamed) warn(`${renamed} students shared a registration number with another student: their number got "-<id>" added`);
  const badBirth = n((await one(`SELECT COUNT(*) c FROM ${S('eleve')} WHERE DN_ELEVE IS NULL OR DN_ELEVE <= '1900-01-01'`)).c);
  if (badBirth) warn(`${badBirth} students had no birth date in the old app: set to 2000-01-01`);
}

// ------------------------------------------------------------------ 3. groups, blocks, timetable
const GROUP_STATUS = { 1: 'PENDING', 2: 'ACTIVE', 3: 'STOPPED', 4: 'ARCHIVED' };
const DAYS = { dimanche: 0, lundi: 1, mardi: 2, mercredi: 3, jeudi: 4, vendredi: 5, samedi: 6 };

async function importGroups() {
  await query('DROP TABLE IF EXISTS _old_class');
  await query(`CREATE TABLE _old_class (new_id INT PRIMARY KEY, kind CHAR(1) NOT NULL, old_id INT NOT NULL, ex INT NOT NULL, UNIQUE KEY (kind, old_id, ex))`);

  const groups = await query(
    `SELECT g.ID_GROUPE, g.EXERCICE_GROUPE ex, g.NUM_GROUPE, g.DATE_CREATION, g.ETAT, g.MONTANT, g.VOL_HOR, g.NB_SEANCE, g.ID_NIVEAU,
       g.ID_MATIERE, g.MATRICULE, ${FX('g.DESIGNATION')} AS des, g.ID_SESSION_EN_COURS cur, g.EX_SESSION_EN_COURS cur_ex,
       ${FX('m.LONG_DESIGNATION')} AS mat_long, ${FX('m.DESIGNATION')} AS mat, ${FX('n.DESIGNATION')} AS niv
     FROM ${S('groupe')} g LEFT JOIN ${S('matiere')} m ON m.ID_MATIERE = g.ID_MATIERE LEFT JOIN ${S('niveau')} n ON n.ID_NIVEAU = g.ID_NIVEAU
     ORDER BY g.EXERCICE_GROUPE, g.ID_GROUPE`
  );
  const slots = await query(
    `SELECT h.ID_SESSION, h.EXERCICE_SESSION, h.ID_GROUPE, h.EXERCICE_GROUPE, LOWER(TRIM(h.JOURNEE)) j, h.HEURE_DEBUT, h.HEURE_FIN,
       h.ID_ENSEIGNANT, ${FX('s.DESIGNATION')} AS room
     FROM ${S('details_horaire_session')} h LEFT JOIN ${S('salle')} s ON s.ID_SALLE = h.ID_SALLE`
  );
  const slotKey = (g, ex) => `${g}-${ex}`;
  const slotsByGroup = new Map();
  for (const s of slots) {
    const k = slotKey(s.ID_GROUPE, s.EXERCICE_GROUPE);
    if (!slotsByGroup.has(k)) slotsByGroup.set(k, []);
    slotsByGroup.get(k).push(s);
  }
  const subjects = new Set((await query('SELECT id FROM subjects')).map((r) => r.id));
  const years = new Set((await query('SELECT id FROM academic_years')).map((r) => r.id));
  let timetableRows = 0;
  let badDays = 0;
  for (const g of groups) {
    const status = GROUP_STATUS[g.ETAT] || 'ARCHIVED';
    // the weekly timetable is the one of the group's current block (else its last block)
    let gs = (slotsByGroup.get(slotKey(g.ID_GROUPE, g.ex)) || []);
    const cur = gs.filter((s) => s.ID_SESSION === g.cur && Number(s.EXERCICE_SESSION) === Number(g.cur_ex));
    if (cur.length) gs = cur;
    else if (gs.length) {
      const lastSess = Math.max(...gs.map((s) => s.ID_SESSION));
      gs = gs.filter((s) => s.ID_SESSION === lastSess);
    }
    const teacher = gs.find((s) => s.ID_ENSEIGNANT)?.ID_ENSEIGNANT || null;
    const room = gs.find((s) => s.room)?.room || null;
    const name = `${g.des || g.mat_long || g.mat || 'GROUPE'} G${g.NUM_GROUPE}`.slice(0, 100);
    const r = await query(
      `INSERT INTO classes (matricule, academic_year_id, academic_track_id, name, grade_level, section, capacity, homeroom_teacher_id,
         subject_id, classroom, status, created_at, pricing_type, pricing_value, block_size, group_type, auto_billing)
       VALUES (?, ?, ?, ?, ?, ?, 30, ?, ?, ?, ?, ?, 'BLOCK_HOURS', ?, ?, 'REGULAR', 1)`,
      [g.MATRICULE || `OLD-G${g.ID_GROUPE}-${g.ex}`, years.has(Number(g.ex)) ? g.ex : [...years].pop(), g.ID_NIVEAU > 0 ? g.ID_NIVEAU : 999,
        name, (g.niv || 'X').slice(0, 50), String(g.NUM_GROUPE || 1), teacher, subjects.has(g.ID_MATIERE) ? g.ID_MATIERE : null,
        room ? room.slice(0, 50) : null, status, g.DATE_CREATION > '1990-01-01' ? g.DATE_CREATION : today,
        round2(g.MONTANT), Number(g.VOL_HOR) > 0 ? round2(g.VOL_HOR) : (Number(g.NB_SEANCE) > 0 ? Number(g.NB_SEANCE) : 1)]
    );
    await query('INSERT INTO _old_class (new_id, kind, old_id, ex) VALUES (?, ?, ?, ?)', [r.insertId, 'G', g.ID_GROUPE, g.ex]);
    if (status !== 'ARCHIVED') {
      for (const s of gs) {
        const dow = DAYS[String(s.j).normalize('NFD').replace(/[̀-ͯ]/g, '')];
        if (dow === undefined) { badDays++; continue; }
        await query(
          `INSERT INTO timetables (class_id, subject_id, teacher_id, day_of_week, start_time, end_time, room, source)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'GROUP')`,
          [r.insertId, subjects.has(g.ID_MATIERE) ? g.ID_MATIERE : null, s.ID_ENSEIGNANT || null, dow, s.HEURE_DEBUT, s.HEURE_FIN, s.room ? s.room.slice(0, 50) : null]
        );
        timetableRows++;
      }
    }
  }
  if (badDays) warn(`${badDays} timetable lines had an unknown day name and were skipped`);

  // per-session groups: billed per hour (MONTANT = price per hour)
  const fp = await query(
    `SELECT g.ID_GROUPE, g.EXERCICE_GROUPE ex, g.NUM_GROUPE, g.DATE_CREATION, g.ETAT, g.MONTANT, g.ID_NIVEAU, g.ID_MATIERE, g.MATRICULE,
       ${FX('g.DESIGNATION')} AS des, ${FX('m.LONG_DESIGNATION')} AS mat_long, ${FX('m.DESIGNATION')} AS mat, ${FX('n.DESIGNATION')} AS niv
     FROM ${S('groupe_fp')} g LEFT JOIN ${S('matiere')} m ON m.ID_MATIERE = g.ID_MATIERE LEFT JOIN ${S('niveau')} n ON n.ID_NIVEAU = g.ID_NIVEAU`
  );
  for (const g of fp) {
    const name = `${g.des || g.mat_long || g.mat || 'GROUPE'} G${g.NUM_GROUPE}`.slice(0, 100);
    const r = await query(
      `INSERT INTO classes (matricule, academic_year_id, academic_track_id, name, grade_level, section, capacity, subject_id, status, created_at,
         pricing_type, pricing_value, group_type, auto_billing)
       VALUES (?, ?, ?, ?, ?, ?, 30, ?, ?, ?, 'HOUR_BASED', ?, 'SESSION', 1)`,
      [g.MATRICULE || `OLD-FP${g.ID_GROUPE}-${g.ex}`, years.has(Number(g.ex)) ? g.ex : [...years].pop(), g.ID_NIVEAU > 0 ? g.ID_NIVEAU : 999,
        name, (g.niv || 'X').slice(0, 50), String(g.NUM_GROUPE || 1), subjects.has(g.ID_MATIERE) ? g.ID_MATIERE : null,
        Number(g.ETAT) === 2 ? 'ACTIVE' : 'PENDING', g.DATE_CREATION > '1990-01-01' ? g.DATE_CREATION : today, round2(g.MONTANT)]
    );
    await query('INSERT INTO _old_class (new_id, kind, old_id, ex) VALUES (?, ?, ?, ?)', [r.insertId, 'F', g.ID_GROUPE, g.ex]);
  }
  step('groups', {
    old_regular: groups.length, old_per_session: fp.length, new: n((await one('SELECT COUNT(*) c FROM classes')).c), timetable_lines: timetableRows,
  });

  // blocks (old "sessions"): number, dates, size; one OPEN block per group at most (the last one)
  await query('DROP TABLE IF EXISTS _old_block');
  await query(
    `CREATE TABLE _old_block (old_id INT NOT NULL, ex INT NOT NULL, class_id INT NOT NULL, block_no INT NOT NULL, period_key CHAR(7) NOT NULL,
       PRIMARY KEY (old_id, ex), KEY (class_id, block_no))`
  );
  // NUM can repeat inside a group: blocks are numbered again in (NUM, id) order
  const sessions = await query(
    `SELECT s.ID_SESSION, s.EXERCICE_SESSION ex, s.NUM, s.ETAT, s.DATE1, s.DATE2, s.VOL_HOR, c.new_id AS class_id, c2.block_size AS gsize,
       (SELECT MIN(DATE_CREATION) FROM ${S('details_eleve_session')} d WHERE d.ID_SESSION = s.ID_SESSION AND d.EXERCICE_SESSION = s.EXERCICE_SESSION) AS first_add,
       (SELECT MIN(DATE_SEANCE) FROM ${S('seance')} x WHERE x.ID_SESSION = s.ID_SESSION AND x.EXERCICE_SESSION = s.EXERCICE_SESSION AND x.ETAT = 0) AS first_seance,
       (SELECT MAX(DATE_SEANCE) FROM ${S('seance')} x WHERE x.ID_SESSION = s.ID_SESSION AND x.EXERCICE_SESSION = s.EXERCICE_SESSION AND x.ETAT = 0) AS last_seance,
       (SELECT IFNULL(SUM(NB_HEURE), 0) FROM ${S('seance')} x WHERE x.ID_SESSION = s.ID_SESSION AND x.EXERCICE_SESSION = s.EXERCICE_SESSION AND x.ETAT = 0) AS hours_done
     FROM ${S('session')} s
     JOIN _old_class c ON c.kind = 'G' AND c.old_id = s.ID_GROUPE AND c.ex = s.EXERCICE_GROUPE
     JOIN classes c2 ON c2.id = c.new_id
     ORDER BY c.new_id, s.NUM, s.ID_SESSION`
  );
  let lastClass = null;
  let no = 0;
  let renumbered = 0;
  for (const s of sessions) {
    if (s.class_id !== lastClass) { lastClass = s.class_id; no = 0; }
    no++;
    if (no !== Number(s.NUM)) renumbered++;
    const opened = [s.DATE1, s.first_add, s.first_seance].map((d) => (d ? String(d).slice(0, 10) : null)).find((d) => d && d > '1990-01-01') || null;
    const start = s.DATE1 || s.first_seance || null;
    const end = Number(s.ETAT) === 3 ? (s.DATE2 || s.last_seance || start || opened) : null;
    await query(
      `INSERT INTO group_months (class_id, month, period_type, block_no, opened_on, start_date, end_date, block_size, block_done, status, created_at, closed_at)
       VALUES (?, ?, 'BLOCK', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [s.class_id, blockKey(no), no, opened, start, end, Number(s.VOL_HOR) > 0 ? round2(s.VOL_HOR) : s.gsize, round2(s.hours_done),
        Number(s.ETAT) === 3 ? 'CLOSED' : 'OPEN', `${opened || today} 08:00:00`, Number(s.ETAT) === 3 ? `${end || today} 20:00:00` : null]
    );
    await query('INSERT INTO _old_block (old_id, ex, class_id, block_no, period_key) VALUES (?, ?, ?, ?, ?)', [s.ID_SESSION, s.ex, s.class_id, no, blockKey(no)]);
  }
  // only the last block of a group stays open
  const closedExtra = await query(
    `UPDATE group_months gm JOIN (SELECT class_id, MAX(block_no) mx FROM group_months WHERE period_type = 'BLOCK' GROUP BY class_id) l ON l.class_id = gm.class_id
     SET gm.status = 'CLOSED', gm.end_date = COALESCE(gm.end_date, gm.start_date, gm.opened_on), gm.closed_at = COALESCE(gm.closed_at, NOW())
     WHERE gm.period_type = 'BLOCK' AND gm.status = 'OPEN' AND gm.block_no < l.mx`
  );
  // archived / stopped groups: their last block is finished too
  await query(
    `UPDATE group_months gm JOIN classes c ON c.id = gm.class_id SET gm.status = 'CLOSED', gm.end_date = COALESCE(gm.end_date, gm.start_date, gm.opened_on)
     WHERE gm.period_type = 'BLOCK' AND gm.status = 'OPEN' AND c.status = 'ARCHIVED'`
  );
  // the group's block size (VOL_HOR on the group is mostly a default of 8): the size of its latest block
  const sized = await query(
    `UPDATE classes c JOIN (SELECT class_id, MAX(block_no) mx FROM group_months WHERE period_type = 'BLOCK' GROUP BY class_id) l ON l.class_id = c.id
     JOIN group_months gm ON gm.class_id = c.id AND gm.block_no = l.mx AND gm.period_type = 'BLOCK'
     SET c.block_size = gm.block_size WHERE gm.block_size > 0 AND gm.block_size <> c.block_size`
  );
  // groups whose price differs from what their students were charged in the latest block
  const priceDiff = await query(
    `SELECT c.id, c.matricule, c.name, c.pricing_value price, x.total last_block_charge FROM classes c JOIN (
       SELECT b.class_id, SUBSTRING_INDEX(GROUP_CONCAT(d.TOTAL ORDER BY d.TOTAL), ',', 1) + 0 AS total, COUNT(DISTINCT d.TOTAL) kinds
       FROM _old_block b JOIN (SELECT class_id, MAX(block_no) mx FROM _old_block GROUP BY class_id) l ON l.class_id = b.class_id AND l.mx = b.block_no
       JOIN ${S('details_eleve_session')} d ON d.ID_SESSION = b.old_id AND d.EXERCICE_SESSION = b.ex
       WHERE d.TOTAL < 100000000 GROUP BY b.class_id HAVING kinds = 1) x ON x.class_id = c.id
     WHERE ABS(c.pricing_value - x.total) >= 1 AND c.status <> 'ARCHIVED'`
  );
  if (priceDiff.length) warn(`${priceDiff.length} running groups have a price different from what all their students were charged in the latest block: the group's price is kept, please check them`, priceDiff);
  step('blocks', { old: sessions.length, renumbered, open_blocks_closed_because_a_later_block_exists: closedExtra.affectedRows, group_block_size_from_latest_block: sized.affectedRows });
}

// ------------------------------------------------------------------ 4. block lists, charges, enrollments, events
async function importMemberships() {
  // students of each block; status 1 = in the block, 2 = stopped, 3 = transferred; TRANSFER = arrived by transfer
  await query(
    `INSERT INTO group_month_students (class_id, month, student_id, status, join_type, joined_date, left_date, leave_reason, leave_note, first_reduction)
     SELECT b.class_id, b.period_key, d.ID_ELEVE,
       CASE d.ETAT WHEN 1 THEN 'ACTIVE' WHEN 3 THEN 'TRANSFERRED' ELSE 'STOPPED' END,
       CASE WHEN d.TRANSFER = 1 THEN 'TRANSFERRED_IN' WHEN prev.ID_ELEVE IS NOT NULL THEN 'CARRIED' ELSE 'JOINED' END,
       IF(prev.ID_ELEVE IS NULL, IF(d.DATE_CREATION > '1990-01-01', d.DATE_CREATION, NULL), NULL),
       IF(d.ETAT = 1, NULL, COALESCE(gm.end_date, gm.start_date, gm.opened_on, d.DATE_CREATION)),
       IF(d.ETAT = 1, NULL, 'OTHER'), IF(d.ETAT = 1, NULL, 'Ancienne application'),
       LEAST(d.REDUCTION, d.TOTAL)
     FROM ${S('details_eleve_session')} d
     JOIN _old_block b ON b.old_id = d.ID_SESSION AND b.ex = d.EXERCICE_SESSION
     JOIN group_months gm ON gm.class_id = b.class_id AND gm.month = b.period_key
     JOIN students st ON st.id = d.ID_ELEVE
     LEFT JOIN (SELECT DISTINCT b2.class_id, b2.block_no, d2.ID_ELEVE FROM ${S('details_eleve_session')} d2
                JOIN _old_block b2 ON b2.old_id = d2.ID_SESSION AND b2.ex = d2.EXERCICE_SESSION) prev
       ON prev.class_id = b.class_id AND prev.block_no = b.block_no - 1 AND prev.ID_ELEVE = d.ID_ELEVE
     ON DUPLICATE KEY UPDATE first_reduction = first_reduction`
  );
  // one charge per student and block (cancelled for students who left: the old app no longer counted it)
  const outliers = await query(
    `SELECT d.ID_ELEVE, d.ID_SESSION, d.EXERCICE_SESSION, d.TOTAL FROM ${S('details_eleve_session')} d WHERE d.TOTAL >= 100000000`
  );
  if (outliers.length) {
    warn(`${outliers.length} block charges had an impossible amount in the old app (>= 100,000,000): the group's block price was used`, outliers);
  }
  await query(
    `INSERT IGNORE INTO student_charges (student_id, class_id, charge_type, period_month, amount, reduction, due_date, status, cancel_reason, cancelled_at, created_at)
     SELECT d.ID_ELEVE, b.class_id, 'BLOCK', b.period_key,
       IF(d.TOTAL >= 100000000, c.pricing_value, d.TOTAL),
       LEAST(d.REDUCTION, IF(d.TOTAL >= 100000000, c.pricing_value, d.TOTAL)),
       COALESCE(gm.opened_on, IF(d.DATE_CREATION > '1990-01-01', d.DATE_CREATION, NULL), CURDATE()),
       IF(d.ETAT = 1, 'ACTIVE', 'CANCELLED'), IF(d.ETAT = 1, NULL, 'Ancienne application: élève sorti de la tranche'),
       IF(d.ETAT = 1, NULL, NOW()), NOW()
     FROM ${S('details_eleve_session')} d
     JOIN _old_block b ON b.old_id = d.ID_SESSION AND b.ex = d.EXERCICE_SESSION
     JOIN group_months gm ON gm.class_id = b.class_id AND gm.month = b.period_key
     JOIN classes c ON c.id = b.class_id
     JOIN students st ON st.id = d.ID_ELEVE`
  );
  const noStudent = await one(
    `SELECT COUNT(*) c, IFNULL(SUM(d.TOTAL_A_PAYER), 0) s FROM ${S('details_eleve_session')} d LEFT JOIN students st ON st.id = d.ID_ELEVE WHERE st.id IS NULL`
  );
  if (n(noStudent.c)) warn(`${noStudent.c} block lines (${round2(noStudent.s)} to pay) belong to students deleted in the old app: not copied`);
  const noBlock = await one(
    `SELECT COUNT(*) c FROM ${S('details_eleve_session')} d LEFT JOIN _old_block b ON b.old_id = d.ID_SESSION AND b.ex = d.EXERCICE_SESSION
     JOIN students st ON st.id = d.ID_ELEVE WHERE b.old_id IS NULL`
  );
  if (n(noBlock.c)) warn(`${noBlock.c} block lines point to a block (or group) deleted in the old app: not copied`);
  step('block lists and charges', {
    old_rows: n((await one(`SELECT COUNT(*) c FROM ${S('details_eleve_session')}`)).c),
    list_rows: n((await one("SELECT COUNT(*) c FROM group_month_students")).c),
    charges: n((await one("SELECT COUNT(*) c FROM student_charges WHERE charge_type = 'BLOCK'")).c),
    charges_active: n((await one("SELECT COUNT(*) c FROM student_charges WHERE charge_type = 'BLOCK' AND status = 'ACTIVE'")).c),
  });

  // per-session groups: the students of each group (from their session lines), one charge per session
  await query('DROP TABLE IF EXISTS _old_session');
  await query(`CREATE TABLE _old_session (kind CHAR(1) NOT NULL, old_id INT NOT NULL, ex INT NOT NULL, new_id INT NOT NULL, PRIMARY KEY (kind, old_id, ex))`);
}

// ------------------------------------------------------------------ 5. sessions held + attendance
async function importSessions() {
  const rows = await query(
    `SELECT x.ID_SEANCE, x.EXERCICE_SEANCE ex, x.DATE_SEANCE, x.HEURE_DEBUT, x.NB_HEURE, x.ID_ENSEIGNANT, x.ETAT, b.class_id, b.period_key
     FROM ${S('seance')} x JOIN _old_block b ON b.old_id = x.ID_SESSION AND b.ex = x.EXERCICE_SESSION
     WHERE x.DATE_SEANCE IS NOT NULL ORDER BY x.DATE_SEANCE`
  );
  const teachers = new Set((await query('SELECT id FROM teachers')).map((r) => r.id));
  let n1 = 0;
  for (const x of rows) {
    const date = String(x.DATE_SEANCE).slice(0, 10);
    const dow = new Date(`${date}T00:00:00`).getDay();
    const hm = String(x.HEURE_DEBUT || '00:00').slice(0, 5);
    const ins = async (slot) => query(
      `INSERT INTO group_sessions (class_id, session_date, start_time, hours, teacher_id, status, source, slot_key, charged_at, period_key, notes)
       VALUES (?, ?, ?, ?, ?, ?, 'TIMETABLE', ?, NOW(), ?, ?)`,
      [x.class_id, date, x.HEURE_DEBUT || null, Number(x.NB_HEURE) > 0 ? round2(x.NB_HEURE) : 0.01, teachers.has(x.ID_ENSEIGNANT) ? x.ID_ENSEIGNANT : null,
        Number(x.ETAT) === 0 ? 'DONE' : 'CANCELLED', slot, Number(x.ETAT) === 0 ? x.period_key : null, `Ancienne séance ${x.ID_SEANCE}/${x.ex}`]
    );
    let r;
    try {
      r = await ins(`${dow}-${hm}`);
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
      r = await ins(`o${x.ID_SEANCE}-${x.ex}`.slice(0, 20)); // two old sessions at the same time
    }
    await query('INSERT INTO _old_session (kind, old_id, ex, new_id) VALUES (?, ?, ?, ?)', ['G', x.ID_SEANCE, x.ex, r.insertId]);
    n1++;
  }
  const orphan = n((await one(`SELECT COUNT(*) c FROM ${S('seance')} x LEFT JOIN _old_block b ON b.old_id = x.ID_SESSION AND b.ex = x.EXERCICE_SESSION WHERE b.old_id IS NULL OR x.DATE_SEANCE IS NULL`)).c);
  if (orphan) warn(`${orphan} old sessions belong to a block deleted in the old app (or have no date): not copied`);
  const odd = n((await one(`SELECT COUNT(*) c FROM ${S('seance')} WHERE DATE_SEANCE < '2015-01-01' OR DATE_SEANCE > DATE_ADD(CURDATE(), INTERVAL 1 YEAR)`)).c);
  if (odd) warn(`${odd} old sessions have an unlikely date (before 2015 or more than a year ahead): copied as they are`);

  // per-session groups' sessions
  const fpRows = await query(
    `SELECT x.ID_SEANCE, x.EXERCICE_SEANCE ex, x.DATE_SEANCE, x.HEURE_DEBUT, x.NB_HEURE, x.ID_ENSEIGNANT, x.ETAT, x.ID_SALLE, ${FX('sa.DESIGNATION')} room, c.new_id class_id
     FROM ${S('seance_fp')} x JOIN _old_class c ON c.kind = 'F' AND c.old_id = x.ID_GROUPE AND c.ex = x.EXERCICE_GROUPE
     LEFT JOIN ${S('salle')} sa ON sa.ID_SALLE = x.ID_SALLE`
  );
  for (const x of fpRows) {
    // old states: 0 = done, others = planned / not held; sessions are charged from their student lines below
    const r = await query(
      `INSERT INTO group_sessions (class_id, session_date, start_time, hours, teacher_id, room, status, source, charged_at, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'MANUAL', NOW(), ?)`,
      [x.class_id, x.DATE_SEANCE ? String(x.DATE_SEANCE).slice(0, 10) : today, x.HEURE_DEBUT || null, Number(x.NB_HEURE) > 0 ? round2(x.NB_HEURE) : 1,
        teachers.has(x.ID_ENSEIGNANT) ? x.ID_ENSEIGNANT : null, x.room ? x.room.slice(0, 50) : null,
        Number(x.ETAT) === 0 ? 'DONE' : 'PLANNED', `Ancienne séance FP ${x.ID_SEANCE}/${x.ex}`]
    );
    await query('INSERT INTO _old_session (kind, old_id, ex, new_id) VALUES (?, ?, ?, ?)', ['F', x.ID_SEANCE, x.ex, r.insertId]);
  }
  // per-session charges
  await query(
    `INSERT IGNORE INTO student_charges (student_id, class_id, charge_type, session_id, hours, amount, reduction, due_date, status, created_at)
     SELECT d.ID_ELEVE, gs.class_id, 'SESSION', gs.id, gs.hours, d.TOTAL, LEAST(d.REDUCTION, d.TOTAL), gs.session_date,
       IF(d.ETAT = 1, 'ACTIVE', 'CANCELLED'), NOW()
     FROM ${S('details_eleve_fp')} d JOIN _old_session os ON os.kind = 'F' AND os.old_id = d.ID_SEANCE AND os.ex = d.EXERCICE_SEANCE
     JOIN group_sessions gs ON gs.id = os.new_id JOIN students st ON st.id = d.ID_ELEVE`
  );
  // per-session groups' monthly lists: every student with a session line, in the month of their first session
  await query(
    `INSERT IGNORE INTO group_month_students (class_id, month, student_id, status, join_type, joined_date)
     SELECT sc.class_id, DATE_FORMAT(MIN(sc.due_date), '%Y-%m'), sc.student_id, 'ACTIVE', 'JOINED', MIN(sc.due_date)
     FROM student_charges sc JOIN classes c ON c.id = sc.class_id AND c.group_type = 'SESSION' GROUP BY sc.class_id, sc.student_id`
  );
  await query(
    `INSERT IGNORE INTO group_months (class_id, month, period_type, status)
     SELECT DISTINCT class_id, month, 'MONTH', IF(month < DATE_FORMAT(CURDATE(), '%Y-%m'), 'CLOSED', 'OPEN')
     FROM group_month_students WHERE month REGEXP '^[0-9]{4}-[0-9]{2}$'`
  );

  // attendance: present / absent per student and session (this app keeps one mark per student per day)
  const att = await query(
    `INSERT IGNORE INTO attendance (student_id, class_id, date, status, reason, created_at)
     SELECT d.ID_ELEVE, gs.class_id, gs.session_date, IF(d.PRESENCE = 1, 'PRESENT', 'ABSENT_UNJUSTIFIED'), NULL, NOW()
     FROM ${S('details_eleve_seance')} d JOIN _old_session os ON os.kind = 'G' AND os.old_id = d.ID_SEANCE AND os.ex = d.EXERCICE_SEANCE
     JOIN group_sessions gs ON gs.id = os.new_id JOIN students st ON st.id = d.ID_ELEVE
     ORDER BY d.PRESENCE DESC`
  );
  const attFp = await query(
    `INSERT IGNORE INTO attendance (student_id, class_id, date, status, created_at)
     SELECT d.ID_ELEVE, gs.class_id, gs.session_date, IF(d.PRESENCE = 1, 'PRESENT', 'ABSENT_UNJUSTIFIED'), NOW()
     FROM ${S('details_eleve_seance_fp')} d JOIN _old_session os ON os.kind = 'F' AND os.old_id = d.ID_SEANCE AND os.ex = d.EXERCICE_SEANCE
     JOIN group_sessions gs ON gs.id = os.new_id JOIN students st ON st.id = d.ID_ELEVE ORDER BY d.PRESENCE DESC`
  );
  const oldAtt = n((await one(`SELECT COUNT(*) c FROM ${S('details_eleve_seance')}`)).c) + n((await one(`SELECT COUNT(*) c FROM ${S('details_eleve_seance_fp')}`)).c);
  const lost = oldAtt - att.affectedRows - attFp.affectedRows;
  const delMarks = n((await one(`SELECT COUNT(*) c FROM ${S('details_eleve_seance')} d LEFT JOIN students st ON st.id = d.ID_ELEVE WHERE st.id IS NULL`)).c);
  const orphanMarks = n((await one(
    `SELECT COUNT(*) c FROM ${S('details_eleve_seance')} d JOIN students st ON st.id = d.ID_ELEVE
     LEFT JOIN _old_session os ON os.kind = 'G' AND os.old_id = d.ID_SEANCE AND os.ex = d.EXERCICE_SEANCE WHERE os.new_id IS NULL`
  )).c);
  if (delMarks) warn(`${delMarks} attendance marks belong to students deleted in the old app: not copied`);
  if (orphanMarks) warn(`${orphanMarks} attendance marks belong to sessions not copied (deleted block): not copied`);
  if (lost - delMarks - orphanMarks > 0) warn(`${lost - delMarks - orphanMarks} attendance marks were a second session of the same group the same day: one mark per student, group and day is kept (a presence wins over an absence)`);
  step('sessions and attendance', {
    old_sessions: rows.length, new_sessions: n1, old_per_session_sessions: fpRows.length,
    per_session_charges: n((await one("SELECT COUNT(*) c FROM student_charges WHERE charge_type = 'SESSION'")).c),
    old_attendance: oldAtt, new_attendance: att.affectedRows + attFp.affectedRows,
  });
}

// enrollments (current state), current group, events
async function importEnrollments() {
  // the student's last line in each group decides the state; finished (archived) groups = GRADUATED
  await query(
    `INSERT INTO student_enrollments (student_id, class_id, academic_year_id, enrollment_status, enrolled_at, payment_amount, reduction, remarks)
     SELECT gms.student_id, gms.class_id, c.academic_year_id,
       CASE WHEN gms.status = 'TRANSFERRED' THEN 'TRANSFERRED' WHEN gms.status = 'STOPPED' THEN 'STOPPED'
            WHEN c.status = 'ARCHIVED' THEN 'GRADUATED' ELSE 'ACTIVE' END,
       CONCAT(COALESCE(f.first_date, DATE(c.created_at)), ' 08:00:00'), 0, 0, 'Ancienne application'
     FROM group_month_students gms
     JOIN (SELECT class_id, student_id, MAX(month) last_month, MIN(IFNULL(joined_date, '9999-12-31')) first_date0 FROM group_month_students GROUP BY class_id, student_id) l
       ON l.class_id = gms.class_id AND l.student_id = gms.student_id AND l.last_month = gms.month
     JOIN classes c ON c.id = gms.class_id
     LEFT JOIN (SELECT class_id, student_id, MIN(joined_date) first_date FROM group_month_students WHERE joined_date IS NOT NULL GROUP BY class_id, student_id) f
       ON f.class_id = gms.class_id AND f.student_id = gms.student_id`
  );
  // current group: the latest group the student is active in (not finished)
  await query(
    `UPDATE students s JOIN (
       SELECT se.student_id, SUBSTRING_INDEX(GROUP_CONCAT(se.class_id ORDER BY se.enrolled_at DESC, se.class_id DESC), ',', 1) cid
       FROM student_enrollments se JOIN classes c ON c.id = se.class_id
       WHERE se.enrollment_status = 'ACTIVE' AND c.status IN ('ACTIVE', 'PENDING', 'STOPPED') GROUP BY se.student_id) x ON x.student_id = s.id
     SET s.current_class_id = x.cid`
  );
  // history: joined / transferred in, then stopped / transferred out
  await query(
    `INSERT INTO group_membership_events (student_id, class_id, event_type, event_date, note)
     SELECT gms.student_id, gms.class_id, IF(gms.join_type = 'TRANSFERRED_IN', 'TRANSFERRED_IN', 'JOINED'),
       COALESCE(gms.joined_date, gm.opened_on, gm.start_date, DATE(c.created_at)), 'Ancienne application'
     FROM group_month_students gms JOIN group_months gm ON gm.class_id = gms.class_id AND gm.month = gms.month
     JOIN classes c ON c.id = gms.class_id
     WHERE gms.join_type IN ('JOINED', 'TRANSFERRED_IN')`
  );
  await query(
    `INSERT INTO group_membership_events (student_id, class_id, event_type, event_date, reason, note)
     SELECT gms.student_id, gms.class_id, IF(gms.status = 'TRANSFERRED', 'TRANSFERRED_OUT', 'STOPPED'),
       COALESCE(gms.left_date, gm.end_date, gm.start_date, gm.opened_on, DATE(c.created_at)), 'OTHER', 'Ancienne application'
     FROM group_month_students gms JOIN group_months gm ON gm.class_id = gms.class_id AND gm.month = gms.month
     JOIN classes c ON c.id = gms.class_id WHERE gms.status <> 'ACTIVE'`
  );
  step('enrollments and history', {
    enrollments: n((await one('SELECT COUNT(*) c FROM student_enrollments')).c),
    with_current_group: n((await one('SELECT COUNT(*) c FROM students WHERE current_class_id IS NOT NULL')).c),
    events: n((await one('SELECT COUNT(*) c FROM group_membership_events')).c),
  });
}

// ------------------------------------------------------------------ 6. money
async function importReceipts() {
  await query('DROP TABLE IF EXISTS _old_pay');
  await query(`CREATE TABLE _old_pay (new_id INT PRIMARY KEY, src VARCHAR(3) NOT NULL, old_id INT NOT NULL, ex INT NOT NULL, KEY (src, old_id, ex))`);
  const users = new Set((await query('SELECT id FROM users')).map((r) => r.id));
  const accounts = new Set((await query('SELECT id FROM financial_accounts')).map((r) => r.id));
  const acc = (id) => (accounts.has(Number(id)) ? Number(id) : 1);
  const usr = (id) => (users.has(Number(id)) ? Number(id) : null);
  const farDates = [];
  const ts = (d, h) => {
    if (String(d).slice(0, 4) > '2037') { // beyond what a TIMESTAMP holds: the date itself is kept on the receipt
      farDates.push(String(d).slice(0, 10));
      return `${today} 08:00:00`;
    }
    return `${String(d).slice(0, 10)} ${/^\d{1,2}:\d{2}/.test(String(h || '')) ? String(h).slice(0, 5) : '08:00'}:00`;
  };

  // a. advances: money kept as the student's credit
  const adv = await query(
    `SELECT a.* FROM ${S('avance_eleve')} a JOIN students s ON s.id = a.ID_ELEVE ORDER BY a.DATE_AVANCE, a.ID_AVANCE`
  );
  for (const a of adv) {
    const r = await query(
      `INSERT INTO payments (receipt_number, student_id, fee_type_id, amount_due, discount_type, discount_value, amount_paid, remaining_debt,
         payment_date, payment_method, status, cashier_id, notes, created_at, account_id, is_group_payment)
       VALUES (?, ?, 9003, ?, 'NONE', 0, ?, 0, ?, 'CASH', 'PAID', ?, ?, ?, ?, 1)`,
      [`OLD-AV-${a.ID_AVANCE}`, a.ID_ELEVE, round2(a.MONTANT), round2(a.MONTANT), String(a.DATE_AVANCE).slice(0, 10), usr(a.ID_USER),
        `Avance élève (ancien N ${a.ID_AVANCE})`, ts(a.DATE_AVANCE, a.HEURE_AVANCE), acc(a.ID_COMPTE)]
    );
    await query('INSERT INTO _old_pay (new_id, src, old_id, ex) VALUES (?, ?, ?, 0)', [r.insertId, 'AV', a.ID_AVANCE]);
  }

  // b. block receipts (and per-session receipts): paid on the matching charge
  const pays = await query(
    `SELECT 'P' src, p.ID_PAIEMENT id, p.EXERCICE_PAIEMENT ex, p.ID_ELEVE, p.MONTANT, p.AVANCE, p.TOTAL, p.RESTE, p.ETAT, p.DATE_PAIEMENT, p.HEURE_PAIEMENT,
       p.ID_COMPTE, p.ID_USER, ${FX('p.PERSONNE_RECU')} recu, sc.id charge_id, b.block_no, c.matricule gmat
     FROM ${S('paiement')} p JOIN students s ON s.id = p.ID_ELEVE
     LEFT JOIN _old_block b ON b.old_id = p.ID_SESSION AND b.ex = p.EXERCICE_SESSION
     LEFT JOIN classes c ON c.id = b.class_id
     LEFT JOIN student_charges sc ON sc.student_id = p.ID_ELEVE AND sc.class_id = b.class_id AND sc.period_month = b.period_key
     UNION ALL
     SELECT 'FP', p.ID_PAIEMENT, p.EXERCICE_PAIEMENT, p.ID_ELEVE, p.MONTANT, p.AVANCE, p.TOTAL, p.RESTE, p.ETAT, p.DATE_PAIEMENT, p.HEURE_PAIEMENT,
       p.ID_COMPTE, p.ID_USER, NULL, sc.id, NULL, c.matricule
     FROM ${S('paiement_fp')} p JOIN students s ON s.id = p.ID_ELEVE
     LEFT JOIN _old_session os ON os.kind = 'F' AND os.old_id = p.ID_SEANCE AND os.ex = p.EXERCICE_SEANCE
     LEFT JOIN group_sessions gs ON gs.id = os.new_id LEFT JOIN classes c ON c.id = gs.class_id
     LEFT JOIN student_charges sc ON sc.student_id = p.ID_ELEVE AND sc.session_id = gs.id
     ORDER BY DATE_PAIEMENT, HEURE_PAIEMENT, id`
  );
  const balance = new Map(); // charge id -> still to pay
  const chargeLeft = async (id) => {
    if (!balance.has(id)) {
      const c = await one('SELECT amount - reduction AS net FROM student_charges WHERE id = ?', [id]);
      balance.set(id, round2(c.net));
    }
    return balance.get(id);
  };
  const advFree = new Map(); // student -> [{id, free}] advance receipts with money left
  for (const r of await query(`SELECT p.id, p.student_id, p.amount_paid FROM payments p WHERE p.receipt_number LIKE 'OLD-AV-%' ORDER BY p.payment_date, p.id`)) {
    if (!advFree.has(r.student_id)) advFree.set(r.student_id, []);
    advFree.get(r.student_id).push({ id: r.id, free: round2(r.amount_paid) });
  }
  const insaneReceipts = [];
  let unmatched = 0; let unmatchedAmount = 0; let advanceShort = 0; let voided = 0; let overpaid = 0;
  for (const p of pays) {
    const isVoid = Number(p.ETAT) !== 1;
    const insane = Number(p.TOTAL) >= 100000000; // impossible amounts typed in the old app
    if (insane) insaneReceipts.push({ receipt: `${p.src} ${p.id}/${p.ex}`, student: p.ID_ELEVE, total: Number(p.TOTAL), paid: Number(p.MONTANT) });
    const grp = !!p.charge_id && !isVoid;
    const label = p.src === 'P'
      ? `Ancien reçu P ${p.id}/${p.ex}${p.block_no ? ` | Tranche ${p.block_no}` : ''}${p.gmat ? ` | Groupe ${p.gmat}` : ''}${p.recu ? ` | Reçu par ${p.recu}` : ''}`
      : `Ancien reçu FP ${p.id}/${p.ex}${p.gmat ? ` | Groupe ${p.gmat}` : ''}`;
    const r = await query(
      `INSERT INTO payments (receipt_number, student_id, fee_type_id, amount_due, discount_type, discount_value, amount_paid, remaining_debt,
         payment_date, payment_method, status, cashier_id, notes, created_at, account_id, voided_at, void_reason, is_group_payment)
       VALUES (?, ?, ?, ?, 'NONE', 0, ?, 0, ?, 'CASH', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [`OLD-${p.src}${p.ex}-${p.id}`, p.ID_ELEVE, p.src === 'P' ? 9001 : 9002, insane ? round2(Number(p.MONTANT) + Number(p.AVANCE)) : round2(p.TOTAL),
        round2(p.MONTANT), String(p.DATE_PAIEMENT).slice(0, 10),
        Number(p.RESTE) > 0.005 && !insane ? 'PARTIAL' : 'PAID', usr(p.ID_USER),
        `${label}${Number(p.AVANCE) > 0 ? ` | Payé sur l'avance: ${round2(p.AVANCE)}` : ''}${p.charge_id ? '' : ' | Sans tranche correspondante'}`.slice(0, 255),
        ts(p.DATE_PAIEMENT, p.HEURE_PAIEMENT), acc(p.ID_COMPTE),
        isVoid ? ts(p.DATE_PAIEMENT, p.HEURE_PAIEMENT) : null, isVoid ? "Annulé dans l'ancienne application" : null,
        // a receipt that matches no block stays an ordinary receipt (it is not the student's credit)
        grp ? 1 : 0]
    );
    await query('INSERT INTO _old_pay (new_id, src, old_id, ex) VALUES (?, ?, ?, ?)', [r.insertId, p.src, p.id, p.ex]);
    if (isVoid) { voided++; continue; }
    if (!p.charge_id) { unmatched++; unmatchedAmount += Number(p.MONTANT) + Number(p.AVANCE); continue; }
    // cash first, then the advance used
    let left = await chargeLeft(p.charge_id);
    const cash = round2(Math.min(Number(p.MONTANT), left));
    if (cash > 0) {
      await query('INSERT INTO payment_allocations (payment_id, charge_id, amount, created_at) VALUES (?, ?, ?, ?)', [r.insertId, p.charge_id, cash, ts(p.DATE_PAIEMENT, p.HEURE_PAIEMENT)]);
      left = round2(left - cash);
    }
    if (Number(p.MONTANT) - cash > 0.005) overpaid += Number(p.MONTANT) - cash; // stays as the student's credit
    let fromAdv = round2(Number(p.AVANCE || 0));
    const sources = advFree.get(p.ID_ELEVE) || [];
    for (const src of sources) {
      if (fromAdv <= 0.005 || left <= 0.005) break;
      const take = round2(Math.min(src.free, fromAdv, left));
      if (take <= 0) continue;
      await query('INSERT INTO payment_allocations (payment_id, charge_id, amount, created_at) VALUES (?, ?, ?, ?)', [src.id, p.charge_id, take, ts(p.DATE_PAIEMENT, p.HEURE_PAIEMENT)]);
      src.free = round2(src.free - take); fromAdv = round2(fromAdv - take); left = round2(left - take);
    }
    if (fromAdv > 0.005) advanceShort += fromAdv;
    balance.set(p.charge_id, left);
  }
  const futureReceipts = await query(`SELECT receipt_number, payment_date, amount_paid FROM payments WHERE payment_date > DATE_ADD(CURDATE(), INTERVAL 1 MONTH)`);
  if (futureReceipts.length) warn(`${futureReceipts.length} old receipts are dated in the future (typing mistake in the old app?): copied with that date, please check them`, futureReceipts);
  if (insaneReceipts.length) warn(`${insaneReceipts.length} old receipts had an impossible total (>= 100,000,000): copied with the amount actually paid`, insaneReceipts);
  if (unmatched) warn(`${unmatched} old receipts (${round2(unmatchedAmount)}) paid a block the student is not listed in: copied as ordinary receipts (they do not change any debt, as in the old app)`);
  if (advanceShort > 0.005) warn(`${round2(advanceShort)} paid "from the advance" in the old app had no advance left to take it from: not counted as paid`);
  if (overpaid > 0.005) warn(`${round2(overpaid)} was paid above a block's price: kept as the students' credit`);
  step('receipts', {
    old_receipts: n((await one(`SELECT COUNT(*) c FROM ${S('paiement')}`)).c), old_fp_receipts: n((await one(`SELECT COUNT(*) c FROM ${S('paiement_fp')}`)).c),
    old_advances: adv.length, new_receipts: n((await one('SELECT COUNT(*) c FROM payments')).c), voided,
    allocations: n((await one('SELECT COUNT(*) c FROM payment_allocations')).c),
  });
}

async function importCash() {
  const accounts = new Set((await query('SELECT id FROM financial_accounts')).map((r) => r.id));
  const acc = (id) => (accounts.has(Number(id)) ? Number(id) : 1);
  const users = new Set((await query('SELECT id FROM users')).map((r) => r.id));
  const usr = (id) => (users.has(Number(id)) ? Number(id) : null);

  // student refunds (cash out)
  const refunds = await query(
    `SELECT 'RB' k, r.ID_REMBOURS id, r.DATE_REMBOURS d, r.MONTANT, r.ID_COMPTE, r.ID_USER, r.ID_PAIEMENT, r.EXERCICE_PAIEMENT, s.matricule FROM ${S('rembours_eleve')} r LEFT JOIN students s ON s.id = r.ID_ELEVE
     UNION ALL SELECT 'RBF', r.ID_REMBOURS, r.DATE_REMBOURS, r.MONTANT, r.ID_COMPTE, r.ID_USER, r.ID_PAIEMENT, r.EXERCICE_PAIEMENT, s.matricule FROM ${S('rembours_eleve_fp')} r LEFT JOIN students s ON s.id = r.ID_ELEVE`
  );
  for (const r of refunds) {
    await query(
      `INSERT INTO cash_transactions (voucher_number, transaction_type, category, amount, description, payment_method, receipt_ref, performed_by, transaction_date, account_id)
       VALUES (?, 'EXPENSE', 'STUDENT_REFUND', ?, ?, 'CASH', ?, ?, ?, ?)`,
      [`OLD-${r.k}-${r.id}`, round2(r.MONTANT), `Remboursement élève ${r.matricule || ''} (ancien reçu ${r.ID_PAIEMENT}/${r.EXERCICE_PAIEMENT})`,
        `OLD-${r.k === 'RB' ? 'P' : 'FP'}${r.EXERCICE_PAIEMENT}-${r.ID_PAIEMENT}`, usr(r.ID_USER), String(r.d).slice(0, 10), acc(r.ID_COMPTE)]
    );
  }

  // receipts / advances of students deleted in the old app: no student to file them under, kept as money in
  const orphanPays = await query(
    `SELECT 'P' k, p.ID_PAIEMENT id, p.EXERCICE_PAIEMENT ex, p.ID_ELEVE, p.MONTANT, p.DATE_PAIEMENT d, p.ID_COMPTE, p.ID_USER
     FROM ${S('paiement')} p LEFT JOIN students s ON s.id = p.ID_ELEVE WHERE s.id IS NULL AND p.ETAT = 1
     UNION ALL SELECT 'FP', p.ID_PAIEMENT, p.EXERCICE_PAIEMENT, p.ID_ELEVE, p.MONTANT, p.DATE_PAIEMENT, p.ID_COMPTE, p.ID_USER
     FROM ${S('paiement_fp')} p LEFT JOIN students s ON s.id = p.ID_ELEVE WHERE s.id IS NULL AND p.ETAT = 1
     UNION ALL SELECT 'AV', a.ID_AVANCE, 0, a.ID_ELEVE, a.MONTANT, a.DATE_AVANCE, a.ID_COMPTE, a.ID_USER
     FROM ${S('avance_eleve')} a LEFT JOIN students s ON s.id = a.ID_ELEVE WHERE s.id IS NULL`
  );
  for (const r of orphanPays) {
    await query(
      `INSERT INTO cash_transactions (voucher_number, transaction_type, category, amount, description, payment_method, receipt_ref, performed_by, transaction_date, account_id)
       VALUES (?, 'INCOME', 'OLD_DELETED_STUDENT', ?, ?, 'CASH', ?, ?, ?, ?)`,
      [`OLD-${r.k}${r.ex || ''}-${r.id}`.slice(0, 50), round2(r.MONTANT),
        `${r.k === 'AV' ? 'Avance' : 'Reçu'} d'un élève supprimé dans l'ancienne application (ancien élève ${r.ID_ELEVE})`,
        `OLD-${r.k}${r.ex || ''}-${r.id}`.slice(0, 50), usr(r.ID_USER), String(r.d).slice(0, 10), acc(r.ID_COMPTE)]
    );
  }
  if (orphanPays.length) {
    warn(`${orphanPays.length} receipts / advances (${round2(orphanPays.reduce((t, r) => t + Number(r.MONTANT), 0))}) belong to students deleted in the old app: copied to the cash book as money in (category OLD_DELETED_STUDENT)`);
  }

  // cash book: 1/1 transfer between accounts, 1/2 money in, 2/1 expense, 3/2 employee payment
  const tx = await query(
    `SELECT t.*, ${FX('t.OBS')} obs, ${FX('ch.DESIGNATION')} charge_name, ${FX('so.DESIGNATION')} source_name, ${FX('em.NOM')} emp_name, ${FX('em.FONCTION')} emp_job
     FROM ${S('transaction')} t LEFT JOIN ${S('charge')} ch ON ch.ID_CHARGE = t.ID_CHARGE LEFT JOIN ${S('source')} so ON so.ID_SOURCE = t.ID_SOURCE
     LEFT JOIN ${S('employe')} em ON em.ID_EMPLOYE = t.ID_EMPLOYE ORDER BY t.DATE_TRANSACTION, t.ID_TRANSACTION`
  );
  let transfers = 0; let income = 0; let expense = 0; let other = 0;
  for (const t of tx) {
    const date = String(t.DATE_TRANSACTION).slice(0, 10);
    const ref = `OLD-TR${t.EXERCICE_TRANSACTION}-${t.ID_TRANSACTION}`;
    const who = t.emp_name ? ` | Employé: ${t.emp_name}${t.emp_job ? ` (${t.emp_job})` : ''}` : '';
    if (Number(t.TYPE_TRANSACTION) === 1 && Number(t.TYPE_OPERATION) === 1 && t.ID_COMPTE_DU && t.ID_COMPTE_VERS) {
      await query(
        `INSERT INTO account_transfers (from_account_id, to_account_id, amount, transfer_date, notes) VALUES (?, ?, ?, ?, ?)`,
        [acc(t.ID_COMPTE_DU), acc(t.ID_COMPTE_VERS), round2(t.MONTANT), date, `${ref}${t.obs ? ` | ${t.obs}` : ''}`.slice(0, 255)]
      );
      transfers++;
      continue;
    }
    const isIncome = Number(t.TYPE_TRANSACTION) === 1;
    const category = isIncome ? (t.source_name || 'AUTRE RECETTE') : Number(t.TYPE_TRANSACTION) === 3 ? 'EMPLOYEE' : (t.charge_name || 'AUTRE DEPENSE');
    await query(
      `INSERT INTO cash_transactions (voucher_number, transaction_type, category, amount, description, payment_method, performed_by, transaction_date, account_id)
       VALUES (?, ?, ?, ?, ?, 'CASH', ?, ?, ?)`,
      [ref, isIncome ? 'INCOME' : 'EXPENSE', String(category).slice(0, 100), round2(t.MONTANT),
        `${t.obs || (isIncome ? 'Recette' : 'Dépense')}${who}`, usr(t.ID_USER), date, acc(isIncome ? (t.ID_COMPTE_VERS || t.ID_COMPTE_DU) : (t.ID_COMPTE_DU || t.ID_COMPTE_VERS))]
    );
    if (isIncome) income++; else if (Number(t.TYPE_TRANSACTION) === 2) expense++; else other++;
  }
  step('cash book', { old: tx.length, transfers, income, expenses: expense, employee_payments: other, refunds: refunds.length });

  // teachers: advances, then pay slips (net paid; the advances already paid are deducted, as in the old app)
  const tadv = await query(`SELECT a.*, ${FX('a.OBS')} obs FROM ${S('avance_ens')} a JOIN teachers t ON t.id = a.ID_ENSEIGNANT`);
  for (const a of tadv) {
    await query(
      `INSERT INTO teacher_payments (teacher_id, account_id, hours_taught, hourly_rate, total_amount, payment_date, notes, created_at) VALUES (?, ?, 0, 0, ?, ?, ?, ?)`,
      [a.ID_ENSEIGNANT, acc(a.ID_COMPTE), round2(a.MONTANT), String(a.DATE_AVANCE).slice(0, 10),
        `Avance (ancien N ${a.ID_AVANCE})${a.obs ? ` | ${a.obs}` : ''}`.slice(0, 255), `${String(a.DATE_AVANCE).slice(0, 10)} 08:00:00`]
    );
  }
  const slips = await query(
    `SELECT p.*, IFNULL(SUM(d.NB_HEURE), 0) hours FROM ${S('paiement_ens')} p JOIN teachers t ON t.id = p.ID_ENSEIGNANT
     LEFT JOIN ${S('details_paiement_ens')} d ON d.ID_PAIEMENT = p.ID_PAIEMENT AND d.EXERCICE_PAIEMENT = p.EXERCICE_PAIEMENT
     WHERE p.ETAT = 1 GROUP BY p.ID_PAIEMENT, p.EXERCICE_PAIEMENT`
  );
  for (const p of slips) {
    await query(
      `INSERT INTO teacher_payments (teacher_id, account_id, hours_taught, hourly_rate, total_amount, payment_date, notes, created_at) VALUES (?, ?, ?, 0, ?, ?, ?, ?)`,
      [p.ID_ENSEIGNANT, acc(p.ID_COMPTE), Math.min(9999, round2(p.hours)), round2(p.NET_PAYER), String(p.DATE_PAIEMENT).slice(0, 10),
        `Paie (ancien N ${p.ID_PAIEMENT}/${p.EXERCICE_PAIEMENT}) | Total ${round2(p.TOTAL)} - avances ${round2(p.AVANCE)}`.slice(0, 255),
        `${String(p.DATE_PAIEMENT).slice(0, 10)} 08:00:00`]
    );
  }
  step('teacher payments', { advances: tadv.length, pay_slips: slips.length });
}

// ------------------------------------------------------------------ 7. settings for the new billing
async function finish() {
  const set = (k, v, d) => query(
    `INSERT INTO school_settings (key_name, key_value, description) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE key_value = VALUES(key_value)`,
    [k, v, d]
  );
  // new charges start now: everything before was copied from the old app
  await set('group_billing_start', nowMonth, 'First month of automatic group charges (YYYY-MM)');
  await set('group_sessions_generated_until', today, 'Last day weekly timetables were turned into dated sessions');
}

// ------------------------------------------------------------------ 8. checks
async function checks() {
  const money = {};
  money.old_receipts_valid = round2((await one(`SELECT SUM(MONTANT) s FROM ${S('paiement')} WHERE ETAT = 1`)).s);
  money.old_fp_receipts_valid = round2((await one(`SELECT SUM(MONTANT) s FROM ${S('paiement_fp')} WHERE ETAT = 1`)).s);
  money.old_advances = round2((await one(`SELECT SUM(MONTANT) s FROM ${S('avance_eleve')}`)).s);
  money.new_receipts_valid = round2(n((await one('SELECT SUM(amount_paid) s FROM payments WHERE voided_at IS NULL')).s)
    + n((await one("SELECT SUM(amount) s FROM cash_transactions WHERE category = 'OLD_DELETED_STUDENT'")).s));
  money.old_total_in = round2(money.old_receipts_valid + money.old_fp_receipts_valid + money.old_advances);
  money.old_teacher_paid = round2(n((await one(`SELECT SUM(NET_PAYER) s FROM ${S('paiement_ens')} WHERE ETAT = 1`)).s) + n((await one(`SELECT SUM(MONTANT) s FROM ${S('avance_ens')}`)).s));
  money.new_teacher_paid = round2((await one('SELECT SUM(total_amount) s FROM teacher_payments')).s);
  money.old_cash_book = round2((await one(`SELECT SUM(MONTANT) s FROM ${S('transaction')}`)).s);
  money.new_cash_book = round2(n((await one("SELECT SUM(amount) s FROM cash_transactions WHERE voucher_number LIKE 'OLD-TR%'")).s) + n((await one('SELECT SUM(amount) s FROM account_transfers')).s));
  money.old_account_balances = round2((await one(`SELECT SUM(MONTANT) s FROM ${S('compte')}`)).s);
  money.new_account_balances = round2((await one('SELECT SUM(balance) s FROM financial_accounts')).s);
  report.money = money;

  // debt per student: old app (eleve.DETTE) vs this app (what is owed today on group charges)
  const { groupDebtSql } = await import('../services/groupBilling.js');
  const rows = await query(
    `SELECT s.id, s.matricule, CONCAT(s.last_name_ar, ' ', s.first_name_ar) name, e.DETTE old_debt, ${groupDebtSql('s.id')} new_debt,
       (SELECT IFNULL(SUM(MONTANT), 0) FROM ${S('caisse_eleve')} ce WHERE ce.ID_ELEVE = s.id) old_advance_left
     FROM students s JOIN ${S('eleve')} e ON e.ID_ELEVE = s.id`
  );
  const { creditOf } = await import('../services/groupBilling.js');
  let oldTotal = 0; let newTotal = 0; const diffs = [];
  for (const r of rows) {
    const od = Number(r.old_debt) >= 100000000 ? null : round2(r.old_debt);
    const nd = round2(r.new_debt);
    if (od !== null) oldTotal += Math.max(0, od);
    newTotal += nd;
    if (od === null || Math.abs(Math.max(0, od) - nd) >= 1) diffs.push({ id: r.id, matricule: r.matricule, name: r.name, old_debt: od ?? Number(r.old_debt), new_debt: nd });
  }
  let creditTotal = 0;
  for (const r of await query(`SELECT DISTINCT student_id FROM payments WHERE is_group_payment = 1 AND voided_at IS NULL`)) creditTotal += await creditOf(r.student_id);
  report.debt = {
    students: rows.length, old_total_positive: round2(oldTotal), new_total: round2(newTotal), students_same_debt: rows.length - diffs.length,
    students_different: diffs.length, new_credit_total: round2(creditTotal),
    old_advance_balance_total: round2((await one(`SELECT SUM(MONTANT) s FROM ${S('caisse_eleve')}`)).s),
  };
  report.debt_differences = diffs.sort((a, b) => Math.abs(b.old_debt - b.new_debt) - Math.abs(a.old_debt - a.new_debt));
  report.counts = {};
  for (const t of ['students', 'classes', 'group_months', 'group_month_students', 'group_sessions', 'student_charges', 'payments', 'payment_allocations',
    'attendance', 'student_enrollments', 'group_membership_events', 'timetables', 'teachers', 'subjects', 'rooms', 'users', 'cash_transactions',
    'account_transfers', 'teacher_payments']) {
    report.counts[t] = n((await one(`SELECT COUNT(*) c FROM ${t}`)).c);
  }
}

function writeReport() {
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  report.finished_at = new Date().toISOString();
  const base = path.join(REPORT_DIR, `import-${TARGET}-${report.started_at.slice(0, 19).replace(/[:T]/g, '-')}`);
  fs.writeFileSync(`${base}.json`, JSON.stringify(report, null, 2));
  const m = report.money || {}; const d = report.debt || {};
  const lines = [
    `# Copy of the old app (${SRC}) into ${TARGET}`, '', `Started ${report.started_at}, finished ${report.finished_at}`, '',
    '## Steps', '', ...report.steps.map((s) => `- **${s.name}**: ${Object.entries(s).filter(([k]) => k !== 'name').map(([k, v]) => `${k} ${v}`).join(', ')}`), '',
    '## Money (old app vs this app)', '',
    '| | Old app | This app |', '|---|---:|---:|',
    `| Money received from students (valid receipts + advances; deleted students' ones are in the cash book) | ${m.old_total_in} | ${m.new_receipts_valid} |`,
    `| Teacher pay (pay slips + advances) | ${m.old_teacher_paid} | ${m.new_teacher_paid} |`,
    `| Cash book (in, out, transfers) | ${m.old_cash_book} | ${m.new_cash_book} |`,
    `| Account balances | ${m.old_account_balances} | ${m.new_account_balances} |`, '',
    '## Student debts', '',
    `- Students: ${d.students}; same debt as the old app: ${d.students_same_debt}; different: ${d.students_different}`,
    `- Total debt: old app ${d.old_total_positive}, this app ${d.new_total}`,
    `- Students' credit (advances not used yet, overpayments): ${d.new_credit_total} (old app advance balances: ${d.old_advance_balance_total})`, '',
    '## Warnings', '', ...(report.warnings.length ? report.warnings.map((w) => `- ${w.msg}`) : ['- none']), '',
    '## Students whose debt differs (largest first, first 200)', '',
    '| Id | Matricule | Name | Old app | This app |', '|---|---|---|---:|---:|',
    ...(report.debt_differences || []).slice(0, 200).map((r) => `| ${r.id} | ${r.matricule} | ${r.name} | ${r.old_debt} | ${r.new_debt} |`),
  ];
  fs.writeFileSync(`${base}.md`, lines.join('\n'));
  log('Report:', `${base}.md`);
}

try {
  log(`Copying ${SRC} -> ${TARGET}`);
  await prepareTarget();
  await importReference();
  await importStudents();
  await importGroups();
  await importMemberships();
  await importSessions();
  await importEnrollments();
  await importReceipts();
  await importCash();
  await finish();
  await checks();
  writeReport();
  log('Done.');
  await (await getPool()).end();
  process.exit(0);
} catch (err) {
  console.error('[IMPORT] FAILED:', err.stack || err.message);
  report.error = err.message;
  try { writeReport(); } catch { /* ignore */ }
  process.exit(1);
}
