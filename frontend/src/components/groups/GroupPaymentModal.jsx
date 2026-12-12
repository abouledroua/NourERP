import React, { useEffect, useMemo, useState } from 'react';
import { Wallet, CheckCircle2, Plus, AlertCircle, CalendarDays, Clock } from 'lucide-react';
import api from '../../utils/api';
import { useLanguage } from '../../context/LanguageContext';
import { useSettings } from '../../context/SettingsContext';
import { useToast } from '../../context/UIFeedbackContext';
import { formatCurrency } from '../../utils/formatters';
import Modal from '../Modal';
import CustomSelect from '../CustomSelect';
import DateInput from '../DateInput';
import AmountInput from '../AmountInput';
import { periodLabel, dayLabel, hoursLabel, studentName, todayStr, PRICE_UNIT_KEY, blockSizeLabel, isBlockPricing } from './groupUtils';

const TOL = 0.005;
const keyOfCharge = (c) => `c${c.id}`;
const keyOfUpcoming = (g, u) => (u.kind === 'MONTH' || u.kind === 'BLOCK' ? `m${g.class_id}-${u.period_month}` : `s${g.class_id}-${u.session_id}`);

// Student payment: every group the student studies in, what is unpaid (months / sessions),
// future months or sessions to pay in advance. Money above what is selected becomes credit.
export default function GroupPaymentModal({ isOpen, onClose, studentId: fixedStudentId = null, onPaid }) {
  const { t, lang } = useLanguage();
  const { settings } = useSettings();
  const toast = useToast();
  const cur = settings?.currency || 'DA';

  const [students, setStudents] = useState([]);
  const [studentId, setStudentId] = useState(fixedStudentId || '');
  const [billing, setBilling] = useState(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState({}); // key -> item
  const [shownMonths, setShownMonths] = useState({}); // class_id -> number of future months shown
  const [form, setForm] = useState({ amount_received: 0, payment_method: 'CASH', payment_date: todayStr(), notes: '' });
  const [receivedTouched, setReceivedTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!isOpen) return;
    setStudentId(fixedStudentId || '');
    setBilling(null);
    setResult(null);
    setForm({ amount_received: 0, payment_method: 'CASH', payment_date: todayStr(), notes: '' });
    if (!fixedStudentId && students.length === 0) {
      api.get('/students', { params: { status: 'ACTIVE' } }).then((r) => r.success && setStudents(r.data)).catch(() => {});
    }
  }, [isOpen, fixedStudentId]);

  const load = async (sid) => {
    if (!sid) { setBilling(null); return; }
    try {
      setLoading(true);
      const res = await api.get(`/students/${sid}/billing`);
      if (res.success) {
        setBilling(res.data);
        // what is due today is selected by default
        const sel = {};
        res.data.groups.forEach((g) => g.charges.forEach((c) => {
          if (c.balance > TOL && !c.is_future) sel[keyOfCharge(c)] = { charge_id: c.id, amount: c.balance };
        }));
        setSelected(sel);
        setShownMonths(Object.fromEntries(res.data.groups.map((g) => [g.class_id, 1])));
        setReceivedTouched(false);
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { if (isOpen) load(studentId); }, [studentId, isOpen]);

  const selectedTotal = useMemo(() => Object.values(selected).reduce((a, it) => a + Number(it.amount || 0), 0), [selected]);
  const credit = Number(billing?.credit || 0);
  const toPay = Math.max(0, Math.round((selectedTotal - credit) * 100) / 100);

  useEffect(() => {
    if (!receivedTouched) setForm((f) => ({ ...f, amount_received: toPay }));
  }, [toPay, receivedTouched]);

  const toggle = (key, item) => setSelected((prev) => {
    const next = { ...prev };
    if (next[key]) delete next[key]; else next[key] = item;
    return next;
  });

  const received = Number(form.amount_received || 0);
  const diff = Math.round((received - toPay) * 100) / 100;

  const submit = async (e) => {
    e.preventDefault();
    if (!studentId) { toast.warning(t('groups.select_student')); return; }
    const items = Object.values(selected).map(({ amount, ...rest }) => rest);
    if (!items.length && received <= 0) { toast.warning(t('groups.nothing_selected')); return; }
    try {
      setSaving(true);
      const res = await api.post('/finance/group-payments', { student_id: studentId, items, ...form, amount_received: received });
      if (res.success) {
        toast.success(res.message);
        setResult(res.data);
        onPaid?.(res.data);
        load(studentId);
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const statusBadge = (g) => {
    if (g.enrollment_status === 'ACTIVE') return null;
    return (
      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-200 text-slate-600">
        {t(`groups.member_${g.enrollment_status === 'TRANSFERRED' ? 'transferred' : 'stopped'}`)}
      </span>
    );
  };

  const chargeLabel = (c) => (c.charge_type === 'MONTH' || c.charge_type === 'BLOCK'
    ? periodLabel(c.period_month, lang, t, c)
    : `${dayLabel(c.session_date || c.due_date, lang)}${c.start_hm ? ` · ${c.start_hm}` : ''} · ${hoursLabel(c.hours)} ${t('groups.hours_short')}`);

  const Row = ({ checked, disabled, onChange, label, badge, amount, paid, balance, muted }) => (
    <label className={`flex items-center gap-3 px-3 py-2 rounded-xl border ${muted ? 'bg-slate-50 border-slate-100 text-slate-400' : checked ? 'bg-emerald-50/70 border-emerald-200' : 'bg-white border-slate-200 hover:bg-slate-50'} ${disabled ? '' : 'cursor-pointer'}`}>
      <input type="checkbox" className="h-4 w-4 rounded border-slate-300 text-emerald-600" checked={!!checked} disabled={disabled} onChange={onChange} />
      <span className="flex-1 min-w-0 font-bold text-slate-700 truncate">{label}</span>
      {badge}
      {paid > 0 && balance > TOL && <span className="text-[10px] text-slate-500">{t('groups.paid')}: {formatCurrency(paid, cur)}</span>}
      <span className={`font-mono font-bold ${muted ? 'text-slate-400' : 'text-slate-800'}`}>{formatCurrency(balance ?? amount, cur)}</span>
    </label>
  );

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('groups.payment_title')} maxWidth="max-w-3xl" disableOutsideClick>
      <form onSubmit={submit} className="space-y-4 text-xs">
        {!fixedStudentId && (
          <div>
            <label className="block font-bold text-slate-700 mb-1">{t('groups.student')} *</label>
            <CustomSelect searchable value={studentId} onChange={(e) => setStudentId(e.target.value)}>
              <option value="">{t('groups.select_student')}</option>
              {students.map((s) => (
                <option key={s.id} value={s.id} data-search={`${s.first_name_ar} ${s.last_name_ar} ${s.first_name_en || ''} ${s.last_name_en || ''} ${s.matricule}`}>
                  {s.matricule} - {studentName(s, lang)}
                </option>
              ))}
            </CustomSelect>
          </div>
        )}

        {loading && <div className="py-10 text-center text-slate-400">{t('common.loading', '...')}</div>}

        {!loading && billing && (
          <>
            <div className="grid grid-cols-3 gap-2">
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-100">
                <div className="text-[10px] font-bold text-rose-600">{t('groups.due_now')}</div>
                <div className="font-mono font-black text-rose-700 text-sm">{formatCurrency(billing.due_total, cur)}</div>
              </div>
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-100">
                <div className="text-[10px] font-bold text-emerald-600">{t('groups.credit')}</div>
                <div className="font-mono font-black text-emerald-700 text-sm">{formatCurrency(credit, cur)}</div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] font-bold text-slate-500">{t('groups.old_debt')}</div>
                <div className="font-mono font-black text-slate-700 text-sm">{formatCurrency(billing.legacy_debt, cur)}</div>
              </div>
            </div>
            {billing.legacy_debt > 0 && (
              <p className="text-[11px] text-slate-500 flex items-center gap-1"><AlertCircle className="w-3.5 h-3.5" />{t('groups.old_debt_hint')}</p>
            )}

            {billing.groups.length === 0 && (
              <div className="py-8 text-center text-slate-400">{t('groups.no_groups_to_pay')}</div>
            )}

            <div className="space-y-3 max-h-[46vh] overflow-y-auto pe-1">
              {billing.groups.map((g) => {
                const open = g.charges.filter((c) => c.balance > TOL);
                const paidRecent = g.charges.filter((c) => c.balance <= TOL);
                // months or blocks not charged yet (to pay in advance)
                const months = g.upcoming.filter((u) => u.kind === 'MONTH' || u.kind === 'BLOCK');
                const sessions = g.upcoming.filter((u) => u.kind === 'SESSION');
                const nMonths = shownMonths[g.class_id] || 1;
                return (
                  <div key={g.class_id} className={`rounded-2xl border p-3 space-y-2 ${g.enrollment_status === 'ACTIVE' ? 'border-slate-200' : 'border-slate-200 bg-slate-50/60'}`}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-black text-slate-800 text-sm truncate flex items-center gap-2">
                          {g.name} {statusBadge(g)}
                        </div>
                        <div className="text-[11px] text-slate-500 flex items-center gap-2">
                          <span>{t(g.group_type === 'SESSION' ? 'groups.type_session' : 'groups.type_regular')}</span>
                          <span>•</span>
                          <span>{formatCurrency(g.unit_price, cur)} {t(PRICE_UNIT_KEY[g.pricing_type])}
                            {isBlockPricing(g.pricing_type) && g.block_size ? ` (${blockSizeLabel(g.pricing_type, g.block_size, t)})` : ''}</span>
                        </div>
                      </div>
                      {g.due_total > 0 && <span className="font-mono font-bold text-rose-600">{formatCurrency(g.due_total, cur)}</span>}
                    </div>

                    {open.map((c) => (
                      <Row key={c.id} checked={selected[keyOfCharge(c)]} onChange={() => toggle(keyOfCharge(c), { charge_id: c.id, amount: c.balance })}
                        label={chargeLabel(c)} paid={c.paid} balance={c.balance}
                        badge={c.is_future ? <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 text-[10px] font-bold">{t(c.block_not_open ? 'groups.not_billed_yet' : 'groups.future')}</span> : null} />
                    ))}

                    {months.slice(0, nMonths).map((u) => {
                      const k = keyOfUpcoming(g, u);
                      return (
                        <Row key={k} checked={selected[k]} onChange={() => toggle(k, { class_id: g.class_id, period_month: u.period_month, amount: u.net })}
                          label={periodLabel(u.period_month, lang, t)} balance={u.net}
                          badge={<span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 text-[10px] font-bold flex items-center gap-1"><CalendarDays className="w-3 h-3" />{t(u.kind === 'BLOCK' && u.is_open ? 'groups.current_block' : 'groups.not_billed_yet')}</span>} />
                      );
                    })}
                    {months.length > nMonths && (
                      <button type="button" onClick={() => setShownMonths((p) => ({ ...p, [g.class_id]: nMonths + 1 }))}
                        className="flex items-center gap-1 text-[11px] font-bold text-emerald-700 hover:underline px-1">
                        <Plus className="w-3.5 h-3.5" />{t(isBlockPricing(g.pricing_type) ? 'groups.more_blocks' : 'groups.more_months')}
                      </button>
                    )}

                    {sessions.map((u) => {
                      const k = keyOfUpcoming(g, u);
                      return (
                        <Row key={k} checked={selected[k]} onChange={() => toggle(k, { class_id: g.class_id, session_id: u.session_id, amount: u.net })}
                          label={`${dayLabel(u.session_date, lang)}${u.start_hm ? ` · ${u.start_hm}` : ''} · ${hoursLabel(u.hours)} ${t('groups.hours_short')}`}
                          balance={u.net}
                          badge={<span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 text-[10px] font-bold flex items-center gap-1"><Clock className="w-3 h-3" />{t('groups.upcoming_session')}</span>} />
                      );
                    })}

                    {paidRecent.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {paidRecent.map((c) => (
                          <span key={c.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-500 text-[10px] font-bold">
                            <CheckCircle2 className="w-3 h-3 text-emerald-500" />{chargeLabel(c)}
                          </span>
                        ))}
                      </div>
                    )}
                    {!open.length && !g.upcoming.length && !paidRecent.length && (
                      <div className="text-[11px] text-slate-400 px-1">{t('groups.nothing_to_pay_group')}</div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="font-bold text-slate-600">{t('groups.selected_total')}: <span className="font-mono text-slate-900">{formatCurrency(selectedTotal, cur)}</span></span>
                {credit > 0 && <span className="font-bold text-emerald-700">− {t('groups.credit')}: <span className="font-mono">{formatCurrency(Math.min(credit, selectedTotal), cur)}</span></span>}
                <span className="font-black text-slate-900">{t('groups.to_pay')}: <span className="font-mono">{formatCurrency(toPay, cur)}</span></span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-bold text-emerald-800 mb-1">{t('groups.amount_received')}</label>
                  <AmountInput value={form.amount_received} min="0"
                    onChange={(e) => { setReceivedTouched(true); setForm({ ...form, amount_received: e.target.value }); }}
                    className="w-full bg-emerald-50 border border-emerald-300 rounded-xl p-2.5 font-mono font-black text-emerald-900 text-sm" />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">{t('finance.modal_tuition_method')}</label>
                  <CustomSelect value={form.payment_method} onChange={(e) => setForm({ ...form, payment_method: e.target.value })}>
                    <option value="CASH">{t('finance.method_cash')}</option>
                    <option value="BANK_TRANSFER">{t('finance.method_transfer')}</option>
                    <option value="CHEQUE">{t('finance.method_cheque')}</option>
                    <option value="CARD">{t('finance.method_card')}</option>
                  </CustomSelect>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">{t('finance.modal_tuition_payment_date')}</label>
                  <DateInput required value={form.payment_date} onChange={(e) => setForm({ ...form, payment_date: e.target.value })}
                    className="w-full bg-white border border-slate-200 rounded-xl p-2.5" />
                </div>
              </div>
              <input type="text" value={form.notes} maxLength={255} placeholder={t('finance.modal_tuition_notes')}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                className="w-full bg-white border border-slate-200 rounded-xl p-2.5" />
              {diff < -TOL && <p className="text-amber-700 font-bold">{t('groups.partial_hint', { amount: formatCurrency(-diff, cur) })}</p>}
              {diff > TOL && <p className="text-emerald-700 font-bold">{t('groups.extra_hint', { amount: formatCurrency(diff, cur) })}</p>}
            </div>

            {result && (
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold flex flex-wrap gap-3">
                <span>{t('groups.receipt_done', { number: result.receipt_number })}</span>
                {result.credit > 0 && <span>{t('groups.credit')}: {formatCurrency(result.credit, cur)}</span>}
              </div>
            )}
          </>
        )}

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
          <button type="button" onClick={onClose} className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold">
            {result ? t('common.close', 'Close') : t('common.cancel')}
          </button>
          <button type="submit" disabled={saving || !billing}
            className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold shadow-md shadow-emerald-600/30 flex items-center gap-2 disabled:opacity-50">
            <Wallet className="w-4 h-4" />{saving ? t('common.saving', '...') : t('groups.pay_btn')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
