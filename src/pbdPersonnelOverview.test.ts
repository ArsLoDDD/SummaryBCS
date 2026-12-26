import { describe, expect, it } from "vitest";
import { parseEditorPbd } from "./pbdEditorImport";
import { createPbdEvent, createPbdWorkspace, pbdDocumentText, pbdFileName } from "./pbdModel";
import { createPbdCrew, createPbdDuty, createPbdMember, createPbdStrip, createPbdTypedEvent, emptyPbdStructured } from "./pbdStructured";
import { editAddition, editSection, encodePbdSummary, generateParts, importPbdBatch, newPbdSummary, restorePbdSummary } from "./pbdSummaryModel";
import { editorPersonnelOverview, sourcePersonnelOverview, summaryPersonnelOverview } from "./pbdPersonnelOverview";

const date = "2026-12-10";
const unit = "1 РУБАК";
const span = "з 08:00 год 10.12.2026 по 12:00 год 10.12.2026";
const a = "ТЕСТЕНКО-001 Макет Прикладович";
const b = "ПРИКЛАД-002 Мар’яна Іванівна";
const c = "ТЕСТОВА Оксана Петрівна";
const hidden = "ПРОПУСК Іван Тестович";
const person = (fullName: string) => ({ fullName, rank: "солдат", id: fullName, unitName: unit, position: "", callsign: "" });
const member = (name: string) => createPbdMember(person(name), date);

function example(name = unit, ksp = "Макет") {
  const day = createPbdWorkspace(date, name).days[date];
  Object.assign(day.values, { military_unit_short_name: "Тест", ksp_name: ksp, ksp_locality: "Приклад",
    signer_rank: "капітан", signer_given_name: "Іван", signer_surname: "Зразок", signer_position: "Командир" });
  const s = emptyPbdStructured();
  s.modes = { flight_operations: "structured", command_duties: "structured", guard_duties: "structured" };
  s.strips.push({ ...createPbdStrip(), name: "Тест", crews: [
    { ...createPbdCrew(name), positionName: "Зразок", crewName: "Приклад", flightState: "recorded",
      members: [member(a), { ...member(hidden), included: false }], flights: [{ id: "f", date, time: "07:20" }] },
  ] });
  s.duties.push({ ...createPbdDuty("command", date, day.values), person: person(b), inBro: true },
    { ...createPbdDuty("guard", date, day.values), person: person(c), inBro: false });
  day.structured = s;
  return day;
}

const read = (text: string) => sourcePersonnelOverview({ fileName: "A.docx", fingerprint: "a", date,
  sections: { "3.3": text }, unit, warnings: [], kspName: "Головний" });

