// Click a column header to sort a table's rows by that column (screens 768px and wider).
// Each click on the same header switches between ascending and descending; a new header
// starts ascending. Works for every <table> in the app, including ones rendered later.
//
// Opt out: className="no-sort" on the table (or a table whose rows React sorts itself,
// see useTableSort), or data-nosort on a <th>. Headers with no text or with a control
// (checkbox, button) are never sortable. A cell can give its own sort value with
// data-sort-value.
//
// The rows are moved in the DOM. When React re-renders the table (new data, filter),
// the sort is applied again, so the order holds.

export const MIN_WIDTH = 768;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// ---- values -------------------------------------------------------------------------
const EMPTY = new Set(['', '-', '—', '–', '/', 'N/A', 'n/a']);

function dateKey(s) {
  // DD/MM/YYYY [HH:MM]
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\D+(\d{1,2}):(\d{2}))?$/);
  if (m) return Number(m[3]) * 1e8 + Number(m[2]) * 1e6 + Number(m[1]) * 1e4 + Number(m[4] || 0) * 100 + Number(m[5] || 0);
  // YYYY-MM-DD [HH:MM]
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{1,2}):(\d{2}))?/);
  if (m) return Number(m[1]) * 1e8 + Number(m[2]) * 1e6 + Number(m[3]) * 1e4 + Number(m[4] || 0) * 100 + Number(m[5] || 0);
  // MM/YYYY (months)
  m = s.match(/^(\d{1,2})\/(\d{4})$/);
  if (m) return Number(m[2]) * 1e8 + Number(m[1]) * 1e6;
  // HH:MM (time)
  m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  return null;
}

function numberKey(s) {
  // "1 234,50 DA", "-12", "45 %", "45%", "3 h": spaces are thousands separators, comma is
  // decimal. A unit must follow a space (or be %), so codes like "3B" stay text.
  const m = s.match(/^([-+]?[\d\s   ]*\d(?:[.,]\d+)?)(?:\s*%|[\s ]+[^\d\s]{1,5})?$/);
  if (!m) return null;
  const t = m[1].replace(/[\s   ]/g, '');
  if (!/^[-+]?\d+(?:[.,]\d+)?$/.test(t)) return null;
  return Number(t.replace(',', '.'));
}

// Returns { kind: 'empty'|'date'|'number'|'text', v } for a cell / raw value.
export function sortValue(raw) {
  if (raw === null || raw === undefined) return { kind: 'empty', v: null };
  if (typeof raw === 'number') return Number.isFinite(raw) ? { kind: 'number', v: raw } : { kind: 'empty', v: null };
  if (typeof raw === 'boolean') return { kind: 'number', v: raw ? 1 : 0 };
  const s = String(raw).replace(/\s+/g, ' ').trim();
  if (EMPTY.has(s)) return { kind: 'empty', v: null };
  const d = dateKey(s);
  if (d !== null) return { kind: 'date', v: d };
  const n = numberKey(s);
  if (n !== null) return { kind: 'number', v: n };
  return { kind: 'text', v: s };
}

// Compares two sortValue results. Empty values always go last, whatever the direction.
export function compareValues(a, b, dir) {
  if (a.kind === 'empty' || b.kind === 'empty') {
    if (a.kind === b.kind) return 0;
    return a.kind === 'empty' ? 1 : -1;
  }
  let r;
  if (a.kind === b.kind && a.kind !== 'text') r = a.v - b.v;
  else if (a.kind !== 'text' && b.kind !== 'text') r = a.v - b.v;
  else r = collator.compare(String(a.v), String(b.v));
  return dir === 'desc' ? -r : r;
}

// ---- DOM tables -----------------------------------------------------------------------
const state = new WeakMap(); // table -> { col, dir, label }
const sortedTables = new Set();

function headRow(table) {
  return table.tHead?.rows[table.tHead.rows.length - 1] || null;
}

function columnCount(row) {
  let n = 0;
  for (const c of row.cells) n += c.colSpan || 1;
  return n;
}

// The first column index covered by a header cell.
function columnOf(th) {
  let col = 0;
  for (const c of th.parentElement.cells) {
    if (c === th) return col;
    col += c.colSpan || 1;
  }
  return -1;
}

function headerAt(row, col) {
  let i = 0;
  for (const c of row.cells) {
    const span = c.colSpan || 1;
    if (col >= i && col < i + span) return c;
    i += span;
  }
  return null;
}

function cellAt(row, col) {
  return headerAt(row, col);
}

function headerText(th) {
  return (th.textContent || '').replace(/\s+/g, ' ').trim();
}

