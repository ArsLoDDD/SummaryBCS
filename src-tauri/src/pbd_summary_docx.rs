//! Render a new document from plain text. Source DOCX parts, hidden text,
//! relationships, and document properties are never copied into the result.
use serde::Deserialize;
use std::{
    fmt::Write as _,
    fs,
    io::{Cursor, Write},
    path::Path,
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const TOO_LARGE: &str = "Зведений документ завеликий. Зменште обсяг тексту або кількість рядків.";
const PACKAGE_ERROR: &str = "Не вдалося сформувати зведений документ Word.";
const SOURCE_ERROR: &str = "Не можна замінити вихідне донесення. Оберіть іншу назву або папку.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SummaryDoc {
    lines: Vec<Line>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Line {
    kind: Kind,
    text: String,
}

fn is_group(kind: Kind, section: &str, text: &str) -> bool {
    kind == Kind::Unit && section == "3.3" && text.starts_with("У межах ")
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Mark,
    Recipient,
    Title,
    Heading,
    Subheading,
    Body,
    Unit,
    Lead,
    Row,
    Position,
    Signature,
    Date,
    Imprint,
    Note,
}

const TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
</Types>"#;
const ROOT_RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;
const DOC_RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
</Relationships>"#;
const SETTINGS: &str = r#"<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:view w:val="print"/><w:defaultTabStop w:val="709"/><w:autoHyphenation w:val="0"/>
<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>
</w:settings>"#;
const STYLES: &str = r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:default="1" w:styleId="Normal">
<w:name w:val="Normal"/><w:pPr><w:spacing w:before="0" w:after="0" w:line="233" w:lineRule="auto"/></w:pPr>
<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/><w:kern w:val="2"/><w:sz w:val="26"/><w:szCs w:val="26"/><w:lang w:val="uk-UA"/></w:rPr>
</w:style>
<w:style w:type="paragraph" w:styleId="PageNumber"><w:name w:val="Page number"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Imprint"><w:name w:val="Imprint"/><w:basedOn w:val="Normal"/><w:pPr><w:pageBreakBefore/></w:pPr></w:style>
</w:styles>"#;
const HEADER: &str = r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:p><w:pPr><w:pStyle w:val="PageNumber"/></w:pPr>
<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
<w:r><w:fldChar w:fldCharType="separate"/></w:r>
<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
</w:hdr>"#;
const BODY_START: &str = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>"#;
const BODY_END: &str = r#"<w:sectPr><w:headerReference w:type="default" r:id="rId2"/>
<w:pgSz w:w="11900" w:h="16840" w:orient="portrait"/><w:pgMar w:top="1134" w:right="567" w:bottom="1134" w:left="1701" w:header="708" w:footer="708" w:gutter="0"/>
<w:pgNumType w:start="1"/><w:titlePg/></w:sectPr></w:body></w:document>"#;
const FONT: &str =
    r#"<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>"#;

// The only user-supplied content in the package is emitted in escaped text nodes.
fn run(out: &mut String, text: &str, bold: bool, size: u8) {
    styled_run(out, text, bold, size, Decoration::Plain);
}

#[derive(PartialEq)]
enum Decoration {
    Plain,
    Italic,
    Underline,
    Condensed,
}

fn styled_run(out: &mut String, text: &str, bold: bool, size: u8, extra: Decoration) {
    out.push_str("<w:r><w:rPr>");
    out.push_str(FONT);
    if bold {
        out.push_str("<w:b/><w:bCs/>");
    }
    match extra {
        Decoration::Italic => out.push_str("<w:i/><w:iCs/>"),
        Decoration::Condensed => out.push_str(r#"<w:spacing w:val="-16"/>"#),
        _ => {}
    }
    let _ = write!(out, r#"<w:sz w:val="{size}"/><w:szCs w:val="{size}"/>"#);
    if extra == Decoration::Underline {
        out.push_str(r#"<w:u w:val="single"/>"#);
    }
    out.push_str("</w:rPr>");
    for (i, line) in text.split('\n').enumerate() {
        if i > 0 {
            out.push_str("<w:br/>");
        }
        for (j, part) in line.split('\t').enumerate() {
            if j > 0 {
                out.push_str("<w:tab/>");
            }
            out.push_str(r#"<w:t xml:space="preserve">"#);
            out.push_str(&quick_xml::escape::escape(part));
            out.push_str("</w:t>");
        }
    }
    out.push_str("</w:r>");
}

// A position line in 2.2 may include a quoted model before the dash.
// Emphasise only the name after it. Descriptions in 3.3 start with the name.
fn position_runs(out: &mut String, text: &str, section: &str) {
    let name = text
        .match_indices('«')
        .find(|(at, _)| section == "3.3" || text[..*at].trim_end().ends_with(['–', '—', '-']));
    let Some((start, end)) = name.and_then(|(start, _)| {
        let end = start + text[start..].find('»')? + '»'.len_utf8();
        Some((start, end))
    }) else {
        run(out, text, false, 26);
        return;
    };
    run(out, &text[..start], false, 26);
    run(out, &text[start..end], true, 26);
    if !text[end..].is_empty() {
        run(out, &text[end..], false, 26);
    }
}

// Apply emphasis to text from the form, never to numbers just because they
// differ from zero. Keep all punctuation and free-form additions untouched.
fn body_runs(out: &mut String, text: &str, section: &str) {
    let trimmed = text.trim();
    let entry = trimmed.trim_start_matches(['-', ' ', '–', '—']);
    match section {
        "2.1" => run(out, text, true, 26),
        "2.2" if trimmed.starts_with("На підставі бойового наказу ") => {
            run(out, text, true, 26)
        }
        "2.2"
            if entry.starts_with("стартова позиція ") || entry.starts_with("Стартова позиція ") =>
        {
            position_runs(out, text, section);
        }
        "3.3"
            if [
                "Зі стартової позиції «",
                "Із стартової позиції «",
                "З стартової позиції «",
            ]
            .iter()
            .any(|prefix| trimmed.starts_with(prefix)) =>
        {
            position_runs(out, text, section);
        }
        "3.2"
            if trimmed.trim_end_matches(['.', ';']) == "Противник не проводив наступальні дії" =>
        {
            run(out, text, true, 26);
        }
        "3.2"
            if trimmed.trim_end_matches(['.', ';'])
                == "Противник за поточну добу не здійснював обстріли" =>
        {
            styled_run(out, text, true, 26, Decoration::Italic);
        }
        "6.1" if trimmed.starts_with("Загальні втрати особового складу ") => {
            run(out, text, true, 26)
        }
        "6.2" if trimmed.starts_with("Всього:") || trimmed.starts_with("Усього:") => {
            let (total, details) = text.split_at(text.find("з них").unwrap_or(text.len()));
            run(out, total, true, 26);
            if !details.is_empty() {
                run(out, details, false, 26);
            }
        }
        _ => run(out, text, false, 26),
    }
}

// The battalion form uses 13 pt throughout the body, with a denser grid
// starting at 3.4. Word's "auto" line spacing is in 240ths, "exact" in twips.
fn paragraph(
    out: &mut String,
    kind: Kind,
    text: &str,
    section: &str,
    keep_next: bool,
    unit: Option<&str>,
) {
    use Kind::*;
    let heading = matches!(kind, Heading | Subheading);
    let compact = matches!(
        section,
        "3.4" | "3.5" | "4" | "5" | "6" | "6.1" | "6.2" | "7" | "8" | "9" | "10"
    );
    let note = matches!(kind, Imprint | Note);
    if kind == Mark {
        // Keep the top line from the reference even when Word suppresses
        // "space before" at the start of a page.
        out.push_str(
            r#"<w:p><w:pPr><w:keepNext/><w:spacing w:line="233" w:lineRule="auto"/></w:pPr></w:p>"#,
        );
    }
    if kind == Imprint {
        // The template uses 52 blank lines before the final 8pt copy block.
        // One fixed spacer preserves its baseline and allows for wrapped notes.
        let rows: usize = text
            .lines()
            .map(|s| s.chars().count().max(1).div_ceil(86))
            .sum();
        let space = 12513usize
            .saturating_sub(rows.saturating_sub(6) * 180)
            .max(20);
        let _ = write!(
            out,
            r#"<w:p><w:pPr><w:pStyle w:val="Imprint"/><w:keepNext/><w:spacing w:line="{space}" w:lineRule="exact"/></w:pPr></w:p>"#
        );
    }
    out.push_str("<w:p><w:pPr>");
    if keep_next
        || matches!(
            kind,
            Mark | Recipient | Title | Heading | Subheading | Unit | Lead | Position | Signature
        )
    {
        out.push_str("<w:keepNext/><w:keepLines/>");
    }
    if kind == Signature {
        out.push_str(r#"<w:tabs><w:tab w:val="right" w:pos="9632"/></w:tabs>"#);
    }
    let group = is_group(kind, section, text);
    let before = match kind {
        Recipient => 870,
        Title => 580,
        Heading if matches!(section, "2" | "3") => 0,
        Heading if !compact => 290,
        Heading | Position => 240,
        Subheading if section == "3.4" => 480,
        Subheading if section == "6.2" => 240,
        Lead | Unit if section == "1" => 290,
        Unit if group => 290,
        _ => 0,
    };
    let after = match kind {
        Heading if section == "8" => 240,
        Unit if group => 290,
        _ => 0,
    };
    let list_item = kind == Body
        && matches!(section, "3.3" | "7" | "8")
        && text.split_once([')', '.']).is_some_and(|(n, tail)| {
            !n.is_empty()
                && n.len() <= 3
                && n.bytes().all(|v| v.is_ascii_digit())
                && tail.starts_with(char::is_whitespace)
        });
    let (line, rule) = if note {
        (233, "auto")
    } else if section == "5" && kind == Body {
        (240, "auto")
    } else if compact || matches!(kind, Position | Signature | Date) {
        (240, "exact")
    } else if section == "3.3" && list_item {
        (228, "auto")
    } else if section == "2.1" && !heading {
        (240, "auto")
    } else {
        (233, "auto")
    };
    let _ = write!(
        out,
        r#"<w:spacing w:before="{before}" w:after="{after}" w:line="{line}" w:lineRule="{rule}"/>"#
    );
    match kind {
        Mark => out.push_str(r#"<w:ind w:left="6521"/>"#),
        Heading if section == "1" => out.push_str(r#"<w:ind w:left="568" w:firstLine="141"/>"#),
        Heading if section == "9" => out.push_str(r#"<w:ind w:right="566" w:firstLine="709"/>"#),
        Body if list_item => out.push_str(r#"<w:ind w:left="1069" w:hanging="360"/>"#),
        Heading | Body if section == "10" => {
            out.push_str(r#"<w:ind w:left="142" w:firstLine="567"/>"#)
        }
        Heading | Subheading | Body | Unit | Lead => out.push_str(r#"<w:ind w:firstLine="709"/>"#),
        _ => {}
    }
    if matches!(kind, Title | Heading | Subheading | Body | Lead | Unit) {
        out.push_str(r#"<w:jc w:val="both"/>"#);
    } else {
        out.push_str(r#"<w:jc w:val="left"/>"#);
    }
    if heading {
        let _ = write!(
            out,
            r#"<w:outlineLvl w:val="{}"/>"#,
            u8::from(kind == Subheading)
        );
    }
    if note {
        out.push_str(r#"<w:rPr><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr>"#);
    }
    out.push_str("</w:pPr>");
    let size = if note { 16 } else { 26 };
    if kind == Recipient {
        run(out, &text.to_uppercase(), false, size);
    } else if kind == Body {
        if let Some(label) = unit {
            run(out, label, true, size);
            run(out, " ", false, size);
        }
        body_runs(out, text, section);
    } else if kind == Lead && section == "2" {
        let end = text.find(':').map_or(text.len(), |at| at + 1);
        let (caption, units) = text.split_at(end);
        run(out, caption, true, size);
        if !units.is_empty() {
            run(out, units, false, size);
        }
    } else {
        let extra = match (kind, section) {
            (Heading, "3") => Decoration::Condensed,
            (Subheading, "2.1") | (Lead, "2.2") => Decoration::Underline,
            _ => Decoration::Plain,
        };
        styled_run(
            out,
            text,
            heading || matches!(kind, Unit | Lead),
            size,
            extra,
        );
    }
    out.push_str("</w:p>");
}

// Six fixed columns add up to the full usable width of the A4 page (twips).
const WIDTHS: [u16; 6] = [585, 1290, 1290, 2200, 2320, 1947];

fn table_row(out: &mut String, text: &str, header: bool) -> Result<(), String> {
    if text.split('\t').count() != WIDTHS.len() {
        return Err(
            "Кожен рядок таблиці має містити шість клітинок, розділених табуляцією.".into(),
        );
    }
    if header {
        out.push_str(r#"<w:tbl><w:tblPr><w:tblW w:w="9632" w:type="dxa"/><w:tblBorders>"#);
        for edge in ["top", "left", "bottom", "right", "insideH", "insideV"] {
            let _ = write!(
                out,
                r#"<w:{edge} w:val="single" w:sz="4" w:color="000000"/>"#
            );
        }
        out.push_str(r#"</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="70" w:type="dxa"/><w:right w:w="70" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>"#);
        for width in WIDTHS {
            let _ = write!(out, r#"<w:gridCol w:w="{width}"/>"#);
        }
        out.push_str("</w:tblGrid>");
    }
    out.push_str("<w:tr>");
    if header {
        out.push_str("<w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>");
    } else {
        out.push_str("<w:trPr><w:cantSplit/></w:trPr>");
    }
    for (width, cell) in WIDTHS.into_iter().zip(text.split('\t')) {
        let _ = write!(
            out,
            r#"<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr><w:p><w:pPr><w:jc w:val="center"/></w:pPr>"#
        );
        run(out, cell, header, if header { 20 } else { 22 });
        out.push_str("</w:p></w:tc>");
    }
    out.push_str("</w:tr>");
    Ok(())
}

fn document_xml(document: SummaryDoc) -> Result<String, String> {
    if document.lines.is_empty() {
        return Err("Додайте текст до зведеного документа.".into());
    }
    if document.lines.len() > 20_000 {
        return Err(TOO_LARGE.into());
    }
    let mut xml = BODY_START.to_owned();
    let mut in_table = false;
    let mut bytes = 0;
    let mut breaks = 0;
    let mut lines = document.lines.iter().peekable();
    let mut section = "";
    let mut unit = None;
    let mut previous_group = false;
    while let Some(line) = lines.next() {
        let kind = line.kind;
        let text = &line.text;
        if matches!(kind, Kind::Heading | Kind::Subheading) {
            section = text
                .split_whitespace()
                .next()
                .unwrap_or_default()
                .trim_end_matches('.');
        }
        bytes += text.len();
        breaks += text.matches(['\t', '\n', '\r']).count();
        if bytes > 8 * 1024 * 1024 || breaks > 60_000 {
            return Err(TOO_LARGE.into());
        }
        if text.chars().any(|c| {
            (c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
                || matches!(c, '\u{fffe}' | '\u{ffff}')
        }) {
            return Err("Текст зведеного документа містить недопустимі символи.".into());
        }
        // An editor separates the 2.2 label from its text for easy editing.
        // Word places the bold label and the first sentence on one line.
        // Check both lines individually, and never swallow another heading.
        if section == "2.2"
            && kind == Kind::Unit
            && text.ends_with(':')
            && !text.contains(['\n', '\r'])
            && lines.peek().is_some_and(|next| {
                next.kind == Kind::Body
                    && !next.text.trim().is_empty()
                    && !next.text.starts_with(['\n', '\r'])
            })
        {
            unit = Some(text.as_str());
            continue;
        }
        // Group spacing belongs to the heading so that a page break cannot
        // separate it from its first paragraph. Ignore source padding here.
        if kind == Kind::Body
            && text.trim().is_empty()
            && (previous_group
                || lines
                    .peek()
                    .is_some_and(|next| is_group(next.kind, section, &next.text)))
        {
            continue;
        }
        previous_group = is_group(kind, section, text);
        let text = text.replace("\r\n", "\n").replace('\r', "\n");
        if kind == Kind::Row {
            table_row(&mut xml, &text, !in_table)?;
            in_table = true;
        } else {
            if in_table {
                xml.push_str("</w:tbl>");
                in_table = false;
            }
            // Fully justified soft line breaks can stretch the last line of a
            // paragraph to the full page width. Separate body paragraphs instead.
            if kind == Kind::Body {
                let mut parts = text.split('\n').peekable();
                while let Some(part) = parts.next() {
                    paragraph(
                        &mut xml,
                        kind,
                        part,
                        section,
                        parts.peek().is_none()
                            && lines.peek().is_some_and(|l| {
                                l.kind == Kind::Row || (section == "10" && l.kind == Kind::Position)
                            }),
                        unit.take(),
                    );
                }
            } else {
                // Keep the first date with the second signer, but leave the
                // final date independent from the imprint on the following page.
                let next_signer =
                    kind == Kind::Date && lines.peek().is_some_and(|l| l.kind == Kind::Position);
                paragraph(&mut xml, kind, &text, section, next_signer, None);
            }
        }
        if xml.len() > 32 * 1024 * 1024 {
            return Err(TOO_LARGE.into());
        }
    }
    if in_table {
        xml.push_str("</w:tbl><w:p/>");
    }
    xml.push_str(BODY_END);
    Ok(xml)
}

pub fn render(document: SummaryDoc) -> Result<Vec<u8>, String> {
    let body = document_xml(document)?;
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, text) in [
        ("[Content_Types].xml", TYPES),
        ("_rels/.rels", ROOT_RELS),
        ("word/document.xml", &body),
        ("word/_rels/document.xml.rels", DOC_RELS),
        ("word/styles.xml", STYLES),
        ("word/settings.xml", SETTINGS),
        ("word/header1.xml", HEADER),
    ] {
        zip.start_file(name, options).map_err(|_| PACKAGE_ERROR)?;
        zip.write_all(text.as_bytes()).map_err(|_| PACKAGE_ERROR)?;
    }
    Ok(zip.finish().map_err(|_| PACKAGE_ERROR)?.into_inner())
}

fn validate_destination(path: &Path, source_paths: &[String]) -> Result<(), String> {
    if path.as_os_str().len() > 4096
        || path
            .extension()
            .and_then(|s| s.to_str())
            .is_none_or(|s| !s.eq_ignore_ascii_case("docx"))
    {
        return Err("Збережіть зведене донесення у форматі DOCX.".into());
    }
    if source_paths.iter().any(|source| Path::new(source) == path) {
        return Err(SOURCE_ERROR.into());
    }
    match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Ok(meta) if meta.is_file() && !meta.permissions().readonly() => {}
        _ => return Err("Оберіть звичайний DOCX-файл із правом запису.".into()),
    }
    let canonical =
        fs::canonicalize(path).map_err(|_| "Не вдалося перевірити файл призначення.")?;
    if source_paths
        .iter()
        .any(|source| fs::canonicalize(source).is_ok_and(|p| p == canonical))
    {
        return Err(SOURCE_ERROR.into());
    }
    Ok(())
}

pub fn export(
    document: SummaryDoc,
    output_path: String,
    source_paths: Vec<String>,
) -> Result<String, String> {
    let path = Path::new(&output_path);
    validate_destination(path, &source_paths)?;
    let bytes = render(document)?;
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut staging = tempfile::Builder::new()
        .prefix(".pbd-summary-")
        .tempfile_in(parent)
        .map_err(|_| "Не вдалося створити документ у вибраній папці.")?;
    staging
        .write_all(&bytes)
        .and_then(|_| staging.as_file().sync_all())
        .map_err(|_| "Не вдалося повністю записати зведений документ на диск.")?;
    validate_destination(path, &source_paths)?;
    staging.persist(path).map_err(|_| {
        "Не вдалося зберегти зведений документ. Закрийте файл у Word або виберіть іншу назву."
    })?;
    Ok(output_path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    fn example() -> SummaryDoc {
        serde_json::from_value(serde_json::json!({"lines":[
            {"kind":"mark","text":"Для службового користування\nПрим. № 1\nФорма № 5.18/КЦ"},
            {"kind":"recipient","text":"Керівнику відділу документообігу"},
            {"kind":"title","text":"ЗВЕДЕНИЙ ДОКУМЕНТ № 117 за матеріалами підрозділів за звітний період."},
            {"kind":"heading","text":"1. СТАН ДОКУМЕНТООБІГУ"},
            {"kind":"subheading","text":"1.1. Додаткові відомості"},
            {"kind":"unit","text":"Підрозділ А"},
            {"kind":"body","text":"Перший абзац & <редакція>.\r\nДругий абзац."},
            {"kind":"row","text":"№\tДата\tВид\tОпис\tПримітка\tКількість"},
            {"kind":"row","text":"1\t15.12\tЗапит\tВитяг\tЗареєстровано\t2"},
            {"kind":"row","text":"2\t16.12\tЛист\tЗвіт\tПередано\t1"},
            {"kind":"position","text":"Керівник відділу"},
            {"kind":"signature","text":"Посада\tІм’я ПРІЗВИЩЕ"},
            {"kind":"date","text":"16.12.2026"},
            {"kind":"imprint","text":"Надруковано один примірник.\nПрим. № 1 — до справи №______"},
            {"kind":"note","text":"16.12.2026"}
        ]})).unwrap()
    }

    fn part(bytes: &[u8], name: &str) -> String {
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut content = String::new();
        zip.by_name(name)
            .unwrap()
            .read_to_string(&mut content)
            .unwrap();
        content
    }

    #[test]
    fn every_output_part_is_well_formed_xml() {
        let doc = example();
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("Документ.docx");
        let path = file.to_str().unwrap().to_owned();
        assert_eq!(export(doc, path.clone(), vec![]).unwrap(), path);
        let mut package = zip::ZipArchive::new(std::fs::File::open(file).unwrap()).unwrap();
        assert_eq!(package.len(), 7);
        for i in 0..package.len() {
            let mut xml = String::new();
            package
                .by_index(i)
                .unwrap()
                .read_to_string(&mut xml)
                .unwrap();
            let mut reader = quick_xml::Reader::from_str(&xml);
            while !matches!(reader.read_event().unwrap(), quick_xml::events::Event::Eof) {}
        }
    }

    #[test]
    fn rows_formatting_and_page_numbers_are_self_contained() {
        let bytes = render(example()).unwrap();
        let xml = part(&bytes, "word/document.xml");
        assert!(xml.contains("КЕРІВНИКУ ВІДДІЛУ"));
        assert!(xml.contains("&amp; &lt;редакція&gt;"));
        assert!(xml.contains("<w:tab/>"));
        assert!(xml.contains("<w:br/>"));
        assert!(xml.contains(r#"<w:tab w:val="right" w:pos="9632"/>"#));
        assert!(xml.contains("<w:titlePg/>"));
        assert!(part(&bytes, "word/header1.xml").contains(" PAGE "));
        assert!(part(&bytes, "word/styles.xml").contains("<w:pageBreakBefore/>"));
        assert!(!part(&bytes, "word/_rels/document.xml.rels").contains("External"));
        assert_eq!(xml.matches("<w:tbl>").count(), 1);
        assert_eq!(xml.matches("<w:tblHeader/>").count(), 1);
        assert_eq!(xml.matches("<w:tr>").count(), 3);
        assert_eq!(xml.matches("<w:cantSplit/>").count(), 3);
        assert_eq!(xml.matches("<w:tc>").count(), 18);
        assert_eq!(WIDTHS.iter().sum::<u16>(), 9632);
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("Зведення.docx");
        export(example(), path.to_string_lossy().into_owned(), vec![]).unwrap();
        assert_eq!(fs::read(&path).unwrap(), bytes);
        let reopened =
            crate::pbd_summary_import::read(path.to_string_lossy().into_owned()).unwrap();
        assert!(reopened
            .paragraphs
            .iter()
            .any(|p| p == "Перший абзац & <редакція>."));
        assert!(reopened
            .paragraphs
            .iter()
            .any(|p| p == "2\t16.12\tЛист\tЗвіт\tПередано\t1"));
        assert!(reopened
            .paragraphs
            .iter()
            .any(|p| p == "Посада\tІм’я ПРІЗВИЩЕ"));
    }

    #[test]
    fn battalion_form_has_the_reference_page_and_type_metrics() {
        let bytes = render(example()).unwrap();
        let xml = part(&bytes, "word/document.xml");
        let paragraphs = |needle: &str| xml.split("<w:p>").find(|p| p.contains(needle)).unwrap();
        assert!(xml.contains(r#"<w:pgSz w:w="11900" w:h="16840" w:orient="portrait"/>"#));
        assert!(xml.contains(r#"w:top="1134" w:right="567" w:bottom="1134" w:left="1701" w:header="708" w:footer="708""#));
        assert!(xml.contains(r#"<w:pgNumType w:start="1"/><w:titlePg/>"#));
        assert!(part(&bytes, "word/settings.xml").contains(r#"w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15""#));
        assert!(part(&bytes, "word/header1.xml").contains(r#"<w:pStyle w:val="PageNumber"/>"#));
        assert!(paragraphs("Для службового").contains(r#"<w:ind w:left="6521"/>"#));
        assert!(paragraphs("1. СТАН").contains("<w:b/>"));
        assert!(paragraphs("Перший абзац").contains(r#"<w:sz w:val="26"/>"#));
        assert!(!paragraphs("Перший абзац").contains("<w:b/>"));
        assert!(paragraphs("Надруковано").contains(r#"<w:sz w:val="16"/>"#));
        assert_eq!(xml.matches(r#"<w:pStyle w:val="Imprint"/>"#).count(), 1);
        assert!(paragraphs(r#"w:val="Imprint""#).contains(r#"w:line="12513" w:lineRule="exact""#));
    }

    #[test]
    fn form_paragraphs_change_spacing_without_altering_user_text() {
        let doc = serde_json::from_value(serde_json::json!({"lines":[
          {"kind":"heading","text":"2. ЗАГОЛОВОК"},
          {"kind":"lead","text":"Назва: А & Б"},
          {"kind":"subheading","text":"2.1 Підрозділ"},
          {"kind":"body","text":"Один"},
          {"kind":"heading","text":"8. ЗАГОЛОВОК"},
          {"kind":"body","text":"Два"},
          {"kind":"position","text":"Керівник"},
          {"kind":"signature","text":"Посада\tІм’я"}
        ]}))
        .unwrap();
        let xml = document_xml(doc).unwrap();
        let ps: Vec<_> = xml.split("<w:p>").skip(1).collect();
        assert_eq!(ps[1].matches("<w:b/>").count(), 1);
        assert!(ps[1].contains("Назва:</w:t>") && ps[1].contains("А &amp; Б"));
        assert!(ps[2].contains(r#"<w:u w:val="single"/>"#));
        assert!(ps[3].contains(r#"w:lineRule="auto""#));
        assert!(ps[5].contains(r#"w:line="240" w:lineRule="exact""#));
        assert!(ps[6].contains("<w:keepNext/>") && ps[7].contains("<w:keepNext/>"));
    }

    #[test]
    fn composition_has_inline_labels_and_keeps_user_paragraphs() {
        let doc = serde_json::from_value(serde_json::json!({"lines":[
            {"kind":"subheading","text":"2.2. Опис"},
            {"kind":"lead","text":"Перелік:"},
            {"kind":"unit","text":"Група А & Б:"},
            {"kind":"body","text":"Перший запис.\nУточнення."},
            {"kind":"unit","text":"Група В:"},
            {"kind":"lead","text":"Інше:"},
            {"kind":"body","text":"- стартова позиція «Модель» – «Назва» (опис)."},
            {"kind":"subheading","text":"3.3. Опис"},
            {"kind":"unit","text":"Група Г:"},
            {"kind":"body","text":"Окремий запис."},
        ]}))
        .unwrap();
        let xml = document_xml(doc).unwrap();
        let ps: Vec<_> = xml.split("<w:p>").skip(1).collect();
        assert_eq!(ps.len(), 10);
        assert!(ps[0].contains(r#"<w:outlineLvl w:val="1"/>"#));
        assert!(ps[1].contains(r#"<w:u w:val="single"/>"#));
        assert!(ps[2].contains("Група А &amp; Б:") && ps[2].contains("Перший запис."));
        assert_eq!(ps[2].matches("<w:b/>").count(), 1);
        assert!(ps[3].contains("Уточнення.") && !ps[3].contains("<w:b/>"));
        assert!(ps[4].contains("Група В:") && ps[5].contains("Інше:"));
        let name = ps[6].split("<w:r>").find(|r| r.contains("<w:b/>")).unwrap();
        assert!(name.contains("«Назва»") && !name.contains("Модель"));
        assert!(ps[8].contains("Група Г:") && ps[9].contains("Окремий запис."));
    }

    #[test]
    fn group_spacing_lists_and_totals_follow_the_battalion_layout() {
        let doc = serde_json::from_value(serde_json::json!({"lines":[
            {"kind":"subheading","text":"3.2. Опис"},
            {"kind":"body","text":"Противник за поточну добу не здійснював обстріли."},
            {"kind":"subheading","text":"3.3. Групи"},
            {"kind":"body","text":""},
            {"kind":"unit","text":"У межах смуги А:"},
            {"kind":"body","text":""},
            {"kind":"body","text":"1) Запис."},
            {"kind":"subheading","text":"6.2. Розрахунок"},
            {"kind":"body","text":"Всього: 3, з них два записи."},
            {"kind":"heading","text":"7. ПЕРЕЛІК"},
            {"kind":"body","text":"12. Детальний опис."},
            {"kind":"body","text":"12.03.2025. Дата."},
        ]}))
        .unwrap();
        let xml = document_xml(doc).unwrap();
        let ps: Vec<_> = xml.split("<w:p>").skip(1).collect();
        assert_eq!(ps.len(), 10);
        assert!(ps[1].contains("<w:i/>") && ps[1].contains("<w:b/>"));
        assert!(ps[3].contains(r#"w:before="290" w:after="290""#));
        assert!(ps[3].contains("<w:keepNext/>"));
        assert!(ps[4].contains(r#"w:line="228" w:lineRule="auto""#));
        assert!(ps[6].contains("Всього: 3, </w:t>") && ps[6].contains(">з них два записи.</w:t>"));
        assert_eq!(ps[6].matches("<w:b/>").count(), 1);
        assert!(ps[7].contains(r#"<w:outlineLvl w:val="0"/>"#));
        assert!(ps[8].contains(r#"w:left="1069" w:hanging="360""#));
        assert!(!ps[9].contains("w:hanging"));
    }

    #[test]
    fn invalid_documents_and_aliases_never_replace_a_source() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("Донесення.docx");
        let out = path.to_string_lossy().into_owned();
        fs::write(&path, b"original").unwrap();
        assert!(export(example(), out.clone(), vec![out.clone()]).is_err());
        let folder = tmp.path().join("nested");
        fs::create_dir(&folder).unwrap();
        let alias = folder.join("../Донесення.docx");
        assert!(export(
            example(),
            out.clone(),
            vec![alias.to_string_lossy().into_owned()]
        )
        .is_err());
        assert!(export(example(), format!("{out}.txt"), vec![]).is_err());
        for (kind, text) in [
            (Kind::Body, "<a>\0".into()),
            (Kind::Row, "a\tb".into()),
            (Kind::Note, "\n".repeat(60_001)),
        ] {
            let doc = SummaryDoc {
                lines: vec![Line { kind, text }],
            };
            assert!(export(doc, out.clone(), vec![]).is_err());
        }
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 2);
    }
}
