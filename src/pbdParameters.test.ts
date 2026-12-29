import { describe, expect, it } from "vitest";
import { hasReportContent } from "./documentArchive";
import { copyPbdToDate } from "./pbdDateCopy";
import { createPbdWorkspace, editPbdParameters, fillImportedPbdParameters, openPbdDate, rememberPbdParameters,
  restorePbdWorkspace, savedPbdParameters, setPbdCountDefaults, updatePbdDay, validatePbdDraftPayload,
  type PbdDay, type PbdWorkspaceState } from "./pbdModel";
import { readPbdWorkspace } from "./PbdWorkspace";

const first = "2026-12-28", second = "2026-12-29", third = "2026-12-30", fourth = "2026-12-31";
const unit = "Тестова рота";
const settings = { battalionShortName: "З налаштувань", signerFullName: "Ім’я ОСНОВНИЙ" };
const header = { recipient: "Тестового батальйону", unit_short_name: "Тест", military_unit_short_name: "Бат.",
  battalion_short_name: "Батальйон у тексті", arm_number: "025" };
const ksp = { ksp_name: "Макет", ksp_locality: "Тест", ksp_mgrs: "Зразок", ksp_outskirts: "Околиця" };
const reload = (s: PbdWorkspaceState) => restorePbdWorkspace(JSON.parse(validatePbdDraftPayload(JSON.stringify(s))));
const open = (s: PbdWorkspaceState, date: string) => openPbdDate(s, date, unit, settings);
const start = () => createPbdWorkspace(first, unit, settings);
const enter = (s: PbdWorkspaceState) => Object.entries(header)
  .reduce((state, [key, value]) => editPbdParameters(state, unit, { [key]: value }), s);
const word = (name: string): PbdDay => ({
  date: third, importedWord: true, values: { unit_short_name: name, recipient: "З Word", military_unit_short_name: "",
    report_number: "123", other_issues: "Зміст" }, events: [], shellings: [],
});

describe("Запам’ятовування параметрів ПБД", () => {
  it("remembers edits across a restart, even on a previously visited date with an automatic battalion", async () => {
    const browsed = open(open(start(), second), first);
    const filled = editPbdParameters(enter(browsed), unit, ksp, "saved-position");
    const state = editPbdParameters(filled, unit, { signer_surname: "РАЗОВИЙ", report_number: "412" });
    const reopened = await readPbdWorkspace(async () => JSON.stringify(state), unit, third, settings);
    const target = open(reopened, second);
    expect(target.days[second].values).toMatchObject({ ...header, ...ksp, signer_surname: "ОСНОВНИЙ" });
    expect(target.days[second].kspPositionId).toBe("saved-position");
    expect(target.days[second].values.report_number).toBeUndefined();
    expect(hasReportContent(target.days[second])).toBe(false);
    expect(target.days[first]).toEqual(state.days[first]);
    expect(reload(target)).toEqual(target);
    expect(openPbdDate(target, third, "Інша рота").days[third].values).toEqual({ unit_short_name: "Інша рота" });
  });

  it("uses the last entered value, not the date order, and freezes a started report", () => {
    const stored = enter(start());
    const browsed = open(open(stored, fourth), third);
    const written = updatePbdDay(browsed, (day) => ({ ...day, values: { ...day.values, other_issues: "Дані за день" } }));
    const changed = editPbdParameters(open(written, first), unit, { recipient: "Виправлений", arm_number: "" });
    const previous = open(reload(changed), third);
    expect(previous.days[third]).toEqual(written.days[third]);
    const expected = { ...header, recipient: "Виправлений", arm_number: "" };
    expect(open(previous, second).days[second].values).toMatchObject(expected);
    expect(open(previous, fourth).days[fourth].values).toMatchObject(expected);
    const copied = copyPbdToDate(previous, second);
    expect(copied.days[second].values.recipient).toBe(header.recipient);
    expect(open(copied, fourth).days[fourth].values.recipient).toBe("Виправлений");
  });

  it("fills missing same-unit Word fields only, keeps imports separate and never mixes KSP records", () => {
    const s = editPbdParameters(enter(start()), unit, ksp, "saved-position");
    const foreign = word("Інша рота");
    expect(fillImportedPbdParameters(s, unit, foreign)).toBe(foreign);
    const partial = word("  ТЕСТОВА   рота  ");
    partial.values.ksp_name = "З Word";
    const filled = fillImportedPbdParameters(s, unit, partial);
    expect(filled.values).toMatchObject({ recipient: "З Word", military_unit_short_name: header.military_unit_short_name,
      battalion_short_name: header.battalion_short_name, arm_number: header.arm_number, report_number: "123", ksp_name: "З Word" });
    expect(filled.values.ksp_locality).toBeUndefined();
    expect(filled.kspPositionId).toBeUndefined();
    expect(partial.values.military_unit_short_name).toBe("");
    const imported = updatePbdDay(open(s, third), () => filled);
    expect(open(reload(imported), fourth).days[fourth].values).toMatchObject({ ...header, ...ksp });
    const edited = editPbdParameters(imported, unit, { arm_number: "Інший" });
    expect(open(reload(edited), fourth).days[fourth].values).toMatchObject({ ...header, arm_number: "Інший" });
  });

  it("allows adopting an earlier report without repeating data or carrying its daily content", () => {
    const s = start();
    s.days[first] = { ...word(unit), date: first };
    const saved = reload(rememberPbdParameters(s, unit));
    expect(savedPbdParameters(saved, unit)?.values).toEqual({ unit_short_name: unit, recipient: "З Word", military_unit_short_name: "" });
    expect(saved.days[first]).toEqual(s.days[first]);
    const target = open(saved, second);
    expect(target.days[second].values.recipient).toBe("З Word");
    expect(target.days[second].values.other_issues).toBeUndefined();
    expect(hasReportContent(target.days[second])).toBe(false);
  });

  it("preserves opt-in count previews and rejects an invalid or non-parameter field in a saved preset", () => {
    const state = reload(open(setPbdCountDefaults(enter(start()), true), second));
    expect(state.days[second].pendingCountDefaults).toBe(true);
    expect(hasReportContent(state.days[second])).toBe(false);
    const edited = reload(editPbdParameters(state, unit, { recipient: "Зміна" }));
    expect(edited.days[second].inheritedFor).toBeUndefined();
    expect(edited.days[second].values.enemy_personnel).toBe("0");
    for (const values of [{ recipient: 123 }, { report_number: "412" }, { other_issues: "Подія" }, { signer_rank: "Звання" }]) {
      expect(() => restorePbdWorkspace({ ...state, parameterDefaults: { "unit:test": { values } } })).toThrow();
    }
  });
});
