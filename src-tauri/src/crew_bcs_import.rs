//! Read the visible crew tables only. Totals and calculated readiness of a
//! position are recomputed by the combined sheet, never used as roster rows.
use super::{crew_column, sheet_column, COMPACT, FULL, PERSONNEL};
use crate::{
    crew_register::{validate_path, validate_text},
    xlsx::{self, SheetRow},
};
use serde::Serialize;
use std::{collections::HashMap, fs::File, path::Path};
use zip::ZipArchive;

const FORMAT: &str =
    "Не розпізнано таблицю «БЧС Екіпажі». Виберіть XLSX, експортований з цієї вкладки Редактора.";
const MERGE: &str = "Перевірте об’єднані клітинки у файлі БЧС екіпажів.";
pub(super) const MAX_ROWS: usize = 20_000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Workbook {
    pub(super) footer_label: String,
    pub(super) sections: Vec<Section>,
}

#[derive(Debug, Serialize)]
pub(super) struct Section {
    pub(super) title: String,
    pub(super) compact: bool,
    pub(super) rows: Vec<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) personnel: Option<Vec<Vec<String>>>,
}

fn value(row: &SheetRow, col: usize) -> &str {
    row.cells.get(col).map_or("", |cell| cell.value.as_str())
}

fn matches_header(row: &SheetRow, labels: &[&str]) -> bool {
    labels
        .iter()
        .enumerate()
        .all(|(col, label)| value(row, col).trim() == *label)
        && row
            .cells
            .iter()
            .skip(labels.len())
            .all(|cell| cell.value.trim().is_empty())
}

fn address(cell: &str, offset: usize) -> Option<(usize, usize)> {
    let column = cell.as_bytes().first()?.checked_sub(b'A' + offset as u8)? as usize;
    if column >= FULL.len() + 1 - offset {
        return None;
    }
    let row = cell[1..].parse::<usize>().ok()?;
    (1..=1_048_576).contains(&row).then_some((row, column))
}

// Only vertical merges can carry values into subsequent rows. Never apply
// fill-down heuristics to genuinely blank positions or aircraft types.
type Merges = HashMap<(usize, usize), (usize, usize)>;
fn vertical_merges(xml: &str, offset: usize) -> Result<Merges, String> {
    let mut ranges = Merges::new();
    for raw in xml.split("<mergeCell ").skip(1) {
        let reference = xlsx::attribute(raw.split_once('>').ok_or(MERGE)?.0, "ref").ok_or(MERGE)?;
        let (first, last) = reference.split_once(':').ok_or(MERGE)?;
        let (start, col) = address(first, offset).ok_or(MERGE)?;
        let (end, right) = address(last, offset).ok_or(MERGE)?;
        if start == end {
            continue; // title, footer or compact note
        }
        if col > right
            || start > end
            || end - start >= MAX_ROWS
            || ranges.len() >= MAX_ROWS * FULL.len()
            || ranges.insert((start, col), (end, right)).is_some()
        {
            return Err(MERGE.into());
        }
    }
    Ok(ranges)
}

