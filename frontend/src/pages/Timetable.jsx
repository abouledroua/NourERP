import React, { useState, useEffect } from 'react';
import { CalendarDays, Plus, Clock, Trash2, AlertCircle } from 'lucide-react';
import api from '../utils/api';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { useToast, useConfirm } from '../context/UIFeedbackContext';
import Modal from '../components/Modal';
import { formatTime } from '../utils/formatters';
import TimeInput from '../components/TimeInput';
import CustomSelect from '../components/CustomSelect';
import DayScheduleView from '../components/DayScheduleView';

const DAY_KEYS = [
  { id: 0, key: 'day_sunday' },
  { id: 1, key: 'day_monday' },
  { id: 2, key: 'day_tuesday' },
  { id: 3, key: 'day_wednesday' },
  { id: 4, key: 'day_thursday' },
  { id: 6, key: 'day_saturday' }
];

export default function Timetable() {
  const { t } = useLanguage();

  const { can } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();

  const days = DAY_KEYS.map(d => ({
    id: d.id,
    name: t(`timetable.${d.key}`)
  }));

  const [viewMode, setViewMode] = useState('day'); // 'day' (default) | 'class' | 'teacher' | 'room'
  const [classes, setClasses] = useState([]);
  // Group names repeat across academic years: show the year (and archived/stopped status) to tell them apart
  const classLabel = (c) => {
    const parts = [c.name];
    if (c.academic_year_name) parts.push(c.academic_year_name);
    let label = parts.join(' · ');
    if (c.status && c.status !== 'ACTIVE') label += ` (${t(`classes.status_${c.status.toLowerCase()}`, c.status)})`;
    return label;
  };
  const classSearch = (c) => [c.matricule, c.homeroom_teacher_name, c.subject_name_fr, c.subject_name_ar, c.grade_level].filter(Boolean).join(' ');
  const [teachers, setTeachers] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [timetableSlots, setTimetableSlots] = useState([]);
  // two sessions in the same room whose times overlap
  const overlaps = (slot, list) => list.some(o => o.id !== slot.id && o.start_time < slot.end_time && slot.start_time < o.end_time);

  // Add Slot Modal
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [slotForm, setSlotForm] = useState({
    classId: '',
    teacherId: '',
    subjectId: '',
    dayOfWeek: 0,
    startTime: '08:00',
    endTime: '09:00',
    room: 'Salle 01'
  });

  const fetchFilters = async () => {
    try {
      const [cRes, tRes, sRes, rRes] = await Promise.all([
        api.get('/classes'),
        api.get('/teachers'),
        api.get('/teachers/subjects'),
        api.get('/rooms')
      ]);
      if (cRes.success) {
        // Active groups first, then newest academic year, then name
        const statusRank = { ACTIVE: 0, PENDING: 1, STOPPED: 2, ARCHIVED: 3 };
        const sorted = [...cRes.data].sort((a, b) =>
          (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9) ||
          String(b.academic_year_name || '').localeCompare(String(a.academic_year_name || '')) ||
          String(a.name || '').localeCompare(String(b.name || ''))
        );
        setClasses(sorted);
        if (sorted.length > 0 && !selectedId) {
          setSelectedId(sorted[0].id);
        }
      }
      if (tRes.success) setTeachers(tRes.data);
      if (sRes.success) setSubjects(sRes.data);
      if (rRes.success) {
        setRooms(rRes.data);
        if (rRes.data.length > 0) {
          setSlotForm(prev => ({ ...prev, room: rRes.data[0].name }));
        }
      }
    } catch (err) {
      console.error('[TIMETABLE] Error loading filters:', err);
    }
  };

  const fetchTimetable = async () => {
    if (!selectedId || viewMode === 'day') return;
    try {
      const param = viewMode === 'class' ? `classId=${selectedId}`
        : viewMode === 'room' ? `room=${encodeURIComponent(selectedId)}`
        : `teacherId=${selectedId}`;
      const res = await api.get(`/timetable?${param}`);
      if (res.success) setTimetableSlots(res.data);
    } catch (err) {
      console.error('[TIMETABLE] Error loading slots:', err);
    }
  };

  useEffect(() => {
    fetchFilters();
  }, []);

  useEffect(() => {
    fetchTimetable();
  }, [selectedId, viewMode]);

  const handleAddSlot = async (e) => {
    e.preventDefault();
    try {
      const res = await api.post('/timetable', slotForm);
      if (res.success) {
        toast.success(t('toast.slot_created'));
        setIsModalOpen(false);
        fetchTimetable();
      }
    } catch (err) {
      toast.error(err.message || t('toast.slot_create_failed'));
    }
  };

  const handleDeleteSlot = async (id) => {
    const confirmed = await confirm({
      title: t('dialog.delete_slot_title'),
      message: t('dialog.delete_slot_msg'),
      confirmText: t('dialog.confirm_delete_slot'),
      cancelText: t('dialog.cancel_btn'),
      type: 'danger'
    });

    if (!confirmed) return;

    try {
      const res = await api.delete(`/timetable/${id}`);
      if (res.success) {
        toast.success(t('toast.slot_deleted'));
        fetchTimetable();
      }
    } catch (err) {
      toast.error(err.message || t('toast.slot_delete_failed'));
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
            {t('timetable.title')}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {t('timetable.subtitle')}
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="bg-slate-200/80 p-1 rounded-2xl flex items-center text-xs font-bold">
            <button
              onClick={() => {
                setViewMode('class');
                if (classes.length > 0) setSelectedId(classes[0].id);
              }}
              className={`px-3 py-1.5 rounded-xl transition-all ${
                viewMode === 'class' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {t('timetable.by_class')}
            </button>
            <button
              onClick={() => {
                setViewMode('teacher');
                if (teachers.length > 0) setSelectedId(teachers[0].id);
              }}
              className={`px-3 py-1.5 rounded-xl transition-all ${
                viewMode === 'teacher' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {t('timetable.by_teacher')}
            </button>
            <button
              onClick={() => {
                setViewMode('room');
                setSelectedId(rooms[0]?.name || '');
              }}
              className={`px-3 py-1.5 rounded-xl transition-all ${
                viewMode === 'room' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {t('timetable.by_room')}
            </button>
            <button
              onClick={() => setViewMode('day')}
              className={`px-3 py-1.5 rounded-xl transition-all ${
                viewMode === 'day' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {t('timetable.by_day')}
            </button>
          </div>

          {can('timetable.edit') && (
          <button
            onClick={() => {
              setSlotForm(prev => ({
                ...prev,
                classId: viewMode === 'class' ? selectedId : (classes[0]?.id || ''),
                teacherId: viewMode === 'teacher' ? selectedId : (teachers[0]?.id || ''),
                subjectId: subjects[0]?.id || '',
                ...(viewMode === 'room' && selectedId ? { room: selectedId } : {})
              }));
              setIsModalOpen(true);
            }}
            className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl text-xs font-bold shadow-md shadow-emerald-600/30 transition-all"
          >
            <Plus className="w-4 h-4" />
            <span>{t('timetable.add_slot')}</span>
          </button>
          )}
        </div>
      </div>

      {viewMode === 'day' && <DayScheduleView rooms={rooms} />}

      {viewMode !== 'day' && (<>
      {/* Target Selector */}
      <div className="bg-white rounded-3xl p-4 border border-slate-200/80 shadow-xs flex items-center gap-3">
        <span className="text-xs font-bold text-slate-700">
          {viewMode === 'class' ? t('timetable.select_class_label') : viewMode === 'room' ? t('timetable.select_room_label') : t('timetable.select_teacher_label')}
        </span>
        <CustomSelect searchable
          value={selectedId}
          onChange={e => setSelectedId(e.target.value)}
          className="bg-slate-50 border border-slate-200 rounded-2xl py-2 px-3 text-xs font-bold text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none min-w-[220px]"
        >
          {viewMode === 'room'
            ? rooms.map(r => (
                <option key={r.id || r.name} value={r.name}>
                  {`${r.name}${r.capacity ? ` (${r.capacity})` : ''}`}
                </option>
              ))
            : viewMode === 'class'
            ? classes.map(c => <option key={c.id} value={c.id} data-search={classSearch(c)}>{classLabel(c)}</option>)
            : teachers.map(tc => (
                <option key={tc.id} value={tc.id} data-search={tc.employee_code || ''}>
                  {`${tc.first_name} ${tc.last_name}${tc.specialty ? ` (${tc.specialty})` : ''}`}
                </option>
              ))
          }
        </CustomSelect>
      </div>

      {/* Weekly Timetable Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {days.map(day => {
          const daySlots = timetableSlots.filter(s => s.day_of_week === day.id);
          return (
            <div key={day.id} className="bg-white rounded-3xl border border-slate-200/80 shadow-xs overflow-hidden flex flex-col">
              <div className="px-5 py-3.5 bg-slate-900 text-white font-extrabold text-xs flex items-center justify-between">
                <span>{day.name}</span>
                <span className="text-[10px] bg-slate-800 px-2 py-0.5 rounded-full text-slate-300 font-mono">
                  {t('timetable.slots_count', { count: daySlots.length })}
                </span>
              </div>

              <div className="p-4 flex-1 space-y-2.5 bg-slate-50/50">
                {daySlots.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-8 italic">{t('timetable.no_slots')}</p>
                ) : (
                  daySlots.map(slot => (
                    <div
                      key={slot.id}
                      className={`p-3 bg-white rounded-2xl border shadow-2xs space-y-1 relative group ${viewMode === 'room' && overlaps(slot, daySlots) ? 'border-rose-300 ring-1 ring-rose-200' : 'border-slate-200/80'}`}
                    >
                      {viewMode === 'room' && overlaps(slot, daySlots) && (
                        <span className="inline-block text-[10px] font-bold bg-rose-100 text-rose-700 px-1.5 py-0.5 rounded-md">{t('timetable.room_conflict')}</span>
                      )}
                      <div className="flex items-center justify-between">
                        <span className="font-extrabold text-xs text-slate-900">{slot.subject_name_ar}</span>
                        <div className="flex items-center gap-1">
                          <span className="font-mono text-[10px] bg-slate-100 px-1.5 py-0.5 rounded-md text-slate-600 font-bold">
                            {formatTime(slot.start_time)} - {formatTime(slot.end_time)}
                          </span>
                          {can('timetable.edit') && (
                          <button
                            onClick={() => handleDeleteSlot(slot.id)}
                            className="text-slate-300 hover:text-rose-500 transition-colors p-1"
                            title={t('timetable.delete_slot')}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                          )}
                        </div>
                      </div>

                      <p className="text-[11px] text-slate-500">
                        {viewMode === 'room' ? (
                          <>
                            {t('timetable.col_class')}: <strong className="text-slate-700">{slot.class_name}</strong>
                            {slot.teacher_name && <span className="block">{t('timetable.col_teacher')}: <strong className="text-slate-700">{slot.teacher_name}</strong></span>}
                          </>
                        ) : viewMode === 'class' ? (
                          <>{t('timetable.col_teacher')}: <strong className="text-slate-700">{slot.teacher_name}</strong></>
                        ) : (
                          <>{t('timetable.col_class')}: <strong className="text-slate-700">{slot.class_name}</strong></>
                        )}
                        {slot.room && viewMode !== 'room' && <span className="mr-2 text-slate-400 font-mono">({slot.room})</span>}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>

      </>)}

      {/* Modal Add Slot */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={t('timetable.modal_add_title')}
      >
        <form onSubmit={handleAddSlot} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('timetable.col_class')}</label>
              <CustomSelect searchable
                required
                value={slotForm.classId}
                onChange={e => setSlotForm({ ...slotForm, classId: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
              >
                {classes.map(c => <option key={c.id} value={c.id} data-search={classSearch(c)}>{classLabel(c)}</option>)}
              </CustomSelect>
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('timetable.col_teacher')}</label>
              <CustomSelect searchable
                required
                value={slotForm.teacherId}
                onChange={e => setSlotForm({ ...slotForm, teacherId: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
              >
                {teachers.map(t => <option key={t.id} value={t.id}>{t.first_name} {t.last_name}</option>)}
              </CustomSelect>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('timetable.col_subject')}</label>
              <CustomSelect searchable
                required
                value={slotForm.subjectId}
                onChange={e => setSlotForm({ ...slotForm, subjectId: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
              >
                {subjects.map(s => <option key={s.id} value={s.id}>{s.name_ar}</option>)}
              </CustomSelect>
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('timetable.col_day')}</label>
              <CustomSelect
                value={slotForm.dayOfWeek}
                onChange={e => setSlotForm({ ...slotForm, dayOfWeek: parseInt(e.target.value, 10) })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
              >
                {days.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              </CustomSelect>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('timetable.col_time_start')}</label>
              <TimeInput
                
                required
                value={slotForm.startTime}
                onChange={e => setSlotForm({ ...slotForm, startTime: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('timetable.col_time_end')}</label>
              <TimeInput
                
                required
                value={slotForm.endTime}
                onChange={e => setSlotForm({ ...slotForm, endTime: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('timetable.col_room')}</label>
              <CustomSelect searchable
                value={slotForm.room}
                onChange={e => setSlotForm({ ...slotForm, room: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
              >
                {rooms.map(r => (
                  <option key={r.id} value={r.name}>{r.name} ({r.code || ''})</option>
                ))}
              </CustomSelect>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-4 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold shadow-md shadow-emerald-600/30"
            >
              {t('timetable.save_slot_btn')}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
