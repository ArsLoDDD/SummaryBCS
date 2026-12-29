import { validCrewDate } from "./crewRegister";
import { recoverSummaryImportNotes } from "./pbdImportNotes";
import template from "./pbdTemplate.json";

export interface ImportedPbdText {
  fileName: string;
  fingerprint: string;
  paragraphs: string[];
}

export interface PbdSummarySource {
  fileName: string;
  fingerprint: string;
  unit: string;
  date: string;
  sections: Record<string, string>;
  kspName?: string;
  signerName?: string;
  signerRank?: string;
  author?: string;
  warnings: string[];
}

const compact = (value: string) => value.replace(/[\u00ad\u200b\ufeff]/gu, "").replace(/\s+/gu, " ").trim();
const folded = (value: string) => compact(value).toLocaleUpperCase("uk-UA").replace(/[“”„«»]/gu, '"');
const number = /^(10|[1-9](?:\.[1-9])?)(?:[.)]\s*|\s+)(?=\p{L})/u;
const normalTitle = (value: string) => folded(value).replace(/[.:]+$/u, "").trim();
const subProblems = new Set(["8.1", "8.2"]);

// Use the editor's actual Word heading captions. Word may store numbering in
// numbering.xml, e.g. the 7 in section 7 never appears in document.xml.
const headings = new Map<string, string>();
const inlineHeadings = new Set<string>();
for (const paragraph of template.paragraphs) {
  const line = compact(paragraph);
  const prefix = number.exec(line);
  const id = prefix?.[1] ?? (line.startsWith("ВИТРАТИ ") ? "7" : undefined);
  if (!id) continue;
  headings.set(id, normalTitle(line.slice(prefix?.[0].length ?? 0)));
  if (line.endsWith(":")) inlineHeadings.add(id);
}

function heading(value: string, rejectUnknownTen = false) {
  const line = compact(value);
  if (!line) return;
  const prefix = number.exec(line);
  const rest = line.slice(prefix?.[0].length ?? 0);
  const title = normalTitle(rest);
  if ((rejectUnknownTen && prefix?.[1] === "10") || /^ЗАГАЛЬНЕ КІЛЬКІСНО[-–—]ЯКІСНЕ СПІВВІДНОШЕННЯ/u.test(title)) {
    return { id: "10", tail: "" };
  }
  for (const [id, caption] of headings) {
    if (prefix && prefix[1] !== id) continue;
    if (title === caption) return { id, tail: "" };
    const punctuation = rest[caption.length];
    if (title.startsWith(caption) && (prefix && (punctuation === "." || punctuation === ":")
      || inlineHeadings.has(id) && punctuation === ":")) {
      return { id, tail: rest.slice(caption.length + 1).trim() };
    }
  }
  if ((!prefix || prefix[1] === "3.3") && title === "ХІД ВИКОНАННЯ СПЛАНОВАНИХ ЗАВДАНЬ") return { id: "3.3", tail: "" };
  if (prefix?.[1] === "7" && title.startsWith("ВІДОМОСТІ ЩОДО ВИТРАТ ")) return { id: "7", tail: rest.split(":").slice(1).join(":").trim() };
}

// Word can put the number in a list definition instead of the visible text.
export function pbdHeadingNumber(line: string) {
  return heading(line)?.id;
}

const dateWarning = "Дата в назві файла відрізняється. Використано дату із заголовка.";
const unitWarning = "Назва підрозділу у файлі й заголовку різниться. Перевірте підрозділ.";
const missingPrefix = "Не розпізнано розділи: ";
const missingSuffix = ". Перевірте текст перед експортом.";

// Existing drafts store a single string per file warning, including the full
// list of unrecognized sections. Expose each missing section independently.
export function sourceWarningLinks(warning: string): { message: string; section?: string; field?: string }[] {
  if (warning === dateWarning) return [{ message: warning, field: "report_date" }];
  if (warning === unitWarning) return [{ message: warning, field: "unit_short_name" }];
  if (warning.startsWith(missingPrefix) && warning.endsWith(missingSuffix)) {
    const ids = warning.slice(missingPrefix.length, -missingSuffix.length).split(", ");
    if (ids.every((id) => headings.has(id))) return ids.map((section) => ({ section, message: "Не розпізнано розділ " + section + ". Перевірте текст." }));
  }
  return [{ message: warning }];
}

