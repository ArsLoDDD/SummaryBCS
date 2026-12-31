//! Standalone crew roster. Only the displayed rows cross the export boundary.
#[path = "crew_bcs_import.rs"]
pub(crate) mod import;

use crate::{
    crew_register::{validate_date, validate_path, validate_text, wrapped_line_count},
    xlsx,
};
use serde::Deserialize;
use std::{fmt::Write, path::Path};

const FULL: [&str; 13] = [
    "Підрозділ",
    "Тип БпЛА",
    "Координати",
    "Позиція",
    "Боєготовність позиції",
    "Екіпаж",
    "Бойове чергування екіпажу",
    "Засіб",
    "Готовність до виконання завдань",
    "БРО піхотного батальйону",
    "Район",
    "Напрямок роботи",
    "Примітки",
];
const COMPACT: [&str; 6] = [FULL[0], FULL[1], FULL[5], FULL[8], FULL[7], FULL[12]];
const PERSONNEL: &str = "Особовий склад";
const PERSONNEL_WIDTH: f64 = 48.0;

// Keep the original logical column indices for grouping and totals. Only the
// displayed table inserts a column directly after the crew name.
fn crew_column(compact: bool) -> usize {
    if compact {
        2
    } else {
        5
    }
}

fn sheet_column(index: usize, compact: bool, personnel: bool) -> usize {
    index + usize::from(personnel && index > crew_column(compact))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CrewBcsRequest {
    unit_name: String,
    #[serde(default)]
    footer_label: Option<String>,
    report_date: String,
    output_path: String,
    sections: Vec<Section>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Section {
    title: String,
    compact: bool,
    rows: Vec<Vec<String>>,
    #[serde(default)]
    personnel: Option<Vec<Vec<String>>>,
    merges: Vec<Merge>,
    totals: Vec<Total>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Merge {
    first: usize,
    last: usize,
    col: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Total {
    label: String,
    count: usize,
    crew_label: String,
    crew_count: usize,
}

fn column(index: usize) -> char {
    (b'A' + index as u8) as char
}

impl Section {
    fn members(&self, index: usize) -> &[String] {
        self.personnel.as_ref().map_or(&[], |lists| &lists[index])
    }

    fn physical_rows(&self) -> usize {
        self.personnel.as_ref().map_or(self.rows.len(), |lists| {
            lists.iter().map(|list| list.len().max(1)).sum()
        })
    }

    fn headers(&self) -> &'static [&'static str] {
        if self.compact {
            &COMPACT
        } else {
            &FULL
        }
    }

    /// 1 for ordinary cells, span at the top of a merge and 0 below it.
    /// Never hide content by merging two different values.
    fn checked_spans(&self) -> Result<Vec<[usize; FULL.len()]>, String> {
        let headers = self.headers();
        let crew_col = crew_column(self.compact);
        if let Some(lists) = &self.personnel {
            if lists.len() != self.rows.len() {
                return Err(
                    "Кількість списків особового складу не відповідає кількості екіпажів.".into(),
                );
            }
            for name in lists.iter().flatten() {
                validate_text(name, PERSONNEL, 500)?;
                if name.trim().is_empty() {
                    return Err("Перевірте порожні ПІБ у складі екіпажу.".into());
                }
            }
        }
        if self.title.trim().is_empty()
            || self.rows.is_empty()
            || self.totals.len() != if self.compact { 2 } else { 3 }
        {
            return Err("Бракує заголовка, екіпажів або підсумків розділу.".into());
        }
        validate_text(&self.title, "Назва розділу", 500)?;
        for (index, row) in self.rows.iter().enumerate() {
            if row.len() != headers.len() || row[crew_col].trim().is_empty() {
                return Err(format!(
                    "Перевірте стовпці та назву екіпажу в рядку {} розділу «{}».",
                    index + 1,
                    self.title
                ));
            }
            for (value, label) in row.iter().zip(headers) {
                validate_text(value, label, 32_767)?;
                if value.encode_utf16().count() > 32_767 {
                    return Err(format!("Перевищено ліміт символів Excel у полі «{label}»."));
                }
            }
        }
        for total in &self.totals {
            validate_text(&total.label, "Підсумок позицій", 250)?;
            validate_text(&total.crew_label, "Підсумок екіпажів", 250)?;
            if total.crew_count > self.rows.len()
                || total.count > self.rows.len()
                || total.crew_label.trim().is_empty()
                || (!self.compact && total.label.trim().is_empty())
            {
                return Err("Перевірте назви та кількість у підсумках розділу.".into());
            }
        }
        let mut spans = vec![[1; FULL.len()]; self.rows.len()];
        for &Merge { first, last, col } in &self.merges {
            if col >= crew_col || first >= last || last >= self.rows.len() {
                return Err("Некоректний діапазон об’єднання клітинок БЧС екіпажів.".into());
            }
            for (index, span) in spans.iter_mut().enumerate().take(last + 1).skip(first) {
                let cell = &self.rows[index][col];
                if span[col] != 1 || (!cell.is_empty() && cell != &self.rows[first][col]) {
                    return Err(format!(
                        "Неможливо об’єднати клітинки у стовпці «{}» без втрати даних.",
                        headers[col]
                    ));
                }
                span[col] = if index == first { last - first + 1 } else { 0 };
            }
        }
        Ok(spans)
    }
}

// Only presentation data is bundled. The original cell values, file
// properties, revision data and shared string table are not part of the app.
const STYLES: &str = include_str!("../resources/crew-bcs-styles.xml");
const THEME: &str = include_str!("../resources/crew-bcs-theme.xml");
const SHELL: &str = include_str!("../resources/crew-bcs-sheet.xml");
const LAYOUT: &str = include_str!("../resources/crew-bcs-layout.json");

#[derive(Deserialize)]
struct Layout {
    widths: [f64; FULL.len()],
    rows: Vec<Row>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    height: f64,
    custom_height: bool,
    row_style: usize,
    styles: [usize; FULL.len()],
}

impl Layout {
    fn columns(&self, xml: &mut String, with_personnel: bool) {
        xml.push_str("<cols>");
        let mut widths = self.widths.to_vec();
        widths.extend([16.44, 19.11]);
        if with_personnel {
            widths.insert(crew_column(false) + 1, PERSONNEL_WIDTH);
            // The compact table uses D for names and shares all widths.
            widths[crew_column(true) + 1] = PERSONNEL_WIDTH;
        }
        for (i, width) in widths.iter().enumerate() {
            let col = i + 1;
            let style = if [1, 10, 11]
                .iter()
                .any(|&c| sheet_column(c, false, with_personnel) == i)
            {
                2
            } else {
                1
            };
            write!(xml, r#"<col collapsed="false" customWidth="true" hidden="false" outlineLevel="0" max="{col}" min="{col}" style="{style}" width="{width}"/>"#).unwrap();
        }
        write!(xml, r#"<col collapsed="false" customWidth="false" hidden="false" outlineLevel="0" max="16384" min="{}" style="1" width="8.88"/></cols>"#, widths.len() + 1).unwrap();
    }

    // The source contains three differently formatted bands and one compact
    // table. Keep the last body row as the prototype for additional entries.
    fn section(&self, index: usize, compact: bool) -> (&Row, &Row, &[Row], &[Row]) {
        let (title, totals, end) = if compact {
            (22, 30, 32)
        } else {
            [(0, 4, 7), (7, 11, 14), (14, 19, 22)][index.min(2)]
        };
        (
            &self.rows[title],
            &self.rows[title + 1],
            &self.rows[title + 2..totals],
            &self.rows[totals..end],
        )
    }
}

impl Row {
    fn start(&self, xml: &mut String, row: usize, height: f64) -> Result<(), String> {
        if height > 409.0 {
            return Err(format!("У рядку {row} текст не вміщується у максимальну висоту Excel. Скоротіть текст або зменште кількість переносів."));
        }
        let custom = self.custom_height || height > self.height;
        let styled = self.row_style != 0;
        write!(xml, r#"<row r="{row}""#).unwrap();
        if styled {
            write!(xml, r#" s="{}""#, self.row_style).unwrap();
        }
        write!(xml, r#" customFormat="{styled}" ht="{height}" hidden="false" customHeight="{custom}" outlineLevel="0" collapsed="false">"#).unwrap();
        Ok(())
    }

    fn text(&self, xml: &mut String, row: usize, values: &[&str]) -> Result<(), String> {
        self.start(xml, row, self.height)?;
        for (i, style) in self.styles.iter().enumerate() {
            if *style != 0 {
                cell(xml, i, row, values.get(i).copied().unwrap_or(""), *style);
            }
        }
        xml.push_str("</row>");
        Ok(())
    }
}

/// Values entered by users must always be inline strings, including formula-like text.
fn cell(xml: &mut String, index: usize, row: usize, value: &str, style: usize) {
    let col = column(index);
    if value.is_empty() {
        write!(xml, r#"<c r="{col}{row}" s="{style}"/>"#).unwrap();
    } else {
        write!(xml, r#"<c r="{col}{row}" s="{style}" t="inlineStr"><is><t xml:space="preserve">{}</t></is></c>"#, quick_xml::escape::escape(value)).unwrap();
    }
}

fn has_position(row: &[String]) -> bool {
    !row[2].trim().is_empty() || !row[3].trim().is_empty()
}

// The range covers every physical row, but only crew anchors carry readiness.
fn position_cell(
    xml: &mut String,
    first: usize,
    last: usize,
    crews: usize,
    ready: char,
    cache: &str,
    style: usize,
) {
    write!(xml, r#"<c r="E{first}" s="{style}" t="str"><f>IF(COUNTIF({ready}{first}:{ready}{last},"Боєготовий")&gt;0,"Боєздатна",IF(COUNTIF({ready}{first}:{ready}{last},"Небоєготовий")={crews},"Небоєздатна",""))</f><v>{}</v></c>"#,quick_xml::escape::escape(cache)).unwrap();
}

fn count_cell(
    xml: &mut String,
    index: usize,
    row: usize,
    count: usize,
    formula: Option<String>,
    style: usize,
) {
    let col = column(index);
    write!(xml, r#"<c r="{col}{row}" s="{style}">"#).unwrap();
    if let Some(formula) = formula {
        write!(xml, "<f>{formula}</f>").unwrap();
    }
    write!(xml, "<v>{count}</v></c>").unwrap();
}

// Retain source heights for ordinary entries. A multiline note can extend
// its own row without changing any widths, including the F:H merged area.
fn body_height(section: &Section, values: &[String], widths: &[f64], base: f64) -> f64 {
    let mut height = base;
    for (i, value) in values.iter().enumerate() {
        let is_note = i == values.len() - 1;
        let lines = if is_note {
            let width = if section.compact {
                widths[5..8].iter().sum()
            } else {
                widths[i]
            };
            wrapped_line_count(value, width * 14.0 / 12.0)
        } else {
            value.lines().count()
        };
        height = height.max(lines as f64 * 14.25 + 2.0);
    }
    height
}

fn worksheet(request: &CrewBcsRequest) -> Result<String, String> {
    validate_date(&request.report_date)?;
    validate_text(&request.unit_name, "Назва підрозділу", 250)?;
    if request.unit_name.trim().is_empty() || request.sections.is_empty() {
        return Err("Вкажіть підрозділ і додайте екіпажі для експорту.".into());
    }
    let with_personnel = request.sections.iter().any(|s| s.personnel.is_some());
    let row_count: usize = 2 + request
        .sections
        .iter()
        .map(|s| 2 + s.physical_rows() + s.totals.len())
        .sum::<usize>();
    if row_count > 1_048_576 || (with_personnel && row_count > import::MAX_ROWS) {
        return Err("Перевищено кількість рядків на аркуші Excel.".into());
    }
    let layout: Layout =
        serde_json::from_str(LAYOUT).map_err(|_| "Пошкоджено розмітку БЧС екіпажів.")?;
    if layout.rows.len() != 34 {
        return Err("Неповний шаблон БЧС екіпажів.".into());
    }
    let (head, tail) = SHELL
        .split_once("<cols/>")
        .ok_or("Пошкоджено шаблон БЧС екіпажів.")?;
    let mut xml = head.replace("{last}", &row_count.to_string());
    if with_personnel {
        xml = xml.replace("A1:M", "A1:N");
    }
    layout.columns(&mut xml, with_personnel);
    xml.push_str("<sheetData>");
    let mut row = 1;
    let mut merges = Vec::new();
    for (number, section) in request.sections.iter().enumerate() {
        let spans = section.checked_spans()?;
        let compact = section.compact;
        let crew = crew_column(compact);
        let displayed = |col| sheet_column(col, compact, with_personnel);
        let notes_start = column(displayed(5));
        let notes_end = column(displayed(7));
        let (title, header, body, totals) = layout.section(number, compact);
        // The wide main heading is intentionally offset within A:J in the
        // supplied form. Keep those spaces out of the stored sector name.
        let label = if compact {
            section.title.clone()
        } else {
            format!(
                "{}{}",
                " ".repeat(if number == 0 { 174 } else { 171 }),
                section.title
            )
        };
        title.text(&mut xml, row, &[&label])?;
        let last = column(displayed(if compact { 10 } else { 9 }));
        merges.push(format!("A{row}:{last}{row}"));
        row += 1;
        let labels = section.headers();
        header.start(&mut xml, row, header.height)?;
        for (i, &style) in header.styles.iter().enumerate() {
            if style != 0 {
                let col = displayed(i);
                cell(
                    &mut xml,
                    col,
                    row,
                    labels.get(i).copied().unwrap_or(""),
                    style,
                );
                if with_personnel && i == crew {
                    cell(&mut xml, crew + 1, row, PERSONNEL, style);
                }
            }
        }
        xml.push_str("</row>");
        if compact {
            merges.push(format!("{notes_start}{row}:{notes_end}{row}"));
        }
        row += 1;
        let first = row;
        let mut starts = vec![first];
        for index in 0..section.rows.len() {
            starts.push(starts[index] + section.members(index).len().max(1));
        }
        let end = starts[section.rows.len()] - 1;
        let readiness = column(displayed(if compact { 3 } else { 8 }));
        let position_formula = !compact
            && section.totals[0].count > 0
            && section
                .rows
                .iter()
                .zip(&spans)
                .filter(|(values, span)| span[4] > 0 && has_position(values))
                .count()
                == section.totals[0].count;

        for (index, (values, span)) in section.rows.iter().zip(spans).enumerate() {
            let prototype = &body[index.min(body.len() - 1)];
            let members = section.members(index);
            let height = body_height(section, values, &layout.widths, prototype.height)
                / members.len().max(1) as f64;
            let last = starts[index + 1] - 1;
            for (i, &count) in span.iter().take(values.len()).enumerate() {
                if count == 0 {
                    continue;
                }
                let bottom = starts[index + count] - 1;
                if compact && i == 5 {
                    merges.push(format!("{notes_start}{row}:{notes_end}{bottom}"));
                } else if bottom > row {
                    let col = column(displayed(i));
                    merges.push(format!("{col}{row}:{col}{bottom}"));
                }
            }
            while row <= last {
                let offset = row - starts[index];
                let name = members.get(offset).map_or("", String::as_str);
                let name_height = wrapped_line_count(name, PERSONNEL_WIDTH) as f64 * 17.0 + 3.0;
                prototype.start(&mut xml, row, height.max(name_height))?;
                for (i, &style) in prototype.styles.iter().enumerate() {
                    if style == 0 {
                        continue;
                    }
                    let col = displayed(i);
                    if offset != 0
                        || i >= values.len()
                        || span[i] == 0
                        || (!compact && i == 4 && !has_position(values))
                    {
                        cell(&mut xml, col, row, "", style);
                    } else if i == 0 && style == 7 && values[i].ends_with(')') {
                        // A3 in the first band has no automatic wrapping.
                        cell(
                            &mut xml,
                            col,
                            row,
                            &values[i].replacen(" (", "\n(", 1),
                            style,
                        );
                    } else if position_formula && i == 4 {
                        position_cell(
                            &mut xml,
                            row,
                            starts[index + span[i]] - 1,
                            span[i],
                            readiness,
                            &values[i],
                            style,
                        );
                    } else {
                        cell(&mut xml, col, row, &values[i], style);
                    }
                    if with_personnel && i == crew {
                        cell(&mut xml, crew + 1, row, name, if compact { 34 } else { 24 });
                    }
                }
                xml.push_str("</row>");
                xlsx::validate_export_sheet_size(&xml)?;
                row += 1;
            }
        }

        for (index, (total, prototype)) in section.totals.iter().zip(totals).enumerate() {
            prototype.start(&mut xml, row, prototype.height)?;
            let crew_col = displayed(if compact { 4 } else { 5 });
            for (original, &style) in prototype.styles.iter().enumerate() {
                // In the full table the crew count can occupy the new column.
                let i = if compact {
                    displayed(original)
                } else {
                    original
                };
                if style == 0 {
                    continue;
                }
                if !compact && i == 3 {
                    cell(&mut xml, i, row, &total.label, style);
                } else if !compact && i == 4 {
                    let formula = (index > 0 && position_formula).then(|| {
                        let criterion = if index == 1 {
                            "Боєздатна"
                        } else {
                            "Небоєздатна"
                        };
                        format!(r#"COUNTIF(E{first}:E{end},"{criterion}")"#)
                    });
                    count_cell(&mut xml, i, row, total.count, formula, style);
                } else if i == crew_col {
                    cell(&mut xml, i, row, &total.crew_label, style);
                } else if i == crew_col + 1 {
                    let formula = (index > 0).then(|| {
                        let criterion = if !compact && index == 1 {
                            "Боєготовий"
                        } else {
                            "Небоєготовий"
                        };
                        format!(r#"COUNTIF({readiness}{first}:{readiness}{end},"{criterion}")"#)
                    });
                    count_cell(&mut xml, i, row, total.crew_count, formula, style);
                } else {
                    cell(&mut xml, i, row, "", style);
                }
            }
            xml.push_str("</row>");
            row += 1;
        }
    }
    layout.rows[32].text(&mut xml, row, &[])?;
    row += 1;
    let footer_label = request
        .footer_label
        .as_deref()
        .unwrap_or(&request.unit_name);
    validate_text(footer_label, "Нижній підпис", 550)?;
    layout.rows[33].text(&mut xml, row, &[footer_label])?;
    let last = column(sheet_column(FULL.len() - 1, false, with_personnel));
    merges.push(format!("A{row}:{last}{row}"));
    write!(xml, r#"</sheetData><mergeCells count="{}">"#, merges.len()).unwrap();
    for reference in merges {
        write!(xml, r#"<mergeCell ref="{reference}"/>"#).unwrap();
    }
    xml.push_str("</mergeCells>");
    xml.push_str(tail);
    xlsx::validate_export_sheet_size(&xml)?;
    Ok(xml)
}

pub fn export(request: CrewBcsRequest) -> Result<String, String> {
    let path = Path::new(&request.output_path);
    validate_path(path)?;
    let sheet = worksheet(&request)?;
    if path
        .symlink_metadata()
        .is_ok_and(|meta| !meta.is_file() || meta.permissions().readonly())
    {
        return Err("Оберіть звичайний XLSX-файл із дозволом на запис.".into());
    }
    // Never truncate an existing workbook if ZIP creation or publication fails.
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let temp = tempfile::Builder::new()
        .prefix(".crew-bcs-")
        .tempfile_in(parent)
        .map_err(|_| "Не вдалося створити тимчасовий файл у вибраній папці.")?;
    xlsx::write_styled_workbook(temp.path(), "Аркуш1", &sheet, STYLES, THEME)?;
    temp.as_file()
        .sync_all()
        .map_err(|_| "Не вдалося записати файл на диск.")?;
    temp.persist(path).map_err(|_| {
        "Не вдалося зберегти БЧС екіпажів. Закрийте файл у Excel або виберіть іншу назву."
    })?;
    Ok(request.output_path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use zip::ZipArchive;

    fn sample(path: &Path) -> CrewBcsRequest {
        serde_json::from_value(serde_json::json!({
            "unitName":"Тест","footerLabel":"Б (Тест)", "reportDate":"2026-12-01", "outputPath":path,
            "sections":[
                {
                    "title":"Смуга А & Б", "compact":false,
                    "rows":[
                        ["Тест", "Тип 1", "00000 00000", "Зразок А", "Боєздатна", "Макет 1", "БЧ", "Засіб А\nЗасіб Б", "Боєготовий", "Група А", "Район А", "Пункт А, Пункт Б, Пункт В", "=1+2"],
                        ["Тест", "Тип 1", "", "", "", "Макет 2", "Відпочинок після БЧ", "Засіб В", "Боєготовий", "Група А", "Район А", "Пункт А, Пункт Б, Пункт В", "Тест <4>"]
                    ],
                    "merges":[{"first":0,"last":1,"col":0},{"first":0,"last":1,"col":1},{"first":0,"last":1,"col":2},{"first":0,"last":1,"col":3},{"first":0,"last":1,"col":4}],
                    "totals":[{"label":"Всього позицій","count":1,"crewLabel":"Всього екіпажів","crewCount":2},
                              {"label":"Боєздатні","count":1,"crewLabel":"Боєготові","crewCount":2},
                              {"label":"Небоєздатні","count":0,"crewLabel":"Небоєготові","crewCount":0}]
                },
                {
                    "title":"Екіпажі, що формуються, та неактивні екіпажі", "compact":true,
                    "rows":[["Тест", "Тип 2", "Макет 3", "Небоєготовий", "Засіб Г", "Примітка"]],
                    "merges":[],
                    "totals":[{"label":"","count":0,"crewLabel":"Всього екіпажів","crewCount":1},
                              {"label":"","count":0,"crewLabel":"Небоєготові","crewCount":1}]
                }
            ]
        })).unwrap()
    }

    #[test]
    fn separate_person_cells_round_trip_without_changing_crew_counts() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("З ОС.xlsx");
        let mut request = sample(&path);
        let full = vec![
            vec!["с-т ПРИКЛАД А.Б.".to_owned(), "=тест & <Б>".to_owned()],
            vec![],
        ];
        let compact = vec![vec![
            "солд. ПРИКЛАД В.".to_owned(),
            "ст. солд. ПРИКЛАД Г.".to_owned(),
        ]];
        request.sections[0].personnel = Some(full.clone());
        request.sections[1].personnel = Some(compact.clone());
        let sheet = worksheet(&request).unwrap();
        for range in [
            "A1:N16", "A3:A5", "E3:E5", "F3:F4", "N3:N4", "C11:C12", "G11:I12", "A16:N16",
        ] {
            assert!(sheet.contains(&format!(r#"ref="{range}""#)), "{range}");
        }
        assert!(sheet.contains(r#"COUNTIF(J3:J5,"Небоєготовий")=2"#));
        assert!(sheet.contains(r#"COUNTIF(J3:J5,"Боєготовий")</f><v>2"#));
        assert!(sheet.contains(r#"COUNTIF(E11:E12,"Небоєготовий")</f><v>1"#));
        export(request).unwrap();
        let mut archive = ZipArchive::new(fs::File::open(&path).unwrap()).unwrap();
        let rows = xlsx::read_sheet(&mut archive, "Аркуш1").unwrap();
        assert_eq!(rows[1].cells[6].value, PERSONNEL);
        assert_eq!(rows[2].cells[6].value, full[0][0]);
        assert_eq!(rows[3].cells[6].value, full[0][1]);
        assert!(!rows[3].cells[6].has_formula);
        assert_eq!(rows[9].cells[3].value, PERSONNEL);
        let workbook = import::read(&path).unwrap();
        let main = &workbook.sections[0];
        assert_eq!(main.rows.len(), 2);
        assert_eq!(main.rows[0][12], "=1+2");
        assert_eq!(main.rows[1][5], "Макет 2");
        assert_eq!(main.rows[0][..5], main.rows[1][..5]);
        assert_eq!(main.personnel.as_ref(), Some(&full));
        assert_eq!(workbook.sections[1].personnel.as_ref(), Some(&compact));
        assert_eq!(workbook.sections[1].rows[0][5], "Примітка");
        for invalid in [
            sheet.replace("F3:F4", "F3:F5"),
            sheet.replace("G11:I12", "G11:I13"),
            sheet.replace("J3:J4", "J3:J5"),
        ] {
            xlsx::write_styled_workbook(&path, "Аркуш1", &invalid, STYLES, THEME).unwrap();
            assert!(import::read(&path).is_err());
        }
    }

    #[test]
    fn reimports_both_layouts_without_totals_or_formatting_line_breaks() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("БЧС Екіпажі.xlsx");
        let mut request = sample(&path);
        for row in &mut request.sections[0].rows {
            row[0] = "000 ББпС (1 РУБАК)".into();
        }
        export(request).unwrap();
        let result = import::read(&path).unwrap();
        assert_eq!(
            serde_json::to_value(&result).unwrap()["footerLabel"],
            "Б (Тест)"
        );
        assert_eq!(result.sections.len(), 2);
        let full = &result.sections[0];
        assert!(serde_json::to_value(full)
            .unwrap()
            .get("personnel")
            .is_none());
        assert_eq!(full.title, "Смуга А & Б");
        assert!(!full.compact);
        assert_eq!(full.rows.len(), 2);
        assert!(full.rows.iter().all(|row| row.len() == 13));
        assert_eq!(full.rows[1][0], "000 ББпС (1 РУБАК)");
        assert_eq!(full.rows[0][..5], full.rows[1][..5]);
        assert_eq!(full.rows[1][4], "Боєздатна");
        assert_eq!(full.rows[0][7], "Засіб А\nЗасіб Б");
        assert_eq!(full.rows[0][12], "=1+2");
        assert_eq!(full.rows[1][5], "Макет 2");
        assert_eq!(full.rows[1][12], "Тест <4>");
        let compact = &result.sections[1];
        assert!(compact.compact);
        assert_eq!(compact.rows.len(), 1);
        assert_eq!(compact.rows[0].len(), 6);
        assert_eq!(compact.rows[0][2], "Макет 3");
        assert_eq!(compact.rows[0][5], "Примітка");
    }

    #[test]
    fn does_not_fill_unmerged_blank_cells() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("БЧС Екіпажі.xlsx");
        let mut request = sample(&path);
        request.sections[0].merges.retain(|m| m.col < 2);
        export(request).unwrap();
        let result = import::read(&path).unwrap();
        assert_eq!(
            result.sections[0].rows[1][..5],
            ["Тест", "Тип 1", "", "", ""]
        );
    }

    #[test]
    fn import_rejects_foreign_headers_corrupt_files_and_out_of_range_merges() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("Стороння книга.xlsx");
        let sheet = worksheet(&sample(&path)).unwrap();
        for bad in [
            sheet.replacen("Підрозділ", "Інша назва", 1),
            sheet.replace("C3:C4", "C3:C9999999"),
            sheet.replace("D3:D4", "D3:D5"),
            sheet.replace("A3:A4", "A3:B4"),
        ] {
            xlsx::write_styled_workbook(&path, "Аркуш1", &bad, STYLES, THEME).unwrap();
            assert!(import::read(&path).is_err());
        }
        fs::write(&path, b"bad XLSX").unwrap();
        assert!(import::read(&path).is_err());
    }

    #[test]
    fn saves_one_sheet_with_full_and_compact_layouts_and_numeric_totals() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("БЧС Екіпажі.xlsx");
        fs::write(&path, b"previous version").unwrap();
        export(sample(&path)).unwrap();
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
        let mut archive = ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
        xlsx::validate_archive(&mut archive).unwrap();
        let sheet = xlsx::read_text(&mut archive, "xl/worksheets/sheet1.xml").unwrap();
        assert!(sheet.contains("A1:J1") && sheet.contains("E3:E4") && sheet.contains("A8:K8"));
        for reference in ["A1:M14", "F9:H9", "F10:H10", "A14:M14"] {
            assert!(sheet.contains(&format!(r#"ref="{reference}""#)));
        }
        assert!(sheet.contains(r#"orientation="portrait""#));
        assert!(sheet.contains(r#"zoomScale="40""#));
        assert!(!sheet.contains("dataValidations") && !sheet.contains("oddFooter>&amp;"));
        assert_eq!(
            xlsx::read_text(&mut archive, "xl/styles.xml").unwrap(),
            STYLES
        );
        assert_eq!(
            xlsx::read_text(&mut archive, "xl/theme/theme1.xml").unwrap(),
            THEME
        );
        assert!(sheet.contains(r#"<c r="E5" s="12"><v>1</v></c>"#));
        assert!(sheet.contains(r#"<c r="G5" s="13"><v>2</v></c>"#));
        assert!(sheet.contains(r#"<c r="F11" s="40"><v>1</v></c>"#));
        assert!(sheet.contains(r#"<f>COUNTIF(E3:E4,"Боєздатна")</f><v>1</v>"#));
        assert!(sheet.contains(r#"<f>COUNTIF(I3:I4,"Боєготовий")</f><v>2</v>"#));
        assert!(sheet.contains(r#"<f>COUNTIF(D10:D10,"Небоєготовий")</f><v>1</v>"#));
        assert!(sheet.contains(r#"<f>IF(COUNTIF(I3:I4,"Боєготовий")&gt;0,"Боєздатна",IF(COUNTIF(I3:I4,"Небоєготовий")=2,"Небоєздатна",""))</f><v>Боєздатна</v>"#));
        let rows = xlsx::read_sheet(&mut archive, "Аркуш1").unwrap();
        assert_eq!(rows.len(), 14);
        assert_eq!(rows[13].cells[0].value, "Б (Тест)");
        assert_eq!(rows[0].cells[0].value.trim_start(), "Смуга А & Б");
        assert_eq!(rows[1].cells[12].value, "Примітки");
        assert_eq!(rows[2].cells[4].value, "Боєздатна");
        assert_eq!(rows[2].cells[6].value, "БЧ");
        assert_eq!(rows[2].cells[8].value, "Боєготовий");
        assert_eq!(rows[3].cells[6].value, "Відпочинок після БЧ");
        assert_eq!(rows[2].cells[7].value, "Засіб А\nЗасіб Б");
        assert_eq!(rows[2].cells[12].value, "=1+2");
        assert!(!rows[2].cells[12].has_formula);
        assert_eq!(rows[3].cells[12].value, "Тест <4>");
        assert_eq!(
            rows[7].cells[0].value,
            "Екіпажі, що формуються, та неактивні екіпажі"
        );
        assert_eq!(rows[8].cells[4].value, "Засіб");
        assert_eq!(rows[9].cells[3].value, "Небоєготовий");
        assert_eq!(rows[9].cells[5].value, "Примітка");
        assert_eq!(rows[9].cells[2].value, "Макет 3");
    }

    #[test]
    fn keeps_both_unit_names_in_the_narrow_first_column() {
        let mut request = sample(Path::new("roster.xlsx"));
        for section in &mut request.sections {
            for row in &mut section.rows {
                row[0] = "000 ББпС (1 РУБАК)".into();
            }
        }
        let sheet = worksheet(&request).unwrap();
        assert!(sheet.contains("000 ББпС\n(1 РУБАК)</t>"));
        assert!(sheet.contains("000 ББпС (1 РУБАК)</t>"));
        assert_eq!(sheet.matches("000 ББпС").count(), 2);
    }

    #[test]
    fn keeps_rotation_times_notes_and_readiness_in_their_own_section() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("Ротації.xlsx");
        let mut request = sample(&path);
        let mut section = sample(&path).sections.remove(0);
        section.title = "Смуга В".into();
        section.rows[0][4] = "Небоєздатна".into();
        section.rows[0][6] = "Ротація 00:00".into();
        section.rows[0][8] = "Небоєготовий".into();
        section.rows[0][12] = "Рядок 1 & 2\nПеревірка <дужок>".into();
        section.rows[1][6] = "Ротація 23:59".into();
        section.rows[1][8] = "Небоєготовий".into();
        section.totals[1].count = 0;
        section.totals[2].count = 1;
        section.totals[1].crew_count = 0;
        section.totals[2].crew_count = 2;
        request.sections[0].rows[0][6] = "Ротація 19:00".into();
        request.sections.insert(1, section);
        export(request).unwrap();
        let mut archive = ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
        let sheet = xlsx::read_text(&mut archive, "xl/worksheets/sheet1.xml").unwrap();
        assert!(sheet.contains(r#"<f>COUNTIF(E10:E11,"Небоєздатна")</f><v>1</v>"#));
        assert!(sheet.contains(r#"<f>COUNTIF(I10:I11,"Небоєготовий")</f><v>2</v>"#));
        let rows = xlsx::read_sheet(&mut archive, "Аркуш1").unwrap();
        assert_eq!(rows[2].cells[6].value, "Ротація 19:00");
        assert_eq!(rows[9].cells[4].value, "Небоєздатна");
        assert_eq!(rows[9].cells[6].value, "Ротація 00:00");
        assert_eq!(rows[9].cells[8].value, "Небоєготовий");
        assert_eq!(rows[9].cells[12].value, "Рядок 1 & 2\nПеревірка <дужок>");
        assert_eq!(rows[10].cells[6].value, "Ротація 23:59");
        assert_eq!(rows[10].cells[8].value, "Небоєготовий");
    }

    #[test]
    fn handles_repeated_positions_and_empty_readiness_separately() {
        let mut request = sample(Path::new("sample.xlsx"));
        let section = &mut request.sections[0];
        section.merges.retain(|m| m.col < 3);
        section.rows[1][3] = "Зразок А".into();
        section.rows[0][8].clear();
        section.rows[1][8].clear();
        section.totals[1].crew_count = 0;
        section.rows[0][4].clear();
        section.totals[1].count = 0;
        let sheet = worksheet(&request).unwrap();
        assert!(!sheet.contains("COUNTIF(E"));
        assert!(sheet.contains("COUNTIF(I3:I4,"));
        request.sections[0].totals[0].count = 2;
        let sheet = worksheet(&request).unwrap();
        assert!(sheet.contains(r#"<f>COUNTIF(E3:E4,"Боєздатна")</f><v>0</v>"#));
    }

    #[test]
    fn ready_crew_wins_and_blank_crew_does_not_count_as_unready() {
        let mut request = sample(Path::new("sample.xlsx"));
        request.sections[0].rows[0][8] = "Небоєготовий".into();
        request.sections[0].totals[1].crew_count = 1;
        request.sections[0].totals[2].crew_count = 1;
        let sheet = worksheet(&request).unwrap();
        assert!(sheet.contains(r#"</f><v>Боєздатна</v>"#));
        let section = &mut request.sections[0];
        section.rows[0][4].clear();
        section.rows[1][8].clear();
        section.totals[1].count = 0;
        section.totals[1].crew_count = 0;
        let sheet = worksheet(&request).unwrap();
        assert!(sheet.contains(r#"COUNTIF(I3:I4,"Небоєготовий")=2,"Небоєздатна",""))</f><v></v>"#));
        request.sections[0].rows[0][2].clear();
        request.sections[0].rows[0][3].clear();
        request.sections[0].totals[0].count = 0;
        let sheet = worksheet(&request).unwrap();
        assert!(!sheet.contains("IF(COUNTIF("));
        assert!(sheet.contains(r#"<c r="E3" s="8"/>"#));
    }

    #[test]
    fn long_notes_fit_full_and_compact_rows_without_truncation() {
        let mut request = sample(Path::new("sample.xlsx"));
        let original = worksheet(&request).unwrap();
        let note = "Тест 1234 ".repeat(100);
        request.sections[0].rows[0][12] = note.clone();
        request.sections[1].rows[0][5] = note.clone();
        let sheet = worksheet(&request).unwrap();
        assert_eq!(
            original.split_once("</cols>").unwrap().0,
            sheet.split_once("</cols>").unwrap().0
        );
        assert_eq!(sheet.matches(&note).count(), 2);
        assert!(sheet.contains(r#"ref="F10:H10""#));
    }

    #[test]
    fn rejects_bad_requests_without_replacing_previous_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("БЧС Екіпажі.xlsx");
        fs::write(&path, b"previous version").unwrap();
        let reject = |mutate: fn(&mut CrewBcsRequest)| {
            let mut request = sample(&path);
            mutate(&mut request);
            assert!(export(request).is_err());
            assert_eq!(fs::read(&path).unwrap(), b"previous version");
        };
        reject(|r| r.report_date = "2026-02-29".into());
        reject(|r| r.output_path.push_str(".docx"));
        reject(|r| r.sections.clear());
        reject(|r| r.sections[0].rows[1].clear());
        reject(|r| r.sections[0].rows[1][0] = "Інший запис".into());
        reject(|r| r.sections[0].merges[0].last = usize::MAX);
        reject(|r| r.sections[0].merges[0].col = 1);
        reject(|r| r.sections[0].merges[0].col = 13);
        reject(|r| r.sections[0].rows[0][12] = "текст\n".repeat(55));
        reject(|r| r.sections[1].rows[0][4] = "\0".into());
        reject(|r| r.sections[1].totals[0].crew_count = 2);
        reject(|r| r.sections[0].personnel = Some(vec![vec![]]));
        reject(|r| r.sections[1].personnel = Some(vec![vec!["\0".into()]]));
    }
}
