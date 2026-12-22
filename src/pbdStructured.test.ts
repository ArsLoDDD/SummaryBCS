import { describe, expect, it, vi } from "vitest";
import { normalizeEditorData } from "./bcsEditorData";
import { createBlock, emptyPerson, personKey } from "./structure";
import { PBD_PARAMETER_FIELDS, buildPbdDocument, createPbdEvent, createPbdWorkspace, openPbdDate, pbdDocumentText, pbdExportIssues, pbdParticipants, restorePbdWorkspace, validatePbdDraftPayload, type PbdParticipant } from "./pbdModel";
import {
  PBD_EVENT_TYPES, buildPbdStructured, createPbdComposition, createPbdCrew, createPbdDuty,
  createPbdMember, createPbdPeriod, createPbdStartingPosition, createPbdStrip, createPbdTypedEvent,
  createPbdUav, emptyPbdStructured, pbdPeriodBounds, pbdStructuredIssues, pbdTypedEventText,
  snapshotPbdCrew, type PbdCrew, type PbdStructured,
  derivePbdCatalogueComposition, derivePbdCataloguePositions, latestPbdCatalogueCrews, pbdCrewRole,
} from "./pbdStructured";

const date = "2026-12-08";
const person: PbdParticipant = { id: "person-1", fullName: "ПРИКЛАД Іван Іванович", rank: "солдат", position: "Оператор", callsign: "ТЕСТ", unitName: "Прикомандировані" };
function fixture() {
  const structured = emptyPbdStructured();
  const crew: PbdCrew = { ...createPbdCrew("1 РУБпАК"), crewName: "ПРИКЛАД", positionName: "ТЕСТ", mgrs: "36U TEST", locality: "Тестове", task: "повітряної розвідки", taskArea: "Тестове", members: [createPbdMember(person, date)], uavs: [{ ...createPbdUav(), name: "Тест-БпЛА", serialNumber: "TEST-1; TEST-2" }], flightState: "recorded", flights: [{ id: "flight-1", date, time: "10:00" }] };
  structured.strips = [{ ...createPbdStrip(), name: "ТЕСТ-СМУГА", crews: [crew], positions: [{ ...createPbdStartingPosition(), uavName: "Тест-БпЛА", positionName: "ТЕСТ", mgrs: "36U TEST", locality: "Тестове" }] }];
  structured.modes = { positions: "structured", flight_operations: "structured" };
  return { structured, crew };
}
function readyDay(structured?: PbdStructured) {
  const day = createPbdWorkspace(date, "1 РУБпАК").days[date];
  for (const field of PBD_PARAMETER_FIELDS.filter((field) => field.required)) day.values[field.key] ||= "ТЕСТ";
  day.structured = structured;
  return day;
}
describe("manual PBD structured constructors", () => {
  it("renders both BRO formulations with explicit unit identities instead of the sector label", () => {
    const { structured, crew } = fixture(); structured.catalogVersion = 1;
    structured.modes.force_composition = "structured";
    Object.assign(crew, { uavKind: "Літаковий розвідувальний", inBro: true, broScope: "bro", broUnit: "2 БТГр 999 обр ТрО", interactionUnit: "999 обр ТрО" });
    const values = { unit_short_name: "2 РУБАК", military_unit_short_name: "2 б БпАК 555 оп БпС" };
    let text = buildPbdStructured(structured, date, values).blocks.force_composition?.[0].text;
    expect(text).toBe("Один екіпаж розвідувальних БпЛА літакового типу (2 РУБАК 2 б БпАК 555 оп БпС) забезпечує виконання бойових (спеціальних) завдань в межах БРО 2 БТГр 999 обр ТрО в оперативній взаємодії з підрозділами 999 обр ТрО;");
    Object.assign(crew, { broScope: "broStrip", broUnit: "3б 777 обр Тро", responsibilityUnit: "770 Обр ТрО", interactionUnit: "770 обр ТрО" });
    text = buildPbdStructured(structured, date, values).blocks.force_composition?.[0].text;
    expect(text).toBe("Один екіпаж розвідувальних БпЛА літакового типу (2 РУБАК 2 б БпАК 555 оп БпС) забезпечує виконання бойових (спеціальних) завдань в межах смуги БРО 3б 777 обр Тро в смузі відповідальності 770 Обр ТрО в оперативній взаємодії з підрозділами 770 обр ТрО;");
    expect(text).not.toContain("ТЕСТ-СМУГА");
    expect(pbdStructuredIssues(structured, date)).toEqual([]);
    crew.responsibilityUnit = "";
    crew.broUnit = "1б 999 обр ТрО"; crew.interactionUnit = "999 обр ТрО";
    expect(buildPbdStructured(structured, date, values).blocks.force_composition?.[0].text).toContain("в межах смуги БРО 1б 999 обр ТрО в оперативній взаємодії з підрозділами 999 обр ТрО;");
    expect(pbdStructuredIssues(structured, date)).toEqual([]);
    crew.broScope = "bro";
    expect(pbdStructuredIssues(structured, date)).toEqual([]);
  });

  it("inflects crew counts and verbs correctly in section 2.2", () => {
    const structured = emptyPbdStructured(); structured.modes.force_composition = "structured";
    const composition = { ...createPbdComposition(), count: "1", uavKind: "екіпажі розвідувальних БпЛА літакового типу", battleOrder: "БРО", workStrip: "СМУГА" };
    structured.composition.push(composition);
    for (const [count, phrase, verb] of [["1", "Один екіпаж", "забезпечує"], ["2", "Два екіпажі", "забезпечують"], ["5", "П’ять екіпажів", "забезпечують"], ["11", "11 екіпажів", "забезпечують"], ["21", "21 екіпаж", "забезпечує"], ["24", "24 екіпажі", "забезпечують"]]) {
      composition.count = count;
      const text = buildPbdStructured(structured, date, {}).blocks.force_composition?.[0].text;
      expect(text).toContain(phrase + " розвідувальних БпЛА літакового типу");
      expect(text).toContain(") " + verb + " виконання");
    }
  });

  it("derives separate section 3.3 BRO headers without treating sector names as responsibility units", () => {
    const { structured, crew } = fixture(); structured.catalogVersion = 1;
    Object.assign(crew, { inBro: true, broScope: "broStrip", broUnit: "3б 999 обр Тро", responsibilityUnit: "777 обр ТрО" });
    const second = { ...structuredClone(crew), id: "other-context", crewName: "ІНШИЙ", broUnit: "1б 999 обр ТрО", responsibilityUnit: "" };
    const legacy = { ...structuredClone(crew), id: "legacy-context", crewName: "ПОПЕРЕДНІЙ", broScope: undefined, responsibilityUnit: undefined };
    structured.strips[0].crews.push(second, legacy);
    const rows = buildPbdStructured(structured, date, {}).blocks.flight_operations!;
    expect(rows.filter((row) => row.bold).map((row) => row.text)).toEqual(["У межах БРО 3б 999 обр Тро смуги оборони 777 обр ТрО:", "У межах БРО 1б 999 обр ТрО смуги оборони 999 обр ТрО:", "У межах смуги оборони ТЕСТ-СМУГА:"]);
    expect(rows.filter((row) => row.text.startsWith("Зі стартової позиції"))).toHaveLength(3);
  });

  it("uses the full strip caption in one bold row and respects another responsibility brigade", () => {
    const { structured, crew } = fixture();
    structured.strips[0].name = "000 обр ТрО";
    Object.assign(crew, { inBro: true, broScope: "bro", broUnit: "БРО 1 б" });
    const other = { ...crew, id: "crew-other", broUnit: "33б 002 обр ТрО", responsibilityUnit: "003 омбр" };
    structured.strips[0].crews.push(other);
    const rows = buildPbdStructured(structured, date, {}).blocks.flight_operations!;
    expect(rows.filter((row) => row.bold)).toEqual([
      { kind: "paragraph", text: "У межах смуги оборони 000 обр ТрО (БРО 1 б):", bold: true },
      { kind: "paragraph", text: "У межах БРО 33б 002 обр ТрО смуги оборони 003 омбр:", bold: true },
    ]);
    expect(rows.filter((row) => row.text.startsWith("Зі стартової позиції"))).toHaveLength(2);
  });

  it("preserves participant payment categories in crew, duty and work-event snapshots", () => {
    const { structured, crew } = fixture(); crew.members[0].person.category = "attached";
    const duty = createPbdDuty("guard", date, {}); duty.person = { ...person, category: "operational" }; structured.duties.push(duty);
    const event = createPbdTypedEvent("arrangement", date, {}); event.members = [createPbdMember({ ...person, category: "temporary" }, date)]; structured.events.push(event);
    const state = createPbdWorkspace(date); state.days[date].structured = structured;
    expect(restorePbdWorkspace(JSON.parse(JSON.stringify(state)))).toEqual(state);
    for (const location of ["crew", "duty", "event"]) {
      const broken = structuredClone(state); const value = broken.days[date].structured!;
      const participant = location === "crew" ? value.strips[0].crews[0].members[0].person : location === "duty" ? value.duties[0].person! : value.events[0].members[0].person;
      Object.assign(participant, { category: "unsupported" });
      expect(() => restorePbdWorkspace(broken)).toThrow("не перезаписано");
    }
  });

  it("never merges catalogue crews whose BRO or cooperating units differ", () => {
    const { structured, crew } = fixture(); structured.catalogVersion = 1;
    Object.assign(crew, { sourceCrewId: "first", uavKind: "Літаковий розвідувальний", inBro: true, broScope: "bro", broUnit: "БРО А", interactionUnit: "ПІДРОЗДІЛ А" });
    structured.strips[0].crews.push({ ...structuredClone(crew), id: "second", sourceCrewId: "second", interactionUnit: "ПІДРОЗДІЛ Б" });
    expect(derivePbdCatalogueComposition(structured)).toMatchObject([{ count: "1", interactionUnit: "ПІДРОЗДІЛ А" }, { count: "1", interactionUnit: "ПІДРОЗДІЛ Б" }]);
    structured.strips[0].crews[1].interactionUnit = crew.interactionUnit;
    expect(derivePbdCatalogueComposition(structured)).toMatchObject([{ count: "2" }]);
    structured.strips[0].crews[1].broUnit = "БРО Б";
    expect(derivePbdCatalogueComposition(structured)).toHaveLength(2);
  });

  it("supports report-only property guarding without requiring or inventing flights or a flight area", () => {
    const { structured, crew } = fixture();
    crew.dutyTask = "propertyGuard"; crew.taskArea = ""; crew.task = ""; crew.flightState = "unconfirmed";
    const before = structuredClone(structured);
    const built = buildPbdStructured(structured, date, {});
    const text = built.blocks.flight_operations?.map((line) => line.text).join(" ");
    expect(text).toContain("виконується бойове чергування та здійснювалась охорона майна у складі:");
    expect(text).not.toContain("район завдання не вказано");
    expect(text).not.toContain("відомості про вильоти не внесено");
    expect(built.flightCount).toBeUndefined();
    expect(pbdStructuredIssues(structured, date)).toEqual([]);
    expect(structured).toEqual(before);
    crew.flightState = "none";
    expect(buildPbdStructured(structured, date, {}).flightCount).toBe("не здійснювалися.");
    crew.flightState = "recorded";
    expect(buildPbdStructured(structured, date, {}).flightCount).toBe("здійснювалися 1 раз.");
    expect(buildPbdStructured(structured, date, {}).blocks.flight_operations?.map((line) => line.text).join(" ")).toContain("здійснено вильоти у кількості 1");
    crew.dutyTask = "recon"; crew.taskArea = "Умовний район";
    expect(buildPbdStructured(structured, date, {}).blocks.flight_operations?.map((line) => line.text).join(" ")).toContain("виконується бойове чергування з повітряної розвідки в районі Умовний район у складі:");
    expect(pbdStructuredIssues(structured, date)).toEqual([]);
  });

  it("round-trips BRO context and duty types, strictly rejecting malformed metadata while preserving legacy snapshots", () => {
    const { structured, crew } = fixture();
    Object.assign(crew, { inBro: true, broScope: "broStrip", broUnit: "БРО А", responsibilityUnit: "СМУГА Б", interactionUnit: "ПІДРОЗДІЛ В", dutyTask: "propertyGuard" });
    const event = createPbdTypedEvent("arrangement", date, {}); event.inBro = true;
    structured.events.push(event);
    structured.composition.push({ ...createPbdComposition(), count: "1", uavKind: "Розвідувальний", battleOrder: "", workStrip: "", inBro: true, broScope: "bro", broUnit: "БРО А", interactionUnit: "ПІДРОЗДІЛ В" });
    const state = createPbdWorkspace(date); state.days[date].structured = structured;
    expect(restorePbdWorkspace(JSON.parse(JSON.stringify(state)))).toEqual(state);
    for (const [field, invalid] of [["broScope", "unknown"], ["broUnit", 7], ["responsibilityUnit", false], ["interactionUnit", []], ["dutyTask", "unknown"], ["inBro", "true"]] as const) {
      const broken = structuredClone(state);
      Object.assign(broken.days[date].structured!.strips[0].crews[0], { [field]: invalid });
      expect(() => restorePbdWorkspace(broken)).toThrow("не перезаписано");
    }
    const broken = structuredClone(state); broken.days[date].structured!.events[0].inBro = "true" as unknown as boolean;
    expect(() => restorePbdWorkspace(broken)).toThrow("не перезаписано");
    const legacy = createPbdWorkspace(date); legacy.days[date].structured = fixture().structured;
    expect(restorePbdWorkspace(JSON.parse(JSON.stringify(legacy)))).toEqual(legacy);
    expect(restorePbdWorkspace(legacy).days[date].structured!.strips[0].crews[0]).not.toHaveProperty("dutyTask");
  });
  it("keeps a new report empty and never confirms flights, duties or losses by opening constructors", () => {
    const structured = emptyPbdStructured();
    expect(buildPbdStructured(structured, date, {})).toEqual({ blocks: {}, events: [] });
    structured.modes = { positions: "structured", command_duties: "structured" };
    structured.strips.push(createPbdStrip());
    const result = buildPbdStructured(structured, date, {});
    expect(result.blocks.positions).toEqual([{ text: "не заповнено", kind: "paragraph" }]);
    expect(result.blocks.command_duties?.map((line) => line.text).join(" ")).not.toContain("не здійснювалися");
    expect(result.events).toEqual([]);
  });
  it("copies a crew explicitly, without modifying Data or tracking subsequent roster edits", () => {
    const block = { ...createBlock("crew"), name: "ТЕСТ-ЕКІПАЖ", positionName: "ПОЗИЦІЯ-ТЕСТ", uavName: "БпЛА-ТЕСТ", workSector: "СМУГА-ТЕСТ" };
    const temporary = createBlock("temporary");
    const data = normalizeEditorData([block, temporary], {
      [personKey(block.id, 0)]: { ...emptyPerson(block.id), fullName: "ПРИКЛАД Іван", rank: "солдат", callsign: "ТЕСТ" },
      [personKey(temporary.id, 0)]: { ...emptyPerson(temporary.id), fullName: "ТЕСТОВИЙ Петро", rank: "сержант", callsign: "ТЕСТ-2" },
    });
    const before = structuredClone(data);
    const snapshot = snapshotPbdCrew(data, block.id, date, "1 РУБпАК");
    expect(data).toEqual(before);
    expect(snapshot).toMatchObject({ crewName: "ТЕСТ-ЕКІПАЖ", positionName: "ПОЗИЦІЯ-ТЕСТ", unitName: "1 РУБпАК", mgrs: "", locality: "", flightState: "unconfirmed", flights: [] });
    expect(snapshot?.members).toHaveLength(1);
    expect(snapshot?.uavs[0].name).toBe("БпЛА-ТЕСТ");
    const external = pbdParticipants(data).find((item) => item.callsign === "ТЕСТ-2");
    snapshot?.members.push(createPbdMember(external!, date));
    data.blocks[0].name = "ІНША НАЗВА";
    data.peopleBySlot[personKey(block.id, 0)].fullName = "ІНША ЛЮДИНА";
    expect(snapshot?.crewName).toBe("ТЕСТ-ЕКІПАЖ");
    expect(snapshot?.members[0].person.fullName).toBe("ПРИКЛАД Іван");
    expect(snapshot?.members[1].person.fullName).toBe("ТЕСТОВИЙ Петро");
    expect(snapshotPbdCrew(data, temporary.id, date, "РОТА")).toBeNull();
  });
  it("formats composition, positions by strips and crew task paragraphs using original report wording", () => {
    const { structured } = fixture();
    structured.composition = [{ ...createPbdComposition(), count: "1", uavKind: "екіпажі БпЛА літакового типу", battleOrder: "БРО-ТЕСТ", workStrip: "СМУГА-ТЕСТ" }];
    structured.modes.force_composition = "structured";
    const built = buildPbdStructured(structured, date, { unit_short_name: "1 РУБпАК", military_unit_short_name: "ТЕСТ-БАТ" });
    expect(built.blocks.force_composition?.[0].text).toContain("Один екіпаж БпЛА літакового типу (1 РУБпАК ТЕСТ-БАТ)");
    expect(built.blocks.positions?.[0].text).toContain("в смузі оборони ТЕСТ-СМУГА");
    expect(built.blocks.positions?.[1].text).toContain("стартову позицію БпАК «Тест-БпЛА» – «ТЕСТ» (36U TEST)");
    const text = built.blocks.flight_operations?.map((line) => line.text).join("\n");
    expect(text).toContain("У межах смуги оборони ТЕСТ-СМУГА:");
    expect(text).toContain("серійний № TEST-1; TEST-2");
    expect(text).toContain("солдат ПРИКЛАД Іван Іванович – з 18:01 год 07.12.2026 по 18:00 год 08.12.2026");
    expect(text).toContain("здійснено вильоти у кількості 1: 08.12.2026 о 10:00 год");
    expect(pbdStructuredIssues(structured, date)).toEqual([]);
  });
  it("does not claim zero flights until the user explicitly selects that option", () => {
    const { structured, crew } = fixture();
    crew.flightState = "unconfirmed";
    let text = buildPbdStructured(structured, date, {}).blocks.flight_operations?.map((line) => line.text).join(" ");
    expect(text).toContain("відомості про вильоти не внесено");
    expect(text).not.toContain("вильоти не здійснювалися");
    expect(pbdStructuredIssues(structured, date).join(" ")).toContain("чи були вильоти");
    crew.flightState = "none";
    text = buildPbdStructured(structured, date, {}).blocks.flight_operations?.map((line) => line.text).join(" ");
    expect(text).toContain("вильоти не здійснювалися");
    expect(text).not.toContain("10:00");
    expect(crew.flights).toHaveLength(1); // hidden input is preserved, not silently removed
  });
  it("counts only manually confirmed PBD flights and preserves an explicit count-sentence override", () => {
    const { structured, crew } = fixture();
    const day = readyDay(structured);
    expect(buildPbdDocument(day).values.flight_count).toBe("здійснювалися 1 раз.");
    day.values.flight_count = "ВЛАСНА ФРАЗА ПРО ВИЛЬОТИ";
    expect(buildPbdDocument(day).values.flight_count).toBe("ВЛАСНА ФРАЗА ПРО ВИЛЬОТИ");
    day.values.flight_count = ""; crew.flightState = "unconfirmed";
    expect(buildPbdDocument(day).values.flight_count).toBe("не заповнено");
    crew.flightState = "none";
    expect(buildPbdDocument(day).values.flight_count).toBe("не здійснювалися.");
    structured.modes.flight_operations = "manual";
    expect(buildPbdDocument(day).values.flight_count).toBe("не заповнено");
  });
  it("preserves old manual text, events and all dates when switching individual blocks", () => {
    const state = createPbdWorkspace(date, "1 РУБпАК");
    state.days[date].values.flight_operations = "ЗБЕРЕЖЕНИЙ ТЕКСТ <тест>";
    state.days[date].events = [{ ...createPbdEvent(date), time: "09:00", text: "Стара ручна подія" }];
    expect(restorePbdWorkspace(JSON.parse(JSON.stringify(state)))).toEqual(state);
    const { structured } = fixture();
    state.days[date].structured = structured;
    expect(buildPbdDocument(state.days[date]).values.flight_operations).toContain("Зі стартової позиції");
    structured.modes.flight_operations = "manual";
    expect(buildPbdDocument(state.days[date]).values.flight_operations).toBe("ЗБЕРЕЖЕНИЙ ТЕКСТ <тест>");
    expect(state.days[date].values.flight_operations).toBe("ЗБЕРЕЖЕНИЙ ТЕКСТ <тест>");
    const next = openPbdDate(state, "2026-12-09", "2 РУБпАК");
    expect(next.days["2026-12-09"].structured).toBeUndefined();
    const reopened = openPbdDate(restorePbdWorkspace(JSON.parse(JSON.stringify(next))), date, "ІНША НАЗВА");
    expect(reopened.days[date]).toEqual(state.days[date]);
    expect(validatePbdDraftPayload(JSON.stringify(reopened))).toBe(JSON.stringify(reopened));
  });
  it("keeps per-person KSP periods and only emits an event when the user adds one", () => {
    const values = { ksp_name: "ТЕСТ-КСП", ksp_mgrs: "36U TEST", ksp_locality: "Тестове", unit_short_name: "РОТА" };
    const before = structuredClone(values);
    const structured = emptyPbdStructured();
    const duty = createPbdDuty("command", date, values);
    duty.person = { ...person };
    duty.periods = [{ ...createPbdPeriod(date), endDate: "2026-12-07", endTime: "23:59" }, { ...createPbdPeriod(date), startDate: date, startTime: "08:00" }];
    structured.duties.push(duty); structured.modes.command_duties = "structured";
    const result = buildPbdStructured(structured, date, values);
    expect(result.events).toEqual([]);
    expect(result.blocks.command_duties?.[0].text).toContain("в періоди з 18:01 год 07.12.2026 по 23:59 год 07.12.2026; з 08:00 год 08.12.2026 по 18:00 год 08.12.2026");
    expect(values).toEqual(before);
    expect(pbdStructuredIssues(structured, date)).toEqual([]);
  });
  it("supports all six manual event types, recon phases, guarding role and text override", () => {
    for (const type of PBD_EVENT_TYPES) {
      const event = createPbdTypedEvent(type.value, date, { ksp_name: "КСП-ТЕСТ", ksp_mgrs: "36U TEST", ksp_locality: "Тестове", unit_short_name: "1 РУБпАК" });
      Object.assign(event, { time: "10:00", positionName: "ПОЗИЦІЯ-ТЕСТ", mgrs: "36U TEST", locality: "Тестове", crewName: "ЕКІПАЖ-ТЕСТ", members: [createPbdMember(person, date)] });
      expect(pbdTypedEventText(event, {})).toContain(person.fullName);
      if (type.value === "arrival") expect(pbdTypedEventText(event, {})).toContain("приступив до бойового чергування");
      if (type.value === "departure") expect(pbdTypedEventText(event, {})).toContain("та вибув в розташування 1 РУБпАК");
      if (type.value.startsWith("ksp")) expect(pbdTypedEventText(event, {})).toContain("КСП «ПОЗИЦІЯ-ТЕСТ»");
      if (type.value === "recon" || type.value === "arrangement") {
        for (const [phase, verb] of [["start", "приступили"], ["continue", "продовжують"], ["finish", "завершили"]] as const) {
          event.phase = phase; expect(pbdTypedEventText(event, {})).toContain(verb);
        }
        event.members[0].role = "guard";
        expect(pbdTypedEventText(event, {})).toContain("охорону та оборону, прикриття військовослужбовців");
      }
      event.overrideText = "ВЛАСНИЙ ТЕКСТ <script> & {{recipient}}";
      expect(pbdTypedEventText(event, {})).toBe(event.overrideText);
    }
  });
  it("supports reconnaissance of an area without falsely inventing a starting position", () => {
    const structured = emptyPbdStructured();
    const event = createPbdTypedEvent("recon", date, {});
    Object.assign(event, { time: "10:00", locationKind: "area", workStrip: "СМУГА-ТЕСТ", locality: "Тестове", members: [createPbdMember(person, date)] });
    structured.events.push(event);
    const text = pbdTypedEventText(event, {});
    expect(text).toContain("у смузі «СМУГА-ТЕСТ» в районі Тестове");
    expect(text).not.toContain("позиції старту");
    expect(pbdStructuredIssues(structured, date)).toEqual([]);
  });
  it("combines selected typed and old freeform events chronologically in preview and Word payload", () => {
    const { structured } = fixture();
    const typed = createPbdTypedEvent("arrival", date, {});
    Object.assign(typed, { date: "2026-12-07", time: "18:01", overrideText: "ПЕРША ТИПОВА ПОДІЯ" });
    structured.events = [typed, { ...createPbdTypedEvent("recon", date, {}), included: false, overrideText: "НЕ ВКЛЮЧАТИ" }];
    const day = readyDay(structured);
    day.events = [{ ...createPbdEvent(date), time: "18:00", text: "ОСТАННЯ РУЧНА ПОДІЯ" }];
    const built = buildPbdDocument(day);
    expect(built.values.period_events.indexOf("ПЕРША ТИПОВА")).toBeLessThan(built.values.period_events.indexOf("ОСТАННЯ РУЧНА"));
    expect(built.values.period_events).not.toContain("НЕ ВКЛЮЧАТИ");
    expect(built.blocks.period_events.some((line) => line.text.includes("ПЕРША ТИПОВА"))).toBe(true);
    expect(pbdDocumentText(day)).toContain("Зі стартової позиції");
    expect(pbdDocumentText(day)).toContain("ПЕРША ТИПОВА ПОДІЯ");
    expect(pbdExportIssues(day)).toEqual([]);
  });
  it("warns on crew/KSP and crew/crew overlap without silently dropping or shifting people", () => {
    const { structured, crew } = fixture();
    const duty = createPbdDuty("guard", date, {}); duty.person = { ...person };
    structured.duties.push(duty); structured.modes.guard_duties = "structured";
    const before = structuredClone(structured);
    expect(pbdStructuredIssues(structured, date).join(" ")).toContain("Конфлікт періодів");
    expect(pbdStructuredIssues(structured, date).join(" ")).toContain(person.fullName);
    expect(structured).toEqual(before);
    expect(buildPbdStructured(structured, date, {}).blocks.guard_duties?.[0].text).toContain(person.fullName);
    duty.periods[0] = { ...duty.periods[0], endDate: date, endTime: "07:59" };
    crew.members[0].periods[0] = { ...crew.members[0].periods[0], startDate: date, startTime: "08:00" };
    expect(pbdStructuredIssues(structured, date)).toEqual([]);
    structured.strips[0].crews.push({ ...structuredClone(crew), id: "other-crew", crewName: "ІНШИЙ" });
    expect(pbdStructuredIssues(structured, date).join(" ")).toContain("Конфлікт періодів");
    structured.modes.flight_operations = "manual";
    expect(pbdStructuredIssues(structured, date)).toEqual([]);
  });
  it("validates incomplete, backwards and out-of-window periods and exact reporting boundaries", () => {
    const { structured, crew } = fixture();
    const period = crew.members[0].periods[0];
    period.startTime = "18:00";
    expect(pbdStructuredIssues(structured, date).join(" ")).toContain("18:01–18:00");
    period.startTime = "18:01"; period.endTime = "18:01";
    expect(pbdStructuredIssues(structured, date).join(" ")).toContain("18:01–18:00");
    period.endDate = "2026-12-06";
    expect(pbdStructuredIssues(structured, date).join(" ")).toContain("дати та час");
    period.endDate = date; period.endTime = "18:00";
    expect(pbdStructuredIssues(structured, date)).toEqual([]);
    crew.flights[0].time = "18:01";
    expect(pbdStructuredIssues(structured, date).join(" ")).toContain("дата й час вильоту");
  });
  it("validates every stored shape and keeps partial typed input until corrected", () => {
    const { structured } = fixture();
    const state = createPbdWorkspace(date); state.days[date].structured = structured;
    structured.strips[0].crews[0].members[0].periods[0].startTime = "2";
    expect(restorePbdWorkspace(JSON.parse(JSON.stringify(state)))).toEqual(state);
    const invalids: ((structured: PbdStructured) => void)[] = [
      (value) => { value.version = 2 as 1; },
      (value) => { value.modes.flight_operations = "unknown" as "manual"; },
      (value) => { value.strips.push({ ...value.strips[0] }); },
      (value) => { value.strips[0].crews[0].members[0].person.fullName = String.fromCharCode(0); },
      (value) => { value.strips[0].crews[0].flightState = "unknown" as "none"; },
    ];
    for (const change of invalids) {
      const broken = structuredClone(state); change(broken.days[date].structured!);
      expect(() => restorePbdWorkspace(broken)).toThrow("не перезаписано");
    }
  });
  it("derives section 2 from the same catalogue-selected crews and positions as section 3", () => {
    const { structured, crew } = fixture(); structured.catalogVersion = 1;
    structured.modes.force_composition = "structured";
    Object.assign(crew, { sourceCrewId: "canonical-crew-1", sourcePositionId: "canonical-position-1", uavKind: "Літаковий розвідувальний", battleOrder: "БРО 1", inBro: true });
    structured.strips[0].positions[0].sourcePositionId = "canonical-position-1";
    const second = { ...structuredClone(crew), id: "second", sourceCrewId: "canonical-crew-2", crewName: "Другий", uavs: [{ ...createPbdUav(), name: "Другий-БпАК" }] };
    const rotation = { ...structuredClone(crew), id: "same-crew-later", flights: [] };
    structured.strips[0].crews.push(second, rotation);
    structured.composition = [{ ...createPbdComposition(), count: "999", uavKind: "Застарілий ручний рядок", battleOrder: "Інше", workStrip: "Інша" }];
    const before = structuredClone(structured);
    expect(derivePbdCatalogueComposition(structured)).toMatchObject([{ count: "2", uavKind: "екіпажі розвідувальних БпЛА літакового типу", battleOrder: "БРО 1", workStrip: "ТЕСТ-СМУГА" }]);
    const positions = derivePbdCataloguePositions(structured.strips[0]);
    expect(positions).toHaveLength(1);
    expect(positions[0].uavName).toBe("Тест-БпЛА, Другий-БпАК");
    const built = buildPbdStructured(structured, date, {});
    expect(built.blocks.force_composition?.map((line) => line.text).join(" ")).toContain("Два екіпажі розвідувальних БпЛА літакового типу");
    expect(built.blocks.force_composition?.map((line) => line.text).join(" ")).not.toContain("999");
    expect(built.blocks.positions).toHaveLength(2);
    expect(built.blocks.flight_operations?.map((line) => line.text).join(" ")).toContain("«Другий»");
    expect(structured).toEqual(before);
  });
  it("retains explicit UAV roles instead of claiming all FPV and copters are aircraft", () => {
    expect(pbdCrewRole("ФПВ")).toBe("екіпажі БпЛА типу «ФПВ»");
    expect(pbdCrewRole("Коптер")).not.toContain("літакового");
    expect(pbdCrewRole("Літаковий ударний")).toBe("екіпажі ударних БпЛА літакового типу");
  });
  it("uses the latest confirmed crew context once in section 2 while retaining both stages in section 3", () => {
    const { structured, crew } = fixture(); structured.catalogVersion = 1; structured.modes.force_composition = "structured";
    Object.assign(crew, { sourceCrewId: "canonical-crew", sourcePositionId: "position-old", uavKind: "ФПВ", battleOrder: "БРО 1", positionName: "СТАРА ПОЗИЦІЯ", flightState: "none" });
    crew.members[0].periods[0].endTime = "12:00";
    const excluded = createPbdMember({ ...person, id: "excluded", fullName: "НЕ ПОДАВАТИ" }, date); excluded.included = false; crew.members.push(excluded);
    const late = { ...structuredClone(crew), id: "late", sourcePositionId: "position-new", battleOrder: "БРО 2", positionName: "НОВА ПОЗИЦІЯ", members: [createPbdMember(person, date)] };
    late.members[0].periods[0] = { ...late.members[0].periods[0], startDate: date, startTime: "12:01" };
    structured.strips[0].positions = []; structured.strips[0].name = "ПЕРША СМУГА";
    const laterStrip = { ...createPbdStrip(), name: "ДРУГА СМУГА", crews: [late] }; structured.strips.push(laterStrip);
    expect(latestPbdCatalogueCrews(structured).map(({ crew }) => crew.id)).toEqual(["late"]);
    expect(derivePbdCatalogueComposition(structured)).toMatchObject([{ count: "1", workStrip: "ДРУГА СМУГА", battleOrder: "БРО 2" }]);
    expect(derivePbdCataloguePositions(structured.strips[0], structured)).toEqual([]);
    expect(derivePbdCataloguePositions(laterStrip, structured)).toMatchObject([{ positionName: "НОВА ПОЗИЦІЯ" }]);
    const built = buildPbdStructured(structured, date, {});
    expect(built.blocks.positions?.map((row) => row.text).join(" ")).not.toContain("СТАРА ПОЗИЦІЯ");
    expect(built.blocks.flight_operations?.map((row) => row.text).join(" ")).toContain("СТАРА ПОЗИЦІЯ");
    expect(built.blocks.flight_operations?.map((row) => row.text).join(" ")).toContain("НОВА ПОЗИЦІЯ");
    expect(pbdStructuredIssues(structured, date)).toEqual([]);
    structured.strips.reverse();
    expect(latestPbdCatalogueCrews(structured).map(({ crew }) => crew.id)).toEqual(["late"]);
    expect(derivePbdCatalogueComposition(structured)).toMatchObject([{ count: "1", workStrip: "ДРУГА СМУГА", battleOrder: "БРО 2" }]);
    expect(pbdStructuredIssues(structured, date)).toEqual([]);
  });
  it("requires an unambiguous presence chronology for the same crew's different positions", () => {
    const { structured, crew } = fixture(); structured.catalogVersion = 1;
    Object.assign(crew, { sourceCrewId: "canonical-crew", sourcePositionId: "first", uavKind: "ФПВ", battleOrder: "БРО 1" });
    const other = { ...structuredClone(crew), id: "other", sourcePositionId: "other-position", positionName: "ІНША ПОЗИЦІЯ" };
    structured.strips.push({ ...createPbdStrip(), name: "ІНША СМУГА", crews: [other] });
    const chosen = latestPbdCatalogueCrews(structured)[0].crew.id;
    expect(pbdStructuredIssues(structured, date).join(" ")).toContain("неможливо однозначно визначити останню позицію");
    expect(pbdStructuredIssues(structured, date).join(" ")).toContain("одночасно перебувати у двох контекстах");
    structured.strips.reverse(); expect(latestPbdCatalogueCrews(structured)[0].crew.id).toBe(chosen);
    crew.members[0].periods = []; other.members[0].periods = [];
    expect(pbdStructuredIssues(structured, date).join(" ")).toContain("порядок смуг не є часом події");
  });
  it("does not resurrect old freehand facts after the last catalogue crew is removed", () => {
    const { structured } = fixture(); structured.catalogVersion = 1;
    structured.modes.force_composition = "structured";
    const day = readyDay(structured);
    day.values.force_composition = "СТАРИЙ СКЛАД"; day.values.positions = "СТАРА ПОЗИЦІЯ"; day.values.flight_operations = "СТАРІ ПОЛЬОТИ";
    structured.strips = [];
    const built = buildPbdDocument(day);
    expect(built.values.force_composition).toBe("Екіпажі для донесення не вибрано.");
    expect(built.values.positions).toBe("Позиції для донесення не вибрано.");
    expect(built.values.flight_operations).toBe("Екіпажі для донесення не вибрано.");
    expect(day.values.force_composition).toBe("СТАРИЙ СКЛАД");
  });
  it("excludes a report participant without deleting their source snapshot or counting conflicting presence", () => {
    const { structured, crew } = fixture();
    const excluded = crew.members[0]; excluded.included = false;
    crew.members.push(createPbdMember({ ...person, id: "other-person", fullName: "ІНША Людина" }, date));
    const duty = createPbdDuty("guard", date, {}); duty.person = { ...person };
    structured.duties = [duty]; structured.modes.guard_duties = "structured";
    const result = buildPbdStructured(structured, date, {});
    expect(result.blocks.flight_operations?.map((line) => line.text).join(" ")).not.toContain(person.fullName);
    expect(result.blocks.flight_operations?.map((line) => line.text).join(" ")).toContain("ІНША Людина");
    expect(pbdStructuredIssues(structured, date)).toEqual([]);
    expect(crew.members).toHaveLength(2);
    expect(crew.members[0]).toBe(excluded);
    const day = readyDay(structured); const state = createPbdWorkspace(date); state.days[date] = day;
    expect(restorePbdWorkspace(JSON.parse(JSON.stringify(state)))).toEqual(state);
    crew.members[0].included = "false" as unknown as boolean;
    expect(() => restorePbdWorkspace(state)).toThrow("не перезаписано");
  });
  it("renders a per-duty KSP context when it differs from the document's primary KSP", () => {
    const structured = emptyPbdStructured(); structured.catalogVersion = 1;
    structured.modes.command_duties = "structured";
    const duty = createPbdDuty("command", date, { ksp_name: "Другий КСП", ksp_mgrs: "36U TEST2", ksp_locality: "Інший населений пункт" });
    duty.person = { ...person }; duty.sourcePositionId = "ksp-2"; duty.inBro = true;
    structured.duties.push(duty);
    const result = buildPbdStructured(structured, date, { ksp_name: "Основний КСП", ksp_mgrs: "36U TEST1", ksp_locality: "Інше" });
    expect(result.blocks.command_duties?.[0].text).toContain("на КСП «Другий КСП» (36U TEST2) в районі Інший населений пункт");
  });
  it("has pure deterministic preview/validation helpers, including month/year boundaries", () => {
    expect(pbdPeriodBounds("2027-01-01")).toEqual({ startDate: "2026-12-31", startTime: "18:01", endDate: "2027-01-01", endTime: "18:00" });
    const { structured } = fixture(); const before = structuredClone(structured);
    const random = vi.spyOn(crypto, "randomUUID").mockImplementation(() => { throw new Error("preview may not generate IDs"); });
    try {
      expect(buildPbdStructured(structured, date, {})).toEqual(buildPbdStructured(structured, date, {}));
      expect(pbdStructuredIssues(structured, date)).toEqual([]);
    } finally { random.mockRestore(); }
    expect(structured).toEqual(before);
  });
});
