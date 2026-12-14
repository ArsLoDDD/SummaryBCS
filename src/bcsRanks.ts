import labels from "./shared/bcs-ranks.json";

export type RankGroup = keyof typeof labels | "unknown";
export type RankCounts = Record<RankGroup, number>;
export type RankBreakdown = Record<"all" | "listed" | "present", RankCounts>;

export function emptyRanks(): RankBreakdown {
  const empty = () => ({ soldiers: 0, sergeants: 0, officers: 0, unknown: 0 });
  return { all: empty(), listed: empty(), present: empty() };
}

export function rankTotal(row: RankCounts) {
  return row.soldiers + row.sergeants + row.officers + row.unknown;
}

function key(value: string) {
  return value.toLocaleLowerCase("uk-UA").replace(/[.‐‑–—−\s\u0085-]+/gu, " ").trim();
}

const known = new Map<string, RankGroup>();
for (const group of Object.keys(labels) as Array<keyof typeof labels>) {
  for (const name of labels[group]) known.set(key(name), group);
}

// Match a complete rank, never a substring of an unrelated duty or title.
export function rankGroup(value: string): RankGroup {
  let name = key(value);
  for (const suffix of [" запасу", " у відставці", " медичної служби", " юстиції", " капеланської служби"]) {
    if (name.endsWith(suffix)) name = name.slice(0, -suffix.length);
  }
  return known.get(name) ?? "unknown";
}

export function combineRanks(units: readonly { ranks?: RankBreakdown }[]) {
  const total = emptyRanks();
  for (const { ranks } of units) {
    if (!ranks) return undefined;
    for (const scope of ["all", "listed", "present"] as const) {
      for (const group of ["soldiers", "sergeants", "officers", "unknown"] as const) {
        total[scope][group] += ranks[scope][group];
      }
    }
  }
  return total;
}
