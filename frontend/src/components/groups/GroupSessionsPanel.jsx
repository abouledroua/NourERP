import React, { useEffect, useMemo, useState } from 'react';
import { CalendarPlus, CalendarDays, Plus, X, Save, Ban, Trash2, Edit, AlertTriangle } from 'lucide-react';
import api from '../../utils/api';
import { useLanguage } from '../../context/LanguageContext';
import { useToast, useConfirm } from '../../context/UIFeedbackContext';
import Modal from '../Modal';
import CustomSelect from '../CustomSelect';
import DateInput from '../DateInput';
import TimeInput from '../TimeInput';
import { todayStr, addDays, dayLabel, hoursLabel } from './groupUtils';

const STATUS_STYLE = {
  PLANNED: 'bg-sky-50 text-sky-700 border-sky-200',
  DONE: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  CANCELLED: 'bg-slate-100 text-slate-500 border-slate-200 line-through',
};

const newRow = (cls, base = null) => ({
  date: base ? addDays(base.date, 7) : todayStr(),
  hours: base ? base.hours : 2,
  start_time: base ? base.start_time : '',
  teacher_id: base ? base.teacher_id : (cls?.homeroom_teacher_id || ''),
  room: base ? base.room : (cls?.classroom || ''),
});

// A real calendar date in YYYY-MM-DD form
const isValidDate = (d) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || ''));
  if (!m) return false;
  const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return dt.getUTCFullYear() === +m[1] && dt.getUTCMonth() === +m[2] - 1 && dt.getUTCDate() === +m[3];
};
// Which required fields of a session row are missing or wrong: date, hours, teacher, room
const rowProblems = (r) => {
  const h = Number(r.hours);
  return {
    date: !isValidDate(r.date),
    hours: !(h > 0 && h <= 12),
    teacher: !r.teacher_id,
    room: !String(r.room || '').trim(),
  };
};
const BAD = 'ring-2 ring-rose-400 border-rose-300';

