import type { PayPeriod, PayRow, SummaryPayState } from "./summaryPayTypes";

// A visible row represents one person's days in one unit for the current
// month. Keep source files and the original card available for restoration.
export function removePayRow(state: SummaryPayState, row: PayRow, unit: string): SummaryPayState {
  const month = state.month;
  const monthRows = state.removedRows?.[month] ?? {};
  const existing = monthRows[row.id] ?? [];
  const active = row.cells.filter((cell) => cell.active);
  if (!row.cells[0]?.date.startsWith(month + "-") || existing.includes(unit)
    || !(active.length ? active.some((cell) => cell.unit === unit) : row.unit === unit)) {
    throw new Error("Рядок виплат змінився. Відкрийте його повторно.");
  }
  return { ...state, removedRows: { ...state.removedRows, [month]: { ...monthRows, [row.id]: [...existing, unit] } } };
}

export function restorePayRow(state: SummaryPayState, id: string, unit: string): SummaryPayState {
  const removedRows = { ...state.removedRows };
  const monthRows = { ...removedRows[state.month] };
  if (!monthRows[id]?.includes(unit)) return state;
  monthRows[id] = monthRows[id].filter((name) => name !== unit);
  if (!monthRows[id].length) delete monthRows[id];
  if (Object.keys(monthRows).length) removedRows[state.month] = monthRows;
  else delete removedRows[state.month];
  const next = { ...state };
  if (Object.keys(removedRows).length) next.removedRows = removedRows;
  else delete next.removedRows;
  return next;
}

export function visiblePayRow(row: PayRow, removed?: string[]): PayRow | undefined {
  if (!removed?.length) return row;
  const units = new Set(removed);
  const retained = row.cells.filter((cell) => cell.active && !units.has(cell.unit));
  if (!retained.length) {
    if (units.has(row.unit) || row.cells.some((cell) => cell.active)) return;
    return row;
  }
  // Keep the calendar aligned to the month. Omitted days may not contribute
  // to headers, report totals or a subsequent full-card JSON export.
  const cells = row.cells.map((cell) => units.has(cell.unit)
    ? { date: cell.date, active: false, unit: cell.unit, removed: true, pbd: [] }
    : cell);
  const servicePeriods: PayPeriod[] = [];
  cells.forEach((cell, i) => {
    if (!cell.active) return;
    if (!cells[i - 1]?.active) servicePeriods.push({ from: cell.date });
    servicePeriods[servicePeriods.length - 1].through = cell.date;
  });
  return { ...row, cells, unit: retained.at(-1)!.unit, servicePeriods,
    unitPeriods: row.unitPeriods?.filter((period) => !units.has(period.unit)) };
}

// A removed last member should not leave a spurious crew in the unit picker
// or in a batch of separate reports. Keep all other configured units.
export function visiblePayUnits(units: string[], rows: PayRow[], removed?: Record<string, string[]>) {
  if (!removed) return units;
  const empty = new Set(Object.values(removed).flat());
  for (const row of rows) {
    empty.delete(row.unit);
    for (const cell of row.cells) if (cell.active) empty.delete(cell.unit);
    if (!empty.size) break;
  }
  return units.filter((unit) => !empty.has(unit));
}
