import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import BcsRankPanel from "./BcsRankPanel";
import { combineRanks, rankGroup, rankTotal } from "./bcsRanks";
import { buildBcsSheetSummary } from "./bcsSummary";
import { createBlock, emptyPerson, personKey, RANKS, type BlockKind } from "./structure";

describe("Чисельність за званнями", () => {
  it("covers every selectable rank, Ukrainian spelling variants and complete aliases only", () => {
    expect(RANKS.map(rankGroup)).toEqual([
      ...Array(4).fill("soldiers"), ...Array(8).fill("sergeants"), ...Array(7).fill("officers"),
    ]);
    expect(["ст.сол.", "ст. серж.", "штаб‑сержант", "мол.лейт.", "майор юстиції", "капітан медичної служби запасу"].map(rankGroup))
      .toEqual(["soldiers", "sergeants", "sergeants", "officers", "officers", "officers"]);
    for (const name of ["", "—", "помічник капітана", "сержант або лейтенант"]) expect(rankGroup(name)).toBe("unknown");
  });

  it("keeps all, listed and present separate, excluding empty slots and disabled blocks", () => {
    const records: [BlockKind, string, string, string?][] = [
      ["independent", "рядовий", "ПУ"], ["department", "сержант", "ВІДП"],
      ["temporaryActing", "лейтенант", "ПУ"], ["temporary", "майор", "ПУ", "ТВО посади"],
      ["temporary", "рядовий", "ПУ"], ["attached", "головний сержант", "ПУ"],
      ["operationalSubordination", "капітан", "ПУ"], ["independent", "", "ПУ"],
      ["independent", "інше", "НАВЧ"], ["independent", "лейтенант", "ПУ"],
    ];
    const blocks = records.map(([kind]) => ({ ...createBlock(kind), slots: 2 }));
    const people = Object.fromEntries(records.map(([, rank, location, position], index) => {
      const id = blocks[index].id;
      return [personKey(id, 0), { ...emptyPerson(id), fullName: "Особа " + index, rank, location, position: position ?? "" }];
    }));
    const summary = buildBcsSheetSummary(21, blocks.slice(0, -1), people);
    expect(summary.ranks).toEqual({
      all: { soldiers: 2, sergeants: 2, officers: 3, unknown: 2 },
      listed: { soldiers: 1, sergeants: 1, officers: 2, unknown: 2 },
      present: { soldiers: 1, sergeants: 0, officers: 0, unknown: 1 },
    });
    expect(rankTotal(summary.ranks.listed)).toBe(Object.fromEntries(summary.main)["По списку"]);
    expect(rankTotal(summary.ranks.present)).toBe(Object.fromEntries(summary.main)["В наявності"]);
    const units = [{ id: "u1", unitName: "Штаб", ranks: summary.ranks }, { id: "u2", unitName: "1 РУБАК", ranks: summary.ranks }];
    const total = combineRanks(units)!;
    expect(rankTotal(total.all)).toBe(18);
    expect(total.listed.officers).toBe(4);
    const preview = renderToStaticMarkup(<BcsRankPanel total={total} units={units} />);
    for (const text of ["1 РУБАК", "Штаб", "Усі підрозділи", "Не визначено", "За списком", "У наявності"]) expect(preview).toContain(text);
  });
});