function isSortableHeader(th) {
  if (!th || th.tagName !== 'TH' || th.hasAttribute('data-nosort')) return false;
  const table = th.closest('table');
  if (!table || table.classList.contains('no-sort') || !table.tHead?.contains(th)) return false;
  if (th.parentElement !== headRow(table)) return false;
  if (th.querySelector('input, select, button, textarea')) return false;
  if (headerText(th) === '') return false;
  return !isButtonsOnlyColumn(table, columnOf(th));
}

// A column whose cells have no text (only buttons / icons), such as "Actions".
function isButtonsOnlyColumn(table, col) {
  const hr = headRow(table);
  const cols = columnCount(hr);
  let seen = 0;
  for (const body of table.tBodies) {
    for (const row of body.rows) {
      if (columnCount(row) !== cols || row.cells.length === 1) continue;
      const cell = cellAt(row, col);
      if (!cell) continue;
      if (cell.hasAttribute('data-sort-value') || (cell.textContent || '').trim() !== '') return false;
      if (++seen >= 5) return true;
    }
  }
  return seen > 0;
}

function cellValue(cell) {
  if (!cell) return { kind: 'empty', v: null };
  if (cell.hasAttribute('data-sort-value')) return sortValue(cell.getAttribute('data-sort-value'));
  const field = cell.querySelector('input:not([type=checkbox]):not([type=radio]):not([type=hidden]), select, textarea');
  if (field) {
    const v = field.tagName === 'SELECT' ? field.options[field.selectedIndex]?.text : field.value;
    return sortValue(v);
  }
  return sortValue(cell.textContent);
}

// Groups rows: a full row (all columns) starts a group, narrower or full-width-single-cell
// rows that follow (details, sub rows) stay attached to it. Rows before the first full row
// stay at the top, unsorted.
function rowGroups(body, cols) {
  const head = [];
  const groups = [];
  for (const row of body.rows) {
    const single = row.cells.length === 1 && (row.cells[0].colSpan || 1) > 1;
    const main = !single && columnCount(row) === cols;
    if (main) groups.push([row]);
    else if (groups.length) groups[groups.length - 1].push(row);
    else head.push(row);
  }
  return { head, groups };
}

function sortTable(table) {
  const st = state.get(table);
  const hr = headRow(table);
  if (!st || !hr || !table.isConnected) { sortedTables.delete(table); return; }
  const th = headerAt(hr, st.col);
  // the columns changed: forget the sort
  if (!th || headerText(th) !== st.label) {
    state.delete(table);
    sortedTables.delete(table);
    for (const c of hr.cells) c.removeAttribute('data-sort-dir');
    return;
  }
  for (const c of hr.cells) {
    if (c === th) { if (c.getAttribute('data-sort-dir') !== st.dir) c.setAttribute('data-sort-dir', st.dir); }
    else if (c.hasAttribute('data-sort-dir')) c.removeAttribute('data-sort-dir');
  }
  const cols = columnCount(hr);
  for (const body of table.tBodies) {
    const { head, groups } = rowGroups(body, cols);
    if (groups.length < 2) continue;
    const keyed = groups.map((g, i) => ({ g, i, v: cellValue(cellAt(g[0], st.col)) }));
    keyed.sort((a, b) => compareValues(a.v, b.v, st.dir) || a.i - b.i);
    const wanted = [...head, ...keyed.flatMap((k) => k.g)];
    const current = Array.from(body.rows);
    if (wanted.every((r, i) => r === current[i])) continue; // already in order
    for (const r of wanted) body.appendChild(r);
  }
}

function onClick(e) {
  if (window.innerWidth < MIN_WIDTH) return;
  const th = e.target.closest?.('th');
  if (!isSortableHeader(th)) return;
  const control = e.target.closest('a, button, input, select, textarea, label');
  if (control && th.contains(control)) return;
  const table = th.closest('table');
  const col = columnOf(th);
  const prev = state.get(table);
  const dir = prev && prev.col === col && prev.dir === 'asc' ? 'desc' : 'asc';
  state.set(table, { col, dir, label: headerText(th) });
  sortedTables.add(table);
  sortTable(table);
}

// Marks sortable headers so the CSS can show the pointer and the arrows.
function markHeaders() {
  document.querySelectorAll('table:not(.no-sort) > thead > tr:last-child > th').forEach((th) => {
    const ok = isSortableHeader(th);
    if (ok !== th.hasAttribute('data-sortable')) th.toggleAttribute('data-sortable', ok);
  });
}

let scheduled = false;
function refresh() {
  scheduled = false;
  markHeaders();
  for (const t of [...sortedTables]) sortTable(t);
}

export function installSortableTables() {
  if (typeof window === 'undefined' || window.__stInstalled) return;
  window.__stInstalled = true;
  document.addEventListener('click', onClick);
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(refresh);
  };
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, characterData: true });
  schedule();
}
