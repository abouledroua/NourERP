// Central permission catalog.
// Each permission key is "<module>.<action>". The frontend renders the
// checklist from PERMISSION_CATALOG (labels come from i18n "perm.<module>.<action>").
// SUPER_ADMIN always has every permission and is the only role that can manage users.

const A = 'ADMIN', D = 'DIRECTOR', T = 'TEACHER', C = 'CASHIER', S = 'SUPERVISOR';
const ALL = [A, D, T, C, S];

// [action, rolesGrantedByDefault]
export const PERMISSION_CATALOG = [
  { module: 'dashboard', actions: [['view', ALL]] },
  { module: 'students', actions: [
    ['view', ALL], ['create', [A, D, C]], ['edit', [A, D, C]], ['delete', [A]],
    ['assign_class', [A, D, C]], ['remove_class', [A, D]], ['export', ALL], ['recalculate_debts', [A]]
  ] },
  { module: 'guardians', actions: [
    ['view', [A, D]], ['create', [A, D]], ['edit', [A, D]], ['delete', [A, D]], ['reset_password', [A, D]]
  ] },
  { module: 'classes', actions: [
    ['view', ALL], ['create', [A, D]], ['edit', [A, D]], ['delete', [A]], ['rollover', [A, D]]
  ] },
  { module: 'rooms', actions: [
    ['view', ALL], ['create', [A, D]], ['edit', [A, D]], ['delete', [A]]
  ] },
  { module: 'teachers', actions: [
    ['view', ALL], ['create', [A, D]], ['edit', [A, D]], ['delete', [A]],
    ['pay', [A, C]], ['substitutions', [A, D]]
  ] },
  { module: 'attendance', actions: [
    ['view', ALL], ['save', [A, D, T, S]], ['notify_parent', [A, D, S]]
  ] },
  { module: 'timetable', actions: [
    ['view', ALL], ['edit', [A, D]]
  ] },
  { module: 'grades', actions: [
    ['view', ALL], ['save', [A, D, T]], ['compute_cards', [A, D]]
  ] },
  { module: 'announcements', actions: [
    ['view', ALL], ['create', [A, D, T]], ['edit', [A, D]], ['delete', [A, D]]
  ] },
  { module: 'finance', actions: [
    ['view', ALL], ['collect_payment', [A, C]], ['cash_transactions', [A, C]],
    ['void', [A]], ['manage_accounts', [A]], ['transfer', [A]]
  ] },
  { module: 'pos', actions: [
    ['view', ALL], ['sell', [A, C]], ['manage_products', [A, C]], ['settle_debt', [A, C]]
  ] },
  { module: 'audit', actions: [['view', [A]]] },
  { module: 'settings', actions: [
    ['view', [A]], ['edit_general', [A]], ['manage_tracks', [A]], ['manage_years', [A]],
    ['manage_devices', [A]], ['backup', [A]], ['restore', [A]]
  ] }
];

export const ALL_PERMISSIONS = PERMISSION_CATALOG.flatMap(m => m.actions.map(([a]) => `${m.module}.${a}`));

export function roleDefaultPermissions(role) {
  if (role === 'SUPER_ADMIN') return [...ALL_PERMISSIONS];
  return PERMISSION_CATALOG.flatMap(m =>
    m.actions.filter(([, roles]) => roles.includes(role)).map(([a]) => `${m.module}.${a}`)
  );
}

// Keep only known keys, de-duplicated.
export function sanitizePermissions(list) {
  if (!Array.isArray(list)) return null;
  const known = new Set(ALL_PERMISSIONS);
  return [...new Set(list.filter(p => known.has(p)))];
}

function parseStored(raw) {
  if (raw == null) return null;
  if (Array.isArray(raw)) return raw;
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : null; } catch { return null; }
}

// Effective permissions for a users-table row.
// NULL stored permissions => role defaults (so existing users keep today's access).
export function effectivePermissions(userRow) {
  if (!userRow) return [];
  if (userRow.role === 'SUPER_ADMIN') return [...ALL_PERMISSIONS];
  const stored = parseStored(userRow.permissions);
  return stored ? sanitizePermissions(stored) : roleDefaultPermissions(userRow.role);
}

// Shape sent to the frontend for the checklist.
export function catalogForClient() {
  return {
    modules: PERMISSION_CATALOG.map(m => ({ module: m.module, actions: m.actions.map(([a]) => a) })),
    roleDefaults: Object.fromEntries(
      ['SUPER_ADMIN', A, D, T, C, S].map(r => [r, roleDefaultPermissions(r)])
    )
  };
}
