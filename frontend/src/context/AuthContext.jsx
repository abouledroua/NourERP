import React, { createContext, useContext, useState, useEffect } from 'react';
import api, { getWorkstationName, setWorkstationName, getWorkstationFingerprint, syncDeviceIdentity } from '../utils/api';

const AuthContext = createContext();

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => {
    try {
      const saved = localStorage.getItem('alnour_user');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [token, setToken] = useState(() => localStorage.getItem('alnour_token') || null);
  const [loading, setLoading] = useState(true);
  const [workstationNameState, setWorkstationNameState] = useState(() => getWorkstationName());

  useEffect(() => {
    // Initial sync of device identity with server (handles cross-browser resolution)
    syncDeviceIdentity().then(info => {
      if (info && info.workstationName) {
        setWorkstationNameState(info.workstationName);
      }
    });

    async function verifySession() {
      if (token) {
        try {
          const res = await api.get('/auth/profile');
          if (res.success && res.user) {
            setUser(res.user);
            localStorage.setItem('alnour_user', JSON.stringify(res.user));
          }
        } catch (err) {
          console.warn('[AUTH] Session verification failed, clearing auth:', err.message);
          setUser(null);
          setToken(null);
          localStorage.removeItem('alnour_token');
          localStorage.removeItem('alnour_user');
        }
      }
      setLoading(false);
    }
    verifySession();
  }, [token]);

  const updateWorkstation = (name) => {
    setWorkstationName(name);
    setWorkstationNameState(name);
  };

  const login = async (username, password) => {
    const res = await api.post('/auth/login', { username, password });
    if (res.success && res.token) {
      setToken(res.token);
      setUser(res.user);
      localStorage.setItem('alnour_token', res.token);
      localStorage.setItem('alnour_user', JSON.stringify(res.user));
      if (res.workstationName) {
        updateWorkstation(res.workstationName);
      }
      return res;
    }
    throw new Error(res.message || 'Login failed');
  };

  // Keep permissions live: the server pushes "access-changed" (Server-Sent Events)
  // when an administrator edits this user. A focus refresh, a refresh after any
  // "forbidden" response and a slow poll cover dropped connections.
  useEffect(() => {
    if (!token) return;
    let disposed = false;

    const refresh = async () => {
      try {
        const res = await api.get('/auth/profile');
        if (disposed || !res.success || !res.user) return;
        if (res.user.status && res.user.status !== 'ACTIVE') {
          logout();
          return;
        }
        setUser(prev => {
          const same = prev && JSON.stringify(prev) === JSON.stringify(res.user);
          if (!same) localStorage.setItem('alnour_user', JSON.stringify(res.user));
          return same ? prev : res.user;
        });
      } catch { /* a 401 is handled by the api helper */ }
    };

    let source = null;
    if (typeof EventSource !== 'undefined') {
      source = new EventSource(`/api/auth/events?token=${encodeURIComponent(token)}`);
      source.addEventListener('access-changed', refresh);
      source.addEventListener('ready', refresh); // also catches changes missed while disconnected
    }

    window.addEventListener('focus', refresh);
    window.addEventListener('alnour:access-denied', refresh);
    const poll = setInterval(refresh, 30000);

    return () => {
      disposed = true;
      if (source) source.close();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('alnour:access-denied', refresh);
      clearInterval(poll);
    };
  }, [token]);

  // Re-read the profile now (e.g. right after changing the password)
  const refreshProfile = async () => {
    const res = await api.get('/auth/profile');
    if (res.success && res.user) {
      setUser(res.user);
      localStorage.setItem('alnour_user', JSON.stringify(res.user));
    }
    return res.user;
  };

  const isSuperAdmin = user?.role === 'SUPER_ADMIN';

  // can('students.create') or can(['finance.view', 'teachers.pay']) => true if ANY is granted.
  // While permissions are still unknown (old cached session), allow and let the server decide.
  const can = (perm) => {
    if (!user) return false;
    if (isSuperAdmin || !Array.isArray(user.permissions)) return true;
    const list = Array.isArray(perm) ? perm : [perm];
    return list.some(p => user.permissions.includes(p));
  };

  const logout = () => {
    // clear the photo session cookie on the server (best effort)
    fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    setUser(null);
    setToken(null);
    localStorage.removeItem('alnour_token');
    localStorage.removeItem('alnour_user');
    window.location.href = '/login';
  };

  return (
    <AuthContext.Provider value={{ 
      user, 
      token, 
      loading, 
      login, 
      logout, 
      workstationName: workstationNameState, 
      updateWorkstation,
      can,
      refreshProfile,
      isSuperAdmin,
      deviceKey: getWorkstationFingerprint() 
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
