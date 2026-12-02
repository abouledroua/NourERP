// Secrets and per-installation data, never hard-coded in the source.
//
// JWT_SECRET: taken from the environment when it is a real secret; otherwise a
// random secret is generated once per installation and kept in DATA_DIR
// (outside the project, so it is never committed or shipped in a build).
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '.env') });

// SHA-256 of values that were published in the source code / git history: never accept them.
const LEAKED_SECRET_HASHES = new Set(['ade39780f083d3a869130c148fe171d12cd0e5ec4caff9a89387bacc3cc78669']);
const isLeaked = (v) => LEAKED_SECRET_HASHES.has(crypto.createHash('sha256').update(v).digest('hex'));

export const DATA_DIR = process.env.ALNOUR_DATA_DIR
  || (process.env.APPDATA ? path.join(process.env.APPDATA, 'AlNourERP') : path.join(os.homedir(), '.alnour-erp'));

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Writes a file readable only by the current user (where the OS supports it)
export function writePrivateFile(name, content) {
  ensureDataDir();
  const file = path.join(DATA_DIR, name);
  fs.writeFileSync(file, content, { mode: 0o600 });
  return file;
}

function loadJwtSecret() {
  const fromEnv = process.env.JWT_SECRET;
  if (fromEnv && fromEnv.length >= 32 && !isLeaked(fromEnv)) return fromEnv;
  if (fromEnv) {
    console.warn('[SECURITY] JWT_SECRET in .env is missing, too short or a publicly known value; using this installation\'s own secret instead.');
  }
  const file = path.join(DATA_DIR, 'jwt_secret');
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved.length >= 32) return saved;
  } catch { /* first run */ }
  const secret = crypto.randomBytes(48).toString('hex');
  writePrivateFile('jwt_secret', secret);
  console.log(`[SECURITY] Generated a new JWT secret for this installation (${file}).`);
  return secret;
}

export const JWT_SECRET = loadJwtSecret();

// Readable random password, e.g. for the first administrator account
export function randomPassword(length = 12) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(length);
  return Array.from(bytes, b => chars[b % chars.length]).join('');
}

// Passwords that must never stay in use
export const WEAK_DEFAULT_PASSWORDS = ['admin123'];
