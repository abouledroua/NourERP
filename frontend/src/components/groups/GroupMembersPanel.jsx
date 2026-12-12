import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Users, UserPlus, ChevronLeft, ChevronRight, Wallet, ArrowRightLeft, UserMinus, UserCheck, Printer, CheckCircle, AlertCircle, Save
} from 'lucide-react';
import api from '../../utils/api';
import { useLanguage } from '../../context/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import { useSettings } from '../../context/SettingsContext';
import { useToast } from '../../context/UIFeedbackContext';
import { formatCurrency, formatDate } from '../../utils/formatters';
import Modal from '../Modal';
import CustomSelect from '../CustomSelect';
import DateInput from '../DateInput';
import AmountInput from '../AmountInput';
import MemberLeaveModal from './MemberLeaveModal';
import GroupPaymentModal from './GroupPaymentModal';
import { periodLabel, shortDate, studentName, todayStr, hoursLabel, PRICE_UNIT_KEY, isBlockPricing, blockSizeLabel } from './groupUtils';

const EVENT_STYLE = {
  JOINED: 'bg-sky-50 text-sky-700 border-sky-200',
  REJOINED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  TRANSFERRED_IN: 'bg-violet-50 text-violet-700 border-violet-200',
  STOPPED: 'bg-rose-50 text-rose-700 border-rose-200',
  TRANSFERRED: 'bg-orange-50 text-orange-700 border-orange-200',
};

