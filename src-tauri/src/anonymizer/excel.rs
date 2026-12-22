//! Preserve original worksheet layout and styles. Review hidden data and
//! tab names alongside the visible cells, then patch only the selected text.
use super::{patch_runs, Content, Edits};
use std::ops::Range;
mod cells;
mod copy;
mod metadata;
mod prices;
pub(super) fn read(bytes: &[u8]) -> Result<Content, String> {
    copy::read(bytes)
}
pub(super) fn render_copy(
    bytes: &[u8],
    original: &[Sheet],
    reviewed: &[Sheet],
    edits: &Edits,
) -> Result<Vec<u8>, String> {
    copy::render_copy(bytes, original, reviewed, edits)
}
use crate::xlsx;
use quick_xml::{
    events::{BytesStart, Event},
    name::NamespaceResolver,
    reader::NsReader,
    XmlVersion,
};
use std::{
    collections::{HashMap, HashSet},
    io::{Cursor, Write},
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

type Sheet = Vec<Vec<String>>;
type Check<T> = Result<T, &'static str>;
type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;
const BAD: &str = "Не вдалося прочитати структуру XLSX. Перезбережіть таблицю у форматі XLSX.";
const LARGE: &str = "Завелика таблиця. Розділіть її на менші книги XLSX.";
const WRITE: &str = "Не вдалося створити копію XLSX.";
const SHEETS: usize = 64;
const ROWS: usize = 50_000;
const COLUMNS: usize = 1024;
const CELLS: usize = 500_000;
const TEXT: usize = 16 * 1024 * 1024;
const XML: usize = 20 * 1024 * 1024;

#[derive(Default)]
struct Budget {
    rows: usize,
    cells: usize,
    text: usize,
}

impl Budget {
    fn add(&mut self, rows: usize, cells: usize, text: usize) -> Check<()> {
        self.rows += rows;
        self.cells += cells;
        self.text += text;
        if self.rows > ROWS || self.cells > CELLS || self.text > TEXT || cells > COLUMNS {
            return Err(LARGE);
        }
        Ok(())
    }
}

// Match full element paths so phonetics, comments, custom extensions and
// other non-cell text never become part of a value.
enum Tag<'a> {
    Open(&'a BytesStart<'a>),
    Text(&'a str),
    Ignored,
    Close,
}

fn scan(xml: &str, root: &str, mut visit: impl FnMut(&str, Tag<'_>) -> Check<()>) -> Check<()> {
    walk(xml, root, |path, tag, _| visit(path, tag))
}

fn walk(
    xml: &str,
    root: &str,
    mut visit: impl FnMut(&str, Tag<'_>, Range<usize>) -> Check<()>,
) -> Check<()> {
    walk_resolved(xml, root, |path, tag, range, _| visit(path, tag, range))
}

fn walk_resolved(
    xml: &str,
    root: &str,
    mut visit: impl FnMut(&str, Tag<'_>, Range<usize>, &NamespaceResolver) -> Check<()>,
) -> Check<()> {
    let data = xml.trim_start_matches('\u{feff}');
    let offset = xml.len() - data.len();
    let mut reader = NsReader::from_str(data);
    reader.config_mut().expand_empty_elements = true;
    let mut path = String::new();
    let mut levels = Vec::new();
    let mut seen = false;
    loop {
        let start = reader.buffer_position() as usize + offset;
        let event = reader.read_event().map_err(|_| BAD)?;
        let range = start..reader.buffer_position() as usize + offset;
        let mut emit = |tag: Tag<'_>| visit(&path, tag, range.clone(), reader.resolver());
        match event {
            Event::Start(t) => {
                let name = t.local_name();
                let name = name.as_ref();
                if levels.len() >= 64 || name.len() > 240 || t.len() > 64 * 1024 {
                    return Err(LARGE);
                }
                levels.push(path.len());
                if path.is_empty() {
                    if seen || (!root.is_empty() && name != root) {
                        return Err(BAD);
                    }
                    seen = true;
                } else {
                    path.push('/');
                }
                path.push_str(name);
                visit(&path, Tag::Open(&t), range, reader.resolver())?;
            }
            Event::End(_) => {
                emit(Tag::Close)?;
                path.truncate(levels.pop().ok_or(BAD)?);
            }
            Event::Text(t) => emit(Tag::Text(&t.xml10_content()))?,
            Event::CData(t) => emit(Tag::Text(&t.xml10_content()))?,
            Event::GeneralRef(r) => {
                if r.len() > 16 {
                    return Err(BAD);
                }
                let encoded = format!("&{};", r.as_ref());
                let decoded = quick_xml::escape::unescape(&encoded).map_err(|_| BAD)?;
                emit(Tag::Text(&decoded))?;
            }
            Event::DocType(_) => return Err(BAD),
            Event::Comment(_) | Event::PI(_) => emit(Tag::Ignored)?,
            Event::Eof => break,
            _ => {}
        }
    }
    if !seen || !levels.is_empty() {
        return Err(BAD);
    }
    Ok(())
}

fn attr(t: &BytesStart<'_>, name: &str) -> Check<Option<String>> {
    let mut value = None;
    for (index, a) in t.attributes().with_checks(false).enumerate() {
        if index == 128 {
            return Err(LARGE);
        }
        let a = a.map_err(|_| BAD)?;
        if a.key.local_name().as_ref() == name {
            if value.is_some() {
                return Err(BAD);
            }
            value = Some(
                a.normalized_value(XmlVersion::Implicit1_0)
                    .map_err(|_| BAD)?
                    .into_owned(),
            );
        }
    }
    Ok(value)
}

fn number(t: &BytesStart<'_>, name: &str, fallback: usize) -> Check<usize> {
    match attr(t, name)? {
        Some(s) => s.parse().map_err(|_| BAD),
        None => Ok(fallback),
    }
}

fn part(zip: &mut Archive<'_>, path: &str) -> Check<String> {
    // A malformed relationship may itself contain sensitive text.
    xlsx::read_text(zip, path).map_err(|_| BAD)
}

fn worksheet_paths(zip: &mut Archive<'_>) -> Check<Vec<(String, String)>> {
    let mut targets = HashMap::new();
    scan(
        &part(zip, "xl/_rels/workbook.xml.rels")?,
        "Relationships",
        |path, tag| {
            if let ("Relationships/Relationship", Tag::Open(t)) = (path, tag) {
                if !attr(t, "Type")?.is_some_and(|s| s.ends_with("/worksheet")) {
                    return Ok(());
                }
                let id = attr(t, "Id")?.ok_or(BAD)?;
                let target = attr(t, "Target")?.ok_or(BAD)?;
                let target = target.strip_prefix('/').unwrap_or(&target);
                let target = target.strip_prefix("xl/").unwrap_or(target);
                if attr(t, "TargetMode")?.is_some_and(|s| s != "Internal")
                    || !target.starts_with("worksheets/")
                    || !target.ends_with(".xml")
                    || target.contains("..")
                    || target.contains([':', '\\'])
                    || target.len() > 1024
                    || targets.len() >= 512
                    || targets.insert(id, format!("xl/{target}")).is_some()
                {
                    return Err(BAD);
                }
            }
            Ok(())
        },
    )?;
    let mut paths = Vec::new();
    scan(&part(zip, "xl/workbook.xml")?, "workbook", |path, tag| {
        if let ("workbook/sheets/sheet", Tag::Open(t)) = (path, tag) {
            if paths.len() >= SHEETS {
                return Err(LARGE);
            }
            let target = targets.remove(&attr(t, "id")?.ok_or(BAD)?).ok_or(BAD)?;
            if paths.iter().any(|(path, _)| path == &target) {
                return Err(BAD);
            }
            paths.push((target, attr(t, "name")?.ok_or(BAD)?));
        }
        Ok(())
    })?;
    Ok(paths)
}

// Excel escapes UTF-16 code units as _xHHHH_. Decode once before matching
// sensitive text, even when the escape was split across rich text runs.
fn cell_text(raw: &str) -> Check<String> {
    if raw.len() > 4 * 32767 {
        return Err(LARGE);
    }
    let mut text = String::new();
    let mut rest = raw;
    while let Some(i) = rest.find("_x") {
        text.push_str(&rest[..i]);
        rest = &rest[i + 2..];
        if let Some(n) = rest
            .get(..5)
            .and_then(|s| s.strip_suffix('_'))
            .and_then(|s| u16::from_str_radix(s, 16).ok())
        {
            text.push(char::from_u32(n.into()).unwrap_or('\u{fffd}'));
            rest = &rest[5..];
        } else {
            text.push_str("_x");
        }
    }
    text.push_str(rest);
    text.retain(|c| !c.is_control() || matches!(c, '\t' | '\n' | '\r'));
    if text.encode_utf16().count() > 32767 {
        return Err(LARGE);
    }
    Ok(text)
}

fn shared_strings(zip: &mut Archive<'_>) -> Check<Vec<String>> {
    if zip.index_for_name("xl/sharedStrings.xml").is_none() {
        return Ok(Vec::new());
    }
    let mut strings = Vec::new();
    let mut raw = String::new();
    scan(&part(zip, "xl/sharedStrings.xml")?, "sst", |path, tag| {
        match (path, tag) {
            ("sst/si/t" | "sst/si/r/t", Tag::Text(t)) => raw.push_str(t),
            ("sst/si", Tag::Close) => {
                if strings.len() >= CELLS {
                    return Err(LARGE);
                }
                strings.push(cell_text(&raw)?);
                raw.clear();
            }
            _ => {}
        }
        Ok(())
    })?;
    Ok(strings)
}

fn address(s: &str) -> Check<(usize, usize)> {
    let s = s.strip_prefix('$').unwrap_or(s);
    let letters = s.bytes().take_while(u8::is_ascii_alphabetic).count();
    if !(1..=3).contains(&letters) {
        return Err(BAD);
    }
    let col = s[..letters].bytes().fold(0usize, |n, c| {
        n * 26 + usize::from(c.to_ascii_uppercase() - b'A' + 1)
    });
    let tail = &s[letters..];
    let row = tail
        .strip_prefix('$')
        .unwrap_or(tail)
        .parse()
        .map_err(|_| BAD)?;
    if !(1..=1_048_576).contains(&row) || col > 16_384 {
        return Err(BAD);
    }
    Ok((row, col))
}

#[derive(Default)]
struct Row {
    number: usize,
    column: usize,
    values: Vec<String>,
}
#[derive(Default)]
struct Cell {
    kind: String,
    skip: bool,
    value: String,
}

fn worksheet(
    xml: &str,
    strings: &[String],
    budget: &mut Budget,
    formulas: &mut bool,
) -> Check<Sheet> {
    let mut sheet = Sheet::new();
    let mut row = Row::default();
    let mut cell = Cell::default();
    let mut ranges = 0usize;
    let mut covered = Vec::new();
    scan(xml, "worksheet", |path, tag| {
        match (path, tag) {
            ("worksheet/sheetData/row", Tag::Open(t)) => {
                let n = number(t, "r", row.number + 1)?;
                if n <= row.number || n > 1_048_576 {
                    return Err(BAD);
                }
                row = Row {
                    number: n,
                    ..Default::default()
                };
            }
            ("worksheet/sheetData/row/c", Tag::Open(t)) => {
                let col = if let Some(s) = attr(t, "r")? {
                    let (n, c) = address(&s)?;
                    if n != row.number || c <= row.column {
                        return Err(BAD);
                    }
                    c
                } else {
                    row.column + 1
                };
                if col > 16_384 {
                    return Err(BAD);
                }
                row.column = col;
                cell = Cell {
                    kind: attr(t, "t")?.unwrap_or_default(),
                    skip: false,
                    value: String::new(),
                };
            }
            ("worksheet/sheetData/row/c/f", Tag::Open(t)) => {
                *formulas = true;
                cell.skip = true;
                // Other cells in an array formula may contain cached values
                // without their own formula element.
                if let Some(range) = attr(t, "ref")? {
                    covered.push((range, false));
                }
            }
            (
                "worksheet/sheetData/row/c/is/t" | "worksheet/sheetData/row/c/is/r/t",
                Tag::Text(t),
            ) if !cell.skip && cell.kind == "inlineStr" => cell.value.push_str(t),
            ("worksheet/sheetData/row/c/v", Tag::Text(t))
                if !cell.skip && cell.kind != "inlineStr" =>
            {
                cell.value.push_str(t)
            }
            ("worksheet/sheetData/row/c", Tag::Close) if !cell.skip && !cell.value.is_empty() => {
                let value = match cell.kind.as_str() {
                    "s" => {
                        let index: usize = cell.value.trim().parse().map_err(|_| BAD)?;
                        strings.get(index).ok_or(BAD)?.clone()
                    }
                    "inlineStr" | "str" | "n" | "b" | "d" | "" => cell_text(&cell.value)?,
                    "e" => cell_text(&cell.value)?,
                    _ => return Err(BAD),
                };
                if !value.is_empty() {
                    if row.column > COLUMNS || row.number > ROWS {
                        return Err(LARGE);
                    }
                    budget.add(0, row.column - row.values.len(), value.len())?;
                    row.values.resize_with(row.column - 1, String::new);
                    row.values.push(value);
                }
            }
            ("worksheet/sheetData/row", Tag::Close) if !row.values.is_empty() => {
                budget.add(row.number - sheet.len(), 0, 0)?;
                sheet.resize_with(row.number - 1, Vec::new);
                sheet.push(std::mem::take(&mut row.values));
            }
            ("worksheet/mergeCells/mergeCell", Tag::Open(t)) => {
                covered.push((attr(t, "ref")?.ok_or(BAD)?, true))
            }
            _ => {}
        }
        Ok(())
    })?;
    // Non-anchor cells of a merged range are invisible in Excel. Do not
    // export their storage, even if populated by another spreadsheet tool.
    for (range, keep_anchor) in covered {
        let (a, b) = range.split_once(':').unwrap_or((&range, &range));
        let (r, c) = address(a)?;
        let (last, end) = address(b)?;
        if r > last || c > end {
            return Err(BAD);
        }
        if r > sheet.len() || c > COLUMNS {
            continue;
        }
        let last = last.min(sheet.len());
        ranges += (last - r + 1) * (end.min(COLUMNS) - c + 1);
        if ranges > 4 * CELLS {
            return Err(LARGE);
        }
        for (offset, values) in sheet[r - 1..last].iter_mut().enumerate() {
            let start = c - 1 + usize::from(keep_anchor && offset == 0);
            let end = end.min(values.len());
            if start < end {
                values[start..end].iter_mut().for_each(String::clear);
            }
        }
    }
    for values in &mut sheet {
        while values.last().is_some_and(String::is_empty) {
            values.pop();
        }
    }
    while sheet.last().is_some_and(Vec::is_empty) {
        sheet.pop();
    }
    Ok(sheet)
}

#[cfg(test)]
mod tests {
    use super::super::Span;
    use super::*;
    const STYLES: &str =
        "<styleSheet><cellXfs count=\"1\"><xf numFmtId=\"0\"/></cellXfs></styleSheet>";

    fn fixture() -> Vec<u8> {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let parts = [
            (
                "xl/workbook.xml",
                r#"<workbook xmlns:r="urn:office"><sheets>
             <sheet name="PRIVATE1" r:id="c"/><sheet name="PRIVATE2" state="hidden" r:id="a"/>
             <sheet name="PRIVATE3" state="veryHidden" r:id="d"/><sheet name="PRIVATE4" r:id="b"/>
             </sheets><definedNames><definedName name="PRIVATE">PRIVATE</definedName></definedNames></workbook>"#,
            ),
            (
                "xl/_rels/workbook.xml.rels",
                r#"<Relationships>
             <Relationship Id="a" Type="urn:test/worksheet" Target="worksheets/1.xml"/>
             <Relationship Id="b" Type="urn:test/worksheet" Target="worksheets/2.xml"/>
             <Relationship Id="c" Type="urn:test/worksheet" Target="/xl/worksheets/3.xml"/>
             <Relationship Id="d" Type="urn:test/worksheet" Target="/xl/worksheets/4.xml"/>
             <Relationship Id="e" Type="urn:test/externalLink" TargetMode="External" Target="PRIVATE"/></Relationships>"#,
            ),
            (
                "xl/styles.xml",
                r#"<styleSheet><numFmts><numFmt numFmtId="164" formatCode=";;;"/></numFmts>
                <cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>"#,
            ),
            (
                "xl/sharedStrings.xml",
                r#"<x:sst xmlns:x="urn:sheet"><x:si><x:t>PRIVATE</x:t></x:si><x:si>
                <x:r><x:rPr><x:b/></x:rPr><x:t>При</x:t></x:r><x:r><x:rPr><x:i/></x:rPr><x:t>клад &#x407; &amp; Є</x:t></x:r>
                <x:rPh><x:t>PRIVATE</x:t></x:rPh></x:si><x:si><x:t>PRIVATE_UNUSED</x:t></x:si></x:sst>"#,
            ),
            (
                "xl/worksheets/1.xml",
                r#"<worksheet><sheetData><row><c t="s"><v>0</v></c></row></sheetData></worksheet>"#,
            ),
            (
                "xl/worksheets/2.xml",
                r#"<worksheet><sheetData><row><c t="s"><v>1</v></c></row></sheetData></worksheet>"#,
            ),
            (
                "xl/worksheets/3.xml",
                r#"<worksheet><cols><col min="2" max="2" hidden="1"/><col min="4" max="4" width="0"/></cols>
                <sheetData>
                  <row r="1"><c t="inlineStr"><is><r><t>П_</t></r><r><t>x0406_Б</t></r></is></c>
                     <c r="C1" t="str"><v>PRIVATE</v></c></row>
                  <row r="2" hidden="true"><c t="str"><v>PRIVATE</v></c></row>
                  <row r="3"><c t="s"><v>1</v></c><c t="s"><v>0</v></c>
                    <c r="C3" t="inlineStr"><is><t>Рядок&#10;2</t></is></c>
                    <c t="str"><v>PRIVATE</v></c>
                    <c t="str" s="1"><v>PRIVATE</v></c>
                    <c><f ref="F3:G3" t="array">PRIVATE</f><v>PRIVATE</v></c>
                    <c><v>PRIVATE</v></c>
                    <c r="AA3" t="n"><v>123</v></c></row>
                  <row r="4" ht="0"><c t="s"><v>0</v></c><c t="str"><f>IF(PRIVATE1!A1=&quot;PRIVATE&quot;,4,5)</f><v>PRIVATE_OLD</v></c></row>
                </sheetData>
                <mergeCells><mergeCell ref="A1:C1"/></mergeCells>
                <conditionalFormatting sqref="A1:C2"><cfRule type="expression" priority="1"><formula>C1&gt;2</formula></cfRule></conditionalFormatting>
                <headerFooter><oddHeader>&amp;LPRIVATE</oddHeader></headerFooter>
                </worksheet>"#,
            ),
            (
                "xl/worksheets/4.xml",
                r#"<worksheet><sheetData><row><c><v>PRIVATE</v></c></row></sheetData></worksheet>"#,
            ),
            (
                "xl/charts/chart1.xml",
                r#"<c:chartSpace xmlns:c="urn:c"><c:cat><c:strRef>
                           <c:f>'PRIVATE1'!$B$3</c:f><c:strCache><c:pt idx="0"><c:v>PRIVATE_CACHE</c:v></c:pt></c:strCache>
                         </c:strRef></c:cat></c:chartSpace>"#,
            ),
            ("docProps/core.xml", "PRIVATE"),
            ("xl/comments1.xml", "PRIVATE"),
            ("xl/embeddings/object.bin", "PRIVATE"),
        ];
        for (name, content) in parts {
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            zip.write_all(content.as_bytes()).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn zeroed_prices_remain_numeric_and_keep_format_and_formula() {
        let xml = r#"<worksheet><sheetData><row>
            <c r="A1" s="5" t="n"><v>746.39</v></c>
            <c r="B1" s="6"><v>255</v></c>
            <c r="C1" s="7"><f>A1+B1</f><v>1001.39</v></c>
            </row></sheetData></worksheet>"#;
        let original = [vec![vec!["746.39".into(), "255".into()]]];
        let reviewed = [vec![vec!["0.00".into(), "0".into()]]];
        let mut edits = Edits::new();
        for (i, end, text) in [(0, 6, "0.00"), (1, 3, "0")] {
            edits.insert(
                (0, 0, i),
                vec![Span {
                    start: 0,
                    end,
                    text: text.into(),
                }],
            );
        }
        let mut cells = cells::Apply::new(&original, &reviewed, &edits, 0);
        let output = cells.sheet(0, xml).unwrap();
        assert_eq!(
            output,
            xml.replace("746.39", "0.00")
                .replace("255", "0")
                .replace("<v>1001.39</v>", "")
        );
    }

    #[test]
    fn copy_reviews_hidden_values_preserves_styles_and_splits_shared_strings() {
        let source = fixture();
        let original = read(&source).unwrap().sheets;
        assert_eq!(original.len(), 5);
        assert_eq!(original[0][0], ["ПІБ"]);
        assert_eq!(original[0][1], ["PRIVATE"]);
        assert_eq!(
            &original[0][2][..3],
            ["Приклад Ї & Є", "PRIVATE", "Рядок\n2"]
        );
        assert_eq!(original[1][0], ["PRIVATE"]);
        assert_eq!(original[2][0], ["PRIVATE"]);
        assert_eq!(original[3][0], ["Приклад Ї & Є"]);
        assert_eq!(original[4][0], ["PRIVATE1"]);
        let mut reviewed = original.clone();
        let mut edits = Edits::new();
        for (s, table) in reviewed.iter_mut().enumerate() {
            for (r, row) in table.iter_mut().enumerate() {
                for (c, value) in row.iter_mut().enumerate() {
                    let (old, new) = match (s, r, c) {
                        (0, 2, 0) => ("Приклад", "Взірець"),
                        (0, 2, 26) => ("123", "00000"),
                        (0, 0, 0) => ("ПІБ", "=1+1 <&>"),
                        _ => ("PRIVATE", "TEST"),
                    };
                    if let Some(start) = value.find(old) {
                        edits.insert(
                            (s, r, c),
                            vec![Span {
                                start,
                                end: start + old.len(),
                                text: new.into(),
                            }],
                        );
                        *value = value.replacen(old, new, 1);
                    }
                }
            }
        }
        let result = render_copy(&source, &original, &reviewed, &edits).unwrap();
        let mut zip = ZipArchive::new(Cursor::new(result.as_slice())).unwrap();
        let mut old = ZipArchive::new(Cursor::new(source.as_slice())).unwrap();
        for name in zip.file_names().map(str::to_owned).collect::<Vec<_>>() {
            let xml = part(&mut zip, &name).unwrap();
            assert!(!xml.contains("PRIVATE"), "stale data in {name}");
        }
        assert_eq!(
            part(&mut zip, "xl/styles.xml"),
            part(&mut old, "xl/styles.xml")
        );
        let chart = part(&mut zip, "xl/charts/chart1.xml").unwrap();
        assert!(chart.contains("<c:v>TEST</c:v>"));
        assert!(chart.contains("TEST1"));
        let strings = part(&mut zip, "xl/sharedStrings.xml").unwrap();
        assert_eq!(strings.matches("<x:b/>").count(), 2);
        assert_eq!(strings.matches("<x:i/>").count(), 2);
        let workbook = part(&mut zip, "xl/workbook.xml").unwrap();
        assert!(workbook.contains(r#"state="veryHidden""#));
        let sheet = part(&mut zip, "xl/worksheets/3.xml").unwrap();
        assert!(sheet.contains(r#"<mergeCell ref="A1:C1"/>"#));
        assert!(sheet.contains(r#"<c t="str" s="1"><v>TEST</v>"#));
        assert!(sheet.contains("IF(&apos;TEST1&apos;!A1=&quot;TEST&quot;,4,5)"));
        assert!(sheet.contains("<formula>C1&gt;2</formula>"));
        assert!(sheet.contains(r#"<row r="4" ht="0">"#));
        assert!(!sheet.contains("<f>=1+1"));
        assert_eq!(read(&result).unwrap().sheets, reviewed);
    }

    #[test]
    fn cleaned_package_drops_revisions_authors_and_old_values() {
        let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
        archive.set_comment("PRIVATE archive comment");
        let parts = [
            (
                "[Content_Types].xml",
                r#"<Types><Default Extension="xml" ContentType="application/xml"/>
                <Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>
                <Override PartName="/xl/workbook.xml" ContentType="workbook"/>
                <Override PartName="/xl/revisions/revisionLog1.xml" ContentType="PRIVATE"/>
                <Override PartName="/xl/comments1.xml" ContentType="PRIVATE"/></Types>"#,
            ),
            (
                "xl/workbook.xml",
                r#"<workbook xmlns:r="urn:office"
                xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
                xmlns:x14ac="http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac"
                xmlns:history="http://schemas.microsoft.com/office/spreadsheetml/2014/revision"
                xmlns:other="http://schemas.microsoft.com/office/spreadsheetml/2015/revision2"
                mc:Ignorable="x14ac history other">
                <fileVersion appName="xl" lastEdited="7" rupBuild="PRIVATE"/>
                <history:revisionPtr revIDLastSave="PRIVATE" other:uidLastSave="PRIVATE"/>
                <bookViews><workbookView other:uid="PRIVATE" activeTab="0"/></bookViews>
                <sheets><sheet name="Аркуш" sheetId="1" r:id="rId1"/></sheets>
                <definedNames><definedName name="Value" comment="PRIVATE">Аркуш!$A$1</definedName></definedNames>
                <extLst><ext uri="history"><history:entry author="PRIVATE">PRIVATE</history:entry></ext></extLst>
                </workbook>"#,
            ),
            (
                "xl/_rels/workbook.xml.rels",
                r#"<Relationships>
                <Relationship Id="rId1" Type="urn:test/worksheet" Target="worksheets/sheet1.xml"/>
                <Relationship Id="rId2" Type="urn:test/revisionHeaders" Target="revisions/revisionHeaders.xml"/>
                <Relationship Id="rId3" Type="urn:test/person" Target="persons/person.xml"/>
                </Relationships>"#,
            ),
            (
                "xl/worksheets/sheet1.xml",
                r#"<worksheet xmlns:xr="http://schemas.microsoft.com/office/spreadsheetml/2014/revision" xr:uid="PRIVATE">
                <!-- PRIVATE --><cols><col min="1" max="1" width="24"/></cols>
                <sheetData><row r="1" ht="25"><c r="A1" s="0" cm="1" vm="2" t="s"><v>0</v></c>
                <c r="B1"><f>1+<!--PRIVATE-->2</f><v>PRIVATE</v></c></row></sheetData>
                <headerFooter><oddHeader>Звіт<!--PRIVATE--> A</oddHeader></headerFooter>
                <legacyDrawing xmlns:r="urn:office" r:id="rId8"/></worksheet>"#,
            ),
            (
                "xl/worksheets/_rels/sheet1.xml.rels",
                r#"<Relationships>
                <Relationship Id="rId8" Type="urn:test/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/>
                <Relationship Id="rId9" Type="urn:test/threadedComment" Target="../threadedComments/threadedComment1.xml"/>
                </Relationships>"#,
            ),
            (
                "xl/sharedStrings.xml",
                "<sst><si><t>Актуально</t></si><si><t>PRIVATE</t></si></sst>",
            ),
            ("xl/styles.xml", STYLES),
            ("xl/revisions/revisionLog1.xml", "PRIVATE"),
            ("xl/revisions/revisionHeaders.xml", "PRIVATE"),
            ("xl/revisions/userNames.xml", "PRIVATE"),
            ("xl/persons/person.xml", "PRIVATE"),
            ("xl/comments1.xml", "PRIVATE"),
            ("xl/threadedComments/threadedComment1.xml", "PRIVATE"),
            ("xl/drawings/vmlDrawing1.vml", "PRIVATE"),
            ("xl/metadata.xml", "PRIVATE"),
            ("docProps/custom.xml", "PRIVATE"),
            ("docProps/core.xml", "PRIVATE"),
        ];
        for (name, xml) in parts {
            archive
                .start_file(name, SimpleFileOptions::default())
                .unwrap();
            archive.write_all(xml.as_bytes()).unwrap();
        }
        let original = archive.finish().unwrap().into_inner();
        let sheets = read(&original).unwrap().sheets;
        assert_eq!(sheets[0][0], ["Актуально"]);
        assert!(!sheets
            .iter()
            .flatten()
            .flatten()
            .any(|s| s.contains("PRIVATE")));
        let cleaned = render_copy(&original, &sheets, &sheets, &Edits::new()).unwrap();
        let mut zip = ZipArchive::new(Cursor::new(cleaned.as_slice())).unwrap();
        assert!(zip.comment().is_empty());
        assert_eq!(zip.len(), 7);
        for name in zip.file_names().map(str::to_owned).collect::<Vec<_>>() {
            let xml = part(&mut zip, &name).unwrap();
            for stale in [
                "PRIVATE",
                "revision",
                "fileVersion",
                "vmlDrawing",
                "threadedComment",
                "legacyDrawing",
                " cm=",
                " vm=",
            ] {
                assert!(!xml.contains(stale), "{stale} in {name}");
            }
        }
        let workbook = part(&mut zip, "xl/workbook.xml").unwrap();
        assert!(workbook.contains(r#"mc:Ignorable="x14ac""#));
        assert!(workbook.contains(r#"<workbookView activeTab="0"/>"#));
        assert!(workbook.contains(r#"<definedName name="Value">Аркуш!$A$1</definedName>"#));
        let sheet = part(&mut zip, "xl/worksheets/sheet1.xml").unwrap();
        assert!(sheet.contains("<f>1+2</f>"));
        assert!(sheet.contains("<oddHeader>Звіт A</oddHeader>"));
        assert!(sheet.contains(r#"<row r="1" ht="25"><c r="A1" s="0" t="s">"#));
        assert_eq!(part(&mut zip, "xl/styles.xml").unwrap(), STYLES);
        assert_eq!(read(&cleaned).unwrap().sheets, sheets);
    }

    #[test]
    fn includes_native_bcs_helper_columns_in_review() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("worksheet.xlsx");
        let sheet = r#"<worksheet><cols><col min="17" max="35" hidden="1"/></cols><sheetData><row r="5">
            <c r="M5" t="inlineStr"><is><t>Тест</t></is></c>
            <c r="Q5" t="inlineStr"><is><t>PRIVATE</t></is></c></row></sheetData></worksheet>"#;
        xlsx::write_bcs_workbook(&path, sheet, STYLES, "<theme/>").unwrap();
        let bytes = std::fs::read(&path).unwrap();
        let book = read(&bytes).unwrap();
        let copy = render_copy(&bytes, &book.sheets, &book.sheets, &Edits::new()).unwrap();
        let mut old = ZipArchive::new(Cursor::new(bytes.as_slice())).unwrap();
        let mut zip = ZipArchive::new(Cursor::new(copy.as_slice())).unwrap();
        for name in old.file_names().map(str::to_owned).collect::<Vec<_>>() {
            assert_eq!(part(&mut zip, &name), part(&mut old, &name), "{name}");
        }
        assert_eq!(book.sheets[0][4][16], "PRIVATE");
        assert_eq!(book.sheets[0][4][12], "Тест");
    }

    #[test]
    fn rejects_duplicate_names_and_handles_unsafe_formulas() {
        let source = fixture();
        let original = read(&source).unwrap().sheets;
        let mut bad = original.clone();
        bad[4][1][0] = "private1".into();
        assert!(render_copy(&source, &original, &bad, &Edits::new()).is_err());
        let xml = r#"<worksheet><sheetData><row><c><f>WEBSERVICE(&quot;https://example.invalid/PRIVATE&quot;)</f></c>
            <c><f>SUM(A1:A4)</f></c></row></sheetData></worksheet>"#;
        let tabs = vec![];
        let mut review = metadata::Review::new(&tabs, None, &[]).unwrap();
        let xml = review.clean(xml, &[], None).unwrap();
        assert!(!xml.contains("PRIVATE"));
        assert!(xml.contains("SUM(A1:A4)"));
        assert!(review.removed);
    }

    #[test]
    fn rejects_oversized_coordinates_bad_index_and_custom_entities() {
        for fragment in [
            r#"<row r="1048576"><c r="A1048576"><v>42</v></c></row>"#,
            r#"<row r="1"><c r="XFD1"><v>42</v></c></row>"#,
            r#"<row r="1"><c r="A2"><v>42</v></c></row>"#,
            r#"<row r="1"><c r="A1" t="s"><v>5</v></c></row>"#,
            r#"<row><c><v>&unknown;</v></c></row>"#,
        ] {
            let xml = format!("<worksheet><sheetData>{fragment}</sheetData></worksheet>");
            assert!(worksheet(&xml, &[], &mut Budget::default(), &mut false).is_err());
        }
        assert!(scan("<!DOCTYPE sst><sst/>", "sst", |_, _| Ok(())).is_err());
    }
}
