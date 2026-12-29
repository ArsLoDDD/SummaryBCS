// Only the opening paragraphs of 3.3 belong here. The same phrases can
// occur later in a strip or an event, where they are individual records.
export interface BattalionActivity {
  units?: string[];
  battalion?: string;
  regiment?: string;
  intro?: string;
  duty?: string;
}

const day = String.raw`(?:год\.? )?(\d{2}\. ?\d{2}\. ?\d{4})(?: року)?`;
export const dailyRange = new RegExp("період з 18 ?: ?0[01] " + day + " по 18 ?: ?00 " + day, "iu");
export const activityCaption = /^(?:Вогневе ураження (?:по противнику|противника) та )?виконання спланованих завдань(?: [^:]+)?:$/iu;
const assault = /^Штурмові дії /iu;
const negativeAssault = /^Штурмові дії (?:.+ )?по противнику не проводилис[ья]\.?$/iu;
const titles = {
  reconnaissance: "Розвідка противника та виконання спланованих завдань",
  strike: "Вогневе ураження противника та виконання спланованих завдань",
};
type Kind = keyof typeof titles;
const flightLine = /^(?:Розвідка противника|Вогневе ураження (?:по противнику|противника)) та виконання спланованих завдань .+? за (період з .*)$/iu;
const flightResult = /(?:^|\s)(здійснено (\d+) (розвідувальн|ударн)(?:ий|і|их) вил(?:іт|ьот(?:и|ів))|не зд[іи]йснювалис[ья])\.?\s*$/iu;

// Return an offset into the original string, not a trimmed copy.
export function activityResultStart(line: string): number | undefined {
  if (!flightLine.test(line.trim())) return;
  const result = flightResult.exec(line);
  if (result) return result.index + result[0].indexOf(result[1]);
}

function readCount(line: string, kind: Kind, start: string, end: string) {
  const period = flightLine.exec(line)?.[1];
  if (!period || !start) return;
  const range = dailyRange.exec(period);
  if (!range || range.index || range[1].replaceAll(" ", "") !== start || range[2].replaceAll(" ", "") !== end) return;
  if (period[range[0].length] !== " ") return;
  const result = period.slice(range[0].length + 1);
  const detailed = flightResult.exec(result);
  if (detailed) {
    if (detailed.index !== 0) return;
    if (detailed[2] === undefined) return 0;
    if ((kind === "strike") !== /^ударн$/iu.test(detailed[3])) return;
  }
  const generic = /^(?:здійснювалис[ья] )?(\d+)(?: раз(?:и|ів)?)?\.?$/iu.exec(result);
  const number = Number(detailed?.[2] ?? generic?.[1]);
  if (Number.isSafeInteger(number)) return number;
}

