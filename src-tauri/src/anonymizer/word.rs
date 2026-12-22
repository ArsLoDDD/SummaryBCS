//! DOCX preview and export share the same story traversal. Only reviewed text
//! runs are patched. Layout markup is preserved in a fresh, filtered package.
#[path = "word/archive.rs"]
mod archive;
#[path = "word/revisions.rs"]
mod revisions;
#[path = "word/story.rs"]
mod story;

use super::{media, patch_runs, Content, Edits};
use crate::manual_document;
#[cfg(test)]
use crate::pbd_summary_import;
use quick_xml::{
    events::{BytesStart, Event},
    reader::NsReader,
    XmlVersion,
};
#[cfg(test)]
use std::fmt::Write as _;
use std::{
    collections::{HashMap, HashSet},
    io::{Cursor, Read, Write},
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const INVALID: &str = "Не вдалося прочитати текст Word. Перезбережіть документ у DOCX.";
const LIMIT: &str =
    "Документ Word завеликий або має надто складну структуру. Розділіть його на частини.";
const FAILED: &str = "Не вдалося створити нову копію DOCX.";
const MAX_XML: usize = 8 * 1024 * 1024;
const MAX_ROWS: usize = 20_000;

fn attribute(tag: &BytesStart<'_>, name: &str) -> Option<String> {
    tag.attributes()
        .flatten()
        .find(|a| a.key.local_name().as_ref() == name)
        .and_then(|a| {
            a.normalized_value(XmlVersion::Implicit1_0)
                .ok()
                .map(|v| v.into_owned())
        })
}

fn enabled(tag: &BytesStart<'_>) -> bool {
    !matches!(
        attribute(tag, "val").as_deref(),
        Some("0" | "false" | "off")
    )
}

// The main package reader validates sizes and parses every XML part first.
// Follow style inheritance to avoid exposing text hidden by a parent style.
fn hidden_styles(xml: &str) -> Result<HashSet<String>, String> {
    let mut hidden = HashSet::new();
    let mut children: HashMap<String, Vec<String>> = HashMap::new();
    let mut reader = NsReader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut style = None;
    loop {
        let (ns, event) = reader.read_resolved_event().map_err(|_| INVALID)?;
        let word = manual_document::word_namespace(&ns);
        match event {
            Event::Start(tag) if word => match tag.local_name().as_ref() {
                "style" => {
                    style = attribute(&tag, "styleId");
                    if style.as_ref().is_some_and(|id| id.len() > 512) {
                        return Err(LIMIT.into());
                    }
                }
                "basedOn" => {
                    if let (Some(id), Some(base)) = (&style, attribute(&tag, "val")) {
                        children.entry(base).or_default().push(id.clone());
                    }
                }
                "vanish" | "webHidden" | "specVanish" if enabled(&tag) => {
                    if let Some(id) = &style {
                        hidden.insert(id.clone());
                    } else {
                        return Err("У Word увімкнено прихований текст за замовчуванням. Перевірте стилі перед обробкою.".into());
                    }
                }
                _ => {}
            },
            Event::End(tag) if word && tag.local_name().as_ref() == "style" => style = None,
            Event::Eof => break,
            _ => {}
        }
    }
    let mut queue: Vec<_> = hidden.iter().cloned().collect();
    while let Some(base) = queue.pop() {
        if let Some(ids) = children.remove(&base) {
            for id in ids {
                if hidden.insert(id.clone()) {
                    queue.push(id);
                }
            }
        }
    }
    Ok(hidden)
}

// textutil writes default US Letter settings even for an explicitly
// specified A4 section. Restore only values validated in the binary DOC.
// Never apply these corrections to a user's DOCX or a Writer conversion.
#[cfg(target_os = "macos")]
pub(super) fn restore_system_layout(
    bytes: &[u8],
    page: &crate::pbd_summary_import::legacy::Page,
) -> Result<Vec<u8>, String> {
    let xml = manual_document::read_document_xml(bytes)?;
    let mut reader = NsReader::from_str(&xml);
    let mut changes = Vec::new();
    let mut seen = (0, 0);
    loop {
        let start = reader.buffer_position() as usize;
        let (ns, event) = reader.read_resolved_event().map_err(|_| INVALID)?;
        match event {
            Event::Empty(tag) if manual_document::word_namespace(&ns) => {
                let range = start..reader.buffer_position() as usize;
                let updated = match tag.name().as_ref() {
                    "w:pgSz" => {
                        seen.0 += 1;
                        let orient = if page.landscape {
                            "landscape"
                        } else {
                            "portrait"
                        };
                        format!(
                            r#"<w:pgSz w:w="{}" w:h="{}" w:orient="{orient}"/>"#,
                            page.width, page.height
                        )
                    }
                    "w:pgMar" => {
                        seen.1 += 1;
                        format!(
                            r#"<w:pgMar w:top="{}" w:right="{}" w:bottom="{}" w:left="{}" w:header="720" w:footer="720" w:gutter="0"/>"#,
                            page.top, page.right, page.bottom, page.left
                        )
                    }
                    "w:ind" => xml[range.clone()].replace(" w:first-line=", " w:firstLine="),
                    "w:sz-cs" => xml[range.clone()].replacen("<w:sz-cs", "<w:szCs", 1),
                    _ => continue,
                };
                changes.push((range, updated));
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if seen != (1, 1) {
        return Err(INVALID.into());
    }
    let updated = story::apply(&xml, changes)?;
    let mut source = ZipArchive::new(Cursor::new(bytes)).map_err(|_| INVALID)?;
    let mut dest = ZipWriter::new(Cursor::new(Vec::new()));
    for i in 0..source.len() {
        let part = source.by_index(i).map_err(|_| INVALID)?;
        if part.name() == "word/document.xml" {
            dest.start_file(
                "word/document.xml",
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
            )
            .map_err(|_| FAILED)?;
            dest.write_all(updated.as_bytes()).map_err(|_| FAILED)?;
        } else {
            dest.raw_copy_file(part).map_err(|_| FAILED)?;
        }
    }
    Ok(dest.finish().map_err(|_| FAILED)?.into_inner())
}

pub(super) fn read(bytes: &[u8]) -> Result<Content, String> {
    archive::process(bytes, None).map(|(content, _)| content)
}

pub(super) fn render_copy(
    bytes: &[u8],
    original: &[Vec<Vec<String>>],
    reviewed: &[Vec<Vec<String>>],
    edits: &Edits,
) -> Result<Vec<u8>, String> {
    let (content, output) = archive::process(bytes, Some((reviewed, edits)))?;
    if original != content.sheets {
        return Err(FAILED.into());
    }
    Ok(output)
}

#[cfg(test)]
const TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#;
const RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;
#[cfg(test)]
const START: &str = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#;
#[cfg(test)]
const END: &str = r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1418" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>"#;

#[cfg(test)]
fn paragraph(out: &mut String, value: &str, table: bool) -> Result<(), String> {
    if value.len() > MAX_XML
        || value.chars().any(|c| {
            (c.is_control() && !matches!(c, '\n' | '\t' | '\r'))
                || matches!(c, '\u{fffe}' | '\u{ffff}')
        })
    {
        return Err(INVALID.into());
    }
    let title = !table
        && [
            "ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ",
            "БОЙОВЕ РОЗПОРЯДЖЕННЯ",
            "ЖУРНАЛ БОЙОВИХ ДІЙ",
        ]
        .iter()
        .any(|t| value.trim_start().starts_with(t));
    let imprint = !table && value.trim_start().starts_with("Надруковано ");
    let size = if table {
        21
    } else if imprint {
        18
    } else {
        26
    };
    out.push_str("<w:p><w:pPr>");
    if imprint {
        out.push_str("<w:pageBreakBefore/>");
    }
    if !table && value.contains('\t') {
        out.push_str(r#"<w:tabs><w:tab w:val="right" w:pos="9600"/></w:tabs>"#);
    }
    out.push_str(r#"<w:spacing w:before="0" w:after="60" w:line="240" w:lineRule="auto"/>"#);
    if title {
        out.push_str(r#"<w:jc w:val="center"/>"#);
    }
    out.push_str(
        r#"</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/>"#,
    );
    if title {
        out.push_str("<w:b/>");
    }
    let _ = write!(
        out,
        r#"<w:sz w:val="{size}"/><w:lang w:val="uk-UA"/></w:rPr>"#
    );
    let value = value.replace("\r\n", "\n").replace('\r', "\n");
    for piece in value.split_inclusive(['\n', '\t']) {
        let text = piece.trim_end_matches(['\n', '\t']);
        if !text.is_empty() {
            out.push_str(r#"<w:t xml:space="preserve">"#);
            out.push_str(&quick_xml::escape::escape(text));
            out.push_str("</w:t>");
        }
        if piece.ends_with('\n') {
            out.push_str("<w:br/>");
        }
        if piece.ends_with('\t') {
            out.push_str("<w:tab/>");
        }
        if out.len() > MAX_XML {
            return Err(LIMIT.into());
        }
    }
    out.push_str("</w:r></w:p>");
    if out.len() > MAX_XML {
        return Err(LIMIT.into());
    }
    Ok(())
}

#[cfg(test)]
fn table(out: &mut String, rows: &[Vec<String>]) -> Result<(), String> {
    let mut widths = vec![8; rows[0].len()];
    for row in rows {
        for (width, text) in widths.iter_mut().zip(row) {
            *width = (*width).max(text.chars().take(64).count());
        }
    }
    let total: usize = widths.iter().sum();
    out.push_str(r#"<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>"#);
    for edge in ["top", "left", "bottom", "right", "insideH", "insideV"] {
        let _ = write!(
            out,
            r#"<w:{edge} w:val="single" w:sz="4" w:color="777777"/>"#
        );
    }
    out.push_str("</w:tblBorders></w:tblPr><w:tblGrid>");
    for width in &mut widths {
        *width = *width * 9600 / total;
        let _ = write!(out, r#"<w:gridCol w:w="{width}"/>"#);
    }
    out.push_str("</w:tblGrid>");
    for row in rows {
        out.push_str("<w:tr>");
        for (text, width) in row.iter().zip(&widths) {
            let _ = write!(
                out,
                r#"<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/></w:tcPr>"#
            );
            paragraph(out, text, true)?;
            out.push_str("</w:tc>");
        }
        out.push_str("</w:tr>");
    }
    out.push_str("</w:tbl>");
    Ok(())
}

fn write_archive<'a>(
    entries: impl IntoIterator<Item = (&'a str, &'a [u8])>,
) -> Result<Vec<u8>, String> {
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, value) in entries {
        zip.start_file(name, opts).map_err(|_| FAILED)?;
        zip.write_all(value).map_err(|_| FAILED)?;
    }
    Ok(zip.finish().map_err(|_| FAILED)?.into_inner())
}

#[cfg(test)]
fn package(entries: &[(&str, &str)]) -> Result<Vec<u8>, String> {
    write_archive(
        entries
            .iter()
            .map(|&(name, value)| (name, value.as_bytes())),
    )
}

#[cfg(test)]
pub(super) fn render(rows: &[Vec<String>]) -> Result<Vec<u8>, String> {
    if rows.is_empty()
        || rows.len() > MAX_ROWS
        || rows.iter().any(|row| row.is_empty() || row.len() > 63)
    {
        return Err(LIMIT.into());
    }
    let mut xml = String::from(START);
    for group in rows.chunk_by(|a, b| a.len() == b.len()) {
        if group[0].len() == 1 {
            for row in group {
                paragraph(&mut xml, &row[0], false)?;
            }
        } else {
            table(&mut xml, group)?;
        }
    }
    xml.push_str(END);
    if xml.len() > MAX_XML {
        return Err(LIMIT.into());
    }
    let bytes = package(&[
        ("[Content_Types].xml", TYPES),
        ("_rels/.rels", RELS),
        ("word/document.xml", &xml),
    ])?;
    // Ensure the new package fits the same budget as other Summary readers.
    manual_document::read_document_xml(&bytes)?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn corrects_page_size_and_indentation_in_system_generated_docx_only() {
        let page = pbd_summary_import::legacy::Page {
            width: 16838,
            height: 11906,
            landscape: true,
            left: 1800,
            right: 1200,
            top: 960,
            bottom: 720,
        };
        let bytes = doc(
            r#"<w:p><w:pPr><w:ind w:first-line="710"/></w:pPr><w:r><w:rPr><w:b/><w:sz-cs w:val="24"/></w:rPr><w:t>ПБД</w:t><w:br/><w:t>Тест</w:t></w:r></w:p>"#,
        );
        let fixed = restore_system_layout(&bytes, &page).unwrap();
        let xml = manual_document::read_document_xml(&fixed).unwrap();
        assert!(xml.contains(r#"<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>"#));
        assert!(xml.contains(r#"w:top="960" w:right="1200" w:bottom="720" w:left="1800""#));
        assert!(xml.contains(r#"w:firstLine="710""#));
        assert!(xml.contains(r#"<w:b/><w:szCs w:val="24"/>"#));
        assert_eq!(read(&fixed).unwrap().sheets[0][0][0], "ПБД\nТест");
    }

    fn doc(body: &str) -> Vec<u8> {
        let styles = r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
            <w:style w:styleId="Derived"><w:basedOn w:val="SecretStyle"/></w:style>
            <w:style w:styleId="SecretStyle"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>"#;
        package(&[
            ("[Content_Types].xml", TYPES),
            ("_rels/.rels", RELS),
            ("word/document.xml", &format!("{START}{body}{END}")),
            ("word/styles.xml", styles),
            ("word/header1.xml", "<header>SECRET</header>"),
            ("word/footer1.xml", "<footer>SECRET</footer>"),
            ("word/comments.xml", "<comment>SECRET</comment>"),
            ("docProps/core.xml", "<author>SECRET</author>"),
            ("word/media/SECRET.jpeg", "SECRET"),
        ])
        .unwrap()
    }

    #[test]
    fn reads_only_visible_text_and_writes_no_original_parts_or_identifiers() {
        let input = doc(r#"<w:p w:rsidR="SECRET">
            <w:r><w:t>При</w:t></w:r><w:r><w:t>клад&#x200B; &#x410; &amp; Б</w:t></w:r>
            <w:r><w:rPr><w:vanish/></w:rPr><w:t>SECRET</w:t></w:r>
            <w:r><w:rPr><w:rStyle w:val="Derived"/></w:rPr><w:t>SECRET</w:t></w:r>
            <w:moveFrom><w:r><w:t>SECRET</w:t></w:r></w:moveFrom>
            <w:del w:author="SECRET"><w:r><w:delText>SECRET</w:delText></w:r></w:del>
            <w:fldSimple w:instr="AUTHOR"><w:r><w:t>SECRET</w:t></w:r></w:fldSimple>
            <w:r><w:fldChar w:fldCharType="begin"/><w:instrText>AUTHOR</w:instrText></w:r>
            <w:r><w:fldChar w:fldCharType="separate"/><w:t>SECRET</w:t></w:r>
            <w:r><w:fldChar w:fldCharType="end"/><w:drawing><w:p><w:r><w:t>SECRET</w:t></w:r></w:p></w:drawing></w:r>
            <w:ins w:author="SECRET"><w:r><w:rPr><w:webHidden w:val="off"/></w:rPr><w:t>!</w:t></w:r></w:ins>
            </w:p><w:p><w:pPr><w:pStyle w:val="Derived"/></w:pPr><w:r><w:t>SECRET</w:t></w:r></w:p>"#);
        let content = read(&input).unwrap();
        assert_eq!(content.sheets[0], vec![vec!["Приклад\u{200b} А & Б!"]]);
        let result = render_copy(&input, &content.sheets, &content.sheets, &Edits::new()).unwrap();
        assert_eq!(read(&result).unwrap().sheets, content.sheets);
        let mut zip = ZipArchive::new(Cursor::new(&result)).unwrap();
        for i in 0..zip.len() {
            let mut part = zip.by_index(i).unwrap();
            assert!(!part.name().contains("SECRET"));
            let mut xml = String::new();
            part.read_to_string(&mut xml).unwrap();
            for forbidden in [
                "SECRET",
                "AUTHOR",
                "<w:fldSimple",
                "<w:fldChar",
                "rsid",
                "TargetMode",
            ] {
                assert!(
                    !xml.contains(forbidden),
                    "{} contained {forbidden}",
                    part.name()
                );
            }
        }

        let clean = render(&[vec!["Тест & <w:fldSimple/>".into()]]).unwrap();
        let mut zip = ZipArchive::new(Cursor::new(&clean)).unwrap();
        assert_eq!(zip.len(), 3);
        for i in 0..zip.len() {
            let mut part = zip.by_index(i).unwrap();
            assert!(matches!(
                part.name(),
                "word/document.xml" | "_rels/.rels" | "[Content_Types].xml"
            ));
            let mut xml = String::new();
            part.read_to_string(&mut xml).unwrap();
            for forbidden in ["SECRET", "Приклад", "<w:fldSimple", "rsid", "TargetMode"] {
                assert!(!xml.contains(forbidden));
            }
        }
        assert_eq!(
            read(&clean).unwrap().sheets[0][0][0],
            "Тест & <w:fldSimple/>"
        );
    }

    #[test]
    fn journal_rows_preserve_columns_paragraphs_empty_cells_and_signature_tabs() {
        let input = doc(r#"<w:p><w:r><w:t>Журнал</w:t></w:r></w:p><w:tbl>
            <w:tr><w:trPr><w:hidden/></w:trPr><w:tc><w:p><w:r><w:t>SECRET</w:t></w:r></w:p></w:tc></w:tr>
            <w:tr><w:tc><w:p><w:r><w:t>Дата</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>Заголовок</w:t></w:r></w:p>
            <w:p><w:r><w:t>Звання</w:t><w:tab/><w:t>Ім’я ПРІЗВИЩЕ</w:t></w:r></w:p></w:tc>
            <w:tc><w:p/></w:tc></w:tr></w:tbl>"#);
        let content = read(&input).unwrap();
        assert_eq!(
            content.sheets[0][1],
            ["Дата", "Заголовок\nЗвання\tІм’я ПРІЗВИЩЕ", ""]
        );
        let clean = render_copy(&input, &content.sheets, &content.sheets, &Edits::new()).unwrap();
        assert!(!manual_document::read_document_xml(&clean)
            .unwrap()
            .contains("SECRET"));
        assert_eq!(read(&clean).unwrap().sheets, content.sheets);
    }

    #[test]
    fn reopens_the_patched_editor_report_in_summary() {
        let input = crate::pbd::render_document(crate::pbd::PbdDocument::default()).unwrap();
        let sheets = read(&input).unwrap().sheets;
        let result = render_copy(&input, &sheets, &sheets, &Edits::new()).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ПБД_ТЕСТ_001.docx");
        std::fs::write(&path, &result).unwrap();
        let imported = pbd_summary_import::read(path.to_string_lossy().into_owned()).unwrap();
        assert!(imported
            .paragraphs
            .iter()
            .any(|s| s.contains("ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ")));
        assert_eq!(read(&result).unwrap().sheets, sheets);
    }

    #[test]
    fn preserves_styled_runs_page_fields_notes_headers_section_spacing_and_table_geometry() {
        use super::super::Span;
        let binding = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main""#;
        let section = r#"<w:sectPr xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:headerReference w:type="default" r:id="rId1"/><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:cols w:num="2"/></w:sectPr>"#;
        let pagination = r#"<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> PA</w:instrText><w:instrText>GE \* MERGEFORMAT </w:instrText><w:fldChar w:fldCharType="separate"/><w:t>3</w:t><w:fldChar w:fldCharType="end"/></w:r>"#;
        let line = r#"<w:pPr><w:ind w:firstLine="709"/><w:spacing w:after="0" w:line="240"/><w:jc w:val="both"/></w:pPr>"#;
        let geometry = r#"<w:tblPr><w:tblW w:w="2452" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2452"/></w:tblGrid>"#;
        let main = format!(
            r#"{START}<w:p>{line}<w:r><w:rPr><w:b/></w:rPr><w:t>До&#xA0;АБ</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>ВГ; </w:t><w:tab/><w:t>Збережено</w:t><w:br w:type="page"/></w:r></w:p><w:tbl>{geometry}<w:tr><w:tc><w:p><w:r><w:t>Рядок 1</w:t></w:r></w:p><w:p><w:r><w:t>АБВГ</w:t></w:r></w:p></w:tc></w:tr></w:tbl>{section}</w:body></w:document>"#
        );
        let rels = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
            <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
            <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
            <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>
            <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>"#;
        let header =
            format!("<w:hdr {binding}><w:p><w:r><w:t>АБВГ</w:t></w:r>{pagination}</w:p></w:hdr>");
        let footer = format!("<w:ftr {binding}><w:p><w:r><w:t>АБВГ</w:t></w:r></w:p></w:ftr>");
        let notes = format!(
            r#"<w:footnotes {binding}><w:footnote w:id="1"><w:p><w:r><w:t>АБВГ</w:t></w:r></w:p></w:footnote></w:footnotes>"#
        );
        let input = package(&[
            ("[Content_Types].xml", TYPES), ("_rels/.rels", RELS), ("word/document.xml", &main),
            ("word/_rels/document.xml.rels", rels), ("word/header1.xml", &header),
            ("word/footer1.xml", &footer), ("word/footnotes.xml", &notes),
            ("word/comments.xml", "<comments>SECRET</comments>"),
            ("word/settings.xml", &format!(r#"<w:settings {binding}><w:docVars><w:docVar w:name="SECRET" w:val="SECRET"/></w:docVars><w:defaultTabStop w:val="210"/></w:settings>"#)),
        ]).unwrap();
        let original = read(&input).unwrap().sheets;
        assert_eq!(original[0].len(), 5);
        assert_eq!(original[0][0][0], "До\u{a0}АБВГ; \tЗбережено\n");
        let mut reviewed = original.clone();
        let mut edits = Edits::new();
        for (index, row) in reviewed[0].iter_mut().enumerate() {
            let start = row[0].find("АБВГ").unwrap();
            let end = start + "АБВГ".len();
            row[0].replace_range(start..end, "ТЕ&<>СТ!");
            edits.insert(
                (0, index, 0),
                vec![Span {
                    start,
                    end,
                    text: "ТЕ&<>СТ!".into(),
                }],
            );
        }
        let output = render_copy(&input, &original, &reviewed, &edits).unwrap();
        assert_eq!(read(&output).unwrap().sheets, reviewed);
        let mut zip = ZipArchive::new(Cursor::new(&output)).unwrap();
        for i in 0..zip.len() {
            let mut part = zip.by_index(i).unwrap();
            let mut xml = String::new();
            part.read_to_string(&mut xml).unwrap();
            for forbidden in ["АБ", "ВГ", "SECRET", "comments.xml"] {
                assert!(!xml.contains(forbidden));
            }
            match part.name() {
                "word/document.xml" => {
                    for required in [
                        section,
                        line,
                        geometry,
                        "<w:tab/>",
                        r#"<w:br w:type="page"/>"#,
                        "<w:i/>",
                        "<w:b/>",
                        "ТЕ&amp;&lt;",
                        "&gt;СТ!",
                    ] {
                        assert!(xml.contains(required), "missing {required}");
                    }
                }
                "word/header1.xml" => assert!(xml.contains(pagination)),
                "word/settings.xml" => assert!(xml.contains("defaultTabStop")),
                _ => {}
            }
        }
    }

    #[test]
    fn preserves_illustrations_anchors_and_date_fields_but_strips_image_metadata() {
        // 1 × 1 PNG containing a tEXt metadata chunk.
        let png: &[u8] = &[
            137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1,
            8, 2, 0, 0, 0, 144, 119, 83, 222, 0, 0, 0, 12, 116, 69, 88, 116, 84, 105, 116, 108,
            101, 0, 83, 69, 67, 82, 69, 84, 164, 13, 12, 7, 0, 0, 0, 12, 73, 68, 65, 84, 120, 156,
            99, 96, 96, 96, 0, 0, 0, 4, 0, 1, 246, 23, 56, 85, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66,
            96, 130,
        ];
        let rules = TYPES.replace(
            "</Types>",
            r#"<Default Extension="png" ContentType="image/png"/></Types>"#,
        );
        let rels = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rIdPic" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/SECRET.png"/></Relationships>"#;
        let date = r#"<w:fldSimple w:instr=" DATE \@ &quot;dd.MM.yyyy&quot; \* MERGEFORMAT "><w:r><w:t>12.12.2026</w:t></w:r></w:fldSimple>"#;
        let anchor = r#"<wp:anchor behindDoc="1"><wp:positionV relativeFrom="page"><wp:posOffset>1043</wp:posOffset></wp:positionV><wp:extent cx="1234" cy="5678"/>"#;
        let main = format!(
            r#"{START}<w:p>{date}<w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">{anchor}<wp:docPr id="1" name="SECRET" descr="SECRET"/><a:graphic><a:graphicData><a:blip r:embed="rIdPic"/></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>{END}"#
        );
        let bytes = write_archive([
            ("[Content_Types].xml", rules.as_bytes()),
            ("_rels/.rels", RELS.as_bytes()),
            ("word/document.xml", main.as_bytes()),
            ("word/_rels/document.xml.rels", rels.as_bytes()),
            ("word/media/SECRET.png", png),
        ])
        .unwrap();
        let input = read(&bytes).unwrap();
        assert!(input.warnings[0].contains("Зображення"));
        let output = render_copy(&bytes, &input.sheets, &input.sheets, &Edits::new()).unwrap();
        let mut zip = ZipArchive::new(Cursor::new(&output)).unwrap();
        assert!(zip.by_name("word/media/image1.png").is_ok());
        for i in 0..zip.len() {
            let mut part = zip.by_index(i).unwrap();
            let mut body = Vec::new();
            part.read_to_end(&mut body).unwrap();
            assert!(!part.name().contains("SECRET"));
            assert!(!body.windows(6).any(|v| v == b"SECRET"));
            if part.name() == "word/document.xml" {
                let xml = String::from_utf8(body).unwrap();
                assert!(xml.contains(anchor));
                assert!(xml.contains(date));
            } else if part.name() == "word/_rels/document.xml.rels" {
                assert!(String::from_utf8(body)
                    .unwrap()
                    .contains("media/image1.png"));
            }
        }
        assert_eq!(read(&output).unwrap().sheets, input.sheets);
    }

    #[test]
    fn rejects_malformed_unsupported_and_image_only_inputs() {
        assert!(read(b"not a Word document").is_err());
        assert!(read(&doc("<w:p><w:r><w:drawing/></w:r></w:p>")).is_err());
        assert!(read(&doc("<w:p><w:r><w:t>X</w:t></w:r>")).is_err());
        assert!(render(&[vec!["X\0Y".into()]]).is_err());
        assert!(render(&[vec!["X".into(); 64]]).is_err());
    }
}
