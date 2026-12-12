import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { useSettings } from '../context/SettingsContext';
import { useToast, useConfirm } from '../context/UIFeedbackContext';
import api from '../utils/api'; 
import { 
  ArrowRight, Users, Edit, UserPlus, BookOpen, 
  MapPin, CheckCircle, AlertCircle, FileText, Save, X, Printer, Trash2, ArrowRightLeft, Calendar, Wallet
} from 'lucide-react';
import { formatCurrency, formatNumber } from '../utils/formatters';
import Modal from '../components/Modal';
import TimeInput from '../components/TimeInput';
import CustomSelect from '../components/CustomSelect';
import AmountInput from '../components/AmountInput';
import GroupMembersPanel from '../components/groups/GroupMembersPanel';
import GroupSessionsPanel from '../components/groups/GroupSessionsPanel';
import { PRICE_UNIT_KEY, isBlockPricing, blockSizeLabel } from '../components/groups/groupUtils';

const DAY_OPTIONS = [6, 0, 1, 2, 3, 4, 5];

const createDefaultDaySchedule = () => Object.fromEntries(
  DAY_OPTIONS.map((day) => [
    day,
    {
      enabled: false,
      start: '08:00',
      end: '09:00',
      room: ''
    }
  ])
);


// The group's days/hours are saved in the timetable as structured rows
const toScheduleArray = (scheduleMap) => Object.entries(scheduleMap)
  .filter(([, c]) => c?.enabled && c?.start && c?.end)
  .map(([day, c]) => ({ day: Number(day), start: c.start, end: c.end, room: (c.room || '').trim() }));

const fromScheduleArray = (rows) => {
  const map = Object.fromEntries(DAY_OPTIONS.map((day) => [day, { enabled: false, start: '08:00', end: '09:00', room: '' }]));
  (rows || []).forEach((r) => {
    if (map[r.day] !== undefined) map[r.day] = { enabled: true, start: r.start, end: r.end, room: r.room || '' };
  });
  return map;
};

const parseScheduleInfo = (scheduleText, t) => {
  const parsed = Object.fromEntries(
    DAY_OPTIONS.map((day) => [
      day,
      { enabled: false, start: '08:00', end: '09:00', room: '' }
    ])
  );
  if (!scheduleText) return createDefaultDaySchedule();

  const segments = scheduleText.split('|').map((segment) => segment.trim()).filter(Boolean);
  segments.forEach((segment) => {
    const match = segment.match(/^(.*?)\s*(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})(?:\s*\((.*?)\))?\s*$/);
    if (!match) return;

    const label = match[1].trim();
    const start = match[2];
    const end = match[3];
    const room = match[4] || '';

    const dayIndex = DAY_OPTIONS.find((day) => {
      const dayLabel = t(`timetable.days.${day}`);
      return dayLabel === label || label.includes(dayLabel);
    });

    if (dayIndex !== undefined) {
      parsed[dayIndex] = { enabled: true, start, end, room };
    }
  });

  return parsed;
};

const serializeDaySchedule = (scheduleMap, t) => Object.entries(scheduleMap)
  .filter(([, config]) => config?.enabled && config?.start && config?.end)
  .map(([day, config]) => {
    const roomPart = config.room ? ` (${config.room})` : '';
    return `${t(`timetable.days.${day}`)} ${config.start} - ${config.end}${roomPart}`;
  })
  .join(' | ');

