import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { History, UserCheck } from 'lucide-react';
import api from '../../utils/api';
import { useLanguage } from '../../context/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/UIFeedbackContext';
import { formatDate } from '../../utils/formatters';
import { todayStr } from './groupUtils';

const DOT = {
  JOINED: 'bg-sky-500', REJOINED: 'bg-emerald-500', TRANSFERRED_IN: 'bg-violet-500',
  STOPPED: 'bg-rose-500', TRANSFERRED_OUT: 'bg-orange-500',
};

// The student's whole path through groups: joined, stopped, transferred, rejoined (never erased).
export default function StudentGroupHistory({ studentId, refreshKey = 0, onChanged }) {
  const { t } = useLanguage();
  const { can } = useAuth();
  const toast = useToast();
  const [events, setEvents] = useState([]);

  const load = () => api.get(`/students/${studentId}/group-history`).then((r) => r.success && setEvents(r.data)).catch(() => {});
  useEffect(() => { if (studentId) load(); }, [studentId, refreshKey]);

  const byGroup = useMemo(() => {
    const m = new Map();
    events.forEach((e) => {
      if (!m.has(e.class_id)) m.set(e.class_id, { class_id: e.class_id, class_name: e.class_name, events: [] });
      m.get(e.class_id).events.push(e);
    });
    return [...m.values()];
  }, [events]);

  const rejoin = async (g) => {
    try {
      const res = await api.post(`/classes/${g.class_id}/members`, { student_id: studentId, date: todayStr() });
      if (res.success) { toast.success(t('groups.rejoined_toast')); load(); onChanged?.(); }
    } catch (err) {
      toast.error(err.message);
    }
  };

  if (!byGroup.length) return null;
  return (
    <div className="bg-white rounded-3xl border border-slate-200/80 p-5 shadow-xs">
      <h4 className="font-bold text-slate-900 text-sm mb-4 flex items-center gap-2">
        <History className="w-4 h-4 text-emerald-600" />{t('groups.history_title')}
      </h4>
      <div className="space-y-4">
        {byGroup.map((g) => {
          const last = g.events[g.events.length - 1];
          const left = ['STOPPED', 'TRANSFERRED_OUT'].includes(last.event_type);
          return (
            <div key={g.class_id} className={`rounded-2xl border p-3 ${left ? 'border-slate-200 bg-slate-50/70' : 'border-emerald-100'}`}>
              <div className="flex items-center justify-between gap-2 mb-2">
                <Link to={`/classes/${g.class_id}`} className={`font-extrabold text-sm hover:underline ${left ? 'text-slate-500' : 'text-slate-900'}`}>{g.class_name}</Link>
                {left && can('students.assign_class') && (
                  <button type="button" onClick={() => rejoin(g)} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold text-emerald-700 hover:bg-emerald-50 border border-emerald-200">
                    <UserCheck className="w-3.5 h-3.5" />{t('groups.rejoin')}
                  </button>
                )}
              </div>
              <ol className="relative border-s border-slate-200 ms-1.5 space-y-2">
                {g.events.map((e) => (
                  <li key={e.id} className="ms-4 text-xs">
                    <span className={`absolute -start-1.5 mt-1 w-3 h-3 rounded-full ring-2 ring-white ${DOT[e.event_type] || 'bg-slate-400'}`} />
                    <span className="font-mono text-slate-500">{formatDate(e.event_date)}</span>{' '}
                    <span className="font-bold text-slate-800">{t(`groups.event_${e.event_type}`)}</span>
                    {e.related_class_id && (
                      <> {e.event_type === 'TRANSFERRED_OUT' ? '→' : '←'} <Link to={`/classes/${e.related_class_id}`} className="underline">{e.related_class_name}</Link></>
                    )}
                    {e.reason && <span className="text-slate-600"> · {t(`groups.reason_${e.reason}`)}</span>}
                    {e.note && <span className="text-slate-500"> — {e.note}</span>}
                    {e.created_by_name && <span className="text-slate-400"> ({e.created_by_name})</span>}
                  </li>
                ))}
              </ol>
            </div>
          );
        })}
      </div>
    </div>
  );
}
