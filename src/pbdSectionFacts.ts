import type { PbdBlockLine, PbdValidationIssue } from "./pbdModel";

export type PbdFactBlock = "composition_changes" | "completeness" | "enemy_actions" | "assault_actions";
export type PbdFactState = "unknown" | "none" | "yes";
export interface PbdSectionFacts {
  version: 1;
  active: Partial<Record<PbdFactBlock, boolean>>;
  completeness: { personnel: string; automotive: string; uavType: string; uav: string; zbbr: string; fuel: string };
  enemyActions: { rocketStrikes: string; airStrikes: string; va: string; sha: string; aa: string; assault: PbdFactState; assaultText: string };
  ownAssault: { state: PbdFactState; text: string };
  compositionChanges: { state: PbdFactState; text: string };
}
export const PBD_FACT_BLOCKS: readonly PbdFactBlock[] = ["composition_changes", "completeness", "enemy_actions", "assault_actions"];
export function createPbdSectionFacts(): PbdSectionFacts {
  return { version: 1, active: {}, completeness: { personnel: "", automotive: "", uavType: "", uav: "", zbbr: "", fuel: "" },
    enemyActions: { rocketStrikes: "", airStrikes: "", va: "", sha: "", aa: "", assault: "unknown", assaultText: "" },
    ownAssault: { state: "unknown", text: "" }, compositionChanges: { state: "unknown", text: "" } };
}
const value = (text: string) => text.trim() || "—";
const paragraph = (text: string, bold = false): PbdBlockLine => ({ text, kind: "paragraph", ...(bold ? { bold } : {}) });
/** Values are derived solely from the report's explicitly supplied facts. Blank is not zero. */
export function buildPbdSectionFacts(facts: PbdSectionFacts | undefined, values: Record<string, string>): { values: Partial<Record<PbdFactBlock, string>>; blocks: Partial<Record<PbdFactBlock, PbdBlockLine[]>> } {
  const result: { values: Partial<Record<PbdFactBlock, string>>; blocks: Partial<Record<PbdFactBlock, PbdBlockLine[]>> } = { values: {}, blocks: {} };
  if (!facts) return result;
  const set = (key: PbdFactBlock, rows: PbdBlockLine[]) => {
    if (!facts.active[key]) return;
    // 2.1 is an inline template marker; it is not one of the native rich-block keys.
    if (key !== "composition_changes") result.blocks[key] = rows;
    result.values[key] = rows.map((row) => row.text).join("\n");
  };
  const c = facts.completeness;
  set("completeness", [paragraph(`о/с–${value(c.personnel)}%; ОВТ: АТ–${value(c.automotive)}%, БпАК (${c.uavType.trim() || "тип не вказано"}) – ${value(c.uav)}%, ЗББР – ${value(c.zbbr)}%, ПММ – ${value(c.fuel)}%.`)]);
  set("composition_changes", [paragraph(facts.compositionChanges.state === "none" ? "Без змін" : facts.compositionChanges.state === "yes" ? facts.compositionChanges.text.trim() || "Зміни не описано" : "Відомості про зміни не внесено")]);
  const enemy = facts.enemyActions;
  set("enemy_actions", [paragraph(`ракетних ударів - ${value(enemy.rocketStrikes)};`), paragraph(`авіаційних ударів - ${value(enemy.airStrikes)} (ВА - ${value(enemy.va)}; ША - ${value(enemy.sha)}; АА - ${value(enemy.aa)});`), paragraph(enemy.assault === "none" ? "Противник не проводив наступальні дії;" : enemy.assault === "yes" ? enemy.assaultText.trim() || "Наступальні дії противника не описано;" : "Відомості про наступальні дії противника не внесено;", true)]);
  const unit = [values.unit_short_name, values.battalion_short_name || values.military_unit_short_name].filter(Boolean).join(" ");
  set("assault_actions", [paragraph(facts.ownAssault.state === "none" ? `Штурмові дії ${unit || "підрозділу"} по противнику не проводились.` : facts.ownAssault.state === "yes" ? facts.ownAssault.text.trim() || "Штурмові дії підрозділу не описано." : "Відомості про штурмові дії підрозділу не внесено.")]);
  return result;
}
export function pbdSectionFactsIssues(facts: PbdSectionFacts | undefined): string[] {
  return pbdSectionFactsChecks(facts).map((issue) => issue.message);
}
export function pbdSectionFactsChecks(facts: PbdSectionFacts | undefined): PbdValidationIssue[] {
  if (!facts) return [];
  const issues: PbdValidationIssue[] = [];
  const add = (field: PbdFactBlock, row: number, message: string) => issues.push({ field, row, message });
  if (facts.active.completeness) {
    for (const [key, label] of [["personnel", "ОС"], ["automotive", "АТ"], ["uav", "БпАК"], ["zbbr", "ЗББР"], ["fuel", "ПММ"]] as const) {
      const percent = facts.completeness[key].trim();
      if (!percent || !/^\d+(?:[.,]\d{1,2})?$/u.test(percent) || Number(percent.replace(",", ".")) > 100) add("completeness", 0, `Укомплектованість ${label}: вкажіть відсоток від 0 до 100.`);
    }
    if (!facts.completeness.uavType.trim()) add("completeness", 0, "Укомплектованість БпАК: оберіть тип БпЛА.");
  }
  if (facts.active.enemy_actions) {
    for (const [key, label] of [["rocketStrikes", "ракетних ударів"], ["airStrikes", "авіаційних ударів"], ["va", "ВА"], ["sha", "ША"], ["aa", "АА"]] as const) {
      const count = facts.enemyActions[key].trim();
      if (!/^\d+$/u.test(count) || !Number.isSafeInteger(Number(count))) add("enemy_actions", key === "rocketStrikes" ? 0 : 1, `Дії противника: вкажіть цілу невід’ємну кількість ${label}.`);
    }
    if (facts.enemyActions.assault === "unknown") add("enemy_actions", 2, "Дії противника: зазначте, чи проводив противник наступальні дії.");
    if (facts.enemyActions.assault === "yes" && !facts.enemyActions.assaultText.trim()) add("enemy_actions", 2, "Опишіть наступальні дії противника.");
  }
  for (const [block, data, label] of [["composition_changes", facts.compositionChanges, "змін у складі та положенні"], ["assault_actions", facts.ownAssault, "штурмових дій підрозділу"]] as const) {
    if (!facts.active[block]) continue;
    if (data.state === "unknown") add(block, 0, `Зазначте наявність ${label}.`);
    if (data.state === "yes" && !data.text.trim()) add(block, 0, `Додайте опис ${label}.`);
  }
  return issues;
}
export function restorePbdSectionFacts(value: unknown, readText: (value: unknown) => string, invalid: () => never): PbdSectionFacts {
  const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
  const raw = object(value);
  if (raw.version !== 1) return invalid();
  const state = (value: unknown): PbdFactState => value === "unknown" || value === "none" || value === "yes" ? value : invalid();
  const active: PbdSectionFacts["active"] = {};
  for (const [key, enabled] of Object.entries(object(raw.active))) {
    if (!PBD_FACT_BLOCKS.includes(key as PbdFactBlock) || typeof enabled !== "boolean") return invalid();
    active[key as PbdFactBlock] = enabled;
  }
  const c = object(raw.completeness); const e = object(raw.enemyActions); const own = object(raw.ownAssault); const changes = object(raw.compositionChanges);
  return { version: 1, active, completeness: { personnel: readText(c.personnel), automotive: readText(c.automotive), uavType: readText(c.uavType), uav: readText(c.uav), zbbr: readText(c.zbbr), fuel: readText(c.fuel) }, enemyActions: { rocketStrikes: readText(e.rocketStrikes), airStrikes: readText(e.airStrikes), va: readText(e.va), sha: readText(e.sha), aa: readText(e.aa), assault: state(e.assault), assaultText: readText(e.assaultText) }, ownAssault: { state: state(own.state), text: readText(own.text) }, compositionChanges: { state: state(changes.state), text: readText(changes.text) } };
}
