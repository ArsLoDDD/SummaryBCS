use crate::bcs::{BLOCK_COLUMNS, KIND_COLUMN, VISIBLE_COLUMNS};
use crate::bcs_rules::{CREW_READINESS, CREW_READINESS_COLUMN};
use crate::xlsx::{self, Cell, SheetRow};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap},
    fs::File,
    io::Read,
    path::Path,
};
use zip::ZipArchive;

#[path = "editor_import_summary.rs"]
mod summary;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedEditorWorkspace {
    version: u8,
    unit_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    battalion_heading: Option<String>,
    pub(crate) report_date: String,
    structure_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    battalion_total: Option<bool>,
    authorized_strength: u32,
    blocks: Vec<ImportedBlock>,
    people_by_slot: BTreeMap<String, ImportedPerson>,
    #[serde(skip_serializing_if = "Option::is_none")]
    housing_locations: Option<Vec<String>>,
    warnings: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    summary_units: Option<Vec<summary::ImportedSummaryUnit>>,
}

impl ImportedEditorWorkspace {
    pub(crate) fn is_summary(&self) -> bool {
        self.summary_units.is_some()
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportedBlock {
    id: String,
    kind: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    battalion_unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    battalion_strength: Option<i64>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    crew_strip: String,
    position_name: String,
    slots: u32,
    status: String,
    uav_type: String,
    bro: String,
    work_sector: String,
    uav_name: String,
    crew_actual: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    readiness: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct ImportedPerson {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    exclude_from_counts: bool,
    block_id: String,
    position: String,
    rank: String,
    full_name: String,
    duties: String,
    location: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    housing_location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    attached_from: Option<String>,
    note: String,
}

#[derive(Debug, Clone, Copy)]
struct MergeRange {
    first_column: usize,
    last_column: usize,
    first_row: usize,
    last_row: usize,
}

#[derive(serde::Deserialize)]
struct Schema {
    headers: Vec<String>,
    locations: Vec<String>,
}

const CREW_STATUSES: [&str; 3] = ["Працюючий", "Формується", "Не активний"];
const UAV_TYPES: [&str; 7] = [
    "ФПВ",
    "ФПВ Перехоплювач",
    "Коптер",
    "Бомбер",
    "Літаковий Розвідувальний",
    "Літаковий Ударний",
    "НРК",
];

fn normalized(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn header_key(value: &str) -> String {
    value
        .chars()
        .filter(|value| value.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn cell(row: &SheetRow, column: usize) -> &Cell {
    static EMPTY: std::sync::OnceLock<Cell> = std::sync::OnceLock::new();
    row.cells
        .get(column)
        .unwrap_or_else(|| EMPTY.get_or_init(Cell::default))
}

fn value(row: &SheetRow, column: usize) -> String {
    cell(row, column).value.trim().to_string()
}

fn metadata_cell<'a>(
    rows: &'a [SheetRow],
    merges: &[MergeRange],
    row: &'a SheetRow,
    column: usize,
) -> &'a Cell {
    let stored = cell(row, column);
    if !stored.value.is_empty() || stored.has_formula {
        return stored;
    }
    merges
        .iter()
        .find(|merge| {
            merge.first_column == column
                && merge.last_column == column
                && merge.first_row < row.number
                && merge.last_row >= row.number
        })
        .and_then(|merge| rows.iter().find(|source| source.number == merge.first_row))
        .map_or(stored, |source| cell(source, column))
}

fn metadata_value(
    rows: &[SheetRow],
    merges: &[MergeRange],
    row: &SheetRow,
    column: usize,
) -> String {
    metadata_cell(rows, merges, row, column)
        .value
        .trim()
        .to_string()
}

fn xml_attribute(fragment: &str, name: &str) -> Option<String> {
    fragment
        .split_once(&format!("{name}=\""))?
        .1
        .split_once('"')
        .map(|(value, _)| {
            value
                .replace("&quot;", "\"")
                .replace("&amp;", "&")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
        })
}

fn archive_text(archive: &mut ZipArchive<File>, name: &str) -> Result<String, String> {
    let mut entry = archive
        .by_name(name)
        .map_err(|_| format!("XLSX не містить «{name}»."))?;
    if entry.size() > 20 * 1024 * 1024 {
        return Err("Внутрішній файл XLSX завеликий.".into());
    }
    let mut text = String::new();
    entry
        .read_to_string(&mut text)
        .map_err(|_| "Не вдалося прочитати XML у XLSX.".to_string())?;
    Ok(text.replace("<x:", "<").replace("</x:", "</"))
}

fn coordinate(value: &str) -> Option<(usize, usize)> {
    let letters = value
        .chars()
        .take_while(char::is_ascii_alphabetic)
        .collect::<String>();
    if letters.is_empty() {
        return None;
    }
    let column = letters.bytes().try_fold(0usize, |acc, letter| {
        acc.checked_mul(26)?
            .checked_add((letter.to_ascii_uppercase() - b'A' + 1) as usize)
    })?;
    let row = value.get(letters.len()..)?.parse::<usize>().ok()?;
    (row > 0).then_some((column - 1, row))
}

fn parse_merges(xml: &str) -> Vec<MergeRange> {
    xml.split("<mergeCell ")
        .skip(1)
        .filter_map(|raw| {
            let reference = xml_attribute(raw.split_once('>')?.0, "ref")?;
            let (first, last) = reference.split_once(':')?;
            let (first_column, first_row) = coordinate(first)?;
            let (last_column, last_row) = coordinate(last)?;
            (first_row <= last_row && first_column <= last_column).then_some(MergeRange {
                first_column,
                last_column,
                first_row,
                last_row,
            })
        })
        .collect()
}

fn read_merges(archive: &mut ZipArchive<File>) -> Result<Vec<MergeRange>, String> {
    let workbook = archive_text(archive, "xl/workbook.xml")?;
    let relationship_id = workbook
        .split("<sheet ")
        .skip(1)
        .filter_map(|item| item.split_once('>').map(|(opening, _)| opening))
        .find(|item| xml_attribute(item, "name").as_deref() == Some("БЧС"))
        .and_then(|item| xml_attribute(item, "r:id"))
        .ok_or_else(|| "Відсутній аркуш «БЧС».".to_string())?;
    let relationships = archive_text(archive, "xl/_rels/workbook.xml.rels")?;
    let relationship = relationships
        .split("<Relationship ")
        .skip(1)
        .filter_map(|item| item.split_once('>').map(|(opening, _)| opening))
        .find(|item| xml_attribute(item, "Id").as_deref() == Some(relationship_id.as_str()))
        .ok_or_else(|| "Відсутній внутрішній зв’язок аркуша БЧС.".to_string())?;
    if xml_attribute(relationship, "TargetMode").as_deref() == Some("External") {
        return Err("Зовнішні аркуші не підтримуються.".into());
    }
    let target = xml_attribute(relationship, "Target")
        .ok_or_else(|| "Не знайдено шлях аркуша БЧС.".to_string())?;
    let target = target.trim_start_matches('/');
    let path = if target.starts_with("xl/") {
        target.to_string()
    } else {
        format!("xl/{target}")
    };
    if !path.starts_with("xl/worksheets/") || path.contains("..") || path.contains('\\') {
        return Err("Некоректний внутрішній шлях аркуша XLSX.".into());
    }
    Ok(parse_merges(&archive_text(archive, &path)?))
}

fn parsed_count(raw: &str) -> Option<u32> {
    let number = raw.trim().parse::<f64>().ok()?;
    (number.is_finite() && (0.0..=20_000.0).contains(&number) && number.fract() == 0.0)
        .then_some(number as u32)
}

fn title_date(title: &str) -> Option<String> {
    for token in title.split(|character: char| !(character.is_ascii_digit() || character == '.')) {
        let parts = token.trim_matches('.').split('.').collect::<Vec<_>>();
        if parts.len() != 3 || parts[0].len() != 2 || parts[1].len() != 2 || parts[2].len() != 4 {
            continue;
        }
        let (Some(day), Some(month), Some(year)) = (
            parts[0].parse::<u32>().ok(),
            parts[1].parse::<u32>().ok(),
            parts[2].parse::<u32>().ok(),
        ) else {
            continue;
        };
        if !(2000..=9999).contains(&year) || !(1..=12).contains(&month) {
            continue;
        }
        let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
        let days = match month {
            2 if leap => 29,
            2 => 28,
            4 | 6 | 9 | 11 => 30,
            _ => 31,
        };
        if (1..=days).contains(&day) {
            return Some(format!("{year:04}-{month:02}-{day:02}"));
        }
    }
    None
}

fn canonical(raw: &str, allowed: &[&str]) -> String {
    allowed
        .iter()
        .find(|allowed| normalized(allowed) == normalized(raw))
        .map_or_else(|| raw.trim().to_string(), |allowed| (*allowed).to_string())
}

// Checking the entire group catches conflicting values if a crew's cells
// were unmerged in Excel. Never guess a choice from a cached formula.
fn crew_choice(
    group: &[&SheetRow],
    column: usize,
    label: &str,
    canonicalize: impl Fn(&str) -> Option<&'static str>,
    warnings: &mut Vec<String>,
) -> Option<String> {
    let mut result = None;
    for row in group {
        let input = cell(row, column);
        if !input.has_formula && input.value.trim().is_empty() {
            continue;
        }
        let choice = canonicalize(&input.value);
        if input.has_formula || choice.is_none() || (result.is_some() && result != choice) {
            push_warning(warnings, format!("Рядок {}. Не вдалося однозначно визначити «{label}» екіпажу. Вкажіть значення вручну.", row.number));
            return None;
        }
        result = choice;
    }
    result.map(str::to_owned)
}

fn crew_readiness(group: &[&SheetRow], warnings: &mut Vec<String>) -> Option<String> {
    crew_choice(
        group,
        CREW_READINESS_COLUMN,
        "БГ",
        |input| {
            CREW_READINESS
                .into_iter()
                .find(|item| normalized(item) == normalized(input))
        },
        warnings,
    )
}

fn block_kind(section: &str, is_crew: bool) -> &'static str {
    let section = normalized(section);
    if is_crew || section == "екіпаж" {
        "crew"
    } else if section.contains("управління рот") {
        "companyManagement"
    } else if section.contains("управління взвод") {
        "platoonManagement"
    } else if section.contains("збору") && section.contains("інформац") {
        "informationDepartment"
    } else if section.starts_with("відділення") {
        "department"
    } else if section == "прикомандировані" {
        "attached"
    } else if section == "оперативне підпорядкування" {
        "operationalSubordination"
    } else if section.contains("тимчас") && section.contains("тво") {
        "temporaryActing"
    } else if section.contains("тимчасово прибул") {
        "temporary"
    } else if section == "не розподілені" {
        "unassigned"
    } else if section.is_empty() || section == "інші" || section == "інші підрозділи"
    {
        "custom"
    } else {
        "independent"
    }
}

fn has_person_data(row: &SheetRow) -> bool {
    (BLOCK_COLUMNS..VISIBLE_COLUMNS).any(|column| {
        cell(row, column)
            .value
            .chars()
            .any(|c| !c.is_whitespace() && c != '\u{feff}')
    })
}

fn person_from_row(row: &SheetRow, block_id: &str) -> ImportedPerson {
    ImportedPerson {
        exclude_from_counts: false,
        block_id: block_id.to_string(),
        position: value(row, 11),
        rank: value(row, 12),
        full_name: crate::bcs_rules::format_full_name(&value(row, 13)),
        duties: value(row, 14),
        location: value(row, 15),
        housing_location: None,
        attached_from: None,
        note: value(row, 16),
    }
}

fn singleton(kind: &str) -> bool {
    matches!(kind, "companyManagement" | "platoonManagement" | "custom")
}

// An XLSX exported by the editor always starts with a single unit name (A6).
// Only an explicitly marked battalion may have additional full-width bars.
fn parent_headings(
    banners: &[&SheetRow],
    battalion: bool,
) -> Result<BTreeMap<usize, (String, i64)>, String> {
    let mut headings = BTreeMap::new();
    if !battalion && !banners.is_empty() {
        return Err(
            "Файл містить декілька блоків підрозділів. Імпортуйте окремий БЧС одного підрозділу."
                .into(),
        );
    }
    for row in banners {
        let parent = crate::bcs_rules::battalion_heading(row)?.ok_or_else(|| {
            format!(
                "Рядок {}. Відсутня службова позначка основного підрозділу батальйону.",
                row.number
            )
        })?;
        headings.insert(row.number, parent);
    }
    Ok(headings)
}

// Each child must belong to the parent shown directly above it. In older
// workbooks the parent was embedded in column A of the child instead.
fn battalion_block(
    group: &[&SheetRow],
    headings: &BTreeMap<usize, (String, i64)>,
    strengths: &mut HashMap<String, i64>,
) -> Result<(String, i64, String), String> {
    let anchor = group[0];
    let info = crate::bcs_rules::battalion_row(anchor)?;
    let caption = cell(anchor, 0);
    let section = cell(anchor, VISIBLE_COLUMNS);
    let marked = !headings.is_empty();
    if (marked
        && headings
            .range(..anchor.number)
            .next_back()
            .is_none_or(|(_, (parent, strength))| parent != &info.0 || strength != &info.1))
        || caption.has_formula
        || section.has_formula
        || !crate::bcs_rules::battalion_section_matches(
            &caption.value,
            &section.value,
            &info.0,
            marked,
        )
    {
        return Err(format!("Рядок {}. Назва або належність внутрішнього підрозділу не збігається з його заголовком.", anchor.number));
    }
    for row in &group[1..] {
        if crate::bcs_rules::battalion_row(row)? != info
            || cell(row, VISIBLE_COLUMNS).has_formula
            || cell(row, VISIBLE_COLUMNS).value != section.value
        {
            return Err(format!(
                "Рядок {}. Дані підрозділу батальйону всередині одного блоку не збігаються.",
                row.number
            ));
        }
    }
    if strengths
        .insert(info.0.clone(), info.1)
        .is_some_and(|strength| strength != info.1)
    {
        return Err(format!(
            "Рядок {}. Для одного підрозділу батальйону зазначено різну чисельність за штатом.",
            group[0].number
        ));
    }
    Ok(info)
}

fn push_warning(warnings: &mut Vec<String>, text: String) {
    if !warnings.contains(&text) {
        warnings.push(text);
    }
}

pub fn import_bcs_editor(path: String) -> Result<ImportedEditorWorkspace, String> {
    let path = Path::new(&path);
    if !path
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("xlsx"))
    {
        return Err("Для редактора оберіть файл БЧС з розширенням .xlsx.".into());
    }
    let metadata = path
        .metadata()
        .map_err(|_| "Не вдалося відкрити обраний файл БЧС.".to_string())?;
    if !metadata.is_file() || metadata.len() > xlsx::MAX_ARCHIVE_BYTES {
        return Err("Файл БЧС недоступний або перевищує 25 МБ.".into());
    }
    let file = File::open(path).map_err(|_| "Не вдалося прочитати файл БЧС.".to_string())?;
    let archive = ZipArchive::new(file)
        .map_err(|_| "Файл не є коректним XLSX або пошкоджений.".to_string())?;
    read_bcs_archive(archive)
}

pub(crate) fn read_bcs_archive(
    mut archive: ZipArchive<File>,
) -> Result<ImportedEditorWorkspace, String> {
    xlsx::validate_archive(&mut archive)?;
    let (rows, layout) = crate::bcs_settings::read(&mut archive)?;
    let merges = read_merges(&mut archive)?;
    let mut workspace = import_normalized(&rows, merges, layout)?;
    summary::restore_unit_strengths(&mut workspace, &mut archive);
    if let Some((locations, mut assignments)) =
        crate::bcs_locations::read_from_archive(&mut archive)?
    {
        // Only the roster can create cards. Never attach by row number or reuse
        // a status printed on the supplementary sheet.
        for person in workspace.people_by_slot.values_mut() {
            if !person.full_name.is_empty() {
                person.housing_location =
                    assignments.remove(&crate::bcs_rules::assignment_key(&person.full_name));
            }
        }
        if !assignments.is_empty() {
            push_warning(
                &mut workspace.warnings,
                format!(
                    "На аркуші «Локації» є ПІБ, яких немає в БЧС ({}). Ці записи пропущено.",
                    assignments.len()
                ),
            );
        }
        workspace.housing_locations = Some(locations);
    }
    Ok(workspace)
}

#[cfg(test)]
fn import_sheet(
    mut rows: Vec<SheetRow>,
    merges: Vec<MergeRange>,
) -> Result<ImportedEditorWorkspace, String> {
    let layout = crate::bcs_rules::normalize_bcs_columns(&mut rows);
    import_normalized(&rows, merges, layout)
}

fn import_normalized(
    rows: &[SheetRow],
    mut merges: Vec<MergeRange>,
    layout: crate::bcs_rules::ImportedColumns,
) -> Result<ImportedEditorWorkspace, String> {
    for range in &mut merges {
        range.first_column = layout.canonical(range.first_column);
        range.last_column = layout.canonical(range.last_column);
    }
    parse_workspace(rows, &merges)
}

fn parse_workspace(
    rows: &[SheetRow],
    merges: &[MergeRange],
) -> Result<ImportedEditorWorkspace, String> {
    let schema: Schema = serde_json::from_str(include_str!("../../src/shared/bcs-schema.json"))
        .map_err(|_| "Вбудована схема БЧС пошкоджена.".to_string())?;
    let semantic_kinds = rows
        .iter()
        .find(|row| row.number == 4)
        .is_some_and(|row| value(row, KIND_COLUMN) == "__BCS_KIND_V1");
    let header = rows.iter().find(|row| schema.headers.iter().enumerate().all(|(column, expected)| header_key(&cell(row, column).value) == header_key(expected)))
        .ok_or_else(|| "Не розпізнано таблицю БЧС. Потрібні всі 17 колонок стандартного БЧС або 16 колонок попередньої версії у початковому порядку.".to_string())?;
    let battalion = crate::bcs_rules::has_battalion_header(header)?;
    if battalion && !semantic_kinds {
        return Err("У БЧС батальйону відсутній службовий заголовок типів підрозділів.".into());
    }
    let title = rows
        .iter()
        .filter(|row| row.number < header.number)
        .flat_map(|row| &row.cells)
        .map(|cell| cell.value.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let is_summary = normalized(&title).starts_with("зведений бчс");
    let has_readiness = !cell(header, CREW_READINESS_COLUMN).has_formula
        && normalized(&value(header, CREW_READINESS_COLUMN)) == "бг";
    let first_cell = rows
        .first()
        .map(|row| cell(row, 0).value.as_str())
        .unwrap_or_default();
    if is_summary
        && (battalion
            || !semantic_kinds
            || cell(header, KIND_COLUMN).has_formula
            || !normalized(first_cell).starts_with("зведений бчс"))
    {
        return Err("Зведений БЧС не містить коректних службових позначок підрозділів. Сформуйте файл повторно у Summary.".into());
    }
    // Unit names and parent headings can contain unrelated dates. Prefer the
    // explicit report line in A1; retain bare dates in older unit workbooks.
    let date_line = first_cell
        .lines()
        .rfind(|line| normalized(line).starts_with("станом на "));
    let report_date = date_line
        .or_else(|| (!is_summary).then_some(title.as_str()))
        .and_then(title_date)
        .ok_or_else(|| {
            "Не вдалося визначити дату у заголовку БЧС (очікується ДД.ММ.РРРР).".to_string()
        })?;
    let summary_start = rows
        .iter()
        .find(|row| {
            row.number > header.number
                && (0..5).all(|column| value(row, column).is_empty())
                && [5, 6].iter().any(|column| {
                    let label = normalized(&value(row, *column));
                    label.starts_with("бчс")
                        || (is_summary && label.trim_end_matches(':') == "зведений бчс")
                })
                && matches!(
                    normalized(&value(row, 9)).as_str(),
                    "бчс по функціоналу:" | "бчс по функціоналу"
                )
                && normalized(&value(row, 12)) == "де знаходиться"
                && [11, 13, 14, 15, 16]
                    .iter()
                    .all(|column| value(row, *column).is_empty())
                && (!semantic_kinds || value(row, KIND_COLUMN).is_empty())
        })
        .map_or(usize::MAX, |row| row.number);
    let candidate_rows = rows
        .iter()
        .filter(|row| row.number > header.number && row.number < summary_start)
        .collect::<Vec<_>>();
    if candidate_rows
        .windows(2)
        .any(|rows| rows[0].number >= rows[1].number)
    {
        return Err("Номери рядків БЧС повторюються або порушено порядок рядків.".into());
    }
    // Origin is person-specific, even on merged crew rows. Only the marked
    // metadata is authoritative. A hand-written note must never change a role.
    let mut attachment_origins = BTreeMap::new();
    let mut excluded_rows = std::collections::HashSet::new();
    for row in &candidate_rows {
        if crate::bcs_rules::read_exclude_from_counts(header, row)? {
            excluded_rows.insert(row.number);
        }
        let origin = crate::bcs_rules::read_attachment_origin(header, row)?;
        if !origin.is_empty() {
            if crate::bcs_rules::assignment_key(&cell(row, 13).value).is_empty() {
                return Err(format!(
                    "Рядок {}. Зазначено підрозділ прикомандированого без ПІБ.",
                    row.number
                ));
            }
            attachment_origins.insert(row.number, origin);
        }
    }
    let banner_rows = candidate_rows
        .iter()
        .copied()
        .filter(|row| {
            !value(row, 0).is_empty()
                && (1..VISIBLE_COLUMNS).all(|column| value(row, column).is_empty())
                && merges.iter().any(|merge| {
                    merge.first_column == 0
                        && merge.last_column >= 15
                        && merge.first_row == row.number
                        && merge.last_row == row.number
                })
        })
        .collect::<Vec<_>>();
    let mut warnings = Vec::new();
    let mut summary = if is_summary {
        Some(summary::read_layout(
            header,
            first_cell,
            &candidate_rows,
            &banner_rows,
            &attachment_origins,
            merges,
            &mut warnings,
        )?)
    } else {
        None
    };
    let (unit_name, headings, banner_number) = if let Some(layout) = &summary {
        (layout.name.clone(), BTreeMap::new(), header.number)
    } else {
        let (banner, parent_banners) = banner_rows.split_first().ok_or_else(|| {
            "Не знайдено рядок з назвою підрозділу над особовим складом.".to_string()
        })?;
        if battalion
            && (banner.number != 6 || crate::bcs_rules::battalion_heading(banner)?.is_some())
        {
            return Err(
                "Не знайдено рядок з назвою батальйону перед основними підрозділами.".into(),
            );
        }
        let headings = parent_headings(parent_banners, battalion)?;
        if cell(banner, 0).has_formula {
            return Err(
                "Назва підрозділу задана формулою. Збережіть у цьому полі звичайний текст.".into(),
            );
        }
        (value(banner, 0), headings, banner.number)
    };
    let has_battalion_total = is_summary || !headings.is_empty();
    let battalion_heading = rows
        .iter()
        .find(|row| {
            row.number == 1
                && value(row, VISIBLE_COLUMNS) == crate::bcs_rules::BATTALION_HEADING_MARKER
        })
        .map(|row| value(row, VISIBLE_COLUMNS + 1));
    if battalion_heading.as_ref().is_some_and(|heading| {
        heading.chars().count() > 500 || heading.chars().any(char::is_control)
    }) {
        return Err("Некоректний старший підрозділ у заголовку БЧС.".into());
    }
    if unit_name.len() > 800 {
        return Err("Назва підрозділу перевищує допустиму довжину.".into());
    }
    let data_rows = candidate_rows
        .into_iter()
        .filter(|row| {
            row.number > banner_number
                && summary
                    .as_ref()
                    .is_none_or(|layout| layout.by_row.contains_key(&row.number))
        })
        .collect::<Vec<_>>();
    if data_rows.iter().any(|row| row.number > 30_000) {
        return Err("Таблиця БЧС містить забагато рядків.".into());
    }
    let authorized_strength = rows.iter().filter(|row| row.number >= summary_start).flat_map(|row| row.cells.iter().enumerate().map(move |(column, cell)| (row, column, cell)))
        .find(|(_, _, cell)| normalized(&cell.value) == "по штату")
        .and_then(|(row, column, _)| {
            let count = cell(row, column + 1);
            if count.has_formula {
                push_warning(&mut warnings, "«По штату» прочитано зі збереженого значення формули; формули під час імпорту не виконуються.".into());
            }
            parsed_count(&count.value).filter(|count| (battalion && !has_battalion_total) || *count > 0)
        });
    if (is_summary || battalion) && authorized_strength.is_none() {
        return Err("Не знайдено коректної чисельності за штатом у БЧС батальйону.".into());
    }
    let authorized_strength = authorized_strength.unwrap_or_else(|| {
        push_warning(
            &mut warnings,
            "Не знайдено коректної чисельності «По штату». Вкажіть її в параметрах підрозділу."
                .into(),
        );
        0
    });

    let mut groups: Vec<Vec<&SheetRow>> = Vec::new();
    let mut current_end = 0usize;
    for row in data_rows {
        if headings.contains_key(&row.number) {
            current_end = 0;
            continue;
        }
        if battalion && cell(row, 26).value.trim() == crate::bcs_rules::BATTALION_HEADING_MARKER {
            return Err(format!(
                "Рядок {}. Пошкоджено об’єднаний заголовок основного підрозділу.",
                row.number
            ));
        }
        let has_person = has_person_data(row);
        // A repeated or conflicting strip on an unmerged personnel row
        // belongs to its crew and must not start a new block.
        let has_block = !value(row, 0).is_empty()
            || (2..BLOCK_COLUMNS).any(|column| !value(row, column).is_empty());
        if let Some(layout) = &summary {
            if !has_block
                && (row.number > current_end
                    || groups.last().is_none_or(|group| {
                        layout.by_row[&group[0].number] != layout.by_row[&row.number]
                    }))
            {
                return Err(format!(
                    "Рядок {}. Немає початку блоку в межах цього підрозділу зведеного БЧС.",
                    row.number
                ));
            }
        }
        let merged_group = merges.iter().find(|merge| {
            merge.first_column == 0 && merge.last_column == 0 && merge.first_row == row.number
        });
        let merged_crew = merges.iter().find(|merge| {
            merge.first_column == 5
                && merge.last_column == 5
                && merge.first_row == row.number
                && !value(row, 5).is_empty()
        });
        let changed_identity = groups.last().is_some_and(|group| {
            let previous = group[0];
            (!value(row, 5).is_empty()
                && value(row, 5) != metadata_value(rows, merges, previous, 5))
                || (!value(row, 0).is_empty()
                    && normalized(&value(row, 0))
                        != normalized(&metadata_value(rows, merges, previous, 0)))
        });
        let start = (is_summary && has_block)
            || merged_crew.is_some()
            || merged_group.is_some()
            || changed_identity
            || (has_block && (groups.is_empty() || row.number > current_end));
        if start {
            let declared_end = parsed_count(&value(row, 7))
                .filter(|count| *count > 0 && *count <= 2_000)
                .map_or(row.number, |count| row.number + count as usize - 1);
            current_end = merged_crew
                .or(merged_group)
                .map_or(declared_end, |merge| merge.last_row);
            groups.push(vec![row]);
        } else if let Some(group) = groups.last_mut() {
            if row.number <= current_end || has_person {
                group.push(row);
            }
        } else if has_person {
            return Err(format!(
                "Рядок {}: дані людини не належать жодному структурному блоку.",
                row.number
            ));
        }
    }
    if groups.is_empty() {
        return Err("У файлі не знайдено структурних блоків особового складу.".into());
    }
    if groups.len() > 2_000 {
        return Err("У БЧС забагато структурних блоків (максимум 2 000).".into());
    }
    let mut blocks: Vec<ImportedBlock> = Vec::new();
    let mut people_by_slot = BTreeMap::new();
    let mut singleton_indices = HashMap::<_, usize>::new();
    let mut battalion_strengths = HashMap::new();
    let mut missing_locations = 0usize;
    let mut unknown_locations = 0usize;
    let mut incomplete_people = 0usize;
    let mut legacy_acting_notes = 0usize;
    let mut personnel_formula_cells = 0usize;
    let next_anchors = groups
        .iter()
        .skip(1)
        .map(|group| group[0].number)
        .collect::<Vec<_>>();
    for (group_index, group) in groups.into_iter().enumerate() {
        let anchor = group[0];
        let metadata = |column| metadata_value(rows, merges, anchor, column);
        let section = metadata(if battalion { VISIBLE_COLUMNS } else { 0 });
        let kind = if semantic_kinds {
            let stored_kind = value(anchor, KIND_COLUMN);
            let kind = crate::bcs_rules::validated_kind(&stored_kind).ok_or_else(|| {
                format!(
                    "Рядок {}: службовий тип підрозділу пошкоджено або не підтримується.",
                    anchor.number
                )
            })?;
            if group
                .iter()
                .any(|row| cell(row, KIND_COLUMN).has_formula || value(row, KIND_COLUMN) != kind)
            {
                return Err(format!(
                    "Рядок {}: службові типи всередині блоку не збігаються.",
                    anchor.number
                ));
            }
            kind.to_string()
        } else {
            block_kind(&section, !metadata(5).is_empty()).to_string()
        };
        let crew = kind == "crew";
        let source_index = summary.as_ref().map(|layout| layout.by_row[&anchor.number]);
        let (battalion_unit, battalion_strength, name) = if battalion {
            let (unit, strength, name) =
                battalion_block(&group, &headings, &mut battalion_strengths)?;
            (Some(unit), Some(strength), name)
        } else {
            let name = if crew {
                metadata(5)
            } else if section.is_empty() {
                "Інші".into()
            } else {
                section.clone()
            };
            if let (Some(layout), Some(index)) = (&summary, source_index) {
                (layout.units[index].battalion_unit.clone(), Some(0), name)
            } else {
                (None, None, name)
            }
        };
        let name = if name.is_empty() {
            push_warning(
                &mut warnings,
                format!(
                    "Рядок {}: назва екіпажу відсутня; встановіть її перед експортом.",
                    anchor.number
                ),
            );
            "Екіпаж".into()
        } else {
            name
        };
        if (0..BLOCK_COLUMNS)
            .filter(|column| !matches!(column, 1 | 6 | 7))
            .any(|column| metadata_cell(rows, merges, anchor, column).has_formula)
        {
            push_warning(&mut warnings, format!("Рядок {}: структурні поля містять формули. Перенесено лише збережені результати; формули не виконувалися. Перевірте дані блоку.", anchor.number));
        }
        if section.is_empty() && !crew {
            push_warning(&mut warnings, format!("Рядок {}: безіменний структурний блок збережено як «Інші»; усі його рядки перенесено.", anchor.number));
        }
        let crew_merge = merges.iter().find(|merge| {
            crew && merge.first_column == 5
                && merge.last_column == 5
                && merge.first_row == anchor.number
        });
        let section_merge = merges.iter().find(|merge| {
            merge.first_column == 0 && merge.last_column == 0 && merge.first_row == anchor.number
        });
        let merged_end = crew_merge
            .or(section_merge)
            .map_or(anchor.number, |merge| merge.last_row)
            .min(
                next_anchors
                    .get(group_index)
                    .map_or(usize::MAX, |next| next - 1),
            );
        if has_battalion_total && headings.range(anchor.number..=merged_end).next().is_some() {
            return Err(format!(
                "Рядок {}. Блок перекриває заголовок наступного підрозділу.",
                anchor.number
            ));
        }
        let physical_slots = group
            .last()
            .map_or(1, |row| row.number.max(merged_end) - anchor.number + 1);
        if physical_slots > 2_000 {
            return Err(format!(
                "Рядок {}: у блоці понад 2 000 місць.",
                anchor.number
            ));
        }
        let official_cell = metadata_cell(rows, merges, anchor, 7);
        let stated_slots = parsed_count(&official_cell.value);
        if official_cell.has_formula {
            push_warning(&mut warnings, format!("Рядок {}: «Кількість в/с» прочитано зі збереженого результату формули; формула не виконувалася.", anchor.number));
        }
        if stated_slots.is_none() {
            push_warning(&mut warnings, format!("Рядок {}: «Кількість в/с» не задано коректним числом; кількість місць визначено за рядками блоку ({}).", anchor.number, physical_slots));
        }
        let slots = stated_slots
            .unwrap_or(physical_slots as u32)
            .max(physical_slots as u32)
            .max(1);
        if slots > 2_000 {
            return Err(format!(
                "Рядок {}: у блоці понад 2 000 місць.",
                anchor.number
            ));
        }
        if stated_slots.is_some_and(|stated| stated != physical_slots as u32) {
            push_warning(&mut warnings, format!("Рядок {}: у «Кількість в/с» зазначено {}, фізичних рядків — {}. Збережено {} місць, жоден запис не відкинуто.", anchor.number, stated_slots.unwrap(), physical_slots, slots));
        }
        let actual = if crew {
            let count = metadata_cell(rows, merges, anchor, 6);
            if count.has_formula {
                push_warning(&mut warnings, format!("Рядок {}: фактичну чисельність прочитано зі збереженого результату формули; формула не виконувалася.", anchor.number));
            }
            parsed_count(&count.value).filter(|count| *count <= 2_000).unwrap_or_else(|| {
                push_warning(&mut warnings, format!("Рядок {}: фактична чисельність відсутня або некоректна. Залишено 0; вкажіть її вручну, вона не дорівнює автоматично кількості місць.", anchor.number));
                0
            })
        } else {
            0
        };
        let status = if crew {
            canonical(&metadata(8), &CREW_STATUSES)
        } else {
            String::new()
        };
        let uav_type = if crew {
            canonical(&metadata(10), &UAV_TYPES)
        } else {
            String::new()
        };
        if crew && !CREW_STATUSES.contains(&status.as_str()) {
            push_warning(&mut warnings, format!("Рядок {}: статус екіпажу не розпізнано. Початкове значення збережено; оберіть статус перед експортом.", anchor.number));
        }
        if crew && !UAV_TYPES.contains(&uav_type.as_str()) {
            push_warning(&mut warnings, format!("Рядок {}: тип БпАК не розпізнано. Початкове значення збережено; оберіть тип перед експортом.", anchor.number));
        }
        // Distinct unrecognized sources have no parent ID yet. Keep their
        // management blocks independent until the user maps each source.
        let singleton_key = (source_index, battalion_unit.clone(), kind.clone());
        let merge_index = singleton_indices.get(&singleton_key).copied();
        let (block_index, offset) = if let Some(index) = merge_index {
            let previous = &blocks[index];
            if previous.position_name != metadata(2)
                || previous.bro != metadata(3)
                || previous.work_sector != metadata(4)
                || previous.uav_name != metadata(9)
            {
                return Err(format!("Рядок {}: повторний блок «{}» має інші дані позиції або БпАК. Об’єднайте його в Excel перед імпортом, щоб не втратити ці дані.", anchor.number, previous.name));
            }
            let offset = blocks[index].slots;
            blocks[index].slots += slots;
            if blocks[index].slots > 2_000 {
                return Err(format!(
                    "Після об’єднання у блоці «{}» понад 2 000 місць.",
                    blocks[index].name
                ));
            }
            push_warning(
                &mut warnings,
                format!(
                    "Повторні блоки «{}» об’єднано в один; усі місця й записи збережено.",
                    blocks[index].name
                ),
            );
            (index, offset)
        } else {
            let index = blocks.len();
            let id = format!("imported-row-{}", anchor.number);
            if singleton(&kind) {
                singleton_indices.insert(singleton_key, index);
            }
            if let (Some(layout), Some(index)) = (&mut summary, source_index) {
                layout.units[index].block_ids.push(id.clone());
            }
            blocks.push(ImportedBlock {
                id,
                kind: kind.clone(),
                name,
                battalion_unit,
                battalion_strength,
                crew_strip: if crew {
                    crew_choice(
                        &group,
                        1,
                        "Смуга",
                        crate::bcs_rules::canonical_crew_strip,
                        &mut warnings,
                    )
                    .unwrap_or_default()
                } else {
                    String::new()
                },
                position_name: metadata(2),
                slots,
                status,
                uav_type,
                bro: metadata(3),
                work_sector: metadata(4),
                uav_name: metadata(9),
                crew_actual: actual,
                readiness: if crew && has_readiness {
                    crew_readiness(&group, &mut warnings)
                } else {
                    None
                },
            });
            (index, 0)
        };
        let id = &blocks[block_index].id;
        if people_by_slot.len() + slots as usize > 20_000 {
            return Err("БЧС містить понад 20 000 місць.".into());
        }
        for slot in 0..slots {
            let physical_row = anchor.number + slot as usize;
            // The workbook displays both records, but the editor and payments
            // share one card per person. Keep the sender's slot and block intact.
            let source = group
                .iter()
                .find(|row| row.number == physical_row)
                .filter(|_| {
                    summary
                        .as_ref()
                        .is_none_or(|layout| !layout.outgoing_rows.contains(&physical_row))
                });
            let mut person = source.map_or_else(
                || ImportedPerson {
                    block_id: id.clone(),
                    ..ImportedPerson::default()
                },
                |row| person_from_row(row, id),
            );
            if source.is_some_and(|row| has_person_data(row)) {
                if person.rank.is_empty()
                    || person.full_name.is_empty()
                    || person.location.is_empty()
                {
                    incomplete_people += 1;
                }
                if person.location.is_empty() {
                    missing_locations += 1;
                } else if let Some(location) = schema
                    .locations
                    .iter()
                    .find(|location| normalized(location) == normalized(&person.location))
                {
                    person.location.clone_from(location);
                } else {
                    unknown_locations += 1;
                }
            }
            if kind == "temporary"
                && !person.position.to_uppercase().contains("ТВО")
                && person.note.to_uppercase().contains("ТВО:")
            {
                legacy_acting_notes += 1;
            }
            if let Some(row) = source {
                person.exclude_from_counts = excluded_rows.contains(&row.number);
                if let Some(origin) = attachment_origins.remove(&row.number) {
                    if !matches!(kind.as_str(), "crew" | "attached") {
                        return Err(format!(
                            "Рядок {physical_row}. Прикомандирований має бути в екіпажі або в блоці «Прикомандировані»."
                        ));
                    }
                    person.note = crate::bcs_rules::manual_note(&person.note, &origin);
                    person.attached_from = Some(origin);
                } else if let Some(layout) = &summary {
                    if let Some(&sender) = layout.legacy_senders.get(&row.number) {
                        person.attached_from = Some(layout.units[sender].name.clone());
                    }
                }
                personnel_formula_cells += row
                    .cells
                    .iter()
                    .skip(BLOCK_COLUMNS)
                    .take(VISIBLE_COLUMNS - BLOCK_COLUMNS)
                    .filter(|cell| cell.has_formula)
                    .count();
            }
            people_by_slot.insert(format!("{id}:{}", offset + slot), person);
        }
    }
    if let Some(row) = attachment_origins.keys().next() {
        return Err(format!(
            "Рядок {row}. Не вдалося визначити місце прикомандированого у БЧС."
        ));
    }
    let has_company = blocks.iter().any(|block| block.kind == "companyManagement");
    let has_platoon = blocks.iter().any(|block| block.kind == "platoonManagement");
    let structure_type = if is_summary {
        summary::validate_total(rows, summary_start, &people_by_slot)?;
        "battalion"
    } else if battalion {
        if has_battalion_total && headings.len() != battalion_strengths.len() {
            return Err(
                "Виявлено порожній або повторний заголовок основного підрозділу батальйону.".into(),
            );
        }
        if !has_battalion_total
            && battalion_strengths.values().sum::<i64>() != i64::from(authorized_strength)
        {
            return Err("Загальна чисельність за штатом не збігається із сумою основних підрозділів батальйону.".into());
        }
        "battalion"
    } else if has_company {
        "company"
    } else if has_platoon || normalized(&unit_name).contains("взвод") {
        "platoon"
    } else {
        "company"
    };
    let management = if structure_type == "company" {
        ("companyManagement", "Управління роти")
    } else {
        ("platoonManagement", "Управління взводу")
    };
    if structure_type != "battalion" && !blocks.iter().any(|block| block.kind == management.0) {
        let id = "imported-required-management".to_string();
        blocks.push(ImportedBlock {
            id: id.clone(),
            kind: management.0.into(),
            name: management.1.into(),
            battalion_unit: None,
            battalion_strength: None,
            crew_strip: String::new(),
            position_name: String::new(),
            slots: 1,
            status: String::new(),
            uav_type: String::new(),
            bro: String::new(),
            work_sector: String::new(),
            uav_name: String::new(),
            crew_actual: 0,
            readiness: None,
        });
        people_by_slot.insert(
            format!("{id}:0"),
            ImportedPerson {
                block_id: id,
                ..ImportedPerson::default()
            },
        );
        push_warning(&mut warnings, format!("У джерелі немає обов’язкового блоку «{}». Додано одне порожнє місце; заповніть або уточніть структуру перед експортом.", management.1));
    }
    if blocks
        .iter()
        .map(|block| block.slots as usize)
        .sum::<usize>()
        > 20_000
    {
        return Err("БЧС містить понад 20 000 місць.".into());
    }
    if missing_locations > 0 {
        warnings.push(format!("У {missing_locations} місцях відсутнє «Де знаходиться». Порожні значення збережено; заповніть їх перед експортом."));
    }
    if unknown_locations > 0 {
        warnings.push(format!("У {unknown_locations} місцях значення «Де знаходиться» відсутнє в чинному списку (зокрема старі об’єднані значення). Початковий текст збережено; оберіть відповідне значення перед експортом."));
    }
    if incomplete_people > 0 {
        warnings.push(format!("У {incomplete_people} місцях бракує мінімальних даних: звання, ПІБ або місця перебування. Імпорт збережено як чернетку; експорт стане доступним після заповнення."));
    }
    if legacy_acting_notes > 0 {
        warnings.push(format!("У {legacy_acting_notes} тимчасово прибулих ТВО вказано лише в примітці. Примітку збережено; для врахування ТВО у статистиці перенесіть запис у блок «Тимчасові з ТВО» або вкажіть ТВО в посаді."));
    }
    if personnel_formula_cells > 0 {
        warnings.push(format!("У персональних полях знайдено {personnel_formula_cells} формул. Перенесено лише їх збережені результати (або порожнє значення); формули не виконувалися. Перевірте ці поля."));
    }
    Ok(ImportedEditorWorkspace {
        version: 1,
        unit_name,
        battalion_heading,
        report_date,
        structure_type: structure_type.into(),
        battalion_total: has_battalion_total.then_some(true),
        authorized_strength,
        blocks,
        people_by_slot,
        housing_locations: None,
        warnings,
        summary_units: summary.map(|layout| layout.units),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(number: usize, values: &[(usize, &str)]) -> SheetRow {
        let mut cells = vec![Cell::default(); 16];
        for &(index, value) in values {
            cells[index].value = value.into();
        }
        SheetRow { number, cells }
    }

    fn import_legacy(
        rows: &[SheetRow],
        merges: &[MergeRange],
    ) -> Result<ImportedEditorWorkspace, String> {
        import_sheet(rows.to_vec(), merges.to_vec())
    }

    #[test]
    fn only_marked_literal_metadata_excludes_a_named_person() {
        use crate::bcs_rules::{
            read_exclude_from_counts, EXCLUDE_FROM_COUNTS_COLUMN as flag,
            EXCLUDE_FROM_COUNTS_MARKER,
        };
        let mut header = row(4, &[]);
        let mut person = row(7, &[(13, "ТЕСТ Іван"), (15, "ПУ")]);
        header.cells.resize(flag + 1, Cell::default());
        person.cells.resize(flag + 1, Cell::default());
        person.cells[flag].value = "1".into();
        assert!(!read_exclude_from_counts(&header, &person).unwrap());
        header.cells[flag].value = EXCLUDE_FROM_COUNTS_MARKER.into();
        assert!(read_exclude_from_counts(&header, &person).unwrap());
        person.cells[flag].has_formula = true;
        assert!(read_exclude_from_counts(&header, &person).is_err());
        person.cells[flag].has_formula = false;
        person.cells[flag].value = "так".into();
        assert!(read_exclude_from_counts(&header, &person).is_err());
        person.cells[flag].value = "1".into();
        person.cells[13].value.clear();
        assert!(read_exclude_from_counts(&header, &person).is_err());
        person.cells[flag].value.clear();
        assert!(!read_exclude_from_counts(&header, &person).unwrap());
    }

    fn fixture() -> (Vec<SheetRow>, Vec<MergeRange>) {
        let schema: Schema =
            serde_json::from_str(include_str!("../../src/shared/bcs-schema.json")).unwrap();
        let mut rows = vec![
            row(
                1,
                &[(0, "БЧС\n1 РУБАК\nстаном на 08:00 год 08.10.2026 року")],
            ),
            row(4, &[]),
        ];
        for (column, header) in schema
            .headers
            .iter()
            .filter(|h| h.as_str() != "Смуга")
            .enumerate()
        {
            rows[1].cells[column].value.clone_from(header);
        }
        rows.extend([
            row(6, &[(0, "1 РУБАК")]),
            row(
                7,
                &[
                    (0, "Екіпаж"),
                    (1, "ПОЗИЦІЯ А"),
                    (2, "БРО-01"),
                    (3, "СЕКТОР А"),
                    (4, "ЕКІПАЖ А"),
                    (5, "3"),
                    (6, "2"),
                    (7, "Працюючий"),
                    (8, "БпАК А"),
                    (9, "ФПВ"),
                    (10, "Командир"),
                    (11, "сержант"),
                    (12, "ТЕСТОВИЙ Один"),
                    (13, "Обов’язки один"),
                    (14, "На позиції"),
                    (15, "Примітка один"),
                ],
            ),
            row(
                8,
                &[
                    (10, "Оператор"),
                    (11, "солдат"),
                    (12, "ТЕСТОВИЙ Два"),
                    (14, "ВІДП"),
                    (15, "Примітка два"),
                ],
            ),
            row(
                9,
                &[
                    (0, "Управління роти"),
                    (6, "1"),
                    (10, "Командир роти"),
                    (11, "капітан"),
                    (12, "ТЕСТОВИЙ Три"),
                    (14, "ПУ"),
                ],
            ),
            row(
                10,
                &[
                    (6, "2"),
                    (10, "Оператор"),
                    (11, "солдат"),
                    (12, "ТЕСТОВИЙ Чотири"),
                    (14, "Реко та облаштування"),
                ],
            ),
            row(
                11,
                &[(10, "Механік"), (11, "солдат"), (12, "ТЕСТОВИЙ Лук’ян")],
            ),
            row(
                12,
                &[
                    (0, "Тимчасово прибулі"),
                    (6, "1"),
                    (10, "Механік"),
                    (11, "солдат"),
                    (12, "ТЕСТОВИЙ Шість"),
                    (14, "ШТАБ"),
                    (15, "ТВО: тестова посада"),
                ],
            ),
            row(
                15,
                &[
                    (4, "БЧС 1 РУБАК:"),
                    (8, "БЧС по функціоналу:"),
                    (11, "Де знаходиться"),
                ],
            ),
            row(16, &[(4, "По штату"), (5, "13")]),
        ]);
        let merges = parse_merges("<mergeCells><mergeCell ref=\"A6:P6\"/><mergeCell ref=\"A7:A8\"/><mergeCell ref=\"A10:A11\"/></mergeCells>");
        (rows, merges)
    }

    #[test]
    fn imports_crew_strip_only_from_column_b_and_only_for_crews() {
        let (mut rows, _) = fixture();
        rows[3].cells[2].value = "119 обр ТрО".into();
        for row in rows.iter_mut().skip(1) {
            row.cells.insert(1, Cell::default());
        }
        rows[1].cells[1].value = "Смуга".into();
        rows[5].cells[1].value = "4 прикз".into(); // Non-crew
        let merges = parse_merges(
            r#"<mergeCells><mergeCell ref="A6:Q6"/><mergeCell ref="A7:A8"/><mergeCell ref="A10:A11"/></mergeCells>"#,
        );
        for strip in [
            "119 обр ТрО",
            "115 обр ТрО",
            "105 обр ТрО",
            "4 прикз",
            "22 ОМБр",
        ] {
            rows[3].cells[1].value = strip.to_uppercase();
            let workspace = import_sheet(rows.clone(), merges.clone()).unwrap();
            let json = serde_json::to_value(&workspace).unwrap();
            assert_eq!(json["blocks"][0]["crewStrip"], strip);
            assert!(json["blocks"][1].get("crewStrip").is_none());
            let block = &workspace.blocks[0];
            assert_eq!(block.bro, "119 обр ТрО");
            assert_eq!(block.work_sector, "СЕКТОР А");
            assert_eq!(block.position_name, "ПОЗИЦІЯ А");
        }
        rows[3].cells[1].value.clear();
        let empty = import_sheet(rows.clone(), merges.clone()).unwrap();
        assert!(empty.blocks[0].crew_strip.is_empty());
        for (first, last, formula) in [
            ("4 прикз", "22 ОМБр", false),
            ("", "невідомо", false),
            ("", "115 обр ТрО", true),
        ] {
            rows[3].cells[1].value = first.into();
            rows[4].cells[1].value = last.into();
            rows[4].cells[1].has_formula = formula;
            let workspace = import_sheet(rows.clone(), merges.clone()).unwrap();
            assert!(workspace.blocks[0].crew_strip.is_empty());
            assert_eq!(workspace.blocks[0].slots, 2);
            assert!(workspace.warnings.iter().any(|w| w.contains("«Смуга»")));
        }
    }

    #[test]
    fn legacy_crew_has_no_strip_even_if_bro_matches_and_readiness_is_preserved() {
        let (mut rows, merges) = fixture();
        rows[3].cells[2].value = "115 обр ТрО".into();
        rows[0].cells.resize(18, Cell::default());
        rows[0].cells[16].value = crate::bcs_rules::BATTALION_HEADING_MARKER.into();
        rows[0].cells[17].value = "Тестовий підрозділ".into();
        for index in [1, 3] {
            rows[index].cells.resize(36, Cell::default());
            rows[index].cells[35].value = "БГ".into();
        }
        let workspace = import_sheet(rows, merges).unwrap();
        let block = &workspace.blocks[0];
        assert!(serde_json::to_value(block)
            .unwrap()
            .get("crewStrip")
            .is_none());
        assert_eq!(block.bro, "115 обр ТрО");
        assert_eq!(block.readiness.as_deref(), Some("БГ"));
        assert_eq!(
            workspace.battalion_heading.as_deref(),
            Some("Тестовий підрозділ")
        );
    }

    #[test]
    fn never_guess_readiness_from_conflicting_unknown_or_formula_cells() {
        let mut first = row(7, &[]);
        first
            .cells
            .resize(CREW_READINESS_COLUMN + 1, Cell::default());
        first.cells[CREW_READINESS_COLUMN].value = "  НЕ  бг ".into();
        let mut last = first.clone();
        last.number = 8;
        let mut warnings = Vec::new();
        assert_eq!(
            crew_readiness(&[&first, &last], &mut warnings).as_deref(),
            Some("Не БГ")
        );
        assert!(warnings.is_empty());
        for (text, formula) in [("БГ", false), ("?", false), ("Не БГ", true), ("", true)] {
            warnings.clear();
            last.cells[CREW_READINESS_COLUMN].value = text.into();
            last.cells[CREW_READINESS_COLUMN].has_formula = formula;
            assert!(crew_readiness(&[&first, &last], &mut warnings).is_none());
            assert_eq!(warnings.len(), 1);
        }
    }

    #[test]
    fn keeps_all_personnel_fields_blocks_and_independent_actual_count() {
        let (rows, merges) = fixture();
        let workspace = import_legacy(&rows, &merges).unwrap();
        let json = serde_json::to_value(&workspace).unwrap();
        assert!(json.get("battalionTotal").is_none());
        assert!(json["blocks"][0].get("battalionUnit").is_none());
        assert!(json["blocks"][0].get("battalionStrength").is_none());
        assert_eq!(workspace.unit_name, "1 РУБАК");
        assert_eq!(workspace.report_date, "2026-10-08");
        assert_eq!(workspace.authorized_strength, 13);
        assert_eq!(workspace.structure_type, "company");
        assert_eq!(
            workspace
                .blocks
                .iter()
                .map(|block| block.kind.as_str())
                .collect::<Vec<_>>(),
            ["crew", "companyManagement", "custom", "temporary"]
        );
        assert_eq!(
            workspace
                .blocks
                .iter()
                .map(|block| block.slots)
                .sum::<u32>(),
            6
        );
        assert_eq!(workspace.blocks[0].crew_actual, 3);
        assert_eq!(workspace.blocks[0].slots, 2);
        assert_eq!(workspace.blocks[2].name, "Інші");
        assert_eq!(workspace.blocks[0].position_name, "ПОЗИЦІЯ А");
        assert_eq!(workspace.blocks[0].uav_name, "БпАК А");
        assert_eq!(
            workspace.people_by_slot["imported-row-7:0"],
            ImportedPerson {
                exclude_from_counts: false,
                block_id: "imported-row-7".into(),
                position: "Командир".into(),
                rank: "сержант".into(),
                full_name: "ТЕСТОВИЙ Один".into(),
                duties: "Обов’язки один".into(),
                location: "На позиції".into(),
                housing_location: None,
                attached_from: None,
                note: "Примітка один".into(),
            }
        );
        assert_eq!(workspace.people_by_slot["imported-row-10:1"].location, "");
        assert_eq!(
            workspace.people_by_slot["imported-row-10:0"].location,
            "Реко та облаштування"
        );
        assert!(workspace
            .warnings
            .iter()
            .any(|warning| warning.contains("безіменний")));
        assert!(workspace
            .warnings
            .iter()
            .any(|warning| warning.contains("У 1 місцях відсутнє")));
        assert!(workspace
            .warnings
            .iter()
            .any(|warning| warning.contains("У 1 місцях значення")));
        assert!(workspace
            .warnings
            .iter()
            .any(|warning| warning.contains("ТВО вказано лише в примітці")));
        let json = serde_json::to_value(&workspace).unwrap();
        assert_eq!(
            json["peopleBySlot"]["imported-row-7:0"]["blockId"],
            "imported-row-7"
        );
        assert!(json.get("unitName").is_some());
    }

    #[test]
    fn duplicate_singletons_combine_all_people_and_unknown_values_stay_visible() {
        let (mut rows, merges) = fixture();
        rows.insert(
            9,
            row(
                13,
                &[
                    (0, "Управління роти"),
                    (6, "1"),
                    (11, "солдат"),
                    (12, "ТЕСТОВИЙ Сім"),
                    (14, "Новий стан"),
                ],
            ),
        );
        rows[3].cells[7].value = "Невідомий статус".into();
        rows[3].cells[9].value = "Новий БпАК".into();
        let workspace = import_legacy(&rows, &merges).unwrap();
        assert_eq!(workspace.blocks.len(), 4);
        assert_eq!(workspace.blocks[1].slots, 2);
        assert_eq!(workspace.people_by_slot.len(), 7);
        assert_eq!(
            workspace.people_by_slot["imported-row-9:1"].full_name,
            "ТЕСТОВИЙ Сім"
        );
        assert_eq!(workspace.blocks[0].status, "Невідомий статус");
        assert_eq!(workspace.blocks[0].uav_type, "Новий БпАК");
        assert!(workspace
            .warnings
            .iter()
            .any(|warning| warning.contains("Повторні блоки")));
        assert!(workspace
            .warnings
            .iter()
            .any(|warning| warning.contains("статус екіпажу не розпізнано")));
    }

    #[test]
    fn expands_shared_merged_position_and_category_for_multiple_crews() {
        let (mut rows, _) = fixture();
        for row in &mut rows {
            if row.number >= 9 {
                row.number += 2;
            }
        }
        rows.insert(
            5,
            row(
                9,
                &[
                    (4, "ЕКІПАЖ Б"),
                    (5, "2"),
                    (6, "2"),
                    (7, "Працюючий"),
                    (8, "БпАК Б"),
                    (9, "Коптер"),
                    (10, "Оператор"),
                    (11, "солдат"),
                    (12, "ТЕСТОВИЙ Вісім"),
                    (14, "На позиції"),
                ],
            ),
        );
        rows.insert(
            6,
            row(
                10,
                &[
                    (10, "Механік"),
                    (11, "солдат"),
                    (12, "ТЕСТОВИЙ Дев’ять"),
                    (14, "ПУ"),
                ],
            ),
        );
        let merges = parse_merges("<mergeCells><mergeCell ref=\"A6:P6\"/><mergeCell ref=\"A7:A10\"/><mergeCell ref=\"B7:B10\"/><mergeCell ref=\"C7:C10\"/><mergeCell ref=\"D7:D10\"/><mergeCell ref=\"E7:E8\"/><mergeCell ref=\"E9:E10\"/><mergeCell ref=\"A12:A13\"/></mergeCells>");
        let imported = import_legacy(&rows, &merges).unwrap();
        assert_eq!(imported.blocks.len(), 5);
        assert_eq!(imported.blocks[0].slots, 2);
        assert_eq!(imported.blocks[1].slots, 2);
        assert_eq!(imported.blocks[1].name, "ЕКІПАЖ Б");
        assert_eq!(imported.blocks[1].kind, "crew");
        assert_eq!(imported.blocks[1].position_name, "ПОЗИЦІЯ А");
        assert_eq!(imported.blocks[1].bro, "БРО-01");
        assert_eq!(imported.blocks[1].work_sector, "СЕКТОР А");
        assert_eq!(imported.people_by_slot.len(), 8);
        assert_eq!(
            imported.people_by_slot["imported-row-9:1"].full_name,
            "ТЕСТОВИЙ Дев’ять"
        );
    }

    #[test]
    fn never_truncates_rows_when_stated_official_count_is_smaller() {
        let (mut rows, merges) = fixture();
        rows[3].cells[6].value = "1".into();
        rows[3].cells[5].has_formula = true;
        rows[3].cells[5].value.clear();
        let workspace = import_legacy(&rows, &merges).unwrap();
        assert_eq!(workspace.blocks[0].slots, 2);
        assert_eq!(workspace.blocks[0].crew_actual, 0);
        assert_eq!(
            workspace.people_by_slot["imported-row-7:1"].full_name,
            "ТЕСТОВИЙ Два"
        );
        assert!(workspace
            .warnings
            .iter()
            .any(|warning| warning.contains("жоден запис не відкинуто")));
        assert!(workspace
            .warnings
            .iter()
            .any(|warning| warning.contains("вона не дорівнює автоматично кількості місць")));
    }

    #[test]
    fn keeps_empty_physical_slots_and_cached_formulas_without_evaluating_them() {
        let (mut rows, mut merges) = fixture();
        rows[3].cells[6].has_formula = true;
        rows[3].cells[6].value = "3".into();
        rows[3].cells[5].has_formula = true;
        rows[3].cells[5].value = "7".into();
        rows[3].cells[15].has_formula = true;
        rows[3].cells[15].value = "Збережений текст".into();
        rows[4].cells[12].has_formula = true;
        rows[4].cells[12].value.clear();
        merges.push(MergeRange {
            first_column: 0,
            last_column: 0,
            first_row: 7,
            last_row: 8,
        });
        let workspace = import_legacy(&rows, &merges).unwrap();
        assert_eq!(workspace.blocks[0].slots, 3);
        assert_eq!(workspace.blocks[0].crew_actual, 7);
        assert_eq!(
            workspace.people_by_slot["imported-row-7:0"].note,
            "Збережений текст"
        );
        assert_eq!(workspace.people_by_slot["imported-row-7:1"].full_name, "");
        assert_eq!(
            workspace.people_by_slot["imported-row-7:2"],
            ImportedPerson {
                exclude_from_counts: false,
                block_id: "imported-row-7".into(),
                ..ImportedPerson::default()
            }
        );
        assert!(workspace
            .warnings
            .iter()
            .any(|warning| warning.contains("2 формул")));
    }

    #[test]
    fn rejects_macros_before_reading_workbook_and_checks_real_calendar_dates() {
        use std::io::Write;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("macro.xlsx");
        let mut archive = zip::ZipWriter::new(File::create(&path).unwrap());
        archive
            .start_file(
                "xl/vbaProject.bin",
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
        archive.write_all(b"untrusted macro").unwrap();
        archive.finish().unwrap();
        assert!(import_bcs_editor(path.to_string_lossy().into_owned())
            .unwrap_err()
            .contains("макросами"));
        assert_eq!(title_date("29.02.2024"), Some("2024-02-29".into()));
        assert_eq!(title_date("29.02.2025"), None);
        assert_eq!(title_date("31.04.2026"), None);
    }

    #[test]
    fn uses_the_report_date_even_with_dates_in_the_unit_name() {
        let (mut rows, merges) = fixture();
        rows[0].cells[0].value =
            "БЧС\nГрупа 01.01.2026\nстаном на 08:00 год 14.12.2026 року".into();
        assert_eq!(
            import_legacy(&rows, &merges).unwrap().report_date,
            "2026-12-14"
        );
        rows[0].cells[0].value =
            "БЧС\nГрупа 01.01.2026\nстаном на 08:00 год 31.11.2026 року".into();
        assert!(import_legacy(&rows, &merges).unwrap_err().contains("дату"));
    }

    #[test]
    fn missing_required_management_gets_one_explicit_empty_slot() {
        let (mut rows, merges) = fixture();
        rows[5].cells[0].value = "Відділення тест".into();
        let workspace = import_legacy(&rows, &merges).unwrap();
        assert_eq!(workspace.blocks.last().unwrap().kind, "companyManagement");
        assert_eq!(
            workspace.people_by_slot["imported-required-management:0"].full_name,
            ""
        );
        assert!(workspace
            .warnings
            .iter()
            .any(|warning| warning.contains("Додано одне порожнє місце")));
    }

    #[test]
    fn rejects_unmarked_summary_and_unsupported_headers() {
        let (mut rows, merges) = fixture();
        rows[0].cells[0].value.insert_str(0, "Зведений ");
        assert!(import_legacy(&rows, &merges)
            .unwrap_err()
            .contains("Зведений БЧС"));
        rows[0].cells[0].value = "БЧС 08.10.2026".into();
        rows.insert(10, row(14, &[(0, "2 РУБАК")]));
        let mut with_second_banner = merges.clone();
        with_second_banner.push(MergeRange {
            first_column: 0,
            last_column: 15,
            first_row: 14,
            last_row: 14,
        });
        assert!(import_legacy(&rows, &with_second_banner)
            .unwrap_err()
            .contains("декілька блоків"));
        rows[1].cells[12].value = "Непідтримувана колонка".into();
        assert!(import_legacy(&rows, &merges)
            .unwrap_err()
            .contains("16 колонок"));
    }

    #[test]
    fn exports_and_reimports_complete_fixture_without_losing_personal_fields() {
        let (mut rows, merges) = fixture();
        rows[6].cells[14].value = "Реко".into();
        rows[7].cells[14].value = "ОХ".into();
        let mut imported = import_legacy(&rows, &merges).unwrap();
        imported.blocks[0].crew_strip = "105 обр ТрО".into();
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("roundtrip.xlsx");
        let mut people = Vec::new();
        for block in &imported.blocks {
            for slot in 0..block.slots {
                people.push(
                    serde_json::to_value(&imported.people_by_slot[&format!("{}:{slot}", block.id)])
                        .unwrap(),
                );
            }
        }
        let request: crate::generator::FilledBcsRequest = serde_json::from_value(json!({
            "unitName": imported.unit_name, "reportDate":"08.10.2026", "structureType":imported.structure_type, "authorizedStrength": imported.authorized_strength,
            "blocks":imported.blocks, "people":people, "outputPath":path.to_str().unwrap(),
        })).unwrap();
        crate::generator::export_filled(request).unwrap();
        let reimported = import_bcs_editor(path.to_string_lossy().into_owned()).unwrap();
        assert_eq!(reimported.blocks.len(), imported.blocks.len());
        assert_eq!(reimported.blocks[0].slots, 2);
        assert_eq!(reimported.blocks[0].crew_actual, 3);
        assert_eq!(reimported.blocks[0].crew_strip, "105 обр ТрО");
        assert_eq!(reimported.blocks[0].bro, "БРО-01");
        assert_eq!(reimported.blocks[0].work_sector, "СЕКТОР А");
        assert_eq!(
            reimported.people_by_slot.len(),
            imported.people_by_slot.len()
        );
        let without_id = |person: &ImportedPerson| {
            let mut copy = person.clone();
            copy.block_id.clear();
            copy
        };
        let original_people = imported
            .blocks
            .iter()
            .flat_map(|block| {
                (0..block.slots).map(|slot| {
                    without_id(&imported.people_by_slot[&format!("{}:{slot}", block.id)])
                })
            })
            .collect::<Vec<_>>();
        let restored_people = reimported
            .blocks
            .iter()
            .flat_map(|block| {
                (0..block.slots).map(|slot| {
                    without_id(&reimported.people_by_slot[&format!("{}:{slot}", block.id)])
                })
            })
            .collect::<Vec<_>>();
        assert_eq!(original_people, restored_people);
    }

    #[test]
    fn preserves_each_attachment_and_removes_only_generated_notes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("attachments.xlsx");
        let request = serde_json::from_value(json!({
            "unitName":"Тестова рота", "reportDate":"14.12.2026",
            "structureType":"company", "authorizedStrength":4, "outputPath":path,
            "blocks":[
                {"id":"m","kind":"companyManagement","name":"Управління роти","slots":1},
                {"id":"c","kind":"crew","name":"Тест","slots":2,"status":"Формується","uavType":"ФПВ","crewActual":1},
                {"id":"a","kind":"attached","name":"Прикомандировані","slots":1}
            ],
            "people":[
                {"blockId":"m"},
                {"blockId":"c","fullName":"ТЕСТ Перший","rank":"солдат","location":"ПУ","note":"Прикомандирований з групи Б"},
                {"blockId":"c","fullName":"ТЕСТ Другий","rank":"солдат","location":"ПУ","attachedFrom":"групи Б","note":"Залишити"},
                {"blockId":"a","fullName":"ТЕСТ Третій","rank":"солдат","location":"ПУ","attachedFrom":"групи В"}
            ]
        })).unwrap();
        crate::generator::export_filled(request).unwrap();
        let restored = import_bcs_editor(path.to_string_lossy().into_owned()).unwrap();
        let people = serde_json::to_value(restored.people_by_slot).unwrap();
        let card = |kind: &str, slot: usize| {
            let block = restored.blocks.iter().find(|b| b.kind == kind).unwrap();
            &people[format!("{}:{slot}", block.id)]
        };
        assert!(card("crew", 0).get("attachedFrom").is_none());
        assert_eq!(card("crew", 0)["note"], "Прикомандирований з групи Б");
        assert_eq!(card("crew", 1)["attachedFrom"], "групи Б");
        assert_eq!(card("crew", 1)["note"], "Залишити");
        assert_eq!(card("attached", 0)["attachedFrom"], "групи В");
        assert_eq!(card("attached", 0)["note"], "");

        let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
        let mut rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
        let merges = read_merges(&mut archive).unwrap();
        let column = crate::bcs_rules::ATTACHED_FROM_COLUMN;
        let receiver = rows
            .iter()
            .position(|r| value(r, 13) == "ТЕСТ Другий")
            .unwrap();
        rows[receiver].cells[column].has_formula = true;
        assert!(import_sheet(rows.clone(), merges.clone()).is_err());
        rows[receiver].cells[column].has_formula = false;
        rows[receiver].cells[13].value.clear();
        assert!(import_sheet(rows, merges).unwrap_err().contains("без ПІБ"));
    }

    #[test]
    fn editor_restores_housing_by_person_without_changing_daily_status() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("housing.xlsx");
        let request = serde_json::from_value(json!({
            "unitName":"Тестова рота", "reportDate":"14.12.2026",
            "structureType":"company", "authorizedStrength":3, "outputPath":path,
            "blocks":[{"id":"m","kind":"companyManagement","name":"Управління роти","slots":3}],
            "housingLocations":["Перша", "Порожня", "Друга"],
            "people":[
                {"blockId":"m","fullName":"ТЕСТОВИЙ Перший","rank":"солдат","location":"ВІДП","housingLocation":"Друга"},
                {"blockId":"m","fullName":"ТЕСТОВИЙ Другий","rank":"солдат","location":"ПУ"},
                {"blockId":"m","fullName":"ТЕСТОВИЙ Третій","rank":"солдат","location":"На позиції","housingLocation":"Перша"}
            ]
        })).unwrap();
        crate::generator::export_filled(request).unwrap();
        let restored = import_bcs_editor(path.to_string_lossy().into_owned()).unwrap();
        let json = serde_json::to_value(restored).unwrap();
        assert_eq!(
            json["housingLocations"],
            json!(["Перша", "Порожня", "Друга"])
        );
        let people = &json["peopleBySlot"];
        assert_eq!(people["imported-row-7:0"]["housingLocation"], "Друга");
        assert_eq!(people["imported-row-7:0"]["location"], "ВІДП");
        assert!(people["imported-row-7:1"].get("housingLocation").is_none());
        assert_eq!(people["imported-row-7:2"]["housingLocation"], "Перша");
        assert_eq!(people["imported-row-7:2"]["location"], "На позиції");
    }

    #[test]
    fn battalion_xlsx_preserves_parents_child_names_and_independent_management_blocks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("battalion.xlsx");
        let people = ["m", "s", "s", "d", "c1", "c2"]
            .into_iter()
            .enumerate()
            .map(|(index, id)| {
                json!({
                    "blockId": id, "fullName":format!("ПРИКЛАД-{index} Ім’я"),
                    "rank":"солдат", "location":"ПУ", "note":format!("Примітка {index}")
                })
            })
            .collect::<Vec<_>>();
        let request = serde_json::from_value(json!({
            "unitName":"Тестовий батальйон", "reportDate":"14.12.2026",
            "structureType":"battalion", "authorizedStrength":124, "outputPath":path,
            "blocks":[
                {"id":"m","kind":"independent","name":"Управління батальйону","slots":1,
                 "battalionUnit":"management","battalionStrength":2},
                {"id":"s","kind":"independent","name":"Сектор обліку","slots":2,
                 "battalionUnit":"staff","battalionStrength":6},
                {"id":"d","kind":"department","name":"Діловодство","slots":1,
                 "battalionUnit":"staff","battalionStrength":6},
                {"id":"c1","kind":"companyManagement","name":"Управління роти","slots":1,
                 "battalionUnit":"company1","battalionStrength":7},
                {"id":"c2","kind":"companyManagement","name":"Управління роти","slots":1,
                 "battalionUnit":"company2","battalionStrength":9}
            ], "people":people,
        }))
        .unwrap();
        crate::generator::export_filled(request).unwrap();
        let restored = import_bcs_editor(path.to_string_lossy().into_owned()).unwrap();
        assert_eq!(restored.structure_type, "battalion");
        // The total is for the whole battalion, including units with separate workbooks.
        assert_eq!(restored.authorized_strength, 124);
        assert_eq!(restored.unit_name, "Тестовий батальйон");
        assert_eq!(restored.blocks.len(), 5);
        assert_eq!(restored.people_by_slot.len(), 6);
        assert!(restored.warnings.is_empty(), "{:?}", restored.warnings);
        let saved = serde_json::to_value(&restored).unwrap();
        assert_eq!(saved["battalionTotal"], true);
        for (i, (unit, strength, name, index)) in [
            ("management", 2, "Управління батальйону", 0),
            ("staff", 6, "Сектор обліку", 1),
            ("staff", 6, "Діловодство", 3),
            ("company1", 7, "Управління роти", 4),
            ("company2", 9, "Управління роти", 5),
        ]
        .into_iter()
        .enumerate()
        {
            let block = &saved["blocks"][i];
            assert_eq!(block["battalionUnit"], unit);
            assert_eq!(block["battalionStrength"], strength);
            assert_eq!(block["name"], name);
            let id = &restored.blocks[i].id;
            assert_eq!(
                restored.people_by_slot[&format!("{id}:0")].note,
                format!("Примітка {index}")
            );
        }
        assert_eq!(restored.blocks[1].slots, 2);
        assert_eq!(
            restored.people_by_slot["imported-row-10:1"].note,
            "Примітка 2"
        );
        assert_eq!(
            restored
                .blocks
                .iter()
                .map(|block| block.id.as_str())
                .collect::<Vec<_>>(),
            [
                "imported-row-8",
                "imported-row-10",
                "imported-row-12",
                "imported-row-14",
                "imported-row-16"
            ]
        );

        let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
        let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
        let merges = read_merges(&mut archive).unwrap();
        for (number, column, new_value) in [
            (4, 24, ""),
            (7, 26, ""),                    // Missing heading marker
            (7, 13, "Людина"),              // Never discard a person in a header
            (9, 0, "Медпункт"),             // Heading differs from its parent id
            (9, 25, "5"),                   // Heading disagrees with the child metadata
            (10, 0, "Штаб\nСектор обліку"), // Legacy prefix in a marked workbook
            (11, 25, "5"),                  // Conflicting strengths within a merged block
            (11, 24, "management"),         // Splitting a merged block across parents
            (11, 26, "Інша назва"),
            (11, 17, "Інша назва"),
            (12, 25, "7"), // Two strengths for one parent
            (11, 24, "missing"),
            (14, 24, "company2"), // Child outside its declared parent
        ] {
            let mut corrupt = rows.clone();
            let row = corrupt.iter_mut().find(|r| r.number == number).unwrap();
            row.cells[column].value = new_value.into();
            assert!(
                parse_workspace(&corrupt, &merges).is_err(),
                "{number} / {column}"
            );
        }
        let mut missing = rows.clone();
        missing.retain(|row| row.number != 9);
        assert!(parse_workspace(&missing, &merges).is_err());
        let mut empty = rows.clone();
        empty.retain(|row| row.number != 14);
        assert!(parse_workspace(&empty, &merges).is_err());
        let mut duplicated = rows.clone();
        for row in &mut duplicated {
            if matches!(row.number, 15 | 16) {
                row.cells[24].value = "company1".into();
                row.cells[25].value = "7".into();
                if row.number == 15 {
                    row.cells[0].value = "1 рота".into();
                }
            }
        }
        assert!(parse_workspace(&duplicated, &merges).is_err());
        let mut zero = rows.clone();
        let total = zero
            .iter_mut()
            .find(|row| value(row, 5) == "По штату")
            .unwrap();
        total.cells[6].value = "0".into();
        assert!(parse_workspace(&zero, &merges).is_err());
    }

    #[test]
    fn battalion_xlsx_without_companies_does_not_inject_an_extra_management_card() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("staff.xlsx");
        let request = serde_json::from_value(json!({
            "unitName":"Тестовий батальйон", "reportDate":"14.12.2026", "outputPath":path,
            "structureType":"battalion", "authorizedStrength":56,
            "blocks":[{"id":"s","kind":"independent","name":"Штаб","slots":1,
                       "battalionUnit":"staff","battalionStrength":0}],
            "people":[{"blockId":"s", "fullName":"ПРИКЛАД Ім’я", "rank":"солдат", "location":"ПУ"}],
        }))
        .unwrap();
        crate::generator::export_filled(request).unwrap();
        let restored = import_bcs_editor(path.to_string_lossy().into_owned()).unwrap();
        assert_eq!(restored.structure_type, "battalion");
        assert_eq!(restored.authorized_strength, 56);
        assert_eq!(restored.blocks.len(), 1);
        assert_eq!(restored.blocks[0].battalion_unit.as_deref(), Some("staff"));
        assert_eq!(restored.blocks[0].battalion_strength, Some(0));
        assert!(restored.warnings.is_empty(), "{:?}", restored.warnings);
    }

    #[test]
    fn legacy_battalion_without_bars_retains_its_prefix_layout_and_subtotals() {
        let (mut rows, mut merges) = fixture();
        rows.retain(|row| matches!(row.number, 1 | 4 | 6 | 7 | 8 | 15 | 16));
        merges.retain(|merge| merge.first_row == 6);
        let header = rows.iter_mut().find(|row| row.number == 4).unwrap();
        header.cells.resize_with(26, Cell::default);
        header.cells[19].value = "__BCS_KIND_V1".into();
        for (column, marker) in crate::bcs_rules::BATTALION_HEADERS.iter().enumerate() {
            header.cells[23 + column].value = marker.to_string();
        }
        for row in rows.iter_mut().filter(|row| matches!(row.number, 7 | 8)) {
            let name = if row.number == 7 {
                "Штаб"
            } else {
                "Група обліку"
            };
            row.cells[..10].fill(Cell::default());
            row.cells.resize_with(26, Cell::default);
            row.cells[0].value = if row.number == 7 {
                name.into()
            } else {
                format!("Штаб\n{name}")
            };
            row.cells[6].value = "1".into();
            row.cells[16].value = name.into();
            row.cells[19].value = "independent".into();
            row.cells[23].value = "staff".into();
            row.cells[24].value = "13".into();
            row.cells[25].value = name.into();
        }
        let restored = import_legacy(&rows, &merges).unwrap();
        assert_eq!(restored.structure_type, "battalion");
        assert_eq!(restored.authorized_strength, 13);
        assert_eq!(restored.blocks.len(), 2);
        assert_eq!(restored.blocks[1].name, "Група обліку");
        assert_eq!(restored.people_by_slot.len(), 2);
        assert!(serde_json::to_value(restored)
            .unwrap()
            .get("battalionTotal")
            .is_none());
        rows.last_mut().unwrap().cells[5].value = "14".into();
        assert!(import_legacy(&rows, &merges).is_err());
        rows.last_mut().unwrap().cells[5].value = "0".into();
        for row in rows.iter_mut().filter(|row| matches!(row.number, 7 | 8)) {
            row.cells[24].value = "0".into();
        }
        let restored = import_legacy(&rows, &merges).unwrap();
        assert_eq!(restored.authorized_strength, 0);
    }

    #[test]
    fn a_unit_name_containing_summary_words_is_not_a_general_report() {
        let (mut rows, merges) = fixture();
        rows[0].cells[0].value = "БЧС\nЗведена рота\nстаном на 08:00 год 08.10.2026 року".into();
        rows.iter_mut().find(|row| row.number == 6).unwrap().cells[0].value = "Зведена рота".into();
        let restored = import_legacy(&rows, &merges).unwrap();
        assert_eq!(restored.unit_name, "Зведена рота");
        assert_eq!(restored.people_by_slot.len(), 6);
    }

    #[test]
    fn semantic_kinds_preserve_a_department_named_like_an_external_category() {
        let (mut rows, merges) = fixture();
        for row in &mut rows {
            row.cells.resize_with(20, Cell::default);
            let kind = match row.number {
                4 => "__BCS_KIND_V1",
                7 | 8 => "crew",
                9 => "companyManagement",
                10 | 11 => "department",
                12 => "temporary",
                _ => "",
            };
            row.cells[19].value = kind.into();
            if row.number == 10 {
                row.cells[0].value = "Прикомандировані".into();
            }
        }
        let restored = import_legacy(&rows, &merges).unwrap();
        assert_eq!(restored.blocks[2].kind, "department");
        assert_eq!(restored.blocks[2].name, "Прикомандировані");
        assert_eq!(restored.blocks[2].slots, 2);
        assert_eq!(restored.people_by_slot.len(), 6);

        rows.iter_mut().find(|row| row.number == 11).unwrap().cells[19].value = "attached".into();
        assert!(import_legacy(&rows, &merges)
            .unwrap_err()
            .contains("не збігаються"));
    }

    #[test]
    fn a_crew_named_like_a_footer_label_keeps_all_rows_and_authorized_strength() {
        use std::io::Write;
        let directory = tempfile::tempdir().unwrap();
        for legacy in [false, true] {
            let path = directory.path().join(format!("footer-name-{legacy}.xlsx"));
            let people = ["c1", "c1", "c2", "c2", "m"].into_iter().enumerate().map(|(index, block_id)| json!({
                "blockId": block_id, "fullName": format!("ТЕСТ-{index} Іван"), "rank":"солдат", "location":"ПУ"
            })).collect::<Vec<_>>();
            let request = serde_json::from_value(json!({
                "unitName":"ТЕСТ", "reportDate":"08.10.2026", "structureType":"company", "authorizedStrength":72,
                "blocks":[
                    {"id":"c1","kind":"crew","name":"ПЕРШИЙ","slots":2,"crewActual":3,"status":"Працюючий","uavType":"ФПВ"},
                    {"id":"c2","kind":"crew","name":"По штату","slots":2,"crewActual":4,"status":"Працюючий","uavType":"ФПВ"},
                    {"id":"m","kind":"companyManagement","name":"Управління роти","slots":1}
                ], "people":people, "outputPath":path.to_string_lossy()
            })).unwrap();
            crate::generator::export_filled(request).unwrap();

            // A legacy layout may merge the category across multiple crews.
            // The second F-cell remains a real crew name, not a footer label.
            let mut archive = ZipArchive::new(File::open(&path).unwrap()).unwrap();
            let mut entries = Vec::new();
            for index in 0..archive.len() {
                let mut entry = archive.by_index(index).unwrap();
                let mut bytes = Vec::new();
                entry.read_to_end(&mut bytes).unwrap();
                entries.push((entry.name().to_string(), bytes));
            }
            drop(archive);
            let mut writer = zip::ZipWriter::new(File::create(&path).unwrap());
            for (name, mut bytes) in entries {
                if name == "xl/worksheets/sheet1.xml" {
                    let mut xml = String::from_utf8(bytes).unwrap();
                    for coordinate in if legacy { vec!["A9", "U4"] } else { vec!["A9"] } {
                        let start = xml.find(&format!("<c r=\"{coordinate}\"")).unwrap();
                        let end = start + xml[start..].find("</c>").unwrap() + 4;
                        xml.replace_range(start..end, "");
                    }
                    let mut merges = parse_merges(&xml);
                    merges.retain(|merge| {
                        !(merge.first_column == 0
                            && merge.last_column == 0
                            && matches!(merge.first_row, 7 | 9))
                    });
                    merges.push(MergeRange {
                        first_column: 0,
                        last_column: 0,
                        first_row: 7,
                        last_row: 10,
                    });
                    let merge_xml = format!(
                        "<mergeCells count=\"{}\">{}</mergeCells>",
                        merges.len(),
                        merges
                            .iter()
                            .map(|merge| format!(
                                "<mergeCell ref=\"{}{}:{}{}\"/>",
                                (b'A' + merge.first_column as u8) as char,
                                merge.first_row,
                                (b'A' + merge.last_column as u8) as char,
                                merge.last_row
                            ))
                            .collect::<String>()
                    );
                    let start = xml.find("<mergeCells ").unwrap();
                    let end =
                        start + xml[start..].find("</mergeCells>").unwrap() + "</mergeCells>".len();
                    xml.replace_range(start..end, &merge_xml);
                    bytes = xml.into_bytes();
                }
                writer
                    .start_file(
                        name,
                        zip::write::SimpleFileOptions::default()
                            .compression_method(zip::CompressionMethod::Deflated),
                    )
                    .unwrap();
                writer.write_all(&bytes).unwrap();
            }
            writer.finish().unwrap();
            let imported = import_bcs_editor(path.to_string_lossy().into_owned()).unwrap();
            assert_eq!(imported.blocks.len(), 3, "legacy={legacy}");
            assert_eq!(imported.people_by_slot.len(), 5, "legacy={legacy}");
            assert_eq!(imported.authorized_strength, 72, "legacy={legacy}");
            assert_eq!(imported.blocks[1].name, "ПО ШТАТУ", "legacy={legacy}");
            assert_eq!(
                imported
                    .blocks
                    .iter()
                    .filter(|block| block.kind == "crew")
                    .map(|block| block.crew_actual)
                    .sum::<u32>(),
                7
            );
            assert!(imported
                .people_by_slot
                .values()
                .all(|person| !person.full_name.is_empty()));
        }
    }

    #[test]
    #[ignore = "Requires the user-provided private XLSX fixture via BCSEDITOR_IMPORT_FIXTURE"]
    fn audits_private_reference_without_committing_personnel() {
        let path = std::env::var("BCSEDITOR_IMPORT_FIXTURE").expect("BCSEDITOR_IMPORT_FIXTURE");
        let imported = import_bcs_editor(path.clone()).unwrap();
        // Current readonly reference: 19 source anchors (including separate ТВО),
        // independently audited from the XLSX XML, not inferred from the importer.
        assert_eq!(imported.blocks.len(), 19);
        assert_eq!(imported.people_by_slot.len(), 74);
        assert_eq!(
            imported
                .blocks
                .iter()
                .filter(|block| block.kind == "crew")
                .count(),
            12
        );
        assert_eq!(
            imported
                .blocks
                .iter()
                .filter(|block| block.kind == "crew")
                .map(|block| block.crew_actual)
                .sum::<u32>(),
            47
        );
        assert_eq!(
            imported
                .blocks
                .iter()
                .filter(|block| block.kind == "crew")
                .map(|block| block.slots)
                .sum::<u32>(),
            46
        );
        assert_eq!(imported.authorized_strength, 72);
        assert_eq!(imported.report_date, "2026-10-08");
        assert_eq!(imported.blocks[15].kind, "custom");
        assert_eq!(imported.blocks[15].slots, 2);
        assert_eq!(
            imported
                .people_by_slot
                .values()
                .filter(|person| !person.note.is_empty())
                .count(),
            46
        );
        assert_eq!(
            imported
                .people_by_slot
                .values()
                .filter(|person| !person.duties.is_empty())
                .count(),
            50
        );
        assert_eq!(
            imported
                .people_by_slot
                .values()
                .filter(|person| person.location.is_empty())
                .count(),
            0
        );
        let schema: Schema =
            serde_json::from_str(include_str!("../../src/shared/bcs-schema.json")).unwrap();
        assert_eq!(
            imported
                .people_by_slot
                .values()
                .filter(|person| !person.location.is_empty()
                    && !schema.locations.contains(&person.location))
                .count(),
            0
        );
        assert_eq!(
            imported
                .blocks
                .iter()
                .filter(|block| block.kind == "temporary")
                .map(|block| block.slots)
                .sum::<u32>(),
            1
        );
        assert_eq!(
            imported
                .blocks
                .iter()
                .filter(|block| block.kind == "temporaryActing")
                .map(|block| block.slots)
                .sum::<u32>(),
            1
        );
        let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
        let rows = xlsx::read_bcs_sheet(&mut archive).unwrap();
        let source_anchors = [
            7, 9, 13, 17, 21, 25, 29, 33, 37, 41, 45, 49, 53, 63, 67, 75, 77, 79, 80,
        ];
        assert_eq!(
            imported
                .blocks
                .iter()
                .map(|block| block
                    .id
                    .strip_prefix("imported-row-")
                    .unwrap()
                    .parse::<usize>()
                    .unwrap())
                .collect::<Vec<_>>(),
            source_anchors
        );
        for block in &imported.blocks {
            let first = block
                .id
                .strip_prefix("imported-row-")
                .unwrap()
                .parse::<usize>()
                .unwrap();
            let anchor = rows.iter().find(|row| row.number == first).unwrap();
            assert!(
                block.position_name == value(anchor, 1),
                "Position field mismatch at row {first}"
            );
            assert!(
                block.bro == value(anchor, 2),
                "BRO field mismatch at row {first}"
            );
            assert!(
                block.work_sector == value(anchor, 3),
                "Sector field mismatch at row {first}"
            );
            if block.kind == "crew" {
                assert!(
                    block.name == value(anchor, 4),
                    "Crew name mismatch at row {first}"
                );
                assert!(
                    block.status == value(anchor, 7),
                    "Crew status mismatch at row {first}"
                );
                assert!(
                    block.uav_name == value(anchor, 8),
                    "UAV name mismatch at row {first}"
                );
                assert!(
                    block.uav_type == value(anchor, 9),
                    "UAV type mismatch at row {first}"
                );
                assert_eq!(Some(block.crew_actual), parsed_count(&value(anchor, 5)));
            }
            for slot in 0..block.slots {
                let row = rows
                    .iter()
                    .find(|row| row.number == first + slot as usize)
                    .unwrap();
                let mut row = row.clone();
                row.cells.insert(1, Cell::default());
                assert!(
                    imported.people_by_slot[&format!("{}:{slot}", block.id)]
                        == person_from_row(&row, &block.id),
                    "Personal field mismatch at row {}",
                    row.number
                );
            }
        }
        if let Ok(output) = std::env::var("BCSEDITOR_IMPORT_JSON_OUTPUT") {
            let output = Path::new(&output);
            assert!(
                output.starts_with("/private/tmp") || output.starts_with("/tmp"),
                "Private fixture output must stay in a temporary directory"
            );
            std::fs::write(output, serde_json::to_vec_pretty(&imported).unwrap()).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(output, std::fs::Permissions::from_mode(0o600)).unwrap();
            }
        }
    }
}
