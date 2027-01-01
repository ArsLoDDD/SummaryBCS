import { safeFilePart } from "./bcsFileName";
import { displayCrewDate } from "./crewRegister";
import { blankPaymentParameters, paymentDays, type PaymentDayChoice, type PaymentStatus } from "./paymentsModel";
import { commandGroups, commandHeader, commandRoutes, reportKey, type CommandGroup, type CommandScope } from "./summaryPayCommand";
import type { PaySourceIndex } from "./summaryPayModel";
import { payPersonId } from "./summaryPayStorage";
import { defaultApprovals, fillReportText, reportPhrases } from "./summaryPayText";
import { buildPayPeriods, sanctionCovers } from "./summaryPayPeriods";
import type { PayApproval, PayReportHeader, PayReportSetup, PayRow, SummaryPayState } from "./summaryPayTypes";

export const reportSections = ["30", "100", "10", "sanctions"] as const;
export const mainReportSections = ["100", "30", "sanctions"] as const;
export type ReportSection = typeof reportSections[number];
export const sectionLabel: Record<ReportSection, string> = {
  "30": "30 000", "100": "100 000", "10": "10 000", sanctions: "Стягнення",
};
export { reportKey };

export function reportSetup(state: SummaryPayState, filter: string): PayReportSetup {
  const months = state.reportMonths ?? {};
  const directory = state.reportSigners ? { signers: state.reportSigners } : {};
  if (months[state.month]) return { ...months[state.month], ...directory };
  const last = Object.keys(months).filter((month) => month < state.month).sort().at(-1);
  if (!last) return { ...directory, combined: [], independent: filter ? [filter] : [], headers: {} };
  const { combined, independent, headers, approvals, command } = months[last];
  // Preserve permanent choices, but do not appoint last month's acting officer.
  const permanent = Object.fromEntries(Object.entries(command ?? {}).filter(([, person]) => person.kind === "commander"));
  return { ...directory, independent, ...(command && { command: permanent }), ...(combined && { combined }), ...(approvals ? { approvals } : {}), headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => {
    const next = { ...value, basisSecond: reportPhrases.basisSecond };
    for (const field of ["corpsOrderReference", "unitOrderReference", "basisThird", "sectionThreeFirst",
      "sectionThreeSecond", "sectionThreeThird", "petition", "areaText", "tenBasis"] as const) delete next[field];
    return [key, next];
  })) };
}

export type ReportMode = "combined" | "independent" | "omit";
type ReportUnits = Pick<PayReportSetup, "combined" | "independent">;

// Legacy drafts only listed independent units. Once opened, freeze the actual
// selection so a later import cannot silently extend the combined report.
export function reportUnits(units: string[], setup: ReportUnits) {
  const separate = new Set(setup.independent);
  const together = setup.combined && new Set(setup.combined);
  const independent = units.filter((name) => separate.has(name));
  const combined = units.filter((name) => !separate.has(name) && (!together || together.has(name)));
  return { independent, combined };
}

export function assignReportUnits(units: string[], setup: ReportUnits, mode: ReportMode, unit?: string) {
  const { combined, independent } = reportUnits(units, setup);
  const update = (current: string[], target: ReportMode) => {
    if (unit === undefined) return mode === target ? [...units] : [];
    const kept = new Set(current);
    return units.filter((name) => name === unit ? mode === target : kept.has(name));
  };
  return { combined: update(combined, "combined"), independent: update(independent, "independent") };
}

export function reportHeader(setup: PayReportSetup, unit: string): PayReportHeader {
  return commandHeader(setup, unit, setup.headers[reportKey(unit)] ?? {
    unitShortName: unit, unitFullNameGenitive: "", militaryUnit: setup.headers.battalion?.militaryUnit ?? "",
    signerPosition: "", signerRank: "", signerFullName: "", basisSecond: reportPhrases.basisSecond,
  });
}

