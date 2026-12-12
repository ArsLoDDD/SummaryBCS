//! One daily Word table and a chronological book using the same rows.
//! Only table geometry and generic labels are kept from the example.
use crate::{crew_register::validate_date, journal_archive};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, HashSet},
    fmt::Write as _,
    io::{Cursor, Read, Write},
    path::Path,
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const LAYOUT: &str = include_str!("../resources/journal-layout.xml");
const HEADINGS: &str = include_str!("../../src/journalHeadings.json");
const DAY_START: &str = "<!--day-->";
const DAY_END: &str = "<!--end-->";
const MAX_XML: usize = 16 * 1024 * 1024;
const BOOK_LIMIT: usize = 128 * 1024 * 1024;
const INVALID: &str = "Не вдалося прочитати денний файл ЖБД. Файли залишено без змін.";
const TOO_LARGE: &str = "Завеликий документ ЖБД. Зменште обсяг тексту.";
const RUN: &str = r#"<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Times New Roman" w:cs="Times New Roman"/>"#;
const SIZE: &str = r#"<w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="uk-UA"/>"#;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct JournalSheet {
    pub(crate) date: String,
    time: String,
    title: String,
    note: String,
    position: String,
    rank: String,
    signer: String,
    fields: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct Heading {
    id: String,
    title: String,
}

