import { describe, expect, it } from "vitest";
import { fillDocumentText } from "./documentTextFields";
import { copyPbdDayToDate, copyPbdToDate } from "./pbdDateCopy";
import {
  buildPbdDocument, createPbdEvent, createPbdShelling, createPbdWorkspace, openPbdDate, pbdFileName,
  restorePbdWorkspace, validatePbdDraftPayload,
} from "./pbdModel";
import {
  createPbdCrew, createPbdDuty, createPbdMember, createPbdStrip, createPbdTypedEvent, emptyPbdStructured,
} from "./pbdStructured";
import { writeReportFragment } from "./reportFragments";

const from = "2026-12-21", to = "2026-12-25";
const person = { id: "p", fullName: "ПРИКЛАД Іван", rank: "солдат", position: "", callsign: "", unitName: "Тест" };

describe("copying the selected PBD as another reporting day", () => {
  it("copies the Word snapshot, updates timestamps and retains historical dates and the original", () => {
    const state = createPbdWorkspace(from, "Тест");
    const day = state.days[from];
    day.importedWord = true;
    day.importNotes = "Поза формою 21.12.2026";
    day.shellings = [{ ...createPbdShelling(), time: "16:00" }];
    Object.assign(day.values, {
      report_number: "17",
      composition_changes: "Наказ від 20.12.2026",
      flight_operations: "з 18:01 год 20.12.2026 по 18:00 год 21.12.2026; 21.12.2026 о 07:00 год.\n07:00 год 21.12.2026 згідно з БР від 20.12.2026",
      command_duties: "з 19:30 год 20.12.2026 по 23:59 год 20.12.2026",
      guard_duties: "з 00:01 год 21.12.2026 по 18:00 год 21.12.2026",
      other_issues: "Відомості за 21.12.2026",
    });
    const before = structuredClone(state);
    const next = copyPbdToDate(state, to);
    const copy = next.days[to];
    expect(next.selectedDate).toBe(to);
    expect(next.days[from]).toBe(day);
    expect(copy.importedWord).toBe(true);
    expect(copy.importNotes).toBe(day.importNotes);
    expect(pbdFileName(copy)).toContain("25.12.2026.docx");
    expect(buildPbdDocument(copy).values).toMatchObject({
      report_number: "17", report_date: "25.12.2026", period_start_date: "24.12.2026", period_end_date: "25.12.2026",
      composition_changes: "Наказ від 20.12.2026",
      flight_operations: "з 18:01 год 24.12.2026 по 18:00 год 25.12.2026; 25.12.2026 о 07:00 год.\n07:00 год 25.12.2026 згідно з БР від 20.12.2026",
      command_duties: "з 19:30 год 24.12.2026 по 23:59 год 24.12.2026",
      guard_duties: "з 00:01 год 25.12.2026 по 18:00 год 25.12.2026",
      other_issues: "Відомості за 21.12.2026",
    });
    copy.shellings[0].time = "16:15";
    copy.values.report_number = "18";
    expect(state).toEqual(before);
    expect(restorePbdWorkspace(JSON.parse(validatePbdDraftPayload(JSON.stringify(next))))).toEqual(next);
  });

  it("changes adjacent dates in one pass across New Year with no replacements in references", () => {
    const day = createPbdWorkspace("2026-12-31").days["2026-12-31"];
    day.values.flight_operations = "з 22:00 год 30.12.2026 по 08:00 год. 31.12.2026. Наказ від 31.12.2026 о 07:00, 07:00 год 01.12.2026.";
    expect(copyPbdDayToDate(day, "2027-01-01").values.flight_operations)
      .toBe("з 22:00 год 31.12.2026 по 08:00 год. 01.01.2027. Наказ від 31.12.2026 о 07:00, 07:00 год 01.12.2026.");
  });

  it("shifts duties, flights, typed and free events and their members without changing hours or order dates", () => {
    const day = createPbdWorkspace(from).days[from];
    const structured = day.structured = emptyPbdStructured();
    const crew = createPbdCrew();
    crew.members.push(createPbdMember(person, from));
    crew.flights.push({ id: "f1", date: "2026-12-20", time: "19:43" }, { id: "f2", date: from, time: "15:00" });
    structured.strips.push({ ...createPbdStrip(), crews: [crew] });
    structured.duties.push(createPbdDuty("guard", from, {}));
    structured.events.push({ ...createPbdTypedEvent("recon", from, {}), time: "09:00", members: [createPbdMember(person, from)],
      battleOrder: "від 21.12.2026", overrideText: "09:00 год 21.12.2026 згідно з БР від 21.12.2026" });
    day.events.push({ ...createPbdEvent("2026-12-20"), time: "22:00", text: "Тест" });
    const copy = copyPbdDayToDate(day, "2024-03-01");
    const window = { startDate: "2024-02-29", startTime: "18:01", endDate: "2024-03-01", endTime: "18:00" };
    const shifted = copy.structured!;
    expect(shifted.strips[0].crews[0].flights).toMatchObject([{ date: window.startDate, time: "19:43" }, { date: window.endDate, time: "15:00" }]);
    expect(shifted.strips[0].crews[0].members[0].periods[0]).toMatchObject(window);
    expect(shifted.duties[0].periods[0]).toMatchObject(window);
    expect(shifted.events[0]).toMatchObject({ date: window.endDate, time: "09:00", battleOrder: "від 21.12.2026",
      members: [{ periods: [window] }], overrideText: "09:00 год 01.03.2024 згідно з БР від 21.12.2026" });
    expect(copy.events[0]).toMatchObject({ date: window.startDate, time: "22:00" });
    expect(crew.members[0].periods[0].endDate).toBe(from);
  });

  it("retains editable attendance fragments and free text on both sides after reloading", () => {
    const state = createPbdWorkspace(from);
    const field = fillDocumentText({ pattern: "Черговий {{Чергування}}", people: [{ id: "p", name: person.fullName, job: "", rank: person.rank }],
      times: { date: "2026-12-20", start: "19:00", end: "07:00", repeats: 1 } }, 32767);
    const fragment = writeReportFragment("Згідно з наказом від 20.12.2026", undefined, field, "Чергування");
    const next = writeReportFragment(fragment.text, fragment.fragments, { text: "08:30 год 21.12.2026" }, "Зміна");
    state.days[from].events.push({ ...createPbdEvent(from), ...next, text: next.text + "\nКінець" });
    const copy = copyPbdToDate(state, to);
    const event = restorePbdWorkspace(JSON.parse(validatePbdDraftPayload(JSON.stringify(copy)))).days[to].events[0];
    expect(event.fragments![0].fill?.times?.date).toBe("2026-12-24");
    expect(event.text).toContain("з 19:00 год 24.12.2026 по 07:00 год 25.12.2026");
    expect(event.text).toContain("від 20.12.2026");
    expect(event.text.endsWith("08:30 год 25.12.2026\nКінець")).toBe(true);
  });

  it("keeps navigation independent, requires explicit replacement and rejects invalid dates", () => {
    const state = openPbdDate(createPbdWorkspace(to), from, "");
    state.days[to].values.problems = "Старий запис";
    state.days[from].values.problems = "Новий запис";
    expect(copyPbdToDate(state, from)).toBe(state);
    expect(() => copyPbdToDate(state, to)).toThrow("Підтвердьте");
    expect(copyPbdToDate(state, to, true).days[to].values.problems).toBe("Новий запис");
    expect(state.days[to].values.problems).toBe("Старий запис");
    expect(openPbdDate(state, "2027-01-01", "").days["2027-01-01"].values.problems).toBeUndefined();
    for (const invalid of ["", "1999-12-31", "2026-02-29", "2201-01-01"]) {
      expect(() => copyPbdToDate(state, invalid)).toThrow("дату ПБД");
      expect(() => copyPbdDayToDate(state.days[from], invalid)).toThrow("дату ПБД");
    }
  });
});
