use std::{
    fs::File,
    io::{Read, Seek, Write},
    path::Path,
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

pub const MAX_ARCHIVE_BYTES: u64 = 25 * 1024 * 1024;
const MAX_XML_BYTES: u64 = 20 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES: u64 = 80 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES: usize = 512;

pub(crate) fn validate_export_sheet_size(sheet: &str) -> Result<(), String> {
    if sheet.len() as u64 > MAX_XML_BYTES {
        return Err("Обсяг даних аркуша перевищує безпечний ліміт 20 МБ. Файл не створено. Розділіть дані на окремі БЧС або скоротіть довгі текстові поля.".into());
    }
    Ok(())
}

#[derive(Debug, Clone, Default)]
pub struct Cell {
    pub value: String,
    pub style: Option<usize>,
    pub has_formula: bool,
}

#[derive(Debug, Clone)]
pub struct SheetRow {
    pub number: usize,
    pub cells: Vec<Cell>,
}

pub fn validate_archive<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Result<(), String> {
    if archive.len() > MAX_ARCHIVE_ENTRIES {
        return Err("XLSX містить забагато внутрішніх файлів.".into());
    }
    let mut total = 0u64;
    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|_| "Не вдалося перевірити структуру XLSX.".to_string())?;
        if entry.name().contains('\\') || entry.enclosed_name().is_none() {
            return Err("Excel-файл містить небезпечний внутрішній шлях.".into());
        }
        total = total
            .checked_add(entry.size())
            .ok_or_else(|| "XLSX має некоректний розмір.".to_string())?;
        if total > MAX_UNCOMPRESSED_BYTES {
            return Err("XLSX завеликий після розпакування.".into());
        }
        if entry.name().ends_with("vbaProject.bin") {
            return Err("Файли з макросами не підтримуються. Експортуйте БЧС як .xlsx.".into());
        }
    }
    Ok(())
}

pub(crate) fn read_text<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
) -> Result<String, String> {
    let mut entry = archive
        .by_name(name)
        .map_err(|_| format!("XLSX не містить «{name}»."))?;
    if entry.size() > MAX_XML_BYTES {
        return Err(format!("Внутрішній файл «{name}» завеликий."));
    }
    let mut xml = String::new();
    entry
        .by_ref()
        .take(MAX_XML_BYTES + 1)
        .read_to_string(&mut xml)
        .map_err(|_| format!("Не вдалося прочитати «{name}» як XML."))?;
    if xml.len() as u64 > MAX_XML_BYTES {
        return Err(format!("Внутрішній файл «{name}» завеликий."));
    }
    Ok(xml)
}

fn optional_text<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
) -> Result<Option<String>, String> {
    match archive.by_name(name) {
        Ok(mut entry) => {
            if entry.size() > MAX_XML_BYTES {
                return Err(format!("Внутрішній файл «{name}» завеликий."));
            }
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|_| format!("Не вдалося прочитати «{name}» як XML."))?;
            Ok(Some(xml))
        }
        Err(zip::result::ZipError::FileNotFound) => Ok(None),
        Err(_) => Err(format!("Не вдалося прочитати «{name}».")),
    }
}

