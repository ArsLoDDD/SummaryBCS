import { explicitFieldPriority, type AnonKind, type Hit } from "./anonTypes";
import { personKey } from "./anonPeople";
import { crewList, crewUnitParts, recoverCrewHeader } from "./anonCrewColumns";

// Work with header names rather than fixed column numbers. Word tables,
// arbitrary CSVs and different generations of the BCS use different layouts.
type Column = { kind: AnonKind; form?: Hit["form"]; list?: boolean };
function heading(value: string): Column | undefined {
  if (!value.trim() || value.length > 100) return;
  const title = value.toLowerCase().replace(/[^а-яієґїa-z0-9№]/gu, "");
  if (/^(?:прізвище|surname|lastname)$/u.test(title)) return { kind: "person", form: "surname" };
  if (/^(?:імя|firstname|givenname)$/u.test(title)) return { kind: "person", form: "given" };
  if (/^(?:побатькові|patronymic)$/u.test(title)) return { kind: "person", form: "patronymic" };
  if (/^(?:(?:(?:військове)?званняі?)?піб(?:військовослужбовця|підписанта)?|фіо|фио|прізвищеімя(?:побатькові)?|fullname|виконавець|підписант|надрукував|відповідальнаособа|військовослужбовець)$/u.test(title))
    return { kind: "person", form: "full" };
  if (/^(?:(?:назва|найменування)?(?:стартова|стартової)?позиці[яї](?:старту)?|місцестарту|ксп)$/u.test(title)) return { kind: "position" };
  if (/^(?:назва|найменування|номер|№)?екіпаж(?:у|а)?$/u.test(title)) return { kind: "crew" };
  if (/^(?:засіб|засоби|назвазасобу)$/u.test(title)) return { kind: "aircraft", list: true };
  if (/^(?:район(?:роботи|нп|позиції|виконаннязавдання(?:нп)?)?|напрям(?:ок)?роботи)$/u.test(title)) return { kind: "place", list: true };
  if (title === "бропіхотногобатальйону") return { kind: "unit" };
  if (/^тип(?:бпла|бпак|дрон[ау]?|літак[ау]?|бплс|борту)$/u.test(title)) return { kind: "aircraftType" };
  if (/^(?:назва|найменування|модель|марка)?(?:бпла|бпак|дрон[ау]?|літак[ау]?|бплс)$/u.test(title)) return { kind: "aircraft" };
  if (/^(?:х|у|x|y|lat|lon|lng|latitude|longitude|коорд(?:х|у|x|y)?|кори|широта|довгота|(?:гео)?координат[аи](?:х|у|x|y|позиції|старту|mgrs|utm|gps)?|mgrs|utm|gps)$/u.test(title))
    return { kind: "coordinates" };
  if (/^(?:нп|названп|місто|село|назваміста|назвасела|(?:назва)?населеногопункту|населенийпункт(?:нп)?)$/u.test(title)) return { kind: "place" };
  if (/^(?:(?:номер|№)?арм(?:№|номер)?|робочастанція|номерробочоїстанції)$/u.test(title)) return { kind: "arm" };
  if (/^(?:(?:серійний|заводський|бортовий)(?:№|номер|номери)?(?:бпла|бпак|дрона)|серійникбпла)$/u.test(title)) return { kind: "serial" };
  if (/^(?:№|номер|реквізити)?(?:бр|пбд|розпорядження|розпоряджень|жбд|дск|акт(?:а|у)?(?:пуску|пусків))(?:№|номер|дск)?$/u.test(title)) return { kind: "order" };
  if (/^(?:(?:повна|коротка|скорочена|умовна)?(?:назва|найменування)?)?(?:підрозділ|військовачастина|військовоїчастини|вч|батальйон|рота|роти|взвод|смуга|бро|бригада|полк|підрозділипотипу)(?:у|а|и|і|потипу)?$/u.test(title)) return { kind: "unit" };
  if (/^(?:позивний|позивні|псевдонім|callsign)$/u.test(title)) return { kind: "call" };

}

