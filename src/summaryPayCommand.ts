import { payCommandKind, payCommandRole } from "./summaryPayCommandRoles";
import type { PaySourceIndex } from "./summaryPayModel";
import { payPersonId } from "./summaryPayStorage";
import type { PaySigner, PayReportHeader, PayReportSetup, PayRow } from "./summaryPayTypes";

export const reportKey = (unit: string) => unit ? "unit:" + unit : "battalion";
type Role = ReturnType<typeof payCommandRole>;
type Candidate = Pick<PayRow, "id" | "fullName" | "rank"> & {
  kind?: "commander" | "acting";
  unavailable: boolean;
};
export interface CommandGroup extends Role {
  members: string[];
  candidates: Candidate[];
}

// Use only the selected month's assignments. A previous position, a day in a
// different company or the name of a crew are not nominations for this unit.
export function commandGroups(units: string[], rows: PayRow[], index: PaySourceIndex): CommandGroup[] {
  const groups = new Map<string, CommandGroup>();
  const byUnit = new Map<string, CommandGroup>();
  for (const unit of ["", ...units]) {
    const role = payCommandRole(unit);
    const group: CommandGroup = groups.get(role.key) ?? { ...role, members: [], candidates: [] };
    if (unit) group.members.push(unit);
    byUnit.set(unit, group);
    groups.set(role.key, group);
  }
  for (const row of rows) {
    const last = row.cells.slice().reverse().find((cell) => cell.active && cell.unit);
    const group = last && byUnit.get(last.unit);
    if (!group) continue;
    const history = index.people.get(row.id);
    const editor = history?.ambiguousName ? undefined : history?.editor;
    const latest = history?.dates.slice().reverse().find((date) => date <= last.date && date.slice(0, 7) === last.date.slice(0, 7));
    const bcs = latest ? history?.bcs.get(latest) : undefined;
    const fact = bcs?.unit === last.unit ? bcs : undefined;
    const position = fact?.position || (editor?.unit === last.unit ? editor.position : "");
    const unavailable = /^(ВІДП|ВІДР|ЛІК|ВЛК|СЗЧ|Відкомандировані|Відпустка|Лікування|Відрядження)$/iu.test(fact?.location.trim() ?? "");
    function add(target: CommandGroup, kind: Candidate["kind"]) {
      target.candidates.push({ id: row.id, fullName: row.fullName, rank: row.rank, kind, unavailable });
    }
    add(group, payCommandKind(group.key, position));
    // The chief can be listed in management, outside the five staff groups.
    for (const key of ["", "Штаб"]) {
      const target = groups.get(key);
      if (!target || target === group) continue;
      const kind = payCommandKind(key, position);
      if (kind) add(target, kind);
    }
  }
  return [...groups.values()];
}

export function commandHeader(setup: PayReportSetup, unit: string, header: PayReportHeader): PayReportHeader {
  if (!setup.command) return header;
  const signer = setup.command[reportKey(unit)];
  return { ...header, signerPosition: signer?.position ?? "", signerFullName: signer?.fullName ?? "", signerRank: signer?.rank ?? "" };
}

export function chooseSigner(setup: PayReportSetup, unit: string, signer?: PaySigner) {
  const command = { ...setup.command };
  const key = reportKey(unit);
  if (!signer || signer.unit !== unit) delete command[key];
  else if (unit && signer.kind === "acting") {
    const previous = command[key];
    const regular = setup.signers?.filter((person) => person.unit === unit && person.kind === "commander");
    const replaces = previous?.kind === "acting" ? previous.replaces : previous ?? (regular?.length === 1 ? regular[0] : undefined);
    command[key] = replaces && replaces.id !== signer.id ? { ...signer, replaces } : signer;
  } else command[key] = signer;
  return { ...setup, command };
}

export function upsertSigner(setup: PayReportSetup, signer: PaySigner) {
  const signers = [...setup.signers ?? []];
  const i = signers.findIndex((person) => person.id === signer.id);
  if (i < 0) signers.push(signer);
  else signers[i] = signer;
  return { ...chooseSigner(setup, signer.unit, signer), signers };
}

export type CommandScope = Pick<PayReportSetup, "combined" | "independent" | "command">;

// Key by source unit, never by the person's last unit. Moving a signer's
// own periods up one level must not move that person's other company's days.
export function commandRoutes(groups: CommandGroup[], setup: CommandScope) {
  const selected = new Set(setup.independent);
  const routes = new Map<string, { target: string; officers?: Set<string> }>();
  for (const group of groups) {
    const choice = setup.command?.[reportKey(group.key)];
    const target = choice ? group.key : "";
    const officers = new Set<string>();
    for (const person of [choice, choice?.replaces]) {
      if (person && target) officers.add(person.personId ?? payPersonId(person.fullName));
    }
    for (const unit of group.members) {
      if (selected.has(unit)) routes.set(unit, { target, officers });
    }
  }
  for (const unit of setup.combined ?? []) routes.set(unit, { target: "" });
  return routes;
}