describe("ПБД · особовий склад", () => {
  it("uses active cards for every assignment and keeps separate dates, roles and evidence", () => {
    const day = example();
    day.values.flight_operations = "солдат " + hidden;
    day.structured!.duties.push({ ...createPbdDuty("guard", date, day.values), person: person(b), kspName: "Інший" });
    day.structured!.events.push({ ...createPbdTypedEvent("recon", date, day.values), time: "08:00", phase: "continue",
      positionName: "Зразок", members: [member(c), { ...member(hidden), included: false }], inBro: true });
    day.events.push({ ...createPbdEvent(date), text: "Зустріч", participants: [person(a)] });
    day.values.next_tasks = "Завтра залучити солдата " + a;
    const rows = editorPersonnelOverview(day);
    expect(rows.map((r) => r.fullName)).not.toContain(hidden);
    expect(rows.filter((r) => r.fullName === a)).toMatchObject([
      { category: "Екіпажі", crew: "Приклад", position: "Зразок", basis: [{ date: "2026-12-09", status: "БР30" }, { date, status: "БР" }] },
      { category: "Учасники подій", basis: [] }, { section: "5", category: "Плани на наступну добу", basis: [] },
    ]);
    expect(rows.filter((r) => r.fullName === b)).toMatchObject([
      { category: "Управління боєм КСП", position: "Макет", basis: [{ status: "БР" }, { status: "БР" }] },
      { category: "Охорона КСП", position: "Інший", basis: [{ status: null }, { status: null }] },
    ]);
    expect(rows.filter((r) => r.fullName === c)).toMatchObject([
      { category: "Охорона КСП", basis: [{ status: "БР30" }, { status: "БР30" }] },
      { category: "Рекогностування", basis: [{ status: "БР" }, { status: "БР" }] },
    ]);
    expect(rows.find((r) => r.category === "Підписанти")).toMatchObject({ fullName: "Іван ЗРАЗОК", basis: [] });
    expect(rows).toHaveLength(8);
  });

  it("reads the visible manual fields and override without bringing back removed people", () => {
    const day = example();
    day.structured!.modes = { guard_duties: "manual", command_duties: "manual", flight_operations: "manual" };
    day.values.command_duties = "-солдат " + a + " в період " + span + ";";
    day.values.guard_duties = "-солдат " + b + " на КСП «Інший» 2 РУБАК (у БРО) в період " + span + ";";
    day.structured!.events.push({ ...createPbdTypedEvent("recon", date, day.values), members: [member(hidden)],
      overrideText: "Військовослужбовець солдат " + c + "." });
    day.events.push({ ...createPbdEvent(date), text: "солдат " + hidden, included: false });
    const rows = editorPersonnelOverview(day);
    expect(rows).toMatchObject([
      { fullName: a, category: "Управління боєм КСП", position: "Макет", basis: [{ status: null }] },
      { fullName: b, category: "Охорона КСП", position: "Інший", unit: "2 РУБАК", basis: [{ status: "БР" }] },
      { fullName: c, category: "Учасники подій", basis: [] }, { category: "Підписанти" },
    ]);
  });

  it("reads explicit post and event details without assigning a general period to all people", () => {
    const rows = read(["На КСП «Зразок» (у БРО) залучено.", "Позмінне управління боєм здійснюють:",
      "-солдат " + a + " в період " + span + ";", "Позмінна охорона та оборона КСП у складі:",
      "-солдат " + c + " на КСП «Інший» в період " + span + ";", "-солдат " + b + ";",
      "В період з 18:01 год 09.12.2026 по 18:00 год 10.12.2026 було проведено:",
      "08:00 год 10.12.2026 приступили до рекогностування позиції старту БпЛА «Контур» у БРО військовослужбовці:",
      "солдат " + a + ":", "", "-в період " + span + " здійснював рекогностування;"].join("\r\n"));
    expect(rows).toMatchObject([
      { fullName: a, category: "Управління боєм КСП", position: "Зразок", unit, basis: [{ status: "БР" }] },
      { fullName: c, category: "Охорона КСП", position: "Інший", basis: [{ status: null }] },
      { fullName: b, category: "Охорона КСП", position: "Зразок", basis: [] },
      { fullName: a, category: "Рекогностування", position: "Контур", periods: [span], basis: [{ status: "БР" }] },
    ]);
  });

  it("keeps distinct people with the same name and uses the flight on the matching day and assignment", () => {
    const day = example();
    const crew = day.structured!.strips[0].crews[0];
    const first = member(a);
    const second = member(a);
    const other = member(a);
    other.person.id = "another";
    Object.assign(first.periods[0], { startDate: date, startTime: "06:00", endTime: "08:00" });
    Object.assign(second.periods[0], { startDate: date, startTime: "08:01", endTime: "09:00" });
    Object.assign(other.periods[0], { startDate: date, startTime: "09:01" });
    crew.members = [first, second, other];
    const rows = editorPersonnelOverview(day).filter((item) => item.fullName === a);
    expect(rows).toMatchObject([{ basis: [{ date, status: "БР" }] }, { basis: [{ date, status: "БР30" }] }]);
    expect(rows[0].periods).toHaveLength(2);
  });

  it("handles free-form assignments and wrapped crew declarations", () => {
    const rows = read(["Із стартової позиції «Зразок» (УМОВНІ-ДАНІ)", "екіпажем «Приклад» у складі:",
      "-особу не вказано – період не вказано;", "-штаб-сержант " + b + " (Підрозділ) з 08:00 год;",
      "Управління боєм КСП Макет: Петров", "Охорона КСП «Приклад» — Іванов", "Охорона КСП МАКЕТ Петров"].join("\n"));
    expect(rows).toMatchObject([
      { fullName: b, category: "Екіпажі", position: "Зразок" },
      { fullName: "Петров", category: "Управління боєм КСП", position: "Макет", basis: [] },
      { fullName: "Іванов", category: "Охорона КСП", position: "Приклад", basis: [] },
      { fullName: "Петров", category: "Охорона КСП", position: "МАКЕТ", basis: [] },
    ]);
  });

  it("tracks the editor's imported Word content, including stand-alone actions and assigned people", () => {
    const day = example();
    const s = day.structured!;
    s.events = (["arrival", "departure", "arrangement", "recon", "kspGuard", "kspCommand"] as const).map((kind) => ({
      ...createPbdTypedEvent(kind, date, day.values), members: [member(a)], time: "08:00",
      workStrip: "Район", locationKind: kind === "recon" ? "area" : "position", positionName: "Інша", crewName: "Приклад",
      phase: "continue",
    }));
    day.events.push({ ...createPbdEvent(date), text: "Зустріч", time: "15:00", participants: [person(c)] });
    const input = { fileName: pbdFileName(day), fingerprint: "test", paragraphs: pbdDocumentText(day).split("\n") };
    for (const rows of [editorPersonnelOverview(day), editorPersonnelOverview(parseEditorPbd(input).day)]) {
      expect(rows.filter((r) => r.fullName === a).map((r) => r.category).sort()).toEqual([
        "Екіпажі", "Прибуття на позицію", "Вибуття з позиції", "Облаштування позиції", "Рекогностування",
        "Охорона КСП", "Управління боєм КСП",
      ].sort());
      expect(rows.find((r) => r.category === "Рекогностування")).toMatchObject({ area: "Район", position: "" });
      expect(rows.find((r) => r.category === "Учасники подій")).toMatchObject({ fullName: c, basis: [] });
    }
  });

  it("preserves distinct KSP labels through import and storage, and follows merged edits only", async () => {
    const days = [example(), example("2 РУБАК", "Інший")];
    const state = await importPbdBatch(newPbdSummary(), ["1.docx", "2.docx"], async (path) => {
      const day = days[Number(path[0]) - 1];
      return { fileName: pbdFileName(day), fingerprint: path, paragraphs: pbdDocumentText(day).split("\n") };
    });
    const saved = restorePbdSummary(encodePbdSummary(state));
    for (const source of saved.sources) {
      const entries = sourcePersonnelOverview(source);
      expect(entries.map((r) => r.fullName)).toEqual([a, b, c, "Іван ЗРАЗОК"]);
      expect(entries[0].basis).toMatchObject([{ status: "БР30" }, { status: "БР" }]);
      expect(entries[1].position).toEqual(source.kspName);
      expect(entries[1].basis).toMatchObject([{ status: null }, { status: null }]);
    }
    const merged = summaryPersonnelOverview(generateParts(saved), saved.sources);
    expect(merged.filter((r) => r.fullName === b)).toMatchObject([
      { unit, position: "Макет", category: "Управління боєм КСП" },
      { unit: "2 РУБАК", position: "Інший", category: "Управління боєм КСП" },
    ]);
    expect(merged).toHaveLength(6);
    const changed = editAddition(editSection(saved, "3.3", "Охорона КСП «Новий» — Петров"), "9", "Згадано солдата " + c + ".");
    changed.header.chiefName = "Макет ЗРАЗОК";
    const current = summaryPersonnelOverview(generateParts(changed), changed.sources, date, changed.header);
    expect(current).toMatchObject([{ category: "Охорона КСП", position: "Новий", fullName: "Петров", basis: [] },
      { category: "Інші згадки", section: "9", fullName: c, basis: [] }, { category: "Підписанти", fullName: "Макет ЗРАЗОК" }]);
  });
});
