//! Read-only plain-text extraction from local XLSX files. No formulas, macros,
//! workbook updates, network requests or domain-specific interpretation.
use crate::xlsx;
use quick_xml::{
    events::{BytesStart, Event},
    name::ResolveResult,
    reader::NsReader,
    Reader, XmlVersion,
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::{self, File},
    io::{Read, Seek},
    path::Path,
};
use zip::{CompressionMethod, ZipArchive};

const MAX_SHEETS: usize = 64;
const MAX_SCANNED_CELLS: usize = 100_000;
const MAX_SHARED_STRINGS: usize = 100_000;
const MAX_TEXT_CELLS: usize = 10_000;
const MAX_CELL_BYTES: usize = 128 * 1024;
const MAX_TOTAL_TEXT_BYTES: usize = 4 * 1024 * 1024;
const MAX_FORMULA_RANGES: usize = 1024;
const MAX_RANGE_CHECKS: usize = 20_000_000;
const MAIN_NAMESPACES: &[&str] = &[
    "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "http://purl.oclc.org/ooxml/spreadsheetml/main",
];
const RELATIONSHIP_NAMESPACES: &[&str] = &[
    "http://schemas.openxmlformats.org/package/2006/relationships",
    "http://purl.oclc.org/ooxml/package/relationships",
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedTextCells {
    file_name: String,
    cells: Vec<TextCell>,
}

#[derive(Debug, Serialize)]
pub struct TextCell {
    sheet: String,
    address: String,
    text: String,
}

struct Sheet {
    name: String,
    relationship: String,
}
struct Relationship {
    target: String,
    kind: String,
    external: bool,
}
struct Cell {
    address: String,
    kind: String,
    value: String,
    inline: String,
    formula: bool,
}

fn invalid() -> String {
    "Не вдалося прочитати текстові клітинки XLSX. Файл не змінено.".into()
}
fn main_namespace(namespace: &ResolveResult<'_>) -> bool {
    matches!(namespace, ResolveResult::Bound(value) if MAIN_NAMESPACES.contains(&value.as_ref()))
}
fn relationship_namespace(namespace: &ResolveResult<'_>) -> bool {
    matches!(namespace, ResolveResult::Bound(value) if RELATIONSHIP_NAMESPACES.contains(&value.as_ref()))
}

fn attrs(tag: &BytesStart<'_>) -> Result<HashMap<String, String>, String> {
    tag.attributes()
        .map(|value| {
            let value = value.map_err(|_| invalid())?;
            let text = value
                .normalized_value(XmlVersion::Implicit1_0)
                .map_err(|_| invalid())?;
            Ok((value.key.as_ref().to_string(), text.into_owned()))
        })
        .collect()
}

fn reference(value: &str) -> Result<String, String> {
    quick_xml::escape::unescape(&format!("&{value};"))
        .map(|value| value.into_owned())
        .map_err(|_| invalid())
}

fn validate_xml(xml: &str) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().check_comments = true;
    let mut depth = 0usize;
    let mut roots = 0usize;
    let mut elements = 0usize;
    let mut declaration = false;
    loop {
        let event = reader.read_event().map_err(|_| invalid())?;
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                elements += 1;
                if elements > 1_000_000 || depth > 256 {
                    return Err("XML-структура XLSX надто складна.".into());
                }
                if depth == 0 {
                    roots += 1;
                }
                attrs(tag)?;
                if matches!(event, Event::Start(_)) {
                    depth += 1;
                }
            }
            Event::End(_) => {
                depth = depth.checked_sub(1).ok_or_else(invalid)?;
            }
            Event::Text(value) => {
                if depth == 0 && !value.trim().is_empty() {
                    return Err(invalid());
                }
            }
            Event::GeneralRef(value) => {
                reference(value.as_ref())?;
            }
            Event::CData(_) => {
                if depth == 0 {
                    return Err(invalid());
                }
            }
            Event::DocType(_) | Event::PI(_) => {
                return Err("Активні XML-інструкції XLSX не підтримуються.".into())
            }
            Event::Decl(value) => {
                if depth != 0
                    || roots != 0
                    || declaration
                    || value.encoding().is_some_and(|value| match value {
                        Ok(value) => {
                            !value.eq_ignore_ascii_case("utf-8")
                                && !value.eq_ignore_ascii_case("utf8")
                        }
                        Err(_) => true,
                    })
                {
                    return Err(invalid());
                }
                declaration = true;
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if roots != 1 || depth != 0 {
        return Err(invalid());
    }
    Ok(())
}

fn read_xml<R: Read + Seek>(archive: &mut ZipArchive<R>, name: &str) -> Result<String, String> {
    let xml = xlsx::read_text(archive, name)?;
    validate_xml(&xml)?;
    Ok(xml)
}

fn validate_archive<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Result<(), String> {
    xlsx::validate_archive(archive)?;
    let mut names = HashSet::new();
    for index in 0..archive.len() {
        let entry = archive.by_index(index).map_err(|_| invalid())?;
        let name = entry.name();
        let lower = name.to_ascii_lowercase();
        if !names.insert(lower.clone())
            || name.contains(':')
            || name.chars().any(char::is_control)
            || name.split('/').any(|piece| piece == ".." || piece == ".")
            || entry
                .unix_mode()
                .is_some_and(|mode| mode & 0o170000 == 0o120000)
            || !matches!(
                entry.compression(),
                CompressionMethod::Stored | CompressionMethod::Deflated
            )
            || lower.contains("vbaproject")
            || lower.starts_with("xl/macrosheets/")
            || lower.starts_with("xl/activex/")
            || lower.starts_with("xl/embeddings/")
        {
            return Err(
                "XLSX містить макроси, активні вкладення або некоректні внутрішні файли.".into(),
            );
        }
    }
    let content_types = read_xml(archive, "[Content_Types].xml")?.to_ascii_lowercase();
    if content_types.contains("macroenabled")
        || content_types.contains("vbaproject")
        || content_types.contains("macrosheet")
        || !content_types
            .contains("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml")
    {
        return Err("Оберіть звичайний XLSX-файл без макросів.".into());
    }
    Ok(())
}

fn sheets(xml: &str) -> Result<Vec<Sheet>, String> {
    let mut reader = NsReader::from_str(xml);
    let mut root = false;
    let mut result = Vec::new();
    let mut names = HashSet::new();
    let mut ids = HashSet::new();
    loop {
        let (namespace, event) = reader.read_resolved_event().map_err(|_| invalid())?;
        let main = main_namespace(&namespace);
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                let local = tag.local_name();
                if !root {
                    if !main || local.as_ref() != "workbook" {
                        return Err(invalid());
                    }
                    root = true;
                }
                if main && local.as_ref() == "sheet" {
                    let values = attrs(tag)?;
                    let name = values
                        .get("name")
                        .filter(|name| !name.is_empty() && name.len() <= 1024)
                        .ok_or_else(invalid)?
                        .clone();
                    let relationship = values
                        .iter()
                        .find(|(key, _)| key.rsplit(':').next() == Some("id"))
                        .map(|(_, value)| value.clone())
                        .filter(|id| !id.is_empty() && id.len() <= 1024)
                        .ok_or_else(invalid)?;
                    if !names.insert(name.clone()) || !ids.insert(relationship.clone()) {
                        return Err("Назви або зв’язки аркушів XLSX дублюються.".into());
                    }
                    result.push(Sheet { name, relationship });
                    if result.len() > MAX_SHEETS {
                        return Err("Оберіть XLSX із не більше ніж 64 аркушами.".into());
                    }
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if result.is_empty() {
        return Err("XLSX не містить аркушів.".into());
    }
    Ok(result)
}

pub(crate) fn sheet_names<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
) -> Result<Vec<String>, String> {
    let sheets = sheets(&read_xml(archive, "xl/workbook.xml")?)?;
    Ok(sheets.into_iter().map(|sheet| sheet.name).collect())
}

fn relationships(xml: &str) -> Result<HashMap<String, Relationship>, String> {
    let mut reader = NsReader::from_str(xml);
    let mut root = false;
    let mut result = HashMap::new();
    loop {
        let (namespace, event) = reader.read_resolved_event().map_err(|_| invalid())?;
        let relationship = relationship_namespace(&namespace);
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                let local = tag.local_name();
                if !root {
                    if !relationship || local.as_ref() != "Relationships" {
                        return Err(invalid());
                    }
                    root = true;
                }
                if relationship && local.as_ref() == "Relationship" {
                    let values = attrs(tag)?;
                    let id = values
                        .get("Id")
                        .filter(|value| !value.is_empty() && value.len() <= 1024)
                        .ok_or_else(invalid)?
                        .clone();
                    let target = values.get("Target").ok_or_else(invalid)?.clone();
                    let kind = values.get("Type").ok_or_else(invalid)?.clone();
                    let external = values
                        .get("TargetMode")
                        .is_some_and(|value| value.eq_ignore_ascii_case("external"));
                    if result
                        .insert(
                            id,
                            Relationship {
                                target,
                                kind,
                                external,
                            },
                        )
                        .is_some()
                    {
                        return Err("Зв’язки XLSX дублюються.".into());
                    }
                    if result.len() > 2048 {
                        return Err("Таблиця зв’язків аркушів XLSX надто велика.".into());
                    }
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(result)
}

fn sheet_path(relationship: &Relationship) -> Result<String, String> {
    let target = &relationship.target;
    if relationship.external
        || target.contains(':')
        || target.contains('\\')
        || target.contains('#')
        || target.contains('?')
        || target.starts_with("//")
        || target.split('/').any(|piece| piece == ".." || piece == ".")
    {
        return Err("Зовнішні або некоректні аркуші XLSX не підтримуються.".into());
    }
    let path = if let Some(target) = target.strip_prefix('/') {
        target.to_string()
    } else if target.starts_with("xl/") {
        target.to_string()
    } else {
        format!("xl/{target}")
    };
    if !path.starts_with("xl/worksheets/") || !path.ends_with(".xml") {
        return Err("Некоректний внутрішній шлях аркуша XLSX.".into());
    }
    Ok(path)
}

/// SpreadsheetML escapes UTF-16 code units in strings. Decode once, so an
/// escaped underscore keeps a following literal _xHHHH_ sequence literal.
fn decoded_cell_text(raw: &str) -> Result<String, String> {
    fn unit(raw: &str) -> Option<u16> {
        let bytes = raw.as_bytes();
        if bytes.len() < 7
            || bytes[0] != b'_'
            || bytes[1] != b'x'
            || bytes[6] != b'_'
            || !bytes[2..6].iter().all(u8::is_ascii_hexdigit)
        {
            return None;
        }
        u16::from_str_radix(&raw[2..6], 16).ok()
    }
    let mut result = String::new();
    let mut index = 0usize;
    while index < raw.len() {
        if let Some(first) = unit(&raw[index..]) {
            index += 7;
            let character = if (0xd800..=0xdbff).contains(&first) {
                let second = unit(&raw[index..])
                    .filter(|unit| (0xdc00..=0xdfff).contains(unit))
                    .ok_or_else(invalid)?;
                index += 7;
                char::from_u32(0x10000 + ((first as u32 - 0xd800) << 10) + (second as u32 - 0xdc00))
                    .ok_or_else(invalid)?
            } else {
                char::from_u32(first as u32).ok_or_else(invalid)?
            };
            result.push(character);
        } else {
            let character = raw[index..].chars().next().ok_or_else(invalid)?;
            result.push(character);
            index += character.len_utf8();
        }
    }
    if result.len() > MAX_CELL_BYTES || result.encode_utf16().count() > 32_767 {
        return Err("Одна текстова клітинка перевищує ліміт Excel у 32767 символів.".into());
    }
    Ok(result)
}

fn shared_strings(xml: &str) -> Result<Vec<String>, String> {
    let mut reader = NsReader::from_str(xml);
    let mut root = false;
    let mut current: Option<String> = None;
    let mut in_text = false;
    let mut phonetic = 0usize;
    let mut result = Vec::new();
    loop {
        let (namespace, event) = reader.read_resolved_event().map_err(|_| invalid())?;
        let main = main_namespace(&namespace);
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                let local = tag.local_name();
                if !root {
                    if !main || local.as_ref() != "sst" {
                        return Err(invalid());
                    }
                    root = true;
                }
                if main && local.as_ref() == "si" {
                    if current.is_some() {
                        return Err(invalid());
                    }
                    if matches!(event, Event::Empty(_)) {
                        result.push(String::new());
                    } else {
                        current = Some(String::new());
                    }
                }
                if main && local.as_ref() == "rPh" && matches!(event, Event::Start(_)) {
                    phonetic += 1;
                }
                if main && local.as_ref() == "t" {
                    in_text =
                        current.is_some() && phonetic == 0 && matches!(event, Event::Start(_));
                }
            }
            Event::End(tag) => {
                if main && tag.local_name().as_ref() == "t" {
                    in_text = false;
                }
                if main && tag.local_name().as_ref() == "rPh" {
                    phonetic = phonetic.checked_sub(1).ok_or_else(invalid)?;
                }
                if main && tag.local_name().as_ref() == "si" {
                    result.push(decoded_cell_text(&current.take().ok_or_else(invalid)?)?);
                }
            }
            Event::Text(value) => {
                if in_text {
                    current
                        .as_mut()
                        .ok_or_else(invalid)?
                        .push_str(&value.xml10_content());
                }
            }
            Event::CData(value) => {
                if in_text {
                    current
                        .as_mut()
                        .ok_or_else(invalid)?
                        .push_str(&value.xml10_content());
                }
            }
            Event::GeneralRef(value) => {
                if in_text {
                    current
                        .as_mut()
                        .ok_or_else(invalid)?
                        .push_str(&reference(value.as_ref())?);
                }
            }
            Event::Eof => break,
            _ => {}
        }
        if result.len() > MAX_SHARED_STRINGS {
            return Err("Таблиця текстових значень XLSX надто велика.".into());
        }
    }
    if current.is_some() {
        return Err(invalid());
    }
    Ok(result)
}

fn coordinate(address: &str) -> Result<(usize, usize), String> {
    let split = address.bytes().take_while(u8::is_ascii_alphabetic).count();
    if split == 0 || split > 3 || address.len() > 10 || split == address.len() {
        return Err("Клітинка XLSX має некоректну адресу.".into());
    }
    let (letters, digits) = address.split_at(split);
    if !digits.bytes().all(|value| value.is_ascii_digit()) || digits.starts_with('0') {
        return Err(invalid());
    }
    let column = letters.bytes().fold(0usize, |value, letter| {
        value * 26 + (letter.to_ascii_uppercase() - b'A' + 1) as usize
    });
    let row = digits.parse::<usize>().map_err(|_| invalid())?;
    if !(1..=16_384).contains(&column) || !(1..=1_048_576).contains(&row) {
        return Err("Адреса клітинки виходить за межі Excel.".into());
    }
    Ok((column, row))
}

pub(crate) fn column_name(mut column: usize) -> String {
    let mut result = Vec::new();
    while column > 0 {
        column -= 1;
        result.push((b'A' + (column % 26) as u8) as char);
        column /= 26;
    }
    result.into_iter().rev().collect()
}

fn formula_ranges(xml: &str) -> Result<Vec<(usize, usize, usize, usize)>, String> {
    let mut reader = NsReader::from_str(xml);
    let mut result = Vec::new();
    loop {
        let (namespace, event) = reader.read_resolved_event().map_err(|_| invalid())?;
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag)
                if main_namespace(&namespace) && tag.local_name().as_ref() == "f" =>
            {
                let values = attrs(tag)?;
                let Some(reference) = values.get("ref") else {
                    continue;
                };
                let reference = reference.replace('$', "");
                let (from, through) = reference
                    .split_once(':')
                    .unwrap_or((&reference, &reference));
                let (left, top) = coordinate(from)?;
                let (right, bottom) = coordinate(through)?;
                if left > right || top > bottom {
                    return Err("Формула XLSX має некоректний діапазон.".into());
                }
                if left != right || top != bottom {
                    result.push((left, top, right, bottom));
                }
                if result.len() > MAX_FORMULA_RANGES {
                    return Err("XLSX містить понад 1024 діапазони масивних формул. Збережіть потрібний текст окремо.".into());
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(result)
}

fn in_formula_range(
    ranges: &[(usize, usize, usize, usize)],
    cell: &Cell,
    work: &mut usize,
) -> Result<bool, String> {
    if cell.formula || !matches!(cell.kind.as_str(), "s" | "str" | "inlineStr") {
        return Ok(cell.formula);
    }
    let (column, row) = coordinate(&cell.address)?;
    for (left, top, right, bottom) in ranges {
        *work += 1;
        if *work > MAX_RANGE_CHECKS {
            return Err("Діапазони формул XLSX надто складні для вибору тексту. Збережіть потрібну частину окремо.".into());
        }
        if column >= *left && column <= *right && row >= *top && row <= *bottom {
            return Ok(true);
        }
    }
    Ok(false)
}

fn append_cell(
    cell: Cell,
    sheet: &str,
    shared: &[String],
    cells: &mut Vec<TextCell>,
    total: &mut usize,
) -> Result<(), String> {
    if cell.formula {
        return Ok(());
    }
    if cell.kind == "s" && cell.value.trim().is_empty() {
        return Ok(());
    }
    let text = match cell.kind.as_str() {
        "s" => shared
            .get(cell.value.trim().parse::<usize>().map_err(|_| invalid())?)
            .cloned()
            .ok_or_else(invalid)?,
        "inlineStr" => decoded_cell_text(&cell.inline)?,
        "str" => decoded_cell_text(&cell.value)?,
        _ => return Ok(()),
    };
    if text.is_empty() {
        return Ok(());
    }
    *total = total.checked_add(text.len()).ok_or_else(invalid)?;
    if cells.len() >= MAX_TEXT_CELLS || *total > MAX_TOTAL_TEXT_BYTES {
        return Err("Для ручного вибору потрібно не більше 10000 текстових клітинок і 4 МБ тексту. Збережіть потрібну частину в окремий XLSX.".into());
    }
    cells.push(TextCell {
        sheet: sheet.into(),
        address: cell.address,
        text,
    });
    Ok(())
}

fn worksheet(
    xml: &str,
    sheet: &str,
    shared: &[String],
    cells: &mut Vec<TextCell>,
    scanned: &mut usize,
    total: &mut usize,
    range_work: &mut usize,
) -> Result<(), String> {
    let formula_ranges = formula_ranges(xml)?;
    scan_cells(xml, scanned, MAX_SCANNED_CELLS, |cell| {
        if !in_formula_range(&formula_ranges, &cell, range_work)? {
            append_cell(cell, sheet, shared, cells, total)?;
        }
        Ok(())
    })
}

/// Share XML parsing, coordinate validation and duplicate detection. The text
/// picker ignores formulas while a value table must reject them explicitly.
fn scan_cells(
    xml: &str,
    scanned: &mut usize,
    max_cells: usize,
    mut read_cell: impl FnMut(Cell) -> Result<(), String>,
) -> Result<(), String> {
    let mut reader = NsReader::from_str(xml);
    let mut root = false;
    let mut in_data = false;
    let mut row = None;
    let mut row_explicit = false;
    let mut row_has_cells = false;
    let mut next_row = 1usize;
    let mut next_column = 1usize;
    let mut row_records = 0usize;
    let mut current: Option<Cell> = None;
    let mut capture_value = false;
    let mut capture_inline = false;
    let mut in_inline = false;
    let mut phonetic = 0usize;
    let mut addresses = HashSet::new();
    loop {
        let (namespace, event) = reader.read_resolved_event().map_err(|_| invalid())?;
        let main = main_namespace(&namespace);
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                let local = tag.local_name();
                if !root {
                    if !main || local.as_ref() != "worksheet" {
                        return Err(invalid());
                    }
                    root = true;
                }
                if !main {
                    continue;
                }
                let empty = matches!(event, Event::Empty(_));
                if local.as_ref() == "sheetData" && !empty {
                    in_data = true;
                }
                if in_data && local.as_ref() == "row" {
                    if row.is_some() {
                        return Err(invalid());
                    }
                    row_records += 1;
                    if row_records > MAX_SCANNED_CELLS {
                        return Err("Аркуш XLSX містить понад 100000 записів рядків.".into());
                    }
                    let values = attrs(tag)?;
                    row_explicit = values.contains_key("r");
                    let number = values.get("r").map_or(Ok(next_row), |value| {
                        value.parse::<usize>().map_err(|_| invalid())
                    })?;
                    if !(1..=1_048_576).contains(&number) {
                        return Err(invalid());
                    }
                    if !empty {
                        row = Some(number);
                    }
                    row_has_cells = false;
                    next_row = number + 1;
                    next_column = 1;
                }
                if in_data && local.as_ref() == "c" {
                    if current.is_some() || row.is_none() {
                        return Err(invalid());
                    }
                    *scanned += 1;
                    if *scanned > max_cells {
                        return Err(format!(
                            "Аркуш XLSX має містити не більше {max_cells} клітинок."
                        ));
                    }
                    let values = attrs(tag)?;
                    let (column, number) = if let Some(address) = values.get("r") {
                        coordinate(address)?
                    } else {
                        (next_column, row.ok_or_else(invalid)?)
                    };
                    if column > 16_384 {
                        return Err(invalid());
                    }
                    if Some(number) != row {
                        if row_explicit || row_has_cells {
                            return Err("Номер рядка не відповідає адресі клітинки XLSX.".into());
                        }
                        row = Some(number);
                        next_row = number + 1;
                    }
                    let address = format!("{}{number}", column_name(column));
                    if !addresses.insert(address.clone()) {
                        return Err("Адреси клітинок XLSX дублюються.".into());
                    }
                    next_column = column + 1;
                    row_has_cells = true;
                    let cell = Cell {
                        address,
                        kind: values.get("t").cloned().unwrap_or_default(),
                        value: String::new(),
                        inline: String::new(),
                        formula: false,
                    };
                    if !empty {
                        current = Some(cell);
                    }
                }
                if current.is_some() {
                    if local.as_ref() == "f" {
                        current.as_mut().ok_or_else(invalid)?.formula = true;
                    }
                    if local.as_ref() == "v" {
                        capture_value = !empty;
                    }
                    if local.as_ref() == "is" {
                        in_inline = !empty;
                    }
                    if local.as_ref() == "rPh" && !empty {
                        phonetic += 1;
                    }
                    if local.as_ref() == "t" {
                        capture_inline = in_inline && phonetic == 0 && !empty;
                    }
                }
            }
            Event::End(tag) if main => match tag.local_name().as_ref() {
                "sheetData" => in_data = false,
                "row" => row = None,
                "v" => capture_value = false,
                "t" => capture_inline = false,
                "is" => in_inline = false,
                "rPh" => phonetic = phonetic.checked_sub(1).ok_or_else(invalid)?,
                "c" => {
                    let cell = current.take().ok_or_else(invalid)?;
                    read_cell(cell)?;
                    capture_value = false;
                    capture_inline = false;
                    in_inline = false;
                    phonetic = 0;
                }
                _ => {}
            },
            Event::Text(value) => {
                if let Some(cell) = current.as_mut() {
                    if capture_value {
                        cell.value.push_str(&value.xml10_content());
                    }
                    if capture_inline {
                        cell.inline.push_str(&value.xml10_content());
                    }
                }
            }
            Event::CData(value) => {
                if let Some(cell) = current.as_mut() {
                    if capture_value {
                        cell.value.push_str(&value.xml10_content());
                    }
                    if capture_inline {
                        cell.inline.push_str(&value.xml10_content());
                    }
                }
            }
            Event::GeneralRef(value) => {
                if let Some(cell) = current.as_mut() {
                    let text = reference(value.as_ref())?;
                    if capture_value {
                        cell.value.push_str(&text);
                    }
                    if capture_inline {
                        cell.inline.push_str(&text);
                    }
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if !root || current.is_some() {
        return Err(invalid());
    }
    Ok(())
}

fn string_table<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Result<Vec<String>, String> {
    let has_shared = archive
        .file_names()
        .any(|name| name == "xl/sharedStrings.xml");
    if has_shared {
        shared_strings(&read_xml(archive, "xl/sharedStrings.xml")?)
    } else {
        Ok(Vec::new())
    }
}

/// Read one explicitly named, bounded sheet of literal values. Numeric values
/// matter here: an edited Excel day code such as 30 is often stored as a number.
pub(crate) fn value_table<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
    max_rows: usize,
    max_columns: usize,
    max_text_bytes: usize,
) -> Result<BTreeMap<usize, Vec<String>>, String> {
    validate_archive(archive)?;
    let sheets = sheets(&read_xml(archive, "xl/workbook.xml")?)?;
    let sheet = sheets
        .iter()
        .find(|sheet| sheet.name == name)
        .ok_or_else(|| {
            format!("Не знайдено аркуш «{name}». Перевірте, чи обрали таблицю з редактора.")
        })?;
    let relationships = relationships(&read_xml(archive, "xl/_rels/workbook.xml.rels")?)?;
    let rel = relationships
        .get(&sheet.relationship)
        .filter(|r| r.kind.ends_with("/worksheet"))
        .ok_or_else(invalid)?;
    let xml = read_xml(archive, &sheet_path(rel)?)?;
    let shared = string_table(archive)?;
    let mut rows = BTreeMap::new();
    let mut budget = max_text_bytes;
    scan_cells(&xml, &mut 0, max_rows * max_columns, |cell| {
        let (column, row) = coordinate(&cell.address)?;
        if column > max_columns || row > max_rows {
            return Err(format!(
                "Клітинка {} виходить за межі таблиці.",
                cell.address
            ));
        }
        if cell.formula {
            return Err(format!(
                "У клітинці {} є формула. Вставте звичайне значення.",
                cell.address
            ));
        }
        let text = match cell.kind.as_str() {
            "s" => shared
                .get(cell.value.trim().parse::<usize>().map_err(|_| invalid())?)
                .ok_or_else(invalid)?
                .clone(),
            "inlineStr" => decoded_cell_text(&cell.inline)?,
            "str" => decoded_cell_text(&cell.value)?,
            "" | "n" => cell.value,
            _ => {
                return Err(format!(
                    "Непідтримуваний тип даних у клітинці {}.",
                    cell.address
                ))
            }
        };
        if text.is_empty() {
            return Ok(());
        }
        budget = budget
            .checked_sub(text.len())
            .ok_or("Завеликий обсяг даних у таблиці.")?;
        let cells = rows
            .entry(row)
            .or_insert_with(|| vec![String::new(); max_columns]);
        cells[column - 1] = text;
        Ok(())
    })?;
    Ok(rows)
}

fn extract<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Result<Vec<TextCell>, String> {
    validate_archive(archive)?;
    let sheets = sheets(&read_xml(archive, "xl/workbook.xml")?)?;
    let relationships = relationships(&read_xml(archive, "xl/_rels/workbook.xml.rels")?)?;
    let shared = string_table(archive)?;
    let mut cells = Vec::new();
    let mut scanned = 0usize;
    let mut total = 0usize;
    let mut range_work = 0usize;
    for sheet in sheets {
        let relationship = relationships.get(&sheet.relationship).ok_or_else(invalid)?;
        if relationship.kind.ends_with("/chartsheet") {
            continue;
        }
        if !relationship.kind.ends_with("/worksheet") {
            return Err("Формат одного з аркушів XLSX не підтримується.".into());
        }
        let path = sheet_path(relationship)?;
        worksheet(
            &read_xml(archive, &path)?,
            &sheet.name,
            &shared,
            &mut cells,
            &mut scanned,
            &mut total,
            &mut range_work,
        )?;
    }
    Ok(cells)
}

/// The one user-provided default is tried locally, never packaged or uploaded.
pub fn import_default_text_cells(downloads: &Path) -> Result<Option<ImportedTextCells>, String> {
    let path = downloads.join(DEFAULT_TEXT_CATALOG_FILE);
    match fs::symlink_metadata(&path) {
        Ok(_) => import_text_cells(path.to_string_lossy().into_owned()).map(Some),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("Не вдалося прочитати початковий Excel із папки завантажень.".into()),
    }
}

const DEFAULT_TEXT_CATALOG_FILE: &str = "Як пишемо в БР Підсумкове та ЖБД.xlsx";

pub fn import_text_cells(path: String) -> Result<ImportedTextCells, String> {
    let path = Path::new(&path);
    let metadata = fs::symlink_metadata(path).map_err(|_| "Не вдалося відкрити XLSX-файл.")?;
    if path
        .extension()
        .and_then(|value| value.to_str())
        .is_none_or(|value| !value.eq_ignore_ascii_case("xlsx"))
        || !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() > xlsx::MAX_ARCHIVE_BYTES
    {
        return Err("Оберіть звичайний XLSX-файл без макросів розміром до 25 МБ.".into());
    }
    let file = File::open(path).map_err(|_| invalid())?;
    if file.metadata().map_err(|_| invalid())?.len() > xlsx::MAX_ARCHIVE_BYTES {
        return Err("XLSX-файл перевищує 25 МБ.".into());
    }
    let mut archive = ZipArchive::new(file).map_err(|_| invalid())?;
    let cells = extract(&mut archive)?;
    Ok(ImportedTextCells {
        file_name: path
            .file_name()
            .and_then(|value| value.to_str())
            .ok_or_else(invalid)?
            .into(),
        cells,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, ZipWriter};

    const CONTENT_TYPES: &str = "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/></Types>";
    const WORKBOOK: &str = "<x:workbook xmlns:x=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:link=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><x:sheets><x:sheet name=\"Перший &amp; другий\" sheetId=\"1\" link:id=\"rId1\"/><x:sheet name=\"Second\" sheetId=\"2\" link:id=\"rId2\"/></x:sheets></x:workbook>";
    const RELATIONSHIPS: &str = "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/><Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"/xl/worksheets/sheet2.xml\"/></Relationships>";
    const SHARED: &str = "<s:sst xmlns:s=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><s:si><s:t xml:space=\"preserve\">  Перший рядок\nДругий &amp; текст </s:t></s:si><s:si><s:r><s:t>Два </s:t></s:r><s:r><s:t>фрагменти</s:t></s:r><s:rPh sb=\"0\" eb=\"1\"><s:t>не включати</s:t></s:rPh></s:si><s:si><s:t>_x005F_x0041_/_x0042_/_x000D_</s:t></s:si><s:si><s:t/></s:si><s:si><s:t>00123</s:t></s:si></s:sst>";
    const SHEET_ONE: &str = "<m:worksheet xmlns:m=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><m:sheetData><m:row r=\"2\"><m:c r=\"B2\" t=\"s\"><m:v>0</m:v></m:c><m:c r=\"C2\" t=\"inlineStr\"><m:is><m:r><m:t>  </m:t></m:r><m:r><m:t>Ручний</m:t></m:r><m:rPh><m:t>не включати</m:t></m:rPh><m:r><m:t>\nтекст  </m:t></m:r></m:is></m:c><m:c r=\"D2\"><m:v>123</m:v></m:c><m:c r=\"E2\" t=\"str\"><m:v>Літерал</m:v></m:c><m:c r=\"F2\" t=\"b\"><m:v>1</m:v></m:c><m:c r=\"G2\" t=\"e\"><m:v>#N/A</m:v></m:c><m:c r=\"H2\" t=\"d\"><m:v>2026-01-01</m:v></m:c><m:c r=\"I2\" t=\"str\"><m:f>\"formula\"</m:f><m:v>Кеш формули</m:v></m:c><m:c r=\"J2\" t=\"s\"><m:f t=\"shared\" si=\"1\"/><m:v>999999</m:v></m:c><m:c r=\"K2\" t=\"inlineStr\"><m:f>1</m:f><m:is><m:t>Кеш</m:t></m:is></m:c><m:c r=\"L2\" t=\"inlineStr\"><m:is><m:t>=2+2</m:t></m:is></m:c><m:c r=\"M2\" t=\"inlineStr\"><m:is><m:t/></m:is></m:c><m:c r=\"N2\" t=\"s\"><m:v>4</m:v></m:c><m:c r=\"O2\" t=\"s\"><m:v>3</m:v></m:c><m:c r=\"P2\" t=\"inlineStr\"><m:is><m:t>\t \n</m:t></m:is></m:c></m:row></m:sheetData></m:worksheet>";
    const SHEET_TWO: &str = "<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData><row r=\"1\"><c r=\"A1\" t=\"s\"><v>1</v></c><c r=\"B1\" t=\"s\"><v>2</v></c><c r=\"C1\" t=\"str\"><v><![CDATA[Текст < & >]]></v></c></row></sheetData></worksheet>";

    fn package(overrides: &[(&str, &[u8])]) -> Vec<u8> {
        let entries = [
            ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
            ("_rels/.rels", b"<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>"),
            ("xl/workbook.xml", WORKBOOK.as_bytes()),
            ("xl/_rels/workbook.xml.rels", RELATIONSHIPS.as_bytes()),
            ("xl/sharedStrings.xml", SHARED.as_bytes()),
            ("xl/worksheets/sheet1.xml", SHEET_ONE.as_bytes()),
            ("xl/worksheets/sheet2.xml", SHEET_TWO.as_bytes()),
        ];
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, bytes) in entries {
            let bytes = overrides
                .iter()
                .find(|(key, _)| *key == name)
                .map_or(bytes, |(_, value)| *value);
            zip.start_file(name, options).unwrap();
            zip.write_all(bytes).unwrap();
        }
        for (name, bytes) in overrides {
            if entries.iter().any(|(key, _)| key == name) {
                continue;
            }
            zip.start_file(*name, options).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    fn read(bytes: &[u8]) -> Result<Vec<TextCell>, String> {
        extract(&mut ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid())?)
    }

    #[test]
    fn payments_read_xlsx_rejects_ambiguous_workbook_before_parsing_either_sheet() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Макет.xlsx");
        let workbook = WORKBOOK
            .replace("Перший &amp; другий", "БЧС")
            .replace("Second", "Виплати");
        fs::write(&path, package(&[("xl/workbook.xml", workbook.as_bytes())])).unwrap();
        let error = crate::payments_import::read(&path).unwrap_err();
        assert!(error.contains("окремими файлами"), "{error}");
    }

    #[test]
    fn extracts_only_literal_text_and_preserves_multiline_whitespace_and_rich_strings() {
        let cells = read(&package(&[])).unwrap();
        let actual: Vec<_> = cells
            .iter()
            .map(|cell| {
                (
                    cell.sheet.as_str(),
                    cell.address.as_str(),
                    cell.text.as_str(),
                )
            })
            .collect();
        assert_eq!(
            actual,
            vec![
                ("Перший & другий", "B2", "  Перший рядок\nДругий & текст "),
                ("Перший & другий", "C2", "  Ручний\nтекст  "),
                ("Перший & другий", "E2", "Літерал"),
                ("Перший & другий", "L2", "=2+2"),
                ("Перший & другий", "N2", "00123"),
                ("Перший & другий", "P2", "\t \n"),
                ("Second", "A1", "Два фрагменти"),
                ("Second", "B1", "_x0041_/B/\r"),
                ("Second", "C1", "Текст < & >"),
            ]
        );
    }

    #[test]
    fn compact_cell_coordinates_are_resolved_without_allocating_sparse_rows() {
        let xml = "<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData><row><c t=\"inlineStr\"><is><t>A</t></is></c><c t=\"str\"><v>B</v></c><c r=\"D1\" t=\"str\"><v>D</v></c><c t=\"str\"><v>E</v></c></row><row/><row><c r=\"XFD1048576\" t=\"str\"><v>Last</v></c></row></sheetData></worksheet>";
        validate_xml(xml).unwrap();
        let mut cells = Vec::new();
        worksheet(xml, "Sheet", &[], &mut cells, &mut 0, &mut 0, &mut 0).unwrap();
        assert_eq!(
            cells
                .iter()
                .map(|cell| cell.address.as_str())
                .collect::<Vec<_>>(),
            vec!["A1", "B1", "D1", "E1", "XFD1048576"]
        );
        for invalid_address in ["", "A0", "A01", "XFE1", "A1048577", "A1x", "$A$1", "А1"] {
            assert!(coordinate(invalid_address).is_err(), "{invalid_address}");
        }
    }

    #[test]
    fn missing_shared_strings_is_valid_for_inline_only_workbook() {
        let mut cells = Vec::new();
        worksheet("<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData><row r=\"1\"><c r=\"A1\" t=\"inlineStr\"><is><t>Без словника</t></is></c><c r=\"B1\" t=\"s\"><v/></c></row></sheetData></worksheet>", "Sheet", &[], &mut cells, &mut 0, &mut 0, &mut 0).unwrap();
        assert_eq!(cells.len(), 1);
        assert_eq!(cells[0].text, "Без словника");
        let invalid_shared = SHEET_TWO.replace("<v>1</v>", "<v>999999</v>");
        assert!(read(&package(&[(
            "xl/worksheets/sheet2.xml",
            invalid_shared.as_bytes()
        )]))
        .is_err());
    }

    #[test]
    fn spreadsheet_escapes_are_decoded_exactly_once_and_surrogates_are_validated() {
        assert_eq!(
            decoded_cell_text("A_x000D__x000A_ B _x005F_x0041_ _xD83D__xDE00_").unwrap(),
            "A\r\n B _x0041_ 😀"
        );
        for invalid_text in ["_xD800_", "_xDC00_", "_xD800__x0041_"] {
            assert!(decoded_cell_text(invalid_text).is_err());
        }
        assert!(decoded_cell_text(&"A".repeat(32768)).is_err());
    }

    #[test]
    fn cached_children_of_array_formulas_are_not_returned_as_literal_text() {
        let xml = "<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData><row r=\"1\"><c r=\"A1\" t=\"str\"><f t=\"array\" ref=\"A1:B2\">formula</f><v>cached</v></c><c r=\"B1\" t=\"str\"><v>cached child</v></c><c r=\"C1\" t=\"str\"><v>literal</v></c></row><row r=\"2\"><c r=\"A2\" t=\"inlineStr\"><is><t>cached child</t></is></c><c r=\"B2\" t=\"str\"><v>cached child</v></c></row></sheetData></worksheet>";
        let mut cells = Vec::new();
        worksheet(xml, "Sheet", &[], &mut cells, &mut 0, &mut 0, &mut 0).unwrap();
        assert_eq!(cells.len(), 1);
        assert_eq!(cells[0].address, "C1");
        assert_eq!(cells[0].text, "literal");
    }

    #[test]
    fn rejects_macros_malformed_xml_external_sheets_and_ambiguous_addresses() {
        assert!(read(&package(&[("xl/VBAPROJECT.BIN", b"not a macro")])).is_err());
        let macro_type = CONTENT_TYPES.replace(
            "spreadsheetml.sheet.main+xml",
            "ms-excel.sheet.macroEnabled.main+xml",
        );
        assert!(read(&package(&[("[Content_Types].xml", macro_type.as_bytes())])).is_err());
        for relationship in [
            RELATIONSHIPS.replace("worksheets/sheet1.xml", "https://example.invalid/sheet.xml"),
            RELATIONSHIPS.replace(
                "Target=\"worksheets/sheet1.xml\"",
                "Target=\"sheet.xml\" TargetMode=\"External\"",
            ),
            RELATIONSHIPS.replace("worksheets/sheet1.xml", "../sheet.xml"),
        ] {
            assert!(read(&package(&[(
                "xl/_rels/workbook.xml.rels",
                relationship.as_bytes()
            )]))
            .is_err());
        }
        for xml in [
            "<!DOCTYPE sst [<!ENTITY x SYSTEM 'file:///secret'>]><sst>&x;</sst>",
            "<sst><si></sst>",
            "<sst>&undefined;</sst>",
            "<sst/><sst/>",
        ] {
            assert!(validate_xml(xml).is_err());
        }
        let duplicate = SHEET_ONE.replace("r=\"C2\"", "r=\"B2\"");
        assert!(read(&package(&[(
            "xl/worksheets/sheet1.xml",
            duplicate.as_bytes()
        )]))
        .is_err());
        assert!(read(&package(&[("../outside.xml", b"<outside/>")])).is_err());
        assert!(read(&package(&[("XL/WORKBOOK.XML", WORKBOOK.as_bytes())])).is_err());
    }

    #[test]
    fn returns_an_explicit_error_instead_of_truncating_when_limits_are_exceeded() {
        let mut cells = Vec::new();
        let mut total = MAX_TOTAL_TEXT_BYTES;
        let cell = Cell {
            address: "A1".into(),
            kind: "str".into(),
            value: "X".into(),
            inline: String::new(),
            formula: false,
        };
        assert!(append_cell(cell, "Sheet", &[], &mut cells, &mut total).is_err());
        let mut cells = Vec::new();
        let mut scanned = MAX_SCANNED_CELLS;
        assert!(worksheet(
            SHEET_ONE,
            "Sheet",
            &[],
            &mut cells,
            &mut scanned,
            &mut 0,
            &mut 0
        )
        .is_err());
        let many = (0..65)
            .map(|index| format!("<sheet name=\"S{index}\" r:id=\"r{index}\"/>"))
            .collect::<String>();
        assert!(sheets(&format!(
            "<workbook xmlns=\"{}\" xmlns:r=\"urn:test\"><sheets>{many}</sheets></workbook>",
            MAIN_NAMESPACES[0]
        ))
        .is_err());
    }

    #[test]
    fn default_catalog_reads_only_the_expected_local_workbook() {
        let directory = tempfile::tempdir().unwrap();
        fs::write(directory.path().join("another.xlsx"), package(&[])).unwrap();
        assert!(import_default_text_cells(directory.path())
            .unwrap()
            .is_none());
        let path = directory.path().join(DEFAULT_TEXT_CATALOG_FILE);
        let source = package(&[]);
        fs::write(&path, &source).unwrap();
        assert!(!import_default_text_cells(directory.path())
            .unwrap()
            .unwrap()
            .cells
            .is_empty());
        assert_eq!(fs::read(&path).unwrap(), source);
        fs::write(&path, b"not an Excel workbook").unwrap();
        assert!(import_default_text_cells(directory.path()).is_err());
    }

    #[test]
    fn local_read_does_not_change_the_workbook_or_create_sidecar_files() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("literal-text.xlsx");
        let bytes = package(&[]);
        fs::write(&path, &bytes).unwrap();
        let imported = import_text_cells(path.to_string_lossy().into()).unwrap();
        assert_eq!(imported.file_name, "literal-text.xlsx");
        assert_eq!(imported.cells.len(), 9);
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
        assert!(import_text_cells(directory.path().to_string_lossy().into()).is_err());
        #[cfg(unix)]
        {
            let link = directory.path().join("link.xlsx");
            std::os::unix::fs::symlink(&path, &link).unwrap();
            assert!(import_text_cells(link.to_string_lossy().into()).is_err());
        }
    }
}
