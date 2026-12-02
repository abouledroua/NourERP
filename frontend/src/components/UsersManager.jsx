import React, { useState, useEffect } from 'react';
import { Plus, Edit2, X, UserCheck, UserX, KeyRound, ShieldCheck, RotateCcw } from 'lucide-react';
import api from '../utils/api';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { useToast, useConfirm } from '../context/UIFeedbackContext';
import { formatDateTime } from '../utils/formatters';

const ROLES = ['SUPER_ADMIN', 'ADMIN', 'DIRECTOR', 'SUPERVISOR', 'CASHIER', 'TEACHER'];

const EMPTY_FORM = {
  id: null,
  username: '',
  full_name: '',
  email: '',
  phone: '',
  role: 'ADMIN',
  status: 'ACTIVE',
  password: '',
  password_confirm: '',
  require_password_change: true, // new accounts: temporary password by default
  permissions: []
};

const inputCls = 'w-full border border-slate-200 rounded-xl p-2.5 text-sm bg-slate-50 focus:ring-2 focus:ring-emerald-500 focus:outline-none';

export default function UsersManager() {
  const { t } = useLanguage();
  const { user: currentUser } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();

  const [users, setUsers] = useState([]);
  const [catalog, setCatalog] = useState({ modules: [], roleDefaults: {} });
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);

  const totalPerms = catalog.modules.reduce((n, m) => n + m.actions.length, 0);

  const fetchUsers = async () => {
    try {
      setLoading(true);
      const [uRes, cRes] = await Promise.all([api.get('/auth/users'), api.get('/auth/permissions-catalog')]);
      if (uRes.success) setUsers(uRes.data || []);
      if (cRes.success) setCatalog(cRes.data);
    } catch (err) {
      toast.error(err.message || t('toast.error'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchUsers();
  }, []);

  const roleLabel = (role) => t(`users.role_${role.toLowerCase()}`, role);
  const moduleLabel = (m) => t(`perm.${m}._title`, m);
  const actionLabel = (m, a) => t(`perm.${m}.${a}`, a);
  const defaultsFor = (role) => catalog.roleDefaults[role] || [];

  const openModal = (u = null) => {
    if (u) {
      setForm({ ...EMPTY_FORM, ...u, email: u.email || '', phone: u.phone || '', password: '', password_confirm: '', permissions: u.permissions || defaultsFor(u.role), require_password_change: !!Number(u.must_change_password) });
    } else {
      setForm({ ...EMPTY_FORM, permissions: defaultsFor(EMPTY_FORM.role) });
    }
    setShowModal(true);
  };

  // Changing the role pre-fills the checkboxes with that role's defaults.
  const handleRoleChange = (role) => setForm(f => ({ ...f, role, permissions: defaultsFor(role) }));

  const hasPerm = (key) => form.permissions.includes(key);

  const toggleModule = (m) => {
    const keys = m.actions.map(a => `${m.module}.${a}`);
    const allOn = keys.every(k => form.permissions.includes(k));
    setForm(f => ({
      ...f,
      permissions: allOn ? f.permissions.filter(p => !keys.includes(p)) : [...new Set([...f.permissions, ...keys])]
    }));
  };

  // Ticking an action without "view" makes little sense: turn view on automatically.
  const togglePermWithView = (m, a) => {
    const key = `${m.module}.${a}`;
    const viewKey = `${m.module}.view`;
    setForm(f => {
      let next = f.permissions.includes(key) ? f.permissions.filter(p => p !== key) : [...f.permissions, key];
      if (a === 'view' && !next.includes(viewKey)) {
        next = next.filter(p => !p.startsWith(`${m.module}.`)); // removing view removes the module's actions
      } else if (a !== 'view' && next.includes(key) && m.actions.includes('view') && !next.includes(viewKey)) {
        next = [...next, viewKey];
      }
      return { ...f, permissions: next };
    });
  };

  const setAll = (on) => setForm(f => ({
    ...f,
    permissions: on ? catalog.modules.flatMap(m => m.actions.map(a => `${m.module}.${a}`)) : []
  }));

  const handleSave = async (e) => {
    e.preventDefault();
    if (!form.id && !form.password) {
      toast.error(t('users.password_required'));
      return;
    }
    if (form.password && form.password.length < 6) {
      toast.error(t('users.password_too_short'));
      return;
    }
    if (form.password !== form.password_confirm) {
      toast.error(t('users.password_mismatch'));
      return;
    }

    const payload = {
      username: form.username.trim(),
      full_name: form.full_name.trim(),
      email: form.email.trim(),
      phone: form.phone.trim(),
      role: form.role,
      permissions: form.role === 'SUPER_ADMIN' ? null : form.permissions
    };
    if (form.password) payload.password = form.password;
    if (form.id) payload.status = form.status;
    if (form.id !== currentUser?.id) payload.require_password_change = !!form.require_password_change;
    if (isSelf) delete payload.role;

    try {
      setSaving(true);
      const res = form.id
        ? await api.put(`/auth/users/${form.id}`, payload)
        : await api.post('/auth/users', payload);
      if (res.success) {
        toast.success(res.message || t('toast.success'));
        setShowModal(false);
        fetchUsers();
      }
    } catch (err) {
      toast.error(err.message || t('toast.error'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (u) => {
    const deactivate = u.status === 'ACTIVE';
    if (deactivate) {
      const ok = await confirm({
        title: t('users.deactivate_title'),
        message: t('users.deactivate_msg', { name: u.full_name }),
        confirmText: t('users.deactivate_btn'),
        cancelText: t('dialog.cancel_btn'),
        type: 'danger'
      });
      if (!ok) return;
    }
    try {
      const res = await api.put(`/auth/users/${u.id}`, { status: deactivate ? 'INACTIVE' : 'ACTIVE' });
      if (res.success) {
        toast.success(res.message || t('toast.success'));
        fetchUsers();
      }
    } catch (err) {
      toast.error(err.message || t('toast.error'));
    }
  };

  const isSelf = !!form.id && form.id === currentUser?.id;
  const isSuperRole = form.role === 'SUPER_ADMIN';

  return (
    <div className="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-xs space-y-4">
      <div className="flex justify-between items-center gap-3">
        <p className="text-xs text-slate-500">{t('users.description')}</p>
        <button
          onClick={() => openModal()}
          className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{t('users.add_user')}</span>
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-xs rtl:text-right ltr:text-left border-collapse">
          <thead>
            <tr className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
              <th className="p-2.5">{t('users.col_full_name')}</th>
              <th className="p-2.5">{t('users.col_username')}</th>
              <th className="p-2.5">{t('users.col_role')}</th>
              <th className="p-2.5">{t('users.col_permissions')}</th>
              <th className="p-2.5">{t('users.col_contact')}</th>
              <th className="p-2.5">{t('users.col_last_login')}</th>
              <th className="p-2.5">{t('users.col_status')}</th>
              <th className="p-2.5 text-center">{t('users.col_actions')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading && (
              <tr><td colSpan="8" className="p-4 text-center text-slate-400">…</td></tr>
            )}
            {!loading && users.length === 0 && (
              <tr><td colSpan="8" className="p-4 text-center text-slate-400 italic">{t('users.no_users')}</td></tr>
            )}
            {users.map(u => (
              <tr key={u.id} className="hover:bg-slate-50">
                <td className="p-2.5 font-bold text-slate-900">
                  {u.full_name}
                  {u.id === currentUser?.id && (
                    <span className="ms-1.5 px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 text-[10px]">{t('users.you')}</span>
                  )}
                </td>
                <td className="p-2.5 font-mono">{u.username}</td>
                <td className="p-2.5">
                  <span className="px-2 py-0.5 rounded-lg bg-slate-100 text-slate-700 text-[10px] font-bold">{roleLabel(u.role)}</span>
                </td>
                <td className="p-2.5 text-slate-500">
                  {u.role === 'SUPER_ADMIN' ? (
                    <span className="text-[10px] font-bold text-emerald-700">{t('users.all_permissions')}</span>
                  ) : (
                    <span className="font-mono text-[11px]">
                      {(u.permissions || []).length}/{totalPerms}
                      {u.custom_permissions && (
                        <span className="ms-1.5 px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 text-[10px] font-sans font-bold">{t('users.custom')}</span>
                      )}
                    </span>
                  )}
                </td>
                <td className="p-2.5 text-slate-500">
                  <div className="font-mono">{u.phone || '-'}</div>
                  <div className="text-[10px]">{u.email || ''}</div>
                </td>
                <td className="p-2.5 text-slate-500">{u.last_login ? formatDateTime(u.last_login) : '-'}</td>
                <td className="p-2.5">
                  <span className={`px-2 py-0.5 rounded-lg text-[10px] font-bold ${
                    u.status === 'ACTIVE' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                  }`}>
                    {u.status === 'ACTIVE' ? t('users.status_active') : t('users.status_inactive')}
                  </span>
                  {!!Number(u.must_change_password) && (
                    <span className="block w-fit mt-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-amber-50 text-amber-700" title={t('users.pw_change_pending_hint')}>
                      {t('users.pw_change_pending')}
                    </span>
                  )}
                </td>
                <td className="p-2.5">
                  <div className="flex items-center justify-center gap-1">
                    <button
                      onClick={() => openModal(u)}
                      className="p-1.5 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                      title={t('users.edit_user')}
                    >
                      <Edit2 className="w-4 h-4" />
                    </button>
                    {u.id !== currentUser?.id && (
                      <button
                        onClick={() => handleToggleStatus(u)}
                        className={`p-1.5 rounded-lg transition-colors ${
                          u.status === 'ACTIVE'
                            ? 'text-slate-400 hover:text-rose-600 hover:bg-rose-50'
                            : 'text-slate-400 hover:text-emerald-600 hover:bg-emerald-50'
                        }`}
                        title={u.status === 'ACTIVE' ? t('users.deactivate_btn') : t('users.activate_btn')}
                      >
                        {u.status === 'ACTIVE' ? <UserX className="w-4 h-4" /> : <UserCheck className="w-4 h-4" />}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
          <div className="bg-white rounded-3xl w-full max-w-4xl shadow-2xl border border-slate-100 flex flex-col max-h-[92vh]">
            <div className="flex items-center justify-between p-6 border-b border-slate-100">
              <h3 className="font-bold text-lg text-slate-900">
                {form.id ? t('users.edit_user') : t('users.add_user')}
              </h3>
              <button onClick={() => setShowModal(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto">
              <form id="user-form" onSubmit={handleSave} className="space-y-4" autoComplete="off">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">{t('users.col_full_name')} *</label>
                    <input type="text" required value={form.full_name}
                      onChange={e => setForm({ ...form, full_name: e.target.value })} className={inputCls} />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">{t('users.col_username')} *</label>
                    <input type="text" required value={form.username} autoComplete="off"
                      onChange={e => setForm({ ...form, username: e.target.value })} className={`${inputCls} font-mono`} />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">{t('users.col_role')} *</label>
                    <select value={form.role} disabled={isSelf}
                      onChange={e => handleRoleChange(e.target.value)} className={`${inputCls} disabled:opacity-60`}>
                      {ROLES.map(r => <option key={r} value={r}>{roleLabel(r)}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">{t('users.phone')}</label>
                    <input type="text" value={form.phone}
                      onChange={e => setForm({ ...form, phone: e.target.value })} className={`${inputCls} font-mono`} />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">{t('users.email')}</label>
                    <input type="email" value={form.email}
                      onChange={e => setForm({ ...form, email: e.target.value })} className={inputCls} />
                  </div>
                  {form.id && !isSelf ? (
                    <div className="flex items-end pb-2.5">
                      <label className="flex items-center gap-2 text-sm font-bold text-slate-700">
                        <input type="checkbox" checked={form.status === 'ACTIVE'}
                          onChange={e => setForm({ ...form, status: e.target.checked ? 'ACTIVE' : 'INACTIVE' })}
                          className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500" />
                        {t('users.status_active')}
                      </label>
                    </div>
                  ) : <div />}
                </div>

                <div className="pt-3 border-t border-slate-100">
                  <p className="flex items-center gap-1.5 text-xs font-bold text-slate-700 mb-2">
                    <KeyRound className="w-3.5 h-3.5" />
                    {form.id ? t('users.change_password_hint') : t('users.password')}
                  </p>
                  <div className="grid grid-cols-2 gap-3">
                    <input type="password" placeholder={t('users.password')} value={form.password}
                      autoComplete="new-password" required={!form.id}
                      onChange={e => setForm({ ...form, password: e.target.value })} className={inputCls} />
                    <input type="password" placeholder={t('users.password_confirm')} value={form.password_confirm}
                      autoComplete="new-password" required={!form.id || !!form.password}
                      onChange={e => setForm({ ...form, password_confirm: e.target.value })} className={inputCls} />
                  </div>
                  {!isSelf && (
                    <label className="flex items-start gap-2 mt-3 cursor-pointer">
                      <input type="checkbox" checked={!!form.require_password_change}
                        onChange={e => setForm({ ...form, require_password_change: e.target.checked })}
                        className="w-4 h-4 mt-0.5 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500" />
                      <span>
                        <span className="block text-xs font-bold text-slate-700">{t('users.require_pw_change')}</span>
                        <span className="block text-[11px] text-slate-400">{t('users.require_pw_change_hint')}</span>
                      </span>
                    </label>
                  )}
                </div>

                {/* Permissions */}
                <div className="pt-3 border-t border-slate-100 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                      {t('users.permissions_title')}
                      {!isSuperRole && (
                        <span className="font-mono text-slate-400">({form.permissions.length}/{totalPerms})</span>
                      )}
                    </p>
                    {!isSuperRole && (
                      <div className="flex items-center gap-1.5 text-[11px] font-bold">
                        <button type="button" onClick={() => setAll(true)}
                          className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100">
                          {t('users.select_all')}
                        </button>
                        <button type="button" onClick={() => setAll(false)}
                          className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200">
                          {t('users.clear_all')}
                        </button>
                        <button type="button" onClick={() => handleRoleChange(form.role)}
                          className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200 flex items-center gap-1">
                          <RotateCcw className="w-3 h-3" />
                          {t('users.reset_role_defaults')}
                        </button>
                      </div>
                    )}
                  </div>

                  {isSuperRole ? (
                    <p className="p-3 rounded-xl bg-emerald-50 text-emerald-800 text-xs font-bold">
                      {t('users.super_admin_note')}
                    </p>
                  ) : (
                    <>
                      <p className="text-[11px] text-slate-400">{t('users.permissions_hint')}</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        {catalog.modules.map(m => {
                          const keys = m.actions.map(a => `${m.module}.${a}`);
                          const onCount = keys.filter(hasPerm).length;
                          const allOn = onCount === keys.length;
                          return (
                            <div key={m.module} className={`rounded-2xl border p-3 ${onCount ? 'border-emerald-200 bg-emerald-50/40' : 'border-slate-200 bg-slate-50'}`}>
                              <label className="flex items-center gap-2 pb-2 mb-2 border-b border-slate-200/70 cursor-pointer">
                                <input type="checkbox" checked={allOn}
                                  ref={el => { if (el) el.indeterminate = onCount > 0 && !allOn; }}
                                  onChange={() => toggleModule(m)}
                                  className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500" />
                                <span className="text-xs font-black text-slate-800 flex-1">{moduleLabel(m.module)}</span>
                                <span className="text-[10px] font-mono text-slate-400">{onCount}/{keys.length}</span>
                              </label>
                              <div className="space-y-1.5">
                                {m.actions.map(a => (
                                  <label key={a} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                                    <input type="checkbox" checked={hasPerm(`${m.module}.${a}`)}
                                      onChange={() => togglePermWithView(m, a)}
                                      className="w-3.5 h-3.5 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500" />
                                    <span className={a === 'view' ? 'font-bold' : ''}>{actionLabel(m.module, a)}</span>
                                  </label>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              </form>
            </div>

            <div className="p-6 border-t border-slate-100 flex justify-end gap-3 bg-slate-50/50">
              <button type="button" onClick={() => setShowModal(false)}
                className="px-4 py-2 bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 rounded-xl font-bold text-sm transition-colors">
                {t('dialog.cancel_btn', 'Cancel')}
              </button>
              <button type="submit" form="user-form" disabled={saving}
                className="px-6 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-sm transition-all shadow-md shadow-emerald-600/30 flex items-center gap-2 disabled:opacity-50">
                {saving && <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />}
                {t('common.save', 'Save')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