// Dated sessions of a group. Per-session groups schedule them here (one or many at once, each
// with its date and number of hours); regular groups billed by session/hour get theirs from the
// weekly timetable and only show them.
export default function GroupSessionsPanel({ classInfo, teachers = [], rooms = [], canEdit, onChanged }) {
  const { t, lang } = useLanguage();
  const toast = useToast();
  const confirm = useConfirm();
  const [sessions, setSessions] = useState([]);
  const [showPast, setShowPast] = useState(false);
  const [modal, setModal] = useState(null); // { mode: 'create' | 'edit', rows, id }
  const [conflicts, setConflicts] = useState(null);
  const [saving, setSaving] = useState(false);

  const isSessionGroup = classInfo?.group_type === 'SESSION';
  const canSchedule = canEdit && isSessionGroup && !['STOPPED', 'ARCHIVED'].includes(classInfo?.status);

  const load = async () => {
    try {
      const res = await api.get(`/classes/${classInfo.id}/sessions`);
      if (res.success) setSessions(res.data);
    } catch (err) {
      console.error(err);
    }
  };
  useEffect(() => { if (classInfo?.id) load(); }, [classInfo?.id]);

  const today = todayStr();
  const upcoming = useMemo(() => sessions.filter((s) => String(s.session_date).slice(0, 10) >= today).sort((a, b) => String(a.session_date).localeCompare(String(b.session_date)) || String(a.start_hm || '').localeCompare(String(b.start_hm || ''))), [sessions, today]);
  const past = useMemo(() => sessions.filter((s) => String(s.session_date).slice(0, 10) < today), [sessions, today]);
  const totalHoursDone = past.filter((s) => s.status !== 'CANCELLED').reduce((a, s) => a + Number(s.hours || 0), 0);

  const openCreate = () => { setConflicts(null); setModal({ mode: 'create', rows: [newRow(classInfo)] }); };
  const openEdit = (s) => {
    setConflicts(null);
    setModal({ mode: 'edit', id: s.id, rows: [{ date: String(s.session_date).slice(0, 10), hours: Number(s.hours), start_time: s.start_hm || '', teacher_id: s.teacher_id || '', room: s.room || '' }] });
  };
  const allValid = !!modal && modal.rows.every((r) => !Object.values(rowProblems(r)).some(Boolean));
  const setRow = (i, patch) => setModal((m) => ({ ...m, rows: m.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) }));

  const save = async (force = false) => {
    const rows = modal.rows;
    for (const r of rows) {
      const p = rowProblems(r);
      if (p.date) { toast.warning(t('groups.session_date_required')); return; }
      if (p.hours) { toast.warning(t('groups.session_hours_required')); return; }
      if (p.teacher) { toast.warning(t('groups.session_teacher_required')); return; }
      if (p.room) { toast.warning(t('groups.session_room_required')); return; }
    }
    const payload = rows.map((r) => ({ ...r, hours: Number(r.hours), start_time: r.start_time || null, teacher_id: r.teacher_id, room: r.room }));
    try {
      setSaving(true);
      const res = modal.mode === 'create'
        ? await api.post(`/classes/${classInfo.id}/sessions`, { sessions: payload, force })
        : await api.put(`/classes/${classInfo.id}/sessions/${modal.id}`, { ...payload[0], force });
      if (res.code === 'CONFLICTS') { setConflicts(res.conflicts); return; }
      if (res.success) {
        toast.success(res.message);
        setModal(null);
        load();
        onChanged?.();
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const cancelSession = async (s) => {
    const ok = await confirm({ title: t('groups.cancel_session_title'), message: t('groups.cancel_session_msg'), confirmText: t('groups.cancel_session_btn'), cancelText: t('dialog.cancel_btn'), type: 'warning' });
    if (!ok) return;
    try {
      const res = await api.put(`/classes/${classInfo.id}/sessions/${s.id}`, { status: 'CANCELLED' });
      if (res.success) { toast.success(res.message); load(); onChanged?.(); }
    } catch (err) { toast.error(err.message); }
  };

  const deleteSession = async (s) => {
    const ok = await confirm({ title: t('groups.delete_session_title'), message: t('groups.delete_session_msg'), confirmText: t('common.delete', 'Delete'), cancelText: t('dialog.cancel_btn'), type: 'danger' });
    if (!ok) return;
    try {
      const res = await api.delete(`/classes/${classInfo.id}/sessions/${s.id}`);
      if (res.success) { toast.success(res.message); load(); onChanged?.(); }
    } catch (err) { toast.error(err.message); }
  };

  const teacherName = (id) => {
    const tea = teachers.find((x) => String(x.id) === String(id));
    return tea ? `${tea.first_name} ${tea.last_name}` : '';
  };

  const SessionItem = ({ s }) => (
    <div className="flex items-center justify-between gap-2 text-xs p-2.5 bg-slate-50 rounded-xl border border-slate-100 group/s">
      <div className="min-w-0">
        <div className={`font-bold text-slate-700 ${s.status === 'CANCELLED' ? 'line-through text-slate-400' : ''}`}>
          {dayLabel(s.session_date, lang)}{s.start_hm ? ` · ${s.start_hm}` : ''}
        </div>
        <div className="text-[11px] text-slate-500 truncate">
          {hoursLabel(s.hours)} {t('groups.hours_short')}
          {s.room ? ` · ${s.room}` : ''}
          {s.teacher_name ? ` · ${s.teacher_name}` : ''}
          {Number(s.charged_students) > 0 ? ` · ${t('groups.billed_students', { n: Number(s.charged_students) })}` : ''}
        </div>
      </div>
      <div className="flex items-center gap-1 flex-shrink-0">
        <span className={`px-1.5 py-0.5 rounded-md border text-[10px] font-bold ${STATUS_STYLE[s.status] || ''}`}>{t(`groups.session_${s.status}`)}</span>
        {canEdit && s.status !== 'CANCELLED' && s.source === 'MANUAL' && (
          <button type="button" onClick={() => openEdit(s)} title={t('common.edit')} className="p-1 text-slate-400 hover:text-emerald-600"><Edit className="w-3.5 h-3.5" /></button>
        )}
        {canEdit && s.status !== 'CANCELLED' && (
          <button type="button" onClick={() => cancelSession(s)} title={t('groups.cancel_session_btn')} className="p-1 text-slate-400 hover:text-amber-600"><Ban className="w-3.5 h-3.5" /></button>
        )}
        {canEdit && s.source === 'MANUAL' && Number(s.paid_lines) === 0 && (
          <button type="button" onClick={() => deleteSession(s)} title={t('common.delete', 'Delete')} className="p-1 text-slate-400 hover:text-rose-600"><Trash2 className="w-3.5 h-3.5" /></button>
        )}
      </div>
    </div>
  );

  return (
    <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm">
      <div className="flex items-center justify-between mb-4 gap-2">
        <h3 className="font-black text-slate-800 flex items-center gap-2">
          <CalendarDays className="w-4 h-4 text-emerald-600" />
          {t('groups.sessions_title')}
        </h3>
        {canSchedule && (
          <button type="button" onClick={openCreate}
            className="flex items-center gap-1.5 bg-emerald-50 text-emerald-700 px-2.5 py-1.5 rounded-lg text-xs font-bold hover:bg-emerald-100">
            <CalendarPlus className="w-4 h-4" />{t('groups.schedule_sessions')}
          </button>
        )}
      </div>
      {!isSessionGroup && <p className="text-[11px] text-slate-500 mb-3">{t('groups.sessions_from_timetable')}</p>}

      <div className="text-[11px] text-slate-500 mb-2 font-bold">
        {t('groups.upcoming_sessions')} ({upcoming.length})
      </div>
      <div className="space-y-2">
        {upcoming.map((s) => <SessionItem key={s.id} s={s} />)}
        {!upcoming.length && <div className="text-center text-xs text-slate-400 py-3 italic">{t('groups.no_upcoming_sessions')}</div>}
      </div>

      {past.length > 0 && (
        <div className="mt-4">
          <button type="button" onClick={() => setShowPast((v) => !v)} className="text-[11px] font-bold text-slate-500 hover:text-emerald-700">
            {showPast ? '▾' : '▸'} {t('groups.past_sessions')} ({past.length} · {hoursLabel(totalHoursDone)} {t('groups.hours_short')})
          </button>
          {showPast && <div className="space-y-2 mt-2 max-h-80 overflow-y-auto">{past.map((s) => <SessionItem key={s.id} s={s} />)}</div>}
        </div>
      )}

      <Modal isOpen={!!modal} onClose={() => setModal(null)} disableOutsideClick maxWidth="max-w-4xl"
        title={modal?.mode === 'edit' ? t('groups.edit_session') : t('groups.schedule_sessions')}>
        {modal && (
          <div className="space-y-3 text-xs pb-24">
            <div className="hidden sm:grid grid-cols-[1.3fr_0.6fr_0.8fr_1.3fr_1fr_auto] gap-2 px-1 text-[10px] font-bold text-slate-500 uppercase">
              <span>{t('groups.session_date')} *</span><span>{t('groups.session_hours')} *</span><span>{t('groups.start_time_optional')}</span>
              <span>{t('classes.homeroom_teacher')} *</span><span>{t('classes.room_name', 'Room')} *</span><span />
            </div>
            {modal.rows.map((r, i) => { const bad = rowProblems(r); return (
              <div key={i} className={`grid grid-cols-1 sm:grid-cols-[1.3fr_0.6fr_0.8fr_1.3fr_1fr_auto] gap-2 items-center p-2 rounded-xl border ${conflicts?.some((c) => c.index === i) ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-white'}`}>
                <DateInput value={r.date} onChange={(e) => setRow(i, { date: e.target.value })} className={`w-full bg-slate-50 border border-slate-200 rounded-lg p-2 ${bad.date ? BAD : ''}`} />
                <input type="number" min="0.25" max="12" step="0.25" value={r.hours} onChange={(e) => setRow(i, { hours: e.target.value })}
                  className={`w-full bg-slate-50 border border-slate-200 rounded-lg p-2 font-mono ${bad.hours ? BAD : ''}`} />
                <TimeInput value={r.start_time} onChange={(e) => setRow(i, { start_time: e.target.value })} className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2" />
                <CustomSelect value={r.teacher_id} onChange={(e) => setRow(i, { teacher_id: e.target.value })}
                  className={`w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:outline-none font-semibold ${bad.teacher ? BAD : ''}`}>
                  <option value="">{t('groups.session_pick_teacher')}</option>
                  {teachers.map((tea) => <option key={tea.id} value={tea.id}>{tea.first_name} {tea.last_name}</option>)}
                </CustomSelect>
                <CustomSelect value={r.room} onChange={(e) => setRow(i, { room: e.target.value })}
                  className={`w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:outline-none font-semibold ${bad.room ? BAD : ''}`}>
                  <option value="">{t('classes.room_placeholder', 'Room...')}</option>
                  {rooms.map((rm) => <option key={rm.id} value={rm.name}>{rm.name}</option>)}
                </CustomSelect>
                {modal.mode === 'create' && modal.rows.length > 1 ? (
                  <button type="button" onClick={() => setModal((m) => ({ ...m, rows: m.rows.filter((_, j) => j !== i) }))} className="p-1.5 text-slate-400 hover:text-rose-600"><X className="w-4 h-4" /></button>
                ) : <span />}
              </div>
            ); })}
            {modal.mode === 'create' && (
              <button type="button" onClick={() => setModal((m) => ({ ...m, rows: [...m.rows, newRow(classInfo, m.rows[m.rows.length - 1])] }))}
                className="flex items-center gap-1 text-emerald-700 font-bold hover:underline">
                <Plus className="w-4 h-4" />{t('groups.add_row')}
              </button>
            )}
            <p className="text-[11px] text-slate-500">{t('groups.start_time_hint')}</p>

            {conflicts && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 space-y-1">
                <div className="font-bold flex items-center gap-1"><AlertTriangle className="w-4 h-4" />{t('groups.conflicts_title')}</div>
                {conflicts.map((c, k) => (
                  <div key={k}>
                    {dayLabel(c.date, lang)}: {c.conflicts.map((x) => (x.type === 'SELF'
                      ? t('groups.conflict_self')
                      : t(x.type === 'ROOM' ? 'groups.conflict_room' : 'groups.conflict_teacher', { group: x.class_name || '', start: x.start || '', end: x.end || '', room: x.room || '' }))).join(' · ')}
                  </div>
                ))}
              </div>
            )}

            {!allValid && (
              <p className="text-[11px] font-bold text-rose-600">{t('groups.session_fill_required')}</p>
            )}
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button type="button" onClick={() => setModal(null)} className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold">{t('common.cancel')}</button>
              {conflicts && (
                <button type="button" disabled={saving || !allValid} onClick={() => save(true)} className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-bold disabled:opacity-50">
                  {t('groups.save_anyway')}
                </button>
              )}
              <button type="button" disabled={saving || !allValid} onClick={() => save(false)}
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold flex items-center gap-2 disabled:opacity-50">
                <Save className="w-4 h-4" />{saving ? t('common.saving', '...') : t('common.save')}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
