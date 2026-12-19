import { describe, expect, it } from "vitest";
import { missingSummaryFields } from "./PbdSummary";
import { newPbdSummary, SUMMARY_FIELDS, summaryDocument } from "./pbdSummaryModel";

function filledReport() {
  const state = newPbdSummary();
  Object.assign(state.header, {
    recipient: "Одержувачу", number: "№ 10/2", battalion: "Відділу", shortName: "Відділ", regiment: "Управління",
    locality: "Офіс", commanderRank: "Звання А", commanderName: "Підпис А", chiefRank: "Звання Б",
    chiefName: "Підпис Б", author: "Виконавець", fileNumber: "№ 11-А", workstation: "№ 007",
  });
  return state;
}

describe("PBD export checks", () => {
  it("checks the file number even with every other field filled in", () => {
    const state = filledReport();
    state.header.fileNumber = "  ";
    expect(missingSummaryFields(state.header)).toEqual([SUMMARY_FIELDS.fileNumber]);
  });

  it.each(["number", "fileNumber", "workstation"] as const)("does not accept a bare number sign for %s", (key) => {
    const state = filledReport();
    state.header[key] = "  №  ";
    expect(missingSummaryFields(state.header)).toEqual([SUMMARY_FIELDS[key]]);
  });

  it("accepts prefixed values and displays a single number sign in the document and imprint", () => {
    const state = filledReport();
    expect(missingSummaryFields(state.header)).toEqual([]);
    const { lines } = summaryDocument(state);
    const imprint = lines.find((line) => line.kind === "imprint")!.text;
    expect(lines.find((line) => line.kind === "title")!.text).toContain("№10/2 ");
    expect(imprint).toContain("до справи №11-А");
    expect(imprint).toContain("АРМ № 007");
    expect(state.header.fileNumber).toBe("№ 11-А");
  });
});
