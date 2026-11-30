import React, { useEffect, useMemo, useState } from 'react';
import { Search, Download, Wallet, Receipt, Clock, Users, ChevronLeft, ChevronRight } from 'lucide-react';
import api from '../utils/api';
import { useLanguage } from '../context/LanguageContext';
import { useSettings } from '../context/SettingsContext';
import { useToast } from '../context/UIFeedbackContext';
import { formatCurrency, formatDate } from '../utils/formatters';
import { exportJsonToExcel } from '../utils/excelExport';
import CustomSelect from './CustomSelect';
import DateInput from './DateInput';

const PAGE_SIZE = 25;
const iso = (d) => d.toISOString().slice(0, 10);

function periodRange(period) {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  switch (period) {
    case 'THIS_MONTH': return [iso(new Date(Date.UTC(y, m, 1))), iso(new Date(Date.UTC(y, m + 1, 0)))];
    case 'LAST_MONTH': return [iso(new Date(Date.UTC(y, m - 1, 1))), iso(new Date(Date.UTC(y, m, 0)))];
    case 'THIS_YEAR': return [`${y}-01-01`, `${y}-12-31`];
    case 'LAST_YEAR': return [`${y - 1}-01-01`, `${y - 1}-12-31`];
    default: return ['', ''];
  }
}

