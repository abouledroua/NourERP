import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Users, DoorOpen, AlertTriangle, Printer, CalendarDays, CheckCircle2 } from 'lucide-react';
import api from '../utils/api';
import { useLanguage } from '../context/LanguageContext';
import { useToast } from '../context/UIFeedbackContext';
import { printElement } from '../utils/printElement';

// Saturday first (school week), Friday last
const WEEK = [
  { id: 6, key: 'day_saturday' }, { id: 0, key: 'day_sunday' }, { id: 1, key: 'day_monday' },
  { id: 2, key: 'day_tuesday' }, { id: 3, key: 'day_wednesday' }, { id: 4, key: 'day_thursday' },
  { id: 5, key: 'day_friday' }
];

const toMin = (hm) => { const [h, m] = String(hm || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
const overlaps = (a, b) => toMin(a.start_hm) < toMin(b.end_hm) && toMin(b.start_hm) < toMin(a.end_hm);

// Everything happening on one weekday: groups by time, and room occupancy.
export default function DayScheduleView({ rooms = [] }) {
  const { t, lang } = useLanguage();
  const toast = useToast();
  const today = new Date().getDay();
  const [day, setDay] = useState(today === 5 ? 6 : today);
  const [tab, setTab] = useState('groups'); // 'groups' | 'rooms'
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const printRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const res = await api.get('/timetable', { params: { day } });
        if (!cancelled && res.success) setSessions(res.data || []);
      } catch (err) {
        if (!cancelled) toast.error(err.message || t('toast.error'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [day]);

  const dayName = t(`timetable.${WEEK.find(d => d.id === day)?.key}`);
  const subjectName = (s) => (lang === 'fr' && s.subject_name_fr) || (lang === 'en' && s.subject_name_en) || s.subject_name_ar || s.subject_name_fr || '';
  const groupLabel = (s) => s.academic_year_name ? `${s.class_name} · ${s.academic_year_name}` : s.class_name;

  const filtered = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return sessions;
    return sessions.filter(s => {
      const hay = [s.class_name, s.academic_year_name, s.teacher_name, subjectName(s), s.room, s.class_matricule, s.grade_level].join(' ').toLowerCase();
      return words.every(w => hay.includes(w));
    });
  }, [sessions, search, lang]);

  // ---- room occupancy ----
  const occupancy = useMemo(() => {
    const byRoom = new Map();
    const known = rooms.map(r => r.name).filter(Boolean);
    known.forEach(n => byRoom.set(n, []));
    const noRoom = [];
    sessions.forEach(s => {
      const r = (s.room || '').trim();
      if (!r) { noRoom.push(s); return; }
      if (!byRoom.has(r)) byRoom.set(r, []);
      byRoom.get(r).push(s);
    });
    const conflictIds = new Set();
    let conflictPairs = 0;
    for (const list of byRoom.values()) {
      list.sort((a, b) => toMin(a.start_hm) - toMin(b.start_hm));
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        if (overlaps(list[i], list[j])) { conflictIds.add(list[i].id); conflictIds.add(list[j].id); conflictPairs++; }
      }
    }
    // teachers booked twice at the same time
    const teacherClash = new Set();
    const byTeacher = new Map();
    sessions.filter(s => s.teacher_id).forEach(s => { if (!byTeacher.has(s.teacher_id)) byTeacher.set(s.teacher_id, []); byTeacher.get(s.teacher_id).push(s); });
    for (const list of byTeacher.values()) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      if (overlaps(list[i], list[j])) { teacherClash.add(list[i].id); teacherClash.add(list[j].id); }
    }
    const used = [...byRoom.entries()].filter(([, l]) => l.length > 0).sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
    const free = [...byRoom.entries()].filter(([, l]) => l.length === 0).map(([n]) => n).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const starts = sessions.map(s => toMin(s.start_hm));
    const ends = sessions.map(s => toMin(s.end_hm));
    const from = Math.min(8 * 60, ...starts);
    const to = Math.max(18 * 60, ...ends);
    return { used, free, noRoom, conflictIds, conflictPairs, teacherClash, from: Math.floor(from / 60) * 60, to: Math.ceil(to / 60) * 60 };
  }, [sessions, rooms]);

  const groupsCount = new Set(sessions.map(s => s.class_id)).size;
  const span = occupancy.to - occupancy.from;
  const hours = [];
  for (let m = occupancy.from; m <= occupancy.to; m += 60) hours.push(m);

  const print = () => printElement(printRef.current, {
    title: `${t('day_view.title')} - ${dayName}`, lang, dir: lang === 'ar' ? 'rtl' : 'ltr'
  });

  return (
    <div className="space-y-4">
      {/* Day picker */}
      <div className="bg-white rounded-3xl p-3 border border-slate-200/80 shadow-xs flex flex-wrap items-center gap-1.5 text-xs font-bold">
        <CalendarDays className="w-4 h-4 text-emerald-600 mx-1" />
        {WEEK.map(d => (
          <button key={d.id} type="button" onClick={() => setDay(d.id)}
            className={`px-3 py-1.5 rounded-xl transition-all ${day === d.id ? 'bg-emerald-600 text-white shadow-xs' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
            {t(`timetable.${d.key}`)}
          </button>
        ))}
      </div>

      {/* Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { icon: Users, label: t('day_view.groups_count'), value: groupsCount, tone: 'bg-emerald-50 text-emerald-700' },
          { icon: CalendarDays, label: t('day_view.sessions_count'), value: sessions.length, tone: 'bg-sky-50 text-sky-700' },
          { icon: DoorOpen, label: t('day_view.rooms_used'), value: `${occupancy.used.length} / ${occupancy.used.length + occupancy.free.length}`, tone: 'bg-violet-50 text-violet-700' },
          { icon: AlertTriangle, label: t('day_view.conflicts'), value: occupancy.conflictPairs, tone: occupancy.conflictPairs ? 'bg-rose-50 text-rose-700' : 'bg-slate-50 text-slate-500' }
        ].map(({ icon: Icon, label, value, tone }) => (
          <div key={label} className="bg-white rounded-2xl border border-slate-200/80 p-4 flex items-center gap-3 shadow-xs min-w-0">
            <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${tone}`}><Icon className="w-5 h-5" /></div>
            <div className="min-w-0">
              <div className="text-[11px] font-bold text-slate-500 leading-tight">{label}</div>
              <div className="text-base font-black text-slate-900 font-mono">{value}</div>
            </div>
          </div>
        ))}
      </div>

      {/* Tabs + tools */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="bg-white rounded-2xl p-1 border border-slate-200/80 inline-flex gap-1 text-xs font-bold">
          {[['groups', Users, t('day_view.tab_groups')], ['rooms', DoorOpen, t('day_view.tab_rooms')]].map(([id, Icon, label]) => (
            <button key={id} type="button" onClick={() => setTab(id)}
              className={`px-3.5 py-1.5 rounded-xl flex items-center gap-1.5 transition-all ${tab === id ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:bg-slate-50'}`}>
              <Icon className="w-4 h-4" />{label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 flex-1 sm:flex-none justify-end">
          {tab === 'groups' && (
            <div className="relative flex-1 sm:w-64 sm:flex-none">
              <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3" />
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder={t('day_view.search_placeholder')}
                className="w-full bg-white border border-slate-200 rounded-2xl py-2 ps-9 pe-3 text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-none" />
            </div>
          )}
          <button type="button" onClick={print} disabled={!sessions.length}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 rounded-2xl text-xs font-bold border border-slate-200 shadow-xs disabled:opacity-50">
            <Printer className="w-4 h-4" />{t('day_view.print')}
          </button>
        </div>
      </div>

      <div ref={printRef} className="space-y-4">
        <h2 className="hidden print:block text-lg font-black">{t('day_view.title')} — {dayName}</h2>

        {loading ? (
          <div className="bg-white rounded-3xl border border-slate-200/80 p-10 text-center text-slate-400 text-sm">…</div>
        ) : sessions.length === 0 ? (
          <div className="bg-white rounded-3xl border border-slate-200/80 p-10 text-center space-y-2">
            <CalendarDays className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="font-bold text-slate-700">{t('day_view.empty_title', { day: dayName })}</p>
            <p className="text-xs text-slate-400 max-w-md mx-auto">{t('day_view.empty_hint')}</p>
          </div>
        ) : tab === 'groups' ? (
          /* ---- Groups studying this day ---- */
          <div className="bg-white rounded-3xl border border-slate-200/80 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs rtl:text-right ltr:text-left">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                    <th className="px-4 py-3">{t('day_view.col_time')}</th>
                    <th className="px-4 py-3">{t('day_view.col_group')}</th>
                    <th className="px-4 py-3">{t('day_view.col_subject')}</th>
                    <th className="px-4 py-3">{t('day_view.col_teacher')}</th>
                    <th className="px-4 py-3">{t('day_view.col_room')}</th>
                    <th className="px-4 py-3">{t('day_view.col_students')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.length === 0 && (
                    <tr><td colSpan="6" className="px-4 py-8 text-center text-slate-400 italic">{t('common.no_results')}</td></tr>
                  )}
                  {filtered.map(s => (
                    <tr key={s.id} className={occupancy.conflictIds.has(s.id) || occupancy.teacherClash.has(s.id) ? 'bg-rose-50/60' : 'hover:bg-slate-50'}>
                      <td className="px-4 py-3 font-mono font-black text-slate-900 whitespace-nowrap">{s.start_hm} – {s.end_hm}</td>
                      <td className="px-4 py-3">
                        <div className="font-bold text-slate-800">{groupLabel(s)}</div>
                        {s.class_matricule && <div className="text-[10px] text-slate-400 font-mono">{s.class_matricule}</div>}
                      </td>
                      <td className="px-4 py-3 text-slate-700">{subjectName(s) || '-'}</td>
                      <td className="px-4 py-3 text-slate-700">
                        {s.teacher_name || '-'}
                        {occupancy.teacherClash.has(s.id) && <span className="ms-1.5 text-[10px] font-bold text-rose-600">{t('day_view.teacher_clash')}</span>}
                      </td>
                      <td className="px-4 py-3">
                        {s.room ? (
                          <span className={`px-2 py-0.5 rounded-lg text-[10px] font-bold ${occupancy.conflictIds.has(s.id) ? 'bg-rose-100 text-rose-700' : 'bg-slate-100 text-slate-700'}`}>{s.room}</span>
                        ) : <span className="text-slate-400">{t('day_view.no_room')}</span>}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-600">{s.students_count ?? '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          /* ---- Room occupancy ---- */
          <div className="space-y-3">
            {occupancy.conflictPairs > 0 && (
              <div className="flex items-start gap-2 p-3 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                {t('day_view.conflicts_hint', { count: occupancy.conflictPairs })}
              </div>
            )}
            {occupancy.used.map(([room, list]) => {
              const busyMin = list.reduce((a, s) => a + (toMin(s.end_hm) - toMin(s.start_hm)), 0);
              return (
                <div key={room} className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs break-inside-avoid">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="font-black text-sm text-slate-900 flex items-center gap-1.5"><DoorOpen className="w-4 h-4 text-violet-600" />{room}</div>
                    <div className="text-[11px] text-slate-500 font-mono">{t('day_view.room_busy', { count: list.length, hours: (busyMin / 60).toLocaleString(lang === 'ar' ? 'ar' : 'fr-FR', { maximumFractionDigits: 1 }) })}</div>
                  </div>
                  {/* time bar */}
                  <div dir="ltr" className="relative h-8 rounded-lg bg-slate-100 overflow-hidden">
                    {hours.slice(1, -1).map(m => (
                      <div key={m} className="absolute top-0 bottom-0 w-px bg-white" style={{ left: `${((m - occupancy.from) / span) * 100}%` }} />
                    ))}
                    {list.map(s => (
                      <div key={s.id}
                        title={`${s.start_hm}–${s.end_hm} · ${groupLabel(s)}`}
                        className={`absolute top-1 bottom-1 rounded-md text-[10px] font-bold text-white px-1.5 flex items-center overflow-hidden whitespace-nowrap ${occupancy.conflictIds.has(s.id) ? 'bg-rose-500' : 'bg-emerald-600'}`}
                        style={{ left: `${((toMin(s.start_hm) - occupancy.from) / span) * 100}%`, width: `${Math.max(2, ((toMin(s.end_hm) - toMin(s.start_hm)) / span) * 100)}%` }}>
                        {s.start_hm}
                      </div>
                    ))}
                  </div>
                  <div dir="ltr" className="flex justify-between text-[9px] text-slate-400 font-mono mt-0.5">
                    <span>{String(occupancy.from / 60).padStart(2, '0')}:00</span>
                    <span>{String(occupancy.to / 60).padStart(2, '0')}:00</span>
                  </div>
                  <ul className="mt-2 space-y-1">
                    {list.map(s => (
                      <li key={s.id} className={`flex flex-wrap items-baseline gap-x-2 text-xs ${occupancy.conflictIds.has(s.id) ? 'text-rose-700 font-bold' : 'text-slate-700'}`}>
                        <span className="font-mono font-bold">{s.start_hm} – {s.end_hm}</span>
                        <span>{groupLabel(s)}</span>
                        {s.teacher_name && <span className="text-slate-400">· {s.teacher_name}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}

            {occupancy.noRoom.length > 0 && (
              <div className="bg-white rounded-2xl border border-amber-200 p-4">
                <div className="font-black text-sm text-amber-800 mb-1">{t('day_view.without_room', { count: occupancy.noRoom.length })}</div>
                <ul className="space-y-1 text-xs text-slate-700">
                  {occupancy.noRoom.map(s => <li key={s.id}><span className="font-mono font-bold">{s.start_hm} – {s.end_hm}</span> {groupLabel(s)}</li>)}
                </ul>
              </div>
            )}

            {occupancy.free.length > 0 && (
              <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
                <div className="font-black text-sm text-slate-800 mb-2 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />{t('day_view.free_rooms', { count: occupancy.free.length })}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {occupancy.free.map(n => <span key={n} className="px-2 py-0.5 rounded-lg bg-emerald-50 text-emerald-700 text-[11px] font-bold">{n}</span>)}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
