import React, { useRef, useState } from 'react';
import { X, Printer } from 'lucide-react';
import ar from '../i18n/ar.json';
import fr from '../i18n/fr.json';
import en from '../i18n/en.json';
import { useLanguage } from '../context/LanguageContext';
import { useSettings } from '../context/SettingsContext';
import { formatDate } from '../utils/formatters';
import { printElement } from '../utils/printElement';

const DICT = { ar, fr, en };
const LANGS = [
  { code: 'ar', label: 'العربية' },
  { code: 'fr', label: 'Français' },
  { code: 'en', label: 'English' }
];

const pick = (obj, base, lang) => obj?.[`${base}_${lang}`] || obj?.[`${base}_fr`] || obj?.[`${base}_en`] || obj?.[`${base}_ar`] || '';

function Field({ label, value, mono, wide }) {
  return (
    <div className={`flex items-baseline gap-2 border-b border-dotted border-slate-300 py-1 ${wide ? 'col-span-2' : ''}`}>
      <span className="text-[10.5px] font-bold text-slate-500 shrink-0">{label}</span>
      <span className={`text-[12px] font-semibold text-slate-900 flex-1 min-w-0 break-words ${mono ? 'font-mono' : ''}`}>
        <bdi>{value || ' '}</bdi>
      </span>
    </div>
  );
}

function Section({ title, children }) {
  return (
    <section className="mt-3 break-inside-avoid">
      <h3 className="text-[12px] font-black text-white bg-emerald-700 rounded-md px-2.5 py-1 mb-2 inline-block">{title}</h3>
      {children}
    </section>
  );
}