function metadata(header: string, fileName: string, paragraphs: string[], warnings: string[], forEditor: boolean) {
  const normalized = compact(header);
  const start = /ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ /iu.exec(normalized);
  const title = start && normalized.slice(start.index).split(/ Карта \d+:/iu, 1)[0].match(/ КОМАНДИРА (.+)/iu)?.[1];
  if (!title) throw new Error("Не знайдено заголовка ротного ПБД.");
  const dateMatch = /(?<!\d)(\d{2}\.\d{2}\.\d{4}|\d{4}-\d{2}-\d{2})(?!\d)/u.exec(title);
  const date = dateMatch?.[1].split(".").reverse().join("-") ?? "";
  if (!validCrewDate(date)) throw new Error("Відсутня або некоректна дата в заголовку ПБД.");
  const longName = title.slice(0, dateMatch?.index).split(/,?\s+КСП(?:\s|$)|,|\s+\d{1,2}:\d{2}/iu)[0].trim();
  if (!longName || /^не заповнено/iu.test(longName)) throw new Error("У заголовку ПБД не вказано підрозділ.");
  const nameInFile = /^(?:Підсумкове[ _]+(?:бойове[ _]+)?донесення|ПБД)[ _]+(.+)_(\d{2}\.\d{2}\.\d{4})\.docx?$/iu.exec(fileName);
  const stamp = /(\d{2}\.\d{2}\.\d{4})\.docx?$/iu.exec(fileName)?.[1];
  if (stamp && stamp.split(".").reverse().join("-") !== date) {
    warnings.push(dateWarning);
  }
  const matchesTitle = (name: string) => Boolean(name) && (folded(longName) + " ").startsWith(folded(name) + " ");
  // The title contains both the short name and the parent unit. The same
  // short name appears alone in the standard template, even in archived files.
  let shortName = "";
  for (const paragraph of paragraphs) {
    const candidate = /^КСП (.+?) [–—-] /iu.exec(compact(paragraph))?.[1];
    if (candidate && matchesTitle(candidate)) {
      shortName = candidate;
      break;
    }
  }
  // A parent unit can follow the company in both the title and the KSP
  // caption. A label in the composition must also be a prefix of the title.
  const composition = paragraphs.findIndex((p) => /^Склад та бойовий порядок[.:]?$/iu.test(compact(p)));
  const label = composition >= 0 ? compact(paragraphs.slice(composition + 1).find((p) => p.trim()) ?? "")
    .match(/^([^:]{1,100}):/u)?.[1]?.trim() : "";
  const code = /^(?:ПІДР-ТЕСТ-\d+|\d+\s*РУБАК)(?=\s|$)/iu.exec(longName)?.[0];
  // The summary groups by company code. The editor needs the original short
  // name when a second caption confirms the boundary with its parent unit.
  const confirmed = forEditor && shortName && paragraphs.some((line) => compact(line).startsWith("Втрати ОВТ " + shortName + " за період "));
  if (!confirmed) {
    if (label && matchesTitle(label)) shortName = label;
    else if (code) shortName = code;
  }
  // An anonymized filename contains a sequence number, not the unit name.
  const fromName = /^ТЕСТ_\d+$/iu.test(nameInFile?.[1] ?? "") ? "" : compact(nameInFile?.[1] ?? "");
  const unit = shortName || (matchesTitle(fromName) ? longName.slice(0, fromName.length) : longName);
  if (fromName && folded(unit) !== folded(fromName)) {
    warnings.push(unitWarning);
  }
  return { unit, date };
}