fn xml_unescape(value: &str) -> String {
    value
        .replace("&#10;", "\n")
        .replace("&#13;", "\r")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

pub(crate) fn attribute(fragment: &str, name: &str) -> Option<String> {
    fragment
        .split_once(&format!("{name}=\""))?
        .1
        .split_once('"')
        .map(|(value, _)| xml_unescape(value))
}

fn text_nodes(fragment: &str) -> String {
    fragment
        .split("<t")
        .skip(1)
        .filter_map(|part| part.split_once('>').map(|(_, tail)| tail))
        .filter_map(|part| part.split_once("</t>").map(|(text, _)| text))
        .map(xml_unescape)
        .collect()
}

fn shared_strings<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Result<Vec<String>, String> {
    let Some(xml) = optional_text(archive, "xl/sharedStrings.xml")? else {
        return Ok(Vec::new());
    };
    let xml = xml.replace("<x:", "<").replace("</x:", "</");
    Ok(xml
        .split("<si>")
        .skip(1)
        .filter_map(|item| item.split_once("</si>").map(|(value, _)| value))
        .map(text_nodes)
        .collect())
}

fn column_index(reference: &str) -> Option<usize> {
    let mut value = 0usize;
    let mut found = false;
    for letter in reference
        .chars()
        .take_while(|character| character.is_ascii_alphabetic())
    {
        found = true;
        value = value
            .checked_mul(26)?
            .checked_add((letter.to_ascii_uppercase() as u8 - b'A' + 1) as usize)?;
    }
    found.then(|| value - 1)
}

fn cell_value(fragment: &str, shared: &[String]) -> String {
    let inline = text_nodes(fragment);
    if !inline.is_empty() {
        return inline;
    }
    let raw = fragment
        .split_once("<v>")
        .and_then(|(_, value)| value.split_once("</v>"))
        .map(|(value, _)| value)
        .unwrap_or("");
    if fragment.contains("t=\"s\"") {
        return raw
            .parse::<usize>()
            .ok()
            .and_then(|index| shared.get(index))
            .cloned()
            .unwrap_or_default();
    }
    xml_unescape(raw)
}

fn worksheet_rows(xml: &str, shared: &[String]) -> Vec<SheetRow> {
    let xml = xml.replace("<x:", "<").replace("</x:", "</");
    xml.split("<row ")
        .skip(1)
        .filter_map(|raw| {
            let (row, _) = raw.split_once("</row>")?;
            let opening = row.split_once('>').map(|(opening, _)| opening)?;
            let number = attribute(opening, "r")?.parse::<usize>().ok()?;
            let parsed = row
                .split("<c ")
                .skip(1)
                .filter_map(|cell| {
                    let fragment = cell.split_once("</c>").map(|(value, _)| value)?;
                    let opening = fragment.split_once('>').map(|(value, _)| value)?;
                    let index = column_index(&attribute(opening, "r")?)?;
                    Some((
                        index,
                        Cell {
                            value: cell_value(fragment, shared),
                            style: attribute(opening, "s").and_then(|value| value.parse().ok()),
                            has_formula: fragment.contains("<f") || fragment.contains(":f"),
                        },
                    ))
                })
                .collect::<Vec<_>>();
            let length = parsed.iter().map(|(index, _)| index + 1).max().unwrap_or(0);
            let mut cells = vec![Cell::default(); length];
            for (index, cell) in parsed {
                cells[index] = cell;
            }
            Some(SheetRow { number, cells })
        })
        .collect()
}

fn worksheet_path<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    expected_name: &str,
) -> Result<String, String> {
    let workbook = read_text(archive, "xl/workbook.xml")?;
    let workbook = workbook.replace("<x:", "<").replace("</x:", "</");
    let relationship_id = workbook
        .split("<sheet ")
        .skip(1)
        .filter_map(|sheet| sheet.split_once('>').map(|(opening, _)| opening))
        .find(|sheet| attribute(sheet, "name").as_deref() == Some(expected_name))
        .and_then(|sheet| attribute(sheet, "r:id"))
        .ok_or_else(|| format!("Відсутній аркуш «{expected_name}»."))?;

    let relationships = read_text(archive, "xl/_rels/workbook.xml.rels")?;
    let relationship = relationships
        .split("<Relationship ")
        .skip(1)
        .filter_map(|item| item.split_once('>').map(|(opening, _)| opening))
        .find(|item| attribute(item, "Id").as_deref() == Some(&relationship_id))
        .ok_or_else(|| format!("Не вдалося знайти зв’язок аркуша «{expected_name}»."))?;
    if attribute(relationship, "TargetMode").as_deref() == Some("External") {
        return Err("Зовнішні аркуші не підтримуються.".into());
    }
    let target = attribute(relationship, "Target")
        .ok_or_else(|| format!("Аркуш «{expected_name}» не має внутрішнього шляху."))?;
    let target = target.trim_start_matches('/').replace('\\', "/");
    let path = if target.starts_with("xl/") {
        target
    } else {
        format!("xl/{target}")
    };
    if !path.starts_with("xl/worksheets/") || path.contains("..") {
        return Err("Некоректний внутрішній шлях аркуша XLSX.".into());
    }
    Ok(path)
}

