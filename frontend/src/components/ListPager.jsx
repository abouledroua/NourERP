import React from 'react';
import { useLanguage } from '../context/LanguageContext';
import { formatNumber } from '../utils/formatters';
import { PAGE_SIZE_OPTIONS } from '../hooks/usePageSize';

// Page bar for a list: total, rows per page (10 / 20 / 50), previous / next.
// Put one above and one below the list; both drive the same state.
export default function ListPager({ page, totalPages, onPage, pageSize, onPageSize, total, label, className = '' }) {
  const { t } = useLanguage();
  const btn = 'px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed text-xs font-bold transition-colors';
  return (
    <div className={`flex flex-col sm:flex-row items-center justify-between gap-3 px-2 ${className}`}>
      <div className="text-xs font-bold text-slate-500">
        {total !== undefined && <>{t('common.total', 'المجموع')}: {formatNumber(total)} {label}</>}
      </div>
      <div className="flex items-center justify-center gap-2 flex-wrap">
        {onPageSize && (
          <label className="flex items-center gap-1.5 text-xs font-bold text-slate-500">
            {t('common.per_page', 'في الصفحة')}
            <select
              value={pageSize}
              onChange={(e) => onPageSize(Number(e.target.value))}
              className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              {PAGE_SIZE_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        )}
        <button type="button" disabled={page <= 1} onClick={() => onPage(Math.max(1, page - 1))} className={btn}>
          {t('common.prev', 'السابق / Prev')}
        </button>
        <span className="text-xs font-bold text-slate-600 px-2">{page} / {totalPages}</span>
        <button type="button" disabled={page >= totalPages} onClick={() => onPage(Math.min(totalPages, page + 1))} className={btn}>
          {t('common.next', 'التالي / Next')}
        </button>
      </div>
    </div>
  );
}
