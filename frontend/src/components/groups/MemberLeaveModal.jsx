import React, { useEffect, useState } from 'react';
import { ArrowRightLeft, UserMinus } from 'lucide-react';
import api from '../../utils/api';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/UIFeedbackContext';
import Modal from '../Modal';
import CustomSelect from '../CustomSelect';
import DateInput from '../DateInput';
import { LEAVE_REASONS, todayStr } from './groupUtils';

// Stop a student in a group, or transfer them to another group. The student stays in the
// group's list (greyed) with the date and the reason.
export default function MemberLeaveModal({ isOpen, onClose, mode = 'stop', classId, className = '', student, onDone }) {
  const { t } = useLanguage();
  const toast = useToast();
  const [form, setForm] = useState({ date: todayStr(), reason: '', note: '', to_class_id: '' });
  const [groups, setGroups] = useState([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setForm({ date: todayStr(), reason: '', note: '', to_class_id: '' });
    if (mode === 'transfer') {
      api.get('/classes').then((res) => {
        if (res.success) setGroups(res.data.filter((c) => String(c.id) !== String(classId) && ['ACTIVE', 'PENDING'].includes(c.status)));
      }).catch(() => {});
    }
  }, [isOpen, mode, classId]);

  const submit = async (e) => {
    e.preventDefault();
    if (!form.reason) { toast.warning(t('groups.reason_required')); return; }
    if (form.reason === 'OTHER' && !form.note.trim()) { toast.warning(t('groups.note_required')); return; }
    if (mode === 'transfer' && !form.to_class_id) { toast.warning(t('groups.target_required')); return; }
    try {
      setSaving(true);
      const url = `/classes/${classId}/members/${student.id}/${mode === 'transfer' ? 'transfer' : 'stop'}`;
      const res = await api.post(url, form);
      if (res.success) {
        toast.success(res.message);
        onClose();
        onDone?.();
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const isTransfer = mode === 'transfer';
  return (
    <Modal isOpen={isOpen} onClose={onClose} title={isTransfer ? t('groups.transfer_title') : t('groups.stop_title')} maxWidth="max-w-lg">
      <form onSubmit={submit} className="space-y-4 text-xs pb-24">
        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
          <div className="font-bold text-slate-800 text-sm">{student?.name}</div>
          {className && <div className="text-slate-500 mt-0.5">{className}</div>}
          <p className="text-slate-500 mt-2">{t('groups.leave_kept_hint')}</p>
        </div>

        {isTransfer && (
          <div>
            <label className="block font-bold text-slate-700 mb-1">{t('groups.target_group')} *</label>
            <CustomSelect searchable value={form.to_class_id} onChange={(e) => setForm({ ...form, to_class_id: e.target.value })}>
              <option value="">{t('groups.choose_group')}</option>
              {groups.map((c) => (
                <option key={c.id} value={c.id} data-search={`${c.name} ${c.matricule || ''}`}>
                  {c.name} {c.matricule ? `(${c.matricule})` : ''}
                </option>
              ))}
            </CustomSelect>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block font-bold text-slate-700 mb-1">{t('groups.leave_date')} *</label>
            <DateInput required value={form.date} max={todayStr()} onChange={(e) => setForm({ ...form, date: e.target.value })}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5" />
          </div>
          <div>
            <label className="block font-bold text-slate-700 mb-1">{t('groups.reason')} *</label>
            <CustomSelect value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })}>
              <option value="">{t('groups.choose_reason')}</option>
              {LEAVE_REASONS.map((r) => <option key={r} value={r}>{t(`groups.reason_${r}`)}</option>)}
            </CustomSelect>
          </div>
        </div>

        <div>
          <label className="block font-bold text-slate-700 mb-1">
            {t('groups.note')}{form.reason === 'OTHER' ? ' *' : ''}
          </label>
          <textarea rows="2" value={form.note} maxLength={255} onChange={(e) => setForm({ ...form, note: e.target.value })}
            className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:ring-2 focus:ring-emerald-500 focus:outline-none" />
        </div>

        <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={saving} className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold">
            {t('common.cancel')}
          </button>
          <button type="submit" disabled={saving}
            className={`px-5 py-2 text-white rounded-xl font-bold flex items-center gap-2 disabled:opacity-50 ${isTransfer ? 'bg-amber-600 hover:bg-amber-700' : 'bg-rose-600 hover:bg-rose-700'}`}>
            {isTransfer ? <ArrowRightLeft className="w-4 h-4" /> : <UserMinus className="w-4 h-4" />}
            {saving ? t('common.saving', '...') : (isTransfer ? t('groups.confirm_transfer') : t('groups.confirm_stop'))}
          </button>
        </div>
      </form>
    </Modal>
  );
}
