import { describe, expect, it } from "vitest";
import { buildPbdDocument, createPbdSectionFacts, createPbdWorkspace, openPbdDate, pbdExportIssues, restorePbdWorkspace, validatePbdDraftPayload } from "./pbdModel";
import { buildPbdSectionFacts, pbdSectionFactsIssues } from "./pbdSectionFacts";

const values = { unit_short_name: "1 РУБпАК", military_unit_short_name: "777 ОББС" };
describe("PBD sections 2 and 3 numerical facts", () => {
  it("does not activate sections, invent percentages, declare no assault, or convert unknown counts to zero", () => {
    const facts = createPbdSectionFacts();
    expect(facts.active).toEqual({});
    expect(buildPbdSectionFacts(facts, values)).toEqual({ values: {}, blocks: {} });
    expect(pbdSectionFactsIssues(facts)).toEqual([]);
    facts.active = { completeness: true, enemy_actions: true, assault_actions: true };
    const built = buildPbdSectionFacts(facts, values);
    expect(built.values.completeness).toContain("о/с–—%");
    expect(built.values.completeness).not.toContain("78");
    expect(built.values.enemy_actions).toContain("ракетних ударів - —");
    expect(built.values.enemy_actions).not.toContain("не проводив");
    expect(built.values.assault_actions).not.toContain("не проводились");
    expect(pbdSectionFactsIssues(facts).length).toBeGreaterThan(0);
  });
  it("generates the original completeness sentence from only five numeric percentages and a chosen UAV type", () => {
    const facts = createPbdSectionFacts(); facts.active.completeness = true;
    facts.completeness = { personnel: "86", automotive: "75", uavType: "розвідувальні літакового типу", uav: "40", zbbr: "100", fuel: "0" };
    expect(buildPbdSectionFacts(facts, values).values.completeness).toBe("о/с–86%; ОВТ: АТ–75%, БпАК (розвідувальні літакового типу) – 40%, ЗББР – 100%, ПММ – 0%.");
    expect(pbdSectionFactsIssues(facts)).toEqual([]);
    facts.completeness.personnel = "99,5";
    expect(pbdSectionFactsIssues(facts)).toEqual([]);
    for (const invalid of ["-1", "101", "100.01", "NaN", "1e2", "приблизно 90", "", "50%"] ) {
      facts.completeness.personnel = invalid;
      expect(pbdSectionFactsIssues(facts).join(" ")).toContain("від 0 до 100");
    }
  });
  it("generates section 3.2 strike counts and an explicitly confirmed assault statement", () => {
    const facts = createPbdSectionFacts(); facts.active.enemy_actions = true;
    facts.enemyActions = { rocketStrikes: "0", airStrikes: "4", va: "1", sha: "2", aa: "1", assault: "none", assaultText: "Старий прихований опис" };
    const built = buildPbdSectionFacts(facts, values);
    expect(built.values.enemy_actions).toBe("ракетних ударів - 0;\nавіаційних ударів - 4 (ВА - 1; ША - 2; АА - 1);\nПротивник не проводив наступальні дії;");
    expect(built.blocks.enemy_actions?.[2].bold).toBe(true);
    expect(pbdSectionFactsIssues(facts)).toEqual([]);
    facts.enemyActions.assault = "yes"; facts.enemyActions.assaultText = "Підтверджений користувачем опис.";
    expect(buildPbdSectionFacts(facts, values).values.enemy_actions).toContain("Підтверджений користувачем опис.");
    facts.enemyActions.airStrikes = "-4";
    expect(pbdSectionFactsIssues(facts).join(" ")).toContain("цілу невід’ємну");
  });
  it("generates own-unit assault and composition changes without an arbitrary paragraph input", () => {
    const facts = createPbdSectionFacts(); facts.active = { assault_actions: true, composition_changes: true };
    facts.ownAssault.state = "none"; facts.compositionChanges.state = "none";
    const built = buildPbdSectionFacts(facts, values);
    expect(built.values.assault_actions).toBe("Штурмові дії 1 РУБпАК 777 ОББС по противнику не проводились.");
    expect(built.values.composition_changes).toBe("Без змін");
    expect(built.blocks).not.toHaveProperty("composition_changes");
    expect(pbdSectionFactsIssues(facts)).toEqual([]);
    facts.ownAssault.state = "yes";
    expect(pbdSectionFactsIssues(facts).join(" ")).toContain("Додайте опис");
    facts.ownAssault.text = "Уведений фактичний опис.";
    expect(buildPbdSectionFacts(facts, values).values.assault_actions).toBe("Уведений фактичний опис.");
  });
  it("keeps legacy freehand sections until their own constructor is explicitly activated", () => {
    const day = createPbdWorkspace("2026-12-09", "1 РУБпАК").days["2026-12-09"];
    day.values.completeness = "Збережений старий відсотковий текст"; day.values.enemy_actions = "Збережені старі дії"; day.values.assault_actions = "Старий докладний опис";
    day.facts = createPbdSectionFacts();
    expect(buildPbdDocument(day).values.completeness).toBe(day.values.completeness);
    day.facts.active.completeness = true; day.facts.completeness.personnel = "20";
    const result = buildPbdDocument(day);
    expect(result.values.completeness).toContain("о/с–20%");
    expect(result.values.enemy_actions).toBe("Збережені старі дії");
    expect(result.values.assault_actions).toBe("Старий докладний опис");
    expect(day.values.completeness).toBe("Збережений старий відсотковий текст");
  });
  it("round-trips incomplete numerical facts and KSP source ID without carrying actual facts to another reporting day", () => {
    const state = createPbdWorkspace("2026-12-09", "РОТА"); const day = state.days[state.selectedDate];
    day.facts = createPbdSectionFacts(); day.facts.active.completeness = true; day.facts.completeness.personnel = "2.";
    day.kspPositionId = "ksp-from-data";
    expect(restorePbdWorkspace(JSON.parse(JSON.stringify(state)))).toEqual(state);
    expect(validatePbdDraftPayload(JSON.stringify(state))).toBe(JSON.stringify(state));
    expect(pbdExportIssues(day).join(" ")).toContain("від 0 до 100");
    const next = openPbdDate(state, "2026-12-10", "РОТА");
    expect(next.days["2026-12-10"].facts).toBeUndefined();
    expect(next.days["2026-12-10"].kspPositionId).toBe("ksp-from-data");
    expect(next.days["2026-12-09"].facts).toBe(day.facts);
  });
  it("rejects damaged shape/state rather than silently losing legacy facts", () => {
    const state = createPbdWorkspace("2026-12-09"); state.days["2026-12-09"].facts = createPbdSectionFacts();
    const changes = [(record: Record<string, unknown>) => { record.version = 2; }, (record: Record<string, unknown>) => { record.active = { imaginary: true }; }, (record: Record<string, unknown>) => { record.ownAssault = { state: "automatic", text: "" }; }];
    for (const change of changes) {
      const broken = structuredClone(state); change(broken.days["2026-12-09"].facts! as unknown as Record<string, unknown>);
      expect(() => restorePbdWorkspace(broken)).toThrow("не перезаписано");
    }
  });
});