fn body(
    rows: &[SheetRow],
    compact: bool,
    personnel: &mut Option<Vec<Vec<String>>>,
    merges: &mut Merges,
    budget: &mut usize,
) -> Result<Vec<Vec<String>>, String> {
    let labels = if compact { &COMPACT[..] } else { &FULL[..] };
    let crew = crew_column(compact);
    let with_personnel = personnel.is_some();
    let mut expanded: Vec<Vec<String>> = Vec::with_capacity(rows.len());
    let mut ends = [0; 5];
    let mut crew_end = 0;
    for row in rows {
        if row
            .cells
            .iter()
            .skip(labels.len() + usize::from(with_personnel))
            .any(|cell| !cell.value.trim().is_empty())
        {
            return Err(format!(
                "У рядку {} є дані поза таблицею екіпажів.",
                row.number
            ));
        }
        // Only an explicit merge of the crew name can join multiple people
        // to a crew. Never infer membership from blank cells or equal names.
        if let Some(lists) = personnel.as_mut() {
            let continuation = row.number <= crew_end;
            if !continuation {
                crew_end = row.number;
                if let Some((last, right)) = merges.remove(&(row.number, crew)) {
                    if right != crew {
                        return Err(MERGE.into());
                    }
                    crew_end = last;
                }
                lists.push(Vec::new());
            }
            let name = value(row, crew + 1);
            validate_text(name, PERSONNEL, 500)?;
            if !name.trim().is_empty() {
                *budget = budget
                    .checked_sub(name.len())
                    .ok_or("Завеликий обсяг даних БЧС екіпажів.")?;
                lists.last_mut().ok_or(MERGE)?.push(name.to_owned());
            }
            if continuation {
                if row
                    .cells
                    .iter()
                    .enumerate()
                    .any(|(i, cell)| i != crew + 1 && !cell.value.trim().is_empty())
                {
                    return Err(MERGE.into());
                }
                continue;
            }
        }
        let mut cells = Vec::with_capacity(labels.len());
        for (col, label) in labels.iter().enumerate() {
            let displayed = sheet_column(col, compact, with_personnel);
            let mut text = value(row, displayed);
            if col < crew {
                let end = &mut ends[col];
                if row.number <= *end {
                    let anchor = &expanded.last().ok_or(MERGE)?[col];
                    if !text.is_empty() && text != anchor {
                        return Err(MERGE.into());
                    }
                    text = anchor;
                } else if let Some((last, right)) = merges.remove(&(row.number, col)) {
                    if right != col {
                        return Err(MERGE.into());
                    }
                    *end = last;
                }
                if crew_end > row.number && *end < crew_end {
                    return Err(MERGE.into());
                }
            } else if col > crew && crew_end > row.number {
                // Except for the member list, every cell spans the crew.
                // The compact notes column also spans three columns.
                let right = if compact && col == 5 {
                    displayed + 2
                } else {
                    displayed
                };
                if merges.remove(&(row.number, displayed)) != Some((crew_end, right)) {
                    return Err(MERGE.into());
                }
            }
            *budget = budget
                .checked_sub(text.len())
                .ok_or("Завеликий обсяг даних БЧС екіпажів.")?;
            validate_text(text, label, 32_767)?;
            if text.encode_utf16().count() > 32_767 {
                return Err(format!("Текст у рядку {} завеликий для Excel.", row.number));
            }
            if col == 0 {
                // The first narrow unit cell is wrapped deliberately by the exporter.
                cells.push(text.split_whitespace().collect::<Vec<_>>().join(" "));
            } else {
                cells.push(text.to_owned());
            }
        }
        if cells[0].is_empty() || cells[crew].trim().is_empty() {
            return Err(format!(
                "У рядку {} вкажіть підрозділ і назву екіпажу.",
                row.number
            ));
        }
        expanded.push(cells);
    }
    let last = rows.last().ok_or("У таблиці БЧС немає екіпажів.")?.number;
    if crew_end > last || ends.iter().any(|end| *end > last) {
        return Err(MERGE.into());
    }
    Ok(expanded)
}