function resultText(kind: Kind, count: number) {
  if (count === 0) return "не здійснювалися.";
  const forms = kind === "strike"
    ? ["ударний виліт", "ударних вильоти", "ударних вильотів"]
    : ["розвідувальний виліт", "розвідувальні вильоти", "розвідувальних вильотів"];
  const form = count % 10 === 1 && count % 100 !== 11 ? 0
    : [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? 1 : 2;
  return "здійснено " + count + " " + forms[form] + ".";
}

function withParent(name: string, parent = "") {
  return !parent || (" " + name.toLowerCase()).endsWith(" " + parent.toLowerCase()) ? name : [name, parent].filter(Boolean).join(" ");
}

export interface ActivityReview { unit: string; line: string; message: string }

export function companyActivity(leads: string[], options: BattalionActivity, start: string, end: string) {
  const compact = (s: string) => s.replace(/[\u00ad\u200b\ufeff]/gu, "").trim().replace(/\s+/gu, " ");
  const intro = options.intro?.trim() ?? "";
  const lines = leads.map((lead) => lead.split("\n").filter((line) => compact(line)));
  if (!lines.some((rows) => rows.some((line) => /^(?:Штурмові дії|Розвідка противника|Вогневе ураження) /iu.test(compact(line))))) {
    return {
      text: [intro, ...leads].filter(Boolean).join("\n"),
      warning: "У п. 3.3 немає стандартних вступних записів. Звірте відомості з ПБД підрозділів.",
    };
  }
  const battalion = compact(options.battalion ?? "");
  const heading = withParent(battalion, compact(options.regiment ?? ""));
  const caption = intro.split("\n").some((line) => activityCaption.test(compact(line)))
    ? "" : ["Вогневе ураження по противнику та виконання спланованих завдань", heading].filter(Boolean).join(" ") + ":";
  const period = start ? " за період з 18:01 год " + start + " по 18:00 год " + end : "";
  const review = new Set<string>();
  const defaults: string[] = [];
  const reviewRows: ActivityReview[] = [];

  const blocks = lines.map((rows, index) => {
    const unit = compact(options.units?.[index] ?? "");
    const name = withParent(unit, battalion);
    const assaults: string[] = [];
    const flights: Record<Kind, string[]> = { reconnaissance: [], strike: [] };
    const other: string[] = [];
    for (const line of rows) {
      const text = compact(line);
      if (activityCaption.test(text)) continue;
      if (assault.test(text)) assaults.push(line);
      else if (/^Розвідка /iu.test(text)) flights.reconnaissance.push(line);
      else if (/^Вогневе ураження /iu.test(text)) flights.strike.push(line);
      else other.push(line);
    }
    // Never add conflicting statements, infer a zero from a missing number,
    // or rewrite a different date as if it applied to this reporting day.
    const standardAssault = assaults.length === 1 && negativeAssault.test(compact(assaults[0]));
    const counts = {
      reconnaissance: readCount(compact(flights.reconnaissance[0] ?? ""), "reconnaissance", start, end),
      strike: readCount(compact(flights.strike[0] ?? ""), "strike", start, end),
    };
    const canSupplyMissingKind = !!unit && !other.length && (!assaults.length || standardAssault)
      && flights.reconnaissance.length + flights.strike.length === 1
      && (counts.reconnaissance !== undefined || counts.strike !== undefined);
    if (!standardAssault || other.length) review.add(unit);
    function check(line: string, message: string) {
      for (const row of line.split("\n")) reviewRows.push({ unit, line: row, message });
      return line;
    }
    function render(kind: Kind) {
      const records = flights[kind];
      if (records.length === 1 && counts[kind] !== undefined) {
        return titles[kind] + " " + name + period + " " + resultText(kind, counts[kind]);
      }
      if (!records.length && canSupplyMissingKind) {
        defaults.push(unit + " (" + (kind === "strike" ? "вогневе ураження" : "розвідка") + ")");
        return check(titles[kind] + " " + name + period + " " + resultText(kind, 0), "Значення підставлено за замовчуванням. Звірте з ПБД підрозділу.");
      }
      review.add(unit);
      return check(records.length ? records.join("\n") : titles[kind] + " " + name + period + " —.", "Перевірте відомості про вильоти за звітний період.");
    }
    return [
      standardAssault ? "Штурмові дії " + name + " по противнику не проводились."
        : check(assaults.join("\n") || "Штурмові дії " + name + " по противнику —.", "Перевірте запис про штурмові дії."),
      render("reconnaissance"), render("strike"), ...other.map((row) => check(row, "Перевірте нестандартний вступний запис.")),
    ].join("\n");
  });
  return {
    text: [intro, caption, blocks.join("\n\n")].filter(Boolean).join("\n"),
    reviewRows,
    warning: [
      defaults.length ? "У п. 3.3 за замовчуванням вказано «не здійснювалися». Звірте з ПБД " + defaults.join(", ") + "." : "",
      review.size ? "Перевірте неповні або нестандартні записи п. 3.3 для " + [...review].join(", ") + "." : "",
    ].filter(Boolean).join(" "),
  };
}
