//! Render a new document from text with optional formatting. Source DOCX parts, hidden text,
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
    runs: Option<Vec<Run>>,
    align: Option<Alignment>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Run {
    text: String,
    bold: Option<bool>,
    italic: Option<bool>,
    underline: Option<bool>,
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Alignment {
    Left,
    Center,
    Right,
    Both,
}

impl Alignment {
    fn word(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::Center => "center",
            Self::Right => "right",
            Self::Both => "both",
        }
    }
}

impl Line {
    fn validate_format(&self) -> Result<(), String> {
        if self.runs.is_none() && self.align.is_none() {
            return Ok(());
        }
        if !matches!(self.kind, Kind::Body | Kind::Lead | Kind::Unit | Kind::Row)
            || self.text.contains(['\n', '\r'])
        {
            return Err("Оформлення можна змінити лише для окремого рядка розділу.".into());
        }
        if let Some(runs) = &self.runs {
            // Match the validated text exactly, including spaces, tabs and
            // Unicode. Never render alternative text supplied in a style.
            let rest = runs.iter().try_fold(self.text.as_str(), |rest, run| {
                rest.strip_prefix(run.text.as_str())
            });
            if rest != Some("") {
                return Err("Фрагменти форматування не збігаються з текстом рядка.".into());
            }
        }
        Ok(())
    }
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
<w:style w:type="paragraph" w:styleId="Imprint"><w:name w:val="Imprint"/><w:basedOn w:val="Normal"/><w:pPr><w:keepLines/></w:pPr></w:style>
</w:styles>"#;
const HEADER: &str = r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:p><w:pPr><w:pStyle w:val="PageNumber"/></w:pPr>
<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
<w:r><w:fldChar w:fldCharType="separate"/></w:r>
<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
</w:hdr>"#;
const BODY_START: &str = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>"#;
const MAIN_SECTION: &str = r#"<w:sectPr><w:headerReference w:type="default" r:id="rId2"/>
<w:pgSz w:w="11900" w:h="16840" w:orient="portrait"/><w:pgMar w:top="1134" w:right="567" w:bottom="1134" w:left="1701" w:header="708" w:footer="708" w:gutter="0"/>
<w:pgNumType w:start="1"/><w:titlePg/></w:sectPr>"#;
// The unnumbered final page uses the same 20 mm lower margin as the report.
const IMPRINT_SECTION: &str = r#"<w:sectPr><w:type w:val="nextPage"/>
<w:pgSz w:w="11900" w:h="16840" w:orient="portrait"/><w:pgMar w:top="1134" w:right="567" w:bottom="1134" w:left="1701" w:header="708" w:footer="708" w:gutter="0"/>
<w:vAlign w:val="bottom"/><w:titlePg/></w:sectPr>"#;
const FONT: &str =
    r#"<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>"#;

#[derive(PartialEq, Clone, Copy)]
enum Decoration {
    Plain,
    Italic,
    Underline,
    Condensed,
}

// Intersect the template's emphasis (e.g. a bold label or a quoted name)
// with the user's selections. These boundaries need not coincide. Only
// consume bytes at validated UTF-8 string boundaries, including table tabs.
struct TextRuns<'a> {
    spans: &'a [Run],
    used: usize,
}

impl<'a> TextRuns<'a> {
    fn new(line: &'a Line) -> Self {
        Self {
            spans: line.runs.as_deref().unwrap_or_default(),
            used: 0,
        }
    }

    fn advance(&mut self, bytes: usize) {
        self.used += bytes;
        while let Some(run) = self.spans.first() {
            if self.used < run.text.len() {
                break;
            }
            self.used -= run.text.len();
            self.spans = &self.spans[1..];
        }
    }

    fn run(&mut self, out: &mut String, text: &str, bold: bool, size: u8) {
        self.styled(out, text, bold, size, Decoration::Plain);
    }

    fn styled(
        &mut self,
        out: &mut String,
        mut text: &str,
        bold: bool,
        size: u8,
        extra: Decoration,
    ) {
        self.advance(0);
        while let Some(span) = self.spans.first() {
            let bytes = text.len().min(span.text.len() - self.used);
            let (part, remaining) = text.split_at(bytes);
            styled_run(out, part, bold, size, extra, Some(span));
            self.advance(bytes);
            if remaining.is_empty() {
                return;
            }
            text = remaining;
        }
        styled_run(out, text, bold, size, extra, None);
    }
}

