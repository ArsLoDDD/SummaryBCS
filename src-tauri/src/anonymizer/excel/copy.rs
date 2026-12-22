use super::*;
use std::io::Read;

const SHARED: &str = "xl/sharedStrings.xml";

struct Package<'a> {
    zip: Archive<'a>,
    tabs: Vec<(String, String)>,
    files: Vec<String>,
    removed: bool,
}

fn numbered(path: &str, prefix: &str, suffix: &str) -> bool {
    path.strip_prefix(prefix)
        .and_then(|s| s.strip_suffix(suffix))
        .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
}

fn picture(name: &str) -> bool {
    [".png", ".jpg", ".jpeg"]
        .iter()
        .any(|ext| numbered(&name.to_ascii_lowercase(), "xl/media/image", ext))
}

fn read_image(zip: &mut Archive<'_>, name: &str) -> Result<Vec<u8>, String> {
    let mut data = Vec::new();
    zip.by_name(name)
        .map_err(|_| BAD)?
        .take((XML + 1) as u64)
        .read_to_end(&mut data)
        .map_err(|_| BAD)?;
    if data.len() > XML {
        return Err(LARGE.into());
    }
    super::super::media::clean(&data)
}

fn supported(name: &str, tabs: &[(String, String)]) -> bool {
    matches!(
        name,
        "[Content_Types].xml"
            | "_rels/.rels"
            | "xl/_rels/workbook.xml.rels"
            | "xl/workbook.xml"
            | "xl/styles.xml"
            | SHARED
    ) || picture(name)
        || tabs.iter().any(|(file, _)| name == file)
        || [
            "xl/theme/theme",
            "xl/drawings/drawing",
            "xl/charts/chart",
            "xl/drawings/charts/chart",
            "xl/tables/table",
        ]
        .iter()
        .any(|prefix| numbered(name, prefix, ".xml"))
        || ["xl/worksheets/_rels/sheet", "xl/drawings/_rels/drawing"]
            .iter()
            .any(|prefix| numbered(name, prefix, ".xml.rels"))
}

impl<'a> Package<'a> {
    fn open(bytes: &'a [u8]) -> Result<Self, String> {
        if bytes.len() as u64 > xlsx::MAX_ARCHIVE_BYTES {
            return Err(LARGE.into());
        }
        let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|_| BAD)?;
        xlsx::validate_archive(&mut zip)?;
        let tabs = worksheet_paths(&mut zip)?;
        if tabs.is_empty() {
            return Err(BAD.into());
        }
        let mut files = Vec::new();
        let mut removed = false;
        for name in zip.file_names() {
            if supported(name, &tabs) {
                files.push(name.to_owned());
            } else if !name.ends_with('/')
                && !name.starts_with("docProps/")
                && name != "xl/calcChain.xml"
            {
                if name.starts_with("xl/media/") {
                    return Err("У книзі є зображення в непідтримуваному форматі. Замініть їх копіями PNG або JPEG.".into());
                }
                if name.starts_with("xl/pivot") || name.starts_with("xl/queryTables/") {
                    return Err("У книзі є зведені таблиці або запити з власним кешем. Збережіть їх як звичайні діапазони в окремій копії XLSX.".into());
                }
                removed = true;
            }
        }
        // The metadata preview follows this deterministic order even if the
        // archive library returns its file names in a different order.
        files.sort_by_key(|name| (name != "xl/workbook.xml", name == SHARED, name.clone()));
        Ok(Self {
            zip,
            tabs,
            files,
            removed,
        })
    }
}

pub(super) fn read(bytes: &[u8]) -> Result<Content, String> {
    let mut archive = Package::open(bytes)?;
    let strings = shared_strings(&mut archive.zip)?;
    let mut sheets = Vec::new();
    let mut budget = Budget::default();
    let mut formulas = false;
    for (path, _) in &archive.tabs {
        sheets.push(worksheet(
            &part(&mut archive.zip, path)?,
            &strings,
            &mut budget,
            &mut formulas,
        )?);
    }
    let mut meta = metadata::Review::new(&archive.tabs, None, &sheets)?;
    for name in &archive.files {
        if picture(name) {
            read_image(&mut archive.zip, name)?;
            continue;
        }
        let xml = part(&mut archive.zip, name)?;
        let sheet = archive
            .tabs
            .iter()
            .position(|(p, _)| p == name)
            .map(|i| &sheets[i]);
        meta.clean(&xml, &archive.files, sheet)?;
    }
    let mut warnings = vec![
        "Перевірте також приховані рядки, стовпці й аркуші та останню вкладку з назвами й додатковим текстом. Історія правок, коментарі та властивості книги не копіюються.".to_owned(),
    ];
    if archive.files.iter().any(|name| picture(name)) {
        warnings.push("Зображення PNG і JPEG залишаються в книзі. Текст на них не розпізнається. Перевірте їх перед передаванням.".into());
    }
    if formulas {
        warnings.push("Збережені результати формул вилучено. Після відкриття копії в Excel перевірте перераховані значення.".into());
    }
    if meta.masked_prices {
        warnings.push("У стовпцях вартості й суми формули з явно вписаними числами замінено на нуль. Перевірте підсумки після відкриття копії в Excel.".into());
    }
    if archive.removed || meta.removed {
        warnings.push("Зовнішні посилання, небезпечні формули, примітки й вкладення не переносяться. Звірте відповідні місця в копії.".into());
    }
    if meta.cleared_chart {
        warnings.push("Кеш складних діаграм очищено. Відкрийте копію в Excel і перевірте графіки після перерахунку.".into());
    }
    let rows = meta.rows;
    sheets.push(rows);
    Ok(Content { sheets, warnings })
}