// Printable enrollment form ("Fiche d'inscription") for one student in one group.
export default function EnrollmentFormModal({ student, enrollment, guardians = [], onClose }) {
  const { lang: uiLang, t } = useLanguage();
  const { settings } = useSettings();
  const [lang, setLang] = useState(['ar', 'fr', 'en'].includes(uiLang) ? uiLang : 'ar');
  const sheetRef = useRef(null);

  const L = DICT[lang].enroll_form;
  const dir = lang === 'ar' ? 'rtl' : 'ltr';
  const currency = settings.currency || 'DA';

  const schoolName = pick(settings, 'school_name', lang) || settings.school_name_ar;
  const nameAr = `${student.last_name_ar || ''} ${student.first_name_ar || ''}`.trim();
  const nameLatin = `${student.last_name_en || ''} ${student.first_name_en || ''}`.trim();
  const primaryName = lang === 'ar' ? (nameAr || nameLatin) : (nameLatin || nameAr);
  const sameText = (a, b) => (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();
  const secondaryNameRaw = lang === 'ar' ? nameLatin : nameAr;
  const secondaryName = sameText(secondaryNameRaw, primaryName) ? '' : secondaryNameRaw;
  const showArabicSchoolName = lang !== 'ar' && settings.school_name_ar && !sameText(settings.school_name_ar, schoolName);

  const priceUnit = { MONTH_BASED: L.per_month, SESSION_BASED: L.per_session, HOUR_BASED: L.per_hour }[enrollment.pricing_type] || '';
  const fee = Number(enrollment.pricing_value) > 0
    ? `${Number(enrollment.pricing_value).toLocaleString('fr-FR', { minimumFractionDigits: 2 })} ${currency}${priceUnit ? ` / ${priceUnit}` : ''}`
    : '';

  const relLabel = (r) => L[`rel_${String(r || '').toLowerCase()}`] || r || '';
  const guardianRows = guardians.length > 0 ? guardians : [{}, {}]; // blank lines to fill by hand
  const refNo = [student.matricule, enrollment.class_matricule].filter(Boolean).join(' / ');
  const medical = [student.blood_group && `${L.blood_group}: ${student.blood_group}`, student.maladies, student.medical_notes].filter(Boolean).join(' — ');

  const handlePrint = () => {
    printElement(sheetRef.current, { title: `${L.title} - ${primaryName}`, lang, dir });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-sm">
      <div className="bg-slate-100 rounded-3xl w-full max-w-4xl shadow-2xl flex flex-col max-h-[95vh] overflow-hidden">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-white border-b border-slate-200">
          <h3 className="font-black text-slate-900 flex items-center gap-2">
            <Printer className="w-5 h-5 text-emerald-600" />
            {t('enroll_form.button')}
          </h3>
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-slate-500 hidden sm:inline">{t('enroll_form.print_language')}</span>
            <div className="flex bg-slate-100 rounded-xl p-1 text-xs font-bold">
              {LANGS.map(l => (
                <button key={l.code} type="button" onClick={() => setLang(l.code)}
                  className={`px-3 py-1.5 rounded-lg transition-all ${lang === l.code ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:bg-white'}`}>
                  {l.label}
                </button>
              ))}
            </div>
            <button type="button" onClick={handlePrint}
              className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-600/30">
              <Printer className="w-4 h-4" />
              {t('enroll_form.print')}
            </button>
            <button type="button" onClick={onClose} className="p-2 text-slate-400 hover:text-slate-700">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* A4 preview */}
        <div className="overflow-auto p-3 sm:p-6">
          <div ref={sheetRef} dir={dir} lang={lang}
            className="enroll-sheet bg-white mx-auto shadow-lg w-full max-w-[210mm] min-h-[297mm] p-[10mm] text-slate-900 font-sans flex flex-col"
            style={{ boxSizing: 'border-box' }}>

            {/* Header */}
            <div className="flex items-start justify-between gap-4 pb-3 border-b-2 border-emerald-700">
              <div className="min-w-0">
                <h1 className="text-[18px] font-black text-emerald-800 leading-tight">{schoolName}</h1>
                {showArabicSchoolName && (
                  <p className="text-[12px] font-bold text-slate-600" dir="rtl">{settings.school_name_ar}</p>
                )}
                <p className="text-[10.5px] text-slate-600 mt-1">
                  {[settings.school_address, settings.school_phone, settings.school_email].filter(Boolean).join(' • ')}
                </p>
              </div>
              <div className="text-end shrink-0">
                <div className="text-[10px] text-slate-500">{L.ref_no}</div>
                <div className="font-mono text-[12px] font-bold">{refNo || '—'}</div>
                <div className="text-[10px] text-slate-500 mt-1">{L.print_date}: {formatDate(new Date().toISOString())}</div>
              </div>
            </div>

            <div className="text-center my-2.5">
              <h2 className="text-[22px] font-black tracking-wide">{L.title}</h2>
              <p className="text-[12px] font-bold text-slate-600">
                {L.academic_year}: {enrollment.academic_year_name || '—'}
              </p>
            </div>

            {/* Student */}
            <Section title={L.section_student}>
              <div className="flex gap-4">
                <div className="grid grid-cols-2 gap-x-6 flex-1 min-w-0">
                  <Field label={L.full_name} value={primaryName} wide />
                  {secondaryName && <Field label={lang === 'ar' ? L.full_name_latin : L.full_name_arabic} value={secondaryName} wide />}
                  <Field label={L.matricule} value={student.matricule} mono />
                  <Field label={L.gender} value={student.gender === 'FEMALE' ? L.female : student.gender === 'MALE' ? L.male : ''} />
                  <Field label={L.birth_date} value={student.birth_date ? formatDate(student.birth_date) : ''} />
                  <Field label={L.birth_place} value={student.birth_place} />
                  <Field label={L.national_id} value={student.national_id} mono />
                  <Field label={L.phone} value={student.phone} mono />
                  <Field label={L.address} value={student.address} wide />
                  {student.email && <Field label={L.email} value={student.email} wide />}
                </div>
                <div className="w-[30mm] h-[38mm] border-2 border-dashed border-slate-300 rounded-lg flex items-center justify-center overflow-hidden shrink-0">
                  {student.photo_url
                    ? <img src={student.photo_url} alt="" className="w-full h-full object-cover" />
                    : <span className="text-[10px] text-slate-400 text-center px-1">{L.photo}</span>}
                </div>
              </div>
            </Section>

            {/* Group */}
            <Section title={L.section_group}>
              <div className="grid grid-cols-2 gap-x-6">
                <Field label={L.group} value={enrollment.class_name || enrollment.name} wide />
                <Field label={L.group_code} value={enrollment.class_matricule} mono />
                <Field label={L.track} value={pick(enrollment, 'track_name', lang)} />
                <Field label={L.level} value={enrollment.grade_level} />
                <Field label={L.subject} value={pick(enrollment, 'subject_name', lang)} />
                <Field label={L.teacher} value={enrollment.homeroom_teacher_name} />
                <Field label={L.classroom} value={enrollment.classroom} />
                <Field label={L.enrollment_date} value={enrollment.enrolled_at ? formatDate(enrollment.enrolled_at) : ''} />
                <Field label={L.roll_number} value={enrollment.roll_number} mono />
                <Field label={L.fee} value={fee} wide />
                {enrollment.schedule_info && <Field label={L.schedule} value={enrollment.schedule_info} wide />}
              </div>
            </Section>

            {/* Guardians */}
            <Section title={L.section_guardians}>
              <table className="no-card w-full text-[11px] border-collapse">
                <thead>
                  <tr className="bg-slate-100">
                    {[L.guardian_name, L.relationship, L.phone, L.job, L.nin].map(h => (
                      <th key={h} className="border border-slate-300 px-2 py-1.5 text-start font-bold">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {guardianRows.map((g, i) => (
                    <tr key={g.id || `blank-${i}`}>
                      <td className="border border-slate-300 px-2 py-2.5 font-semibold">{g.name || ''}</td>
                      <td className="border border-slate-300 px-2 py-2.5">{relLabel(g.relationship)}</td>
                      <td className="border border-slate-300 px-2 py-2.5 font-mono">{g.phone || ''}</td>
                      <td className="border border-slate-300 px-2 py-2.5">{g.job || ''}</td>
                      <td className="border border-slate-300 px-2 py-2.5 font-mono">{g.nin || ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>

            {/* Medical */}
            <Section title={L.section_medical}>
              <div className="min-h-[10mm] border border-slate-300 rounded-md p-2 text-[11px]">{medical || ' '}</div>
            </Section>

            {/* Commitment */}
            <Section title={L.section_commitment}>
              <p className="text-[11px] leading-relaxed text-slate-700 text-justify">{L.commitment_text}</p>
            </Section>

            {/* Signatures */}
            <div className="mt-auto pt-4 grid grid-cols-2 gap-x-8 gap-y-2 break-inside-avoid">
              <div className="text-center">
                <div className="text-[11px] font-bold">{L.sign_guardian}</div>
                <div className="h-[15mm] border-b border-slate-400 mt-1" />
              </div>
              <div className="text-center">
                <div className="text-[11px] font-bold">{L.sign_admin}</div>
                <div className="h-[15mm] border-b border-slate-400 mt-1" />
              </div>
              <p className="col-span-2 text-[10.5px] text-slate-600">
                {L.done_at} ........................ {L.on_date} ......../......../............
              </p>
            </div>

            {settings.print_receipt_footer && (
              <div dir="auto" className="mt-3 pt-2 border-t border-slate-200 text-center text-[10px] text-slate-500">
                {settings.print_receipt_footer}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
