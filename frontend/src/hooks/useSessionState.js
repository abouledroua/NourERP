import { useEffect, useState } from 'react';

// Like useState, but the value is kept in sessionStorage: it survives leaving the page and
// coming back (e.g. open a group, then Back), and is cleared when the app/tab is closed.
// With no key it is a plain useState.
export default function useSessionState(key, initial) {
  const [value, setValue] = useState(() => {
    if (!key) return initial;
    try {
      const raw = sessionStorage.getItem(key);
      return raw === null ? initial : JSON.parse(raw);
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    if (!key) return;
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage full or blocked: keep working without it */
    }
  }, [key, value]);
  return [value, setValue];
}
