// Shared helpers for groups (monthly lists, sessions, billing)
export const LEAVE_REASONS = ['MOVED', 'FINANCIAL', 'SCHEDULE', 'LEVEL', 'HEALTH', 'NO_SHOW', 'OTHER'];

const LOCALES = { ar: 'ar-DZ', fr: 'fr-FR', en: 'en-GB' };

const pad = (n) => String(n).padStart(2, '0');
export const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const addDays = (dateStr, n) => {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

// "2026-12" -> "December 2026" / "décembre 2026" / "ديسمبر 2026"
export function monthLabel(month, lang = 'ar') {
  if (!month) return '';
  const [y, m] = String(month).split('-').map(Number);
  const s = new Date(y, m - 1, 1).toLocaleDateString(LOCALES[lang] || 'fr-FR', { month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// "2026-12-15" -> "15/12"
export const shortDate = (d) => (d ? `${String(d).slice(8, 10)}/${String(d).slice(5, 7)}` : '');

// weekday + date, e.g. "Tue 15/12/2026"
export function dayLabel(dateStr, lang = 'ar') {
  if (!dateStr) return '';
  const d = new Date(`${String(dateStr).slice(0, 10)}T00:00:00`);
  const wd = d.toLocaleDateString(LOCALES[lang] || 'fr-FR', { weekday: 'short' });
  return `${wd} ${String(dateStr).slice(8, 10)}/${String(dateStr).slice(5, 7)}/${String(dateStr).slice(0, 4)}`;
}

export const hoursLabel = (h) => {
  const n = Number(h || 0);
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100).replace('.', ',');
};

export const studentName = (s, lang) => (lang === 'ar'
  ? `${s.first_name_ar || ''} ${s.last_name_ar || ''}`.trim()
  : `${s.first_name_en || s.first_name_ar || ''} ${s.last_name_en || s.last_name_ar || ''}`.trim()) || '-';

export const PRICE_UNIT_KEY = {
  MONTH_BASED: 'groups.per_month', SESSION_BASED: 'groups.per_session', HOUR_BASED: 'groups.per_hour',
  BLOCK_HOURS: 'groups.per_block', BLOCK_SESSIONS: 'groups.per_block',
};

// Groups billed by block: one price for every N hours (BLOCK_HOURS) or N sessions (BLOCK_SESSIONS)
export const isBlockPricing = (pricingType) => pricingType === 'BLOCK_HOURS' || pricingType === 'BLOCK_SESSIONS';
export const isBlockKey = (key) => /^B\d{6}$/.test(String(key || ''));
export const blockNo = (key) => Number(String(key || '').slice(1)) || 0;

// "8 h" / "4 sessions": the size of a block
export function blockSizeLabel(pricingType, size, t) {
  if (!size) return '';
  return pricingType === 'BLOCK_SESSIONS'
    ? t('groups.sessions_count', { n: hoursLabel(size) })
    : `${hoursLabel(size)} ${t('groups.hours_short')}`;
}

// A period of a group: a month ("December 2026") or a block ("Block 12 · 05/01 → 02/02").
// `meta` (optional) carries the block's start_date / end_date / opened_on.
export function periodLabel(key, lang, t, meta = null) {
  if (!isBlockKey(key)) return monthLabel(key, lang);
  const base = t('groups.block_n', { n: blockNo(key) });
  const start = meta?.start_date || meta?.block_start || meta?.opened_on;
  const end = meta?.end_date || meta?.block_end;
  if (!start) return base;
  return `${base} · ${shortDate(start)} → ${end ? shortDate(end) : '…'}`;
}
