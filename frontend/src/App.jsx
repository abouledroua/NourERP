import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { LanguageProvider } from './context/LanguageContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { SettingsProvider, useSettings } from './context/SettingsContext';
import { UIFeedbackProvider } from './context/UIFeedbackContext';

import Layout from './components/Layout';
import RequirePermission from './components/RequirePermission';
import ForcePasswordChange from './components/ForcePasswordChange';
import RequireAcademicYearModal from './components/RequireAcademicYearModal';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Students from './pages/Students';
import StudentDetails from './pages/StudentDetails';
import Guardians from './pages/Guardians';
import Classes from './pages/Classes';
import ClassDetails from './pages/ClassDetails';
import Teachers from './pages/Teachers';
import Timetable from './pages/Timetable';
import Grades from './pages/Grades';
import Attendance from './pages/Attendance';
import Finance from './pages/Finance';
import InventoryPOS from './pages/InventoryPOS';
import AuditLogs from './pages/AuditLogs';
import Settings from './pages/Settings';
import Rooms from './pages/Rooms';
import Announcements from './pages/Announcements';
import ParentLogin from './pages/ParentLogin';
import ParentPortal from './pages/ParentPortal';

function ProtectedRoute({ children }) {
  const { user, loading: authLoading } = useAuth();
  const { activeYear, loading: settingsLoading } = useSettings();

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="w-8 h-8 border-3 border-emerald-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  // Default or temporary password: nothing else until a new one is chosen
  if (user.must_change_password) {
    return <ForcePasswordChange />;
  }

  return (
    <>
      {!settingsLoading && !activeYear && <RequireAcademicYearModal />}
      {children}
    </>
  );
}

export default function App() {
  return (
    <LanguageProvider>
      <AuthProvider>
        <SettingsProvider>
          <UIFeedbackProvider>
            <BrowserRouter>
              <Routes>
                <Route path="/login" element={<Login />} />
                <Route path="/parent-login" element={<ParentLogin />} />
                <Route path="/parent" element={<ParentPortal />} />

                <Route path="/" element={
                  <ProtectedRoute>
                    <Layout />
                  </ProtectedRoute>
                }>
                  <Route index element={<RequirePermission perm="dashboard.view"><Dashboard /></RequirePermission>} />
                  <Route path="students" element={<RequirePermission perm="students.view"><Students /></RequirePermission>} />
                  <Route path="guardians" element={<RequirePermission perm="guardians.view"><Guardians /></RequirePermission>} />
                  <Route path="students/:id" element={<RequirePermission perm="students.view"><StudentDetails /></RequirePermission>} />
                  <Route path="classes" element={<RequirePermission perm="classes.view"><Classes /></RequirePermission>} />
                  <Route path="classes/:id" element={<RequirePermission perm="classes.view"><ClassDetails /></RequirePermission>} />
                  <Route path="rooms" element={<RequirePermission perm="rooms.view"><Rooms /></RequirePermission>} />
                  <Route path="teachers" element={<RequirePermission perm="teachers.view"><Teachers /></RequirePermission>} />
                  <Route path="timetable" element={<RequirePermission perm="timetable.view"><Timetable /></RequirePermission>} />
                  <Route path="grades" element={<RequirePermission perm="grades.view"><Grades /></RequirePermission>} />
                  <Route path="attendance" element={<RequirePermission perm="attendance.view"><Attendance /></RequirePermission>} />
                  <Route path="finance" element={<RequirePermission perm="finance.view"><Finance /></RequirePermission>} />
                  <Route path="inventory" element={<RequirePermission perm="pos.view"><InventoryPOS /></RequirePermission>} />
                  <Route path="announcements" element={<RequirePermission perm="announcements.view"><Announcements /></RequirePermission>} />
                  <Route path="audit-logs" element={<RequirePermission perm="audit.view"><AuditLogs /></RequirePermission>} />
                  <Route path="settings" element={<RequirePermission perm="settings.view"><Settings /></RequirePermission>} />
                </Route>

                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </BrowserRouter>
          </UIFeedbackProvider>
        </SettingsProvider>
      </AuthProvider>
    </LanguageProvider>
  );
}
