import { bkKey } from "./pbdExpenseCheck";
import type { AmmunitionIndex } from "./anonExpenses";
import { explicitFieldPriority, type Hit } from "./anonTypes";

type Field = "property" | "ammunition" | "serial" | "nomenclature" | "price" | "total";
const missing = /^(?:без (?:номера|змін)|б\/н|н\/д|відсутн[яєій]|немає|не заповнено|не вказано|[хx])$/iu;
const sumLabel = /^(?:разом|всього|усього|загалом|підсумок)(?=[\s:]|$)/iu;
const moneyUnit = /^(?:грн|коп|гривень|копійок|грнкоп|uah)$/u;
const compact = (s: string) => s.toLowerCase().replace(/[^а-яієґїa-z0-9№]/gu, "");
function heading(value: string): Field | undefined {
  if (!value || value.length > 160) return;
  const key = compact(value);
  if (/^(?:назва|найменування)(?:військового|військ)?майна(?:номенклатури|маркамодель|засобу|маркатип)?$/u.test(key)) return "property";
  if (/^(?:назва|найменування)(?:військовогомайна)?(?:боєприпас(?:у|ів|а|и)?|бк)$/u.test(key)) return "ammunition";
  if (/^(?:заводський(?:серійний)?|заводські|зав)(?:номер[аи]?|№)(?:виробу|майна|бпла|зразка)?$/u.test(key)) return "serial";
  if (/^(?:кодноменклатури|номенклатурний(?:код|номер|№)|кодза?номенклатурою|кодвійськовогомайна)(?:військовогомайна|майна|виробу|за?каталогом)?$/u.test(key))
    return "nomenclature";
  const cost = key.replace(/(?:[ву]?(?:грн|гривнях|гривень|коп|копійок|uah))+$/u, "");
  if (/^(?:вартість|ціна)(?:заодиницю|за1одиницю|заод|одиниці|одиницімайна|за1од|за1шт|заодиницюмайна)$/u.test(cost)) return "price";
  if (/^(?:сума(?:прописом|словами)?|загальнасума|загальнавартість|вартістьвсього|сумавсього|(?:[ву]сього|разом)насуму)$/u.test(cost)) return "total";
}

