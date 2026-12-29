//! Summary writes one roster sheet in two layouts. A divided sheet names
//! sources in unitHeader rows. A continuous sheet repeats the source in V
//! (including inside a vertically merged block). Never infer it from A, which
//! contains the name of the child block, often identical across companies.
use super::{cell, normalized, push_warning, value, ImportedEditorWorkspace, MergeRange, SheetRow};
use crate::bcs::{BLOCK_COLUMNS, KIND_COLUMN, SOURCE_UNIT_COLUMN, VISIBLE_COLUMNS};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashSet},
    fs::File,
};
use zip::ZipArchive;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ImportedSummaryUnit {
    pub(super) name: String,
    pub(super) block_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) battalion_unit: Option<String>,
}

pub(super) struct Layout {
    pub(super) name: String,
    pub(super) units: Vec<ImportedSummaryUnit>,
    pub(super) by_row: BTreeMap<usize, usize>,
}

pub(super) fn read_layout(
    header: &SheetRow,
    title: &str,
    rows: &[&SheetRow],
    banners: &[&SheetRow],
    merges: &[MergeRange],
    warnings: &mut Vec<String>,
) -> Result<Layout, String> {
    let mut name = title
        .lines()
        .next()
        .unwrap_or_default()
        .split_whitespace()
        .skip(2)
        .collect::<Vec<_>>()
        .join(" ");
    if name.is_empty() {
        name = "Батальйон".into();
        push_warning(
            warnings,
            "У заголовку зведеного БЧС немає назви батальйону. Уточніть її у налаштуваннях.".into(),
        );
    }
    let continuous = match value(header, SOURCE_UNIT_COLUMN).as_str() {
        "" if !cell(header, SOURCE_UNIT_COLUMN).has_formula => false,
        "__BCS_SOURCE_UNIT_V1" if !cell(header, SOURCE_UNIT_COLUMN).has_formula => true,
        _ => return Err("Зведений БЧС має пошкоджену службову позначку джерела.".into()),
    };
    let banners = banners.iter().map(|row| row.number).collect::<HashSet<_>>();
    let mut units: Vec<ImportedSummaryUnit> = Vec::new();
    let mut by_row = BTreeMap::new();
    let mut sources = HashSet::new();
    let mut mapped = HashSet::new();
    let mut people = BTreeMap::new();
    let mut waiting_for_rows = false;
    for row in rows {
        let kind = value(row, KIND_COLUMN);
        let source = value(row, SOURCE_UNIT_COLUMN);
        if cell(row, KIND_COLUMN).has_formula || cell(row, SOURCE_UNIT_COLUMN).has_formula {
            return Err(format!(
                "Рядок {}. Джерело та тип блоку у зведеному БЧС не можуть бути формулами.",
                row.number
            ));
        }
        if kind.is_empty()
            && source.is_empty()
            && (0..VISIBLE_COLUMNS)
                .all(|col| value(row, col).is_empty() && !cell(row, col).has_formula)
        {
            continue;
        }
        let banner = banners.contains(&row.number);
        if banner != matches!(kind.as_str(), "unitHeader" | "summaryHeader")
            || (banner && (0..VISIBLE_COLUMNS).any(|col| cell(row, col).has_formula))
        {
            return Err(format!(
                "Рядок {}. Пошкоджений заголовок підрозділу зведеного БЧС.",
                row.number
            ));
        }
        if kind == "summaryHeader" {
            if !continuous || row.number != 6 || normalized(&value(row, 0)) != normalized(&name) {
                return Err(format!(
                    "Рядок {}. Заголовок батальйону не відповідає зведеному БЧС.",
                    row.number
                ));
            }
            continue;
        }
        if (continuous && (source.is_empty() || banner)) || (!continuous && !source.is_empty()) {
            return Err(format!(
                "Рядок {}. Неможливо визначити вихідний підрозділ зведеного БЧС.",
                row.number
            ));
        }
        if banner || (continuous && units.last().is_none_or(|unit| unit.name != source)) {
            if waiting_for_rows {
                return Err(format!(
                    "Рядок {}. Попередній підрозділ зведеного БЧС порожній.",
                    row.number
                ));
            }
            let source = if banner { value(row, 0) } else { source };
            if !sources.insert(normalized(&source)) {
                return Err(format!(
                    "Рядок {}. Повторний підрозділ «{source}» у зведеному БЧС.",
                    row.number
                ));
            }
            let battalion_unit = crate::bcs_rules::battalion_id_for_name(&source)
                .filter(|&id| mapped.insert(id))
                .map(str::to_owned);
            if battalion_unit.is_none() {
                push_warning(warnings, format!("Для «{source}» не вдалося однозначно визначити основний підрозділ. Оберіть його вручну."));
            }
            waiting_for_rows = true;
            units.push(ImportedSummaryUnit {
                name: source,
                block_ids: Vec::new(),
                battalion_unit,
            });
        }
        if !banner {
            let index = units.len().checked_sub(1).ok_or_else(|| {
                format!(
                    "Рядок {}. Перед особовим складом немає назви підрозділу.",
                    row.number
                )
            })?;
            let person = crate::bcs_rules::assignment_key(&cell(row, 13).value);
            if !person.is_empty() {
                if let Some(previous) = people.insert(person, row.number) {
                    return Err(format!("Зведений БЧС містить однакове ПІБ у рядках {previous} і {}. Перевірте стовпець «П.І.Б.», щоб уникнути подвійного обліку.", row.number));
                }
            }
            waiting_for_rows = false;
            by_row.insert(row.number, index);
        }
    }
    if waiting_for_rows || units.is_empty() {
        return Err("Зведений БЧС містить порожній підрозділ або не містить людей.".into());
    }
    for range in merges {
        if range.first_column < BLOCK_COLUMNS
            && range.last_row > range.first_row
            && by_row.get(&range.first_row) != by_row.get(&range.last_row)
        {
            return Err(format!(
                "Рядок {}. Об’єднаний блок перетинає межу підрозділу.",
                range.first_row
            ));
        }
    }
    Ok(Layout {
        name,
        units,
        by_row,
    })
}

