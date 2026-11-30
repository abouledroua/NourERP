import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw, AlertTriangle, ArrowRight } from 'lucide-react';
import api from '../utils/api';
import Modal from './Modal';
import { useLanguage } from '../context/LanguageContext';
import { useSettings } from '../context/SettingsContext';
import { useToast, useConfirm } from '../context/UIFeedbackContext';
import { formatCurrency, formatDate } from '../utils/formatters';

function Compare({ label, before, after, money, currency }) {
  const fmt = (v) => money ? formatCurrency(v, currency) : Number(v || 0).toLocaleString('fr-FR');
  const changed = Math.abs(Number(before) - Number(after)) > 0.009;
  return (
    <div className="rounded-2xl border border-slate-200 p-4">
      <div className="text-[11px] font-bold text-slate-500 mb-1.5">{label}</div>
      <div className="flex flex-wrap items-center gap-2 font-mono">
        <span className={`text-sm ${changed ? 'text-slate-400 line-through' : 'text-slate-700'}`}>{fmt(before)}</span>
        <ArrowRight className="w-3.5 h-3.5 text-slate-400 rtl:rotate-180" />
        <span className="text-base font-black text-slate-900">{fmt(after)}</span>
      </div>
    </div>
  );
}

// "Recalculate debts" button for the students list: rebuilds installment chains
// for every student and shows a before/after report.
export default function DebtRecalcButton({ onDone }) {
  const { t, lang } = useLanguage();
  const { settings } = useSettings();
  const toast = useToast();
  const confirm = useConfirm();
  const currency = settings.currency || 'DA';
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState(null);

  const run = async () => {
    const ok = await confirm({
      title: t('debt_recalc.confirm_title'),
      message: t('debt_recalc.confirm_msg'),
      confirmText: t('debt_recalc.confirm_btn'),
      cancelText: t('dialog.cancel_btn'),
      type: 'warning' // nothing is deleted and it can be re-run
    });
    if (!ok) return;
    try {
      setRunning(true);
      const res = await api.post('/students/recalculate-debts');
      if (res.success) {
        setReport(res.data);
        onDone?.();
      }
    } catch (err) {
      toast.error(err.message || t('toast.error'));
    } finally {
      setRunning(false);
    }
  };

  const studentName = (r) => lang === 'ar'
    ? `${r.last_name_ar || ''} ${r.first_name_ar || ''}`.trim()
    : (`${r.last_name_en || ''} ${r.first_name_en || ''}`.trim() || `${r.last_name_ar || ''} ${r.first_name_ar || ''}`.trim());

  return (
    <>
      <button
        type="button"
        onClick={run}
        disabled={running}
        className="flex items-center gap-1.5 px-3.5 py-2 bg-white text-slate-700 hover:bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold shadow-xs transition-colors disabled:opacity-60"
      >
        <RefreshCw className={`w-4 h-4 text-amber-600 ${running ? 'animate-spin' : ''}`} />
        <span>{running ? t('debt_recalc.running') : t('debt_recalc.button')}</span>
      </button>

      <Modal isOpen={!!report} onClose={() => setReport(null)} title={t('debt_recalc.report_title')} maxWidth="max-w-3xl">
        {report && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Compare label={t('debt_recalc.students_with_debt')} before={report.before.students_with_debt} after={report.after.students_with_debt} />
              <Compare label={t('debt_recalc.total_debt')} before={report.before.total_debt} after={report.after.total_debt} money currency={currency} />
            </div>

            <ul className="space-y-1.5 text-slate-600">
              <li>{t('debt_recalc.receipts_checked', { count: report.receipts_checked.toLocaleString('fr-FR') })}</li>
              <li>{t('debt_recalc.receipts_superseded', { count: report.receipts_superseded.toLocaleString('fr-FR') })}</li>
            </ul>

            {report.excluded_receipts.length > 0 && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4 space-y-3">
                <div className="flex items-start gap-2 text-amber-800">
                  <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                  <p className="font-bold">{t('debt_recalc.excluded_intro', { count: report.excluded_receipts.length })}</p>
                </div>
                <div className="max-h-64 overflow-y-auto rounded-xl border border-amber-200 bg-white">
                  <table className="w-full text-[11px] rtl:text-right ltr:text-left">
                    <thead>
                      <tr className="bg-amber-50 text-amber-900 font-bold">
                        <th className="px-3 py-2">{t('debt_recalc.col_student')}</th>
                        <th className="px-3 py-2">{t('debt_recalc.col_receipt')}</th>
                        <th className="px-3 py-2">{t('debt_recalc.col_date')}</th>
                        <th className="px-3 py-2">{t('debt_recalc.col_amount_due')}</th>
                        <th className="px-3 py-2">{t('debt_recalc.col_paid')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-amber-100">
                      {report.excluded_receipts.map(r => (
                        <tr key={r.id}>
                          <td className="px-3 py-2">
                            <Link to={`/students/${r.student_id}`} onClick={() => setReport(null)} className="font-bold text-emerald-700 hover:underline">
                              {studentName(r) || `#${r.student_id}`}
                            </Link>
                            <div className="text-[10px] text-slate-400 font-mono">{r.matricule}</div>
                          </td>
                          <td className="px-3 py-2 font-mono">{r.receipt_number}</td>
                          <td className="px-3 py-2">{formatDate(r.payment_date)}</td>
                          <td className="px-3 py-2 font-mono text-rose-700">{formatCurrency(r.amount_due, currency)}</td>
                          <td className="px-3 py-2 font-mono">{formatCurrency(r.amount_paid, currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <p className="text-[11px] text-slate-400">{t('debt_recalc.footnote')}</p>
          </div>
        )}
      </Modal>
    </>
  );
}
