//! Each Word paragraph (or the paragraphs of one table cell) is matched as
//! one string. Keep the XML spans for its fragments so no formatting has to
//! be inferred from the text when applying the reviewed changes.
use super::super::edits::issue_lines;
use super::*;
use std::ops::Range;

pub(super) type Changes = Vec<(Range<usize>, String)>;
pub(super) type Review<'a> = Option<(&'a [Vec<Vec<String>>], &'a Edits)>;

pub(super) fn apply(xml: &str, mut changes: Changes) -> Result<String, String> {
    changes.sort_unstable_by_key(|(range, _)| range.start);
    let mut result = String::with_capacity(xml.len());
    let mut cursor = 0;
    for (range, text) in changes {
        result.push_str(xml.get(cursor..range.start).ok_or(FAILED)?);
        result.push_str(&text);
        cursor = range.end;
        if result.len() > MAX_XML {
            return Err(LIMIT.into());
        }
    }
    result.push_str(xml.get(cursor..).ok_or(FAILED)?);
    if result.len() > MAX_XML {
        return Err(LIMIT.into());
    }
    Ok(result)
}

struct Slot {
    text: String,
    range: Range<usize>,
    tag: Option<TextTag>,
}

struct TextTag {
    prefix: String,
    binding: String,
}

impl TextTag {
    fn new(tag: &BytesStart<'_>, local: &str) -> Result<Self, String> {
        let name = tag.name();
        let prefix = name.as_ref().strip_suffix(local).ok_or(INVALID)?;
        // A namespace may be declared directly on the replaced text node
        // instead of the root. Keep that declaration on each new sibling.
        let mut binding = String::new();
        for attr in tag.attributes().flatten() {
            let key = attr.key.as_ref();
            if (prefix.is_empty() && key == "xmlns")
                || key
                    .strip_prefix("xmlns:")
                    .is_some_and(|p| Some(p) == prefix.strip_suffix(':'))
            {
                let uri = attr
                    .normalized_value(XmlVersion::Implicit1_0)
                    .map_err(|_| INVALID)?;
                binding = format!(r#" {key}="{}""#, quick_xml::escape::escape(uri));
            }
        }
        Ok(Self {
            prefix: prefix.into(),
            binding,
        })
    }

    fn render(&self, value: &str) -> Result<String, String> {
        let Self { prefix, binding } = self;
        let mut xml = String::new();
        for (i, line) in value.split('\n').enumerate() {
            if i != 0 {
                xml.push_str(&format!("<{prefix}br{binding}/>"));
            }
            if !line.is_empty() || value.is_empty() {
                xml.push_str(&format!(
                    r#"<{prefix}t{binding} xml:space="preserve">{}</{prefix}t>"#,
                    quick_xml::escape::escape(line)
                ));
            }
            if xml.len() > MAX_XML {
                return Err(LIMIT.into());
            }
        }
        Ok(xml)
    }
}

type Cell = Vec<Slot>;
type Row = Vec<Cell>;

fn discard(slots: impl IntoIterator<Item = Slot>, changes: &mut Changes) {
    changes.extend(
        slots
            .into_iter()
            .filter(|s| !s.range.is_empty())
            .map(|s| (s.range, String::new())),
    );
}

fn add_row(
    cells: Row,
    rows: &mut Vec<Vec<String>>,
    review: Review,
    changes: &mut Changes,
) -> Result<(), String> {
    if rows.len() >= MAX_ROWS {
        return Err(LIMIT.into());
    }
    let mut row = Vec::with_capacity(cells.len());
    for (col, cell) in cells.into_iter().enumerate() {
        let text: String = cell.iter().map(|s| s.text.as_str()).collect();
        if let Some((target, edits)) = review {
            let expected = target
                .first()
                .and_then(|s| s.get(rows.len()))
                .and_then(|r| r.get(col))
                .ok_or(FAILED)?;
            if let Some(spans) = edits.get(&(0, rows.len(), col)) {
                let pieces: Vec<_> = cell.iter().map(|s| s.text.clone()).collect();
                let updated = patch_runs(&pieces, spans)?;
                if updated.concat() != *expected {
                    return Err(FAILED.into());
                }
                for (slot, replacement) in cell.into_iter().zip(updated) {
                    if slot.text == replacement {
                        continue;
                    }
                    if slot.range.is_empty() {
                        return Err(FAILED.into());
                    }
                    changes.push((slot.range, slot.tag.ok_or(FAILED)?.render(&replacement)?));
                }
            } else if expected != &text {
                return Err(FAILED.into());
            }
        }
        row.push(text);
    }
    rows.push(row);
    Ok(())
}

// Field instructions may span runs. Preserve only local formatting and
// counters, with a small grammar for the format switches. Cached results of
// these fields are ordinary preview text too.
pub(super) fn safe_field(code: &str) -> bool {
    let code = code.to_ascii_uppercase();
    let mut words = code.split_whitespace();
    let command = words.next();
    let date = matches!(
        command,
        Some("DATE" | "TIME" | "CREATEDATE" | "SAVEDATE" | "PRINTDATE")
    );
    if !date
        && !matches!(
            command,
            Some(
                "PAGE"
                    | "NUMPAGES"
                    | "SECTIONPAGES"
                    | "SECTION"
                    | "NUMCHARS"
                    | "NUMWORDS"
                    | "AUTONUM"
            )
        )
    {
        return false;
    }
    while let Some(word) = words.next() {
        match word {
            "\\*"
                if matches!(
                    words.next(),
                    Some(
                        "ARABIC"
                            | "MERGEFORMAT"
                            | "CHARFORMAT"
                            | "ROMAN"
                            | "ALPHABETIC"
                            | "LOWER"
                            | "UPPER"
                            | "FIRSTCAP"
                            | "CAPS"
                    )
                ) => {}
            "\\@" if date => {
                let Some(mut part) = words.next() else {
                    return false;
                };
                let quoted = part.starts_with('"');
                loop {
                    if !part.chars().all(|c| "DMYHSAРрГг/.:,-'\"".contains(c)) {
                        return false;
                    }
                    if !quoted || part.ends_with('"') {
                        break;
                    }
                    let Some(next) = words.next() else {
                        return false;
                    };
                    part = next;
                }
            }
            _ => return false,
        }
    }
    true
}

#[derive(Default)]
struct Fields {
    depth: usize,
    instruction: String,
    spans: Vec<Range<usize>>,
    nested: bool,
    safe_result: bool,
}

fn literal(reader: &mut NsReader<&[u8]>) -> Result<String, String> {
    let mut text = String::new();
    loop {
        match reader.read_event().map_err(|_| INVALID)? {
            Event::Text(value) => text.push_str(&value.xml10_content()),
            Event::CData(value) => text.push_str(&value.xml10_content()),
            Event::GeneralRef(value) => {
                let encoded = format!("&{};", value.as_ref());
                text.push_str(&quick_xml::escape::unescape(&encoded).map_err(|_| INVALID)?);
            }
            Event::End(_) => return Ok(text),
            _ => return Err(INVALID.into()),
        }
    }
}

pub(super) fn parse(
    xml: &str,
    styles: &HashSet<String>,
    rows: &mut Vec<Vec<String>>,
    review: Review,
    removed_fields: &mut bool,
) -> Result<String, String> {
    let mut reader = NsReader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut changes = Changes::new();
    let mut row: Option<Row> = None;
    let mut cell: Option<Vec<Cell>> = None;
    let mut cell_width = 1;
    let mut cells_left = super::super::LIMIT_CELLS.saturating_sub(rows.iter().map(Vec::len).sum());
    let mut paragraph: Option<Cell> = None;
    let mut numbering = None;
    let mut run = Cell::new();
    let mut in_run = false;
    let mut hidden_run = false;
    let mut hidden_para = false;
    let mut hidden_row = false;
    let mut hidden_table = false;
    let mut table = false;
    let mut body = false;
    let mut document = false;
    let mut fields = Fields::default();
    loop {
        let start = reader.buffer_position() as usize;
        let (ns, event) = reader.read_resolved_event().map_err(|_| INVALID)?;
        let word = manual_document::word_namespace(&ns);
        match event {
            Event::Start(tag) if word => {
                let local = tag.local_name();
                let name = local.as_ref();
                match name {
                    "document" if !document => document = true,
                    "body" if document && !body => body = true,
                    "hdr" | "ftr" | "footnotes" | "endnotes" if !document => {
                        document = true;
                        body = true;
                    }
                    "document" | "body" | "hdr" | "ftr" | "footnotes" | "endnotes" => {
                        return Err(INVALID.into())
                    }
                    "drawing" | "pict" if in_run => {
                        reader.read_to_end(tag.name()).map_err(|_| INVALID)?;
                        run.push(Slot {
                            text: String::new(),
                            range: start..reader.buffer_position() as usize,
                            tag: None,
                        });
                    }
                    "fldChar" => {
                        reader.read_to_end(tag.name()).map_err(|_| INVALID)?;
                        fields.spans.push(start..reader.buffer_position() as usize);
                        match attribute(&tag, "fldCharType").as_deref() {
                            Some("begin") => {
                                fields.nested |= fields.depth != 0;
                                fields.depth += 1;
                                fields.safe_result = false;
                            }
                            Some("end") => {
                                fields.depth = fields.depth.checked_sub(1).ok_or(INVALID)?;
                                if fields.depth == 0 {
                                    if fields.nested || !safe_field(&fields.instruction) {
                                        *removed_fields = true;
                                        changes.extend(
                                            fields.spans.drain(..).map(|r| (r, String::new())),
                                        );
                                    }
                                    fields = Fields::default();
                                }
                            }
                            Some("separate") if fields.depth > 0 => {
                                fields.safe_result =
                                    !fields.nested && safe_field(&fields.instruction);
                            }
                            _ => return Err(INVALID.into()),
                        }
                    }
                    "instrText" => {
                        let text = literal(&mut reader)?;
                        let range = start..reader.buffer_position() as usize;
                        if fields.depth == 0 {
                            changes.push((range, String::new()));
                        } else {
                            fields.instruction.push_str(&text);
                            fields.safe_result = false;
                            fields.spans.push(range);
                        }
                    }
                    "tbl" if body && !table && paragraph.is_none() => {
                        table = true;
                        hidden_table = false;
                    }
                    "tr" if table && row.is_none() => {
                        row = Some(Vec::new());
                        hidden_row = hidden_table;
                    }
                    "tc" if row.is_some() && cell.is_none() => {
                        cell = Some(Vec::new());
                        cell_width = 1;
                    }
                    "gridSpan" if cell.is_some() => {
                        // Merged header cells must occupy the same logical
                        // columns as the rows below when matching labels.
                        cell_width = attribute(&tag, "val")
                            .and_then(|s| s.parse::<usize>().ok())
                            .filter(|n| (1..=1024).contains(n))
                            .ok_or(INVALID)?;
                    }
                    "gridBefore" if row.as_ref().is_some_and(Vec::is_empty) => {
                        let count = attribute(&tag, "val")
                            .and_then(|s| s.parse::<usize>().ok())
                            .filter(|&n| n <= 1024)
                            .ok_or(INVALID)?;
                        row.as_mut().ok_or(INVALID)?.resize_with(count, Cell::new);
                    }
                    "p" if body && paragraph.is_none() && (!table || cell.is_some()) => {
                        paragraph = Some(Vec::new());
                        hidden_para = false;
                        numbering = None;
                    }
                    "numPr" if review.is_some() && paragraph.is_some() && !table && !in_run => {
                        let quick_xml::name::ResolveResult::Bound(uri) = ns else {
                            return Err(INVALID.into());
                        };
                        let disabled = format!(
                            r#"<w:numPr xmlns:w="{}"><w:numId w:val="0"/></w:numPr>"#,
                            uri.as_ref()
                        );
                        reader.read_to_end(tag.name()).map_err(|_| INVALID)?;
                        numbering = Some((start..reader.buffer_position() as usize, disabled));
                    }
                    "r" if paragraph.is_some() && !in_run => {
                        in_run = true;
                        hidden_run = false;
                    }
                    "t" | "br" | "cr" | "tab" | "ptab" | "noBreakHyphen" | "softHyphen"
                        if in_run =>
                    {
                        let text = if name == "t" {
                            literal(&mut reader)?
                        } else {
                            reader.read_to_end(tag.name()).map_err(|_| INVALID)?;
                            match name {
                                "tab" | "ptab" => "\t",
                                "br" | "cr" => "\n",
                                "noBreakHyphen" => "‑",
                                _ => "\u{ad}",
                            }
                            .to_owned()
                        };
                        let range = start..reader.buffer_position() as usize;
                        if fields.depth > 0 && !fields.safe_result {
                            changes.push((range, String::new()));
                        } else {
                            let tag = match name {
                                "t" | "noBreakHyphen" | "softHyphen" => {
                                    Some(TextTag::new(&tag, name)?)
                                }
                                _ => None,
                            };
                            run.push(Slot { text, range, tag });
                        }
                    }
                    "tbl" | "tr" | "tc" | "p" | "r" | "t" => return Err(INVALID.into()),
                    "hidden" if enabled(&tag) => hidden_row = true,
                    "vanish" | "webHidden" | "specVanish" if in_run && enabled(&tag) => {
                        hidden_run = true
                    }
                    "rStyle" | "pStyle" | "tblStyle"
                        if attribute(&tag, "val").is_some_and(|id| styles.contains(&id)) =>
                    {
                        match name {
                            "pStyle" => hidden_para = true,
                            "tblStyle" => hidden_table = true,
                            _ => hidden_run = true,
                        }
                    }
                    _ => {}
                }
            }
            Event::End(tag) if word && body => match tag.local_name().as_ref() {
                "r" => {
                    if hidden_run {
                        discard(run.drain(..), &mut changes);
                    } else {
                        paragraph.as_mut().ok_or(INVALID)?.append(&mut run);
                    }
                    in_run = false;
                }
                "p" => {
                    let value = paragraph.take().ok_or(INVALID)?;
                    if hidden_para {
                        discard(value, &mut changes);
                    } else if let Some(lines) = &mut cell {
                        lines.push(value);
                    } else {
                        // An issue now has its own visible number. Disable
                        // automatic numbering only for a whole rewritten list
                        // paragraph. Headings and mixed paragraphs keep theirs.
                        if let (Some(change), Some((target, edits))) = (numbering.take(), review) {
                            let key = (0, rows.len(), 0);
                            if edits
                                .get(&key)
                                .is_some_and(|spans| spans.iter().any(|s| issue_lines(&s.text)))
                                && target
                                    .first()
                                    .and_then(|t| t.get(rows.len()))
                                    .and_then(|r| r.first())
                                    .is_some_and(|text| issue_lines(text.trim()))
                            {
                                changes.push(change);
                            }
                        }
                        add_row(vec![value], rows, review, &mut changes)?;
                    }
                }
                "tc" => {
                    let lines = cell.take().ok_or(INVALID)?;
                    let cells = row.as_mut().ok_or(INVALID)?;
                    if cells.len() + cell_width > 1024 {
                        return Err(LIMIT.into());
                    }
                    let mut contents = Cell::new();
                    for (i, mut line) in lines.into_iter().enumerate() {
                        if i > 0 {
                            contents.push(Slot {
                                text: "\n".into(),
                                range: 0..0,
                                tag: None,
                            });
                        }
                        contents.append(&mut line);
                    }
                    cells.push(contents);
                    cells.resize_with(cells.len() + cell_width - 1, Cell::new);
                }
                "tr" => {
                    let cells = row.take().ok_or(INVALID)?;
                    if hidden_row {
                        discard(cells.into_iter().flatten(), &mut changes);
                    } else if !cells.is_empty() {
                        cells_left = cells_left.checked_sub(cells.len()).ok_or(LIMIT)?;
                        add_row(cells, rows, review, &mut changes)?;
                    }
                }
                "tbl" => table = false,
                "body" | "hdr" | "ftr" | "footnotes" | "endnotes" => body = false,
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
    }
    if !document || body || table || fields.depth != 0 || paragraph.is_some() {
        return Err(INVALID.into());
    }
    apply(xml, changes)
}

#[cfg(test)]
mod tests {
    use super::super::super::edits::{verify, Change};
    use super::*;

    #[test]
    fn merged_property_table_uses_logical_columns_and_keeps_layout() {
        let table = r#"<w:tbl>
            <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>
            <w:p><w:r><w:t>Назва військового майна</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>Сума</w:t></w:r></w:p></w:tc></w:tr>
            <w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>
            <w:tc><w:p><w:r><w:t>12</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>987,34</w:t></w:r></w:p></w:tc></w:tr>
            </w:tbl>"#;
        let xml = format!("{START}{table}{END}");
        let mut rows = Vec::new();
        parse(&xml, &HashSet::new(), &mut rows, None, &mut false).unwrap();
        assert_eq!(rows[0], ["Назва військового майна", "", "Сума"]);
        assert_eq!(rows[1], ["", "12", "987,34"]);
        let original = [rows];
        let mut reviewed = original.clone();
        reviewed[0][1][2] = "0,00".into();
        let edits = verify(
            &original,
            &reviewed,
            &[Change {
                s: 0,
                r: 1,
                c: 2,
                start: 0,
                end: 6,
                text: "0,00".into(),
            }],
            false,
        )
        .unwrap();
        let copy = parse(
            &xml,
            &HashSet::new(),
            &mut Vec::new(),
            Some((&reviewed, &edits)),
            &mut false,
        )
        .unwrap();
        assert_eq!(
            copy,
            xml.replace("<w:t>987,34", r#"<w:t xml:space="preserve">0,00"#)
        );
    }

    #[test]
    fn issue_lists_round_trip_as_word_breaks_with_current_styles_and_heading_numbers() {
        let ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
        let xml = format!(
            r#"{START}
            <w:p><w:pPr><w:numPr><w:numId w:val="6"/></w:numPr></w:pPr>
                <w:r><w:rPr><w:b/></w:rPr><w:t>ПРОБЛЕМНІ ПИТАННЯ:</w:t></w:r>
                <w:r><q:t xmlns:q="{ns}"> Рядок</q:t></w:r></w:p>
            <w:p><w:pPr><w:numPr><w:numId w:val="7"/></w:numPr><w:ind w:left="720"/></w:pPr>
                <w:r><w:rPr><w:i/></w:rPr><w:t>1) А 2) Б</w:t></w:r></w:p>
            <w:p><w:pPr><w:numPr><w:numId w:val="8"/></w:numPr></w:pPr>
                <w:r><w:t>ІНШІ ПИТАННЯ:</w:t></w:r></w:p>
            {END}"#
        );
        let src = package(&[
            ("[Content_Types].xml", TYPES),
            ("_rels/.rels", RELS),
            ("word/document.xml", &xml),
        ])
        .unwrap();
        let original = read(&src).unwrap().sheets;
        let mut reviewed = original.clone();
        reviewed[0][0][0] = "ПРОБЛЕМНІ ПИТАННЯ:\nПункт 1".into();
        reviewed[0][1][0] = "Пункт 2\nПункт 3".into();
        let change = |r: usize, prefix: &str, text: &str| Change {
            s: 0,
            r,
            c: 0,
            start: prefix.encode_utf16().count(),
            end: original[0][r][0].encode_utf16().count(),
            text: text.to_string(),
        };
        let changes = [
            change(0, "ПРОБЛЕМНІ ПИТАННЯ:", "\nПункт 1"),
            change(1, "", "Пункт 2\nПункт 3"),
        ];
        let edits = verify(&original, &reviewed, &changes, true).unwrap();
        let output = render_copy(&src, &original, &reviewed, &edits).unwrap();
        assert_eq!(read(&output).unwrap().sheets, reviewed);
        let mut archive = ZipArchive::new(Cursor::new(output)).unwrap();
        let mut body = String::new();
        archive
            .by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut body)
            .unwrap();
        assert!(body.contains("<w:br/>"));
        assert!(body.contains(&format!(r#"<q:br xmlns:q="{ns}"/>"#)));
        for id in ["0", "6", "8"] {
            assert!(body.contains(&format!(r#"<w:numId w:val="{id}"/>"#)));
        }
        assert!(!body.contains(r#"<w:numId w:val="7"/>"#));
        assert!(body.contains(r#"<w:ind w:left="720"/>"#));
        assert!(body.contains("<w:b/>") && body.contains("<w:i/>"));
    }
}
