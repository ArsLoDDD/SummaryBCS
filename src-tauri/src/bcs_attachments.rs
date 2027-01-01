use super::{assignment_key, is_unit_heading, normalize, BcsRow, ParsedBcs};
use crate::bcs_rules::attachment_pair;
use std::{borrow::Cow, collections::BTreeMap};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Transfer {
    #[default]
    None,
    Sent,
    Received,
}

struct Entry<'a> {
    unit: usize,
    index: usize,
    name: &'a str,
    row: &'a BcsRow,
}

// Keep the physical rows intact. Saved snapshots omit transfer roles, so
// derive them from the two source records again when comparing dates.
pub(super) fn reconcile(
    mut units: Cow<'_, [ParsedBcs]>,
    strict: bool,
) -> Result<Cow<'_, [ParsedBcs]>, String> {
    let mut by_name = BTreeMap::<String, Vec<Entry>>::new();
    for (unit, source) in units.iter().enumerate() {
        let mut name = source.unit_name.as_str();
        for (index, row) in source.rows.iter().enumerate() {
            if source.is_summary && is_unit_heading(row) {
                name = &row.section;
                continue;
            }
            if source.is_summary && !row.source_unit.is_empty() {
                name = &row.source_unit;
            }
            if !row.full_name.trim().is_empty() {
                by_name
                    .entry(assignment_key(&row.full_name))
                    .or_default()
                    .push(Entry {
                        unit,
                        index,
                        name,
                        row,
                    });
            }
        }
    }
    let mut roles = Vec::new();
    for entries in by_name.into_values() {
        let [first, second, rest @ ..] = entries.as_slice() else {
            continue;
        };
        if rest.is_empty() && normalize(first.name) != normalize(second.name) {
            if let Some(first_sent) = attachment_pair(
                first.row.personnel_kind(),
                &first.row.location,
                second.row.personnel_kind(),
                &second.row.location,
            ) {
                let (sent, received) = if first_sent {
                    (first, second)
                } else {
                    (second, first)
                };
                // An agreed exclusion belongs to the person, including both
                // physical records when reconciling a valid assignment pair.
                let excluded = sent.row.exclude_from_counts || received.row.exclude_from_counts;
                roles.push((sent.unit, sent.index, Transfer::Sent, excluded));
                roles.push((received.unit, received.index, Transfer::Received, excluded));
                continue;
            }
        }
        if strict {
            let a = first.name;
            let b = second.name;
            let x = first.row.source_row;
            let y = second.row.source_row;
            return Err(format!("Зведення БЧС. Однакове ПІБ у двох місцях — «{a}», рядок №{x} та «{b}», рядок №{y}. Перевірте стовпець «П.І.Б.» у вихідних файлах. Дозволена лише одна пара з різних підрозділів — відряджений і прикомандирований."));
        }
    }
    for (unit, index, role, excluded) in roles {
        let row = &units[unit].rows[index];
        if row.transfer != role || row.exclude_from_counts != excluded {
            let row = &mut units.to_mut()[unit].rows[index];
            row.transfer = role;
            row.exclude_from_counts = excluded;
        }
    }
    Ok(units)
}

pub(super) fn roster_entry(row: &BcsRow) -> bool {
    row.transfer != Transfer::Sent && !row.full_name.trim().is_empty()
}

pub(super) fn counted(row: &BcsRow) -> bool {
    !row.exclude_from_counts && roster_entry(row)
}

pub(super) fn own_at(units: &[ParsedBcs], location: &str) -> i64 {
    units
        .iter()
        .flat_map(|u| &u.rows)
        .filter(|row| match row.transfer {
            Transfer::Sent => !row.exclude_from_counts && location == "Відкомандировані",
            _ => counted(row) && super::row_is_own(row) && row.location == location,
        })
        .count() as i64
}