pub fn read_sheet<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    expected_name: &str,
) -> Result<Vec<SheetRow>, String> {
    let shared = shared_strings(archive)?;
    let path = worksheet_path(archive, expected_name)?;
    let xml = read_text(archive, &path)?;
    Ok(worksheet_rows(&xml, &shared))
}

pub fn read_bcs_sheet<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
) -> Result<Vec<SheetRow>, String> {
    read_sheet(archive, "БЧС")
}

/// Bounded reader for rigid report schemas. Validate coordinates before allocating cell vectors.
pub fn read_sheet_bounded<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    expected_name: &str,
    max_rows: usize,
    max_columns: usize,
) -> Result<Vec<SheetRow>, String> {
    read_sheet_bounded_with_xml(archive, expected_name, max_rows, max_columns).map(|(rows, _)| rows)
}

/// Return XML from the same resolved sheet so callers can inspect merge ranges.
pub(crate) fn read_sheet_bounded_with_xml<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    expected_name: &str,
    max_rows: usize,
    max_columns: usize,
) -> Result<(Vec<SheetRow>, String), String> {
    let path = worksheet_path(archive, expected_name)?;
    let shared = shared_strings(archive)?;
    let xml = read_text(archive, &path)?
        .replace("<x:", "<")
        .replace("</x:", "</");
    if xml.split("<row ").skip(1).take(max_rows + 1).count() > max_rows {
        return Err("Аркуш містить забагато рядків.".into());
    }
    let mut text_budget = MAX_XML_BYTES as usize;
    for raw in xml.split("<c ").skip(1) {
        let opening = raw
            .split_once('>')
            .map(|(opening, _)| opening)
            .unwrap_or(raw);
        let reference =
            attribute(opening, "r").ok_or_else(|| "Комірка XLSX не має адреси.".to_string())?;
        let index = column_index(&reference)
            .ok_or_else(|| "Некоректна адреса комірки XLSX.".to_string())?;
        if index >= max_columns {
            return Err(format!(
                "Аркуш має містити не більше {max_columns} колонок."
            ));
        }
        // A small sheet can reference the same long shared string many times.
        if opening.contains(r#"t="s""#) {
            let value = cell_value(raw.split_once("</c>").map_or("", |(cell, _)| cell), &shared);
            text_budget = text_budget
                .checked_sub(value.len())
                .ok_or("Завеликий обсяг тексту на аркуші Excel.")?;
        }
    }
    Ok((worksheet_rows(&xml, &shared), xml))
}

fn esc(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[allow(dead_code)]
pub fn write_styled_workbook(
    path: &Path,
    sheet_name: &str,
    sheet_xml: &str,
    styles: &str,
    theme: &str,
) -> Result<(), String> {
    let file = File::create(path).map_err(|_| "Не вдалося створити Excel-файл.".to_string())?;
    let mut archive = ZipWriter::new(file);
    let options = SimpleFileOptions::default();
    let files = [
        (
            "[Content_Types].xml",
            "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/><Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/><Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/><Override PartName=\"/xl/theme/theme1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.theme+xml\"/></Types>".to_string(),
        ),
        (
            "_rels/.rels",
            "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>".to_string(),
        ),
        (
            "xl/_rels/workbook.xml.rels",
            "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/><Relationship Id=\"rIdStyles\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/><Relationship Id=\"rIdTheme\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme\" Target=\"theme/theme1.xml\"/></Relationships>".to_string(),
        ),
        (
            "xl/workbook.xml",
            format!("<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets><sheet name=\"{}\" sheetId=\"1\" r:id=\"rId1\"/></sheets></workbook>", esc(sheet_name)),
        ),
        ("xl/styles.xml", styles.to_string()),
        ("xl/theme/theme1.xml", theme.to_string()),
        ("xl/worksheets/sheet1.xml", sheet_xml.to_string()),
    ];

    for (name, content) in files {
        archive
            .start_file(name, options)
            .map_err(|_| "Не вдалося сформувати Excel-файл.".to_string())?;
        archive
            .write_all(content.as_bytes())
            .map_err(|_| "Не вдалося записати Excel-файл.".to_string())?;
    }
    archive
        .finish()
        .map_err(|_| "Не вдалося завершити Excel-файл.".to_string())?;
    Ok(())
}

#[derive(Default)]
pub(crate) struct BcsExtras<'a> {
    pub locations: Option<&'a str>,
    pub settings: Option<&'a str>,
}