function StatTile({ icon: Icon, label, value, tone = 'emerald' }) {
  const tones = {
    emerald: 'bg-emerald-50 text-emerald-700',
    sky: 'bg-sky-50 text-sky-700',
    amber: 'bg-amber-50 text-amber-700',
    violet: 'bg-violet-50 text-violet-700'
  };
  return (
    <div className="bg-white rounded-2xl border border-slate-200/80 p-4 flex items-center gap-3 shadow-xs min-w-0">
      <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${tones[tone]}`}>
        <Icon className="w-5 h-5" />
      </div>
      <div className="min-w-0">
        <div className="text-[11px] font-bold text-slate-500 leading-tight">{label}</div>
        <div className="text-sm sm:text-base font-black text-slate-900 font-mono leading-tight break-words">{value}</div>
      </div>
    </div>
  );
}

// Salary payments list. With `teacherId` it shows one teacher's history;
// without it, every teacher's payments with a search box.
export default function TeacherPaymentsPanel({ teacherId = null, teacherName = '' }) {
  const { t } = useLanguage();
  const { settings } = useSettings();
  const toast = useToast();
  const currency = settings.currency || 'DA';

  const [period, setPeriod] = useState('ALL');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [paymentType, setPaymentType] = useState('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState([]);
  const [totals, setTotals] = useState({ count: 0, total_amount: 0, total_hours: 0, teachers_count: 0 });
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    const id = setTimeout(() => setDebouncedSearch(search.trim()), 350);
    return () => clearTimeout(id);
  }, [search]);

  const filters = useMemo(() => ({
    teacher_id: teacherId || undefined,
    from: from || undefined,
    to: to || undefined,
    payment_type: paymentType || undefined,
    search: teacherId ? undefined : (debouncedSearch || undefined)
  }), [teacherId, from, to, paymentType, debouncedSearch]);

  useEffect(() => { setPage(1); }, [filters]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const res = await api.get('/teachers/payments', { params: { ...filters, page, limit: PAGE_SIZE } });
        if (cancelled || !res.success) return;
        setRows(res.data || []);
        setTotals(res.totals || {});
        setPages(res.pagination?.pages || 1);
      } catch (err) {
        if (!cancelled) toast.error(err.message || t('toast.error'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [filters, page]);

  const applyPeriod = (p) => {
    setPeriod(p);
    if (p !== 'CUSTOM') {
      const [f, tt] = periodRange(p);
      setFrom(f);
      setTo(tt);
    }
  };

  const teacherLabel = (r) => `${r.last_name || ''} ${r.first_name || ''}`.trim();
  const typeLabel = (type) => type === 'HOURLY' ? t('teacher_payments.type_hourly') : t('teacher_payments.type_monthly');

  const handleExport = async () => {
    try {
      setExporting(true);
      const all = [];
      for (let p = 1; ; p++) {
        const res = await api.get('/teachers/payments', { params: { ...filters, page: p, limit: 2000 } });
        all.push(...(res.data || []));
        if (p >= (res.pagination?.pages || 1)) break;
      }
      const data = all.map(r => ({
        [t('teacher_payments.col_date')]: r.payment_date,
        [t('teacher_payments.col_code')]: r.employee_code,
        [t('teacher_payments.col_teacher')]: teacherLabel(r),
        [t('teacher_payments.col_type')]: typeLabel(r.payment_type),
        [t('teacher_payments.col_hours')]: Number(r.hours_taught) || 0,
        [`${t('teacher_payments.col_amount')} (${currency})`]: Number(r.total_amount) || 0,
        [t('teacher_payments.col_account')]: r.account_name || '',
        [t('teacher_payments.col_notes')]: r.notes || ''
      }));
      const base = teacherId ? `paiements_${(teacherName || teacherId).toString().replace(/\s+/g, '_')}` : 'paiements_enseignants';
      exportJsonToExcel(data, `${base}${from ? `_${from}` : ''}${to ? `_${to}` : ''}.xlsx`, 'Paiements');
    } catch (err) {
      toast.error(err.message || t('toast.error'));
    } finally {
      setExporting(false);
    }
  };

  const inputCls = 'w-full bg-slate-50 border border-slate-200 rounded-2xl py-2 px-3 text-xs text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none';

  return (
    <div className="space-y-4">
      {/* Totals for the filtered period */}
      <div className={`grid gap-3 ${teacherId ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-1 min-[420px]:grid-cols-2 xl:grid-cols-4'}`}>
        <StatTile icon={Wallet} label={t('teacher_payments.total_paid')} value={formatCurrency(totals.total_amount || 0, currency)} />
        <StatTile icon={Receipt} label={t('teacher_payments.payments_count')} value={totals.count || 0} tone="sky" />
        <StatTile icon={Clock} label={t('teacher_payments.total_hours')} value={Number(totals.total_hours || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} tone="amber" />
        {!teacherId && <StatTile icon={Users} label={t('teacher_payments.teachers_paid')} value={totals.teachers_count || 0} tone="violet" />}
      </div>

      {/* Filters */}
      <div className="bg-white rounded-3xl p-4 border border-slate-200/80 shadow-xs space-y-3">
        <div className="flex flex-wrap gap-1.5 text-[11px] font-bold">
          {['ALL', 'THIS_MONTH', 'LAST_MONTH', 'THIS_YEAR', 'LAST_YEAR'].map(p => (
            <button key={p} type="button" onClick={() => applyPeriod(p)}
              className={`px-3 py-1.5 rounded-xl transition-all ${period === p ? 'bg-emerald-600 text-white shadow-xs' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
              {t(`teacher_payments.period_${p.toLowerCase()}`)}
            </button>
          ))}
        </div>
        <div className={`grid grid-cols-1 sm:grid-cols-2 ${teacherId ? 'lg:grid-cols-4' : 'lg:grid-cols-5'} gap-3 items-end`}>
          {!teacherId && (
            <div className="relative sm:col-span-2 lg:col-span-1">
              <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3" />
              <input type="text" value={search} onChange={e => setSearch(e.target.value)}
                placeholder={t('teacher_payments.search_placeholder')}
                className={`${inputCls} ps-9`} />
            </div>
          )}
          <div>
            <label className="block text-[10px] font-bold text-slate-500 mb-1">{t('teacher_payments.from')}</label>
            <DateInput value={from} onChange={e => { setPeriod('CUSTOM'); setFrom(e.target.value); }} className={inputCls} />
          </div>
          <div>
            <label className="block text-[10px] font-bold text-slate-500 mb-1">{t('teacher_payments.to')}</label>
            <DateInput value={to} onChange={e => { setPeriod('CUSTOM'); setTo(e.target.value); }} className={inputCls} />
          </div>
          <div>
            <CustomSelect value={paymentType} onChange={e => setPaymentType(e.target.value)} className={inputCls}>
              <option value="">{t('teacher_payments.all_types')}</option>
              <option value="MONTHLY">{t('teacher_payments.type_monthly')}</option>
              <option value="HOURLY">{t('teacher_payments.type_hourly')}</option>
            </CustomSelect>
          </div>
          <button type="button" onClick={handleExport} disabled={exporting || !totals.count}
            className="flex items-center justify-center gap-1.5 px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 rounded-2xl text-xs font-bold border border-slate-200 shadow-xs disabled:opacity-50">
            <Download className="w-4 h-4" />
            {exporting ? t('teacher_payments.exporting') : t('teacher_payments.export')}
          </button>
        </div>
      </div>

      {/* List */}
      <div className="bg-white rounded-3xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs rtl:text-right ltr:text-left">
            <thead>
              <tr className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                <th className="px-4 py-3">{t('teacher_payments.col_date')}</th>
                {!teacherId && <th className="px-4 py-3">{t('teacher_payments.col_teacher')}</th>}
                <th className="px-4 py-3">{t('teacher_payments.col_type')}</th>
                <th className="px-4 py-3">{t('teacher_payments.col_hours')}</th>
                <th className="px-4 py-3">{t('teacher_payments.col_amount')}</th>
                <th className="px-4 py-3">{t('teacher_payments.col_account')}</th>
                <th className="px-4 py-3">{t('teacher_payments.col_notes')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && (
                <tr><td colSpan={teacherId ? 6 : 7} className="px-4 py-8 text-center text-slate-400">…</td></tr>
              )}
              {!loading && rows.length === 0 && (
                <tr><td colSpan={teacherId ? 6 : 7} className="px-4 py-8 text-center text-slate-400 italic">{t('teacher_payments.no_payments')}</td></tr>
              )}
              {!loading && rows.map(r => (
                <tr key={r.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-bold text-slate-900 whitespace-nowrap">{formatDate(r.payment_date)}</td>
                  {!teacherId && (
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-800">{teacherLabel(r)}</div>
                      <div className="text-[10px] text-slate-400 font-mono">{r.employee_code}{r.specialty ? ` · ${r.specialty}` : ''}</div>
                    </td>
                  )}
                  <td className="px-4 py-3">
                    <span className={`px-2 py-0.5 rounded-lg text-[10px] font-bold ${r.payment_type === 'HOURLY' ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'}`}>
                      {typeLabel(r.payment_type)}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-slate-600">{Number(r.hours_taught) > 0 ? Number(r.hours_taught).toLocaleString('fr-FR') : '-'}</td>
                  <td className="px-4 py-3 font-mono font-black text-slate-900 whitespace-nowrap">{formatCurrency(r.total_amount, currency)}</td>
                  <td className="px-4 py-3 text-slate-600">{r.account_name || '-'}</td>
                  <td className="px-4 py-3 text-slate-500 text-[11px]">{r.notes || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {pages > 1 && (
          <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-slate-100 text-xs">
            <span className="text-slate-500">{t('teacher_payments.page_of', { page, pages })}</span>
            <div className="flex items-center gap-1.5">
              <button type="button" disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p - 1))}
                className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40">
                <ChevronRight className="w-4 h-4 rtl:rotate-0 ltr:rotate-180" />
              </button>
              <button type="button" disabled={page >= pages} onClick={() => setPage(p => Math.min(pages, p + 1))}
                className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40">
                <ChevronLeft className="w-4 h-4 rtl:rotate-0 ltr:rotate-180" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
