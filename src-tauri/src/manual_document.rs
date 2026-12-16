//! Local manual editing of a DOCX. Only the unfilled standard form ships with the editor.
use quick_xml::{events::Event, name::ResolveResult, reader::NsReader, Reader, XmlVersion};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{Cursor, Read, Write},
    ops::Range,
    path::{Path, PathBuf},
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

#[path = "../form_style.rs"]
mod form_style;

pub(crate) const MAX_TEMPLATE_BYTES: usize = 4 * 1024 * 1024;
const MAX_PART_BYTES: usize = 8 * 1024 * 1024;
const MAX_PACKAGE_BYTES: usize = 40 * 1024 * 1024;
const MAX_PARAGRAPHS: usize = 5000;
const MAX_PARAGRAPH_TEXT: usize = 32_768;
const MAX_EDIT_TEXT: usize = 1024 * 1024;
const BUILTIN_FORM: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/blank-form.docx"));
const WORD_NS: &[&str] = &[
    "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "http://purl.oclc.org/ooxml/wordprocessingml/main",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedManualDocument {
    file_name: String,
    bytes: Vec<u8>,
    paragraphs: Vec<ManualParagraph>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ManualParagraph {
    id: String,
    text: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ManualParagraphEdit {
    id: String,
    text: String,
}

struct PackagePart {
    name: String,
    bytes: Vec<u8>,
    directory: bool,
}

struct TextSlot {
    range: Range<usize>,
    text: String,
    text_tag: String,
}

struct ParsedParagraph {
    range: Range<usize>,
    close_start: usize,
    tag: String,
    empty: bool,
    slots: Vec<TextSlot>,
}

impl ParsedParagraph {
    fn text(&self) -> String {
        self.slots.iter().map(|slot| slot.text.as_str()).collect()
    }
}

fn problem() -> String {
    "Не вдалося прочитати звичайний DOCX-шаблон. Файл не змінено.".into()
}

fn safe_text(text: &str) -> bool {
    text.chars().all(|character| {
        matches!(character, '\t' | '\n' | '\r' | '\u{20}'..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..='\u{10ffff}')
    })
}

fn active_field(value: &str) -> bool {
    let command = value
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_ascii_uppercase();
    matches!(
        command.as_str(),
        "DDE" | "DDEAUTO" | "INCLUDETEXT" | "INCLUDEPICTURE" | "LINK" | "MACROBUTTON" | "HYPERLINK"
    )
}

/// Read XML with a real parser; never resolve entities, relationships or field
/// instructions through an external process or network connection.
fn validate_xml(xml: &str, relationships: bool) -> Result<(), String> {
    if !safe_text(xml) {
        return Err(problem());
    }
    let mut reader = Reader::from_str(xml);
    reader.config_mut().check_comments = true;
    let mut depth = 0usize;
    let mut roots = 0usize;
    let mut elements = 0usize;
    let mut instruction = String::new();
    let mut in_instruction = false;
    let mut field_instructions: Vec<String> = Vec::new();
    loop {
        let event = reader.read_event().map_err(|_| problem())?;
        match event {
            Event::DocType(_) | Event::PI(_) => {
                return Err("DOCX містить непідтримувані активні XML-інструкції.".into())
            }
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                elements += 1;
                if elements > 200_000 || depth >= 256 {
                    return Err("XML-структура DOCX надто складна.".into());
                }
                if depth == 0 {
                    roots += 1;
                }
                let local = tag.local_name();
                let mut attributes = HashMap::new();
                for attribute in tag.attributes() {
                    let attribute = attribute.map_err(|_| problem())?;
                    let value = attribute
                        .normalized_value(XmlVersion::Implicit1_0)
                        .map_err(|_| problem())?;
                    if !safe_text(&value) {
                        return Err(problem());
                    }
                    attributes.insert(attribute.key.as_ref().to_string(), value.into_owned());
                }
                if relationships
                    && local.as_ref() == "Relationship"
                    && (attributes
                        .get("TargetMode")
                        .is_some_and(|mode| mode.eq_ignore_ascii_case("external"))
                        || attributes.get("Target").is_some_and(|target| {
                            target.contains(':')
                                || target.contains('\\')
                                || target.starts_with("//")
                        })
                        || attributes.get("Type").is_some_and(|kind| {
                            let kind = kind.to_ascii_lowercase();
                            [
                                "/oleobject",
                                "/package",
                                "/vbaproject",
                                "/control",
                                "/attachedtemplate",
                            ]
                            .iter()
                            .any(|suffix| kind.ends_with(suffix))
                        }))
                {
                    return Err("Шаблон містить зовнішні посилання, макроси або вбудовані активні об’єкти. Приберіть їх у Word перед завантаженням.".into());
                }
                if matches!(local.as_ref(), "altChunk" | "object" | "control") {
                    return Err("Шаблон містить непідтримуваний активний об’єкт Word.".into());
                }
                if local.as_ref() == "writeProtection"
                    || local.as_ref() == "documentProtection"
                        && !attributes.iter().any(|(key, value)| {
                            key.rsplit(':').next() == Some("enforcement")
                                && matches!(value.as_str(), "0" | "false" | "off")
                        })
                {
                    return Err("Шаблон захищений від редагування. Зніміть захист у Word з належним дозволом і завантажте незахищену копію.".into());
                }
                if local.as_ref() == "fldSimple"
                    && attributes.iter().any(|(key, value)| {
                        key.rsplit(':').next() == Some("instr") && active_field(value)
                    })
                {
                    return Err(
                        "Шаблон містить активні поля Word. Приберіть їх перед завантаженням."
                            .into(),
                    );
                }
                if local.as_ref() == "fldChar" {
                    let kind = attributes
                        .iter()
                        .find(|(key, _)| key.rsplit(':').next() == Some("fldCharType"))
                        .map(|(_, value)| value.as_str());
                    match kind {
                        Some("begin") => {
                            if field_instructions.len() >= 64 {
                                return Err(problem());
                            }
                            field_instructions.push(String::new());
                        }
                        Some("separate" | "end") => {
                            if field_instructions
                                .last()
                                .is_some_and(|field| active_field(field))
                            {
                                return Err("Шаблон містить активні поля Word. Приберіть їх перед завантаженням.".into());
                            }
                            if kind == Some("end") && field_instructions.pop().is_none() {
                                return Err(problem());
                            }
                        }
                        _ => {}
                    }
                }
                if local.as_ref() == "instrText" {
                    in_instruction = matches!(event, Event::Start(_));
                    instruction.clear();
                }
                if matches!(event, Event::Start(_)) {
                    depth += 1;
                }
            }
            Event::End(ref tag) => {
                depth = depth.checked_sub(1).ok_or_else(problem)?;
                if tag.local_name().as_ref() == "instrText" {
                    if active_field(&instruction) {
                        return Err(
                            "Шаблон містить активні поля Word. Приберіть їх перед завантаженням."
                                .into(),
                        );
                    }
                    in_instruction = false;
                }
            }
            Event::Text(value) => {
                if depth == 0 && !value.trim().is_empty() {
                    return Err(problem());
                }
                if in_instruction {
                    instruction.push_str(&value.xml10_content());
                    if let Some(field) = field_instructions.last_mut() {
                        field.push_str(&value.xml10_content());
                    }
                }
            }
            Event::GeneralRef(value) => {
                let decoded = quick_xml::escape::unescape(&format!("&{};", value.as_ref()))
                    .map_err(|_| problem())?
                    .into_owned();
                if !safe_text(&decoded) {
                    return Err(problem());
                }
                if in_instruction {
                    instruction.push_str(&decoded);
                    if let Some(field) = field_instructions.last_mut() {
                        field.push_str(&decoded);
                    }
                }
            }
            Event::CData(value) => {
                if depth == 0 {
                    return Err(problem());
                }
                if in_instruction {
                    instruction.push_str(&value.xml10_content());
                    if let Some(field) = field_instructions.last_mut() {
                        field.push_str(&value.xml10_content());
                    }
                }
            }
            Event::Decl(value) => {
                if value.encoding().is_some_and(|encoding| match encoding {
                    Ok(name) => {
                        !name.eq_ignore_ascii_case("utf-8") && !name.eq_ignore_ascii_case("utf8")
                    }
                    Err(_) => true,
                }) {
                    return Err("DOCX використовує непідтримуване кодування XML.".into());
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if depth != 0 || roots != 1 || !field_instructions.is_empty() {
        return Err(problem());
    }
    Ok(())
}

fn read_package(template: &[u8]) -> Result<Vec<PackagePart>, String> {
    if template.is_empty() || template.len() > MAX_TEMPLATE_BYTES {
        return Err("Розмір DOCX-шаблону має бути не більше 4 МБ.".into());
    }
    let mut archive = ZipArchive::new(Cursor::new(template)).map_err(|_| problem())?;
    if archive.len() > 256 {
        return Err("DOCX містить забагато внутрішніх файлів.".into());
    }
    let mut names = HashSet::new();
    let mut total = 0usize;
    let mut parts = Vec::new();
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|_| problem())?;
        let name = entry.name().to_string();
        let lower = name.to_ascii_lowercase();
        if entry.enclosed_name().is_none()
            || name.contains('\\')
            || name.contains(':')
            || name.chars().any(char::is_control)
            || name.len() > 1024
            || !names.insert(lower.clone())
            || entry
                .unix_mode()
                .is_some_and(|mode| mode & 0o170000 == 0o120000)
            || !matches!(
                entry.compression(),
                CompressionMethod::Stored | CompressionMethod::Deflated
            )
            || lower.contains("vbaproject")
            || lower.starts_with("word/activex/")
            || lower.starts_with("word/embeddings/")
            || lower.starts_with("_xmlsignatures/")
            || lower.ends_with(".svg")
            || lower.ends_with(".html")
            || lower.ends_with(".htm")
        {
            return Err("DOCX містить непідтримувані або небезпечні вкладення.".into());
        }
        if entry.size() > MAX_PART_BYTES as u64 {
            return Err("Внутрішня частина DOCX перевищує 8 МБ.".into());
        }
        let directory = entry.is_dir();
        let mut bytes = Vec::new();
        entry
            .by_ref()
            .take(MAX_PART_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| problem())?;
        if bytes.len() > MAX_PART_BYTES {
            return Err("Внутрішня частина DOCX перевищує 8 МБ.".into());
        }
        total = total.checked_add(bytes.len()).ok_or_else(problem)?;
        if total > MAX_PACKAGE_BYTES {
            return Err("Розпакований DOCX перевищує 40 МБ.".into());
        }
        if lower.ends_with(".xml") || lower.ends_with(".rels") {
            let xml = std::str::from_utf8(&bytes).map_err(|_| problem())?;
            validate_xml(xml, lower.ends_with(".rels"))?;
            if lower == "[content_types].xml" && (xml.to_ascii_lowercase().contains("macroenabled") || !xml.contains("application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml")) {
                return Err("Потрібен звичайний DOCX без макросів.".into());
            }
        }
        parts.push(PackagePart {
            name,
            bytes,
            directory,
        });
    }
    if !["[Content_Types].xml", "_rels/.rels", "word/document.xml"]
        .iter()
        .all(|required| parts.iter().any(|part| part.name == *required))
    {
        return Err("Файл не містить повної структури DOCX.".into());
    }
    Ok(parts)
}

pub(crate) fn word_namespace(namespace: &ResolveResult<'_>) -> bool {
    matches!(namespace, ResolveResult::Bound(value) if WORD_NS.contains(&value.as_ref()))
}

fn parse_paragraphs(xml: &str) -> Result<Vec<ParsedParagraph>, String> {
    let mut reader = NsReader::from_str(xml);
    let mut body_depth = None;
    let mut depth = 0usize;
    let mut document_seen = false;
    let mut current: Option<ParsedParagraph> = None;
    let mut pending_text: Option<(usize, String, String)> = None;
    let mut pending_symbol: Option<(usize, String, String)> = None;
    let mut paragraphs = Vec::new();
    loop {
        let start = reader.buffer_position() as usize;
        let (namespace, event) = reader.read_resolved_event().map_err(|_| problem())?;
        let word = word_namespace(&namespace);
        let end = reader.buffer_position() as usize;
        match event {
            Event::Start(tag) => {
                let local = tag.local_name();
                if depth == 0 {
                    document_seen = word && local.as_ref() == "document";
                }
                depth += 1;
                if word && local.as_ref() == "body" {
                    body_depth = Some(depth);
                }
                if body_depth.is_some() && word && local.as_ref() == "p" {
                    if current.is_some() {
                        return Err("Редагування вкладених текстових рамок у цьому DOCX поки не підтримується.".into());
                    }
                    current = Some(ParsedParagraph {
                        range: start..end,
                        close_start: end,
                        tag: tag.name().as_ref().into(),
                        empty: false,
                        slots: Vec::new(),
                    });
                } else if current.is_some() && word && local.as_ref() == "t" {
                    pending_text = Some((start, tag.name().as_ref().into(), String::new()));
                } else if current.is_some() && word && matches!(local.as_ref(), "br" | "tab" | "cr")
                {
                    let name = tag.name();
                    let prefix = name
                        .as_ref()
                        .rsplit_once(':')
                        .map_or(String::new(), |(prefix, _)| format!("{prefix}:"));
                    pending_symbol = Some((
                        start,
                        format!("{prefix}t"),
                        if local.as_ref() == "tab" {
                            "\t".into()
                        } else {
                            "\n".into()
                        },
                    ));
                }
            }
            Event::Empty(tag) => {
                let local = tag.local_name();
                if body_depth.is_some() && word && local.as_ref() == "p" {
                    if current.is_some() {
                        return Err(problem());
                    }
                    paragraphs.push(ParsedParagraph {
                        range: start..end,
                        close_start: end,
                        tag: tag.name().as_ref().into(),
                        empty: true,
                        slots: Vec::new(),
                    });
                } else if let Some(paragraph) = current.as_mut() {
                    if word && matches!(local.as_ref(), "t" | "br" | "tab" | "cr") {
                        let text = match local.as_ref() {
                            "br" | "cr" => "\n",
                            "tab" => "\t",
                            _ => "",
                        };
                        let name = tag.name();
                        let prefix = name
                            .as_ref()
                            .rsplit_once(':')
                            .map_or("", |(prefix, _)| prefix);
                        paragraph.slots.push(TextSlot {
                            range: start..end,
                            text: text.into(),
                            text_tag: if prefix.is_empty() {
                                "t".into()
                            } else {
                                format!("{prefix}:t")
                            },
                        });
                    }
                }
            }
            Event::End(tag) => {
                let local = tag.local_name();
                if word && local.as_ref() == "t" {
                    if let Some((slot_start, text_tag, text)) = pending_text.take() {
                        current.as_mut().ok_or_else(problem)?.slots.push(TextSlot {
                            range: slot_start..end,
                            text,
                            text_tag,
                        });
                    }
                }
                if word && matches!(local.as_ref(), "br" | "tab" | "cr") {
                    if let Some((slot_start, text_tag, text)) = pending_symbol.take() {
                        current.as_mut().ok_or_else(problem)?.slots.push(TextSlot {
                            range: slot_start..end,
                            text,
                            text_tag,
                        });
                    }
                }
                if word && local.as_ref() == "p" {
                    let mut paragraph = current.take().ok_or_else(problem)?;
                    paragraph.range.end = end;
                    paragraph.close_start = start;
                    if paragraph.text().len() > MAX_PARAGRAPH_TEXT {
                        return Err("Один абзац DOCX перевищує 32768 байтів.".into());
                    }
                    paragraphs.push(paragraph);
                }
                if word && local.as_ref() == "body" {
                    body_depth = None;
                }
                depth = depth.checked_sub(1).ok_or_else(problem)?;
            }
            Event::Text(value) => {
                if let Some((_, _, text)) = pending_text.as_mut() {
                    text.push_str(&value.xml10_content());
                }
            }
            Event::CData(value) => {
                if let Some((_, _, text)) = pending_text.as_mut() {
                    text.push_str(&value.xml10_content());
                }
            }
            Event::GeneralRef(value) => {
                if let Some((_, _, text)) = pending_text.as_mut() {
                    text.push_str(
                        &quick_xml::escape::unescape(&format!("&{};", value.as_ref()))
                            .map_err(|_| problem())?,
                    );
                }
            }
            Event::Eof => break,
            _ => {}
        }
        if paragraphs.len() > MAX_PARAGRAPHS {
            return Err("DOCX містить понад 5000 абзаців.".into());
        }
    }
    if !document_seen || current.is_some() || paragraphs.is_empty() {
        return Err(problem());
    }
    Ok(paragraphs)
}

pub fn import_document(path: String) -> Result<ImportedManualDocument, String> {
    let path = PathBuf::from(path);
    if path
        .extension()
        .and_then(|value| value.to_str())
        .is_none_or(|value| !value.eq_ignore_ascii_case("docx"))
    {
        return Err("Оберіть файл Word у форматі DOCX.".into());
    }
    let metadata = fs::symlink_metadata(&path).map_err(|_| "Не вдалося відкрити шаблон Word.")?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() > MAX_TEMPLATE_BYTES as u64
    {
        return Err("Оберіть звичайний DOCX-файл розміром до 4 МБ.".into());
    }
    let mut bytes = Vec::new();
    File::open(&path)
        .map_err(|_| problem())?
        .take(MAX_TEMPLATE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| problem())?;
    imported_bytes(
        bytes,
        path.file_name()
            .and_then(|value| value.to_str())
            .ok_or_else(problem)?
            .into(),
    )
}

/// Share the package checks with read-only imports without exposing attachments.
pub(crate) fn read_document_xml(bytes: &[u8]) -> Result<String, String> {
    let body = read_package(bytes)?
        .into_iter()
        .find(|part| part.name == "word/document.xml")
        .ok_or_else(problem)?;
    String::from_utf8(body.bytes).map_err(|_| problem())
}

fn imported_bytes(bytes: Vec<u8>, file_name: String) -> Result<ImportedManualDocument, String> {
    let paragraphs = parse_paragraphs(&read_document_xml(&bytes)?)?
        .iter()
        .enumerate()
        .map(|(index, paragraph)| ManualParagraph {
            id: format!("p:{index}"),
            text: paragraph.text(),
        })
        .collect();
    Ok(ImportedManualDocument {
        file_name,
        bytes,
        paragraphs,
    })
}

/// Saved and user-imported DOCX templates remain local to their drafts.
pub fn builtin_document(template_id: String) -> Result<ImportedManualDocument, String> {
    if template_id != "form" {
        return Err("Обраний Word-шаблон не існує. Оберіть ручну форму або наявний шаблон.".into());
    }
    imported_bytes(BUILTIN_FORM.to_vec(), "БР_ручна_форма.docx".into())
}

/// Portable imports cannot substitute a different paragraph index/text for a
/// stored template. The caller decodes its bounded canonical base64 once.
pub(crate) fn validate_stored_template(
    template: &[u8],
    paragraphs: &serde_json::Value,
) -> Result<(), String> {
    if paragraphs
        .as_array()
        .is_none_or(|values| values.len() > MAX_PARAGRAPHS)
    {
        return Err(problem());
    }
    let expected: Vec<ManualParagraph> =
        serde_json::from_value(paragraphs.clone()).map_err(|_| problem())?;
    if expected.len() > MAX_PARAGRAPHS {
        return Err(problem());
    }
    let parts = read_package(template)?;
    let body = parts
        .iter()
        .find(|part| part.name == "word/document.xml")
        .ok_or_else(problem)?;
    let actual = parse_paragraphs(std::str::from_utf8(&body.bytes).map_err(|_| problem())?)?;
    if expected.len() != actual.len()
        || expected
            .iter()
            .zip(&actual)
            .enumerate()
            .any(|(index, (expected, actual))| {
                expected.id != format!("p:{index}") || expected.text != actual.text()
            })
    {
        return Err(
            "Список абзаців не відповідає збереженому Word-шаблону. Дані не імпортовано.".into(),
        );
    }
    Ok(())
}

fn escaped_text(text: &str, text_tag: &str) -> String {
    let prefix = text_tag
        .rsplit_once(':')
        .map_or(String::new(), |(prefix, _)| format!("{prefix}:"));
    let content = quick_xml::escape::escape(text)
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace(
            '\n',
            &format!("</{text_tag}><{prefix}br/><{text_tag} xml:space=\"preserve\">"),
        )
        .replace(
            '\t',
            &format!("</{text_tag}><{prefix}tab/><{text_tag} xml:space=\"preserve\">"),
        );
    format!("<{text_tag} xml:space=\"preserve\">{content}</{text_tag}>")
}

fn apply_ranges(xml: &str, mut changes: Vec<(Range<usize>, String)>) -> Result<String, String> {
    changes.sort_by_key(|(range, _)| range.start);
    let mut cursor = 0usize;
    let mut output = String::new();
    for (range, text) in changes {
        if range.start < cursor || range.end > xml.len() {
            return Err(problem());
        }
        output.push_str(&xml[cursor..range.start]);
        output.push_str(&text);
        cursor = range.end;
    }
    output.push_str(&xml[cursor..]);
    if output.len() > MAX_PART_BYTES {
        return Err("Текст документа після редагування перевищує 8 МБ.".into());
    }
    Ok(output)
}

#[derive(Clone, Copy)]
enum DiffStep {
    Equal,
    Delete,
    Insert,
}

fn text_tokens(text: &str) -> Vec<String> {
    let mut result: Vec<String> = Vec::new();
    let mut previous = 2;
    for character in text.chars() {
        let kind = if character.is_alphanumeric() || character == '_' {
            0
        } else if character.is_whitespace() {
            1
        } else {
            2
        };
        if kind != 2 && previous == kind {
            result
                .last_mut()
                .expect("previous token exists")
                .push(character);
        } else {
            result.push(character.to_string());
        }
        previous = kind;
    }
    result
}

/// Bounded Myers diff over exact lexical tokens, not an O(text²) matrix. A
/// long replacement value is one word token; repeated source runs between
/// different placeholders therefore remain byte-identical. A wholesale
/// paragraph rewrite beyond this budget falls back to a single selection.
fn token_diff(original: &[String], replacement: &[String]) -> Option<Vec<DiffStep>> {
    const LIMIT: usize = 256;
    const WORK_LIMIT: usize = 2_000_000;
    let offset = LIMIT as isize + 1;
    let mut vector = vec![-1isize; LIMIT * 2 + 3];
    vector[(offset + 1) as usize] = 0;
    let mut traces = Vec::new();
    let mut work = 0usize;
    let mut distance = None;
    'search: for d in 0..=LIMIT {
        traces.push(vector.clone());
        let delta = d as isize;
        for k in (-delta..=delta).step_by(2) {
            work += 1;
            if work > WORK_LIMIT {
                return None;
            }
            let at = (offset + k) as usize;
            let mut x = if k == -delta || k != delta && vector[at - 1] < vector[at + 1] {
                vector[at + 1]
            } else {
                vector[at - 1] + 1
            };
            let mut y = x - k;
            while x >= 0
                && y >= 0
                && (x as usize) < original.len()
                && (y as usize) < replacement.len()
                && original[x as usize] == replacement[y as usize]
            {
                x += 1;
                y += 1;
                work += 1;
                if work > WORK_LIMIT {
                    return None;
                }
            }
            vector[at] = x;
            if x as usize >= original.len() && y as usize >= replacement.len() {
                distance = Some(d);
                break 'search;
            }
        }
    }
    let distance = distance?;
    let mut x = original.len() as isize;
    let mut y = replacement.len() as isize;
    let mut steps = Vec::new();
    for d in (0..=distance).rev() {
        let delta = d as isize;
        let vector = &traces[d];
        let k = x - y;
        let at = (offset + k) as usize;
        let previous_k = if k == -delta || k != delta && vector[at - 1] < vector[at + 1] {
            k + 1
        } else {
            k - 1
        };
        let previous_x = vector[(offset + previous_k) as usize];
        let previous_y = previous_x - previous_k;
        while x > previous_x && y > previous_y {
            steps.push(DiffStep::Equal);
            x -= 1;
            y -= 1;
        }
        if d == 0 {
            break;
        }
        if x == previous_x {
            steps.push(DiffStep::Insert);
            y -= 1;
        } else {
            steps.push(DiffStep::Delete);
            x -= 1;
        }
    }
    steps.reverse();
    Some(steps)
}

fn localized_text_edits(original: &str, replacement: &str) -> Vec<(Range<usize>, String)> {
    let old_tokens = text_tokens(original);
    let new_tokens = text_tokens(replacement);
    if let Some(steps) = token_diff(&old_tokens, &new_tokens) {
        let mut result = Vec::new();
        let mut old_index = 0usize;
        let mut new_index = 0usize;
        let mut position = 0usize;
        let mut change: Option<(Range<usize>, String)> = None;
        for step in steps {
            match step {
                DiffStep::Equal => {
                    if let Some(value) = change.take() {
                        result.push(value);
                    }
                    position += old_tokens[old_index].chars().count();
                    old_index += 1;
                    new_index += 1;
                }
                DiffStep::Delete => {
                    let edit = change.get_or_insert_with(|| (position..position, String::new()));
                    position += old_tokens[old_index].chars().count();
                    old_index += 1;
                    edit.0.end = position;
                }
                DiffStep::Insert => {
                    let edit = change.get_or_insert_with(|| (position..position, String::new()));
                    edit.1.push_str(&new_tokens[new_index]);
                    new_index += 1;
                }
            }
        }
        if let Some(value) = change {
            result.push(value);
        }
        return result;
    }
    let old: Vec<char> = original.chars().collect();
    let new: Vec<char> = replacement.chars().collect();
    let start = old
        .iter()
        .zip(&new)
        .take_while(|(left, right)| left == right)
        .count();
    let suffix = old[start..]
        .iter()
        .rev()
        .zip(new[start..].iter().rev())
        .take_while(|(left, right)| left == right)
        .count();
    vec![(
        start..old.len() - suffix,
        new[start..new.len() - suffix].iter().collect(),
    )]
}

/// Unchanged text retains its exact runs, including styled runs between
/// separate manual substitutions. Typed characters inherit their first
/// affected run, just like replacing a selection in Word.
fn edited_paragraph(xml: &str, paragraph: &ParsedParagraph, value: &str) -> Result<String, String> {
    let old = paragraph.text();
    if old == value {
        return Ok(xml[paragraph.range.clone()].into());
    }
    let prefix_tag = paragraph
        .tag
        .rsplit_once(':')
        .map_or(String::new(), |(prefix, _)| format!("{prefix}:"));
    if paragraph.slots.is_empty() {
        let run = format!(
            "<{prefix_tag}r>{}</{prefix_tag}r>",
            escaped_text(value, &format!("{prefix_tag}t"))
        );
        let source = &xml[paragraph.range.clone()];
        return if paragraph.empty {
            let opening = source.strip_suffix("/>").ok_or_else(problem)?;
            Ok(format!("{opening}>{run}</{}>", paragraph.tag))
        } else {
            let split = paragraph.close_start - paragraph.range.start;
            Ok(format!("{}{run}{}", &source[..split], &source[split..]))
        };
    }
    let edits = localized_text_edits(&old, value);
    let mut positions = Vec::with_capacity(paragraph.slots.len());
    let mut position = 0usize;
    for slot in &paragraph.slots {
        let end = position + slot.text.chars().count();
        positions.push(position..end);
        position = end;
    }
    let mut slot_changes: Vec<Vec<(Range<usize>, String)>> =
        vec![Vec::new(); paragraph.slots.len()];
    for (range, inserted) in edits {
        let anchor = positions
            .iter()
            .position(|slot| range.start < slot.end)
            .unwrap_or(paragraph.slots.len() - 1);
        for (index, slot) in positions.iter().enumerate() {
            if index != anchor && (range.start >= slot.end || range.end <= slot.start) {
                continue;
            }
            let len = slot.end - slot.start;
            let from = range.start.saturating_sub(slot.start).min(len);
            let to = range.end.saturating_sub(slot.start).min(len).max(from);
            slot_changes[index].push((
                from..to,
                if index == anchor {
                    inserted.clone()
                } else {
                    String::new()
                },
            ));
        }
    }
    let mut changes = Vec::new();
    for (index, slot) in paragraph.slots.iter().enumerate() {
        if slot_changes[index].is_empty() {
            continue;
        }
        let chars: Vec<char> = slot.text.chars().collect();
        let mut cursor = 0usize;
        let mut next = String::new();
        for (range, inserted) in &slot_changes[index] {
            if range.start < cursor {
                return Err(problem());
            }
            next.extend(chars[cursor..range.start].iter());
            next.push_str(inserted);
            cursor = range.end;
        }
        next.extend(chars[cursor..].iter());
        if next != slot.text {
            changes.push((
                slot.range.start - paragraph.range.start..slot.range.end - paragraph.range.start,
                escaped_text(&next, &slot.text_tag),
            ));
        }
    }
    apply_ranges(&xml[paragraph.range.clone()], changes)
}

fn align_builtin_signer_row(source: &str) -> Result<String, String> {
    // Fixed to the bundled form's measured 9,638-twip printable area.
    // Keep another template's paragraph properties and page geometry intact.
    let prefix = "<w:pPr>";
    let start = source.find(prefix).ok_or_else(problem)? + prefix.len();
    let end = source[start..].find("</w:pPr>").ok_or_else(problem)? + start;
    let properties = source[start..end]
        .replace("<w:ind w:right=\"-2\"/>", "")
        .replace("<w:ind w:right=\"-108\" w:firstLine=\"708\"/>", "")
        .replace("<w:jc w:val=\"both\"/>", "");
    let (spacing, font) = properties.split_once("<w:rPr>").ok_or_else(problem)?;
    Ok(format!(
        "{}<w:tabs><w:tab w:val=\"right\" w:pos=\"9600\"/></w:tabs>{spacing}<w:jc w:val=\"left\"/><w:rPr>{font}{}",
        &source[..start], &source[end..],
    ))
}

// A manual line break in a justified paragraph stretches the preceding line
// across the page. Keep manual lines as Word paragraphs on the standard form.
fn render_form_lines(index: usize, text: &str) -> String {
    text.split('\n')
        .map(|line| form_style::paragraph(index, line))
        .collect()
}

fn render_builtin_acknowledgements(
    xml: &str,
    paragraph: &ParsedParagraph,
    text: &str,
) -> Result<String, String> {
    let mut rows = String::new();
    for line in text.split('\n') {
        let rendered = align_builtin_signer_row(&edited_paragraph(xml, paragraph, line)?)?;
        // All generated rows share the template's formatting, not its editing IDs.
        let (_, content) = rendered.split_once('>').ok_or_else(problem)?;
        rows.push_str("<w:p>");
        rows.push_str(content);
    }
    Ok(rows)
}

// Only the exact previously bundled form qualifies. A matching file name,
// paragraph or placeholder in an uploaded template is not enough. Patch the
// two original nodes in memory before applying any explicit user edits.
fn fix_legacy_form_notice(template: &[u8], parts: &mut [PackagePart]) -> Result<bool, String> {
    const LEGACY_SHA256: &str = "8ac7766198543c0d01e461ac873f9cf6d0cf2a679a3946e0e44c1a3a10044bd6";
    if template.len() != 26_700 || format!("{:x}", Sha256::digest(template)) != LEGACY_SHA256 {
        return Ok(false);
    }
    for part in parts {
        if matches!(
            part.name.as_str(),
            "word/document.xml" | "word/header-br-form-default.xml"
        ) {
            part.bytes = std::str::from_utf8(&part.bytes)
                .map_err(|_| problem())?
                .replacen(
                    "ДЛЯ СЛУЖБОВОГО КОРИСТУВАННЯ",
                    "Для службового користування",
                    1,
                )
                .into_bytes();
        }
    }
    Ok(true)
}

// The previous builds used the same 29 paragraph IDs. Only exact previous bundles
// opt into the corrected wording. Never match on the filename or a heading.
pub fn is_outdated_builtin_form(template: &[u8]) -> bool {
    matches!(
        format!("{:x}", Sha256::digest(template)).as_str(),
        "63be61ec626508d8e24ebaaeb0763b6d723da60fe971973d5451c62f59e7fd5c"
            | "464cb4eddcba7f273e73ac56a1668b22fac971ede7d4cec789c2427a8cb2a41b"
            | "8827d9a643fa3d47f4eca1d4bc23e1a8f43563dbf49a20add278454169398016"
            | "b22fd32d65641bc6dc6f9943ca587d3a746dd8bbe3357846910df5a72351d32e"
    )
}

pub fn render_document(
    template: Vec<u8>,
    edits: Vec<ManualParagraphEdit>,
) -> Result<Vec<u8>, String> {
    let template = if is_outdated_builtin_form(&template) {
        BUILTIN_FORM.to_vec()
    } else {
        template
    };
    let mut parts = read_package(&template)?;
    let legacy_form = fix_legacy_form_notice(&template, &mut parts)?;
    // Preserve signature alignment in drafts created by the earlier desktop preview.
    let standard = template == BUILTIN_FORM;
    let built_in = legacy_form
        || standard
        || format!("{:x}", Sha256::digest(&template))
            == "d97f6bbbf51a3289283a9e5c2df74d45d25d5c5a35158133d2b7c1892e01d242";
    let body = parts
        .iter()
        .find(|part| part.name == "word/document.xml")
        .ok_or_else(problem)?;
    let xml = std::str::from_utf8(&body.bytes).map_err(|_| problem())?;
    let paragraphs = parse_paragraphs(xml)?;
    if edits.len() > MAX_PARAGRAPHS {
        return Err("Забагато редагованих абзаців.".into());
    }
    let mut seen = HashSet::new();
    let mut changes = Vec::new();
    let mut total = 0usize;
    for edit in edits {
        let index = edit
            .id
            .strip_prefix("p:")
            .and_then(|value| value.parse::<usize>().ok())
            .filter(|index| edit.id == format!("p:{index}"));
        let Some(paragraph) = index.and_then(|index| paragraphs.get(index)) else {
            return Err("Абзац більше не належить цьому шаблону. Перезавантажте документ.".into());
        };
        total = total.checked_add(edit.text.len()).ok_or_else(problem)?;
        if !seen.insert(edit.id)
            || edit.text.len() > MAX_PARAGRAPH_TEXT
            || total > MAX_EDIT_TEXT
            || !safe_text(&edit.text)
        {
            return Err("Некоректний або завеликий текст абзацу. Документ не змінено.".into());
        }
        let text = edit.text.replace("\r\n", "\n").replace('\r', "\n");
        let original = paragraph.text();
        if original != text {
            let rendered = if standard || (built_in && original.trim() == "{{Розділ 3}}") {
                render_form_lines(index.ok_or_else(problem)?, &text)
            } else if built_in && original.trim() == "{{Ознайомлені}}" {
                render_builtin_acknowledgements(xml, paragraph, &text)?
            } else {
                let rendered = edited_paragraph(xml, paragraph, &text)?;
                if built_in
                    && text.contains('\t')
                    && original.trim().starts_with("{{Звання підписанта}}")
                    && original.trim().ends_with("{{Підписант}}")
                {
                    align_builtin_signer_row(&rendered)?
                } else {
                    rendered
                }
            };
            changes.push((paragraph.range.clone(), rendered));
        }
    }
    if changes.is_empty() && !legacy_form {
        return Ok(template);
    }
    let rendered = apply_ranges(xml, changes)?;
    validate_xml(&rendered, false)?;
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o600);
    for part in parts {
        if part.directory {
            writer
                .add_directory(&part.name, options)
                .map_err(|_| problem())?;
        } else {
            writer
                .start_file(&part.name, options)
                .map_err(|_| problem())?;
            writer
                .write_all(if part.name == "word/document.xml" {
                    rendered.as_bytes()
                } else {
                    &part.bytes
                })
                .map_err(|_| problem())?;
        }
    }
    let result = writer.finish().map_err(|_| problem())?.into_inner();
    if result.len() > MAX_TEMPLATE_BYTES {
        return Err("Готовий DOCX перевищує 4 МБ. Скоротіть доданий текст.".into());
    }
    Ok(result)
}

fn validate_output(path: &Path, template: &[u8]) -> Result<(), String> {
    if path.as_os_str().len() > 4096
        || path.file_name().is_none()
        || path
            .extension()
            .and_then(|value| value.to_str())
            .is_none_or(|value| !value.eq_ignore_ascii_case("docx"))
    {
        return Err("Збережіть документ у форматі DOCX.".into());
    }
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_file() {
                return Err("Оберіть звичайний DOCX-файл, не посилання чи папку.".into());
            }
            if metadata.len() == template.len() as u64 {
                let mut current = Vec::new();
                File::open(path)
                    .map_err(|_| problem())?
                    .take(template.len() as u64 + 1)
                    .read_to_end(&mut current)
                    .map_err(|_| problem())?;
                if current == template {
                    return Err(
                        "Не можна перезаписати вихідний шаблон. Оберіть нову назву файла.".into(),
                    );
                }
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Не вдалося перевірити шлях збереження документа.".into()),
    }
    Ok(())
}

struct StagingFile {
    path: PathBuf,
    file: Option<File>,
}
impl Drop for StagingFile {
    fn drop(&mut self) {
        self.file.take();
        let _ = fs::remove_file(&self.path);
    }
}

pub fn export_document(
    template: Vec<u8>,
    edits: Vec<ManualParagraphEdit>,
    output_path: String,
) -> Result<String, String> {
    let output = PathBuf::from(&output_path);
    validate_output(&output, &template)?;
    let rendered = render_document(template.clone(), edits)?;
    let parent = output
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut random = [0u8; 16];
    getrandom::getrandom(&mut random)
        .map_err(|_| "Не вдалося підготувати збереження документа.")?;
    let temporary = parent.join(format!(
        ".manual-docx-{:x}.tmp",
        u128::from_le_bytes(random)
    ));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options
        .open(&temporary)
        .map_err(|_| "Не вдалося створити документ у вибраній папці.")?;
    let mut staging = StagingFile {
        path: temporary,
        file: Some(file),
    };
    staging
        .file
        .as_mut()
        .ok_or_else(problem)?
        .write_all(&rendered)
        .and_then(|_| staging.file.as_ref().expect("staging exists").sync_all())
        .map_err(|_| "Не вдалося завершити запис документа.")?;
    staging.file.take();
    validate_output(&output, &template)?;
    fs::rename(&staging.path, &output).map_err(|_| {
        "Не вдалося зберегти DOCX. Перевірте, чи документ не відкритий в іншій програмі."
    })?;
    Ok(output_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONTENT_TYPES: &str = "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>";
    const RELATIONSHIPS: &str = "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>";
    const DOCUMENT: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p w:rsidR=\"001\"><w:pPr><w:jc w:val=\"center\"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Номер </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>{{по</w:t></w:r><w:r><w:t>ле}}</w:t></w:r><w:r><w:t> &amp; завершення.</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>Незмінний текст.</w:t><w:tab/><w:t>Кінець.</w:t></w:r></w:p><w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/></w:sectPr></w:body></w:document>";

    fn package(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, bytes) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    fn fixture() -> Vec<u8> {
        package(&[
            ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
            ("_rels/.rels", RELATIONSHIPS.as_bytes()),
            ("word/document.xml", DOCUMENT.as_bytes()),
            (
                "word/styles.xml",
                b"<styles><style>Unchanged</style></styles>",
            ),
            ("word/header1.xml", b"<header>Unchanged header</header>"),
            ("word/media/image.png", b"innocent image bytes"),
        ])
    }

    fn body(bytes: &[u8]) -> String {
        let mut zip = ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut value = String::new();
        zip.by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut value)
            .unwrap();
        value
    }

    fn edit(id: &str, text: &str) -> ManualParagraphEdit {
        ManualParagraphEdit {
            id: id.into(),
            text: text.into(),
        }
    }

    #[test]
    fn imports_generic_docx_and_zero_edit_roundtrip_is_byte_identical() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("generic-template.docx");
        let bytes = fixture();
        fs::write(&source, &bytes).unwrap();
        let imported = import_document(source.to_string_lossy().into()).unwrap();
        assert_eq!(imported.file_name, "generic-template.docx");
        assert_eq!(imported.paragraphs.len(), 3);
        assert_eq!(imported.paragraphs[0].id, "p:0");
        assert_eq!(imported.paragraphs[0].text, "Номер {{поле}} & завершення.");
        assert_eq!(imported.paragraphs[1].text, "");
        assert_eq!(imported.paragraphs[2].text, "Незмінний текст.\tКінець.");
        assert_eq!(render_document(bytes.clone(), Vec::new()).unwrap(), bytes);
        assert_eq!(
            render_document(
                bytes.clone(),
                vec![edit("p:0", &imported.paragraphs[0].text)]
            )
            .unwrap(),
            bytes
        );
        validate_stored_template(&bytes, &serde_json::to_value(&imported.paragraphs).unwrap())
            .unwrap();
    }

    #[test]
    fn public_form_contains_only_the_document_layout_and_running_header() {
        let parts = read_package(BUILTIN_FORM).unwrap();
        let names: Vec<_> = parts.iter().map(|part| part.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "[Content_Types].xml",
                "_rels/.rels",
                "word/_rels/document.xml.rels",
                "word/document.xml",
                "word/styles.xml",
                "word/settings.xml",
                "word/header-br-form-default.xml",
                "word/header-br-form-first.xml",
            ]
        );
        for old_example in ["standard", "extended"] {
            assert!(builtin_document(old_example.into()).is_err());
        }
    }

    #[test]
    fn unknown_builtin_id_never_falls_back_to_a_different_reference() {
        for id in ["", "STANDARD", "../standard", "other"] {
            assert!(builtin_document(id.into()).is_err());
        }
    }

    #[test]
    fn clean_form_has_manual_slots_and_a_separate_running_header() {
        let document = builtin_document("form".into()).unwrap();
        assert_eq!(document.bytes, BUILTIN_FORM);
        assert_eq!(document.paragraphs.len(), 29);
        let text = document
            .paragraphs
            .iter()
            .map(|paragraph| paragraph.text.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        for marker in [
            "{{Кому адресована БР}}",
            "КОРОТКА_НАЗВА_ПІДРОЗДІЛУ",
            "{{Чия БР}}",
            "{{Старший підрозділ}}",
            "{{Повна назва підрозділу}}",
            "{{Номер БР}}",
            "{{Назва КСП}}",
            "{{Населений пункт КСП}}",
            "{{Дата документа}}",
            "{{Час документа}}",
            "{{Посада підписанта}}",
            "{{Звання підписанта}}",
            "{{Підписант}}",
            "{{Ознайомлені}}",
        ] {
            assert!(text.contains(marker), "Missing {marker}");
        }
        for section in 1..=5 {
            assert_eq!(
                text.matches(&format!("{{{{Розділ {section}}}}}")).count(),
                1
            );
        }
        for sample in ["НАЗВАЕКІПАЖУ", "НАЗВАПОЗИЦІЇ", "ТЕСТ", "3.1.", "36U", "37U"]
        {
            assert!(!text.contains(sample), "Sample content {sample}");
        }
        assert_eq!(document.paragraphs[14].text, "{{Розділ 3}}");
        assert_eq!(document.paragraphs[28].text, "{{Ознайомлені}}");
        assert_eq!(document.paragraphs[0].text, "Для службового користування");
        assert!(!document.paragraphs[5].text.contains("2026"));
        assert!(!document.paragraphs[5].text.contains("/дск"));
        assert_eq!(
            render_document(document.bytes.clone(), Vec::new()).unwrap(),
            BUILTIN_FORM
        );
        validate_stored_template(
            BUILTIN_FORM,
            &serde_json::to_value(&document.paragraphs).unwrap(),
        )
        .unwrap();
        let parts = read_package(BUILTIN_FORM).unwrap();
        let part_text = |name: &str| {
            std::str::from_utf8(&parts.iter().find(|part| part.name == name).unwrap().bytes)
                .unwrap()
        };
        assert!(part_text("word/document.xml").contains("w:titlePg"));
        assert!(part_text("word/document.xml").contains("rIdBrFormDefault"));
        assert!(part_text("word/document.xml").contains("rIdBrFormFirst"));
        assert!(
            part_text("word/header-br-form-default.xml").contains("Для службового користування")
        );
        assert!(!part_text("word/header-br-form-first.xml").contains("Для службового користування"));
        let paragraphs = &document.paragraphs;
        for (index, prefix) in [
            (1, "Прим.№1"),
            (5, "БОЙОВЕ РОЗПОРЯДЖЕННЯ {{Чия БР}}"),
            (7, "1. КОРОТКІ ВИСНОВКИ"),
            (10, "2. ОБ’ЄКТИ"),
            (13, "3. БОЙОВЕ ЗАВДАННЯ"),
            (16, "Звертаю увагу на персональну відповідальність"),
            (18, "4. ЗАВДАННЯ СУСІДАМ"),
            (21, "5. ТЕРМІНИ ГОТОВНОСТІ."),
        ] {
            assert!(paragraphs[index].text.starts_with(prefix), "p:{index}");
        }
        assert!(paragraphs[16]
            .text
            .ends_with("Дисциплінарного статуту Збройних Сил України."));
        assert!(!is_outdated_builtin_form(BUILTIN_FORM));
    }

    #[test]
    fn standard_form_sets_layout_explicitly_even_on_blank_lines() {
        let xml = body(BUILTIN_FORM);
        let rows = parse_paragraphs(&xml).unwrap();
        let right = [0];
        let left = [
            1, 2, 4, 6, 9, 12, 15, 17, 18, 20, 21, 23, 24, 25, 26, 27, 28,
        ];
        for (i, p) in rows.iter().enumerate() {
            let row = &xml[p.range.clone()];
            let alignment = if right.contains(&i) {
                "right"
            } else if left.contains(&i) {
                "left"
            } else {
                "both"
            };
            let size = if i < 2 || p.text().is_empty() {
                "24"
            } else {
                "28"
            };
            assert_eq!(row.matches("<w:jc ").count(), 1);
            assert!(
                row.contains(&format!(r#"<w:jc w:val="{alignment}"/>"#)),
                "alignment p:{i}"
            );
            assert_eq!(
                row.matches(&format!(r#"<w:sz w:val="{size}"/>"#)).count(),
                2,
                "size p:{i}"
            );
            assert_eq!(row.matches(r#"<w:b w:val="0"/>"#).count(), 2);
            assert!(!row.contains("<w:b/>"));
            assert!(row.contains(r#"w:ascii="Times New Roman""#));
            assert!(row.contains(r#"w:before="0" w:after="0" w:line="240" w:lineRule="auto""#));
            assert!(row.contains(r#"<w:pStyle w:val="BrFormBody"/>"#));
        }
        assert!(xml[rows[1].range.clone()].contains(r#"w:firstLine="6521""#));
        for i in [8, 11, 14, 16, 19, 22] {
            let row = &xml[rows[i].range.clone()];
            if i != 14 {
                assert!(row.contains(r#"w:firstLine="708""#));
            }
            assert_eq!(row.contains(r#"w:right="-108""#), !matches!(i, 14 | 16));
        }
    }

    #[test]
    fn standard_multiline_edits_keep_indents_and_never_stretch_short_lines() {
        let xml = body(
            &render_document(
                BUILTIN_FORM.to_vec(),
                vec![
                    edit("p:8", "Рядок А\r\nРядок Б"),
                    edit("p:25", "секретар\tОлена ЗРАЗОК"),
                    edit("p:28", "Діловод\nсекретар\tМарія ТЕСТ"),
                ],
            )
            .unwrap(),
        );
        assert!(!xml.contains("<w:br/>"));
        let rows = parse_paragraphs(&xml).unwrap();
        for p in &rows[8..10] {
            assert!(xml[p.range.clone()].contains(r#"w:right="-108" w:firstLine="708""#));
        }
        assert_eq!(xml.matches(r#"w:val="BrFormSignature""#).count(), 2);
        for i in [26, 30] {
            let row = &xml[rows[i].range.clone()];
            assert_eq!(row.matches("<w:jc ").count(), 1);
            assert!(row.contains(r#"<w:jc w:val="left"/>"#));
            assert!(row.contains(r#"w:val="right" w:pos="9600""#));
        }
    }

    #[test]
    fn standard_notice_follows_the_last_block_and_can_be_edited() {
        let export = |edits| body(&render_document(BUILTIN_FORM.to_vec(), edits).unwrap());
        let xml = export(vec![edit("p:14", "3.1. Опис\n3.1.1. Звірити копії.")]);
        let pos = |s: &str| xml.find(s).unwrap();
        assert!(pos("3.1.1. Звірити") < pos("Звертаю увагу"));
        assert!(pos("Звертаю увагу") < pos("4. ЗАВДАННЯ"));
        assert_eq!(xml.matches("Звертаю увагу").count(), 1);
        let edited = export(vec![edit("p:16", "Редакція автора")]);
        assert!(edited.contains("Редакція автора"));
        assert!(!edited.contains("Звертаю увагу"));
    }

    #[test]
    fn section_lead_is_a_single_unnumbered_paragraph_kept_with_the_first_block() {
        let rendered = render_document(
            BUILTIN_FORM.to_vec(),
            vec![edit("p:14", "Вступ\nНАКАЗУЮ:\n3.1. Перший\n3.2. Другий")],
        )
        .unwrap();
        let xml = body(&rendered);
        let rows = parse_paragraphs(&xml).unwrap();
        assert_eq!(xml.matches("НАКАЗУЮ:").count(), 1);
        assert_eq!(rows[15].text(), "НАКАЗУЮ:");
        assert_eq!(rows[16].text(), "3.1. Перший");
        assert_eq!(rows[17].text(), "3.2. Другий");
        let lead = &xml[rows[15].range.clone()];
        assert!(lead.contains("<w:keepNext/>"));
        assert!(!lead.contains("<w:numPr>"));
    }

    #[test]
    fn numbered_section_uses_individual_indented_paragraphs() {
        let rendered = render_document(
            BUILTIN_FORM.to_vec(),
            vec![edit(
                "p:14",
                "Вступ\n3.1. Перевірка\n3.1.1. Опис & копія\nДодаток",
            )],
        )
        .unwrap();
        let xml = body(&rendered);
        let rows = parse_paragraphs(&xml).unwrap();
        for (i, row) in rows[14..18].iter().enumerate() {
            let source = &xml[row.range.clone()];
            assert!(source.contains("w:firstLine=") && source.contains("w:lineRule=\"auto\""));
            assert_eq!(source.contains("<w:b/>"), i == 1);
            assert_eq!(source.contains("<w:keepNext/>"), i == 1);
        }
        assert_eq!(rows[16].text(), "3.1.1. Опис & копія");
    }

    #[test]
    fn form_notice_survives_preview_and_export_without_changing_manual_text() {
        const NOTICE: &str = "Для службового користування";
        const MANUAL: &str = "ДЛЯ СЛУЖБОВОГО КОРИСТУВАННЯ";
        let rendered = render_document(BUILTIN_FORM.to_vec(), vec![edit("p:14", MANUAL)]).unwrap();
        let imported = imported_bytes(rendered.clone(), "preview.docx".into()).unwrap();
        assert_eq!(imported.paragraphs[0].text, NOTICE);
        assert_eq!(imported.paragraphs[14].text, MANUAL);
        let parts = read_package(&rendered).unwrap();
        let header = parts
            .iter()
            .find(|part| part.name == "word/header-br-form-default.xml")
            .unwrap();
        assert!(std::str::from_utf8(&header.bytes).unwrap().contains(NOTICE));

        let directory = tempfile::tempdir().unwrap();
        let output = directory.path().join("notice.docx");
        export_document(
            BUILTIN_FORM.to_vec(),
            vec![edit("p:14", MANUAL)],
            output.to_string_lossy().into(),
        )
        .unwrap();
        let exported = fs::read(output).unwrap();
        assert_eq!(body(&exported), body(&rendered));

        // A custom first paragraph must also win over the default wording.
        let overridden = render_document(BUILTIN_FORM.to_vec(), vec![edit("p:0", MANUAL)]).unwrap();
        let custom = imported_bytes(overridden.clone(), "custom.docx".into()).unwrap();
        assert_eq!(custom.paragraphs[0].text, MANUAL);
        assert_eq!(
            render_document(overridden.clone(), vec![]).unwrap(),
            overridden
        );
    }

    #[test]
    fn builtin_form_aligns_signers_to_a_right_tab_and_keeps_position_on_its_own_line() {
        let original = body(BUILTIN_FORM);
        let form = builtin_document("form".into()).unwrap();
        let name_row = form
            .paragraphs
            .iter()
            .find(|paragraph| {
                paragraph.text.starts_with("{{Звання підписанта}}")
                    && paragraph.text.ends_with("{{Підписант}}")
            })
            .unwrap();
        let signed = render_document(form.bytes, vec![
            edit(&name_row.id, "старший секретар\tІрина ПРИКЛАД"),
            edit("p:28", "Керівник відділу\nсекретар\tАнна ЗРАЗОК\n\nЗаступник керівника\n\tОлег ПРИКЛАД"),
        ]).unwrap();
        let xml = body(&signed);
        let tab_stop = "<w:tabs><w:tab w:val=\"right\" w:pos=\"9600\"/></w:tabs>";
        let paragraphs = parse_paragraphs(&xml).unwrap();
        let rows = &paragraphs[28..];
        for row in [&paragraphs[25], &rows[1], &rows[4]] {
            assert!(xml[row.range.clone()].contains(tab_stop));
        }
        // The legacy import text reader counts property tabs as well as run tabs.
        // Check the rendered text separately from the paragraph properties.
        let text_only = xml.replace(tab_stop, "");
        let paragraphs = parse_paragraphs(&text_only).unwrap();
        assert_eq!(
            paragraphs[28..]
                .iter()
                .map(ParsedParagraph::text)
                .collect::<Vec<_>>(),
            [
                "Керівник відділу",
                "секретар\tАнна ЗРАЗОК",
                "",
                "Заступник керівника",
                "\tОлег ПРИКЛАД"
            ]
        );
        assert_eq!(
            parse_paragraphs(&original).unwrap()[14].text(),
            paragraphs[14].text()
        );
    }

    #[test]
    fn edits_split_runs_unicode_and_preserves_other_parts_and_paragraph_properties() {
        let bytes = fixture();
        let rendered = render_document(
            bytes.clone(),
            vec![
                edit("p:0", "Номер №42 & <перевірка>\nДругий рядок\tТекст"),
                edit("p:1", "Доданий абзац 👁"),
            ],
        )
        .unwrap();
        let xml = body(&rendered);
        let parsed = parse_paragraphs(&xml).unwrap();
        assert_eq!(
            parsed[0].text(),
            "Номер №42 & <перевірка>\nДругий рядок\tТекст"
        );
        assert_eq!(parsed[1].text(), "Доданий абзац 👁");
        assert_eq!(parsed[2].text(), "Незмінний текст.\tКінець.");
        assert!(xml.contains("<w:pPr><w:jc w:val=\"center\"/></w:pPr>"));
        assert!(xml.contains("<w:rPr><w:b/></w:rPr>"));
        assert!(xml.contains("<w:rPr><w:i/></w:rPr>"));
        assert!(xml.contains("<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/></w:sectPr>"));
        for part in read_package(&bytes).unwrap() {
            if part.name != "word/document.xml" {
                let other = read_package(&rendered)
                    .unwrap()
                    .into_iter()
                    .find(|candidate| candidate.name == part.name)
                    .unwrap();
                assert_eq!(other.bytes, part.bytes);
            }
        }
    }

    #[test]
    fn document_namespace_aliases_and_numeric_entities_are_supported() {
        let xml = DOCUMENT
            .replace("w:", "doc:")
            .replace("xmlns:w=", "xmlns:doc=")
            .replace("Номер ", "&#x41;&#66; ");
        validate_xml(&xml, false).unwrap();
        let paragraphs = parse_paragraphs(&xml).unwrap();
        assert_eq!(paragraphs[0].text(), "AB {{поле}} & завершення.");
        let changed = edited_paragraph(&xml, &paragraphs[0], "AB Змінено & перевірено").unwrap();
        assert!(changed.contains("<doc:t"));
        let result = xml.replacen(&xml[paragraphs[0].range.clone()], &changed, 1);
        assert_eq!(
            parse_paragraphs(&result).unwrap()[0].text(),
            "AB Змінено & перевірено"
        );
    }

    #[test]
    fn separate_long_substitutions_preserve_the_styled_middle_run_exactly() {
        let middle = "<w:r><w:rPr><w:b/><w:i/><w:color w:val=\"123456\"/></w:rPr><w:t> Незмінна виділена фраза </w:t></w:r>";
        let xml = format!("<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p><w:r><w:t>{{{{перше}}}}</w:t></w:r>{middle}<w:r><w:t>{{{{друге}}}}</w:t></w:r></w:p></w:body></w:document>");
        let paragraphs = parse_paragraphs(&xml).unwrap();
        let value = format!(
            "{} Незмінна виділена фраза {}",
            "Новезначення".repeat(100),
            "Другезначення".repeat(100)
        );
        let edited = edited_paragraph(&xml, &paragraphs[0], &value).unwrap();
        assert!(edited.contains(middle));
        let rendered = xml.replacen(&xml[paragraphs[0].range.clone()], &edited, 1);
        assert_eq!(parse_paragraphs(&rendered).unwrap()[0].text(), value);
    }

    #[test]
    fn bounded_diff_reconstructs_insert_delete_repeated_tokens_and_whole_rewrites() {
        for (old, new) in [
            ("", "Новий"),
            ("Старий", ""),
            ("a a a b a", "a c a b a d"),
            ("Номер & x", "Номер <y> & x"),
            ("A\tB\nC", "A\nB\tC"),
        ] {
            let edits = localized_text_edits(old, new);
            let chars: Vec<char> = old.chars().collect();
            let mut cursor = 0usize;
            let mut built = String::new();
            for (range, value) in edits {
                built.extend(chars[cursor..range.start].iter());
                built.push_str(&value);
                cursor = range.end;
            }
            built.extend(chars[cursor..].iter());
            assert_eq!(built, new);
        }
        let old = (0..400)
            .map(|index| format!("old{index}"))
            .collect::<Vec<_>>()
            .join(" ");
        let new = (0..400)
            .map(|index| format!("new{index}"))
            .collect::<Vec<_>>()
            .join(" ");
        assert!(token_diff(&text_tokens(&old), &text_tokens(&new)).is_none());
    }

    #[test]
    fn invalid_ids_duplicate_edits_controls_and_inconsistent_stored_paragraphs_are_rejected() {
        for edits in [
            vec![edit("p:01", "x")],
            vec![edit("p:5", "x")],
            vec![edit("p:0", "x"), edit("p:0", "y")],
            vec![edit("p:0", "bad\0text")],
            vec![edit("p:0", &"x".repeat(MAX_PARAGRAPH_TEXT + 1))],
        ] {
            assert!(render_document(fixture(), edits).is_err());
        }
        assert!(validate_stored_template(
            &fixture(),
            &serde_json::json!([{ "id":"p:0", "text":"forged" }])
        )
        .is_err());
    }

    #[test]
    fn rejects_macros_external_objects_entities_traversal_and_duplicate_parts() {
        let external = RELATIONSHIPS.replace(
            "Target=\"word/document.xml\"",
            "Target=\"https://example.invalid/x\" TargetMode=\"External\"",
        );
        let implicit_external = RELATIONSHIPS.replace(
            "Target=\"word/document.xml\"",
            "Target=\"https://example.invalid/x\"",
        );
        assert!(validate_xml(&implicit_external, true).is_err());
        for entries in [
            vec![
                ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
                ("_rels/.rels", external.as_bytes()),
                ("word/document.xml", DOCUMENT.as_bytes()),
            ],
            vec![
                ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
                ("_rels/.rels", RELATIONSHIPS.as_bytes()),
                ("word/document.xml", DOCUMENT.as_bytes()),
                ("word/vbaProject.bin", b"x"),
            ],
            vec![
                ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
                ("_rels/.rels", RELATIONSHIPS.as_bytes()),
                ("word/document.xml", DOCUMENT.as_bytes()),
                ("../escape.xml", b"x"),
            ],
            vec![
                ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
                ("_rels/.rels", RELATIONSHIPS.as_bytes()),
                ("word/document.xml", DOCUMENT.as_bytes()),
                ("WORD/DOCUMENT.XML", DOCUMENT.as_bytes()),
            ],
        ] {
            assert!(read_package(&package(&entries)).is_err());
        }
        for xml in [
            "<!DOCTYPE a [<!ENTITY x SYSTEM 'file:///secret'>]><a>&x;</a>",
            "<a><b></a>",
            "<a>&undeclared;</a>",
            "<a/><b/>",
            "<a><instrText>DDEAUTO file</instrText></a>",
            "<a><altChunk/></a>",
            "<settings><documentProtection enforcement=\"1\"/></settings>",
            "<settings><writeProtection/></settings>",
            "<a><fldChar fldCharType=\"begin\"/><instrText>INCLU</instrText><instrText>DETEXT file</instrText><fldChar fldCharType=\"end\"/></a>",
        ] {
            assert!(validate_xml(xml, false).is_err());
        }
    }

    #[test]
    fn ordinary_page_fields_and_paired_break_or_tab_nodes_are_retained() {
        validate_xml(
            "<settings><documentProtection enforcement=\"0\"/></settings>",
            false,
        )
        .unwrap();
        validate_xml("<a><fldChar fldCharType=\"begin\"/><instrText>PA</instrText><instrText>GE</instrText><fldChar fldCharType=\"end\"/></a>", false).unwrap();
        let xml = DOCUMENT.replace("<w:tab/>", "<w:tab></w:tab><w:br></w:br>");
        assert_eq!(
            parse_paragraphs(&xml).unwrap()[2].text(),
            "Незмінний текст.\t\nКінець."
        );
    }

    #[test]
    fn atomic_export_preserves_source_and_failed_output_never_overwrites_it() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("source.docx");
        let output = directory.path().join("filled.docx");
        let bytes = fixture();
        fs::write(&source, &bytes).unwrap();
        assert!(export_document(
            bytes.clone(),
            vec![edit("p:0", "Новий текст")],
            source.to_string_lossy().into()
        )
        .is_err());
        export_document(
            bytes.clone(),
            vec![edit("p:0", "Новий текст")],
            output.to_string_lossy().into(),
        )
        .unwrap();
        assert_eq!(fs::read(&source).unwrap(), bytes);
        assert_eq!(
            parse_paragraphs(&body(&fs::read(&output).unwrap())).unwrap()[0].text(),
            "Новий текст"
        );
        assert!(!fs::read_dir(directory.path()).unwrap().any(|entry| entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".manual-docx-")));
        let before = fs::read(&output).unwrap();
        assert!(export_document(
            bytes,
            vec![edit("p:999", "Bad")],
            output.to_string_lossy().into()
        )
        .is_err());
        assert_eq!(fs::read(output).unwrap(), before);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symbolic_link_source_and_export_target() {
        use std::os::unix::fs::symlink;
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("source.docx");
        let link = directory.path().join("link.docx");
        fs::write(&source, fixture()).unwrap();
        symlink(&source, &link).unwrap();
        assert!(import_document(link.to_string_lossy().into()).is_err());
        assert!(export_document(fixture(), Vec::new(), link.to_string_lossy().into()).is_err());
        assert_eq!(fs::read(source).unwrap(), fixture());
    }
}