pub(super) fn validate_total(
    rows: &[SheetRow],
    summary_start: usize,
    people: &BTreeMap<String, super::ImportedPerson>,
) -> Result<(), String> {
    let actual = people.values().filter(|p| !p.full_name.is_empty()).count();
    for row in rows.iter().filter(|row| row.number > summary_start) {
        if !value(row, KIND_COLUMN).is_empty() || !value(row, SOURCE_UNIT_COLUMN).is_empty() {
            return Err(format!(
                "Рядок {}. Виявлено дані підрозділу після підсумку зведеного БЧС.",
                row.number
            ));
        }
        if normalized(&value(row, 12)) == "загалом" {
            let declared = super::parsed_count(&value(row, 13))
                .ok_or("Не вдалося прочитати «Загалом» у підсумку зведеного БЧС.")?;
            if declared as usize != actual {
                return Err(format!("У зведеному БЧС зазначено «Загалом» {declared} осіб, прочитано {actual}. Перевірте, чи всі рядки збережено."));
            }
        }
    }
    Ok(())
}

/// The footer is authoritative even when it differs from the sum of the
/// source strengths. Analytics is supplementary and never supplies people.
pub(super) fn restore_unit_strengths(
    workspace: &mut ImportedEditorWorkspace,
    archive: &mut ZipArchive<File>,
) {
    let Some(units) = &workspace.summary_units else {
        return;
    };
    let names = units.iter().map(|unit| normalized(&unit.name)).collect();
    let Some((strengths, _)) = crate::bcs::unit_authorized_from_analytics(
        archive,
        workspace.authorized_strength.into(),
        &names,
    )
    .filter(|(counts, _)| counts.values().all(|n| (0..=20_000).contains(n))) else {
        push_warning(&mut workspace.warnings, "Не вдалося звірити штат окремих підрозділів на аркуші «Аналітика». Для них залишено 0. Загальний штат батальйону збережено з підсумку БЧС.".into());
        return;
    };
    let mut by_block = BTreeMap::new();
    for unit in units {
        let strength = strengths[&normalized(&unit.name)];
        for block in &unit.block_ids {
            by_block.insert(block, strength);
        }
    }
    for block in &mut workspace.blocks {
        block.battalion_strength = by_block.get(&block.id).copied();
    }
}