pub(super) fn render_copy(
    bytes: &[u8],
    original: &[Sheet],
    reviewed: &[Sheet],
    edits: &Edits,
) -> Result<Vec<u8>, String> {
    let mut archive = Package::open(bytes)?;
    let count = archive.tabs.len();
    if original.len() != count + 1 || reviewed.len() != count + 1 {
        return Err(WRITE.into());
    }
    let mut meta = metadata::Review::new(&archive.tabs, Some(&reviewed[count]), reviewed)?;
    let mut cells = cells::Apply::new(
        original,
        reviewed,
        edits,
        shared_strings(&mut archive.zip)?.len(),
    );
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut total = 0;
    for name in &archive.files {
        if picture(name) {
            let bytes = read_image(&mut archive.zip, name)?;
            total += bytes.len();
            if total > 80 * 1024 * 1024 {
                return Err(LARGE.into());
            }
            writer
                .start_file(name.as_str(), options)
                .map_err(|_| WRITE)?;
            writer.write_all(&bytes).map_err(|_| WRITE)?;
            continue;
        }
        let sheet = archive.tabs.iter().position(|(p, _)| p == name);
        let xml = meta.clean(
            &part(&mut archive.zip, name)?,
            &archive.files,
            sheet.map(|i| &original[i]),
        )?;
        let xml = if let Some(index) = sheet {
            cells.sheet(index, &xml)?
        } else if name == SHARED {
            cells.shared(&xml)?
        } else {
            xml
        };
        total += xml.len();
        if xml.len() > XML || total > 80 * 1024 * 1024 {
            return Err(LARGE.into());
        }
        writer
            .start_file(name.as_str(), options)
            .map_err(|_| WRITE)?;
        writer.write_all(xml.as_bytes()).map_err(|_| WRITE)?;
    }
    if meta.rows != original[count] {
        return Err(WRITE.into());
    }
    let bytes = writer.finish().map_err(|_| WRITE)?.into_inner();
    if bytes.len() as u64 > xlsx::MAX_ARCHIVE_BYTES {
        return Err(LARGE.into());
    }
    Ok(bytes)
}

// Work in XML byte coordinates, leaving even the whitespace and namespaces
// of unmodified elements intact. Overlapping edits indicate malformed input.
pub(super) struct Patch<'a> {
    xml: &'a str,
    cursor: usize,
    out: String,
}
impl<'a> Patch<'a> {
    pub(super) fn new(xml: &'a str) -> Self {
        Self {
            xml,
            cursor: 0,
            out: String::new(),
        }
    }
    pub(super) fn replace(&mut self, r: Range<usize>, text: &str) -> Check<()> {
        self.out
            .push_str(self.xml.get(self.cursor..r.start).ok_or(BAD)?);
        self.out.push_str(text);
        self.cursor = r.end;
        if self.out.len() > XML {
            return Err(LARGE);
        }
        Ok(())
    }
    pub(super) fn finish(mut self) -> Check<String> {
        self.replace(self.xml.len()..self.xml.len(), "")?;
        Ok(self.out)
    }
}

pub(super) fn escaped(s: &str) -> String {
    quick_xml::escape::escape(s).replace('\r', "&#13;")
}

// Preserve all original qualified attributes except the explicit changes.
pub(super) fn opening(
    tag: &BytesStart<'_>,
    empty: bool,
    mut changes: Vec<(&str, Option<String>)>,
) -> Check<String> {
    let mut xml = format!("<{}", tag.name().as_ref());
    for a in tag.attributes() {
        let a = a.map_err(|_| BAD)?;
        let key = a.key.as_ref();
        let value = if let Some(i) = changes.iter().position(|(k, _)| *k == key) {
            let Some(value) = changes.remove(i).1 else {
                continue;
            };
            value
        } else {
            a.normalized_value(XmlVersion::Implicit1_0)
                .map_err(|_| BAD)?
                .into_owned()
        };
        xml.push_str(&format!(
            " {key}=\"{}\"",
            escaped(&value).replace('\n', "&#10;").replace('\t', "&#9;")
        ));
    }
    for (key, value) in changes {
        if let Some(value) = value {
            xml.push_str(&format!(" {key}=\"{}\"", escaped(&value)))
        }
    }
    xml.push_str(if empty { "/>" } else { ">" });
    Ok(xml)
}
