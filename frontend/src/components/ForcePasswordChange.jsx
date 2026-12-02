import React, { useState } from 'react';
import { KeyRound, LogOut, ShieldAlert } from 'lucide-react';
import api from '../utils/api';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { useToast } from '../context/UIFeedbackContext';

const inputCls = 'w-full bg-slate-50 border border-slate-200 rounded-xl p-3 text-sm text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none';

// Shown instead of the app when the account must choose a new password
// (default / temporary password). The server blocks everything else meanwhile.
export default function ForcePasswordChange() {
  const { user, logout, refreshProfile } = useAuth();
  const { t } = useLanguage();
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (next.length < 8) return setError(t('force_pw.too_short'));
    if (next !== confirm) return setError(t('force_pw.mismatch'));
    if (next === current) return setError(t('force_pw.same'));
    try {
      setSaving(true);
      const res = await api.post('/auth/change-password', { current_password: current, new_password: next });
      if (res.success) {
        toast.success(t('force_pw.done'));
        await refreshProfile();
      }
    } catch (err) {
      setError(err.message || t('toast.error'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
      <form onSubmit={submit} className="bg-white rounded-3xl shadow-xl border border-slate-200 w-full max-w-md p-6 sm:p-8 space-y-5">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg font-black text-slate-900">{t('force_pw.title')}</h1>
            <p className="text-xs text-slate-500 mt-1">{t('force_pw.subtitle', { name: user?.full_name || user?.username || '' })}</p>
          </div>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">{t('force_pw.current')}</label>
            <input type="password" required autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">{t('force_pw.new')}</label>
            <input type="password" required autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)} className={inputCls} />
            <p className="text-[11px] text-slate-400 mt-1">{t('force_pw.rule')}</p>
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">{t('force_pw.confirm')}</label>
            <input type="password" required autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} className={inputCls} />
          </div>
        </div>

        {error && <p className="text-xs font-bold text-rose-600 bg-rose-50 border border-rose-100 rounded-xl p-2.5">{error}</p>}

        <div className="flex items-center justify-between gap-3">
          <button type="button" onClick={logout} className="flex items-center gap-1.5 text-xs font-bold text-slate-500 hover:text-slate-800">
            <LogOut className="w-4 h-4" />
            {t('force_pw.logout')}
          </button>
          <button type="submit" disabled={saving}
            className="flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-bold shadow-md shadow-emerald-600/30 disabled:opacity-50">
            <KeyRound className="w-4 h-4" />
            {saving ? t('force_pw.saving') : t('force_pw.submit')}
          </button>
        </div>
      </form>
    </div>
  );
}
