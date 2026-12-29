import { describe, expect, it } from "vitest";
import { normalizeEditorData } from "./bcsEditorData";
import { crewFlightData, type FlightPlanByBlock } from "./flightPlan";
import { pbdReferenceCrew } from "./pbdReferences";
import { buildPbdStructured, createPbdStrip, emptyPbdStructured } from "./pbdStructured";
import { createPbdWorkspace } from "./pbdModel";
import { createJournalSheet } from "./journalSheet";
import { createBlock } from "./structure";

const date = "2026-01-01";

function directory() {
  // Matching display names make accidental selection by name observable.
  const data = normalizeEditorData(["a", "b"].map((id) => ({
    ...createBlock("crew"), id, name: "X00", uavName: "OLD-" + id,
  })), {});
  const records: FlightPlanByBlock = {
    a: crewFlightData({ boardNumber: "S-OLD-a", aircraft: [
      { id: "r1", name: "X11", serialNumbers: [" S11 ", " ", "S12"] },
      { id: "r2", name: "X21", serialNumbers: ["S21"] },
    ] }),
    b: crewFlightData({ boardNumber: "S-OLD-b", aircraft: [
      { id: "r3", name: "X31", serialNumbers: ["S31"] },
    ] }),
  };

  function select(id: string) {
    const crew = pbdReferenceCrew(data, records, id, date, "");
    if (!crew) throw new Error("Missing test record " + id);
    const report = emptyPbdStructured();
    report.modes.flight_operations = "structured";
    report.strips = [{ ...createPbdStrip(), crews: [crew] }];
    const lines = buildPbdStructured(report, date, {}).blocks.flight_operations;
    expect(lines?.length).toBeGreaterThan(0);
    return { report, rows: crew.uavs, text: lines!.map((line) => line.text).join("\n") };
  }
  return { records, select };
}

describe("ПБД — назва та серійний номер з довідника", () => {
  it("зберігає відповідність назв і номерів під час зміни запису", () => {
    const { select } = directory();
    const first = select("a");
    expect(first.rows).toMatchObject([
      { name: "X11", serialNumber: "S11; S12" },
      { name: "X21", serialNumber: "S21" },
    ]);
    expect(first.text).toContain("X11, серійний № S11; S12; X21, серійний № S21");
    expect(first.text).not.toMatch(/X31|S31|OLD-/);

    const next = select("b");
    expect(next.rows).toMatchObject([{ name: "X31", serialNumber: "S31" }]);
    expect(next.text).toContain("X31, серійний № S31");
    expect(next.text).not.toMatch(/X11|X21|S11|S12|S21|OLD-/);
    expect(select("a").text).toBe(first.text);
  });

  it("переносить уже виведений текст ПБД в аркуш ЖБД без повторів", () => {
    const { select } = directory();
    const day = createPbdWorkspace(date).days[date];
    const current = select("a");
    day.structured = current.report;
    const text = createJournalSheet(date, day).fields["6.2"];
    expect(text).toContain(current.text.replace("18:01 год 31.12.2025", "00:00 год 01.01.2026"));
    expect(text).not.toContain("31.12.2025");
    for (const value of ["X11", "S11", "S12", "X21", "S21"]) expect(text.split(value)).toHaveLength(2);
    expect(text).not.toMatch(/X31|S31|OLD-/);
  });

  it("після очищення списку не повертає старі значення", () => {
    const { records, select } = directory();
    records.a = crewFlightData({ boardNumber: "S-OLD-a", aircraft: [] });
    const cleared = select("a");
    expect(cleared.rows).toEqual([]);
    expect(cleared.text).not.toMatch(/OLD-|X31|S31|серійний №/);
  });

  it("залишає назву без підпису номера, якщо номери порожні", () => {
    const { records, select } = directory();
    records.a = crewFlightData({ boardNumber: "S-OLD-a", aircraft: [
      { id: "r1", name: "X11", serialNumbers: ["", "  "] },
    ] });
    const current = select("a");
    expect(current.rows).toMatchObject([{ name: "X11", serialNumber: "" }]);
    expect(current.text).toContain("X11");
    expect(current.text).not.toMatch(/серійний №|OLD-|S31/);
  });

  it("для старого запису без списку бере назву й бортовий номер цього запису", () => {
    const { records, select } = directory();
    records.a = crewFlightData({ boardNumber: "S-OLD-a" });
    const legacy = select("a");
    expect(legacy.rows).toMatchObject([{ name: "OLD-a", serialNumber: "S-OLD-a" }]);
    expect(legacy.text).toContain("OLD-a, серійний № S-OLD-a");
    expect(legacy.text).not.toMatch(/OLD-b|X31|S31/);
  });
});
