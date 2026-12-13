import { useState } from 'react';

export const PAGE_SIZE_OPTIONS = [10, 20, 50];

// Number of rows per page for one list, remembered on this computer (localStorage)
// so the list opens with the same choice next time.
export default function usePageSize(storageKey, fallback = 20) {
  const [size, setSize] = useState(() => {
    const saved = Number(localStorage.getItem(storageKey));
    return PAGE_SIZE_OPTIONS.includes(saved) ? saved : fallback;
  });
  const change = (n) => {
    setSize(n);
    localStorage.setItem(storageKey, String(n));
  };
  return [size, change];
}
