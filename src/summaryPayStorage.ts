import { validCrewDate } from "./crewRegister";
import { isPaymentDayMarker, paymentDays, PAYMENT_OPTIONS, validPaymentMonth, type PaymentDayChoice } from "./paymentsModel";
import { rosterNameKey } from "./rosterIdentity";
import { validatePayProfile } from "./summaryPayPeriods";
import { reportTextKeys, type PayFile, type PayPbdFact, type PayProfile, type PaySigner, type PayReportSetup, type SummaryPayState } from "./summaryPayTypes";
import { validateReportPerson } from "./summaryPayPerson";

function invalid(): never {
  throw new Error("Дані обліку виплат у Summary пошкоджені або належать іншій версії. Вихідний запис збережено.");
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function string(value: unknown, required = false): string {
  if (typeof value !== "string" || value.length > 32767 || (required && !value.trim()) || /[\uFFFE\uFFFF\p{Cs}]/u.test(value)) invalid();
  return value;
}
function date(value: unknown) {
  if (typeof value !== "string" || !validCrewDate(value)) invalid();
  return value;
}
export function payPersonId(name: string) {
  return "person:" + rosterNameKey(name);
}
function checkPersonId(key: string) {
  if (key.length <= 7 || key !== payPersonId(key.slice(7))) invalid();
}
export function validPayChoice(value: unknown): value is PaymentDayChoice {
  return isPaymentDayMarker(value) || PAYMENT_OPTIONS.some(({ value: option }) => option === value);
}
export const paySourceKey = (file: Pick<PayFile, "kind" | "date">) => file.kind + ":" + file.date;

function reportSigner(value: unknown): PaySigner {
  if (!object(value) || (value.kind !== "commander" && value.kind !== "acting")) invalid();
  if (value.personId !== undefined) checkPersonId(string(value.personId, true));
  return { id: string(value.id, true), unit: string(value.unit), kind: value.kind,
    fullName: string(value.fullName, true), rank: string(value.rank, true), position: string(value.position, true),
    ...(typeof value.personId === "string" && { personId: value.personId }) };
}

function reportMonth(value: unknown): PayReportSetup {
  if (!object(value) || !Array.isArray(value.independent) || !object(value.headers)) invalid();
  const independent = value.independent.map((name) => string(name, true));
  if (value.combined !== undefined && !Array.isArray(value.combined)) invalid();
  const combined = value.combined?.map((name) => string(name, true));
  const selected = [...independent, ...(combined ?? [])];
  if (new Set(selected).size !== selected.length) invalid();
  const headers = Object.fromEntries(Object.entries(value.headers).map(([key, item]) => {
    if (!object(item) || (key !== "battalion" && !key.startsWith("unit:"))) invalid();
    return [key, {
      ...Object.fromEntries(reportTextKeys.filter((field) => item[field] !== undefined).map((field) => [field, string(item[field])])),
      unitShortName: string(item.unitShortName), unitFullNameGenitive: string(item.unitFullNameGenitive),
      militaryUnit: string(item.militaryUnit), signerPosition: string(item.signerPosition),
      signerRank: string(item.signerRank), signerFullName: string(item.signerFullName), basisSecond: string(item.basisSecond),
    }];
  }));
  const setup: PayReportSetup = { independent, ...(combined && { combined }), headers };
  if (value.command !== undefined) {
    if (!object(value.command) || !combined) invalid();
    setup.command = Object.fromEntries(Object.entries(value.command).map(([key, entry]) => {
      const signer = reportSigner(entry);
      if (key !== (signer.unit ? "unit:" + signer.unit : "battalion")) invalid();
      if (!object(entry) || entry.replaces === undefined) return [key, signer];
      const replaces = reportSigner(entry.replaces);
      if (!signer.unit || signer.kind !== "acting" || replaces.kind !== "commander"
        || replaces.unit !== signer.unit || replaces.id === signer.id) invalid();
      return [key, { ...signer, replaces }];
    }));
  }
  if (value.approvals === undefined) return setup;
  if (!Array.isArray(value.approvals) || value.approvals.length !== 5) invalid();
  const approvals = value.approvals.map((item) => {
    if (!object(item)) invalid();
    return { text: string(item.text), position: string(item.position), rank: string(item.rank), fullName: string(item.fullName) };
  });
  return { ...setup, approvals };
}

// A month contains thousands of repetitions of the same names, ranks and
// positions. Keep one dictionary per draft, never the original Word/Excel data.
export function serializeSummaryPay(state: SummaryPayState): string {
  const index = new Map<string, number>();
  const intern = (s: string) => {
    let id = index.get(s);
    if (id === undefined) { id = index.size; index.set(s, id); }
    return id;
  };
  const pack = (file: PayFile) => {
    const rows: number[] = [];
    let sections: number[] | undefined;
    if (file.kind === "bcs") {
      for (const p of file.people) rows.push(intern(p.fullName), intern(p.rank), intern(p.position), intern(p.unit), intern(p.location));
      // Keep the original five-field row so existing drafts retain their order.
      if (file.people.some((p) => p.section)) sections = file.people.map((p) => p.section ? intern(p.section) : -1);
    } else {
      for (const f of file.facts) rows.push(intern(f.fullName), intern(f.date), f.status === null ? -1 : intern(f.status), intern(f.reason));
    }
    return { kind: file.kind, date: file.date, fileName: file.fileName, warnings: file.warnings, rows, sections };
  };
  const files = state.files.map(pack);
  const review = state.review?.length ? state.review.map(pack) : undefined;
  return JSON.stringify({ version: 1, month: state.month, defaultStart: state.defaultStart, files, review,
    dictionary: [...index.keys()], profiles: state.profiles, edits: state.edits, removedRows: state.removedRows,
    reportPeople: state.reportPeople, reportMonths: state.reportMonths, reportSigners: state.reportSigners, editorTables: state.editorTables });
}

export function restoreSummaryPay(raw: unknown): SummaryPayState {
  if (!object(raw) || raw.version !== 1 || typeof raw.month !== "string" || !validPaymentMonth(raw.month)
    || !Array.isArray(raw.files) || !Array.isArray(raw.dictionary) || !object(raw.profiles) || !object(raw.edits)) invalid();
  const defaultStart = raw.defaultStart === "" ? "" : date(raw.defaultStart);
  const strings = raw.dictionary.map((value) => string(value));
  const read = (idx: unknown, required = false) => {
    if (typeof idx !== "number" || !Number.isInteger(idx) || idx < 0 || idx >= strings.length) invalid();
    const value = strings[idx];
    if (required && !value.trim()) invalid();
    return value;
  };
  const unpack = (file: unknown): PayFile => {
    if (!object(file) || !Array.isArray(file.rows) || !Array.isArray(file.warnings)) invalid();
    const rows = file.rows;
    const base = { fileName: string(file.fileName, true), date: date(file.date), warnings: file.warnings.map((s) => string(s)) };
    if (file.kind === "bcs") {
      if (rows.length % 5 || !rows.length || rows.length > 5 * 20000) invalid();
      const sections = file.sections;
      if (sections !== undefined && (!Array.isArray(sections) || sections.length !== rows.length / 5)) invalid();
      const people = [];
      const byName = new Set<string>();
      for (let i = 0; i < rows.length; i += 5) {
        const fullName = read(rows[i], true);
        const id = payPersonId(fullName);
        if (byName.has(id)) invalid();
        byName.add(id);
        const section = sections === undefined || sections[i / 5] === -1 ? undefined : read(sections[i / 5], true);
        people.push({ fullName, rank: read(rows[i + 1]), position: read(rows[i + 2]), unit: read(rows[i + 3], true),
          location: read(rows[i + 4]), ...(section ? { section } : {}) });
      }
      return { ...base, kind: "bcs", people };
    }
    if (file.kind !== "pbd" || rows.length % 4) invalid();
    const facts: PayPbdFact[] = [];
    for (let i = 0; i < rows.length; i += 4) {
      const status = rows[i + 2] === -1 ? null : read(rows[i + 2]);
      if (status !== null && status !== "БР" && status !== "БР30") invalid();
      const day = date(read(rows[i + 1]));
      if (![0, 86400000].includes(Date.parse(base.date) - Date.parse(day))) invalid();
      facts.push({ fullName: read(rows[i], true), date: day, status, reason: read(rows[i + 3], true) });
    }
    return { ...base, kind: "pbd", facts };
  };
  const files = raw.files.map(unpack);
  if (new Set(files.map(paySourceKey)).size !== files.length) invalid();
  if (raw.review !== undefined && !Array.isArray(raw.review)) invalid();
  const review = raw.review?.map(unpack);
  const profiles: SummaryPayState["profiles"] = {};
  for (const [key, profile] of Object.entries(raw.profiles)) {
    checkPersonId(key);
    profiles[key] = validatePayProfile(profile as PayProfile);
  }
  const edits: SummaryPayState["edits"] = {};
  for (const [key, days] of Object.entries(raw.edits)) {
    checkPersonId(key);
    if (!object(days)) invalid();
    edits[key] = {};
    for (const [day, value] of Object.entries(days)) {
      if (!validPayChoice(value)) invalid();
      edits[key][date(day)] = value;
    }
  }
  const state: SummaryPayState = { version: 1, month: raw.month, defaultStart, files, profiles, edits, ...(review?.length ? { review } : {}) };
  if (raw.removedRows !== undefined) {
    if (!object(raw.removedRows)) invalid();
    state.removedRows = Object.fromEntries(Object.entries(raw.removedRows).map(([month, people]) => {
      if (!validPaymentMonth(month) || !object(people)) invalid();
      return [month, Object.fromEntries(Object.entries(people).map(([id, names]) => {
        checkPersonId(id);
        if (!Array.isArray(names) || !names.length || new Set(names).size !== names.length) invalid();
        return [id, names.map((name) => string(name))];
      }))];
    }));
  }
  if (raw.editorTables !== undefined) {
    if (!object(raw.editorTables)) invalid();
    state.editorTables = {};
    for (const [month, rows] of Object.entries(raw.editorTables)) {
      if (!validPaymentMonth(month) || !Array.isArray(rows) || rows.length > 20000) invalid();
      const names = new Set<string>();
      const editorIds = new Set<string>();
      const dateCount = paymentDays(month).length;
      state.editorTables[month] = rows.map((row) => {
        if (!object(row) || !object(row.days)) invalid();
        const id = string(row.id, true), fullName = string(row.fullName, true);
        const editorId = row.editorId === undefined ? undefined : string(row.editorId, true);
        if (row.calendar !== undefined && (!Array.isArray(row.calendar) || row.calendar.length !== dateCount)) invalid();
        const calendar = row.calendar?.map((entry) => entry === null ? null : string(entry));
        if (!editorId && !calendar) invalid();
        const profile = row.profile === undefined ? undefined : validatePayProfile(row.profile as PayProfile);
        if (profile && !calendar) invalid();
        if (row.blankDates !== undefined && (!profile || !Array.isArray(row.blankDates)
          || row.blankDates.length > dateCount)) invalid();
        const blankDates = row.blankDates?.map((value) => {
          const day = date(value);
          if (!day.startsWith(month)) invalid();
          return day;
        });
        checkPersonId(id);
        const key = payPersonId(fullName);
        checkPersonId(key);
        if (names.has(id) || names.has(key) || (editorId && editorIds.has(editorId))) invalid();
        names.add(id);
        names.add(key);
        if (editorId) editorIds.add(editorId);
        if (row.otherEditors !== undefined && (!editorId || !calendar || !Array.isArray(row.otherEditors))) invalid();
        const ownIds = new Set([editorId]);
        const units = new Set([row.unit]);
        const otherEditors = row.otherEditors?.map((entry) => {
          if (!object(entry)) invalid();
          const unit = string(entry.unit, true), link = string(entry.id, true);
          if (units.has(unit) || (!ownIds.has(link) && editorIds.has(link))) invalid();
          ownIds.add(link);
          units.add(unit);
          editorIds.add(link);
          return { unit, id: link };
        });
        if (row.aliases !== undefined && !Array.isArray(row.aliases)) invalid();
        const aliases = (row.aliases ?? []).map((alias) => {
          const value = string(alias, true);
          checkPersonId(value);
          if (names.has(value)) invalid();
          names.add(value);
          return value;
        });
        const days: Record<string, PaymentDayChoice> = {};
        for (const [day, value] of Object.entries(row.days)) {
          if (!date(day).startsWith(month) || !validPayChoice(value)) invalid();
          days[day] = value;
        }
        return { id, ...(editorId && { editorId }), ...(otherEditors?.length && { otherEditors }),
          ...(calendar && { calendar }), ...(profile && { profile }),
          ...(blankDates?.length && { blankDates }), fullName, ...(aliases.length ? { aliases } : {}),
          rank: string(row.rank), position: string(row.position), unit: string(row.unit), days };
      });
    }
  }
  if (raw.reportPeople !== undefined) {
    if (!object(raw.reportPeople)) invalid();
    state.reportPeople = Object.fromEntries(Object.entries(raw.reportPeople).map(([id, info]) => {
      checkPersonId(id);
      return [id, validateReportPerson(info)];
    }));
  }
  if (raw.reportSigners !== undefined) {
    if (!Array.isArray(raw.reportSigners)) invalid();
    state.reportSigners = raw.reportSigners.map(reportSigner);
    if (new Set(state.reportSigners.map((item) => item.id)).size !== state.reportSigners.length) invalid();
  }
  if (raw.reportMonths !== undefined) {
    if (!object(raw.reportMonths)) invalid();
    state.reportMonths = Object.fromEntries(Object.entries(raw.reportMonths).map(([month, value]) => {
      if (!validPaymentMonth(month)) invalid();
      return [month, reportMonth(value)];
    }));
  }
  return state;
}