// In the editor the signer's role is one Word paragraph, then a two-cell
// signature table and a date. Keep the role's embedded line breaks together.
function bodyEnd(paragraphs: string[]) {
  // A paragraph may quote the imprint. Only strip the final block of copy
  // details, never everything after the first occurrence in the report.
  let imprint = -1;
  for (let i = paragraphs.length - 1; i >= 0; i--) {
    const line = compact(paragraphs[i]);
    if (!line) continue;
    if (/^Надруковано один примірник/iu.test(line)) {
      imprint = i;
      break;
    }
    if (/^(?:Прим\.\s*№ .*до справи|Виконав і надрукував)/iu.test(line)) imprint = i;
    if (heading(line)) break;
  }
  const end = imprint === -1 ? paragraphs.length : imprint;
  const before = (index: number) => {
    let i = index - 1;
    while (i >= 0 && !paragraphs[i].trim()) i--;
    return i;
  };
  let last = before(end);
  if (imprint !== -1 && compact(paragraphs[last] ?? "") === "\\") last = before(last);
  const dated = /^(?:\d{2}\.\d{2}\.\d{4}|\d{4}-\d{2}-\d{2})(?:\s*р(?:оку)?)?\.?$/iu.test(compact(paragraphs[last] ?? ""));
  const signature = dated ? before(last) : last;
  const row = paragraphs[signature] ?? "";
  const role = before(signature);
  const plainSignature = /\s\p{Lu}[\p{Lu}’ʼ'.-]+(?:-\d+)?$/u.test(row.trim());
  if (role >= 0 && ((row.split(/\t+/u).length === 2 && (dated || imprint !== -1))
    || (dated && imprint !== -1 && plainSignature))) {
    return heading(paragraphs[role]) ? signature : role;
  }
  return end;
}

function content(lines: string[]) {
  let first = 0;
  let last = lines.length;
  while (first < last && !lines[first].trim()) first++;
  while (last > first && !lines[last - 1].trim()) last--;
  return lines.slice(first, last).join("\n");
}

export function parsePbdSource(input: ImportedPbdText): PbdSummarySource {
  return parseCompanyPbd(input, "summary").source;
}

export function pbdSignatureRow(row: string) {
  const cells = row.split(/\t+/u);
  const plain = /^(.+?) (\p{Lu}[\p{L}’ʼ'.-]*(?: \p{Lu}[\p{L}’ʼ'.-]*)? \p{Lu}[\p{Lu}’ʼ'.\d-]+)$/u.exec(compact(row));
  const rank = cells.length === 2 ? cells[0] : plain?.[1];
  const name = compact(cells.length === 2 ? cells[1] : plain?.[2] ?? "");
  return { rank, name };
}

// Keep only the labels needed for the source overview. The raw header and
// footer, including the workstation and file number, stay out of the draft.
function overviewLabels(header: string, footer: string[], source: PbdSummarySource) {
  const ksp = /КСП\s*[«“"]([^»”"]+)[»”"]/iu.exec(header)?.[1].trim();
  const usable = (value: string | undefined): value is string =>
    !!value && value.length <= 1000 && !/не заповнено|не вказано/iu.test(value);
  if (usable(ksp)) source.kspName = ksp;
  const lines = footer.map((line) => line.trim()).filter(Boolean);
  const split = lines.findIndex((line) => /^(?:Надруковано один примірник|Прим\.|Виконав і надрукував|АРМ №)/iu.test(line));
  const signature = lines.slice(0, split < 0 ? lines.length : split);
  if (signature.at(-1) === "\\") signature.pop();
  if (/^\d{2,4}[.-]\d{2}[.-]\d{2,4}/u.test(signature.at(-1) ?? "")) signature.pop();
  const { name, rank } = pbdSignatureRow(signature.at(-1) ?? "");
  if (usable(name) && usable(rank)) {
    source.signerName = name;
    source.signerRank = compact(rank);
  }
  const author = lines.find((line) => /^Виконав і надрукував/iu.test(line))?.replace(/^Виконав і надрукував[:\s]+/iu, "");
  if (usable(author) && folded(author) !== folded(name)) source.author = compact(author);
}

export function parseCompanyPbd(input: ImportedPbdText, mode: "editor" | "summary") {
  const { fileName, fingerprint, paragraphs } = input;
  if (!fileName?.trim() || !/\.docx?$/iu.test(fileName) || !fingerprint?.trim()
    || !Array.isArray(paragraphs) || !paragraphs.length || paragraphs.some((p) => typeof p !== "string")) {
    throw new Error("Оберіть заповнений ротний ПБД у форматі DOC або DOCX.");
  }
  if (paragraphs.some((p) => /\{\{(?:report_date|report_number|unit_short_name|recipient)\}\}/u.test(p))) {
    throw new Error("Це незаповнений шаблон. Додайте оформлений ПБД роти.");
  }
  const warnings: string[] = [];
  const header: string[] = [];
  const groups = new Map<string, string[]>();
  let current = header;
  let ninthListItem = false;
  const end = bodyEnd(paragraphs);
  const signature = compact(paragraphs[end] ?? "");
  const summaryError = mode === "editor"
    ? "Зведений ПБД має іншу структуру. Для редагування в цій вкладці перетягніть ротний ПБД. Зведення формується в Summary."
    : "Зведений ПБД не можна додавати як ротний. Оберіть вихідні ПБД підрозділів.";
  for (const paragraph of paragraphs.slice(0, end)) {
    const lines = paragraph.split(/\r\n?|\n/u);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const rejectUnknownTen = groups.has("9") && !ninthListItem;
      let marker = heading(line, rejectUnknownTen);
      // Word's manual line break can split a caption into two runs. Join
      // only when they form a known caption within the same paragraph.
      if (!marker && line.trim() && i + 1 < lines.length) {
        marker = heading(line + " " + lines[i + 1]);
        if (marker) i++;
      }
      if (!marker) {
        // Item 10 in a numbered list under section 9 is not a new section.
        // The actual summary heading is always rejected, even after a list.
        if (current === groups.get("9") && /^\s*9[.)]\s*\p{L}/u.test(line)) ninthListItem = true;
        current.push(line);
        continue;
      }
      const { id, tail } = marker;
      if (id === "10") {
        // Some signed company forms include the same final caption as the
        // battalion. Accept it only with independent evidence of origin.
        const address = compact(header.join(" "));
        if (!groups.has("9") || !/^ЗАГАЛЬНЕ КІЛЬКІСНО[-–—]ЯКІСНЕ СПІВВІДНОШЕННЯ/iu.test(
          compact(line).replace(number, ""))
          || !/Форма\s*№?\s*5\.18(?:\s|$)/iu.test(address)
          || !/Командиру .+?(?:через групу|батальйону| б БпАК)/iu.test(address)
          || !/^(?:(?:ТВО|В\.?О\.?)\s+)?Командир[а-яіїє]*\s/iu.test(signature)) {
          throw new Error(summaryError);
        }
      }
      if (groups.has(id)) throw new Error(`Розділ ${id} повторюється. Перевірте, що у файлі лише один ротний ПБД.`);
      current = tail ? [tail] : [];
      groups.set(id, current);
    }
  }
  const address = compact(header.join(" "));
  if (/Форма\s*№?\s*5\.18\s*\/\s*КЦ/iu.test(address)
    || (groups.get("2")?.some((line) => /^У складі .+:/iu.test(compact(line)))
      && paragraphs.some((p) => /^Начальник штабу /iu.test(compact(p))))) {
    throw new Error(summaryError);
  }
  const { unit, date } = metadata(address, fileName, paragraphs, warnings, mode === "editor");
  const sections: Record<string, string> = {};
  const problemParts: string[] = [];
  for (const [key, lines] of groups) {
    const body = content(lines);
    if (key === "8") problemParts.push(body);
    if (subProblems.has(key)) {
      if (body && !/^не заповнено\.?$/iu.test(body.trim())) {
        problemParts.push(key + ". " + body);
        const caption = template.paragraphs.find((p) => p.startsWith(key + "."));
        sections["8"] = [sections["8"], caption, body].filter(Boolean).join("\n");
      }
    } else sections[key] = body;
  }
  if (!Object.keys(sections).length) throw new Error("Не знайдено розділів ротного ПБД.");
  const missing = [...headings.keys()].filter((id) => !subProblems.has(id) && !(id in sections));
  if (missing.length) warnings.push(missingPrefix + missing.join(", ") + missingSuffix);
  const source: PbdSummarySource = { fileName, fingerprint, unit, date, sections, warnings };
  // New exports keep the imprint in a single bottom-anchored paragraph.
  // Split only that paragraph, leaving multiline signatory roles intact.
  const footer = paragraphs.slice(end).flatMap((p) =>
    /^Надруковано один примірник/iu.test(compact(p)) ? p.split(/\r\n?|\n/u) : [p]);
  if (mode === "summary") {
    recoverSummaryImportNotes(source);
    overviewLabels(address, footer, source);
  }
  return { source, header, footer, problemParts };
}
