import { safeFilePart } from "./bcsFileName";
import { displayCrewDate } from "./crewRegister";
import { blankPaymentParameters, paymentDays, type PaymentDayChoice, type PaymentStatus } from "./paymentsModel";
import type { PaySourceIndex } from "./summaryPayModel";
import { defaultApprovals, fillReportText, reportPhrases } from "./summaryPayText";
import { buildPayPeriods, sanctionCovers } from "./summaryPayPeriods";
import type { PayApproval, PayReportHeader, PayReportSetup, PayRow, SummaryPayState } from "./summaryPayTypes";

export const reportSections = ["30", "100", "10", "sanctions"] as const;
export const mainReportSections = ["100", "30", "sanctions"] as const;
export type ReportSection = typeof reportSections[number];
export const sectionLabel: Record<ReportSection, string> = {
  "30": "30 000", "100": "100 000", "10": "10 000", sanctions: "Стягнення",
};
export const reportKey = (unit: string) => unit ? "unit:" + unit : "battalion";

export function reportSetup(state: SummaryPayState, filter: string): PayReportSetup {
  const months = state.reportMonths ?? {};
  if (months[state.month]) return months[state.month];
  const last = Object.keys(months).filter((month) => month < state.month).sort().at(-1);
  if (!last) return { independent: filter ? [filter] : [], headers: {} };
  const { independent, headers, approvals } = months[last];
  return { independent, ...(approvals ? { approvals } : {}), headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => {
    const next = { ...value, basisSecond: reportPhrases.basisSecond };
    for (const field of ["corpsOrderReference", "unitOrderReference", "basisThird", "sectionThreeFirst",
      "sectionThreeSecond", "sectionThreeThird", "petition", "areaText", "tenBasis"] as const) delete next[field];
    return [key, next];
  })) };
}

export function reportHeader(setup: PayReportSetup, unit: string): PayReportHeader {
  return setup.headers[reportKey(unit)] ?? {
    unitShortName: unit, unitFullNameGenitive: "", militaryUnit: setup.headers.battalion?.militaryUnit ?? "",
    signerPosition: "", signerRank: "", signerFullName: "", basisSecond: reportPhrases.basisSecond,
  };
}

export function saveReportSetup(state: SummaryPayState, setup: PayReportSetup): SummaryPayState {
  for (const fields of [...Object.values(setup.headers), ...setup.approvals ?? []]) {
    if (Object.values(fields).some((value) => value.length > 32767 || /[\uFFFE\uFFFF\p{Cs}]/u.test(value))) {
      throw new Error("Перевірте довжину та символи в реквізитах рапорту.");
    }
  }
  return { ...state, reportMonths: { ...state.reportMonths, [state.month]: setup } };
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
  units: string[], independent: string[], unit: string, sections: readonly ReportSection[]): ReportPreview {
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
    const sanction = state.reportPeople?.[id]?.sanctions?.[state.month];
    const days: PayReportLine["days"] = {};
    const included = new Set<ReportSection>();
    let lastUnit = "";
    let lastDate = "";
    const warn = (detail: string, date?: string) => checks.push({ id, name: fullName, detail, date });
    const active = sanction ? row.cells.filter((cell) => cell.active && calendar.has(cell.date) &&
      sanctionCovers(sanction, cell.date)) : [];
    const eligible = !!sanction && active.some((cell) => cell.unit === sanction.unit);
    if (sanction && !eligible) warn("Підрозділ стягнення не збігається з обліком за період. Перевірте картку. Запис стягнення пропущено.");
    const seenIssues = new Set<string>();
    for (const cell of row.cells) {
      if (!calendar.has(cell.date)) continue;
      if (sanction && cell.active && sanctionCovers(sanction, cell.date)) {
        if (eligible && owns.has(sanction.unit)) {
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
      if (cell.unit && !owns.has(cell.unit)) continue;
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
  if (!unitShortName.trim() || !parameters.unitFullNameGenitive.trim() || !militaryUnit.trim()) {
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
