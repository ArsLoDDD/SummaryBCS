//! Administrative crew register. Only the six whitelisted columns enter the
//! document model; the other columns of legacy workbooks are never retained.
use crate::xlsx;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

const SHEET_NAME: &str = "Облік екіпажів";
const METADATA_NAME: &str = "CrewRegister";
const MAX_ROWS: usize = 10_000;
const MAX_FILES: usize = 100;
const MAX_XML_BYTES: u64 = 20 * 1024 * 1024;
const COLUMN_WIDTHS: [f64; 6] = [7.0, 13.88, 28.33, 20.33, 39.44, 46.44];
const BODY_MIN_HEIGHT: u16 = 90;
// Microsoft: https://support.microsoft.com/en-us/excel/excel-specifications-and-limits
const MAX_ROW_HEIGHT: u16 = 409;
const HEADERS: [&str; 6] = [
    "№ п/п",
    "Підрозділ",
    "Тип БпАК (№ борта)",
    "Назва екіпажу",
    "Командир екіпажу",
    "Склад екіпажу",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CrewRow {
    pub id: String,
    pub unit: String,
    pub aircraft: String,
    pub crew: String,
    pub commander: String,
    pub members: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CrewDocument {
    pub version: u32,
    pub report_date: String,
    pub unit_name: String,
    pub rows: Vec<CrewRow>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CrewExportRequest {
    pub document: CrewDocument,
    pub output_path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CrewMergeRequest {
    pub paths: Vec<String>,
    pub output_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CrewFieldChange {
    pub field: String,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CrewChange {
    pub id: String,
    pub label: String,
    pub fields: Vec<CrewFieldChange>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CrewComparison {
    pub before_date: String,
    pub after_date: String,
    pub added: Vec<CrewRow>,
    pub removed: Vec<CrewRow>,
    pub changed: Vec<CrewChange>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RowIdentity {
    id: String,
    key: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Metadata {
    version: u32,
    report_date: String,
    unit_name: String,
    rows: Vec<RowIdentity>,
}

fn is_xml_character(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\r') || c >= ' ' && c != '\u{fffe}' && c != '\u{ffff}'
}

pub(crate) fn validate_text(value: &str, label: &str, limit: usize) -> Result<(), String> {
    if value.chars().count() > limit || value.chars().any(|c| !is_xml_character(c)) {
        return Err(format!(
            "Поле «{label}» завелике або містить недопустимі символи."
        ));
    }
    Ok(())
}

fn key(value: &str) -> String {
    value
        .split(|c: char| c.is_whitespace() || c == '\u{feff}')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .to_uppercase()
}

pub(crate) fn validate_date(value: &str) -> Result<(), String> {
    let bytes = value.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes
            .iter()
            .enumerate()
            .any(|(i, b)| i != 4 && i != 7 && !b.is_ascii_digit())
    {
        return Err("Дата звіту має бути у форматі РРРР-ММ-ДД.".into());
    }
    let year = value[..4].parse::<u16>().unwrap_or(0);
    let month = value[5..7].parse::<u8>().unwrap_or(0);
    let day = value[8..].parse::<u8>().unwrap_or(0);
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let maximum = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => 0,
    };
    if !(2000..=2200).contains(&year) || day == 0 || day > maximum {
        return Err("Дата звіту некоректна.".into());
    }
    Ok(())
}

pub fn validate_document(document: &CrewDocument) -> Result<(), String> {
    if document.version != 1 {
        return Err("Версія обліку екіпажів не підтримується.".into());
    }
    validate_date(&document.report_date)?;
    validate_text(&document.unit_name, "Назва підрозділу", 250)?;
    if document.rows.len() > MAX_ROWS {
        return Err(format!("В обліку може бути не більше {MAX_ROWS} рядків."));
    }
    let mut ids = HashSet::new();
    for (index, row) in document.rows.iter().enumerate() {
        if row.id.is_empty() || row.id.len() > 250 || !ids.insert(&row.id) {
            return Err(format!(
                "Рядок {}: відсутній або повторюється ID запису.",
                index + 1
            ));
        }
        validate_text(&row.id, "ID", 250)?;
        for (label, value, limit) in [
            ("Підрозділ", &row.unit, 250),
            ("Тип БпАК (№ борта)", &row.aircraft, 1_000),
            ("Назва екіпажу", &row.crew, 500),
            ("Командир екіпажу", &row.commander, 5_000),
            ("Склад екіпажу", &row.members, 10_000),
        ] {
            validate_text(value, label, limit)?;
        }
    }
    Ok(())
}

fn require_rows(document: &CrewDocument) -> Result<(), String> {
    validate_document(document)?;
    if document.rows.is_empty() {
        return Err("Додайте хоча б один екіпаж.".into());
    }
    for (index, row) in document.rows.iter().enumerate() {
        if key(&row.unit).is_empty() || key(&row.crew).is_empty() {
            return Err(format!(
                "Рядок {}: заповніть підрозділ і назву екіпажу.",
                index + 1
            ));
        }
    }
    Ok(())
}

pub(crate) fn validate_path(path: &Path) -> Result<(), String> {
    if path.as_os_str().len() > 4_096
        || path
            .extension()
            .and_then(|s| s.to_str())
            .is_none_or(|s| !s.eq_ignore_ascii_case("xlsx"))
    {
        return Err("Підтримуються лише файли з розширенням .xlsx.".into());
    }
    Ok(())
}

fn read_entry(archive: &mut ZipArchive<File>, name: &str) -> Result<Option<String>, String> {
    let mut entry = match archive.by_name(name) {
        Ok(entry) => entry,
        Err(zip::result::ZipError::FileNotFound) => return Ok(None),
        Err(_) => return Err("Не вдалося прочитати структуру XLSX.".into()),
    };
    if entry.size() > MAX_XML_BYTES {
        return Err("Внутрішній файл XLSX завеликий.".into());
    }
    let mut xml = String::new();
    entry
        .read_to_string(&mut xml)
        .map_err(|_| "Не вдалося прочитати XML аркуша.".to_string())?;
    Ok(Some(xml))
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn xml_unescape(value: &str) -> String {
    value
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&#10;", "\n")
        .replace("&#13;", "\r")
        .replace("&amp;", "&")
}

fn attribute(fragment: &str, name: &str) -> Option<String> {
    let value = fragment.split_once(&format!("{name}="))?.1;
    let quote = value.chars().next()?;
    if quote != '\'' && quote != '"' {
        return None;
    }
    Some(xml_unescape(value[1..].split_once(quote)?.0))
}

fn parse_metadata(archive: &mut ZipArchive<File>) -> Result<Option<Metadata>, String> {
    let Some(xml) = read_entry(archive, "docProps/custom.xml")? else {
        return Ok(None);
    };
    let xml = xml.replace("<cp:", "<").replace("</cp:", "</");
    for item in xml.split("<property ").skip(1) {
        let Some((opening, content)) = item.split_once('>') else {
            continue;
        };
        if attribute(opening, "name").as_deref() != Some(METADATA_NAME) {
            continue;
        }
        let raw = content
            .split_once("<vt:lpwstr>")
            .and_then(|(_, s)| s.split_once("</vt:lpwstr>"))
            .map(|(s, _)| s)
            .ok_or_else(|| "Пошкоджені службові дані обліку екіпажів.".to_string())?;
        let metadata: Metadata = serde_json::from_str(&xml_unescape(raw))
            .map_err(|_| "Пошкоджені службові дані обліку екіпажів.".to_string())?;
        if metadata.version != 1 || metadata.rows.len() > MAX_ROWS {
            return Err("Версія або розмір службових даних обліку не підтримується.".into());
        }
        validate_date(&metadata.report_date)?;
        validate_text(&metadata.unit_name, "Назва підрозділу", 250)?;
        let mut ids = HashSet::new();
        let mut keys = HashSet::new();
        for row in &metadata.rows {
            if row.id.is_empty()
                || row.id.len() > 250
                || row.key.len() != 64
                || !row.key.bytes().all(|c| c.is_ascii_hexdigit())
                || !ids.insert(&row.id)
                || !keys.insert(&row.key)
            {
                return Err("Некоректні ідентифікатори службових даних обліку.".into());
            }
        }
        return Ok(Some(metadata));
    }
    Ok(None)
}

fn filename_date(path: &Path) -> Result<String, String> {
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
    let bytes = name.as_bytes();
    let mut dates = HashSet::new();
    for index in 0..bytes.len().saturating_sub(9) {
        let part = &bytes[index..index + 10];
        if index > 0 && bytes[index - 1].is_ascii_digit()
            || bytes.get(index + 10).is_some_and(u8::is_ascii_digit)
        {
            continue;
        }
        let candidate = if part[4] == b'-' && part[7] == b'-' {
            String::from_utf8(part.to_vec()).ok()
        } else if part[2] == b'.'
            && part[5] == b'.'
            && part
                .iter()
                .enumerate()
                .all(|(i, b)| i == 2 || i == 5 || b.is_ascii_digit())
        {
            Some(format!(
                "{}-{}-{}",
                std::str::from_utf8(&part[6..]).unwrap_or(""),
                std::str::from_utf8(&part[3..5]).unwrap_or(""),
                std::str::from_utf8(&part[..2]).unwrap_or("")
            ))
        } else {
            None
        };
        if let Some(candidate) = candidate.filter(|s| validate_date(s).is_ok()) {
            dates.insert(candidate);
        }
    }
    if dates.len() != 1 {
        return Err("Не вдалося однозначно визначити дату. Додайте до назви файла дату ДД.ММ.РРРР або РРРР-ММ-ДД.".into());
    }
    Ok(dates.into_iter().next().unwrap())
}

fn cell(row: &xlsx::SheetRow, column: usize) -> &str {
    row.cells.get(column).map_or("", |c| c.value.as_str())
}

#[derive(Clone, Copy)]
enum Layout {
    Register,
    Legacy,
}

fn header_layout(row: &xlsx::SheetRow) -> Option<Layout> {
    if HEADERS
        .iter()
        .enumerate()
        .all(|(i, h)| key(cell(row, i)) == key(h))
    {
        return Some(Layout::Register);
    }
    (key(cell(row, 0)) == key(HEADERS[0])
        && key(cell(row, 1)) == key(HEADERS[1])
        && key(cell(row, 2)) == key(HEADERS[2])
        && key(cell(row, 3)).starts_with("НАЙМЕНУВАННЯ ЕКІПАЖУ")
        && key(cell(row, 5)).starts_with("КОМАНДИР ЕКІПАЖУ")
        && key(cell(row, 6)).starts_with("ПІБ СКЛАДУ ЕКІПАЖУ"))
    .then_some(Layout::Legacy)
}

fn strip_legacy_crew(value: &str) -> String {
    value
        .trim()
        .lines()
        .next()
        .unwrap_or("")
        .split('(')
        .next()
        .unwrap_or("")
        .trim()
        .to_string()
}

fn row_key(row: &CrewRow, occurrence: usize) -> String {
    let identity =
        serde_json::to_vec(&(key(&row.unit), key(&row.crew), occurrence)).unwrap_or_default();
    format!("{:x}", Sha256::digest(identity))
}

fn assign_ids(rows: &mut [CrewRow], metadata: Option<&Metadata>) {
    let saved = metadata
        .map(|m| {
            m.rows
                .iter()
                .map(|r| (r.key.as_str(), r.id.as_str()))
                .collect::<HashMap<_, _>>()
        })
        .unwrap_or_default();
    let mut occurrences = HashMap::new();
    let mut ids = HashSet::new();
    for row in rows {
        let count = occurrences
            .entry((key(&row.unit), key(&row.crew)))
            .or_insert(0usize);
        *count += 1;
        let semantic_key = row_key(row, *count);
        let candidate = saved
            .get(semantic_key.as_str())
            .map_or_else(|| format!("crew-{semantic_key}"), |id| (*id).to_string());
        row.id = if ids.insert(candidate.clone()) {
            candidate
        } else {
            format!("crew-{semantic_key}")
        };
        ids.insert(row.id.clone());
    }
}

fn parse_rows(rows: &[xlsx::SheetRow]) -> Result<Option<Vec<CrewRow>>, String> {
    let Some((header, layout)) = rows
        .iter()
        .enumerate()
        .find_map(|(i, row)| header_layout(row).map(|layout| (i, layout)))
    else {
        return Ok(None);
    };
    let columns = match layout {
        Layout::Register => [1, 2, 3, 4, 5],
        Layout::Legacy => [1, 2, 3, 5, 6],
    };
    let column_count = match layout {
        Layout::Register => 6,
        Layout::Legacy => 14,
    };
    let mut imported = Vec::new();
    for (index, row) in rows.iter().enumerate().skip(header + 1) {
        if index == header + 1
            && (0..column_count).all(|i| cell(row, i).trim() == (i + 1).to_string())
        {
            continue;
        }
        if header_layout(row).is_some() {
            continue;
        }
        let numbered_register_row = matches!(layout, Layout::Register)
            && cell(row, 0).trim().parse::<usize>().is_ok_and(|n| n > 0);
        if columns.iter().all(|i| key(cell(row, *i)).is_empty()) && !numbered_register_row {
            continue;
        }
        if columns
            .iter()
            .any(|i| row.cells.get(*i).is_some_and(|c| c.has_formula))
        {
            return Err(format!("Рядок {}: у дозволених облікових полях є формула. Збережіть її результат як звичайне значення.", row.number));
        }
        imported.push(CrewRow {
            id: String::new(),
            unit: cell(row, columns[0]).to_string(),
            aircraft: cell(row, columns[1]).to_string(),
            crew: match layout {
                Layout::Legacy => strip_legacy_crew(cell(row, columns[2])),
                Layout::Register => cell(row, columns[2]).to_string(),
            },
            commander: cell(row, columns[3]).to_string(),
            members: cell(row, columns[4]).to_string(),
        });
        if imported.len() > MAX_ROWS {
            return Err(format!("В обліку може бути не більше {MAX_ROWS} рядків."));
        }
    }
    Ok(Some(imported))
}

pub fn import_document(path: String) -> Result<CrewDocument, String> {
    let path = PathBuf::from(path);
    validate_path(&path)?;
    let metadata = fs::metadata(&path).map_err(|_| "Обраний файл недоступний.".to_string())?;
    if !metadata.is_file() || metadata.len() > xlsx::MAX_ARCHIVE_BYTES {
        return Err("Оберіть XLSX-файл розміром не більше 25 МБ.".into());
    }
    let file = File::open(&path).map_err(|_| "Не вдалося відкрити файл.".to_string())?;
    let mut archive =
        ZipArchive::new(file).map_err(|_| "Файл пошкоджений або не є XLSX.".to_string())?;
    xlsx::validate_archive(&mut archive)?;
    let metadata = parse_metadata(&mut archive)?;
    let workbook = read_entry(&mut archive, "xl/workbook.xml")?
        .ok_or_else(|| "Відсутня структура книги XLSX.".to_string())?;
    let workbook = workbook.replace("<x:", "<").replace("</x:", "</");
    let names = workbook
        .split("<sheet ")
        .skip(1)
        .filter_map(|s| s.split_once('>').and_then(|(s, _)| attribute(s, "name")))
        .collect::<Vec<_>>();
    let mut found = Vec::new();
    let mut recognized = false;
    for name in names {
        let rows = xlsx::read_sheet(&mut archive, &name)?;
        if let Some(rows) = parse_rows(&rows)? {
            recognized = true;
            if !rows.is_empty() {
                found.push(rows);
            }
        }
    }
    if !recognized {
        return Err("Не знайдено аркуш із колонками обліку екіпажів.".into());
    }
    if found.len() > 1 {
        return Err(
            "У файлі декілька заповнених аркушів екіпажів. Залиште один аркуш для імпорту.".into(),
        );
    }
    let mut rows = found.pop().unwrap_or_default();
    assign_ids(&mut rows, metadata.as_ref());
    let report_date = match &metadata {
        Some(m) => m.report_date.clone(),
        None => filename_date(&path)?,
    };
    let unit_name = match &metadata {
        Some(m) => m.unit_name.clone(),
        None => combined_unit_name(&rows),
    };
    let document = CrewDocument {
        version: 1,
        report_date,
        unit_name,
        rows,
    };
    validate_document(&document)?;
    Ok(document)
}

fn combined_unit_name(rows: &[CrewRow]) -> String {
    let mut units = Vec::new();
    for row in rows {
        if !key(&row.unit).is_empty() && !units.iter().any(|u: &String| key(u) == key(&row.unit)) {
            units.push(row.unit.clone());
        }
    }
    if units.len() == 1 {
        units.remove(0)
    } else {
        "Зведений облік екіпажів".into()
    }
}

pub fn preview_documents(paths: Vec<String>) -> Result<CrewDocument, String> {
    if paths.is_empty() || paths.len() > MAX_FILES {
        return Err(format!("Оберіть від 1 до {MAX_FILES} файлів."));
    }
    let mut sources = HashSet::new();
    let mut rows = Vec::new();
    let mut report_date = None;
    let mut used_ids = HashSet::new();
    for path in paths {
        let canonical =
            fs::canonicalize(&path).map_err(|_| "Обраний файл недоступний.".to_string())?;
        if !sources.insert(canonical) {
            return Err("Той самий файл додано до зведення декілька разів.".into());
        }
        let document = import_document(path)?;
        require_rows(&document)?;
        if report_date
            .as_ref()
            .is_some_and(|date| date != &document.report_date)
        {
            return Err("Для зведення оберіть файли за одну дату.".into());
        }
        report_date = Some(document.report_date);
        for mut row in document.rows {
            if !used_ids.insert(row.id.clone()) {
                let mut occurrence = 2usize;
                loop {
                    let candidate = format!(
                        "crew-{:x}",
                        Sha256::digest(format!("{}:{occurrence}", row.id).as_bytes())
                    );
                    if used_ids.insert(candidate.clone()) {
                        row.id = candidate;
                        break;
                    }
                    occurrence += 1;
                }
            }
            rows.push(row);
            if rows.len() > MAX_ROWS {
                return Err(format!("У зведенні може бути не більше {MAX_ROWS} рядків."));
            }
        }
    }
    let document = CrewDocument {
        version: 1,
        report_date: report_date.unwrap(),
        unit_name: combined_unit_name(&rows),
        rows,
    };
    require_rows(&document)?;
    Ok(document)
}

pub fn merge_documents(request: CrewMergeRequest) -> Result<String, String> {
    let output = Path::new(&request.output_path);
    validate_path(output)?;
    if let Ok(output) = fs::canonicalize(output) {
        for input in &request.paths {
            if fs::canonicalize(input).is_ok_and(|input| input == output) {
                return Err(
                    "Збережіть зведення в окремий файл, щоб зберегти джерело без змін.".into(),
                );
            }
        }
    }
    let document = preview_documents(request.paths)?;
    export_document(CrewExportRequest {
        document,
        output_path: request.output_path,
    })
}

pub fn compare_documents(
    before: &CrewDocument,
    after: &CrewDocument,
) -> Result<CrewComparison, String> {
    require_rows(before)?;
    require_rows(after)?;
    if before.report_date > after.report_date {
        return Err("Дата попереднього звіту пізніша за дату нового.".into());
    }
    if key(&before.unit_name) != key(&after.unit_name) {
        return Err("Для порівняння оберіть звіти одного підрозділу або два зведені звіти.".into());
    }
    let previous = before
        .rows
        .iter()
        .map(|r| (r.id.as_str(), r))
        .collect::<HashMap<_, _>>();
    let current = after
        .rows
        .iter()
        .map(|r| (r.id.as_str(), r))
        .collect::<HashMap<_, _>>();
    let mut result = CrewComparison {
        before_date: before.report_date.clone(),
        after_date: after.report_date.clone(),
        added: Vec::new(),
        removed: Vec::new(),
        changed: Vec::new(),
        warnings: Vec::new(),
    };
    for row in &after.rows {
        let Some(old) = previous.get(row.id.as_str()) else {
            result.added.push(row.clone());
            continue;
        };
        let mut fields = Vec::new();
        for (field, before, after) in [
            ("unit", &old.unit, &row.unit),
            ("aircraft", &old.aircraft, &row.aircraft),
            ("crew", &old.crew, &row.crew),
            ("commander", &old.commander, &row.commander),
            ("members", &old.members, &row.members),
        ] {
            if before != after {
                fields.push(CrewFieldChange {
                    field: field.into(),
                    before: before.clone(),
                    after: after.clone(),
                });
            }
        }
        if !fields.is_empty() {
            result.changed.push(CrewChange {
                id: row.id.clone(),
                label: format!("{} — {}", row.unit, row.crew),
                fields,
            });
        }
    }
    for row in &before.rows {
        if !current.contains_key(row.id.as_str()) {
            result.removed.push(row.clone());
        }
    }
    for (label, document) in [("Попередній", before), ("Новий", after)] {
        let mut seen = HashSet::new();
        if document
            .rows
            .iter()
            .any(|r| !seen.insert((key(&r.unit), key(&r.crew))))
        {
            result.warnings.push(format!("{label} звіт містить повторні назви екіпажів в одному підрозділі. Усі рядки збережено окремо; порядок повторів впливає на зіставлення."));
        }
    }
    if !result.added.is_empty() && !result.removed.is_empty() {
        result.warnings.push("Записи зі зміненими назвами після імпорту зовнішнього файла можуть відображатися як видалені та додані. Дані не об’єднуються автоматично.".into());
    }
    Ok(result)
}

fn inline_cell(reference: &str, value: &str, style: usize) -> String {
    format!("<c r=\"{reference}\" s=\"{style}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>", xml_escape(value))
}

// Conservative Times New Roman 14-point advances. Wide glyphs and word-boundary
// wrapping need more room than a raw character count, particularly in column B.
fn glyph_width(character: char) -> f64 {
    let em = match character {
        '\t' => 1.0,
        ' ' | '\u{a0}' => 0.25,
        'i' | 'l' | 'I' | '|' | '!' | '.' | ',' | ':' | ';' | '\'' | '`' => 0.32,
        'm' | 'w' | 'М' | 'Ш' | 'Щ' | 'Ж' | 'Ю' | 'Ф' | 'Ы' => 1.0,
        'M' | 'W' => 1.0,
        'ж' | 'ш' | 'щ' | 'ю' | 'ф' | 'ы' => 0.8,
        '\u{300}'..='\u{36f}' | '\u{200b}' | '\u{200d}' | '\u{feff}' => 0.0,
        c if c.is_ascii_digit() => 0.5,
        c if c.is_uppercase() => 0.78,
        c if c.is_lowercase() => 0.58,
        c if c >= '\u{2e80}' => 1.2,
        _ => 0.75,
    };
    14.0 * em
}

pub(crate) fn wrapped_line_count(value: &str, column_width: f64) -> usize {
    // The reference workbook's Normal font is Calibri 11: its 7-pixel digit
    // advance is 5.25 points. Body text is separately Times New Roman 14.
    // Leave conservative room for cell padding, borders and substitution.
    let available = column_width * 5.25 - 4.0;
    let normalized = value.replace("\r\n", "\n").replace('\r', "\n");
    normalized
        .split('\n')
        .map(|paragraph| {
            let mut lines = 1usize;
            let mut used = 0.0;
            for token in paragraph.split_inclusive(char::is_whitespace) {
                let word = token.trim_end_matches(char::is_whitespace);
                let width = word.chars().map(glyph_width).sum::<f64>();
                if !word.is_empty() && used > 0.0 && used + width > available {
                    lines += 1;
                    used = 0.0;
                }
                for character in word.chars() {
                    let width = glyph_width(character);
                    if used > 0.0 && used + width > available {
                        lines += 1;
                        used = 0.0;
                    }
                    used += width;
                }
                // Trailing whitespace can be dropped at a word-wrap boundary;
                // it must not create an otherwise empty extra line.
                used = (used + token[word.len()..].chars().map(glyph_width).sum::<f64>())
                    .min(available);
            }
            lines
        })
        .sum()
}

fn body_row_height(row: &CrewRow, index: usize) -> Result<u16, String> {
    let mut height = BODY_MIN_HEIGHT;
    for (column, value) in [
        &row.unit,
        &row.aircraft,
        &row.crew,
        &row.commander,
        &row.members,
    ]
    .iter()
    .enumerate()
    {
        let lines = wrapped_line_count(value, COLUMN_WIDTHS[column + 1]);
        let required = lines.saturating_mul(18).saturating_add(8);
        if required > usize::from(MAX_ROW_HEIGHT) {
            return Err(format!("Рядок {}, поле «{}»: текст не вміщується у максимальну висоту рядка Excel (409 пунктів). Скоротіть текст або кількість переносів перед експортом. Файл не змінено.", index + 1, HEADERS[column + 1]));
        }
        height = height.max(required as u16);
    }
    Ok(height)
}

fn build_sheet(document: &CrewDocument) -> Result<String, String> {
    let end = document.rows.len() + 2;
    let mut xml = format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetPr><pageSetUpPr fitToPage=\"1\"/></sheetPr><dimension ref=\"A1:F{end}\"/><sheetViews><sheetView workbookViewId=\"0\" showGridLines=\"0\"><pane ySplit=\"2\" topLeftCell=\"A3\" activePane=\"bottomLeft\" state=\"frozen\"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight=\"90\"/><cols>");
    for (index, width) in COLUMN_WIDTHS.iter().enumerate() {
        xml.push_str(&format!(
            "<col min=\"{}\" max=\"{}\" width=\"{width}\" customWidth=\"1\"/>",
            index + 1,
            index + 1
        ));
    }
    xml.push_str("</cols><sheetData><row r=\"1\" ht=\"126\" customHeight=\"1\">");
    for (index, value) in HEADERS.iter().enumerate() {
        xml.push_str(&inline_cell(
            &format!("{}1", (b'A' + index as u8) as char),
            value,
            1,
        ));
    }
    xml.push_str("</row><row r=\"2\" ht=\"23.25\" customHeight=\"1\">");
    for index in 0..6 {
        xml.push_str(&format!(
            "<c r=\"{}2\" s=\"2\"><v>{}</v></c>",
            (b'A' + index) as char,
            index + 1
        ));
    }
    xml.push_str("</row>");
    for (index, row) in document.rows.iter().enumerate() {
        let number = index + 3;
        let height = body_row_height(row, index)?;
        xml.push_str(&format!("<row r=\"{number}\" ht=\"{height}\" customHeight=\"1\"><c r=\"A{number}\" s=\"2\"><v>{}</v></c>", index + 1));
        for (column, value) in [
            &row.unit,
            &row.aircraft,
            &row.crew,
            &row.commander,
            &row.members,
        ]
        .iter()
        .enumerate()
        {
            xml.push_str(&inline_cell(
                &format!("{}{number}", (b'B' + column as u8) as char),
                value,
                2,
            ));
        }
        xml.push_str("</row>");
    }
    xml.push_str("</sheetData><printOptions horizontalCentered=\"1\"/><pageMargins left=\"0.25\" right=\"0.25\" top=\"0.5\" bottom=\"0.5\" header=\"0.2\" footer=\"0.2\"/><pageSetup paperSize=\"9\" orientation=\"landscape\" fitToWidth=\"1\" fitToHeight=\"0\"/></worksheet>");
    Ok(xml)
}

const STYLES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font><font><sz val="16"/><color rgb="FF000000"/><name val="Times New Roman"/><family val="1"/></font><font><sz val="14"/><color rgb="FF000000"/><name val="Times New Roman"/><family val="1"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>"#;

pub fn export_document(request: CrewExportRequest) -> Result<String, String> {
    require_rows(&request.document)?;
    write_document(request)
}

/// A recovery copy may contain unfinished rows; it never changes the saved draft.
pub fn export_backup_document(request: CrewExportRequest) -> Result<String, String> {
    validate_document(&request.document)?;
    write_document(request)
}

fn write_document(request: CrewExportRequest) -> Result<String, String> {
    let output = PathBuf::from(&request.output_path);
    validate_path(&output)?;
    let sheet = build_sheet(&request.document)?;
    xlsx::validate_export_sheet_size(&sheet)?;
    let mut occurrences = HashMap::new();
    let identities = request
        .document
        .rows
        .iter()
        .map(|row| {
            let occurrence = occurrences
                .entry((key(&row.unit), key(&row.crew)))
                .or_insert(0usize);
            *occurrence += 1;
            RowIdentity {
                id: row.id.clone(),
                key: row_key(row, *occurrence),
            }
        })
        .collect();
    let metadata = Metadata {
        version: 1,
        report_date: request.document.report_date,
        unit_name: request.document.unit_name,
        rows: identities,
    };
    let metadata = serde_json::to_string(&metadata)
        .map_err(|_| "Не вдалося підготувати службові дані.".to_string())?;
    let custom = format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/custom-properties\" xmlns:vt=\"http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes\"><property fmtid=\"{{D5CDD505-2E9C-101B-9397-08002B2CF9AE}}\" pid=\"2\" name=\"{METADATA_NAME}\"><vt:lpwstr>{}</vt:lpwstr></property></Properties>", xml_escape(&metadata));
    let content_types = "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/><Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/><Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/><Override PartName=\"/docProps/custom.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.custom-properties+xml\"/></Types>";
    let relationships = "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/><Relationship Id=\"rIdCustom\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties\" Target=\"docProps/custom.xml\"/></Relationships>";
    let workbook_relationships = "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/><Relationship Id=\"rIdStyles\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/></Relationships>";
    let workbook = format!("<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets><sheet name=\"{SHEET_NAME}\" sheetId=\"1\" r:id=\"rId1\"/></sheets><definedNames><definedName name=\"_xlnm.Print_Titles\" localSheetId=\"0\">'{SHEET_NAME}'!$1:$2</definedName></definedNames></workbook>");
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut random = [0u8; 16];
    getrandom::getrandom(&mut random)
        .map_err(|_| "Не вдалося створити тимчасовий файл.".to_string())?;
    let temporary = parent.join(format!(
        ".crew-export-{:x}.tmp",
        u128::from_le_bytes(random)
    ));
    let result = (|| {
        let file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(|_| "Не вдалося створити Excel-файл у вибраній папці.".to_string())?;
        let mut archive = ZipWriter::new(file);
        for (name, content) in [
            ("[Content_Types].xml", content_types),
            ("_rels/.rels", relationships),
            ("xl/_rels/workbook.xml.rels", workbook_relationships),
            ("xl/workbook.xml", workbook.as_str()),
            ("xl/styles.xml", STYLES),
            ("docProps/custom.xml", custom.as_str()),
            ("xl/worksheets/sheet1.xml", sheet.as_str()),
        ] {
            archive
                .start_file(name, SimpleFileOptions::default())
                .map_err(|_| "Не вдалося сформувати Excel-файл.".to_string())?;
            archive
                .write_all(content.as_bytes())
                .map_err(|_| "Не вдалося записати Excel-файл.".to_string())?;
        }
        archive
            .finish()
            .and_then(|f| f.sync_all().map_err(zip::result::ZipError::Io))
            .map_err(|_| "Не вдалося завершити Excel-файл.".to_string())?;
        fs::rename(&temporary, &output).map_err(|_| {
            "Не вдалося зберегти Excel-файл. Перевірте, чи він не відкритий в іншій програмі."
                .to_string()
        })?;
        Ok(request.output_path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_export_preserves_unfinished_and_empty_rows() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("recovery.xlsx");
        let mut original = document();
        original.rows[0].unit.clear();
        original.rows[0].crew.clear();
        original.rows[0].members = "Приклад\nДругий рядок".into();
        original.rows.push(CrewRow {
            id: "empty-slot".into(),
            unit: String::new(),
            aircraft: String::new(),
            crew: String::new(),
            commander: String::new(),
            members: String::new(),
        });
        assert!(export_document(CrewExportRequest {
            document: original.clone(),
            output_path: path.to_string_lossy().into(),
        })
        .is_err());
        export_backup_document(CrewExportRequest {
            document: original.clone(),
            output_path: path.to_string_lossy().into(),
        })
        .unwrap();
        assert_eq!(
            import_document(path.to_string_lossy().into()).unwrap(),
            original
        );
    }

    fn row(id: &str, unit: &str, crew: &str) -> CrewRow {
        CrewRow {
            id: id.into(),
            unit: unit.into(),
            aircraft: "001, навчальний борт".into(),
            crew: crew.into(),
            commander: "ТЕСТОВИЙ Іван\n«Приклад»".into(),
            members: "УЧАСНИК Петро\nДРУГИЙ Марко".into(),
        }
    }

    fn document() -> CrewDocument {
        CrewDocument {
            version: 1,
            report_date: "2026-12-08".into(),
            unit_name: "Тестовий підрозділ".into(),
            rows: vec![
                row("persistent-1", "Тестовий підрозділ", "Приклад & <тест>"),
                row(
                    "persistent-2",
                    "Тестовий підрозділ",
                    "Другий (облікова назва)\nДруга лінія",
                ),
            ],
        }
    }

    fn export(path: &Path, document: CrewDocument) {
        export_document(CrewExportRequest {
            document,
            output_path: path.to_string_lossy().into(),
        })
        .unwrap();
    }

    fn zip_text(path: &Path, name: &str) -> String {
        let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
        read_entry(&mut archive, name).unwrap().unwrap()
    }

    fn replace_zip_entry(path: &Path, name: &str, replacement: &str) {
        let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
        let mut entries = Vec::new();
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).unwrap();
            let entry_name = entry.name().to_string();
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).unwrap();
            entries.push((entry_name, bytes));
        }
        drop(archive);
        let mut writer = ZipWriter::new(File::create(path).unwrap());
        for (entry_name, bytes) in entries {
            writer
                .start_file(&entry_name, SimpleFileOptions::default())
                .unwrap();
            writer
                .write_all(if entry_name == name {
                    replacement.as_bytes()
                } else {
                    &bytes
                })
                .unwrap();
        }
        writer.finish().unwrap();
    }

    #[test]
    fn metadata_keeps_ids_with_external_row_reordering_and_rejects_corruption() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("no-date.xlsx");
        let original = document();
        export(&path, original.clone());
        let mut reordered = original.clone();
        reordered.rows.reverse();
        replace_zip_entry(
            &path,
            "xl/worksheets/sheet1.xml",
            &build_sheet(&reordered).unwrap(),
        );
        assert_eq!(
            import_document(path.to_string_lossy().into()).unwrap(),
            reordered
        );
        let metadata = zip_text(&path, "docProps/custom.xml").replace("2026-12-08", "2026-02-30");
        replace_zip_entry(&path, "docProps/custom.xml", &metadata);
        assert!(import_document(path.to_string_lossy().into())
            .unwrap_err()
            .contains("Дата"));
    }

    #[test]
    fn export_import_preserves_every_field_ids_order_and_only_six_columns() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("renamed-without-date.xlsx");
        let mut original = document();
        original.rows[0].members = "=HYPERLINK(\"example\")\n00012 & <literal>".into();
        export(&path, original.clone());
        assert_eq!(
            import_document(path.to_string_lossy().into()).unwrap(),
            original
        );
        let sheet = zip_text(&path, "xl/worksheets/sheet1.xml");
        assert!(sheet.contains("A1:F4"));
        assert!(!sheet.contains("r=\"G"));
        assert!(!sheet.contains("<f>"));
        assert!(sheet.contains("ht=\"126\""));
        assert!(sheet.contains("ht=\"23.25\""));
        assert!(sheet.contains("ht=\"90\""));
        assert!(sheet.contains("pageSetUpPr fitToPage=\"1\""));
        let styles = zip_text(&path, "xl/styles.xml");
        assert!(styles.contains("<fonts count=\"3\"><font><sz val=\"11\"/><color rgb=\"FF000000\"/><name val=\"Calibri\"/>"));
        assert!(styles.contains("fontId=\"2\" fillId=\"0\" borderId=\"1\""));
        assert!(styles.contains("Times New Roman"));
        assert!(styles.contains("horizontal=\"center\" vertical=\"center\" wrapText=\"1\""));
        assert!(!styles.contains("<b/>"));
    }

    #[test]
    fn multiline_and_wrapped_cells_expand_height_and_keep_all_fields() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("expanded.xlsx");
        let mut original = document();
        original.rows[0].members = (1..=8)
            .map(|i| format!("УЧАСНИК Марко № {i}"))
            .collect::<Vec<_>>()
            .join("\n");
        original.rows[1].members = (1..=12)
            .map(|i| format!("УЧАСНИК Петро № {i}"))
            .collect::<Vec<_>>()
            .join("\r\n");
        original
            .rows
            .push(row("normal-3", "Підрозділ", "Звичайний"));
        let first_height = body_row_height(&original.rows[0], 0).unwrap();
        let second_height = body_row_height(&original.rows[1], 1).unwrap();
        assert!(first_height > BODY_MIN_HEIGHT);
        assert!(second_height > first_height && second_height <= MAX_ROW_HEIGHT);
        assert_eq!(body_row_height(&original.rows[2], 2).unwrap(), 90);
        export(&path, original.clone());
        assert_eq!(
            import_document(path.to_string_lossy().into()).unwrap(),
            original
        );
        let sheet = zip_text(&path, "xl/worksheets/sheet1.xml");
        assert!(sheet.contains(&format!("<row r=\"3\" ht=\"{first_height}\"")));
        assert!(sheet.contains(&format!("<row r=\"4\" ht=\"{second_height}\"")));
        assert!(sheet.contains("<row r=\"5\" ht=\"90\""));
        // Every administrative field participates, including long words with
        // no spaces and explicit blank lines; the text itself is unchanged.
        for field in 0..5 {
            let mut changed = document();
            let row = &mut changed.rows[0];
            let value = if field == 0 {
                "Відділ ".repeat(8)
            } else {
                "W".repeat(120)
            };
            match field {
                0 => row.unit = value,
                1 => row.aircraft = value,
                2 => row.crew = value,
                3 => row.commander = value,
                _ => row.members = value,
            }
            assert!(
                body_row_height(&changed.rows[0], 0).unwrap() > 90,
                "field {field}"
            );
            export(&path, changed.clone());
            assert_eq!(
                import_document(path.to_string_lossy().into()).unwrap(),
                changed
            );
        }
        assert_eq!(wrapped_line_count("рядок\n\n", COLUMN_WIDTHS[5]), 3);
    }

    #[test]
    fn unrepresentable_height_is_rejected_before_creating_or_replacing_output() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("existing.xlsx");
        fs::write(&path, b"original-output").unwrap();
        let mut oversized = document();
        oversized.rows[0].members = "УЧАСНИК\n".repeat(30);
        validate_document(&oversized).unwrap();
        let error = export_document(CrewExportRequest {
            document: oversized.clone(),
            output_path: path.to_string_lossy().into(),
        })
        .unwrap_err();
        assert!(
            error.contains("Рядок 1") && error.contains("Склад екіпажу") && error.contains("409")
        );
        assert_eq!(fs::read(&path).unwrap(), b"original-output");
        let absent = dir.path().join("not-created.xlsx");
        assert!(export_document(CrewExportRequest {
            document: oversized,
            output_path: absent.to_string_lossy().into()
        })
        .is_err());
        assert!(!absent.exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    fn synthetic_legacy(path: &Path, formula: bool) {
        let labels = [
            "№ п/п",
            "Підрозділ",
            "Тип БпАК (№ борта)",
            "Найменування екіпажу\n(позиція)",
            "IGNORE-HEADER-4",
            "Командир екіпажу БпАК, позивний",
            "ПІБ складу екіпажу БпАК",
            "IGNORE-7",
            "IGNORE-8",
            "IGNORE-9",
            "IGNORE-10",
            "IGNORE-11",
            "IGNORE-12",
            "IGNORE-13",
        ];
        let mut sheet = String::from("<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData><row r=\"1\">");
        for (index, value) in labels.iter().enumerate() {
            sheet.push_str(&inline_cell(
                &format!("{}1", (b'A' + index as u8) as char),
                value,
                0,
            ));
        }
        sheet.push_str("</row><row r=\"2\">");
        for index in 0..14 {
            sheet.push_str(&format!(
                "<c r=\"{}2\"><v>{}</v></c>",
                (b'A' + index) as char,
                index + 1
            ));
        }
        sheet.push_str("</row>");
        for index in 0..3 {
            let number = index + 3;
            sheet.push_str(&format!("<row r=\"{number}\">"));
            let crew = if index == 2 {
                "Другий (OMIT-PARENTHESIS)"
            } else {
                "Перший\nOMIT-NEWLINE"
            };
            let values = [
                "1",
                "Адмін підрозділ",
                "00012",
                crew,
                "OMIT-4",
                "ТЕСТОВИЙ Іван, Приклад",
                "УЧАСНИК Марко",
                "OMIT-7",
                "OMIT-8",
                "OMIT-9",
                "OMIT-10",
                "OMIT-11",
                "OMIT-12",
                "OMIT-13",
            ];
            for (column, value) in values.iter().enumerate() {
                if formula && column == 5 {
                    sheet.push_str(&format!("<c r=\"F{number}\"><f>1+1</f><v>2</v></c>"));
                } else {
                    sheet.push_str(&inline_cell(
                        &format!("{}{number}", (b'A' + column as u8) as char),
                        value,
                        0,
                    ));
                }
            }
            sheet.push_str("</row>");
        }
        sheet.push_str("</sheetData></worksheet>");
        xlsx::write_styled_workbook(
            path,
            "Джерело",
            &sheet,
            STYLES,
            include_str!("../resources/bcs-reference-theme.xml"),
        )
        .unwrap();
    }

    #[test]
    fn legacy_import_strips_unapproved_columns_and_position_suffix_keeps_duplicates() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("synthetic_08.12.2026.xlsx");
        synthetic_legacy(&path, false);
        let first = import_document(path.to_string_lossy().into()).unwrap();
        assert_eq!(first.rows.len(), 3);
        assert_eq!(first.rows[0].crew, "Перший");
        assert_eq!(first.rows[1].crew, "Перший");
        assert_eq!(first.rows[2].crew, "Другий");
        assert_eq!(first.rows[0].aircraft, "00012");
        assert_ne!(first.rows[0].id, first.rows[1].id);
        assert_eq!(first.report_date, "2026-12-08");
        let serialized = serde_json::to_string(&first).unwrap();
        assert!(!serialized.contains("OMIT"));
        let second_path = dir.path().join("synthetic_09.12.2026.xlsx");
        fs::copy(&path, &second_path).unwrap();
        let second = import_document(second_path.to_string_lossy().into()).unwrap();
        assert_eq!(first.rows, second.rows);
        let output = dir.path().join("safe.xlsx");
        export(&output, first.clone());
        assert_eq!(
            first,
            import_document(output.to_string_lossy().into()).unwrap()
        );
        assert!(!zip_text(&output, "xl/worksheets/sheet1.xml").contains("OMIT"));
        assert!(!compare_documents(&first, &second)
            .unwrap()
            .warnings
            .is_empty());
    }

    #[test]
    fn merging_keeps_input_order_and_duplicate_rows_without_duplicate_ids() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first.xlsx");
        let second = dir.path().join("second.xlsx");
        export(&first, document());
        export(&second, document());
        let before = fs::read(&first).unwrap();
        assert!(merge_documents(CrewMergeRequest {
            paths: vec![
                first.to_string_lossy().into(),
                second.to_string_lossy().into()
            ],
            output_path: first.to_string_lossy().into()
        })
        .is_err());
        assert_eq!(fs::read(&first).unwrap(), before);
        let merged = preview_documents(vec![
            first.to_string_lossy().into(),
            second.to_string_lossy().into(),
        ])
        .unwrap();
        assert_eq!(merged.rows.len(), 4);
        assert_eq!(merged.rows[0].crew, merged.rows[2].crew);
        assert_ne!(merged.rows[0].id, merged.rows[2].id);
        assert_eq!(merged.rows[1].crew, merged.rows[3].crew);
        let output = dir.path().join("merged.xlsx");
        export(&output, merged.clone());
        assert_eq!(
            import_document(output.to_string_lossy().into()).unwrap(),
            merged
        );
        assert!(preview_documents(vec![
            first.to_string_lossy().into(),
            first.to_string_lossy().into()
        ])
        .is_err());
        let mut later = document();
        later.report_date = "2026-12-09".into();
        export(&second, later);
        assert!(preview_documents(vec![
            first.to_string_lossy().into(),
            second.to_string_lossy().into()
        ])
        .is_err());
    }

    #[test]
    fn comparison_detects_all_fields_added_removed_and_validates_dates_scope() {
        let before = document();
        let mut after = before.clone();
        after.report_date = "2026-12-09".into();
        after.rows.pop();
        let changed = &mut after.rows[0];
        changed.unit += " зміна";
        changed.aircraft += " зміна";
        changed.crew += " зміна";
        changed.commander += " зміна";
        changed.members += " зміна";
        after
            .rows
            .push(row("new-id", "Тестовий підрозділ", "Новий"));
        let comparison = compare_documents(&before, &after).unwrap();
        assert_eq!(comparison.added.len(), 1);
        assert_eq!(comparison.removed.len(), 1);
        assert_eq!(comparison.changed.len(), 1);
        assert_eq!(comparison.changed[0].fields.len(), 5);
        assert!(compare_documents(&after, &before).is_err());
        assert!(compare_documents(&before, &before)
            .unwrap()
            .changed
            .is_empty());
        after.unit_name = "Інший".into();
        assert!(compare_documents(&before, &after).is_err());
        after = before.clone();
        after.rows.clear();
        assert!(compare_documents(&before, &after).is_err());
    }

    #[test]
    fn calendar_empty_drafts_invalid_ids_and_unknown_fields_are_checked() {
        for date in ["2024-02-29", "2100-02-28", "2200-12-31"] {
            assert!(validate_date(date).is_ok());
        }
        for date in [
            "2025-02-29",
            "2100-02-29",
            "2026-04-31",
            "2026-00-01",
            "2026-12-00",
            "2026-1-01",
            "1999-12-31",
            "2026-12-08x",
            "0000-01-01",
        ] {
            assert!(validate_date(date).is_err(), "{date}");
        }
        assert_eq!(
            filename_date(Path::new("safe_2026-12-08.xlsx")).unwrap(),
            "2026-12-08"
        );
        assert!(filename_date(Path::new("no-date.xlsx")).is_err());
        assert!(filename_date(Path::new("2026-12-08_09.12.2026.xlsx")).is_err());
        let mut empty = document();
        empty.rows.clear();
        assert!(validate_document(&empty).is_ok());
        assert!(require_rows(&empty).is_err());
        let mut invalid = document();
        invalid.rows[1].id = invalid.rows[0].id.clone();
        assert!(validate_document(&invalid).is_err());
        let mut extra = serde_json::to_value(document()).unwrap();
        extra["rows"][0]["location"] = "not permitted".into();
        assert!(serde_json::from_value::<CrewDocument>(extra).is_err());
    }

    #[test]
    fn rejects_formulas_macros_and_invalid_paths_without_replacing_output() {
        let dir = tempfile::tempdir().unwrap();
        let formula = dir.path().join("formula_08.12.2026.xlsx");
        synthetic_legacy(&formula, true);
        assert!(import_document(formula.to_string_lossy().into())
            .unwrap_err()
            .contains("формула"));
        let macro_file = dir.path().join("macro_08.12.2026.xlsx");
        let mut zip = ZipWriter::new(File::create(&macro_file).unwrap());
        zip.start_file("xl/vbaProject.bin", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"test").unwrap();
        zip.finish().unwrap();
        assert!(import_document(macro_file.to_string_lossy().into())
            .unwrap_err()
            .contains("макросами"));
        let output = dir.path().join("existing.xlsx");
        fs::write(&output, b"unchanged").unwrap();
        let mut invalid = document();
        invalid.rows[0].crew.clear();
        assert!(export_document(CrewExportRequest {
            document: invalid,
            output_path: output.to_string_lossy().into()
        })
        .is_err());
        assert_eq!(fs::read(&output).unwrap(), b"unchanged");
        assert!(export_document(CrewExportRequest {
            document: document(),
            output_path: dir.path().join("out.xlsm").to_string_lossy().into()
        })
        .is_err());
    }
}
