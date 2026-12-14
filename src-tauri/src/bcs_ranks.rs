//! Shared with the editor through bcs-ranks.json. Match whole rank names,
//! including common abbreviations. Never infer a rank from a job title.
use super::{
    insert_cell, is_temporary_acting, normalize, number_cell, row_is_own, text_cell, BcsRow,
    UnitAnalytics, ABSENT_LOCATIONS,
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap},
    sync::OnceLock,
};

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize)]
pub(super) struct Counts {
    soldiers: i64,
    sergeants: i64,
    officers: i64,
    unknown: i64,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize)]
pub(super) struct RankBreakdown {
    pub(super) all: Counts,
    pub(super) listed: Counts,
    pub(super) present: Counts,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Group {
    Soldier,
    Sergeant,
    Officer,
    Unknown,
}

fn key(text: &str) -> String {
    normalize(&text.replace(['.', '-', '‑', '‐', '–', '—', '−', '\u{feff}'], " "))
}

fn group(text: &str) -> Group {
    static LABELS: OnceLock<HashMap<String, Group>> = OnceLock::new();
    let labels = LABELS.get_or_init(|| {
        #[derive(serde::Deserialize)]
        struct Labels {
            soldiers: Vec<String>,
            sergeants: Vec<String>,
            officers: Vec<String>,
        }
        let names: Labels = serde_json::from_str(include_str!("../../src/shared/bcs-ranks.json"))
            .expect("valid built-in ranks");
        let mut labels = HashMap::new();
        for (category, values) in [
            (Group::Soldier, names.soldiers),
            (Group::Sergeant, names.sergeants),
            (Group::Officer, names.officers),
        ] {
            for value in values {
                let old = labels.insert(key(&value), category);
                debug_assert!(old.is_none_or(|previous| previous == category));
            }
        }
        labels
    });
    let normalized = key(text);
    let mut base = normalized.as_str();
    for suffix in [
        " запасу",
        " у відставці",
        " медичної служби",
        " юстиції",
        " капеланської служби",
    ] {
        base = base.strip_suffix(suffix).unwrap_or(base);
    }
    labels.get(base).copied().unwrap_or(Group::Unknown)
}

impl Counts {
    fn record(&mut self, group: Group) {
        match group {
            Group::Soldier => self.soldiers += 1,
            Group::Sergeant => self.sergeants += 1,
            Group::Officer => self.officers += 1,
            Group::Unknown => self.unknown += 1,
        }
    }

    pub(super) fn total(&self) -> i64 {
        self.soldiers + self.sergeants + self.officers + self.unknown
    }

    fn add(&mut self, other: Self) {
        self.soldiers += other.soldiers;
        self.sergeants += other.sergeants;
        self.officers += other.officers;
        self.unknown += other.unknown;
    }
}

impl RankBreakdown {
    pub(super) fn from_rows(rows: &[BcsRow]) -> Self {
        let mut ranks = Self::default();
        for row in rows.iter().filter(|row| !row.full_name.trim().is_empty()) {
            let rank = group(&row.rank);
            ranks.all.record(rank);
            if row_is_own(row) || is_temporary_acting(row) {
                ranks.listed.record(rank);
            }
            if row_is_own(row) && !ABSENT_LOCATIONS.contains(&row.location.as_str()) {
                ranks.present.record(rank);
            }
        }
        ranks
    }

    fn add(&mut self, other: Self) {
        self.all.add(other.all);
        self.listed.add(other.listed);
        self.present.add(other.present);
    }
}

/// Leave A empty at the section boundary. Older readers stop reconstructing
/// the unit staffing table on the first blank A, even when the rows jump.
pub(super) fn write_table(
    rows: &mut BTreeMap<usize, BTreeMap<usize, String>>,
    units: &[UnitAnalytics],
    title: usize,
) -> Vec<String> {
    let mut merges = vec![format!("B{title}:G{title}")];
    insert_cell(rows, title, 0, text_cell(0, title, "", 5));
    insert_cell(
        rows,
        title,
        1,
        text_cell(1, title, "Особовий склад за званнями", 5),
    );
    let header = title + 1;
    for (column, label) in [
        "Підрозділ",
        "Показник",
        "Солдати",
        "Сержанти",
        "Офіцери",
        "Не визначено",
        "Усього",
    ]
    .iter()
    .enumerate()
    {
        insert_cell(rows, header, column, text_cell(column, header, label, 3));
    }
    let mut total = RankBreakdown::default();
    for unit in units {
        total.add(unit.ranks);
    }
    let groups = std::iter::once(("Усі підрозділи", total))
        .chain(units.iter().map(|u| (u.unit_name.as_str(), u.ranks)));
    for (index, (label, ranks)) in groups.enumerate() {
        let first = header + 1 + 3 * index;
        merges.push(format!("A{first}:A{}", first + 2));
        let style = if index == 0 { 3 } else { 181 };
        insert_cell(rows, first, 0, text_cell(0, first, label, style));
        for (delta, (scope, counts)) in [
            ("Усі картки", ranks.all),
            ("За списком", ranks.listed),
            ("У наявності", ranks.present),
        ]
        .into_iter()
        .enumerate()
        {
            let row = first + delta;
            insert_cell(rows, row, 1, text_cell(1, row, scope, style));
            let numeric = if index == 0 { 3 } else { 180 };
            for (j, value) in [
                counts.soldiers,
                counts.sergeants,
                counts.officers,
                counts.unknown,
                counts.total(),
            ]
            .into_iter()
            .enumerate()
            {
                insert_cell(rows, row, j + 2, number_cell(j + 2, row, value, numeric));
            }
        }
    }
    if total.all.unknown > 0 {
        let row = header + 3 * (units.len() + 1) + 1;
        merges.push(format!("A{row}:G{row}"));
        insert_cell(
            rows,
            row,
            0,
            text_cell(
                0,
                row,
                "«Не визначено» охоплює картки без звання або з нерозпізнаним званням.",
                181,
            ),
        );
    }
    merges
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn aliases_are_whole_names_not_substrings() {
        for name in ["ряд.", "РЕКРУТ", "ст.сол.", "матрос"] {
            assert_eq!(group(name), Group::Soldier);
        }
        for name in [
            "ст. серж.",
            "штаб‐сержант",
            "СТАРШИЙ  МАЙСТЕР-СЕРЖАНТ",
            "старшина 2 статті",
        ] {
            assert_eq!(group(name), Group::Sergeant);
        }
        for name in [
            "полковник",
            "МОЛ. ЛЕЙТ.",
            "капітан медичної служби запасу",
            "майор юстиції",
            "генерал-майор",
        ] {
            assert_eq!(group(name), Group::Officer);
        }
        for name in [
            "",
            "—",
            "сержант або лейтенант",
            "помічник капітана",
            "інше",
        ] {
            assert_eq!(group(name), Group::Unknown);
        }
    }
}