export default function ClassDetails() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { t, language, isRTL } = useLanguage();

  const { can } = useAuth();
  const { tracks, settings } = useSettings();
  const toast = useToast();
  const confirm = useConfirm();
  
  const [classInfo, setClassInfo] = useState(null);
  const [teachers, setTeachers] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [allSubjects, setAllSubjects] = useState([]);
  const [subjectSearch, setSubjectSearch] = useState('');
  const [isSubjectDropdownOpen, setIsSubjectDropdownOpen] = useState(false);
  const [daySchedule, setDaySchedule] = useState(createDefaultDaySchedule());
  const [loading, setLoading] = useState(true);

  // Edit Modal State
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editForm, setEditForm] = useState(null);

  useEffect(() => {
    fetchClassDetails();
    fetchTeachers();
    fetchRooms();
    fetchSubjects();
  }, [id]);

  const fetchSubjects = async () => {
    try {
      const res = await api.get('/teachers/subjects');
      if (res.success) setAllSubjects(res.data);
    } catch (err) {
      console.error(err);
    }
  };

  const fetchRooms = async () => {
    try {
      const res = await api.get('/rooms');
      if (res.success) setRooms(res.data);
    } catch (err) {
      console.error(err);
    }
  };

  const fetchTeachers = async () => {
    try {
      const res = await api.get('/teachers');
      if (res.success) setTeachers(res.data);
    } catch (err) {
      console.error(err);
    }
  };

  const fetchClassDetails = async () => {
    try {
      setLoading(true);
      // Fetch class basic info
      const infoRes = await api.get(`/classes/${id}`);
      if (infoRes.success) {
        setClassInfo(infoRes.data);
        setDaySchedule(infoRes.data.schedule?.length ? fromScheduleArray(infoRes.data.schedule) : parseScheduleInfo(infoRes.data.schedule_info || '', t));
      } else {
        toast.error(infoRes.message || t('toast.fetch_failed'));
        navigate('/classes');
        return;
      }
    } catch (err) {
      toast.error(err.message || t('toast.fetch_failed'));
    } finally {
      setLoading(false);
    }
  };
  // counts / info after a change in the student list (no full-page reload)
  const refreshClassInfo = async () => {
    try {
      const res = await api.get(`/classes/${id}`);
      if (res.success) setClassInfo(res.data);
    } catch (err) {
      console.error(err);
    }
  };

  const handleOpenEdit = () => {
    if (classInfo) {
      setDaySchedule(classInfo.schedule?.length ? fromScheduleArray(classInfo.schedule) : parseScheduleInfo(classInfo.schedule_info || '', t));
      setEditForm({
        name: classInfo.name,
        academic_track_id: classInfo.academic_track_id,
        grade_level: classInfo.grade_level,
        section: classInfo.section || '',
        capacity: classInfo.capacity,
        classroom: classInfo.classroom || '',
        homeroom_teacher_id: classInfo.homeroom_teacher_id || '',
        subject_id: classInfo.subject_id || '',
        pricing_type: classInfo.pricing_type || 'MONTH_BASED',
        block_size: classInfo.block_size ?? null,
        group_type: classInfo.group_type || 'REGULAR',
        auto_billing: Number(classInfo.auto_billing) === 1,
        pricing_value: classInfo.pricing_value || 0,
        schedule_info: classInfo.schedule_info || '',
        status: classInfo.status
      });
      setSubjectSearch(
        classInfo.subject_name_ar
          ? (isRTL ? classInfo.subject_name_ar : (classInfo.subject_name_fr || classInfo.subject_name_en || classInfo.subject_name_ar))
          : ''
      );
      setIsSubjectDropdownOpen(false);
      setIsEditModalOpen(true);
    }
  };

  useEffect(() => {
    if (!editForm) return;
    const track = tracks.find(t => String(t.id) === String(editForm.academic_track_id));
    const trackName = track ? (isRTL ? track.name_ar : (track.name_fr || track.name_en || track.name_ar)) : '';
    const sub = allSubjects.find(s => String(s.id) === String(editForm.subject_id));
    const subjectName = sub ? (isRTL ? sub.name_ar : (sub.name_fr || sub.name_en || sub.name_ar)) : '';
    const generated = [trackName, editForm.grade_level, subjectName, editForm.section].filter(Boolean).join(' - ');
    if (generated && generated !== editForm.name) {
      setEditForm(prev => ({ ...prev, name: generated }));
    }
  }, [editForm?.academic_track_id, editForm?.grade_level, editForm?.subject_id, editForm?.section, tracks, allSubjects, isRTL]);

  const handleUpdateClass = async (e) => {
    e.preventDefault();
    try {
      if (!editForm.subject_id) {
        toast.warning(t('classes.validation_subject_required'));
        return;
      }
      const isSessionGroup = editForm.group_type === 'SESSION';
      const hasEmptyRoom = !isSessionGroup && Object.values(daySchedule).some(config => config?.enabled && !config.room?.trim());
      if (hasEmptyRoom) {
        toast.warning(t('classes.validation_room_empty', 'الرجاء تحديد قاعة لكل يوم دراسي / Please assign a room for all active days.'));
        return;
      }

      const res = await api.put(`/classes/${id}`, {
        ...editForm,
        schedule_info: isSessionGroup ? '' : serializeDaySchedule(daySchedule, t),
        schedule: isSessionGroup ? [] : toScheduleArray(daySchedule)
      });
      if (res.success) {
        toast.success(res.message || t('toast.class_updated', 'Class updated successfully'));
        setIsEditModalOpen(false);
        fetchClassDetails();
      }
    } catch (err) {
      toast.error(err.message || t('toast.update_failed', 'Failed to update class'));
    }
  };

  const handlePricingTypeChange = (setter, nextType) => {
    const normalizedType = nextType === 'MONTHLY' ? 'MONTH_BASED' : nextType === 'SESSION' ? 'SESSION_BASED' : nextType === 'HOURLY' ? 'HOUR_BASED' : nextType;
    setter((prev) => ({
      ...prev,
      pricing_type: normalizedType,
      pricing_value: {
        MONTH_BASED: 5000,
        SESSION_BASED: 1500,
        HOUR_BASED: 500,
        BLOCK_HOURS: 3000,
        BLOCK_SESSIONS: 3000,
      }[normalizedType] || 0,
      block_size: { BLOCK_HOURS: 8, BLOCK_SESSIONS: 4 }[normalizedType] ?? null,
    }));
  };


  const getAllowedStatusOptions = (status) => {
    const options = {
      PENDING: ['PENDING', 'ACTIVE'],
      ACTIVE: ['ACTIVE', 'STOPPED'],
      STOPPED: ['STOPPED', 'ACTIVE', 'ARCHIVED'],
      ARCHIVED: ['ARCHIVED'],
    };
    return options[status] || [status];
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  if (!classInfo) {
    return (
      <div className="text-center py-12">
        <AlertCircle className="w-12 h-12 text-rose-500 mx-auto mb-4" />
        <h2 className="text-xl font-bold text-slate-800 mb-2">{t('classes.not_found')}</h2>
        <button onClick={() => navigate('/classes')} className="text-emerald-600 hover:underline">
          {t('classes.return_to_classes')}
        </button>
      </div>
    );
  }

  const occupancy = classInfo.capacity > 0 ? Math.min(100, Math.round((classInfo.enrolled_students_count / classInfo.capacity) * 100)) : 0;

  return (
    <div className="space-y-6 w-full max-w-[96%] 2xl:max-w-[90%] mx-auto pb-12">
      {/* Header with Back Button */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <button
            onClick={() => {
              // back to the previous screen (student file, timetable, list...);
              // the group list only when there is no in-app history (opened directly)
              if (window.history.state?.idx > 0) navigate(-1);
              else navigate('/classes');
            }}
            title={t('common.back', 'رجوع')}
            className="p-2 hover:bg-slate-100 rounded-full transition-colors"
          >
            <ArrowRight className={`w-5 h-5 text-slate-600 ${language === 'ar' ? 'rotate-180' : ''}`} />
          </button>
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-black text-slate-900 tracking-tight">
                {classInfo.name}
              </h1>
              <span className={`px-2.5 py-1 text-xs font-bold rounded-lg border ${
                classInfo.status === 'ACTIVE' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' :
                classInfo.status === 'STOPPED' ? 'bg-rose-50 text-rose-700 border-rose-200' :
                classInfo.status === 'PENDING' ? 'bg-amber-50 text-amber-700 border-amber-200' :
                'bg-slate-100 text-slate-700 border-slate-200'
              }`}>
                {t(`classes.status_${classInfo.status?.toLowerCase()}`, classInfo.status)}
              </span>
              {can('classes.edit') && (
              <button 
                onClick={handleOpenEdit}
                className="p-1.5 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                title={t('common.edit')}
              >
                <Edit className="w-4 h-4" />
              </button>
              )}
            </div>
            <p className="text-sm text-slate-500 mt-1 flex items-center gap-2">
              <span className="font-mono bg-slate-100 px-2 rounded text-slate-700">{classInfo.matricule}</span>
              <span>•</span>
              <span>{language === 'ar' ? classInfo.track_name_ar : classInfo.track_name_en}</span>
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-4 lg:grid-cols-3 gap-6">
        {/* Left Column: Class Info */}
        <div className="xl:col-span-1 lg:col-span-1 space-y-6">
          {/* Main Info Card */}
          <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm">
            <h3 className="font-black text-slate-800 mb-4 flex items-center gap-2">
              <FileText className="w-4 h-4 text-emerald-600" />
              {t('classes.subtitle')}
            </h3>
            
            <div className="space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <span className="block text-xs text-slate-500 mb-1">{t('classes.grade_level_label')}</span>
                  <span className="font-bold text-slate-800">{classInfo.grade_level}</span>
                </div>
                <div>
                  <span className="block text-xs text-slate-500 mb-1">{t('classes.section_label', 'Group N°')}</span>
                  <span className="font-bold text-slate-800">{classInfo.section}</span>
                </div>
              </div>
              
              <div>
                <span className="block text-xs text-slate-500 mb-1">{t('classes.academic_year_label')}</span>
                <span className="font-bold text-slate-800">{classInfo.academic_year_name}</span>
              </div>

              <div>
                <span className="block text-xs text-slate-500 mb-1">{t('classes.subject_taught')}</span>
                <span className="font-bold text-slate-800">
                  {classInfo.subject_name_ar
                    ? (isRTL ? classInfo.subject_name_ar : (classInfo.subject_name_fr || classInfo.subject_name_en || classInfo.subject_name_ar))
                    : <span className="text-slate-400 italic">{t('classes.no_subjects_assigned')}</span>}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <span className="block text-xs text-slate-500 mb-1">{t('groups.group_type')}</span>
                  <span className={`inline-block px-2 py-0.5 rounded-md text-xs font-bold ${classInfo.group_type === 'SESSION' ? 'bg-violet-50 text-violet-700' : 'bg-sky-50 text-sky-700'}`}>
                    {t(classInfo.group_type === 'SESSION' ? 'groups.type_session' : 'groups.type_regular')}
                  </span>
                </div>
                <div>
                  <span className="block text-xs text-slate-500 mb-1">{t('groups.price')}</span>
                  <span className="font-bold text-slate-800">
                    {formatCurrency(classInfo.pricing_value, settings?.currency || 'DA')} <span className="text-xs text-slate-500">{t(PRICE_UNIT_KEY[classInfo.pricing_type])}{isBlockPricing(classInfo.pricing_type) && classInfo.block_size ? ` (${blockSizeLabel(classInfo.pricing_type, classInfo.block_size, t)})` : ''}</span>
                  </span>
                </div>
              </div>
              <div className={`text-[11px] font-bold px-2 py-1 rounded-lg ${Number(classInfo.auto_billing) === 1 ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                {Number(classInfo.auto_billing) === 1 ? t('groups.auto_billing_on') : t('groups.auto_billing_off')}
              </div>

              <div className="pt-4 border-t border-slate-100">
                <span className="block text-xs text-slate-500 mb-1 flex items-center gap-1">
                  <BookOpen className="w-3 h-3" /> {t('classes.homeroom_teacher_label')}
                </span>
                <span className="font-bold text-slate-800">
                  {classInfo.homeroom_teacher_name || <span className="text-slate-400 italic">{t('classes.no_homeroom_teacher')}</span>}
                </span>
                {classInfo.homeroom_teacher_phone && (
                  <span className="block text-xs font-mono text-slate-500 mt-0.5">{classInfo.homeroom_teacher_phone}</span>
                )}
              </div>
            </div>
          </div>

          {/* Occupancy Card */}
          <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm">
            <h3 className="font-black text-slate-800 mb-4 flex items-center gap-2">
              <Users className="w-4 h-4 text-emerald-600" />
              {t('classes.occupancy_label')}
            </h3>
            
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-600">{t('classes.students_enrolled')}:</span>
                <span className="font-black text-slate-900">
                  {formatNumber(classInfo.enrolled_students_count)} / {classInfo.capacity}
                </span>
              </div>
              
              <div className="w-full bg-slate-100 rounded-full h-3 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    occupancy >= 90 ? 'bg-rose-500' : (occupancy >= 70 ? 'bg-amber-500' : 'bg-emerald-500')
                  }`}
                  style={{ width: `${occupancy}%` }}
                />
              </div>
              <p className="text-xs text-slate-500 text-right mt-1">{occupancy}% {t('classes.full_text')}</p>
            </div>
          </div>

          {/* Dated sessions (per-session groups, or regular groups billed by session / hour) */}
          {(classInfo.group_type === 'SESSION' || classInfo.pricing_type !== 'MONTH_BASED') && (
            <GroupSessionsPanel classInfo={classInfo} teachers={teachers} rooms={rooms} canEdit={can('classes.edit')} />
          )}

          {/* Schedule Card */}
          {classInfo.group_type !== 'SESSION' && (
          <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm">
            <h3 className="font-black text-slate-800 mb-4 flex items-center gap-2">
              <Calendar className="w-4 h-4 text-emerald-600" />
              {t('timetable.title', 'أوقات الدراسة')}
            </h3>
            <div className="space-y-3">
              {DAY_OPTIONS.map(day => {
                const schedule = daySchedule[day];
                if (!schedule?.enabled) return null;
                return (
                  <div key={day} className="flex items-center justify-between text-sm p-3 bg-slate-50 rounded-xl border border-slate-100">
                    <span className="font-bold text-slate-700">{t(`timetable.days.${day}`)}</span>
                    <div className="flex items-center gap-3">
                      <span className="text-slate-600 font-mono bg-white px-2 py-1 rounded-md border border-slate-200">
                        {schedule.start} - {schedule.end}
                      </span>
                      {(schedule.room || classInfo.classroom) && (
                        <span className="text-xs font-bold text-emerald-700 bg-emerald-100 px-2 py-1 rounded-md">
                          {schedule.room || classInfo.classroom}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
              {!Object.values(daySchedule).some(s => s?.enabled) && (
                <div className="text-center text-sm text-slate-400 py-4 italic">
                  {t('timetable.no_schedule', 'لا توجد أوقات دراسة محددة')}
                </div>
              )}
            </div>
          </div>
          )}
        </div>

        {/* Right Column: Roster */}
        <div className="xl:col-span-3 lg:col-span-2 relative min-h-[520px]">
          <GroupMembersPanel classInfo={classInfo} onChanged={refreshClassInfo} />
        </div>
      </div>

      {/* Edit Class Modal */}
      <Modal
        isOpen={isEditModalOpen}
        onClose={() => setIsEditModalOpen(false)}
        title={t('classes.modal_edit_title')}
        maxWidth="max-w-2xl"
        disableOutsideClick={true}
        headerActions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setIsEditModalOpen(false)}
              className="px-3 py-1.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-bold transition-colors"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form="edit-class-form"
              className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-md shadow-emerald-600/30 transition-all flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              {t('common.save')}
            </button>
          </div>
        }
      >
        {editForm && (
          <form id="edit-class-form" onSubmit={handleUpdateClass} className="space-y-4 text-xs pb-32">
            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('classes.class_name')} *</label>
              <input
                type="text"
                readOnly
                required
                value={editForm.name}
                className="w-full bg-slate-100 border border-slate-200 rounded-xl p-2.5 text-slate-500 focus:outline-none cursor-not-allowed font-bold"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">{t('classes.academic_track')} *</label>
                <CustomSelect
                  required
                  value={editForm.academic_track_id}
                  onChange={e => setEditForm({ ...editForm, academic_track_id: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                >
                  {tracks.map(tr => (
                    <option key={tr.id} value={tr.id}>{isRTL ? tr.name_ar : (tr.name_fr || tr.name_en || tr.name_ar)}</option>
                  ))}
                </CustomSelect>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">{t('classes.grade_level')}</label>
                <input
                  type="text"
                  value={editForm.grade_level}
                  onChange={e => setEditForm({ ...editForm, grade_level: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">{t('classes.subject_taught')} *</label>
                {(() => {
                  const trackSubjects = editForm.academic_track_id
                    ? allSubjects.filter(s => String(s.academic_track_id) === String(editForm.academic_track_id))
                    : allSubjects;
                  const availableSubjects = trackSubjects.length > 0 ? trackSubjects : allSubjects;
                  const filteredSubjects = availableSubjects.filter((sub) => {
                    if (!subjectSearch) return true;
                    const q = subjectSearch.toLowerCase();
                    return (
                      sub.name_ar?.toLowerCase().includes(q) ||
                      sub.name_en?.toLowerCase().includes(q) ||
                      sub.name_fr?.toLowerCase().includes(q) ||
                      sub.code?.toLowerCase().includes(q)
                    );
                  });
                  return (
                    <div className="relative">
                      <input
                        type="text"
                        required
                        value={subjectSearch}
                        onFocus={() => setIsSubjectDropdownOpen(true)}
                        onBlur={() => setTimeout(() => setIsSubjectDropdownOpen(false), 200)}
                        onChange={(e) => {
                          const value = e.target.value;
                          setSubjectSearch(value);
                          setIsSubjectDropdownOpen(true);
                          const q = value.trim().toLowerCase();
                          const matched = availableSubjects.find((s) =>
                            s.name_ar?.toLowerCase() === q ||
                            s.name_en?.toLowerCase() === q ||
                            s.name_fr?.toLowerCase() === q
                          );
                          setEditForm({ ...editForm, subject_id: matched ? String(matched.id) : '' });
                        }}
                        placeholder={t('classes.select_subject')}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                      />
                      {isSubjectDropdownOpen && (
                        <div className="absolute z-50 w-full mt-1 bg-white border border-slate-200 rounded-xl shadow-lg max-h-60 overflow-y-auto">
                          {filteredSubjects.map((sub) => {
                            const label = isRTL ? sub.name_ar : (sub.name_fr || sub.name_en || sub.name_ar);
                            return (
                              <div
                                key={sub.id}
                                onClick={() => {
                                  setSubjectSearch(label);
                                  setEditForm({ ...editForm, subject_id: String(sub.id) });
                                  setIsSubjectDropdownOpen(false);
                                }}
                                className="flex items-center justify-between p-2.5 hover:bg-slate-50 cursor-pointer border-b border-slate-100 last:border-0"
                              >
                                <span className="text-sm font-bold text-slate-700">{label}</span>
                                {sub.code && (
                                  <span className="text-[10px] font-mono font-bold text-slate-400">{sub.code}</span>
                                )}
                              </div>
                            );
                          })}
                          {filteredSubjects.length === 0 && (
                            <div className="p-3 text-xs text-slate-400 text-center">{t('classes.no_subjects_available')}</div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">{t('classes.section_label', 'Group N°')} *</label>
                <input
                  type="text"
                  required
                  value={editForm.section}
                  onChange={e => setEditForm({ ...editForm, section: e.target.value })}
                  placeholder={t('classes.section_placeholder', 'E.g., A, 1, 101')}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">{t('classes.max_capacity')}</label>
                <input
                  type="number"
                  value={editForm.capacity}
                  onChange={e => setEditForm({ ...editForm, capacity: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('classes.homeroom_teacher')}</label>
              <CustomSelect
                value={editForm.homeroom_teacher_id}
                onChange={e => setEditForm({ ...editForm, homeroom_teacher_id: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
              >
                <option value="">{t('classes.select_teacher')}</option>
                {teachers.map(tea => (
                  <option key={tea.id} value={tea.id}>{tea.first_name} {tea.last_name} ({tea.specialty})</option>
                ))}
              </CustomSelect>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">{t('groups.group_type')}</label>
                <CustomSelect
                  value={editForm.group_type}
                  onChange={e => setEditForm(prev => ({
                    ...prev,
                    group_type: e.target.value,
                    pricing_type: e.target.value === 'SESSION' && ['MONTH_BASED', 'BLOCK_HOURS', 'BLOCK_SESSIONS'].includes(prev.pricing_type) ? 'SESSION_BASED' : prev.pricing_type
                  }))}
                >
                  <option value="REGULAR">{t('groups.type_regular')}</option>
                  <option value="SESSION">{t('groups.type_session')}</option>
                </CustomSelect>
                <p className="text-[10px] text-slate-500 mt-1">{t(editForm.group_type === 'SESSION' ? 'groups.type_session_hint' : 'groups.type_regular_hint')}</p>
              </div>
              <label className="flex items-start gap-2 p-2.5 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer self-start">
                <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600"
                  checked={!!editForm.auto_billing} onChange={e => setEditForm({ ...editForm, auto_billing: e.target.checked })} />
                <span>
                  <span className="block font-bold text-slate-700">{t('groups.auto_billing')}</span>
                  <span className="block text-[10px] text-slate-500">{t('groups.auto_billing_hint')}</span>
                </span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">{t('classes.pricing_type')}</label>
                <CustomSelect
                  required
                  value={editForm.pricing_type}
                  onChange={e => handlePricingTypeChange(setEditForm, e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                >
                  {editForm.group_type !== 'SESSION' && <option value="MONTH_BASED">{t('classes.pricing_monthly')}</option>}
                  {editForm.group_type !== 'SESSION' && <option value="BLOCK_HOURS">{t('groups.pricing_block_hours')}</option>}
                  {editForm.group_type !== 'SESSION' && <option value="BLOCK_SESSIONS">{t('groups.pricing_block_sessions')}</option>}
                  <option value="SESSION_BASED">{t('classes.pricing_session')}</option>
                  <option value="HOUR_BASED">{t('classes.pricing_hourly')}</option>
                </CustomSelect>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">{t('classes.pricing_value')}</label>
                <AmountInput
                  required
                  value={editForm.pricing_value}
                  onChange={e => setEditForm({ ...editForm, pricing_value: Number(e.target.value) || 0 })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none font-mono"
                />
              </div>
            </div>
            {(editForm.pricing_type === 'BLOCK_HOURS' || editForm.pricing_type === 'BLOCK_SESSIONS') && (
              <div className="p-3 rounded-xl bg-sky-50 border border-sky-100">
                <label className="block font-bold text-slate-700 mb-1">
                  {t(editForm.pricing_type === 'BLOCK_HOURS' ? 'groups.block_size_hours' : 'groups.block_size_sessions')} *
                </label>
                <input type="number" min="0.5" step="0.5" required value={editForm.block_size ?? ''}
                  onChange={e => setEditForm(prev => ({ ...prev, block_size: e.target.value }))}
                  className="w-full sm:w-40 bg-white border border-slate-200 rounded-xl p-2.5 font-mono focus:ring-2 focus:ring-emerald-500 focus:outline-none" />
                <p className="text-[10px] text-slate-500 mt-1">{t('groups.block_hint')}</p>
              </div>
            )}

            {editForm.group_type !== 'SESSION' && (
            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('timetable.title')}</label>
              <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-50 p-3">
                <div className="grid grid-cols-[minmax(90px,110px)_minmax(0,1fr)_auto_minmax(0,1fr)_minmax(80px,120px)] items-center gap-2 px-2 pb-1">
                  <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">{t('timetable.day', 'Day')}</span>
                  <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider text-center">{t('common.start_time', 'Start Time')}</span>
                  <span className="w-2"></span>
                  <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider text-center">{t('common.end_time', 'End Time')}</span>
                  <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider text-center">{t('classes.room_name', 'Room')}</span>
                </div>
                {DAY_OPTIONS.map((day) => (
                  <div key={day} className="grid grid-cols-[minmax(90px,110px)_minmax(0,1fr)_auto_minmax(0,1fr)_minmax(80px,120px)] items-center gap-2 rounded-xl bg-white px-2 py-2 border border-slate-200">
                    <label className="flex items-center gap-2 text-[11px] font-bold text-slate-700 min-w-0">
                      <input
                        type="checkbox"
                        checked={!!daySchedule[day]?.enabled}
                        onChange={(e) => {
                          setDaySchedule((prev) => ({
                            ...prev,
                            [day]: {
                              ...prev[day],
                              enabled: e.target.checked,
                              start: e.target.checked && !prev[day]?.start ? '08:00' : prev[day]?.start || '08:00',
                              end: e.target.checked && !prev[day]?.end ? '09:00' : prev[day]?.end || '09:00'
                            }
                          }));
                        }}
                        className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                      <span className="truncate">{t(`timetable.days.${day}`)}</span>
                    </label>

                    <div className="flex items-center gap-1">
                      <TimeInput
                        value={daySchedule[day]?.start || '08:00'}
                        disabled={!daySchedule[day]?.enabled}
                        onChange={(e) => {
                          setDaySchedule((prev) => ({
                            ...prev,
                            [day]: { ...prev[day], start: e.target.value }
                          }));
                        }}
                        className="w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1.5 text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
                      />
                    </div>

                    <span className="text-center text-[10px] font-bold text-slate-500">-</span>

                    <div className="flex items-center gap-1">
                      <TimeInput
                        value={daySchedule[day]?.end || '09:00'}
                        disabled={!daySchedule[day]?.enabled}
                        onChange={(e) => {
                          setDaySchedule((prev) => ({
                            ...prev,
                            [day]: { ...prev[day], end: e.target.value }
                          }));
                        }}
                        className="w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1.5 text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
                      />
                    </div>

                    <div className="flex items-center gap-1">
                      <CustomSelect
                        value={daySchedule[day]?.room || ''}
                        disabled={!daySchedule[day]?.enabled}
                        onChange={(e) => {
                          setDaySchedule((prev) => ({
                            ...prev,
                            [day]: { ...prev[day], room: e.target.value }
                          }));
                        }}
                        className="w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1.5 text-slate-900 disabled:cursor-not-allowed disabled:opacity-50 text-[11px] focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                      >
                        <option value="">{t('classes.room_placeholder', 'Room...')}</option>
                        {rooms.map(r => (
                          <option key={r.id} value={r.name}>{r.name}</option>
                        ))}
                      </CustomSelect>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            )}

            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('common.status', 'Status')}</label>
              <CustomSelect
                value={editForm.status}
                onChange={e => setEditForm({ ...editForm, status: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
              >
                {getAllowedStatusOptions(editForm.status).map((status) => (
                  <option key={status} value={status}>{t(`classes.status_${status.toLowerCase()}`, status)}</option>
                ))}
              </CustomSelect>
            </div>

            <div className="flex justify-end gap-2 pt-4 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setIsEditModalOpen(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold transition-colors"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold shadow-md shadow-emerald-600/30 transition-all flex items-center gap-2"
              >
                <Save className="w-4 h-4" />
                {t('common.save')}
              </button>
            </div>
          </form>
        )}
      </Modal>

    </div>
  );
}
