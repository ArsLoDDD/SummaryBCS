//! Flight-plan XLSX: the exact RaportGen template, independent of the six-column import contract.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};
const TEMPLATE: &[u8] = include_bytes!("../resources/flight-plan-template.xlsx");

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlightPlanRow {
    pub crew_id: String,
    pub cells: Vec<String>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlightPlanRequest {
    unit_name: String,
    report_date: String,
    rows: Vec<FlightPlanRow>,
    output_path: String,
}
struct ExportRow {
    values: [String; 14],
    start: f64,
    end: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlightPlanDocument {
    pub unit_name: String,
    pub report_date: String,
    pub rows: Vec<FlightPlanRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlightPlanUnit {
    pub id: String,
    pub path: String,
    pub file_name: String,
    pub unit_name: String,
    pub rows: Vec<FlightPlanRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlightPlanPreview {
    pub report_date: String,
    pub units: Vec<FlightPlanUnit>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FlightPlanMergeMode {
    Companies,
    Battalion,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlightPlanMergeRequest {
    pub paths: Vec<String>,
    pub output_path: String,
    pub mode: FlightPlanMergeMode,
    #[serde(default)]
    pub battalion_name: String,
    #[serde(default)]
    pub source_fingerprints: Option<Vec<String>>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FlightPlanMetadata {
    version: u8,
    report_date: String,
    unit_name: String,
}

const HEADERS: [&str; 14] = [
    "№ п/п",
    "Підрозділ",
    "Тип БпАК (№ борта)",
    "Найменування екіпажу\n(позиція)",
    "Смуга відпові- дальності \n(кому підпорядко- вано)",
    "Командир екіпажу БпАК, позивний",
    "ПІБ складу екіпажу БпАК",
    "Погодні умови польоту БпЛА",
    "Маршрут та висота польоту на ділянках маршруту",
    "Район виконання завдання (н.п.)",
    "Завдання польоту",
    "Озброєння та техніка, яка задіяна до забезпечення польотів БпАК",
    "Планований час початку завдання",
    "Планований час закінчення завдання",
];

fn semantic_key(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_uppercase()
}

fn header_key(value: &str) -> String {
    value
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .flat_map(char::to_uppercase)
        .collect()
}

fn entry_text<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
) -> Result<Option<String>, String> {
    let mut entry = match archive.by_name(name) {
        Ok(entry) => entry,
        Err(zip::result::ZipError::FileNotFound) => return Ok(None),
        Err(_) => return Err("Не вдалося прочитати структуру XLSX.".into()),
    };
    if entry.size() > 20 * 1024 * 1024 {
        return Err("Внутрішній файл XLSX завеликий.".into());
    }
    let mut xml = String::new();
    entry
        .read_to_string(&mut xml)
        .map_err(|_| "Пошкоджений XML у файлі XLSX.".to_string())?;
    Ok(Some(xml))
}

fn xml_value(value: &str) -> String {
    value
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&#10;", "\n")
        .replace("&#13;", "\r")
        .replace("&amp;", "&")
}

fn xml_attribute(value: &str, key: &str) -> Option<String> {
    let value = value.split_once(&format!("{key}="))?.1;
    let quote = value.chars().next()?;
    if quote != '"' && quote != '\'' {
        return None;
    }
    Some(xml_value(value[1..].split_once(quote)?.0))
}

fn metadata<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
) -> Result<Option<FlightPlanMetadata>, String> {
    let Some(xml) = entry_text(archive, "docProps/custom.xml")? else {
        return Ok(None);
    };
    for property in xml.split("<property ").skip(1) {
        let Some((opening, body)) = property.split_once('>') else {
            continue;
        };
        if xml_attribute(opening, "name").as_deref() != Some("FlightPlan") {
            continue;
        }
        let value = body
            .split_once("<vt:lpwstr>")
            .and_then(|(_, tail)| tail.split_once("</vt:lpwstr>"))
            .map(|(value, _)| xml_value(value))
            .ok_or_else(|| "Пошкоджені службові дані плану польотів.".to_string())?;
        let data: FlightPlanMetadata = serde_json::from_str(&value)
            .map_err(|_| "Пошкоджені службові дані плану польотів.".to_string())?;
        if data.version != 1 {
            return Err("Версія службових даних плану польотів не підтримується.".into());
        }
        crate::crew_register::validate_date(&data.report_date)?;
        crate::crew_register::validate_text(&data.unit_name, "Назва підрозділу", 250)?;
        if data.unit_name.trim().is_empty() {
            return Err("У плані не вказано назву підрозділу.".into());
        }
        return Ok(Some(data));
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
        if let Some(candidate) =
            candidate.filter(|s| crate::crew_register::validate_date(s).is_ok())
        {
            dates.insert(candidate);
        }
    }
    if dates.len() != 1 {
        return Err("Не вдалося однозначно визначити дату плану. Додайте до назви файла дату ДД.ММ.РРРР або РРРР-ММ-ДД.".into());
    }
    Ok(dates.into_iter().next().unwrap())
}

fn cell(row: &crate::xlsx::SheetRow, index: usize) -> &str {
    row.cells.get(index).map_or("", |cell| cell.value.as_str())
}

fn source_time(value: &str) -> Result<String, String> {
    let text = value.trim();
    if time_value(text).is_ok() {
        return Ok(text.to_string());
    }
    if let Some((hours, minutes)) = text.split_once(':') {
        if hours.len() == 1
            && hours.bytes().all(|b| b.is_ascii_digit())
            && minutes.len() == 2
            && minutes.bytes().all(|b| b.is_ascii_digit())
        {
            let padded = format!("0{hours}:{minutes}");
            if time_value(&padded).is_ok() {
                return Ok(padded);
            }
        }
    }
    let time = text
        .parse::<f64>()
        .ok()
        .filter(|value| value.is_finite() && *value >= 0.0 && *value <= 1.0)
        .ok_or_else(|| "Час у плані має бути числом Excel або значенням ГГ:ХХ.".to_string())?;
    // HH:mm hides seconds, it does not roll 23:59:45 into the next day.
    // A tiny epsilon only corrects the binary representation of exact minutes.
    let minutes = ((time * 1440.0 + 0.0000001).floor() as u32) % 1440;
    Ok(format!("{:02}:{:02}", minutes / 60, minutes % 60))
}

fn parse_rows(rows: &[crate::xlsx::SheetRow]) -> Result<Option<Vec<FlightPlanRow>>, String> {
    let is_header = |row: &crate::xlsx::SheetRow| {
        HEADERS
            .iter()
            .enumerate()
            .all(|(index, header)| header_key(cell(row, index)) == header_key(header))
    };
    let Some(header) = rows.iter().position(is_header) else {
        return Ok(None);
    };
    let mut result = Vec::new();
    for row in rows.iter().skip(header + 1) {
        if is_header(row)
            || (0..14).all(|index| cell(row, index).trim() == (index + 1).to_string())
            || (0..14).all(|index| cell(row, index).trim().is_empty())
        {
            continue;
        }
        if row.cells.iter().take(14).any(|cell| cell.has_formula) {
            return Err(format!(
                "Рядок {}: план містить формулу. Збережіть її результат як звичайне значення.",
                row.number
            ));
        }
        if !cell(row, 0)
            .trim()
            .parse::<usize>()
            .is_ok_and(|number| number > 0)
            || cell(row, 1).trim().is_empty()
            || cell(row, 3).trim().is_empty()
        {
            return Err(format!(
                "Рядок {}: очікується рядок екіпажу з номером, підрозділом і назвою.",
                row.number
            ));
        }
        let mut cells = (0..14)
            .map(|index| cell(row, index).to_string())
            .collect::<Vec<_>>();
        cells[12] =
            source_time(&cells[12]).map_err(|error| format!("Рядок {}: {error}", row.number))?;
        cells[13] =
            source_time(&cells[13]).map_err(|error| format!("Рядок {}: {error}", row.number))?;
        cells[0] = (result.len() + 1).to_string();
        result.push(FlightPlanRow {
            crew_id: format!("flight-row-{}", result.len() + 1),
            cells,
        });
        if result.len() > 10_000 {
            return Err("План містить понад 10000 екіпажів.".into());
        }
    }
    Ok(Some(result))
}

fn import_unit(path: String) -> Result<(FlightPlanDocument, String, String), String> {
    let source = PathBuf::from(path);
    crate::crew_register::validate_path(&source)?;
    let info = fs::metadata(&source).map_err(|_| "Обраний файл недоступний.".to_string())?;
    if !info.is_file() || info.len() > crate::xlsx::MAX_ARCHIVE_BYTES {
        return Err("Оберіть XLSX-файл розміром не більше 25 МБ.".into());
    }
    let path =
        fs::canonicalize(&source).map_err(|_| "Не вдалося перевірити шлях файла.".to_string())?;
    let mut bytes = Vec::new();
    File::open(&path)
        .map_err(|_| "Не вдалося відкрити Excel-файл.".to_string())?
        .take(crate::xlsx::MAX_ARCHIVE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Не вдалося прочитати Excel-файл.".to_string())?;
    if bytes.len() as u64 > crate::xlsx::MAX_ARCHIVE_BYTES {
        return Err("Оберіть XLSX-файл розміром не більше 25 МБ.".into());
    }
    let fingerprint = format!("{:x}", Sha256::digest(&bytes));
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| "Файл пошкоджений або не є XLSX.".to_string())?;
    crate::xlsx::validate_archive(&mut archive)?;
    let metadata = metadata(&mut archive)?;
    let workbook = entry_text(&mut archive, "xl/workbook.xml")?
        .ok_or_else(|| "Відсутня структура книги XLSX.".to_string())?;
    let workbook = workbook.replace("<x:", "<").replace("</x:", "</");
    let names = workbook
        .split("<sheet ")
        .skip(1)
        .filter_map(|sheet| {
            sheet
                .split_once('>')
                .and_then(|(opening, _)| xml_attribute(opening, "name"))
        })
        .collect::<Vec<_>>();
    let mut recognized = false;
    let mut found = Vec::new();
    for name in names {
        let rows = crate::xlsx::read_sheet_bounded(&mut archive, &name, 10_202, 14)?;
        if let Some(rows) = parse_rows(&rows)? {
            recognized = true;
            if !rows.is_empty() {
                found.push(rows);
            }
        }
    }
    if !recognized || found.len() > 1 {
        return Err(if found.len() > 1 { "У файлі кілька заповнених аркушів плану польотів. Залиште один." } else { "Не знайдено повний план польотів із 14 колонками. Шестиколонковий облік екіпажів не містить решти даних." }.into());
    }
    let rows = found.pop().unwrap_or_default();
    if rows.is_empty() {
        return Err("План польотів не містить екіпажів.".into());
    }
    let report_date = metadata
        .as_ref()
        .map(|data| Ok(data.report_date.clone()))
        .unwrap_or_else(|| filename_date(&path))?;
    let unit_name = metadata
        .map(|data| data.unit_name)
        .or_else(|| {
            let names = rows
                .iter()
                .map(|row| row.cells[1].trim())
                .collect::<HashSet<_>>();
            (names.len() == 1).then(|| names.into_iter().next().unwrap().to_string())
        })
        .ok_or_else(|| "Не вдалося визначити назву підрозділу з файла.".to_string())?;
    let document = FlightPlanDocument {
        unit_name,
        report_date,
        rows,
    };
    export_rows(&FlightPlanRequest {
        unit_name: document.unit_name.clone(),
        report_date: document.report_date.clone(),
        rows: document.rows.clone(),
        output_path: String::new(),
    })?;
    Ok((document, fingerprint, path.to_string_lossy().into_owned()))
}

pub fn import_document(path: String) -> Result<FlightPlanDocument, String> {
    import_unit(path).map(|(document, _, _)| document)
}

pub fn preview_documents(paths: Vec<String>) -> Result<FlightPlanPreview, String> {
    if paths.is_empty() || paths.len() > 100 {
        return Err("Оберіть від 1 до 100 файлів планів польотів.".into());
    }
    let mut units = Vec::new();
    let mut unique_paths = HashSet::new();
    let mut fingerprints = HashSet::new();
    let mut unit_names = HashSet::new();
    let mut all_rows = HashSet::new();
    let mut report_date = String::new();
    let mut row_count = 0usize;
    let mut aggregate_bytes = 0usize;
    for path in paths {
        let file_name = Path::new(&path)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("План")
            .to_string();
        let (document, fingerprint, path) =
            import_unit(path).map_err(|error| format!("{file_name}: {error}"))?;
        if !unique_paths.insert(path.clone()) || !fingerprints.insert(fingerprint.clone()) {
            return Err(format!("{file_name}: цей файл уже додано до зведення."));
        }
        if !unit_names.insert(semantic_key(&document.unit_name)) {
            return Err(format!("{file_name}: план підрозділу «{}» уже додано. Якщо це інша рота, вкажіть її власну назву в Редакторі та повторіть експорт; назва файла не підміняє колонку «Підрозділ».", document.unit_name));
        }
        if report_date.is_empty() {
            report_date = document.report_date.clone();
        }
        if report_date != document.report_date {
            return Err("Не можна об’єднувати плани польотів за різні дати.".into());
        }
        row_count += document.rows.len();
        if row_count > 10_000 {
            return Err("Зведений план міститиме понад 10000 екіпажів.".into());
        }
        for row in &document.rows {
            aggregate_bytes = row
                .cells
                .iter()
                .try_fold(aggregate_bytes, |total, cell| total.checked_add(cell.len()))
                .ok_or_else(|| "Зведений план завеликий.".to_string())?;
            if aggregate_bytes > 8 * 1024 * 1024 {
                return Err("Зведений план перевищує безпечний ліміт 8 МБ тексту. Розділіть його на менші файли.".into());
            }
            let key = serde_json::to_string(&row.cells[2..])
                .map_err(|_| "Не вдалося перевірити екіпажі.".to_string())?;
            if !all_rows.insert(key) {
                return Err(format!("{file_name}: повністю повторюється рядок екіпажу. Перевірте, чи не додали зведення разом із його первинними планами."));
            }
        }
        let rows = document
            .rows
            .into_iter()
            .map(|mut row| {
                row.crew_id = format!("{fingerprint}-{}", row.crew_id);
                row
            })
            .collect();
        units.push(FlightPlanUnit {
            id: fingerprint,
            path,
            file_name,
            unit_name: document.unit_name,
            rows,
        });
    }
    Ok(FlightPlanPreview { report_date, units })
}

fn same_path(left: &Path, right: &Path) -> bool {
    #[cfg(windows)]
    {
        left.to_string_lossy().to_lowercase() == right.to_string_lossy().to_lowercase()
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

pub fn merge_documents(request: FlightPlanMergeRequest) -> Result<String, String> {
    let preview = preview_documents(request.paths)?;
    if let Ok(output) = fs::canonicalize(&request.output_path) {
        if preview
            .units
            .iter()
            .any(|unit| same_path(Path::new(&unit.path), &output))
        {
            return Err("Зведення не може перезаписати вхідний файл. Оберіть іншу назву.".into());
        }
    }
    if let Some(expected) = &request.source_fingerprints {
        if expected.len() != preview.units.len()
            || expected
                .iter()
                .zip(&preview.units)
                .any(|(expected, unit)| expected != &unit.id)
        {
            return Err(
                "Вхідні файли змінилися після перегляду. Оновіть зведення перед експортом.".into(),
            );
        }
    }
    let battalion_name = request.battalion_name.trim();
    if matches!(request.mode, FlightPlanMergeMode::Battalion) && battalion_name.is_empty() {
        return Err("Вкажіть назву батальйону для суцільного плану.".into());
    }
    crate::crew_register::validate_text(battalion_name, "Назва батальйону", 250)?;
    let mut rows = Vec::new();
    for unit in preview.units {
        for mut row in unit.rows {
            if matches!(request.mode, FlightPlanMergeMode::Battalion) {
                // Grouped inputs may contain several companies; B retains the
                // original company even when the document title is generic.
                row.cells[1] = format!("{battalion_name} ({})", row.cells[1].trim());
            }
            row.cells[0] = (rows.len() + 1).to_string();
            rows.push(row);
        }
    }
    export(FlightPlanRequest {
        unit_name: if battalion_name.is_empty() {
            "Зведення планів польотів".into()
        } else {
            battalion_name.to_string()
        },
        report_date: preview.report_date,
        rows,
        output_path: request.output_path,
    })
}

fn time_value(text: &str) -> Result<f64, String> {
    let value = text.as_bytes();
    if value.len() != 5
        || value[2] != b':'
        || !value
            .iter()
            .enumerate()
            .all(|(i, c)| i == 2 || c.is_ascii_digit())
    {
        return Err("Вкажіть час роботи у форматі ГГ:ХХ.".into());
    }
    let hours = text[..2].parse::<u32>().unwrap_or(24);
    let minutes = text[3..].parse::<u32>().unwrap_or(60);
    if hours > 23 || minutes > 59 {
        return Err("Вкажіть коректний час роботи.".into());
    }
    Ok((hours * 60 + minutes) as f64 / 1440.0)
}

fn export_rows(request: &FlightPlanRequest) -> Result<Vec<ExportRow>, String> {
    crate::crew_register::validate_date(&request.report_date)?;
    if request.unit_name.trim().is_empty() {
        return Err("Вкажіть назву підрозділу.".into());
    }
    crate::crew_register::validate_text(&request.unit_name, "Назва підрозділу", 250)?;
    if request.rows.is_empty() || request.rows.len() > 10_000 {
        return Err("Оберіть від 1 до 10000 екіпажів для плану.".into());
    }
    let mut ids = HashSet::new();
    let mut bytes = 0usize;
    request
        .rows
        .iter()
        .enumerate()
        .map(|(index, row)| {
            if row.crew_id.trim().is_empty() || !ids.insert(&row.crew_id) || row.cells.len() != 14 {
                return Err(format!(
                    "Рядок {}: неправильна структура плану або повторний екіпаж.",
                    index + 1
                ));
            }
            for text in &row.cells {
                crate::crew_register::validate_text(text, "План польотів", 32_767)?;
                bytes = bytes.saturating_add(text.len());
                if bytes > 8 * 1024 * 1024 {
                    return Err("План завеликий. Розділіть його на менші файли.".into());
                }
            }
            for (column, label) in [
                (1, "підрозділ"),
                (2, "БпАК"),
                (3, "екіпаж і позиція"),
                (5, "командир"),
                (6, "склад екіпажу"),
                (8, "маршрут і висота"),
                (9, "район виконання"),
                (10, "завдання"),
            ] {
                if row.cells[column].trim().is_empty() {
                    return Err(format!(
                        "Екіпаж «{}»: заповніть поле «{label}».",
                        row.cells[3]
                    ));
                }
            }
            let start = time_value(&row.cells[12])?;
            let end = time_value(&row.cells[13])?;
            let mut values: [String; 14] = row
                .cells
                .clone()
                .try_into()
                .map_err(|_| "План має містити 14 колонок.".to_string())?;
            values[0] = (index + 1).to_string();
            Ok(ExportRow { values, start, end })
        })
        .collect()
}

pub fn export(request: FlightPlanRequest) -> Result<String, String> {
    let rows = export_rows(&request)?;
    let output = PathBuf::from(&request.output_path);
    crate::crew_register::validate_path(&output)?;
    if let Ok(meta) = fs::symlink_metadata(&output) {
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err("Оберіть звичайний XLSX-файл, не посилання чи папку.".into());
        }
    }
    crate::xlsx::validate_export_sheet_size(&worksheet(&rows))?;
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(std::path::Path::new("."));
    let mut random = [0u8; 16];
    getrandom::getrandom(&mut random)
        .map_err(|_| "Не вдалося створити тимчасовий файл.".to_string())?;
    let temporary = parent.join(format!(
        ".flight-plan-{:x}.tmp",
        u128::from_le_bytes(random)
    ));
    let result = (|| {
        let file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(|_| "Не вдалося створити Excel-файл у вибраній папці.".to_string())?;
        write_workbook(
            file,
            &rows,
            &FlightPlanMetadata {
                version: 1,
                report_date: request.report_date.clone(),
                unit_name: request.unit_name.clone(),
            },
        )?;
        fs::rename(&temporary, &output).map_err(|_| {
            "Не вдалося зберегти план. Перевірте, чи файл не відкритий у Excel.".to_string()
        })?;
        Ok(request.output_path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn esc(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn inline_cell(column: char, row: usize, value: &str, style: usize) -> String {
    format!(
        r#"<c r="{column}{row}" s="{style}" t="inlineStr"><is><t xml:space="preserve">{}</t></is></c>"#,
        esc(value)
    )
}

fn number_cell(column: char, row: usize, value: f64, style: usize) -> String {
    format!(r#"<c r="{column}{row}" s="{style}" t="n"><v>{value}</v></c>"#)
}

fn wrapped_line_count(text: &str, width: usize) -> usize {
    text.lines()
        .map(|line| {
            let mut lines = 1usize;
            let mut used = 0usize;
            for word in line.split_whitespace() {
                let length = word.chars().count();
                if used > 0 && used + 1 + length > width {
                    lines += 1;
                    used = 0;
                }
                if length > width {
                    lines += (length - 1) / width;
                    used = (length - 1) % width + 1;
                } else {
                    used += usize::from(used > 0) + length;
                }
            }
            lines
        })
        .sum::<usize>()
        .max(1)
}

fn worksheet(rows: &[ExportRow]) -> String {
    let last = rows.len() + 2;
    let mut xml = format!(
        r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr filterMode="false"><pageSetUpPr fitToPage="true"/></sheetPr><dimension ref="A1:N{last}"/><sheetViews><sheetView showGridLines="false" zoomScale="40" zoomScaleNormal="40" workbookViewId="0"><selection activeCell="A3" sqref="A3"/></sheetView></sheetViews><sheetFormatPr defaultColWidth="8.4453125" defaultRowHeight="15" customHeight="true"/><cols>"#
    );
    for (index, width) in [
        7.0, 13.88, 28.33, 20.33, 17.67, 39.44, 46.44, 34.33, 32.44, 38.44, 28.67, 31.67, 17.0,
        18.44,
    ]
    .iter()
    .enumerate()
    {
        xml.push_str(&format!(
            r#"<col customWidth="true" min="{}" max="{}" style="1" width="{width}"/>"#,
            index + 1,
            index + 1
        ));
    }
    xml.push_str(r#"</cols><sheetData><row r="1" ht="126" customHeight="true">"#);
    for (index, value) in [
        "№ п/п",
        "Підрозділ",
        "Тип БпАК (№ борта)",
        "Найменування екіпажу\n(позиція)",
        "Смуга відпові- дальності \n(кому підпорядко- вано)",
        "Командир екіпажу БпАК, позивний",
        "ПІБ складу екіпажу БпАК",
        "Погодні умови польоту БпЛА",
        "Маршрут та висота польоту на ділянках маршруту",
        "Район виконання завдання (н.п.)",
        "Завдання польоту",
        "Озброєння та техніка, яка задіяна до забезпечення польотів БпАК",
        "Планований час початку завдання",
        "Планований час закінчення завдання",
    ]
    .iter()
    .enumerate()
    {
        xml.push_str(&inline_cell((b'A' + index as u8) as char, 1, value, 2));
    }
    xml.push_str(r#"</row><row r="2" ht="23.25" customHeight="true">"#);
    for index in 0..14 {
        xml.push_str(&number_cell(
            (b'A' + index as u8) as char,
            2,
            (index + 1) as f64,
            3,
        ));
    }
    xml.push_str("</row>");
    for (offset, data) in rows.iter().enumerate() {
        let row = offset + 3;
        // Multiple aircraft and serials wrap inside column C. Fixed 90 pt rows
        // would otherwise hide the user's additional aircraft after export.
        let line_count = wrapped_line_count(&data.values[2], 22)
            .max(data.values[6].lines().count())
            .max(data.values[11].lines().count())
            .max(3);
        let height = (line_count * 20).clamp(90, 409);
        xml.push_str(&format!(
            r#"<row r="{row}" ht="{height}" customHeight="true">"#
        ));
        for (index, value) in data.values.iter().take(12).enumerate() {
            let style = match index {
                10 => 6,
                11 => 7,
                _ => 4,
            };
            xml.push_str(&inline_cell(
                (b'A' + index as u8) as char,
                row,
                value,
                style,
            ));
        }
        xml.push_str(&number_cell('M', row, data.start, 8));
        xml.push_str(&number_cell('N', row, data.end, 9));
        xml.push_str("</row>");
    }
    xml.push_str(r#"</sheetData><printOptions headings="false" gridLines="false"/><pageMargins left="0.708333333333333" right="0.708333333333333" top="0.747916666666667" bottom="0.747916666666667" header="0.511811023622047" footer="0.511805555555556"/><pageSetup paperSize="1" scale="100" fitToWidth="1" fitToHeight="1" pageOrder="downThenOver" orientation="landscape" horizontalDpi="300" verticalDpi="300" copies="1"/><headerFooter><oddFooter>&amp;C&amp;&quot;Helvetica Neue,Regular&quot;&amp;12&amp;K000000&amp;P</oddFooter></headerFooter></worksheet>"#);
    xml
}

fn write_workbook(
    output: File,
    rows: &[ExportRow],
    metadata: &FlightPlanMetadata,
) -> Result<(), String> {
    let mut source = ZipArchive::new(Cursor::new(TEMPLATE)).map_err(|e| e.to_string())?;
    let mut target = ZipWriter::new(output);
    for index in 0..source.len() {
        let mut entry = source.by_index(index).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();
        // Reuse layout and styles, never carry example sheets, cached names,
        // original shared strings or author metadata from the reference file.
        if !matches!(
            name.as_str(),
            "[Content_Types].xml"
                | "_rels/.rels"
                | "xl/_rels/workbook.xml.rels"
                | "xl/workbook.xml"
                | "xl/styles.xml"
                | "xl/theme/theme1.xml"
                | "xl/worksheets/sheet1.xml"
        ) {
            continue;
        }
        target
            .start_file(
                &name,
                SimpleFileOptions::default().compression_method(entry.compression()),
            )
            .map_err(|e| e.to_string())?;
        let replacement = match name.as_str() {
            "[Content_Types].xml" => Some(r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/></Types>"#.to_string()),
            "_rels/.rels" => Some(r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rIdFlightPlanMetadata" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/></Relationships>"#.to_string()),
            "xl/_rels/workbook.xml.rels" => Some(r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdTheme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>"#.to_string()),
            "xl/workbook.xml" => Some(format!(r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="План польотів" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'План польотів'!$1:$2</definedName><definedName name="_xlnm.Print_Area" localSheetId="0">'План польотів'!$A$1:$N${}</definedName></definedNames></workbook>"#, rows.len()+2)),
            _ => None,
        };
        if let Some(xml) = replacement {
            target
                .write_all(xml.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if name == "xl/worksheets/sheet1.xml" {
            target
                .write_all(worksheet(rows).as_bytes())
                .map_err(|e| e.to_string())?;
        } else {
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
            target.write_all(&bytes).map_err(|e| e.to_string())?;
        }
    }
    let json = serde_json::to_string(metadata)
        .map_err(|_| "Не вдалося зберегти дату плану.".to_string())?;
    target
        .start_file("docProps/custom.xml", SimpleFileOptions::default())
        .map_err(|e| e.to_string())?;
    target.write_all(format!(r#"<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{{D5CDD505-2E9C-101B-9397-08002B2CF9AE}}" pid="2" name="FlightPlan"><vt:lpwstr>{}</vt:lpwstr></property></Properties>"#, esc(&json)).as_bytes()).map_err(|e| e.to_string())?;
    target
        .finish()
        .map_err(|e| e.to_string())?
        .sync_all()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
#[path = "flight_plan_merge_tests.rs"]
mod merge_tests;

#[cfg(test)]
mod tests {
    use super::*;
    fn request(path: String) -> FlightPlanRequest {
        FlightPlanRequest {
            unit_name: "ТЕСТОВА РОТА".into(),
            report_date: "2026-12-09".into(),
            output_path: path,
            rows: vec![FlightPlanRow {
                crew_id: "crew-a".into(),
                cells: vec![
                    "99",
                    "ТЕСТОВА РОТА",
                    "MAVIC №1",
                    "СОКІЛ\n(ПОЗИЦІЯ)",
                    "Смуга",
                    "Командир «ТЕСТ»",
                    "Склад",
                    "Погода",
                    "МАРШРУТ\n100–200 м",
                    "РАЙОН",
                    "Бойове чергування",
                    "=1+1",
                    "06:00",
                    "18:00",
                ]
                .into_iter()
                .map(str::to_string)
                .collect(),
            }],
        }
    }
    fn zip_text(archive: &mut ZipArchive<File>, name: &str) -> String {
        let mut value = String::new();
        archive
            .by_name(name)
            .unwrap()
            .read_to_string(&mut value)
            .unwrap();
        value
    }
    #[test]
    fn template_export_matches_the_original_styles_and_fourteen_columns_with_numeric_times() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("План.xlsx");
        export(request(path.to_string_lossy().into_owned())).unwrap();
        let mut result = ZipArchive::new(File::open(path).unwrap()).unwrap();
        let sheet = zip_text(&mut result, "xl/worksheets/sheet1.xml");
        assert_eq!(result.len(), 8);
        assert!(result.by_name("xl/sharedStrings.xml").is_err());
        assert!(result.by_name("xl/worksheets/sheet2.xml").is_err());
        assert!(result.by_name("docProps/core.xml").is_err());
        assert!(zip_text(&mut result, "docProps/custom.xml").contains("FlightPlan"));
        assert!(zip_text(&mut result, "docProps/custom.xml").contains("2026-12-09"));
        assert!(zip_text(&mut result, "xl/workbook.xml").contains("name=\"План польотів\""));
        assert!(sheet.contains("A1:N3"));
        assert!(sheet.contains("r=\"M3\" s=\"8\" t=\"n\"><v>0.25</v>"));
        assert!(sheet.contains("r=\"N3\" s=\"9\" t=\"n\"><v>0.75</v>"));
        assert!(sheet.contains("=1+1"));
        assert!(!sheet.contains("<f>"));
        assert!(sheet.contains("r=\"A3\""));
        let mut original = ZipArchive::new(Cursor::new(TEMPLATE)).unwrap();
        let mut original_styles = String::new();
        original
            .by_name("xl/styles.xml")
            .unwrap()
            .read_to_string(&mut original_styles)
            .unwrap();
        assert_eq!(zip_text(&mut result, "xl/styles.xml"), original_styles);
    }
    #[test]
    fn invalid_or_repeated_rows_never_replace_an_existing_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("План.xlsx");
        fs::write(&path, b"original").unwrap();
        let mut invalid = request(path.to_string_lossy().into_owned());
        invalid.rows[0].cells[8].clear();
        assert!(export(invalid).unwrap_err().contains("маршрут"));
        assert_eq!(fs::read(&path).unwrap(), b"original");
        let mut invalid = request(path.to_string_lossy().into_owned());
        invalid.rows[0].cells[12] = "25:00".into();
        assert!(export(invalid).is_err());
        let mut invalid = request(path.to_string_lossy().into_owned());
        invalid.rows.push(FlightPlanRow {
            crew_id: invalid.rows[0].crew_id.clone(),
            cells: invalid.rows[0].cells.clone(),
        });
        assert!(export(invalid).is_err());
        assert_eq!(fs::read(path).unwrap(), b"original");
    }
}