export function saveReportSetup(state: SummaryPayState, setup: PayReportSetup): SummaryPayState {
  for (const fields of [...Object.values(setup.headers), ...setup.approvals ?? []]) {
    if (Object.values(fields).some((value) => value.length > 32767 || /[\uFFFE\uFFFF\p{Cs}]/u.test(value))) {
      throw new Error("Перевірте довжину та символи в реквізитах рапорту.");
    }
  }
  const { signers, ...month } = setup;
  return { ...state, ...(signers && { reportSigners: signers }), reportMonths: { ...state.reportMonths, [state.month]: month } };
}

function rate(value?: PaymentDayChoice): ReportSection | undefined {
  if (value === "БР") return "100";
  if (value === "30" || value === "БР30") return "30";
  if (value === "30Б") return "10";
}

export interface PayReportLine {
  id: string; fullName: string; rank: string; position: string; taxId: string;
  category: "regular" | "attached"; includedInReport: true; discipline: string;
  days: Record<string, PaymentStatus>;
}
export interface ReportWarning { id?: string; name: string; detail: string; date?: string }
export interface ReportPreview {
  people: PayReportLine[];
  checks: ReportWarning[];
  missingTax: string[];
  counts: Record<ReportSection, { people: number; days: number }>;
  units: string[];
}

export function payReportPreview(state: SummaryPayState, rows: PayRow[], index: PaySourceIndex,
  units: string[], independent: string[], unit: string, sections: readonly ReportSection[],
  accepts?: (row: PayRow, source: string) => boolean): ReportPreview {
  const owns = new Set(units.filter((name) => unit ? name === unit : !independent.includes(name)));
  const counts = { "30": { people: 0, days: 0 }, "100": { people: 0, days: 0 },
    "10": { people: 0, days: 0 }, sanctions: { people: 0, days: 0 } };
  const people: PayReportLine[] = [];
  const checks: ReportWarning[] = [];
  const missingTax: string[] = [];
  const order = new Map<string, number>();
  const calendar = new Set(paymentDays(state.month));
  const has = new Set(sections);
  const taxIds = new Map<string, string>();
  for (const file of state.review ?? []) {
    if (calendar.has(file.date) || (file.kind === "pbd" && file.facts.some((fact) => calendar.has(fact.date)))) {
      checks.push({ name: file.fileName, detail: "Є інша версія. Використано тільки прийняті джерела." });
    }
  }
  for (const { name, dates } of index.unmatched) {
    if (dates.some((date) => calendar.has(date))) checks.push({ name, detail: "ПІБ із ПБД не знайдено в БЧС. Запис пропущено." });
  }
  // A monthly sanction belongs to exactly one submitting unit, even on transfer.
  // The exclusion applies across the ledger without deleting the original choices.
  for (const row of rows) {
    const { id, fullName } = row;
    const belongs = (name: string) => owns.has(name) && (!accepts || accepts(row, name));
    const sanction = state.reportPeople?.[id]?.sanctions?.[state.month];
    const days: PayReportLine["days"] = {};
    const included = new Set<ReportSection>();
    let lastUnit = "";
    let lastDate = "";
    const warn = (detail: string, date?: string) => checks.push({ id, name: fullName, detail, date });
    const active = sanction ? row.cells.filter((cell) => cell.active && calendar.has(cell.date) &&
      sanctionCovers(sanction, cell.date)) : [];
    const eligible = !!sanction && active.some((cell) => cell.unit === sanction.unit);
    if (sanction && !eligible && belongs(sanction.unit)) warn("Підрозділ стягнення не збігається з обліком за період. Перевірте картку. Запис стягнення пропущено.");
    const seenIssues = new Set<string>();
    for (const cell of row.cells) {
      if (!calendar.has(cell.date)) continue;
      if (sanction && cell.active && sanctionCovers(sanction, cell.date)) {
        if (eligible && belongs(sanction.unit)) {
          included.add("sanctions");
          counts.sanctions.days++;
          if (has.has("sanctions")) {
            days[cell.date] = "ПУСТО";
            if (cell.unit === sanction.unit) {
              lastUnit = sanction.unit;
              lastDate = cell.date;
            }
          }
        }
        continue;
      }
      if (cell.unit && !belongs(cell.unit)) continue;
      const code = rate(cell.choice);
      if (cell.issue && !seenIssues.has(cell.issue)) {
        seenIssues.add(cell.issue);
        warn(cell.issue + (cell.active && cell.unit && code && has.has(code) ? " Враховано позначку з таблиці." : " День не включено."), cell.date);
      }
      if (!cell.active || !cell.unit || !code) continue;
      counts[code].days++;
      included.add(code);
      if (!has.has(code)) continue;
      days[cell.date] = cell.choice as PaymentStatus;
      lastUnit = cell.unit;
      lastDate = cell.date;
    }
    for (const code of included) counts[code].people++;
    if (![...included].some((code) => has.has(code))) continue;
    const history = index.people.get(id);
    const bestDate = history?.dates.filter((date) => date <= lastDate && history.bcs.get(date)?.unit === lastUnit).at(-1);
    const person = bestDate && history ? history.bcs.get(bestDate) : undefined;
    const taxId = state.reportPeople?.[id]?.taxId ?? "";
    if (!taxId) missingTax.push(fullName);
    else {
      const same = taxIds.get(taxId);
      if (same) warn("Однаковий ІПН з «" + same + "». Перевірте картки обох осіб.");
      taxIds.set(taxId, fullName);
    }
    const table = history?.ambiguousName ? undefined : history?.editor;
    const rank = table?.profile ? row.rank : person?.rank || row.rank;
    const position = (table?.profile && table.position) || person?.position || table?.position || "";
    if (!rank) warn("У БЧС не заповнено звання.");
    order.set(id, row.placementByUnit?.get(lastUnit)?.order ?? Number.MAX_SAFE_INTEGER);
    people.push({ id, fullName, rank, taxId, position, days,
      category: state.reportPeople?.[id]?.attachedMonths?.includes(state.month) ? "attached" : "regular",
      includedInReport: true, discipline: included.has("sanctions") && has.has("sanctions") ? sanction?.order ?? "" : "" });
  }
  people.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  return { people, checks, missingTax, counts, units: [...owns] };
}