#[cfg(test)]
mod tests {
    use crate::editor_import::{import_bcs_editor, parse_workspace, read_merges};
    use crate::{bcs, generator, xlsx};
    use serde_json::json;
    use std::{
        fs::File,
        path::{Path, PathBuf},
    };
    use zip::ZipArchive;

    fn export_summary(dir: &Path, continuous: bool) -> PathBuf {
        let mut paths = Vec::new();
        for (index, name) in ["1 рота", "Група А", "Група Б"].into_iter().enumerate()
        {
            let path = dir.join(format!("unit-{index}.xlsx"));
            let slots = if index == 0 { 2 } else { 1 };
            let mut blocks = vec![
                json!({"id":"m","kind":"companyManagement","name":"Управління роти","slots":slots}),
            ];
            let mut people = (0..slots).map(|slot| json!({
                "blockId":"m", "position":format!("Посада {index}-{slot}"),
                "rank":"солдат", "fullName":format!("ПРИКЛАД-{index}-{slot} Ім’я По-батькові"),
                "location":"ПУ", "duties":format!("Обов’язки {slot}"), "note":format!("Запис {index}")
            })).collect::<Vec<_>>();
            if index == 2 {
                blocks.push(json!({"id":"c", "kind":"crew", "name":"ТЕСТ", "slots":2,
                                   "crewStrip":"4 прикз", "bro":"БРО-1", "crewActual":2,
                                   "status":"Працюючий", "uavType":"ФПВ"}));
                people.extend((0..2).map(|i| {
                    json!({
                        "blockId":"c","fullName":format!("ЕКІПАЖ-{i} Ім’я"),
                        "rank":"солдат","location":"ПУ"
                    })
                }));
            }
            generator::export_filled(
                serde_json::from_value(json!({
                    "unitName":name,"structureType":"company","authorizedStrength":5 + index,
                    "reportDate":"14.12.2026","outputPath":path,
                    "blocks":blocks,
                    "people":people
                }))
                .unwrap(),
            )
            .unwrap();
            paths.push(path);
        }
        let preview = serde_json::to_value(bcs::preview_files(&paths).unwrap()).unwrap();
        let ids = preview["units"]
            .as_array()
            .unwrap()
            .iter()
            .map(|u| &u["id"])
            .collect::<Vec<_>>();
        let output = dir.join("БЧС 14.12.2026.xlsx");
        bcs::export_request(serde_json::from_value(json!({
            "paths":paths, "unitOrder":ids, "outputPath":output, "continuous":continuous,
            "battalionName":if continuous {"Зразок"} else {""}, "battalionHeading":"Макет 01.01.2026",
            "authorizedStrength":41
        })).unwrap()).unwrap();
        output
    }