export function columnMatcher(crewSheet = false) {
  let columns = new Map<number, Column>();
  let crewType = "";
  return (row: string[], offsets: number[], crewLabels = false): Hit[] => {
    // The summary at the end of a BCS reuses the same columns for counts.
    if (row.some((cell) => /^БЧС\s+по\s+функціоналу\s*:?$/iu.test(cell.trim()))) {
      columns.clear();
      return [];
    }
    const headers = new Map<number, Column>();
    const filled: number[] = [];
    row.forEach((value, i) => {
      if (!value.trim()) return;
      filled.push(i);
      const key = heading(value);
      if (key) headers.set(i, key);
    });
    const first = filled[0], label = row[first]?.trim();
    if (crewSheet && label) {
      const total = filled.length === 1 && /^(ЗАГАЛЬНА КІЛЬКІСТЬ ЕКІПАЖІВ) (.+) - \d+$/iu.exec(label);
      if (total) {
        const start = offsets[first] + row[first].indexOf(label) + total[1].length + 1;
        return [{ kind: "unit", start, end: start + total[2].length, priority: explicitFieldPriority }];
      }
      const prefix = filled.length === 1 && /^смуга[\s:]+/iu.exec(label);
      if (prefix) {
        columns.clear();
        const start = offsets[first] + row[first].indexOf(label) + prefix[0].length;
        return [{ kind: "unit", start, end: start + label.length - prefix[0].length, priority: explicitFieldPriority }];
      }
    }
    if (crewSheet && !columns.size && filled.length === 1 && !crewLabels) {
      const parts = crewUnitParts(row[first], offsets[first]);
      if (parts.length) return parts;
    }
    if (crewLabels) recoverCrewHeader(row, headers);
    if ([...headers.values()].some(({ kind }) => kind === "aircraft" || kind === "aircraftType")) {
      row.forEach((value, i) => {
        if (/^тип$/iu.test(value.trim())) headers.set(i, { kind: "aircraftType" });
        if (/^(?:назва|модель|борт)$/iu.test(value.trim())) headers.set(i, { kind: "aircraft" });
        if (/^(?:серійний(?:номер|№)?|серійник|serial(?:number)?|[sсc][nн])$/iu.test(value.replace(/[\s./:]/gu, "")))
          headers.set(i, { kind: "serial" });
      });
    }
    const pair = !columns.size && filled.length === 2 && headers.size === 1 && headers.has(filled[0])
      && !/^(?:посада|звання|примітка|дата|статус|група|тип|відмітка|опис|кількість|час|номер|№|серійний\s*(?:номер|№)|телефон|дата народження|іпн|код|завдання|текст)$/iu.test(row[filled[1]].trim());
    if (!pair && headers.size && (crewLabels || !columns.size || (headers.size >= 2 && headers.size * 2 >= filled.length))) {
      columns = headers;
      crewType = "";
      return [];
    }
    const result: Hit[] = [];
    const active = pair ? new Map([[filled[1], headers.get(filled[0])!]]) : columns;
    // The type is stored only in the first row of a merged group.
    if (crewSheet && !pair) {
      const typeColumn = [...active].find(([, col]) => col.kind === "aircraftType");
      if (typeColumn) crewType = row[typeColumn[0]]?.trim() || crewType;
    }
    const surname = [...active].find(([, col]) => col.form === "surname");
    const key = surname && row[surname[0]]?.trim() ? personKey(row[surname[0]]) : undefined;
    const fullName = key ? (["surname", "given", "patronymic"] as const)
      .map((form) => row[[...active].find(([, col]) => col.form === form)?.[0] ?? -1]?.trim()).filter(Boolean).join(" ") : undefined;
    for (const [i, col] of active) {
      const value = row[i];
      if (!value || !/[\p{L}\p{N}]/u.test(value) || /^(?:немає|відсутн[яі]|без змін)$/iu.test(value.trim())) continue;
      if (crewSheet && col.kind === "unit") {
        const parts = crewUnitParts(value, offsets[i]);
        if (parts.length) {
          result.push(...parts);
          continue;
        }
      }
      if (col.list && (col.kind === "aircraft" || col.kind === "place")) {
        result.push(...crewList(value, offsets[i], col.kind, crewType));
        continue;
      }
      // A free-form instruction in a column is still prose. Let the
      // contextual matchers handle just its names and codes.
      if (value.length > 180 || /[\r\n\t]/u.test(value) || /^(?:разом|усього|всього|підсумок|станом|за штатом|працює|не активні|наявні|на позиції|позмінно)(?:\s|:|$)/iu.test(value.trim())) continue;
      if (col.kind === "coordinates" && !/\d/u.test(value) && !/^[A-ZА-ЯІЇЄҐ]{1,3}$/u.test(value.trim())) continue;
      if (col.kind === "person" && col.form === "full" && !/[\p{L}]/u.test(value)) continue;
      if (col.kind === "order" && !/\d/u.test(value)) continue;
      const start = offsets[i] + value.length - value.trimStart().length;
      const split = col.kind === "person" && col.form !== "full";
      result.push({ ...col, ...(split ? { key, fullName } : {}), start, end: start + value.trim().length,
        priority: col.kind === "order" ? explicitFieldPriority : 130 });
    }
    return result;
  };
}
