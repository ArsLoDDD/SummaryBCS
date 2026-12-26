//! Standalone PBD rendering. The immutable RaportGen template is the source of layout.
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{Cursor, Read, Write},
    ops::Range,
    path::{Path, PathBuf},
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const TEMPLATE: &[u8] = include_bytes!("../resources/pbd-template.docx");
const MAX_INPUT_BYTES: usize = 8 * 1024 * 1024;
const MAX_TEXT_BYTES: usize = 1024 * 1024;
const MAX_RENDERED_XML_BYTES: usize = 32 * 1024 * 1024;
const BLOCK_KEYS: &[&str] = &[
    "force_composition",
    "positions",
    "enemy_actions",
    "assault_actions",
    "flight_operations",
    "command_duties",
    "guard_duties",
    "period_events",
    "next_tasks",
    "commissions",
    "fortification",
    "dzvin",
    "completeness",
    "equipment_losses_details",
    "ammunition_expenses",
    "problems",
    "other_issues",
];

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PbdDocument {
    #[serde(default)]
    pub values: BTreeMap<String, String>,
    #[serde(default)]
    pub shelling_rows: Vec<PbdShellingRow>,
    #[serde(default)]
    pub blocks: BTreeMap<String, Vec<PbdBlockLine>>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PbdShellingRow {
    pub time: String,
    pub shelling_type: String,
    pub target: String,
    pub direction: String,
    pub response: String,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PbdBlockLine {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub bold: bool,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub runs: Vec<PbdBlockRun>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PbdBlockRun {
    pub text: String,
    #[serde(default)]
    pub bold: bool,
}

fn marker_ranges(xml: &str) -> Vec<(Range<usize>, &str)> {
    let mut result = Vec::new();
    let mut cursor = 0;
    while let Some(start) = xml[cursor..].find("{{").map(|offset| cursor + offset) {
        let Some(end) = xml[start + 2..].find("}}").map(|offset| start + 2 + offset) else {
            break;
        };
        result.push((start..end + 2, &xml[start + 2..end]));
        cursor = end + 2;
    }
    result
}

fn validate_key(key: &str) -> Result<(), String> {
    if key.is_empty()
        || key.len() > 80
        || !key
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
    {
        return Err("Некоректний ключ поля підсумкового донесення.".into());
    }
    Ok(())
}

fn validate_text(text: &str, total: &mut usize) -> Result<(), String> {
    if text.len() > MAX_TEXT_BYTES
        || text.chars().any(|c| !matches!(c, '\t' | '\n' | '\r' | '\u{20}'..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..='\u{10ffff}'))
    {
        return Err("Поле ПБД завелике або містить недопустимі символи.".into());
    }
    *total = total
        .checked_add(text.len())
        .ok_or("Підсумкове донесення завелике.")?;
    if *total > MAX_INPUT_BYTES {
        return Err("Підсумкове донесення перевищує безпечний ліміт 8 МБ.".into());
    }
    Ok(())
}

fn validate_document(document: &PbdDocument, known: &HashSet<&str>) -> Result<(), String> {
    if document.values.len() > 256
        || document.blocks.len() > BLOCK_KEYS.len()
        || document.shelling_rows.len() > 1000
    {
        return Err("У підсумковому донесенні забагато полів або рядків.".into());
    }
    let mut total = 0;
    for (key, value) in &document.values {
        validate_key(key)?;
        if !known.contains(key.as_str()) || key == "shelling_rows" {
            return Err(format!("Невідоме поле ПБД: {key}."));
        }
        validate_text(key, &mut total)?;
        validate_text(value, &mut total)?;
    }
    let mut line_count = 0usize;
    let mut run_count = 0usize;
    for (key, lines) in &document.blocks {
        validate_key(key)?;
        if !BLOCK_KEYS.contains(&key.as_str()) || !known.contains(key.as_str()) {
            return Err(format!("Невідомий текстовий блок ПБД: {key}."));
        }
        line_count = line_count
            .checked_add(lines.len())
            .ok_or("Забагато абзаців ПБД.")?;
        if lines.len() > 5000 || line_count > 10_000 {
            return Err("У підсумковому донесенні забагато абзаців.".into());
        }
        validate_text(key, &mut total)?;
        for line in lines {
            run_count = run_count
                .checked_add(line.runs.len().max(1))
                .ok_or("Забагато фрагментів ПБД.")?;
            if line.runs.len() > 1000
                || run_count > 20_000
                || line
                    .kind
                    .as_deref()
                    .is_some_and(|kind| !matches!(kind, "paragraph" | "item" | "continuation"))
            {
                return Err("Некоректна структура абзацу ПБД.".into());
            }
            validate_text(&line.text, &mut total)?;
            for run in &line.runs {
                validate_text(&run.text, &mut total)?;
            }
        }
    }
    for row in &document.shelling_rows {
        for text in [
            &row.time,
            &row.shelling_type,
            &row.target,
            &row.direction,
            &row.response,
        ] {
            validate_text(text, &mut total)?;
        }
    }
    Ok(())
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn inline_text(text: &str) -> String {
    escape(text)
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\n', "</w:t><w:br/><w:t xml:space=\"preserve\">")
        .replace('\t', "</w:t><w:tab/><w:t xml:space=\"preserve\">")
}

fn xml_element(source: &str, tag: &str) -> Option<String> {
    let range = xml_element_ranges(source, tag).into_iter().next()?;
    Some(source[range].to_string())
}

fn xml_element_ranges(source: &str, tag: &str) -> Vec<Range<usize>> {
    let plain = format!("<{tag}>");
    let attributed = format!("<{tag} ");
    let closing = format!("</{tag}>");
    let mut ranges = Vec::new();
    let mut offset = 0;
    while offset < source.len() {
        let Some(start) = [
            source[offset..].find(&plain),
            source[offset..].find(&attributed),
        ]
        .into_iter()
        .flatten()
        .min()
        .map(|relative| offset + relative) else {
            break;
        };
        let Some(opening_end) = source[start..]
            .find('>')
            .map(|relative| start + relative + 1)
        else {
            break;
        };
        let end = if source[start..opening_end].ends_with("/>") {
            opening_end
        } else if let Some(relative) = source[opening_end..].find(&closing) {
            opening_end + relative + closing.len()
        } else {
            break;
        };
        ranges.push(start..end);
        offset = end;
    }
    ranges
}

fn containing_element(xml: &str, marker: usize, tag: &str) -> Result<Range<usize>, String> {
    let start = [
        xml[..marker].rfind(&format!("<{tag}>")),
        xml[..marker].rfind(&format!("<{tag} ")),
    ]
    .into_iter()
    .flatten()
    .max()
    .ok_or_else(|| format!("У шаблоні ПБД відсутній елемент {tag}."))?;
    let closing = format!("</{tag}>");
    let end = marker
        + xml[marker..]
            .find(&closing)
            .ok_or("Некоректна структура шаблону ПБД.")?
        + closing.len();
    Ok(start..end)
}

fn replace_or_append_xml_element(properties: &str, tag: &str, replacement: &str) -> String {
    if let Some(existing) = xml_element(properties, tag) {
        return properties.replacen(&existing, replacement, 1);
    }
    if properties.ends_with("/>") {
        let root_end = properties[1..]
            .find([' ', '/', '>'])
            .map(|index| index + 1)
            .unwrap_or(properties.len() - 2);
        let root_tag = &properties[1..root_end];
        return format!(
            "{}>{replacement}</{root_tag}>",
            properties.trim_end_matches("/>")
        );
    }
    properties.rfind("</").map_or_else(
        || properties.to_string(),
        |closing_start| {
            format!(
                "{}{replacement}{}",
                &properties[..closing_start],
                &properties[closing_start..]
            )
        },
    )
}

fn marker_run_properties(paragraph: &str, marker: &str) -> Option<String> {
    let position = paragraph.find(marker)?;
    let range = containing_element(paragraph, position, "w:r").ok()?;
    xml_element(&paragraph[range], "w:rPr")
}

fn with_row_height(row: &str, height: u32) -> String {
    let replacement = format!("<w:trHeight w:val=\"{height}\" w:hRule=\"atLeast\"/>");
    if let Some(existing) = xml_element(row, "w:trHeight") {
        return row.replacen(&existing, &replacement, 1);
    }
    if let Some(properties) = xml_element(row, "w:trPr") {
        return row.replacen(
            &properties,
            &replace_or_append_xml_element(&properties, "w:trHeight", &replacement),
            1,
        );
    }
    row.replacen(
        "<w:tr>",
        &format!("<w:tr><w:trPr>{replacement}</w:trPr>"),
        1,
    )
}

fn stabilize_equipment_section(xml: &mut String) -> Result<(), String> {
    // The source put an empty spacer and a section-break paragraph AFTER the
    // 6.2 heading. If the heading ended a page, that produced a blank page.
    // Move the unchanged section break before its heading so both the heading
    // and the first equipment-loss paragraph start in the new section.
    let heading_position = xml
        .find("6.2. ВТРАТИ ОВТ")
        .ok_or("У шаблоні ПБД відсутній розділ втрат ОВТ.")?;
    let heading_range = containing_element(xml, heading_position, "w:p")?;
    let section_position = heading_range.end
        + xml[heading_range.end..]
            .find("<w:sectPr>")
            .ok_or("У шаблоні ПБД відсутній розрив секції перед втратами ОВТ.")?;
    let section_range = containing_element(xml, section_position, "w:p")?;
    let spacers = &xml[heading_range.end..section_range.start];
    if xml_element_ranges(spacers, "w:p")
        .iter()
        .any(|range| !xml_element_ranges(&spacers[range.clone()], "w:r").is_empty())
        || !xml_element_ranges(&xml[section_range.clone()], "w:r").is_empty()
    {
        return Err("Неочікуваний вміст біля розриву секції ПБД; текст не видалено.".into());
    }
    let heading = &xml[heading_range.clone()];
    let properties = xml_element(heading, "w:pPr").unwrap_or_else(|| "<w:pPr></w:pPr>".into());
    let kept_properties = replace_or_append_xml_element(&properties, "w:keepNext", "<w:keepNext/>");
    let kept_heading = if xml_element(heading, "w:pPr").is_some() {
        heading.replacen(&properties, &kept_properties, 1)
    } else {
        heading.replacen("<w:p>", &format!("<w:p>{kept_properties}"), 1)
    };
    let replacement = format!("{}{kept_heading}", &xml[section_range.clone()]);
    xml.replace_range(heading_range.start..section_range.end, &replacement);
    Ok(())
}

// Both forms use an A4 text width of 9,632 twips. Anchor one auto-height
// paragraph to the lower margin even in readers that ignore section vAlign.
pub(crate) const IMPRINT_FRAME: &str = r#"<w:framePr w:w="9632" w:hRule="auto" w:wrap="notBeside" w:vAnchor="margin" w:hAnchor="margin" w:xAlign="left" w:yAlign="bottom" w:vSpace="0" w:hSpace="0"/>"#;
const IMPRINT_STYLE: &str = r#"<w:style w:type="paragraph" w:styleId="PbdImprint"><w:name w:val="PBD Imprint"/><w:basedOn w:val="Normal.0"/><w:pPr><w:keepLines/></w:pPr></w:style>"#;

fn stabilize_imprint(xml: &mut String) -> Result<(), String> {
    // Work on the trusted template, before any user text has been inserted.
    let start = xml
        .rfind(">Надруковано")
        .ok_or("У шаблоні ПБД відсутні вихідні дані.")?;
    let first = containing_element(xml, start, "w:p")?;
    let date = xml[..first.start]
        .rfind("{{report_date}}")
        .ok_or("У шаблоні ПБД відсутня дата підпису.")?;
    let signed = containing_element(xml, date, "w:p")?;
    let spacers = &xml[signed.end..first.start];
    if spacers.contains("<w:sectPr") || !xml_element_ranges(spacers, "w:r").is_empty() {
        return Err("Неочікуваний вміст перед вихідними даними ПБД; текст не видалено.".into());
    }
    // Close the original section on the signed date itself, so neither a
    // spacer nor a second page break can end up on an intermediate sheet.
    let section = xml_element_ranges(xml, "w:sectPr")
        .pop()
        .filter(|range| range.start > first.end)
        .ok_or("У шаблоні ПБД відсутній кінець секції.")?;
    let original = &xml[section.clone()];
    let size = xml_element(original, "w:pgSz").ok_or("Не знайдено розмір аркуша ПБД.")?;
    let margins = xml_element(original, "w:pgMar").ok_or("Не знайдено поля аркуша ПБД.")?;
    let end_props = xml[signed.clone()]
        .rfind("</w:pPr>")
        .ok_or("Не знайдено параметри дати підпису ПБД.")?;
    let mut result = xml[signed.clone()].to_owned();
    result.insert_str(end_props, original);

    // A separate frame for every line can scatter them across multiple
    // sheets. Preserve the original formatted runs and use soft breaks.
    let block = &xml[first.start..section.start];
    let paragraphs = xml_element_ranges(block, "w:p");
    if paragraphs.len() != 6 {
        return Err("У шаблоні ПБД очікується шість рядків вихідних даних.".into());
    }
    result.push_str(r#"<w:p><w:pPr><w:pStyle w:val="PbdImprint"/><w:keepLines/>"#);
    result.push_str(IMPRINT_FRAME);
    result.push_str(r#"<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="left"/><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:pPr>"#);
    for (i, range) in paragraphs.into_iter().enumerate() {
        if i > 0 {
            result.push_str(r#"<w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:br/></w:r>"#);
        }
        let runs = block[range]
            .split_once("</w:pPr>")
            .and_then(|(_, body)| body.strip_suffix("</w:p>"))
            .ok_or("Пошкоджено формат рядка вихідних даних ПБД.")?;
        result.push_str(runs);
    }
    result.push_str(r#"</w:p><w:sectPr><w:type w:val="nextPage"/>"#);
    result.push_str(&size);
    result.push_str(&margins);
    result.push_str(r#"<w:vAlign w:val="bottom"/><w:titlePg/></w:sectPr>"#);
    xml.replace_range(signed.start..section.end, &result);
    Ok(())
}

fn stabilize_signer_layout(xml: &mut String) -> Result<(), String> {
    // A borderless fixed-width table has the same alignment in Word and preview.
    const WIDTH: u32 = 9632;
    const HALF: u32 = WIDTH / 2;
    let marker = "{{signer_rank}}";
    let position = xml
        .find(marker)
        .ok_or("У шаблоні ПБД відсутній підписант.")?;
    let range = containing_element(xml, position, "w:p")?;
    let paragraph = &xml[range.clone()];
    let mut properties = xml_element(paragraph, "w:pPr").unwrap_or_else(|| "<w:pPr><w:pStyle w:val=\"Normal.0\"/><w:spacing w:line=\"240\" w:lineRule=\"auto\"/></w:pPr>".into());
    if let Some(tabs) = xml_element(&properties, "w:tabs") {
        properties = properties.replacen(&tabs, "", 1);
    }
    properties = replace_or_append_xml_element(
        &properties,
        "w:ind",
        "<w:ind w:left=\"0\" w:right=\"0\" w:firstLine=\"0\"/>",
    );
    let left = replace_or_append_xml_element(&properties, "w:jc", "<w:jc w:val=\"left\"/>");
    let right = replace_or_append_xml_element(&properties, "w:jc", "<w:jc w:val=\"right\"/>");
    let run = marker_run_properties(paragraph, marker).unwrap_or_default();
    let replacement = format!(
        "<w:tbl><w:tblPr><w:tblW w:w=\"{WIDTH}\" w:type=\"dxa\"/><w:jc w:val=\"left\"/><w:tblInd w:w=\"0\" w:type=\"dxa\"/><w:tblBorders><w:top w:val=\"nil\"/><w:left w:val=\"nil\"/><w:bottom w:val=\"nil\"/><w:right w:val=\"nil\"/><w:insideH w:val=\"nil\"/><w:insideV w:val=\"nil\"/></w:tblBorders><w:tblLayout w:type=\"fixed\"/><w:tblCellMar><w:top w:w=\"0\" w:type=\"dxa\"/><w:left w:w=\"0\" w:type=\"dxa\"/><w:bottom w:w=\"0\" w:type=\"dxa\"/><w:right w:w=\"0\" w:type=\"dxa\"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w=\"{HALF}\"/><w:gridCol w:w=\"{HALF}\"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcW w:w=\"{HALF}\" w:type=\"dxa\"/><w:vAlign w:val=\"center\"/></w:tcPr><w:p>{left}<w:r>{run}<w:t xml:space=\"preserve\">{{{{signer_rank}}}}</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:tcW w:w=\"{HALF}\" w:type=\"dxa\"/><w:vAlign w:val=\"center\"/></w:tcPr><w:p>{right}<w:r>{run}<w:t xml:space=\"preserve\">{{{{signer_given_name}}}} {{{{signer_surname}}}}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"
    );
    xml.replace_range(range, &replacement);
    Ok(())
}

fn block_run(text: &str, bold: bool, properties: Option<&str>) -> String {
    let mut properties = properties.unwrap_or("<w:rPr></w:rPr>").to_string();
    properties = replace_or_append_xml_element(
        &properties,
        "w:b",
        if bold {
            "<w:b w:val=\"1\"/>"
        } else {
            "<w:b w:val=\"0\"/>"
        },
    );
    properties = replace_or_append_xml_element(
        &properties,
        "w:bCs",
        if bold {
            "<w:bCs w:val=\"1\"/>"
        } else {
            "<w:bCs w:val=\"0\"/>"
        },
    );
    format!(
        "<w:r>{properties}<w:t xml:space=\"preserve\">{}</w:t></w:r>",
        inline_text(text)
    )
}

fn block_paragraph(
    line: &PbdBlockLine,
    marker_properties: &str,
    run_properties: Option<&str>,
) -> String {
    let indent = match line.kind.as_deref() {
        Some("item") => Some("<w:ind w:left=\"709\" w:hanging=\"283\"/>"),
        Some("continuation") => Some("<w:ind w:left=\"709\"/>"),
        _ => None,
    };
    let mut properties = indent.map_or_else(
        || marker_properties.to_string(),
        |value| replace_or_append_xml_element(marker_properties, "w:ind", value),
    );
    // Keep a generated BRO/sector caption with its first crew paragraph, but do
    // not chain participant rows or unrelated bold narrative across pages.
    let contextual_heading = line.bold
        && matches!(line.kind.as_deref(), None | Some("paragraph"))
        && (line.text.starts_with("У межах БРО ")
            || line.text.starts_with("У межах смуги оборони "))
        && line.text.ends_with(':')
        && !line.text.contains(['\n', '\r']);
    if contextual_heading {
        properties = replace_or_append_xml_element(&properties, "w:keepNext", "<w:keepNext/>");
    }
    let runs = if line.runs.is_empty() {
        block_run(&line.text, line.bold, run_properties)
    } else {
        line.runs
            .iter()
            .map(|run| block_run(&run.text, run.bold, run_properties))
            .collect()
    };
    format!("<w:p>{properties}{runs}</w:p>")
}

fn replace_first_text(source: &str, value: &str) -> Result<String, String> {
    let range = xml_element_ranges(source, "w:t")
        .into_iter()
        .next()
        .ok_or("У таблиці ПБД відсутній текст.")?;
    let opening_end = range.start
        + source[range.clone()]
            .find('>')
            .ok_or("Некоректна комірка ПБД.")?
        + 1;
    let closing_start = range.end - "</w:t>".len();
    let mut result = source.to_string();
    result.replace_range(opening_end..closing_start, &inline_text(value));
    Ok(result)
}

fn shelling_row(
    exemplar: &str,
    index: usize,
    row: Option<&PbdShellingRow>,
) -> Result<String, String> {
    let values = row
        .map(|row| {
            vec![
                index.to_string(),
                row.time.clone(),
                row.shelling_type.clone(),
                row.target.clone(),
                row.direction.clone(),
                row.response.clone(),
            ]
        })
        .unwrap_or_else(|| vec!["-".into(); 6]);
    let mut result = with_row_height(exemplar, 402);
    let cells = xml_element_ranges(&result, "w:tc");
    if cells.len() != 6 {
        return Err("Некоректний зразок таблиці обстрілів ПБД.".into());
    }
    for (range, text) in cells.into_iter().zip(values).rev() {
        let replacement = replace_first_text(
            &result[range.clone()],
            if text.trim().is_empty() { "-" } else { &text },
        )?;
        result.replace_range(range, &replacement);
    }
    Ok(result)
}

fn apply_replacements(
    xml: &str,
    mut replacements: Vec<(Range<usize>, String)>,
) -> Result<String, String> {
    replacements.sort_by_key(|(range, _)| range.start);
    let mut result = String::new();
    let mut cursor = 0;
    for (range, text) in replacements {
        if range.start < cursor || range.end > xml.len() {
            return Err("Перетин блоків у шаблоні підсумкового донесення.".into());
        }
        result.push_str(&xml[cursor..range.start]);
        result.push_str(&text);
        if result.len() > MAX_RENDERED_XML_BYTES {
            return Err("Сформований документ ПБД завеликий.".into());
        }
        cursor = range.end;
    }
    result.push_str(&xml[cursor..]);
    if result.len() > MAX_RENDERED_XML_BYTES {
        return Err("Сформований документ ПБД завеликий.".into());
    }
    Ok(result)
}

fn with_planning_recipient(xml: &str) -> Result<String, String> {
    const PREVIOUS: &str = "(через групу бойового управління штабу)";
    const CURRENT: &str = "(через групу планування штабу)";
    let mut replacements = Vec::new();
    for paragraph_range in xml_element_ranges(xml, "w:p") {
        let paragraph = &xml[paragraph_range.clone()];
        let mut text = String::new();
        let mut nodes = Vec::new();
        for range in xml_element_ranges(paragraph, "w:t") {
            let element = &paragraph[range.clone()];
            let Some(opening_end) = element.find('>') else {
                continue;
            };
            let Some(closing_start) = element.rfind("</w:t>") else {
                continue;
            };
            let content = range.start + opening_end + 1..range.start + closing_start;
            let start = text.len();
            text.push_str(&paragraph[content.clone()]);
            nodes.push((start..text.len(), content));
        }
        // Only the template's recipient paragraph is amended. Inserted user
        // text and other paragraphs must retain their literal contents.
        if !text.contains("{{recipient}}") {
            continue;
        }
        for (start, _) in text.match_indices(PREVIOUS) {
            let end = start + PREVIOUS.len();
            for (logical, content) in &nodes {
                let from = start.max(logical.start);
                let to = end.min(logical.end);
                if from >= to {
                    continue;
                }
                let range = paragraph_range.start + content.start + from - logical.start
                    ..paragraph_range.start + content.start + to - logical.start;
                let replacement = if from == start {
                    escape(CURRENT)
                } else {
                    String::new()
                };
                replacements.push((range, replacement));
            }
        }
    }
    apply_replacements(xml, replacements)
}

fn document_xml(mut xml: String, document: &PbdDocument) -> Result<String, String> {
    // Amend only generated XML, preserving the checked-in layout source.
    xml = with_planning_recipient(&xml)?;
    stabilize_equipment_section(&mut xml)?;
    stabilize_signer_layout(&mut xml)?;
    stabilize_imprint(&mut xml)?;
    if document
        .values
        .get("arm_number")
        .is_some_and(|value| !value.is_empty() && value.bytes().all(|b| b == b'_'))
    {
        xml = xml.replacen("АРМ № {{arm_number}}", "АРМ №{{arm_number}}", 1);
    }
    let mut replacements = Vec::<(Range<usize>, String)>::new();
    let shelling_position = xml
        .find("{{shelling_rows}}")
        .ok_or("У шаблоні ПБД відсутня таблиця обстрілів.")?;
    let row_range = containing_element(&xml, shelling_position, "w:tr")?;
    let header_position = xml[..row_range.start]
        .rfind("<w:tr>")
        .ok_or("У таблиці обстрілів відсутня шапка.")?;
    let header_range = containing_element(&xml, header_position + "<w:tr>".len(), "w:tr")?;
    replacements.push((
        header_range.clone(),
        with_row_height(&xml[header_range], 1278),
    ));
    let exemplar = &xml[row_range.clone()];
    let shelling_rows = if document.shelling_rows.is_empty() {
        shelling_row(exemplar, 0, None)?
    } else {
        document
            .shelling_rows
            .iter()
            .enumerate()
            .map(|(index, row)| shelling_row(exemplar, index + 1, Some(row)))
            .collect::<Result<String, String>>()?
    };
    replacements.push((row_range, shelling_rows));
    for (key, lines) in &document.blocks {
        let marker = format!("{{{{{key}}}}}");
        let position = xml
            .find(&marker)
            .ok_or_else(|| format!("У шаблоні відсутній блок {key}."))?;
        let range = containing_element(&xml, position, "w:p")?;
        let paragraph = &xml[range.clone()];
        let properties = xml_element(paragraph, "w:pPr").unwrap_or_else(|| "<w:pPr><w:pStyle w:val=\"Normal.0\"/><w:spacing w:line=\"240\" w:lineRule=\"auto\"/><w:ind w:firstLine=\"709\"/></w:pPr>".into());
        let run = marker_run_properties(paragraph, &marker);
        let text = if lines.is_empty() {
            block_paragraph(&PbdBlockLine::default(), &properties, run.as_deref())
        } else {
            lines
                .iter()
                .map(|line| block_paragraph(line, &properties, run.as_deref()))
                .collect()
        };
        replacements.push((range, text));
    }
    // Plan all spans against the original XML. Inserted user text is never
    // reinterpreted as a template marker, XML element, or another replacement.
    for (range, key) in marker_ranges(&xml) {
        if replacements
            .iter()
            .any(|(block, _)| range.start >= block.start && range.end <= block.end)
        {
            continue;
        }
        replacements.push((
            range,
            inline_text(document.values.get(key).map(String::as_str).unwrap_or("")),
        ));
    }
    apply_replacements(&xml, replacements)
}

fn word_attribute<'a>(element: &'a str, name: &str) -> Option<&'a str> {
    let mut rest = &element[element.find(char::is_whitespace)?..];
    loop {
        rest = rest.trim_start();
        let end = rest.find(|c: char| c.is_whitespace() || c == '=')?;
        let attribute = &rest[..end];
        rest = rest[end..].trim_start().strip_prefix('=')?.trim_start();
        let quote = rest.chars().next()?;
        if !matches!(quote, '\'' | '"') {
            return None;
        }
        rest = &rest[1..];
        let end = rest.find(quote)?;
        if attribute == name {
            return Some(&rest[..end]);
        }
        rest = &rest[end + 1..];
    }
}

/// Remove only editorial yellow marks. Do not serialize/reformat the XML:
/// headers, field codes, colors, other shading and all surrounding bytes stay intact.
fn without_yellow_marking(xml: &str) -> String {
    let mut ranges = Vec::new();
    for (tag, attribute, yellow) in [
        ("w:highlight", "w:val", "yellow"),
        ("w:shd", "w:fill", "FFFF00"),
    ] {
        let opening = format!("<{tag}");
        for (start, _) in xml.match_indices(&opening) {
            let after_name = start + opening.len();
            if !xml[after_name..].starts_with(|c: char| c.is_whitespace() || c == '/' || c == '>') {
                continue;
            }
            let Some(opening_end) = xml[after_name..]
                .find('>')
                .map(|offset| after_name + offset + 1)
            else {
                continue;
            };
            let element = &xml[start..opening_end];
            if !word_attribute(element, attribute)
                .is_some_and(|value| value.eq_ignore_ascii_case(yellow))
            {
                continue;
            }
            let end = if element.trim_end_matches('>').trim_end().ends_with('/') {
                opening_end
            } else {
                let closing = format!("</{tag}>");
                let Some(offset) = xml[opening_end..].find(&closing) else {
                    continue;
                };
                opening_end + offset + closing.len()
            };
            ranges.push(start..end);
        }
    }
    ranges.sort_unstable_by_key(|range| range.start);
    let mut result = String::with_capacity(xml.len());
    let mut cursor = 0;
    for range in ranges {
        if range.start < cursor {
            continue;
        }
        result.push_str(&xml[cursor..range.start]);
        cursor = range.end;
    }
    result.push_str(&xml[cursor..]);
    result
}

fn render_template(template: &[u8], document: PbdDocument) -> Result<Vec<u8>, String> {
    let mut source =
        ZipArchive::new(Cursor::new(template)).map_err(|_| "Пошкоджений вбудований шаблон ПБД.")?;
    let mut body = String::new();
    source
        .by_name("word/document.xml")
        .map_err(|_| "У шаблоні ПБД немає документа.")?
        .read_to_string(&mut body)
        .map_err(|_| "Не вдалося прочитати шаблон ПБД.")?;
    let keys: HashSet<_> = marker_ranges(&body)
        .into_iter()
        .map(|(_, key)| key)
        .collect();
    validate_document(&document, &keys)?;
    let rendered = without_yellow_marking(&document_xml(body, &document)?);
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..source.len() {
        let mut entry = source
            .by_index(index)
            .map_err(|_| "Не вдалося прочитати частину шаблону ПБД.")?;
        let name = entry.name().to_string();
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        if entry.is_dir() {
            writer
                .add_directory(name, options)
                .map_err(|_| "Не вдалося сформувати ПБД.")?;
            continue;
        }
        writer
            .start_file(&name, options)
            .map_err(|_| "Не вдалося сформувати ПБД.")?;
        if name == "word/document.xml" {
            writer
                .write_all(rendered.as_bytes())
                .map_err(|_| "Не вдалося сформувати текст ПБД.")?;
        } else {
            let mut bytes = Vec::new();
            entry
                .read_to_end(&mut bytes)
                .map_err(|_| "Не вдалося прочитати частину шаблону ПБД.")?;
            if name.starts_with("word/") && name.ends_with(".xml") {
                let xml = String::from_utf8(bytes)
                    .map_err(|_| "Не вдалося прочитати XML-частину шаблону ПБД.")?;
                let mut xml = without_yellow_marking(&xml);
                if name == "word/styles.xml" {
                    let end = xml
                        .rfind("</w:styles>")
                        .ok_or("Неправильні стилі шаблону ПБД.")?;
                    xml.insert_str(end, IMPRINT_STYLE);
                }
                bytes = xml.into_bytes();
            }
            writer
                .write_all(&bytes)
                .map_err(|_| "Не вдалося сформувати ПБД.")?;
        }
    }
    writer
        .finish()
        .map(|file| file.into_inner())
        .map_err(|_| "Не вдалося завершити ПБД.".into())
}

pub fn render_document(document: PbdDocument) -> Result<Vec<u8>, String> {
    render_template(TEMPLATE, document)
}

fn validate_output(path: &Path) -> Result<(), String> {
    if path.as_os_str().len() > 4096
        || path
            .extension()
            .and_then(|s| s.to_str())
            .is_none_or(|s| !s.eq_ignore_ascii_case("docx"))
        || path.file_name().is_none()
    {
        return Err("Підсумкове донесення потрібно зберегти у форматі DOCX.".into());
    }
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_file() {
                return Err("Оберіть звичайний DOCX-файл, не посилання чи папку.".into());
            }
            // Both the original RaportGen resource and the embedded copy have
            // these exact bytes; neither source template may be overwritten.
            if metadata.len() == TEMPLATE.len() as u64 {
                let mut contents = Vec::new();
                File::open(path)
                    .map_err(|_| "Не вдалося перевірити обраний DOCX.")?
                    .take(TEMPLATE.len() as u64 + 1)
                    .read_to_end(&mut contents)
                    .map_err(|_| "Не вдалося перевірити обраний DOCX.")?;
                if contents == TEMPLATE {
                    return Err("Не можна перезаписати вихідний шаблон ПБД.".into());
                }
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Не вдалося перевірити шлях збереження ПБД.".into()),
    }
    Ok(())
}

struct StagingFile {
    path: PathBuf,
    file: Option<File>,
}
impl Drop for StagingFile {
    fn drop(&mut self) {
        // Windows cannot remove a still-open file. Close it before cleanup,
        // including early write/sync errors and unwinding.
        self.file.take();
        let _ = fs::remove_file(&self.path);
    }
}

pub fn export_document(document: PbdDocument, output_path: String) -> Result<String, String> {
    let output = PathBuf::from(&output_path);
    validate_output(&output)?;
    let bytes = render_document(document)?;
    let parent = output
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut random = [0u8; 16];
    getrandom::getrandom(&mut random).map_err(|_| "Не вдалося підготувати збереження ПБД.")?;
    let temporary = parent.join(format!(".pbd-export-{:x}.tmp", u128::from_le_bytes(random)));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options
        .open(&temporary)
        .map_err(|_| "Не вдалося створити ПБД у вибраній папці.")?;
    let mut staging = StagingFile {
        path: temporary,
        file: Some(file),
    };
    let file = staging
        .file
        .as_mut()
        .ok_or("Не вдалося підготувати файл ПБД.")?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "Не вдалося завершити запис ПБД.")?;
    staging.file.take();
    // Recheck immediately before publication. Never remove an existing file
    // first: a failed rename leaves its contents intact on either platform.
    validate_output(&output)?;
    fs::rename(&staging.path, &output).map_err(|_| {
        "Не вдалося зберегти ПБД. Перевірте, чи документ не відкритий в іншій програмі."
    })?;
    Ok(output_path)
}

#[cfg(test)]
#[path = "pbd_tests.rs"]
mod tests;
