//! Optional backup of approved exclusions. AM remains the source used by Excel
//! formulas and older readers. The backup has one checksum for the whole set,
//! never a second roster, notes or a stable identifier for each person.
use crate::{
    bcs_rules::{
        assignment_key, normalize_bcs_columns, ImportedColumns, EXCLUDE_FROM_COUNTS_COLUMN as FLAG,
        EXCLUDE_FROM_COUNTS_MARKER as MARKER,
    },
    xlsx::{self, Cell, SheetRow},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::File;
use zip::ZipArchive;

pub(crate) const SHEET: &str = "_BCS_SETTINGS";
const INVALID: &str = "Пошкоджено службові налаштування обліку БЧС. Експортуйте файл повторно.";
const CONFLICT: &str = "Погоджені виключення з чисельності не збігаються з рядками БЧС. Перевірте картки в Редакторі та експортуйте файл повторно.";
const CHUNK: usize = 16_000; // Well below the 32,767-character Excel cell limit.

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    version: u8,
    exclude_from_counts: Vec<usize>,
    names_checksum: String,
}

fn checksum(mut names: Vec<String>) -> String {
    // Sorting allows moving entire rows (including AM) in Excel. Repeated
    // names from a sender/receiver pair must occur twice in this checksum.
    names.sort_unstable();
    let mut hash = Sha256::new();
    for name in names {
        hash.update(name.as_bytes());
        hash.update([0]);
    }
    format!("{:x}", hash.finalize())
}

pub(crate) fn render<'a>(
    excluded: impl IntoIterator<Item = (usize, &'a str)>,
) -> Result<Option<String>, String> {
    let (rows, names): (Vec<_>, Vec<_>) = excluded
        .into_iter()
        .map(|(row, name)| (row, assignment_key(name)))
        .unzip();
    if rows.is_empty() {
        return Ok(None);
    }
    let data = serde_json::to_string(&Settings {
        version: 1,
        exclude_from_counts: rows,
        names_checksum: checksum(names),
    })
    .map_err(|_| INVALID)?;
    let mut xml = String::from(
        r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>"#,
    );
    // The schema above contains only ASCII keys, integers and a hex digest.
    for (index, chunk) in data.as_bytes().chunks(CHUNK).enumerate() {
        let number = index + 1;
        let text = std::str::from_utf8(chunk).map_err(|_| INVALID)?;
        xml.push_str(&format!(
            r#"<row r="{number}"><c r="A{number}" t="inlineStr"><is><t>{text}</t></is></c></row>"#
        ));
    }
    xml.push_str("</sheetData></worksheet>");
    Ok(Some(xml))
}

/// Both the editor and consolidation must apply settings after normalizing
/// the optional БГ column and before any grouping, splitting or summing.
pub(crate) fn read(
    archive: &mut ZipArchive<File>,
) -> Result<(Vec<SheetRow>, ImportedColumns), String> {
    let mut rows = xlsx::read_bcs_sheet(archive)?;
    let layout = normalize_bcs_columns(&mut rows);
    let settings = match xlsx::read_sheet_bounded(archive, SHEET, 512, 1) {
        Ok(sheet) => sheet,
        Err(error) if error == format!("Відсутній аркуш «{SHEET}».") => {
            return Ok((rows, layout))
        }
        Err(error) => return Err(error),
    };
    let mut data = String::new();
    for (index, row) in settings.iter().enumerate() {
        let cell = row.cells.first().ok_or(INVALID)?;
        if row.number != index + 1 || cell.has_formula || cell.value.len() > CHUNK {
            return Err(INVALID.into());
        }
        data.push_str(&cell.value);
    }
    let settings: Settings = serde_json::from_str(&data).map_err(|_| INVALID)?;
    if settings.version != 1 {
        return Err("Невідома версія налаштувань БЧС. Оновіть програму.".into());
    }
    settings.restore(&mut rows)?;
    Ok((rows, layout))
}

impl Settings {
    fn restore(&self, rows: &mut [SheetRow]) -> Result<(), String> {
        let expected = &self.exclude_from_counts;
        if expected.is_empty()
            || expected.len() > rows.len()
            || expected[0] < 6
            || expected.windows(2).any(|pair| pair[0] >= pair[1])
        {
            return Err(INVALID.into());
        }
        let mut marked = Vec::new();
        let mut backup = Vec::new();
        let mut header = None;
        for (index, row) in rows.iter().enumerate() {
            let cell = row.cells.get(FLAG);
            let value = cell.map_or("", |c| c.value.trim());
            if cell.is_some_and(|c| c.has_formula) {
                return Err(INVALID.into());
            }
            if row.number == 4 {
                if !matches!(value, "" | MARKER) {
                    return Err(CONFLICT.into());
                }
                header = Some(index);
            } else if row.number >= 6 {
                if value == "1" {
                    marked.push(index);
                } else if !matches!(value, "" | "0") {
                    return Err(INVALID.into());
                }
                if expected.binary_search(&row.number).is_ok() {
                    backup.push(index);
                }
            }
        }
        let header = header.ok_or(INVALID)?;
        let matches_people = |indices: &[usize]| {
            if indices.len() != expected.len() {
                return false;
            }
            let names = indices
                .iter()
                .filter_map(|&index| {
                    let cell = rows[index].cells.get(13)?;
                    let key = assignment_key(&cell.value);
                    (!cell.has_formula && !key.is_empty()).then_some(key)
                })
                .collect::<Vec<_>>();
            names.len() == expected.len() && checksum(names) == self.names_checksum
        };
        // Only fill missing flags. Never overwrite an explicit zero, transfer
        // a flag to a replacement name, or silently merge contradictory lists.
        if !matches_people(&marked) {
            if !matches_people(&backup)
                || marked
                    .iter()
                    .any(|index| backup.binary_search(index).is_err())
                || backup.iter().any(|&i| {
                    rows[i]
                        .cells
                        .get(FLAG)
                        .is_some_and(|c| c.value.trim() == "0")
                })
            {
                return Err(CONFLICT.into());
            }
            for index in backup {
                set_flag(&mut rows[index], "1");
            }
        }
        set_flag(&mut rows[header], MARKER);
        Ok(())
    }
}

fn set_flag(row: &mut SheetRow, value: &str) {
    if row.cells.len() <= FLAG {
        row.cells.resize(FLAG + 1, Cell::default());
    }
    row.cells[FLAG].value = value.into();
}