// Partition by day, not by the person's last unit of the month. A row may
// appear in several previews, but only once in a combined report. A sanction
// is submitted by its designated unit even when the person has since moved.
export function selectedPayReports(state: SummaryPayState, rows: PayRow[], index: PaySourceIndex,
  units: string[], setup: CommandScope, sections: readonly ReportSection[], groups?: CommandGroup[]) {
  const { combined, independent } = reportUnits(units, setup);
  const routes = setup.command
    ? commandRoutes(groups ?? commandGroups(units, rows, index), { ...setup, combined, independent })
    : new Map<string, { target: string; officers?: Set<string> }>([
      ...combined.map((name) => [name, { target: "" }] as const),
      ...independent.map((name) => [name, { target: name }] as const),
    ]);
  if (!routes.size) return [];
  const targets = new Map<string, { members: Set<string>; rows: PayRow[] }>();
  function target(key: string, name: string) {
    const entry = targets.get(key) ?? { members: new Set<string>(), rows: [] as PayRow[] };
    entry.members.add(name);
    targets.set(key, entry);
    return entry;
  }
  for (const [name, route] of routes) target(route.target, name);
  const rowIds = new Set(rows.map((row) => row.id));
  const aliases = new Map<string, string>();
  if (setup.command) for (const row of rows) {
    const current = payPersonId(row.fullName);
    if (current !== row.id && !rowIds.has(current)) aliases.set(row.id, current);
  }
  function owner(row: PayRow, name: string) {
    const route = routes.get(name);
    if (!route) return;
    const alias = aliases.get(row.id);
    if (route.officers?.has(row.id) || (alias && route.officers?.has(alias))) return "";
    return route.target;
  }
  for (const row of rows) {
    const names = new Set(row.cells.map((cell) => cell.unit));
    const sanction = state.reportPeople?.[row.id]?.sanctions?.[state.month];
    if (sanction) names.add(sanction.unit);
    for (const name of names) {
      const key = owner(row, name);
      if (key === undefined) continue;
      const scoped = target(key, name).rows;
      if (scoped.at(-1) !== row) scoped.push(row);
    }
  }
  const order = [...targets.keys()].sort((a, b) => Number(!!a) - Number(!!b));
  return order.map((unit) => {
    const { members, rows: scoped } = targets.get(unit)!;
    const preview = payReportPreview(state, scoped, index, [...members], [], "", sections,
      setup.command ? (row, name) => owner(row, name) === unit : undefined);
    const commanders = [...members].filter((name) => routes.get(name)?.target !== unit);
    return { unit, label: unit || (setup.command ? "Рапорт батальйону" : "Спільний рапорт"), preview, commanders };
  });
}

