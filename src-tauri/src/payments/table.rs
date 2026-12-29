//! An editable calendar sheet, separate from the period-based report templates.
//! Read visible values, never a stale payload bundled with a workbook.
use super::{
    days_in_month, validate_month, validate_output, validate_text, PaymentPersonCategory,
    MAX_INPUT_BYTES,
};
use crate::{
    manual_text_cells::{column_name, value_table},
    xlsx,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    fmt::Write,
    fs::File,
    path::Path,
};
use zip::ZipArchive;

pub(crate) const SHEET: &str = "Виплати";
const TITLE: &str = "ТАБЛИЦЯ ВИПЛАТ";
const STYLES: &str = include_str!("table_styles.xml");
const THEME: &str = include_str!("../../resources/crew-bcs-theme.xml");
const HEADERS: [&str; 7] = [
    "ПІБ",
    "Звання",
    "Посада",
    "Підрозділ",
    "Категорія",
    "У рапорті",
    "Ненарахування за місяць",
];
const CATEGORIES: [(PaymentPersonCategory, &str); 4] = [
    (PaymentPersonCategory::Regular, "Основний склад"),
    (PaymentPersonCategory::Temporary, "Тимчасово прибулий"),
    (PaymentPersonCategory::Attached, "Прикомандирований"),
    (
        PaymentPersonCategory::Operational,
        "Оперативне підпорядкування",
    ),
];
const CHOICES: [&str; 10] = [
    "БР",
    "БР30",
    "30Б",
    "30",
    "ПУСТО",
    "ВІДП",
    "ВІДР",
    "ЛІК",
    "НАВЧ",
    "ПТЗ",
];
const HEADER_ROW: usize = 3;
const MAX_PEOPLE: usize = 5_000;
const MAX_COLUMNS: usize = HEADERS.len() + 31 + 1;
const FORMAT: &str = "Формат таблиці виплат не розпізнано. Виберіть XLSX, збережений через «Експорт таблиці» у вкладці «Виплати».";

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PaymentTable {
    month: String,
    unit_name: String,
    people: Vec<TablePerson>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TablePerson {
    id: String,
    full_name: String,
    rank: String,
    position: String,
    unit_name: String,
    category: PaymentPersonCategory,
    included_in_report: bool,
    discipline: String,
    days: BTreeMap<String, String>,
}

fn dates(month: &str) -> Result<Vec<String>, String> {
    let (year, number) = validate_month(month)?;
    if !(2000..=2200).contains(&year) {
        return Err("Рік таблиці виплат має бути від 2000 до 2200.".into());
    }
    Ok((1..=days_in_month(year, number))
        .map(|day| format!("{month}-{day:02}"))
        .collect())
}

fn validate(table: &PaymentTable, days: &[String]) -> Result<(), String> {
    if table.people.is_empty() || table.people.len() > MAX_PEOPLE {
        return Err(format!("Таблиця має містити від 1 до {MAX_PEOPLE} осіб."));
    }
    let mut ids = HashSet::new();
    let mut total = 0;
    validate_text(&table.unit_name, &mut total)?;
    for (index, p) in table.people.iter().enumerate() {
        let row = index + HEADER_ROW + 1;
        if p.full_name.trim().is_empty() {
            return Err(format!("Рядок {row} не містить ПІБ."));
        }
        if p.id.trim().is_empty() || p.id.encode_utf16().count() > 200 || !ids.insert(&p.id) {
            return Err(format!("Рядок {row} має відсутній, повторний або некоректний ID. Експортуйте таблицю з редактора ще раз."));
        }
        if !matches!(p.discipline.as_str(), "" | "АЛКО" | "СЗЧ") {
            return Err(format!(
                "Клітинка G{row} має містити АЛКО, СЗЧ або бути порожньою."
            ));
        }
        for text in [
            &p.id,
            &p.full_name,
            &p.rank,
            &p.position,
            &p.unit_name,
            &p.discipline,
        ] {
            validate_text(text, &mut total)?;
        }
        for (date, code) in &p.days {
            if !days.contains(date) || !CHOICES.contains(&code.as_str()) {
                return Err(format!(
                    "Некоректна дата або позначка виплат у рядку {row}."
                ));
            }
            validate_text(date, &mut total)?;
            validate_text(code, &mut total)?;
        }
    }
    Ok(())
}

fn headers(count: usize) -> Vec<String> {
    HEADERS
        .iter()
        .map(|v| v.to_string())
        .chain((1..=count).map(|n| n.to_string()))
        .chain(std::iter::once("ID".to_string()))
        .collect()
}

pub(crate) fn open_xlsx(path: &Path) -> Result<ZipArchive<File>, String> {
    if path.as_os_str().len() > 4096
        || path
            .extension()
            .and_then(|s| s.to_str())
            .is_none_or(|s| !s.eq_ignore_ascii_case("xlsx"))
        || path
            .file_name()
            .is_some_and(|s| s.to_string_lossy().starts_with("~$"))
    {
        return Err(FORMAT.into());
    }
    let meta = path
        .symlink_metadata()
        .map_err(|_| "Файл XLSX недоступний.")?;
    if !meta.is_file() || meta.len() > xlsx::MAX_ARCHIVE_BYTES {
        return Err("Оберіть звичайний XLSX-файл до 25 МБ.".into());
    }
    let file = File::open(path).map_err(|_| "Не вдалося відкрити файл XLSX.")?;
    ZipArchive::new(file).map_err(|_| "Файл пошкоджено або це не XLSX.".into())
}

pub(crate) fn read(path: &Path) -> Result<PaymentTable, String> {
    read_archive(open_xlsx(path)?)
}

pub(crate) fn read_archive(mut archive: ZipArchive<File>) -> Result<PaymentTable, String> {
    let mut rows = value_table(
        &mut archive,
        SHEET,
        MAX_PEOPLE + HEADER_ROW,
        MAX_COLUMNS,
        MAX_INPUT_BYTES,
    )?;
    let title = rows.remove(&1).ok_or(FORMAT)?;
    if title[0] != TITLE || title[2] != "Підрозділ" {
        return Err(FORMAT.into());
    }
    let month = title[1].trim().to_string();
    let days = dates(&month)?;
    let expected = headers(days.len());
    let header = rows.remove(&HEADER_ROW).ok_or(FORMAT)?;
    if header[..expected.len()] != expected
        || header[expected.len()..].iter().any(|v| !v.is_empty())
    {
        return Err("Перевірте місяць, порядок і назви колонок таблиці виплат, зокрема всі дні місяця та ID.".into());
    }
    rows.remove(&2); // Legend, not an input row.
    let mut people = Vec::with_capacity(rows.len());
    for (row, cells) in rows {
        if cells[expected.len()..].iter().any(|v| !v.trim().is_empty()) {
            return Err(format!("Зайві дані після останньої колонки у рядку {row}."));
        }
        let category = CATEGORIES
            .iter()
            .find(|(_, label)| *label == cells[4].trim())
            .ok_or_else(|| format!("Некоректна категорія в клітинці E{row}."))?
            .0;
        let included_in_report = match cells[5].trim() {
            "Так" => true,
            "Ні" => false,
            _ => return Err(format!("Клітинка F{row} має містити «Так» або «Ні».")),
        };
        let mut entries = BTreeMap::new();
        for (i, date) in days.iter().enumerate() {
            let col = HEADERS.len() + i;
            let code = cells[col].trim().to_uppercase();
            if code.is_empty() {
                continue;
            }
            if !CHOICES.contains(&code.as_str()) {
                return Err(format!(
                    "Невідома позначка виплати у клітинці {}{row}. Виберіть код зі списку.",
                    column_name(col + 1)
                ));
            }
            entries.insert(date.clone(), code);
        }
        people.push(TablePerson {
            id: cells[expected.len() - 1].clone(),
            full_name: cells[0].clone(),
            rank: cells[1].clone(),
            position: cells[2].clone(),
            unit_name: cells[3].clone(),
            category,
            included_in_report,
            discipline: cells[6].trim().to_uppercase(),
            days: entries,
        });
    }
    let table = PaymentTable {
        month,
        unit_name: title[3].clone(),
        people,
    };
    validate(&table, &days)?;
    Ok(table)
}

// Excel decodes _xHHHH_ even in literal inline strings. Escape the underscore
// only in such sequences and preserve CR across XML line normalization.
fn cell(xml: &mut String, column: &str, row: usize, style: usize, value: &str) {
    if value.is_empty() {
        write!(xml, r#"<c r="{column}{row}" s="{style}"/>"#).unwrap();
        return;
    }
    let mut encoded = String::with_capacity(value.len());
    for (i, c) in value.char_indices() {
        let bytes = &value.as_bytes()[i..];
        if bytes.len() >= 7
            && bytes.starts_with(b"_x")
            && bytes[6] == b'_'
            && bytes[2..6].iter().all(u8::is_ascii_hexdigit)
        {
            encoded.push_str("_x005F_");
        } else if c == '\r' {
            encoded.push_str("_x000D_");
        } else {
            encoded.push(c);
        }
    }
    write!(xml,r#"<c r="{column}{row}" s="{style}" t="inlineStr"><is><t xml:space="preserve">{}</t></is></c>"#,quick_xml::escape::escape(&encoded)).unwrap();
}

fn worksheet(table: &PaymentTable) -> Result<String, String> {
    let days = dates(&table.month)?;
    validate(table, &days)?;
    let headers = headers(days.len());
    let columns: Vec<_> = (1..=headers.len()).map(column_name).collect();
    let id_col = columns.last().ok_or(FORMAT)?;
    let last_day = &columns[headers.len() - 2];
    let id_index = headers.len();
    let end_day = id_index - 1;
    let last_row = table.people.len() + HEADER_ROW;
    let mut xml = format!(
        r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<dimension ref="A1:{id_col}{last_row}"/>
<sheetViews><sheetView showGridLines="0" workbookViewId="0" zoomScale="85">
<pane xSplit="1" ySplit="3" topLeftCell="B4" activePane="bottomRight" state="frozen"/>
<selection pane="bottomRight" activeCell="H4" sqref="H4"/>
</sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="20"/>
<cols>
<col min="1" max="1" width="39" customWidth="1"/>
<col min="2" max="2" width="21" customWidth="1"/>
<col min="3" max="3" width="32" customWidth="1"/>
<col min="4" max="4" width="22" customWidth="1"/>
<col min="5" max="5" width="23" customWidth="1"/>
<col min="6" max="6" width="14" customWidth="1"/>
<col min="7" max="7" width="21" customWidth="1"/>
<col min="8" max="{end_day}" width="10" customWidth="1"/>
<col min="{id_index}" max="{id_index}" width="40" customWidth="1" hidden="1"/>
</cols>
<sheetData><row r="1" ht="30" customHeight="1">"#
    );
    for (column, value) in ["A", "B", "C", "D"].iter().zip([
        TITLE,
        table.month.as_str(),
        "Підрозділ",
        table.unit_name.as_str(),
    ]) {
        cell(&mut xml, column, 1, 1, value);
    }
    xml.push_str(r#"</row><row r="2" ht="33" customHeight="1">"#);
    cell(&mut xml,"A",2,2,"БР — 100 тис.     БР30 і 30 — 30 тис.     30Б — 10 тис.     ПУСТО — без виплати.     Порожня клітинка — даних немає.");
    cell(
        &mut xml,
        "H",
        2,
        2,
        "ВІДП — відпустка     ВІДР — відрядження     ЛІК — лікування     НАВЧ — навчання     ПТЗ",
    );
    xml.push_str(r#"</row><row r="3" ht="36" customHeight="1">"#);
    for (column, label) in columns.iter().zip(&headers) {
        cell(&mut xml, column, HEADER_ROW, 3, label);
    }
    xml.push_str("</row>");
    for (index, p) in table.people.iter().enumerate() {
        let row = index + HEADER_ROW + 1;
        write!(xml, r#"<row r="{row}" ht="34" customHeight="1">"#).unwrap();
        let category = CATEGORIES
            .iter()
            .find(|(k, _)| *k == p.category)
            .ok_or(FORMAT)?
            .1;
        let metadata = [
            p.full_name.as_str(),
            &p.rank,
            &p.position,
            &p.unit_name,
            category,
            if p.included_in_report {
                "Так"
            } else {
                "Ні"
            },
            &p.discipline,
        ];
        for (i, value) in metadata.iter().enumerate() {
            cell(&mut xml, &columns[i], row, if i < 4 { 4 } else { 5 }, value);
        }
        for (column, date) in columns[HEADERS.len()..].iter().zip(&days) {
            cell(
                &mut xml,
                column,
                row,
                5,
                p.days.get(date).map_or("", String::as_str),
            );
        }
        cell(&mut xml, id_col, row, 4, &p.id);
        xml.push_str("</row>");
    }
    write!(xml,r#"</sheetData>
<autoFilter ref="A3:{id_col}{last_row}"/>
<mergeCells count="3"><mergeCell ref="D1:{last_day}1"/><mergeCell ref="A2:G2"/><mergeCell ref="H2:{last_day}2"/></mergeCells>
<conditionalFormatting sqref="H4:{last_day}{last_row}">"#).unwrap();
    for (idx, code) in CHOICES.iter().enumerate() {
        let color = idx.min(5);
        let priority = idx + 1;
        write!(xml,r#"<cfRule type="cellIs" dxfId="{color}" priority="{priority}" operator="equal"><formula>"{code}"</formula></cfRule>"#).unwrap();
    }
    xml.push_str(r#"</conditionalFormatting><dataValidations count="4">"#);
    let categories = CATEGORIES.map(|(_, label)| label).join(",");
    for (first, last, choices) in [
        ("E", "E", categories),
        ("F", "F", "Так,Ні".into()),
        ("G", "G", "АЛКО,СЗЧ".into()),
        ("H", last_day.as_str(), CHOICES.join(",")),
    ] {
        write!(xml,r#"<dataValidation type="list" allowBlank="1" showErrorMessage="1" errorStyle="stop" errorTitle="Невідома позначка" error="Виберіть значення зі списку." sqref="{first}4:{last}{last_row}"><formula1>"{choices}"</formula1></dataValidation>"#).unwrap();
    }
    xml.push_str(r#"</dataValidations><pageMargins left="0.25" right="0.25" top="0.5" bottom="0.5" header="0.2" footer="0.2"/><pageSetup paperSize="8" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>"#);
    xlsx::validate_export_sheet_size(&xml)?;
    Ok(xml)
}

pub(crate) fn export(table: PaymentTable, output_path: String) -> Result<String, String> {
    let path = Path::new(&output_path);
    validate_output(path)?;
    let xml = worksheet(&table)?;
    let folder = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let temp = tempfile::Builder::new()
        .prefix(".payment-table-")
        .tempfile_in(folder)
        .map_err(|_| "Не вдалося підготувати запис таблиці у вибрану папку.")?;
    xlsx::write_styled_workbook(temp.path(), SHEET, &xml, STYLES, THEME)?;
    temp.as_file()
        .sync_all()
        .map_err(|_| "Не вдалося завершити запис таблиці виплат.")?;
    validate_output(path)?;
    temp.persist(path).map_err(|_| {
        "Не вдалося зберегти таблицю. Закрийте файл в Excel або виберіть іншу назву."
    })?;
    Ok(output_path)
}

#[cfg(test)]
#[path = "table_tests.rs"]
mod tests;
