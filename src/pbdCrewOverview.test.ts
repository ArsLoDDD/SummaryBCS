import { describe, expect, it } from "vitest";
import { editorCrewOverview, filterCrewOverview, readPbdCrews, sourceCrewOverview, summaryCrewOverview } from "./pbdCrewOverview";
import { buildPbdDocument, createPbdWorkspace, pbdDocumentText, pbdFileName } from "./pbdModel";
import { createPbdCrew, createPbdMember, createPbdStrip, emptyPbdStructured } from "./pbdStructured";
import { editAddition, editSection, generateParts, importPbdBatch, newPbdSummary, type PbdSummaryState } from "./pbdSummaryModel";

const date = "2026-12-10";
const first = "ТЕСТЕНКО-001 Макет Прикладович";
const second = "ПРИКЛАД-002 Мар’яна Іванівна";
function report(unit: string, fullName: string) {
  const day = createPbdWorkspace(date, unit).days[date];
  Object.assign(day.values, { military_unit_short_name: "Тест", ksp_name: "Макет", ksp_locality: "Приклад" });
  const person = { fullName, rank: "старший солдат", id: "1", unitName: unit, position: "", callsign: "" };
  const member = createPbdMember(person, date);
  member.periods.push({ ...member.periods[0], id: "second" });
  const excluded = createPbdMember({ ...person, id: "2", fullName: "ПРОПУСК Тест" }, date);
  excluded.included = false;
  const crew = { ...createPbdCrew(unit), crewName: "Тест", positionName: "Зразок", members: [member, excluded],
    mgrs: "УМОВНІ-ДАНІ", locality: "Приклад" };
  day.structured = emptyPbdStructured();
  day.structured.modes.flight_operations = "structured";
  day.structured.strips = [{ ...createPbdStrip(), name: "Тест", crews: [crew] }];
  return day;
}
const rows = (state: PbdSummaryState) => summaryCrewOverview(generateParts(state).find((part) => part.id === "3.3")!.text, state.sources);

describe("ПБД · короткий перегляд екіпажів", () => {
  it("matches editor snapshots with two merged reports without grouping by the crew or position name", async () => {
    const days = [report("1 РУБАК", first), report("2 РУБАК", second)];
    const expected = days.flatMap((day) => editorCrewOverview(day, buildPbdDocument(day).values.flight_operations));
    const state = await importPbdBatch(newPbdSummary(), ["1.docx", "2.docx"], async (path) => {
      const day = days[Number(path[0]) - 1];
      return { fileName: pbdFileName(day), fingerprint: path, paragraphs: pbdDocumentText(day).split("\n") };
    });
    expect(expected).toEqual([
      { unit: "1 РУБАК", crew: "Тест", position: "Зразок", members: ["старший солдат " + first] },
      { unit: "2 РУБАК", crew: "Тест", position: "Зразок", members: ["старший солдат " + second] },
    ]);
    expect(rows(state)).toEqual(expected);
    expect(filterCrewOverview(expected, "тест МАР'ЯНА зрАзок")).toEqual([expected[1]]);
    expect(filterCrewOverview(expected, "ПРОПУСК")).toEqual([]);
  });

  it("uses manual editor text instead of dormant cards and follows live corrections and additions", () => {
    const day = report("1 РУБАК", first);
    day.structured!.modes.flight_operations = "manual";
    day.values.flight_operations = 'Із стартової позиції “Інша” екіпажем «Тест» у складі:\n- солдат ' + second + ';';
    const expected = { unit: "1 РУБАК", crew: "Тест", position: "Інша", members: ["солдат " + second] };
    expect(editorCrewOverview(day, buildPbdDocument(day).values.flight_operations)).toEqual([expected]);
    const oldText = buildPbdDocument(report("1 РУБАК", first)).values.flight_operations;
    const state = newPbdSummary();
    state.sources = [{ path: "a.docx", fileName: "a.docx", fingerprint: "a", unit: "1 РУБАК", date, warnings: [], sections: { "3.3": oldText } }];
    const edited = editSection(state, "3.3", day.values.flight_operations.replace("екіпажем", "екіпажем 1 РУБАК"));
    const result = rows(editAddition(edited, "3.3", 'З позиції старту "Нова" екіпаж «Тест» 1 РУБАК у складі: ' + second));
    expect(result).toEqual([expected, { ...expected, position: "Нова", members: [second] }]);
  });

  it("does not take a new duty, a person outside a list, or an aircraft for a crew member", () => {
    const text = ["Екіпаж «А» у складі:", "- солдат " + first + " — з 08:00 год;", "На КСП залучені:", "- солдат " + second,
      "Зі стартової позиції БпАК «Система» – «Зразок» екіпажем «Б» (БпЛА «В») у складі:", "В період з 18:01 відомості відсутні."].join("\n");
    expect(readPbdCrews(text)).toEqual([
      { unit: "", crew: "А", position: "", members: ["солдат " + first] },
      { unit: "", crew: "Б", position: "Зразок", members: [] },
    ]);
    expect(readPbdCrews("не заповнено")).toEqual([]);
  });

  it("supports wrapped Word headers and does not lose later names after a blank person", () => {
    const text = ["Із стартової позиції «Зразок» (УМОВНІ-ДАНІ)", "екіпажем «Приклад» у складі:",
      "-особу не вказано – період не вказано;", "-штаб-сержант " + second + " (Підрозділ) з 08:00 год;",
      "Смуга А", "- солдат " + first].join("\r\n");
    expect(readPbdCrews(text)).toEqual([
      { unit: "", crew: "Приклад", position: "Зразок", members: ["штаб-сержант " + second] },
    ]);
  });

  it("compares the same query across original files and the revised summary without changing either", () => {
    const state = newPbdSummary();
    state.sources = [first, second].map((person, i) => ({
      path: i + ".docx", fileName: i + ".docx", fingerprint: String(i), unit: (i + 1) + " РУБАК", date, warnings: [],
      sections: { "3.3": "Екіпаж «Початковий» у складі: " + person },
    }));
    const edited = editSection(state, "3.3", "Екіпаж «Оновлений» у складі: " + first);
    const query = "Тестенко";
    expect(filterCrewOverview(rows(edited), query)[0].crew).toBe("Оновлений");
    expect(filterCrewOverview(sourceCrewOverview(edited.sources[0]), query)).toEqual([
      { unit: "1 РУБАК", crew: "Початковий", position: "", members: [first] },
    ]);
    expect(filterCrewOverview(sourceCrewOverview(edited.sources[1]), query)).toEqual([]);
    expect(rows(edited)[0].crew).toBe("Оновлений");
  });

  it("shows the source unit only for an unambiguous unlabeled record", () => {
    const text = "Екіпаж «Зразок» у складі: " + first;
    const sources = ["А", "Б"].map((unit) => ({ unit, sections: { "3.3": text } }));
    expect(summaryCrewOverview(text, sources.slice(0, 1))[0].unit).toBe("А");
    expect(summaryCrewOverview(text, sources)[0].unit).toBe("");
    expect(summaryCrewOverview(text.replace(first, second), sources.slice(0, 1))[0].unit).toBe("");
  });
});