export function completeReportHeader(header: PayReportHeader) {
  return !!(header.unitShortName.trim() && header.unitFullNameGenitive.trim() && header.militaryUnit.trim());
}

export function reportPeriodLabels(line: PayReportLine) {
  const spans = buildPayPeriods(Object.entries(line.days).map(([date, value]) => ({
    date, unit: "", choice: value === "БР30" ? "30" as const : value,
  })));
  return spans.map(({ from, through, choice }) => ({
    name: sectionLabel[choice === "ПУСТО" ? "sanctions" : rate(choice)!] +
      (line.category === "attached" && choice === "БР" ? " · III" : ""),
    dates: displayCrewDate(from) + (from === through ? "" : " – " + displayCrewDate(through)),
  }));
}

export function makeSummaryReport(month: string, header: PayReportHeader, sections: readonly ReportSection[], preview: ReportPreview,
  approvals: PayApproval[] = defaultApprovals) {
  const { unitShortName, militaryUnit, signerPosition, signerRank, signerFullName, areaText, petition, tenBasis, ...parameters } =
    { ...blankPaymentParameters(), ...header };
  const fill = (text: string) => fillReportText(text, month, header);
  const has = (code: ReportSection) => sections.includes(code) && preview.counts[code].people > 0;
  const hundred = has("100"), thirty = has("30");
  parameters.combatAreas = hundred ? (areaText ?? "").split("\n").map((area) => area.trim()).filter(Boolean) : [];
  if (!thirty) {
    parameters.corpsOrderReference = "";
    parameters.unitOrderReference = "";
  }
  parameters.basisSecond = thirty ? fill(header.basisSecond) : "";
  parameters.basisThird = thirty ? fill(header.basisThird ?? reportPhrases.basisThird) : "";
  for (const field of ["sectionThreeFirst", "sectionThreeSecond", "sectionThreeThird"] as const) {
    parameters[field] = hundred ? fill(header[field] ?? reportPhrases[field]) : "";
  }
  if (!completeReportHeader(header)) {
    throw new Error("Заповніть назви підрозділу й номер військової частини.");
  }
  if (!sections.length || !preview.people.length) throw new Error("В обраних розділах немає записів.");
  return { month, kind: "summary" as const, sections, unitShortName, militaryUnit, signerPosition,
    signerRank, signerFullName, parameters, people: preview.people,
    tenBasis: has("10") ? fill(tenBasis ?? "") : "",
    petition: thirty ? fill(petition ?? reportPhrases.petition) : "",
    approvals: sections.length === 1 && sections[0] === "10" ? [] : approvals.map((item) => ({ ...item, text: fill(item.text), position: fill(item.position) })) };
}

export function summaryReportName(month: string, header: PayReportHeader, sections: readonly ReportSection[]) {
  const label = sections.length === mainReportSections.length && mainReportSections.every((code) => sections.includes(code)) ? "" : " " + sections.map((code) => sectionLabel[code]).join(" + ");
  return safeFilePart("Рапорт на ДВ" + label + " " + header.unitShortName) + " " + month.slice(5) + "." + month.slice(0, 4) + ".xlsx";
}