// The only user-supplied content in the package is emitted in escaped text nodes.
fn styled_run(
    out: &mut String,
    text: &str,
    bold: bool,
    size: u8,
    extra: Decoration,
    span: Option<&Run>,
) {
    out.push_str("<w:r><w:rPr>");
    out.push_str(FONT);
    if span.and_then(|s| s.bold).unwrap_or(bold) {
        out.push_str("<w:b/><w:bCs/>");
    }
    if span
        .and_then(|s| s.italic)
        .unwrap_or(extra == Decoration::Italic)
    {
        out.push_str("<w:i/><w:iCs/>");
    }
    if extra == Decoration::Condensed {
        out.push_str(r#"<w:spacing w:val="-16"/>"#);
    }
    let _ = write!(out, r#"<w:sz w:val="{size}"/><w:szCs w:val="{size}"/>"#);
    if span
        .and_then(|s| s.underline)
        .unwrap_or(extra == Decoration::Underline)
    {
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
fn position_runs(runs: &mut TextRuns, out: &mut String, text: &str, section: &str) {
    let name = text
        .match_indices('«')
        .find(|(at, _)| section == "3.3" || text[..*at].trim_end().ends_with(['–', '—', '-']));
    let Some((start, end)) = name.and_then(|(start, _)| {
        let end = start + text[start..].find('»')? + '»'.len_utf8();
        Some((start, end))
    }) else {
        runs.run(out, text, false, 26);
        return;
    };
    runs.run(out, &text[..start], false, 26);
    runs.run(out, &text[start..end], true, 26);
    if !text[end..].is_empty() {
        runs.run(out, &text[end..], false, 26);
    }
}

// Apply emphasis to text from the form, never to numbers just because they
// differ from zero. Keep all punctuation and free-form additions untouched.
fn body_runs(runs: &mut TextRuns, out: &mut String, text: &str, section: &str) {
    let trimmed = text.trim();
    let entry = trimmed.trim_start_matches(['-', ' ', '–', '—']);
    match section {
        "2.1" => runs.run(out, text, true, 26),
        "2.2" if trimmed.starts_with("На підставі бойового наказу ") => {
            runs.run(out, text, true, 26)
        }
        "2.2"
            if entry.starts_with("стартова позиція ") || entry.starts_with("Стартова позиція ") =>
        {
            position_runs(runs, out, text, section);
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
            position_runs(runs, out, text, section);
        }
        "3.2"
            if trimmed.trim_end_matches(['.', ';']) == "Противник не проводив наступальні дії" =>
        {
            runs.run(out, text, true, 26);
        }
        "3.2"
            if trimmed.trim_end_matches(['.', ';'])
                == "Противник за поточну добу не здійснював обстріли" =>
        {
            runs.styled(out, text, true, 26, Decoration::Italic);
        }
        "6.1" if trimmed.starts_with("Загальні втрати особового складу ") => {
            runs.run(out, text, true, 26)
        }
        "6.2" if trimmed.starts_with("Всього:") || trimmed.starts_with("Усього:") => {
            let (total, details) = text.split_at(text.find("з них").unwrap_or(text.len()));
            runs.run(out, total, true, 26);
            if !details.is_empty() {
                runs.run(out, details, false, 26);
            }
        }
        _ => runs.run(out, text, false, 26),
    }
}

// The battalion form uses 13 pt throughout the body, with a denser grid
// starting at 3.4. Word's "auto" line spacing is in 240ths, "exact" in twips.
fn paragraph(
    out: &mut String,
    source: &Line,
    text: &str,
    section: &str,
    keep_next: bool,
    unit: Option<&Line>,
    end_main_section: bool,
) {
    use Kind::*;
    let kind = source.kind;
    let align = source.align.or_else(|| unit.and_then(|label| label.align));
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
    out.push_str("<w:p><w:pPr>");
    if kind == Imprint {
        out.push_str(r#"<w:pStyle w:val="Imprint"/>"#);
        out.push_str(crate::pbd::IMPRINT_FRAME);
    }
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
        _ if matches!(align, Some(Alignment::Center | Alignment::Right)) => {}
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
    let default_align = if matches!(kind, Title | Heading | Subheading | Body | Lead | Unit) {
        Alignment::Both
    } else {
        Alignment::Left
    };
    let _ = write!(
        out,
        r#"<w:jc w:val="{}"/>"#,
        align.unwrap_or(default_align).word()
    );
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
    if end_main_section {
        out.push_str(MAIN_SECTION);
    }
    out.push_str("</w:pPr>");
    let size = if note { 16 } else { 26 };
    let mut runs = TextRuns::new(source);
    if kind == Recipient {
        runs.run(out, &text.to_uppercase(), false, size);
    } else if kind == Body {
        if let Some(label) = unit {
            TextRuns::new(label).run(out, &label.text, true, size);
            styled_run(out, " ", false, size, Decoration::Plain, None);
        }
        body_runs(&mut runs, out, text, section);
    } else if kind == Lead && section == "2" {
        let end = text.find(':').map_or(text.len(), |at| at + 1);
        let (caption, units) = text.split_at(end);
        runs.run(out, caption, true, size);
        if !units.is_empty() {
            runs.run(out, units, false, size);
        }
    } else {
        let extra = match (kind, section) {
            (Heading, "3") => Decoration::Condensed,
            (Subheading, "2.1") | (Lead, "2.2") => Decoration::Underline,
            _ => Decoration::Plain,
        };
        runs.styled(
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

fn table_row(out: &mut String, source: &Line, text: &str, header: bool) -> Result<(), String> {
    let mut runs = TextRuns::new(source);
    let align = source.align.unwrap_or(Alignment::Center).word();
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
    for (column, (width, cell)) in WIDTHS.into_iter().zip(text.split('\t')).enumerate() {
        if column > 0 {
            runs.advance(1); // The tab separating the two cells is not printed.
        }
        let _ = write!(
            out,
            r#"<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr><w:p><w:pPr><w:jc w:val="{align}"/></w:pPr>"#
        );
        runs.run(out, cell, header, if header { 20 } else { 22 });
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
    let mut fragments = 0;
    let mut breaks = 0;
    let mut lines = document.lines.iter().peekable();
    let mut section = "";
    let mut unit = None;
    let mut previous_group = false;
    let mut in_imprint = false;
    while let Some(line) = lines.next() {
        let kind = line.kind;
        if in_imprint {
            return Err("Після вихідних даних ПБД не може бути іншого тексту.".into());
        }
        in_imprint |= kind == Kind::Imprint;
        let end_main_section = lines.peek().is_some_and(|l| l.kind == Kind::Imprint);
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
        fragments += line.runs.as_ref().map_or(0, Vec::len);
        if bytes > 8 * 1024 * 1024 || breaks > 60_000 || fragments > 100_000 {
            return Err(TOO_LARGE.into());
        }
        line.validate_format()?;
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
                    && !matches!((line.align, next.align), (Some(a), Some(b)) if a != b)
                    && !next.text.trim().is_empty()
                    && !next.text.starts_with(['\n', '\r'])
            })
        {
            unit = Some(line);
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
            if end_main_section {
                return Err("Перед вихідними даними ПБД потрібен підпис.".into());
            }
            table_row(&mut xml, line, &text, !in_table)?;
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
                        line,
                        part,
                        section,
                        parts.peek().is_none()
                            && lines.peek().is_some_and(|l| {
                                l.kind == Kind::Row || (section == "10" && l.kind == Kind::Position)
                            }),
                        unit.take(),
                        end_main_section && parts.peek().is_none(),
                    );
                }
            } else {
                // Keep the first date with the second signer, but leave the
                // final date independent from the imprint on the following page.
                let next_signer =
                    kind == Kind::Date && lines.peek().is_some_and(|l| l.kind == Kind::Position);
                paragraph(
                    &mut xml,
                    line,
                    &text,
                    section,
                    next_signer,
                    None,
                    end_main_section,
                );
            }
        }
        if xml.len() > 32 * 1024 * 1024 {
            return Err(TOO_LARGE.into());
        }
    }
    if in_table {
        xml.push_str("</w:tbl><w:p/>");
    }
    xml.push_str(if in_imprint {
        IMPRINT_SECTION
    } else {
        MAIN_SECTION
    });
    xml.push_str("</w:body></w:document>");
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
            {"kind":"imprint","text":"Надруковано один примірник.\nПрим. № _____ – до справи №________\nПункт 1.1 Переліку відомостей ЗСУ, що становлять службову інформацію (ПСІ-2026)\nАРМ №____________________________\nВиконав і надрукував Макет ПРИКЛАД\n16.12.2026"}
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
        assert!(!part(&bytes, "word/styles.xml").contains("<w:pageBreakBefore/>"));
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
        assert!(paragraphs(r#"w:val="Imprint""#).contains("Надруковано"));
        assert!(!xml.contains(r#"w:line="12513""#));
        assert_eq!(xml.matches("<w:sectPr>").count(), 2);
        let (signers, final_page) = xml.split_once(MAIN_SECTION).unwrap();
        assert!(signers.contains("Ім’я ПРІЗВИЩЕ"));
        assert!(final_page.contains(IMPRINT_SECTION));
        assert!(!final_page.contains("headerReference"));
        assert!(final_page.contains(r#"<w:type w:val="nextPage"/>"#));
        assert!(final_page.contains(r#"<w:vAlign w:val="bottom"/>"#));
        assert!(final_page.contains(r#"w:bottom="1134""#));
        assert_eq!(xml.matches(crate::pbd::IMPRINT_FRAME).count(), 1);
        let (signed_date, imprint) = final_page.split_once("</w:p>").unwrap();
        assert!(signed_date.contains("16.12.2026"));
        assert!(imprint.starts_with(r#"<w:p><w:pPr><w:pStyle w:val="Imprint"/>"#));
        assert!(!imprint.contains("Ім’я ПРІЗВИЩЕ"));
        assert_eq!(imprint.matches("<w:p>").count(), 1);
        assert_eq!(imprint.matches("<w:br/>").count(), 5);
        assert!(imprint.contains(r#"w:vAnchor="margin""#));
        assert!(imprint.contains(r#"w:yAlign="bottom""#));
        assert!(imprint.contains("16.12.2026</w:t></w:r></w:p><w:sectPr>"));
    }

    #[test]
    fn imprint_is_the_last_content_even_when_a_note_follows() {
        for kind in [Kind::Body, Kind::Note, Kind::Imprint] {
            let mut report = example();
            report.lines.push(Line {
                kind,
                text: "Зайвий текст".into(),
                runs: None,
                align: None,
            });
            assert!(render(report).unwrap_err().contains("Після вихідних даних"));
        }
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

    fn run_containing<'a>(xml: &'a str, text: &str) -> &'a str {
        xml.split("<w:r>")
            .skip(1)
            .find(|run| run.contains(text))
            .unwrap()
    }

    #[test]
    fn inline_styles_overlay_only_the_selected_parts_of_the_template() {
        let doc = serde_json::from_value(serde_json::json!({"lines":[
            {"kind":"subheading","text":"3.3. Групи"},
            {"kind":"body","text":"Зі стартової позиції «Абетка» — 🔹 & <звіт>.", "runs":[
                {"text":"Зі стартової позиції «А","italic":true},
                {"text":"бет","bold":false},
                {"text":"ка» — "},
                {"text":"🔹 & <звіт>.","bold":true,"italic":true,"underline":true}
            ]},
            {"kind":"body","text":"Текст без оформлення."}
        ]}))
        .unwrap();
        let xml = part(&render(doc).unwrap(), "word/document.xml");
        let prefix = run_containing(&xml, "Зі стартової");
        assert!(prefix.contains("<w:i/>") && !prefix.contains("<w:b/>"));
        let first = run_containing(&xml, "«А");
        assert!(first.contains("<w:i/>") && first.contains("<w:b/>"));
        assert!(!run_containing(&xml, "бет").contains("<w:b/>"));
        assert!(run_containing(&xml, "ка»").contains("<w:b/>"));
        assert!(!run_containing(&xml, " — ").contains("<w:b/>"));
        let tail = run_containing(&xml, "🔹 &amp; &lt;звіт&gt;.");
        assert!(
            tail.contains("<w:b/>")
                && tail.contains("<w:i/>")
                && tail.contains(r#"<w:u w:val="single"/>"#)
        );
        let plain = run_containing(&xml, "Текст без");
        assert!(!plain.contains("<w:b/>") && !plain.contains("<w:i/>") && !plain.contains("<w:u "));
    }

    #[test]
    fn composition_keeps_both_styles_and_respects_manual_alignment() {
        let doc = serde_json::from_value(serde_json::json!({"lines":[
            {"kind":"subheading","text":"2.2. Опис"},
            {"kind":"lead","text":"Перелік:", "runs":[{"text":"Перелік:", "underline":false}]},
            {"kind":"unit","text":"Група А:", "align":"center", "runs":[{"text":"Група А:", "bold":false,"italic":true}]},
            {"kind":"body","text":"Опис А.", "runs":[{"text":"Опис А.", "underline":true}]},
            {"kind":"unit","text":"Група Б:", "align":"right"},
            {"kind":"body","text":"Опис Б.", "align":"left"}
        ]})).unwrap();
        let xml = document_xml(doc).unwrap();
        let ps: Vec<_> = xml.split("<w:p>").skip(1).collect();
        assert_eq!(ps.len(), 5);
        assert!(ps[1].contains("<w:b/>") && !ps[1].contains("<w:u "));
        assert!(ps[2].contains(r#"<w:jc w:val="center"/>"#) && !ps[2].contains("<w:ind "));
        assert!(!ps[2].contains("<w:b/>"));
        assert!(run_containing(ps[2], "Група А:").contains("<w:i/>"));
        assert!(run_containing(ps[2], "Опис А.").contains("<w:u "));
        assert!(ps[3].contains(r#"<w:jc w:val="right"/>"#) && !ps[3].contains("<w:ind "));
        assert!(ps[4].contains(r#"<w:jc w:val="left"/>"#));
    }

    #[test]
    fn table_spans_can_cross_cell_boundaries_and_empty_cells() {
        let doc = serde_json::from_value(serde_json::json!({"lines":[
            {"kind":"row","text":"А\t\tБ\tВ\tГ\tД", "align":"left", "runs":[
                {"text":"А\t\tБ","italic":true}, {"text":"\t"}, {"text":""},
                {"text":"В\tГ","bold":false}, {"text":"\tД","underline":true}
            ]}
        ]}))
        .unwrap();
        let xml = document_xml(doc).unwrap();
        assert_eq!(xml.matches(r#"<w:jc w:val="left"/>"#).count(), 6);
        assert!(!xml.contains("<w:tab/>"));
        for letter in ["А", "Б"] {
            let run = run_containing(&xml, letter);
            assert!(run.contains("<w:b/>") && run.contains("<w:i/>"));
        }
        for letter in ["В", "Г"] {
            let run = run_containing(&xml, letter);
            assert!(!run.contains("<w:b/>") && !run.contains("<w:i/>"));
        }
        let last = run_containing(&xml, "Д");
        assert!(last.contains("<w:b/>") && last.contains("<w:u "));
    }

    #[test]
    fn formatting_cannot_change_the_text_or_inject_xml() {
        use serde_json::json;
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("Звіт.docx");
        fs::write(&path, b"original").unwrap();
        for line in [
            json!({"kind":"body","text":"Опис","runs":[{"text":"Підміна"}]}),
            json!({"kind":"body","text":"Опис","runs":[{"text":"Опи"}]}),
            json!({"kind":"body","text":"Опис","runs":[]}),
            json!({"kind":"body","text":"А\nБ","runs":[{"text":"А\nБ"}]}),
            json!({"kind":"heading","text":"Розділ","align":"left"}),
        ] {
            let doc = serde_json::from_value(json!({"lines":[line]})).unwrap();
            assert!(export(doc, path.to_string_lossy().into_owned(), vec![]).is_err());
        }
        assert_eq!(fs::read(path).unwrap(), b"original");
        for line in [
            json!({"kind":"body","text":"А","align":"<w:jc/>"}),
            json!({"kind":"body","text":"А","runs":[{"text":"А","xml":"<w:r/>"}]}),
        ] {
            assert!(serde_json::from_value::<SummaryDoc>(json!({"lines":[line]})).is_err());
        }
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
                lines: vec![Line {
                    kind,
                    text,
                    runs: None,
                    align: None,
                }],
            };
            assert!(export(doc, out.clone(), vec![]).is_err());
        }
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 2);
    }
}