// The group's student list for one month. Every month has its own list (created automatically
// when the month starts); students who stopped or were transferred stay listed, greyed, with
// the date and the reason.
export default function GroupMembersPanel({ classInfo, onChanged }) {
  const { t, lang } = useLanguage();
  const { can } = useAuth();
  const { settings } = useSettings();
  const toast = useToast();
  const cur = settings?.currency || 'DA';

  const [months, setMonths] = useState([]);
  const [currentMonth, setCurrentMonth] = useState('');
  const [month, setMonth] = useState('');
  const [period, setPeriod] = useState(null); // the shown block: dates and hours / sessions done
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('ALL');

  const [leave, setLeave] = useState(null); // { mode, student }
  const [payFor, setPayFor] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const [allStudents, setAllStudents] = useState([]);
  const [addForm, setAddForm] = useState({ student_id: '', date: todayStr(), payment_amount: 0, reduction: 0, note: '' });
  const [adding, setAdding] = useState(false);

  const loadMonths = async () => {
    const res = await api.get(`/classes/${classInfo.id}/months`);
    if (res.success) {
      setMonths(res.data);
      setCurrentMonth(res.current_month);
      return res;
    }
    return null;
  };

  const loadMembers = async (m) => {
    try {
      setLoading(true);
      const res = await api.get(`/classes/${classInfo.id}/members`, { params: { month: m } });
      if (res.success) {
        setRows(res.data);
        setPeriod(res.period || null);
        if (!m) setMonth(res.month);
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  const refresh = async () => {
    await loadMonths();
    await loadMembers(month);
    onChanged?.();
  };

  useEffect(() => {
    if (!classInfo?.id) return;
    (async () => {
      const res = await loadMonths();
      // the current month by default (or the group's last list if it is stopped)
      const m = res?.data?.find((x) => x.month === res.current_month)?.month || res?.data?.[0]?.month || '';
      setMonth(m);
      await loadMembers(m);
    })().catch((err) => toast.error(err.message));
  }, [classInfo?.id]);

  const monthIndex = months.findIndex((m) => m.month === month); // months are newest first
  const goMonth = (m) => { setMonth(m); loadMembers(m); };

  const counts = useMemo(() => ({
    active: rows.filter((r) => r.member_status === 'ACTIVE').length,
    left: rows.filter((r) => r.member_status !== 'ACTIVE').length,
  }), [rows]);
  const shown = rows.filter((r) => (filter === 'ALL' ? true : filter === 'ACTIVE' ? r.member_status === 'ACTIVE' : r.member_status !== 'ACTIVE'));

  const isCurrent = month === currentMonth;
  const running = !['ARCHIVED'].includes(classInfo.status);
  const blockBased = classInfo.group_type !== 'SESSION' && isBlockPricing(classInfo.pricing_type);
  // one charge per student for the shown period (a month or a block)
  const monthBased = classInfo.group_type !== 'SESSION' && (classInfo.pricing_type === 'MONTH_BASED' || blockBased);

  const openAdd = () => {
    if (allStudents.length === 0) {
      api.get('/students', { params: { status: 'ACTIVE' } }).then((r) => r.success && setAllStudents(r.data)).catch(() => {});
    }
    setAddForm({ student_id: '', date: todayStr(), payment_amount: Number(classInfo.pricing_value || 0), reduction: 0, note: '' });
    setAddOpen(true);
  };

  const submitAdd = async (e) => {
    e.preventDefault();
    if (!addForm.student_id) { toast.warning(t('groups.select_student')); return; }
    if (Number(addForm.reduction || 0) > Number(addForm.payment_amount || 0)) { toast.warning(t('finance.reduction_exceeds_payment')); return; }
    try {
      setAdding(true);
      const res = await api.post(`/classes/${classInfo.id}/members`, addForm);
      if (res.success) {
        toast.success(t(res.event === 'REJOINED' ? 'groups.rejoined_toast' : 'groups.added_toast'));
        setAddOpen(false);
        refresh();
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setAdding(false);
    }
  };

  const rejoin = async (r) => {
    try {
      const res = await api.post(`/classes/${classInfo.id}/members`, { student_id: r.id, date: todayStr() });
      if (res.success) { toast.success(t('groups.rejoined_toast')); refresh(); }
    } catch (err) {
      toast.error(err.message);
    }
  };

  const groupLink = (id, name) => (id ? <Link to={`/classes/${id}`} className="underline hover:text-emerald-700">{name || `#${id}`}</Link> : null);

  const reasonText = (reason, note) => [reason ? t(`groups.reason_${reason}`) : '', note || ''].filter(Boolean).join(' — ');

  const previousTitle = (r) => (r.previous_events || [])
    .map((e) => `${formatDate(e.event_date)} ${t(`groups.event_${e.event_type}`)}${e.reason ? ` (${t(`groups.reason_${e.reason}`)})` : ''}`)
    .join('\n');

  const StatusCell = ({ r }) => {
    const badges = [];
    // how the student arrived this month
    if (r.join_type === 'JOINED') badges.push(<span key="j" className={`badge-ev ${EVENT_STYLE.JOINED}`}>{t('groups.joined_on', { date: shortDate(r.joined_date) })}</span>);
    if (r.join_type === 'REJOINED') {
      badges.push(<span key="rj" title={previousTitle(r)} className={`badge-ev ${EVENT_STYLE.REJOINED}`}>{t('groups.rejoined_on', { date: shortDate(r.joined_date) })}</span>);
    }
    if (r.join_type === 'TRANSFERRED_IN') {
      badges.push(<span key="ti" className={`badge-ev ${EVENT_STYLE.TRANSFERRED_IN}`}>{t('groups.transferred_from')} {groupLink(r.from_class_id, r.from_class_name)} · {shortDate(r.joined_date)}</span>);
    }
    // how the student left (kept when they came back in the same month)
    if (r.left_date) {
      const transferred = r.member_status === 'TRANSFERRED' || (r.member_status === 'ACTIVE' && r.to_class_id);
      badges.push(
        <span key="l" className={`badge-ev ${transferred ? EVENT_STYLE.TRANSFERRED : EVENT_STYLE.STOPPED}`}>
          {transferred ? <>{t('groups.transferred_to')} {groupLink(r.to_class_id, r.to_class_name)}</> : t('groups.stopped')}
          {' · '}{shortDate(r.left_date)}
        </span>
      );
    }
    if (!badges.length) badges.push(<span key="a" className="badge-ev bg-slate-50 text-slate-600 border-slate-200">{t('groups.active')}</span>);
    return (
      <div className="flex flex-col gap-1 items-start">
        <div className="flex flex-wrap gap-1">{badges}</div>
        {r.left_date && (r.leave_reason || r.leave_note) && (
          <span className="text-[11px] text-slate-500 max-w-[260px]">{t('groups.reason')}: {reasonText(r.leave_reason, r.leave_note)}</span>
        )}
      </div>
    );
  };

  const PaymentCell = ({ r }) => {
    const debt = Number(r.group_debt || 0);
    if (monthBased) {
      if (r.month_balance === null || r.month_balance === undefined) {
        return <span className="text-[11px] text-slate-400">{t('groups.month_not_billed')}</span>;
      }
      return Number(r.month_balance) > 0.005 ? (
        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded">
          <AlertCircle className="w-3 h-3" />{t('groups.month_unpaid')} {formatCurrency(r.month_balance, cur)}
        </span>
      ) : (
        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
          <CheckCircle className="w-3 h-3" />{t('groups.month_paid')}
        </span>
      );
    }
    return (
      <div className="flex flex-col text-[11px]">
        <span className="text-slate-600">
          {t('groups.sessions_count', { n: Number(r.month_sessions || 0) })} · {hoursLabel(r.month_hours)} {t('groups.hours_short')}
        </span>
        {debt > 0.005 && <span className="font-mono font-bold text-rose-600">{formatCurrency(debt, cur)}</span>}
      </div>
    );
  };

  return (
    <div className="lg:absolute lg:inset-0 bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
      <style>{`.badge-ev{display:inline-flex;align-items:center;gap:.25rem;font-size:10px;font-weight:700;padding:.125rem .5rem;border-radius:.375rem;border-width:1px}`}</style>
      <div className="p-4 border-b border-slate-100 bg-slate-50/50 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-black text-slate-800 flex items-center gap-2">
            <Users className="w-5 h-5 text-emerald-600" />
            {blockBased ? t('groups.students_of_block') : t('groups.students_of_month')}
          </h3>

          <div className="flex items-center gap-1">
            <button type="button" disabled={monthIndex >= months.length - 1} onClick={() => goMonth(months[monthIndex + 1].month)}
              className="p-1.5 rounded-lg hover:bg-slate-200 disabled:opacity-30" title={blockBased ? t('groups.previous_block') : t('groups.previous_month')}>
              {lang === 'ar' ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
            </button>
            <div className={blockBased ? 'min-w-[230px]' : 'min-w-[170px]'}>
              <CustomSelect value={month} onChange={(e) => goMonth(e.target.value)}>
                {months.map((m) => (
                  <option key={m.month} value={m.month}>
                    {periodLabel(m.month, lang, t, m)}{m.month === currentMonth ? ` • ${t('groups.current')}` : ''}
                  </option>
                ))}
              </CustomSelect>
            </div>
            <button type="button" disabled={monthIndex <= 0} onClick={() => goMonth(months[monthIndex - 1].month)}
              className="p-1.5 rounded-lg hover:bg-slate-200 disabled:opacity-30" title={blockBased ? t('groups.next_block') : t('groups.next_month')}>
              {lang === 'ar' ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
            </button>
          </div>

          {can('students.assign_class') && running && (
            <button type="button" onClick={openAdd}
              className="flex items-center gap-1.5 bg-emerald-50 text-emerald-700 px-3 py-1.5 rounded-lg text-sm font-bold hover:bg-emerald-100">
              <UserPlus className="w-4 h-4" />{t('classes.assign_student_btn', 'إضافة تلميذ')}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-bold text-slate-600">
            <span className="text-emerald-700">{t('groups.active_count', { n: counts.active })}</span>
            {counts.left > 0 && <span className="text-slate-500"> · {t('groups.left_count', { n: counts.left })}</span>}
            {!isCurrent && month && <span className="ms-2 px-2 py-0.5 rounded bg-slate-200 text-slate-600">{blockBased ? t('groups.closed_block') : t('groups.closed_month')}</span>}
            {blockBased && period?.block_size && (
              <span className="ms-2 px-2 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-100">
                {t('groups.block_progress', {
                  done: classInfo.pricing_type === 'BLOCK_SESSIONS' ? hoursLabel(period.block_done) : `${hoursLabel(period.block_done)} ${t('groups.hours_short')}`,
                  size: blockSizeLabel(classInfo.pricing_type, period.block_size, t),
                })}
              </span>
            )}
          </span>
          <div className="flex gap-1 bg-slate-100 rounded-lg p-0.5">
            {['ALL', 'ACTIVE', 'LEFT'].map((f) => (
              <button key={f} type="button" onClick={() => setFilter(f)}
                className={`px-2.5 py-1 rounded-md font-bold ${filter === f ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>
                {t(`groups.filter_${f}`)}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-auto min-h-0">
        {loading ? (
          <div className="flex items-center justify-center h-40"><div className="w-7 h-7 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin" /></div>
        ) : shown.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full py-12 text-slate-400 space-y-3">
            <Users className="w-12 h-12 text-slate-200" />
            <p>{t('classes.roster_empty')}</p>
          </div>
        ) : (
          <table className="w-full text-sm rtl:text-right ltr:text-left">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase font-bold sticky top-0 z-10 shadow-sm">
              <tr>
                <th className="px-4 py-3">{t('students.col_matricule')}</th>
                <th className="px-4 py-3 min-w-[200px]">{t('students.col_name')}</th>
                <th className="px-4 py-3">{t('students.parent_phone')}</th>
                <th className="px-4 py-3 min-w-[200px]">{t('groups.status')}</th>
                <th className="px-4 py-3">{blockBased ? t('groups.block_payment') : monthBased ? t('groups.month_payment') : t('groups.attendance_and_debt')}</th>
                <th className="px-4 py-3 w-36" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shown.map((r) => {
                const left = r.member_status !== 'ACTIVE';
                const name = studentName(r, lang);
                return (
                  <tr key={r.id} className={`transition-colors group ${left ? 'bg-slate-50/70 text-slate-400' : 'hover:bg-slate-50'}`}>
                    <td className="px-4 py-3 font-mono font-bold">
                      <Link to={`/students/${r.id}`} className={`hover:underline ${left ? 'text-slate-400' : 'text-slate-600 hover:text-emerald-600'}`}>{r.matricule}</Link>
                    </td>
                    <td className="px-4 py-3">
                      <Link to={`/students/${r.id}`} className="flex items-center gap-2.5">
                        <div className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 text-xs font-bold ${left ? 'bg-slate-200 text-slate-400 grayscale' : r.gender === 'MALE' ? 'bg-blue-100 text-blue-700' : 'bg-pink-100 text-pink-700'}`}>
                          {(r.first_name_ar || '?').charAt(0)}
                        </div>
                        <span className={`font-bold ${left ? 'line-through decoration-slate-300' : 'text-slate-900 hover:text-emerald-700'}`}>{name}</span>
                      </Link>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">{r.parent_phone || '-'}</td>
                    <td className="px-4 py-3"><StatusCell r={r} /></td>
                    <td className="px-4 py-3"><PaymentCell r={r} /></td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                        {can('finance.collect_payment') && (
                          <button type="button" onClick={() => setPayFor(r)} title={t('groups.pay_btn')} className="p-1.5 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg"><Wallet className="w-4 h-4" /></button>
                        )}
                        {!left && isCurrent && can('students.assign_class') && (
                          <button type="button" onClick={() => setLeave({ mode: 'transfer', student: { id: r.id, name } })} title={t('groups.transfer_title')} className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg"><ArrowRightLeft className="w-4 h-4" /></button>
                        )}
                        {!left && isCurrent && can('students.remove_class') && (
                          <button type="button" onClick={() => setLeave({ mode: 'stop', student: { id: r.id, name } })} title={t('groups.stop_title')} className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg"><UserMinus className="w-4 h-4" /></button>
                        )}
                        {left && isCurrent && running && r.student_status === 'ACTIVE' && can('students.assign_class') && (
                          <button type="button" onClick={() => rejoin(r)} title={t('groups.rejoin')} className="p-1.5 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg"><UserCheck className="w-4 h-4" /></button>
                        )}
                        <Link to={`/students/${r.id}?print=true`} title={t('students.print_dossier')} className="p-1.5 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg"><Printer className="w-4 h-4" /></Link>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <MemberLeaveModal isOpen={!!leave} onClose={() => setLeave(null)} mode={leave?.mode} classId={classInfo.id} className={classInfo.name}
        student={leave?.student} onDone={refresh} />
      <GroupPaymentModal isOpen={!!payFor} onClose={() => setPayFor(null)} studentId={payFor?.id} onPaid={() => loadMembers(month)} />

      <Modal isOpen={addOpen} onClose={() => setAddOpen(false)} title={t('classes.assign_student_title', 'إضافة تلميذ للفوج')}>
        <form onSubmit={submitAdd} className="space-y-4 text-xs pb-24">
          <div>
            <label className="block font-bold text-slate-700 mb-1">{t('classes.select_student', 'اختر التلميذ')} *</label>
            <CustomSelect searchable value={addForm.student_id} onChange={(e) => setAddForm({ ...addForm, student_id: e.target.value })}>
              <option value="">{t('classes.select_student_placeholder', '...')}</option>
              {allStudents.map((s) => {
                const already = rows.some((r) => r.id === s.id && r.member_status === 'ACTIVE') && isCurrent;
                return (
                  <option key={s.id} value={s.id} disabled={already} data-search={`${s.first_name_ar} ${s.last_name_ar} ${s.first_name_en || ''} ${s.last_name_en || ''} ${s.matricule}`}>
                    {s.matricule} - {studentName(s, lang)}{already ? ` ${t('students.class_already_enrolled', '')}` : ''}
                  </option>
                );
              })}
            </CustomSelect>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('groups.join_date')}</label>
              <DateInput value={addForm.date} onChange={(e) => setAddForm({ ...addForm, date: e.target.value })} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('groups.price')} ({t(PRICE_UNIT_KEY[classInfo.pricing_type])})</label>
              <AmountInput min="0" value={addForm.payment_amount} onChange={(e) => setAddForm({ ...addForm, payment_amount: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 font-mono" />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('groups.first_reduction')}</label>
              <AmountInput min="0" value={addForm.reduction} onChange={(e) => setAddForm({ ...addForm, reduction: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 font-mono" />
            </div>
          </div>
          <p className="flex items-start gap-1.5 p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 font-bold">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {t(blockBased ? 'groups.first_reduction_hint_block' : 'groups.first_reduction_hint')}
          </p>
          <div className="flex justify-between items-center p-3 rounded-xl bg-slate-50 border border-slate-200">
            <span className="font-bold text-slate-700">{t(blockBased ? 'groups.first_block_price' : 'groups.first_period_price')}</span>
            <span className="font-mono font-bold text-emerald-700">
              {formatCurrency(Math.max(0, Number(addForm.payment_amount || 0) - Number(addForm.reduction || 0)), cur)} {t(PRICE_UNIT_KEY[classInfo.pricing_type])}
            </span>
          </div>
          <div>
            <label className="block font-bold text-slate-700 mb-1">{t('students.enrollment_remarks', 'ملاحظات')}</label>
            <textarea rows="2" value={addForm.note} onChange={(e) => setAddForm({ ...addForm, note: e.target.value })}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:ring-2 focus:ring-emerald-500 focus:outline-none" />
          </div>
          <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
            <button type="button" onClick={() => setAddOpen(false)} className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl">{t('common.cancel')}</button>
            <button type="submit" disabled={!addForm.student_id || adding} className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl flex items-center gap-2 disabled:opacity-50">
              <Save className="w-4 h-4" />{adding ? t('common.saving', '...') : t('common.save')}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