impl BcsExtras<'_> {
    pub fn validate(&self) -> Result<(), String> {
        for sheet in [self.locations, self.settings].into_iter().flatten() {
            validate_export_sheet_size(sheet)?;
        }
        Ok(())
    }
}

/// Append settings last, preserving the sheet IDs of БЧС, Аналітика and Локації.
pub(crate) fn write_bcs_parts<W: Write + Seek>(
    archive: &mut ZipWriter<W>,
    options: SimpleFileOptions,
    files: &[(&str, &str)],
    start_index: usize,
    extras: BcsExtras,
) -> Result<(), String> {
    let mut write_part = |name: &str, body: &str| -> Result<(), String> {
        archive
            .start_file(name, options)
            .map_err(|_| "Не вдалося сформувати Excel-файл.".to_string())?;
        archive
            .write_all(body.as_bytes())
            .map_err(|_| "Не вдалося записати Excel-файл.".to_string())
    };
    let sheets = [
        extras.locations.map(|sheet| ("Локації", "", sheet)),
        extras
            .settings
            .map(|sheet| (crate::bcs_settings::SHEET, r#" state="veryHidden""#, sheet)),
    ];
    let mut overrides = String::new();
    let mut relationships = String::new();
    let mut workbook = String::new();
    for (offset, (name, state, _)) in sheets.iter().flatten().enumerate() {
        let index = start_index + offset;
        let path = format!("worksheets/sheet{index}.xml");
        overrides.push_str(&format!(
            r#"<Override PartName="/xl/{path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#
        ));
        relationships.push_str(&format!(
            r#"<Relationship Id="rId{index}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="{path}"/>"#
        ));
        workbook.push_str(&format!(
            r#"<sheet name="{name}" sheetId="{index}"{state} r:id="rId{index}"/>"#
        ));
    }
    for &(name, body) in files {
        let (close, extra) = match name {
            "[Content_Types].xml" => ("</Types>", &overrides),
            "xl/_rels/workbook.xml.rels" => ("</Relationships>", &relationships),
            "xl/workbook.xml" => ("</sheets>", &workbook),
            _ => {
                write_part(name, body)?;
                continue;
            }
        };
        write_part(name, &body.replacen(close, &format!("{extra}{close}"), 1))?;
    }
    for (offset, (_, _, sheet)) in sheets.into_iter().flatten().enumerate() {
        let index = start_index + offset;
        write_part(&format!("xl/worksheets/sheet{index}.xml"), sheet)?;
    }
    Ok(())
}

/// Writes the editable BCS workbook used by the template builder and the
/// in-app editor. Keeping this separate from `write_styled_workbook` preserves
/// the calculation settings expected by the BCS formulas.
#[cfg(test)]
pub fn write_bcs_workbook(
    path: &Path,
    bcs_sheet_xml: &str,
    styles: &str,
    theme: &str,
) -> Result<(), String> {
    write_bcs_with_extras(path, bcs_sheet_xml, styles, theme, BcsExtras::default())
}

pub(crate) fn write_bcs_with_extras(
    path: &Path,
    bcs_sheet_xml: &str,
    styles: &str,
    theme: &str,
    extras: BcsExtras,
) -> Result<(), String> {
    extras.validate()?;
    validate_export_sheet_size(bcs_sheet_xml)?;
    publish_bcs_xlsx(path, |file| {
        let mut archive = ZipWriter::new(file);
        let options = SimpleFileOptions::default();
        let files = [
        (
            "[Content_Types].xml",
            "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/><Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/><Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/><Override PartName=\"/xl/theme/theme1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.theme+xml\"/></Types>",
        ),
        (
            "_rels/.rels",
            "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>",
        ),
        (
            "xl/_rels/workbook.xml.rels",
            "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/><Relationship Id=\"rIdStyles\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/><Relationship Id=\"rIdTheme\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme\" Target=\"theme/theme1.xml\"/></Relationships>",
        ),
        (
            "xl/workbook.xml",
            "<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets><sheet name=\"БЧС\" sheetId=\"1\" r:id=\"rId1\"/></sheets><calcPr calcId=\"191029\" calcMode=\"auto\" fullCalcOnLoad=\"1\" forceFullCalc=\"1\"/></workbook>",
        ),
        ("xl/styles.xml", styles),
        ("xl/theme/theme1.xml", theme),
        ("xl/worksheets/sheet1.xml", bcs_sheet_xml),
    ];

        write_bcs_parts(&mut archive, options, &files, 2, extras)?;
        archive
            .finish()
            .map_err(|_| "Не вдалося завершити Excel-файл.".to_string())?;
        Ok(())
    })
}

// Save beside the destination so only a complete ZIP can replace a prior workbook.
// A dropped temporary file is cleaned up on write, sync or replacement failure.
fn publish_bcs_xlsx(
    path: &Path,
    write: impl FnOnce(&mut File) -> Result<(), String>,
) -> Result<(), String> {
    if let Ok(metadata) = path.symlink_metadata() {
        if !metadata.is_file() || metadata.permissions().readonly() {
            return Err("Виберіть звичайний файл Excel з дозволом на запис.".into());
        }
    }
    let folder = path
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let mut temp = tempfile::Builder::new()
        .prefix(".bcs-")
        .tempfile_in(folder)
        .map_err(|_| {
            "Не вдалося створити тимчасовий XLSX. Перевірте вільне місце та доступ до папки."
                .to_string()
        })?;
    write(temp.as_file_mut())?;
    temp.as_file_mut().sync_all().map_err(|_| {
        "Не вдалося завершити запис XLSX на диск. Перевірте вільне місце.".to_string()
    })?;
    temp.persist(path).map_err(|_| {
        "Не вдалося зберегти XLSX. Закрийте файл у Excel або виберіть іншу назву чи папку."
            .to_string()
    })?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incomplete_export_cannot_truncate_a_previous_workbook() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("Повторне збереження.xlsx");
        std::fs::write(&path, b"original workbook").unwrap();
        let result = publish_bcs_xlsx(&path, |file| {
            file.write_all(b"partial ZIP").unwrap();
            Err("disk full".into())
        });
        assert_eq!(result, Err("disk full".into()));
        assert_eq!(std::fs::read(&path).unwrap(), b"original workbook");
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 1);
        write_bcs_workbook(&path, "<worksheet/>", "<styles/>", "<theme/>").unwrap();
        let mut archive = ZipArchive::new(File::open(&path).unwrap()).unwrap();
        assert!(archive.by_name("xl/worksheets/sheet1.xml").is_ok());
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[test]
    fn parses_columns_beyond_z_and_rejects_missing_letters_without_panicking() {
        assert_eq!(column_index("Z3"), Some(25));
        assert_eq!(column_index("AA3"), Some(26));
        assert_eq!(column_index("AI3"), Some(34));
        assert_eq!(column_index("XFD1"), Some(16383));
        for reference in ["", "3", "[3", "?1"] {
            assert_eq!(column_index(reference), None);
        }
    }

    fn write_test_archive(path: &Path, entries: &[(&str, &[u8])]) {
        let file = File::create(path).unwrap();
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default();
        for (name, value) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(value).unwrap();
        }
        writer.finish().unwrap();
    }

    #[test]
    fn validation_rejects_a_vba_project() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("macro-enabled.xlsm");
        write_test_archive(
            &path,
            &[
                ("[Content_Types].xml", b"<Types/>"),
                ("xl/vbaProject.bin", b"VBA PROJECT PLACEHOLDER"),
            ],
        );

        let file = File::open(path).unwrap();
        let mut archive = ZipArchive::new(file).unwrap();
        let error = validate_archive(&mut archive).unwrap_err();
        assert!(error.contains("макросами"));
    }

    #[test]
    fn validation_still_rejects_unsafe_archive_paths() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("unsafe.xlsm");
        write_test_archive(&path, &[("../outside.xml", b"<xml/>")]);

        let file = File::open(path).unwrap();
        let mut archive = ZipArchive::new(file).unwrap();
        let error = validate_archive(&mut archive).unwrap_err();
        assert!(error.contains("небезпечний внутрішній шлях"));
    }
}