// A separate column matcher is used here because a property column can
// contain both airframes and ammunition. Labels are stronger than the presence
// of a factory number. A number is not required for an ammunition entry.
const ammo = /^(?:боєприпас(?:и|у|ів)?|б\s*[/\\]?\s*к)(?:\s*[:–—]\s*|\s+|$)/iu;
const aircraft = /^(?:бпла|бпак|дрон|безпілотний літальний апарат)(?:\s*[:–—]\s*|\s+|$)/iu;
const flightName = (value: string) => value.replace(/^[«„“"](.+)[»“”"]$/u, "$1").trim();
const serialHeading = /^(?:серійний(?:номер|№)?|серійник|серійнийзаводськийномер|[sсc][nн])$/u;
const numericMoney = /^([+-]?\d(?:[\d ,.']*\d)?(?:[eE][+-]?\d+)?)(?:\s*(?:грн\.?|гривень|коп\.?|копійок|₴|UAH))?$/iu;

export function zeroMoney(value: string) {
  const match = numericMoney.exec(value);
  if (!match) return "0,00";
  const number = match[1];
  const decimals = /([,.])\d{1,2}$/u.exec(number);
  const zero = decimals ? "0" + decimals[1] + "0".repeat(decimals[0].length - 1) : "0";
  return zero + value.slice(number.length);
}

function hasValue(value: string) {
  return /[\p{L}\p{N}]/u.test(value) && !missing.test(value);
}

function pieces(value: string, field: Field, from: number, hasSerial: boolean, act: boolean, ammunition: AmmunitionIndex) {
  const hits: Hit[] = [];
  for (const m of value.matchAll(/[^\t\n]+/gu)) {
    const part = m[0].trim();
    if (!hasValue(part) || moneyUnit.test(compact(part)) || sumLabel.test(part)) continue;
    const start = from + m.index + m[0].length - m[0].trimStart().length;
    const span = { start, end: start + part.length, priority: explicitFieldPriority };
    if (field === "property" || field === "ammunition") {
      const label = ammo.exec(part) ?? aircraft.exec(part);
      const model = flightName(part.slice(label?.[0].length ?? 0)) || part;
      const kind = field === "ammunition" || ammo.test(part) ? "ammunition"
        : aircraft.test(part) || hasSerial ? "aircraft" : act ? "ammunition" : "supply";
      const key = kind === "aircraft" ? model.toUpperCase().replace(/[’‘ʼ`]/gu, "'").replace(/[‐‑–—]/gu, "-").replace(/\s+/gu, " ") : bkKey(model);
      if (kind === "ammunition") ammunition.set(key, "label");
      hits.push({ ...span, kind, key });
    } else if (field === "price" || field === "total") {
      hits.push({ ...span, kind: "money" });
    } else {
      const prefix = /^(?:№|#)\s*/u.exec(part)?.[0].length ?? 0;
      hits.push({ ...span, start: start + prefix, kind: field });
    }
  }
  return hits;
}

// Printed Word tables and copied TSV rows may both appear in the same file.
// Keep offsets relative to the original joined row, including embedded tabs.
export function assetMatcher(ammunition: AmmunitionIndex) {
  let columns = new Map<number, Field>();
  let justOpened = false;
  return (source: string[], paragraph: boolean): Hit[] => {
    const row = paragraph && source[0]?.includes("\t") ? source[0].split("\t") : source;
    // A label and its value may be two successive lines in a text copy.
    // Only carry a single-field heading across the paragraph boundary.
    if (paragraph && row.length <= 1 && !(justOpened && columns.size === 1 && columns.has(0))) columns.clear();
    let pos = 0;
    const offsets = row.map((s) => { const from = pos; pos += s.length + 1; return from; });
    const filled: number[] = [];
    const headers = new Map<number, Field>();
    const hits: Hit[] = [];
    row.forEach((value, i) => {
      if (!value.trim()) return;
      filled.push(i);
      const field = heading(value);
      if (field) headers.set(i, field);
    });

    if (headers.size) {
      const names = [...headers.values()];
      if (names.includes("property") || names.includes("nomenclature")) {
        row.forEach((value, i) => {
          const key = compact(value);
          if (serialHeading.test(key)) headers.set(i, "serial");
          if (/^ціна(?:грн|грнкоп)?$/u.test(key)) headers.set(i, "price");
        });
      }
      // Support a label/value row as well as a complete header row.
      if (headers.size === 1 && filled.length === 2 && headers.has(filled[0]) &&
        !/^(?:кількість|одиниця|одвиміру|примітка|підрозділ|назва|дата|ціна|№|номер|грн|коп|бпла|піб)$/u.test(compact(row[filled[1]]))) {
        return pieces(row[filled[1]], headers.get(filled[0])!, offsets[filled[1]], false, false, ammunition);
      }
      if (headers.size > 1 || !columns.size || headers.has(filled[0])) {
        columns = headers;
        justOpened = true;
        return [];
      }
    }
    if (columns.size && filled.some((i) => /^(?:прізвище|піб|командир|посада|підпис|голова комісії|члени комісії|склав|затверджую)(?:\s|:|$)/iu.test(row[i].trim()))) {
      columns.clear();
    }
    if (columns.size) {
      if (justOpened && filled.length > 1 && filled.every((i) => row[i].trim() === String(i + 1))) {
        justOpened = false;
        return [];
      }
      if (filled.length && filled.every((i) => moneyUnit.test(compact(row[i])))) {
        for (const i of filled) {
          const left = columns.get(i - 1);
          if (compact(row[i]) === "коп" && (left === "price" || left === "total")) columns.set(i, left);
        }
        return [];
      }
      justOpened = false;
      const fields = [...columns.values()];
      const act = fields.includes("serial") && fields.includes("nomenclature");
      const hasSerial = [...columns].some(([i, field]) => field === "serial" && hasValue(row[i]?.trim() ?? ""));
      // Word may merge all preceding fields in a total row. The last amount
      // is still sensitive even if the row is shorter than the header.
      const totals = filled.some((i) => sumLabel.test(row[i].trim()));
      const totalCol = fields.includes("total") && totals && row.length === 2 ? 1 : undefined;
      for (const i of filled) {
        const field = i === totalCol ? "total" : columns.get(i);
        if (!field || totals && field !== "total" && field !== "price") continue;
        hits.push(...pieces(row[i], field, offsets[i], hasSerial, act, ammunition));
      }
    }
    if (hits.length || row.length > 1) return hits;
    // Plain text, including label/value entries on the same printed line.
    const text = row[0] ?? "";
    for (const m of text.matchAll(/(?:^|[;\n])\s*([^:;=№#\n]{1,100}?)\s*(?:[:=№#]|\s[—–-])\s*([^;\n]+)/gu)) {
      const field = heading(m[1]);
      if (field) hits.push(...pieces(m[2], field, m.index + m[0].length - m[2].length, false, false, ammunition));
    }
    return hits;
  };
}
