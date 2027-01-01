//! A summary can correct standing assignments for the exported locations sheet.
//! The primary roster, each person's daily status and the inputs stay authoritative.
use super::{assignment_key, counted, BcsRow, ParsedBcs};
use crate::bcs_locations;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Serialize)]
pub(super) struct Preview {
    locations: Vec<String>,
    people: Vec<Person>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Person {
    id: String,
    full_name: String,
    status: String,
    housing_location: String,
}

#[derive(Debug, Clone, Deserialize)]
pub(super) struct Edits {
    locations: Vec<String>,
    changes: Vec<Change>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    unit_id: String,
    person_id: String,
    housing_location: String,
}

// Include unassigned people and files without a directory. A transfer has
// exactly one editable row, in the receiving unit, just like the headcount.
fn roster(unit: &ParsedBcs) -> impl Iterator<Item = (String, &BcsRow, &str)> {
    unit.rows.iter().filter(|row| counted(row)).map(|row| {
        let id = assignment_key(&row.full_name);
        let location = unit
            .housing
            .as_ref()
            .and_then(|directory| directory.1.get(&id))
            .map_or("", String::as_str);
        (id, row, location)
    })
}

pub(super) fn preview(unit: &ParsedBcs) -> Preview {
    Preview {
        locations: unit
            .housing
            .as_ref()
            .map(|h| h.0.clone())
            .unwrap_or_default(),
        people: roster(unit)
            .map(|(id, row, location)| Person {
                id,
                full_name: row.full_name.clone(),
                status: row.location.clone(),
                housing_location: location.to_owned(),
            })
            .collect(),
    }
}

pub(super) fn render(
    units: &[ParsedBcs],
    edits: Option<&Edits>,
    styles: &mut String,
) -> Result<Option<String>, String> {
    let mut sources = HashSet::new();
    let mut names = Vec::new();
    for unit in units {
        if let Some(housing) = &unit.housing {
            if sources.insert(&unit.path) {
                names.extend(housing.0.iter().cloned());
            }
        }
    }

    let mut pending = HashMap::new();
    if let Some(edits) = edits {
        names.extend(edits.locations.iter().cloned());
        let known: HashSet<_> = names
            .iter()
            .map(|name| bcs_locations::name(name).map(|label| label.to_uppercase()))
            .collect::<Result<_, _>>()?;
        for change in &edits.changes {
            let key = (change.unit_id.as_str(), change.person_id.clone());
            let target = change.housing_location.as_str();
            if !target.is_empty() && !known.contains(&bcs_locations::name(target)?.to_uppercase()) {
                return Err("Локації немає в переліку зведення. Перевірте призначення.".into());
            }
            if pending.insert(key, target).is_some() {
                return Err("Для однієї людини передано кілька змін локації.".into());
            }
        }
    }
    if sources.is_empty() && names.is_empty() && pending.is_empty() {
        return Ok(None);
    }

    let mut people = Vec::new();
    for unit in units {
        for (id, row, original) in roster(unit) {
            // An explicit empty string removes the imported assignment.
            let location = pending.remove(&(unit.id.as_str(), id)).unwrap_or(original);
            if !location.is_empty() {
                people.push((location, row.full_name.as_str(), row.location.as_str()));
            }
        }
    }
    if !pending.is_empty() {
        return Err(
            "Зміни локацій не відповідають складу підрозділів. Оновіть список файлів.".into(),
        );
    }
    bcs_locations::render(&names, people, &units[0].date, styles).map(Some)
}