fn parse(rows: &mut [SheetRow], xml: &str) -> Result<Workbook, String> {
    // The older landscape export uses B:N with a blank A and has no footer row.
    // Normalize only this one offset, then enforce the same exact table headers.
    let legacy = rows.iter().all(|row| value(row, 0).trim().is_empty());
    if legacy {
        for row in rows.iter_mut().filter(|row| !row.cells.is_empty()) {
            row.cells.remove(0);
        }
    }
    let mut merges = vertical_merges(xml, usize::from(legacy))?;
    let mut budget = 20 * 1024 * 1024;
    let mut sections = Vec::new();
    if rows.iter().any(|r| !(1..=1_048_576).contains(&r.number))
        || rows.windows(2).any(|w| w[0].number >= w[1].number)
    {
        return Err(FORMAT.into());
    }
    let mut index = 0;
    while index < rows.len() {
        let row = &rows[index];
        index += 1;
        if row.cells.iter().all(|cell| cell.value.trim().is_empty()) {
            continue;
        }
        let title = value(row, 0).trim();
        if title.is_empty()
            || row
                .cells
                .iter()
                .skip(1)
                .any(|cell| !cell.value.trim().is_empty())
        {
            return Err(FORMAT.into());
        }
        let Some(header) = rows.get(index) else {
            if sections.is_empty() || !merges.is_empty() {
                return Err(FORMAT.into());
            }
            validate_text(title, "Нижній підпис", 550)?;
            return Ok(Workbook {
                footer_label: title.to_owned(),
                sections,
            });
        };
        validate_text(title, "Назва розділу", 500)?;
        let compact = value(header, crew_column(true)).trim() == COMPACT[crew_column(true)];
        let mut labels = if compact {
            COMPACT.to_vec()
        } else {
            FULL.to_vec()
        };
        let member_col = crew_column(compact) + 1;
        let with_personnel = value(header, member_col).trim() == PERSONNEL;
        if with_personnel {
            labels.insert(member_col, PERSONNEL);
        }
        if !matches_header(header, &labels) {
            return Err(FORMAT.into());
        }
        index += 1;
        let first = index;
        let total_col = sheet_column(if compact { 4 } else { 5 }, compact, with_personnel);
        while let Some(data) = rows.get(index) {
            if value(data, total_col).trim() == "Всього екіпажів"
                && if compact {
                    value(data, 2).is_empty()
                } else {
                    value(data, 3).trim() == "Всього позицій"
                }
            {
                break;
            }
            index += 1;
        }
        let totals = if compact { 2 } else { 3 };
        if index + totals > rows.len()
            || value(&rows[index + totals - 1], total_col).trim() != "Небоєготові"
            || (!compact && value(&rows[index + 1], total_col).trim() != "Боєготові")
        {
            return Err(FORMAT.into());
        }
        let mut personnel = with_personnel.then(Vec::new);
        let entries = body(
            &rows[first..index],
            compact,
            &mut personnel,
            &mut merges,
            &mut budget,
        )?;
        sections.push(Section {
            title: title.to_owned(),
            compact,
            rows: entries,
            personnel,
        });
        index += totals;
    }
    if legacy && !sections.is_empty() && merges.is_empty() {
        return Ok(Workbook {
            footer_label: String::new(),
            sections,
        });
    }
    Err(FORMAT.into())
}

pub(crate) fn read(path: &Path) -> Result<Workbook, String> {
    validate_path(path)?;
    let meta = path
        .metadata()
        .map_err(|_| "Файл БЧС екіпажів недоступний.")?;
    if !meta.is_file() || meta.len() > xlsx::MAX_ARCHIVE_BYTES {
        return Err("Оберіть XLSX-файл розміром не більше 25 МБ.".into());
    }
    let file = File::open(path).map_err(|_| "Не вдалося відкрити БЧС екіпажів.")?;
    let mut archive = ZipArchive::new(file).map_err(|_| "Файл пошкоджено або це не XLSX.")?;
    xlsx::validate_archive(&mut archive)?;
    let workbook = xlsx::read_text(&mut archive, "xl/workbook.xml")?.replace("<x:", "<");
    let mut sheets = workbook.split("<sheet ").skip(1);
    let sheet = sheets
        .next()
        .and_then(|s| xlsx::attribute(s.split_once('>')?.0, "name"))
        .ok_or(FORMAT)?;
    if sheets.next().is_some() {
        return Err("Для зведення потрібна книга з одним аркушем «БЧС Екіпажі».".into());
    }
    let (mut rows, xml) =
        xlsx::read_sheet_bounded_with_xml(&mut archive, &sheet, MAX_ROWS, FULL.len() + 1)?;
    parse(&mut rows, &xml)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_sheet_with_blank_first_column_and_no_footer_requires_exact_headers() {
        let legacy_row = |number, data: &[&str]| SheetRow {
            number,
            cells: std::iter::once(xlsx::Cell::default())
                .chain(data.iter().map(|value| xlsx::Cell {
                    value: value.to_string(),
                    ..Default::default()
                }))
                .collect(),
        };
        let mut rows = vec![
            legacy_row(1, &["Екіпажі поза планом польотів"]),
            legacy_row(2, &COMPACT),
            legacy_row(3, &["Тест", "Тип 1", "Макет А"]),
            legacy_row(4, &["", "", "Макет Б"]),
            legacy_row(5, &["", "", "", "", "Всього екіпажів", "2"]),
            legacy_row(6, &["", "", "", "", "Небоєготові", "0"]),
        ];
        let merges = r#"<mergeCell ref="B3:B4"/><mergeCell ref="C3:C4"/>"#;
        let result = parse(&mut rows.clone(), merges).unwrap();
        assert!(result.footer_label.is_empty());
        assert_eq!(
            result.sections[0].rows[1],
            ["Тест", "Тип 1", "Макет Б", "", "", ""]
        );
        rows[1].cells[3].value = "Інша назва".into();
        assert!(parse(&mut rows, merges).is_err());
    }
}