    #[test]
    fn payments_read_xlsx_recognizes_renamed_bcs_with_analytics() {
        let dir = tempfile::tempdir().unwrap();
        let file = export_summary(dir.path(), false);
        let path = dir.path().join("Виплати.xlsx");
        std::fs::rename(file, &path).unwrap();
        let workspace = import_bcs_editor(path.to_string_lossy().into_owned()).unwrap();
        assert!(workspace.is_summary());
        let result = crate::payments_import::read(&path).unwrap();
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            json!({"kind": "bcs", "workspace": workspace})
        );
    }

    #[test]
    fn keeps_unknown_sources_separate_and_never_restores_them_silently() {
        let dir = tempfile::tempdir().unwrap();
        let month = dir
            .path()
            .join("БЧС")
            .join(crate::editor_archive::month_name("2026-12-14"));
        std::fs::create_dir_all(&month).unwrap();
        let path = export_summary(&month, false);
        let data = import_bcs_editor(path.to_string_lossy().into_owned()).unwrap();
        assert!(data.is_summary());
        assert_eq!(data.unit_name, "Батальйон");
        assert_eq!(data.battalion_heading.as_deref(), Some("Макет 01.01.2026"));
        assert_eq!(data.report_date, "2026-12-14");
        assert_eq!(data.authorized_strength, 41);
        let sources = data.summary_units.as_ref().unwrap();
        assert_eq!(sources.len(), 3);
        assert_eq!(data.blocks.len(), 4);
        assert_eq!(data.people_by_slot.len(), 6);
        let crew = data.blocks.iter().find(|b| b.kind == "crew").unwrap();
        assert_eq!(crew.crew_strip, "4 прикз");
        assert_eq!(crew.bro, "БРО-1");
        assert_eq!(crew.slots, 2);
        assert!(sources[2].block_ids.contains(&crew.id));
        for (i, source) in sources.iter().enumerate() {
            assert_eq!(
                source.battalion_unit.as_deref(),
                (i == 0).then_some("company1")
            );
            let block = data
                .blocks
                .iter()
                .find(|b| b.kind == "companyManagement" && source.block_ids.contains(&b.id))
                .unwrap();
            assert_eq!(source.block_ids.len(), if i == 2 { 2 } else { 1 });
            assert_eq!(block.battalion_unit, source.battalion_unit);
            assert_eq!(block.battalion_strength, Some(5 + i as i64));
            assert!(block.crew_strip.is_empty());
            let person = &data.people_by_slot[&format!("{}:0", block.id)];
            assert_eq!(person.position, format!("Посада {i}-0"));
            assert_eq!(person.duties, "Обов’язки 0");
            assert_eq!(person.note, format!("Запис {i}"));
            if i != 0 {
                assert!(data.warnings.iter().any(|w| w.contains(&source.name)));
            }
        }
        assert!(crate::editor_archive_excel::latest_bcs(dir.path()).is_err());
        let company =
            import_bcs_editor(month.join("unit-0.xlsx").to_string_lossy().into_owned()).unwrap();
        assert!(!company.is_summary());
        assert!(serde_json::to_value(company)
            .unwrap()
            .get("summaryUnits")
            .is_none());
    }

    #[test]
    fn rejects_broken_or_crossed_sources_in_continuous_summaries() {
        let dir = tempfile::tempdir().unwrap();
        let path = export_summary(dir.path(), true);
        let mut archive = ZipArchive::new(File::open(&path).unwrap()).unwrap();
        let mut rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
        let merges = read_merges(&mut archive).unwrap();
        let valid = parse_workspace(&rows, &merges).unwrap();
        assert_eq!(valid.authorized_strength, 41);
        let crew = valid.blocks.iter().find(|b| b.kind == "crew").unwrap();
        assert_eq!(crew.crew_strip, "4 прикз");
        assert_eq!(crew.bro, "БРО-1");
        let title = rows[0].cells[0].value.clone();
        rows[0].cells[0].value = title.replace("14.12.2026", "31.11.2026");
        // The separate date in the parent heading must never rescue an invalid report date.
        assert!(parse_workspace(&rows, &merges)
            .unwrap_err()
            .contains("дату"));
        rows[0].cells[0].value = title;
        let second = rows.iter().position(|r| r.number == 8).unwrap();
        let original = rows[second].cells[13].value.clone();
        rows[second].cells[13].value = rows[second - 1].cells[13]
            .value
            .to_uppercase()
            .replace('’', "'");
        assert!(parse_workspace(&rows, &merges)
            .unwrap_err()
            .contains("однакове ПІБ"));
        rows[second].cells[13].value.clear();
        assert!(parse_workspace(&rows, &merges)
            .unwrap_err()
            .contains("Загалом"));
        rows[second].cells[13].value = original;
        rows[second].cells[21].value.clear();
        assert!(parse_workspace(&rows, &merges)
            .unwrap_err()
            .contains("Рядок 8"));
        rows[second].cells[21].value = "Група А".into();
        assert!(parse_workspace(&rows, &merges)
            .unwrap_err()
            .contains("межу підрозділу"));
    }
}
