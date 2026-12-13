import { useCallback, useMemo } from 'react';
import useSessionState from './useSessionState';
import { MIN_WIDTH, compareValues, sortValue } from '../utils/sortableTables';

// Sorting for a table whose list React pages itself (so the whole list is sorted,
// not only the page on screen). Give the table className="no-sort" so the global
// sorter leaves it alone, then:
//
//   const { sorted, headerProps } = useTableSort(list, {
//     name: (s) => `${s.last_name} ${s.first_name}`,
//     balance: 'balance',            // a field name works too
//   });
//   <th {...headerProps('name')}>Name</th>
//   ...paginate `sorted` instead of `list`
//
// Each click on a header switches ascending / descending (screens 768px and wider).
// storageKey (optional) keeps the chosen sort for the session, like the list's filters.
export default function useTableSort(list, columns, storageKey) {
  const [sort, setSort] = useSessionState(storageKey, null); // { key, dir }

  const sorted = useMemo(() => {
    if (!sort || !Array.isArray(list)) return list;
    const get = columns[sort.key];
    if (!get) return list;
    const pick = typeof get === 'function' ? get : (row) => row?.[get];
    return list
      .map((row, i) => ({ row, i, v: sortValue(pick(row)) }))
      .sort((a, b) => compareValues(a.v, b.v, sort.dir) || a.i - b.i)
      .map((x) => x.row);
    // columns is a fresh object each render: the key decides
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, sort]);

  const toggle = useCallback((key) => {
    if (window.innerWidth < MIN_WIDTH) return;
    setSort((s) => ({ key, dir: s && s.key === key && s.dir === 'asc' ? 'desc' : 'asc' }));
  }, []);

  const headerProps = useCallback((key) => ({
    onClick: () => toggle(key),
    'data-sortable': '',
    'data-sort-dir': sort?.key === key ? sort.dir : undefined,
  }), [sort, toggle]);

  return { sorted, sort, headerProps };
}
