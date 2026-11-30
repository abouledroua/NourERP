import React from 'react';
import { ShieldOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';

// Wraps a page: shows an "access denied" card when the user lacks the permission.
export default function RequirePermission({ perm, children }) {
  const { can } = useAuth();
  const { t } = useLanguage();

  if (can(perm)) return children;

  return (
    <div className="flex items-center justify-center py-24">
      <div className="bg-white rounded-3xl p-8 border border-slate-200/80 shadow-xs text-center max-w-md space-y-3">
        <div className="w-14 h-14 mx-auto rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center">
          <ShieldOff className="w-7 h-7" />
        </div>
        <h2 className="text-lg font-black text-slate-900">{t('no_access.title')}</h2>
        <p className="text-sm text-slate-500">{t('no_access.message')}</p>
      </div>
    </div>
  );
}
