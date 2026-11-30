// Turns every <table> into a card list on phones (see `.rt` rules in index.css).
// It copies each column header into the cells' data-label so the CSS can show
// "Label: value" rows. Works for tables rendered later, too (MutationObserver).
// Opt out with className="no-card" on the table.

function headerLabels(table) {
  const headRow = table.tHead?.rows[table.tHead.rows.length - 1];
  if (!headRow) return null;
  const labels = [];
  for (const th of headRow.cells) {
    const text = (th.getAttribute('data-label') ?? th.textContent ?? '').replace(/\s+/g, ' ').trim();
    const span = th.colSpan || 1;
    for (let i = 0; i < span; i++) labels.push(text);
  }
  return labels;
}

function labelTable(table) {
  if (table.classList.contains('no-card')) return;
  const labels = headerLabels(table);
  if (!labels) return;
  if (!table.classList.contains('rt')) table.classList.add('rt');

  for (const body of table.tBodies) {
    for (const row of body.rows) {
      let col = 0;
      for (const cell of row.cells) {
        const span = cell.colSpan || 1;
        if (span >= labels.length && labels.length > 1) {
          cell.setAttribute('data-full', '');           // "no data" / section rows
        } else if (!cell.hasAttribute('data-label-own')) {
          const label = labels[col] || '';
          if (cell.getAttribute('data-label') !== label) cell.setAttribute('data-label', label);
        }
        col += span;
      }
    }
  }
}

let scheduled = false;
function labelAll() {
  scheduled = false;
  document.querySelectorAll('table').forEach(labelTable);
}

export function installResponsiveTables() {
  if (typeof window === 'undefined' || window.__rtInstalled) return;
  window.__rtInstalled = true;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(labelAll);
  };
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, characterData: true });
  schedule();
}