fn validate(sheet: &JournalSheet, headings: &[Heading]) -> Result<(), String> {
    validate_date(&sheet.date)?;
    let time = sheet.time.as_bytes();
    if !matches!(
        time,
        [b'0'..=b'1', b'0'..=b'9', b':', b'0'..=b'5', b'0'..=b'9']
            | [b'2', b'0'..=b'3', b':', b'0'..=b'5', b'0'..=b'9']
    ) {
        return Err("Укажіть час ЖБД у форматі ГГ:ХХ.".into());
    }
    if sheet.title.trim().is_empty()
        || sheet.fields.len() != headings.len()
        || headings.iter().any(|h| !sheet.fields.contains_key(&h.id))
        || sheet.fields.values().all(|text| text.trim().is_empty())
    {
        return Err("Укажіть назву та заповніть хоча б один розділ ЖБД.".into());
    }
    let mut lines = 0;
    for text in sheet.fields.values().chain([
        &sheet.title,
        &sheet.note,
        &sheet.position,
        &sheet.rank,
        &sheet.signer,
    ]) {
        if text.encode_utf16().count() > 256 * 1024 {
            return Err(TOO_LARGE.into());
        }
        if text.chars().any(|c| {
            (c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
                || matches!(c, '\u{fffe}' | '\u{ffff}')
        }) {
            return Err("Текст ЖБД містить недопустимі символи.".into());
        }
        lines += text.matches(['\r', '\n', '\t']).count();
        if lines > 24000 {
            return Err(TOO_LARGE.into());
        }
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct Paragraph {
    align: &'static str,
    left: u16,
    first: u16,
    bold: bool,
    keep_next: bool,
    signature: bool,
}

const P: Paragraph = Paragraph {
    align: "both",
    left: 0,
    first: 0,
    bold: false,
    keep_next: false,
    signature: false,
};

fn paragraphs(out: &mut String, text: &str, style: Paragraph) {
    let Paragraph {
        align,
        left,
        first,
        bold,
        keep_next,
        signature,
    } = style;
    let weight = if bold { "<w:b/><w:bCs/>" } else { "" };
    for line in text.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
        out.push_str("<w:p><w:pPr>");
        if keep_next {
            out.push_str("<w:keepNext/>");
        }
        if signature {
            out.push_str(r#"<w:tabs><w:tab w:val="right" w:pos="12240"/></w:tabs>"#);
        }
        let _ = write!(
            out,
            r#"<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="{left}" w:firstLine="{first}"/><w:jc w:val="{align}"/><w:rPr>{RUN}{weight}{SIZE}</w:rPr></w:pPr><w:r><w:rPr>{RUN}{weight}{SIZE}</w:rPr>"#
        );
        for (index, part) in line.split('\t').enumerate() {
            if index != 0 {
                out.push_str("<w:tab/>");
            }
            out.push_str(r#"<w:t xml:space="preserve">"#);
            out.push_str(&quick_xml::escape::escape(part));
            out.push_str("</w:t>");
        }
        out.push_str("</w:r></w:p>");
    }
}

// Left indents of the heading and its body, in twips.
fn indents(id: &str) -> (u16, u16) {
    match id {
        "1" | "2" => (490, 746),
        "3" => (463, 740),
        "4" => (490, 740),
        "5" => (490, 742),
        "6" => (461, 742),
        "6.1" | "6.2" => (850, 1309),
        "7" => (463, 463),
        "8" => (463, 884),
        "9" => (490, 850),
        "10" => (490, 746),
        "10.1" | "10.2" | "10.3" => (746, 1030),
        _ => (459, 850),
    }
}

fn daily_xml(sheet: &JournalSheet) -> Result<String, String> {
    let headings: Vec<Heading> =
        serde_json::from_str(HEADINGS).map_err(|_| "Пошкоджено перелік розділів ЖБД.")?;
    validate(sheet, &headings)?;
    let centered = Paragraph {
        align: "center",
        ..P
    };
    let mut title = String::new();
    paragraphs(
        &mut title,
        &sheet.title,
        Paragraph {
            keep_next: true,
            ..centered
        },
    );
    paragraphs(
        &mut title,
        "",
        Paragraph {
            keep_next: true,
            ..P
        },
    );
    let mut stamp = String::new();
    let d = &sheet.date;
    paragraphs(
        &mut stamp,
        &format!(
            "{}.{}.{} року\n{} год. {} хв.\n",
            &d[8..],
            &d[5..7],
            &d[..4],
            &sheet.time[..2],
            &sheet.time[3..]
        ),
        Paragraph { align: "left", ..P },
    );
    let mut body = String::new();
    let mut closing = String::new();
    for h in headings {
        let output = if h.id == "11" {
            &mut closing
        } else {
            &mut body
        };
        let (head, left) = indents(&h.id);
        let text = &sheet.fields[&h.id];
        paragraphs(
            output,
            &h.title,
            Paragraph {
                left: head,
                bold: true,
                keep_next: true,
                ..P
            },
        );
        if !text.is_empty() || !matches!(h.id.as_str(), "6" | "10") {
            let align = if matches!(h.id.as_str(), "10.1" | "10.2" | "10.3") {
                "left"
            } else {
                "both"
            };
            paragraphs(
                output,
                text,
                Paragraph {
                    left,
                    align,
                    keep_next: h.id == "11" && text.len() < 600,
                    ..P
                },
            );
        }
        if body.len() > MAX_XML {
            return Err(TOO_LARGE.into());
        }
    }
    paragraphs(
        &mut closing,
        "\n",
        Paragraph {
            keep_next: true,
            ..P
        },
    );
    paragraphs(
        &mut closing,
        &sheet.position,
        Paragraph {
            first: 463,
            keep_next: true,
            ..P
        },
    );
    paragraphs(
        &mut closing,
        &format!("{}\t{}", sheet.rank, sheet.signer),
        Paragraph {
            first: 463,
            align: "left",
            signature: true,
            ..P
        },
    );
    let mut note = String::new();
    paragraphs(&mut note, &sheet.note, centered);
    // Substitution is safe even for literal template markers: user text is escaped.
    let xml = LAYOUT
        .replace("<!--title-->", &title)
        .replace("<!--date-->", &stamp)
        .replace("<!--note-->", &note)
        .replace("<!--closing-->", &closing)
        .replace("<!--content-->", &body);
    if xml.len() > MAX_XML {
        return Err(TOO_LARGE.into());
    }
    Ok(xml)
}

const CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#;
const RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;

fn package(xml: &str) -> Result<Vec<u8>, String> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let err = "Не вдалося сформувати Word-документ ЖБД.";
    for (name, text) in [
        ("[Content_Types].xml", CONTENT_TYPES),
        ("_rels/.rels", RELS),
        ("word/document.xml", xml),
    ] {
        writer.start_file(name, opts).map_err(|_| err)?;
        writer.write_all(text.as_bytes()).map_err(|_| err)?;
    }
    Ok(writer.finish().map_err(|_| err)?.into_inner())
}

fn read_xml(bytes: &[u8], limit: usize) -> Result<String, String> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|_| INVALID)?;
    let entry = zip.by_name("word/document.xml").map_err(|_| INVALID)?;
    if entry.size() > limit as u64 {
        return Err(TOO_LARGE.into());
    }
    let mut xml = String::new();
    entry
        .take(limit as u64 + 1)
        .read_to_string(&mut xml)
        .map_err(|_| INVALID)?;
    if xml.len() > limit {
        return Err(TOO_LARGE.into());
    }
    Ok(xml)
}

// A copied folder may contain an index and DOCX files from elsewhere.
// Accept only the exact tags (including attributes) our renderer produces.
fn layout_tags(xml: &str) -> Result<HashSet<String>, String> {
    use quick_xml::events::Event;
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut depth = 0usize;
    let mut roots = 0;
    let mut tags = HashSet::<String>::new();
    loop {
        let event = reader.read_event().map_err(|_| INVALID)?;
        if matches!(event, Event::Start(_)) {
            if depth == 0 {
                roots += 1;
            }
            depth += 1;
            if depth > 32 || roots > 1 {
                return Err(INVALID.into());
            }
        }
        match event {
            Event::Start(tag) | Event::Empty(tag) if depth > 0 => {
                if !tags.contains(tag.as_ref()) {
                    tags.insert(tag.as_ref().to_owned());
                }
                if tags.len() > 256 {
                    return Err(INVALID.into());
                }
            }
            Event::End(_) => depth = depth.checked_sub(1).ok_or(INVALID)?,
            Event::Eof if depth == 0 && roots == 1 => return Ok(tags),
            Event::Decl(d)
                if roots == 0
                    && d.as_ref() == "xml version='1.0' encoding='UTF-8' standalone='yes'" => {}
            Event::Text(t) if depth > 0 || t.as_ref().trim().is_empty() => {}
            Event::GeneralRef(r) if matches!(r.as_ref(), "amp" | "lt" | "gt" | "quot" | "apos") => {
            }
            Event::Comment(c) if matches!(c.as_ref(), "day" | "end") => {}
            _ => return Err(INVALID.into()),
        }
    }
}

fn make_book(days: &[Vec<u8>], reference: &str) -> Result<Vec<u8>, String> {
    // Only use hash-checked daily documents supplied by the archive. Neither
    // a filtered UI list nor the previous book is a source of rows.
    let mut xml = String::new();
    let mut tail = String::new();
    let allowed = layout_tags(reference)?;
    let mut remaining = BOOK_LIMIT;
    for day in days {
        let source = read_xml(day, MAX_XML.min(remaining))?;
        remaining -= source.len();
        if !layout_tags(&source)?.is_subset(&allowed) {
            return Err(INVALID.into());
        }
        let (header, rest) = source.split_once(DAY_START).ok_or(INVALID)?;
        let (row, end) = rest.split_once(DAY_END).ok_or(INVALID)?;
        if !row.trim().starts_with("<w:tr>")
            || !row.trim().ends_with("</w:tr>")
            || row.matches("<w:tr>").count() != 2
            || !header.trim_end().ends_with("</w:tr>")
            || !end.trim_start().starts_with("</w:tbl>")
            || source.matches(DAY_START).count() != 1
            || source.matches(DAY_END).count() != 1
        {
            return Err(INVALID.into());
        }
        if xml.is_empty() {
            xml.push_str(header);
            tail.push_str(end);
        }
        if xml.len() + row.len() + tail.len() > BOOK_LIMIT {
            return Err(TOO_LARGE.into());
        }
        xml.push_str(row);
    }
    if xml.is_empty() {
        return Err(INVALID.into());
    }
    xml.push_str(&tail);
    package(&xml)
}

pub(crate) fn render(sheet: &JournalSheet) -> Result<Vec<u8>, String> {
    package(&daily_xml(sheet)?)
}

pub(crate) fn export_monthly(root: &Path, sheet: &JournalSheet) -> Result<(), String> {
    let reference = daily_xml(sheet)?;
    journal_archive::publish(root, &sheet.date, &package(&reference)?, |days| {
        make_book(days, &reference)
    })
}

#[cfg(test)]
#[path = "journal_tests.rs"]
mod tests;
