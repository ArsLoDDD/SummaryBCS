//! Manual monthly payments: the original RaportGen templates and period rules,
//! deliberately without operational status loading or automatic assignments.
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

mod summary;
pub(crate) mod table;

const DUTY_REPORT_TEMPLATE: &[u8] =
    include_bytes!("../resources/payments-duty-report-template.xlsx");
const TEN_K_REPORT_TEMPLATE: &[u8] =
    include_bytes!("../resources/payments-10k-report-template.xlsx");
const MAX_INPUT_BYTES: usize = 8 * 1024 * 1024;
const MAX_RENDERED_BYTES: usize = 32 * 1024 * 1024;

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PaymentReportKind {
    Duty,
    TenK,
    Summary,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PaymentPersonCategory {
    Regular,
    Attached,
    Operational,
    Temporary,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DutyReportParameters {
    pub unit_full_name_genitive: String,
    pub corps_unit_code: String,
    pub combat_areas: Vec<String>,
    pub corps_order_reference: String,
    pub unit_order_reference: String,
    pub basis_second: String,
    pub basis_third: String,
    pub section_three_first: String,
    pub section_three_second: String,
    pub section_three_third: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PaymentPerson {
    pub id: String,
    pub full_name: String,
    pub rank: String,
    pub position: String,
    #[serde(default)]
    pub tax_id: String,
    pub category: PaymentPersonCategory,
    pub included_in_report: bool,
    pub days: BTreeMap<String, String>,
    #[serde(default)]
    pub discipline: String,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct PaymentApproval {
    pub text: String,
    pub position: String,
    pub rank: String,
    pub full_name: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PaymentReport {
    pub month: String,
    pub kind: PaymentReportKind,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sections: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub petition: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub ten_basis: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub approvals: Vec<PaymentApproval>,
    pub unit_short_name: String,
    pub military_unit: String,
    #[serde(default)]
    pub signer_position: String,
    #[serde(default)]
    pub signer_rank: String,
    #[serde(default)]
    pub signer_full_name: String,
    pub parameters: DutyReportParameters,
    pub people: Vec<PaymentPerson>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct ReportDate {
    year: i32,
    month: u32,
    day: u32,
}

impl ReportDate {
    fn parse(value: &str) -> Result<Self, String> {
        if value.len() != 10 || !value.is_ascii() || &value[4..5] != "-" || &value[7..8] != "-" {
            return Err("Дата виплат має бути у форматі РРРР-ММ-ДД.".into());
        }
        let number = |part: &str| -> Result<u32, String> {
            if !part.bytes().all(|c| c.is_ascii_digit()) {
                return Err("Некоректна дата виплат.".into());
            }
            part.parse().map_err(|_| "Некоректна дата виплат.".into())
        };
        let year = number(&value[..4])? as i32;
        let month = number(&value[5..7])?;
        let day = number(&value[8..])?;
        if !(1..=9999).contains(&year)
            || !(1..=12).contains(&month)
            || day == 0
            || day > days_in_month(year, month)
        {
            return Err("Некоректна календарна дата виплат.".into());
        }
        Ok(Self { year, month, day })
    }
    fn succ_opt(self) -> Option<Self> {
        if self.day < days_in_month(self.year, self.month) {
            return Some(Self {
                day: self.day + 1,
                ..self
            });
        }
        if self.month < 12 {
            return Some(Self {
                year: self.year,
                month: self.month + 1,
                day: 1,
            });
        }
        (self.year < 9999).then_some(Self {
            year: self.year + 1,
            month: 1,
            day: 1,
        })
    }
    fn format(self, _pattern: &str) -> String {
        format!("{:02}.{:02}.{:04}", self.day, self.month, self.year)
    }
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        4 | 6 | 9 | 11 => 30,
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        _ => 31,
    }
}
fn validate_month(month: &str) -> Result<(i32, u32), String> {
    if month.len() != 7 {
        return Err("Місяць має бути у форматі РРРР-ММ.".into());
    }
    let date = ReportDate::parse(&format!("{month}-01"))?;
    Ok((date.year, date.month))
}

#[derive(Debug, Clone)]
struct DailyReportValue {
    report_code: String,
}
#[derive(Debug, Clone)]
struct PersonMonth {
    rank: String,
    full_name: String,
    tax_id: String,
    statuses: BTreeMap<ReportDate, DailyReportValue>,
}
#[derive(Debug, Clone, PartialEq, Eq)]
struct ReportLine {
    rank: String,
    full_name: String,
    tax_id: String,
    starts: Vec<ReportDate>,
    ends: Vec<ReportDate>,
}

fn validate_text(text: &str, total: &mut usize) -> Result<(), String> {
    if text.chars().count()>32767 || text.chars().any(|c| !matches!(c, '\t'|'\n'|'\r'|'\u{20}'..='\u{d7ff}'|'\u{e000}'..='\u{fffd}'|'\u{10000}'..='\u{10ffff}')) {
        return Err("Поле виплат завелике або містить недопустимі символи.".into());
    }
    *total = total
        .checked_add(text.len())
        .ok_or("Дані виплат завеликі.")?;
    if *total > MAX_INPUT_BYTES {
        return Err("Дані виплат перевищують безпечний ліміт 8 МБ.".into());
    }
    Ok(())
}

fn validate_report(report: &PaymentReport) -> Result<(), String> {
    validate_month(&report.month)?;
    let mut total = 0;
    if report.kind == PaymentReportKind::Summary {
        summary::validate(report, &mut total)?;
    } else if !report.sections.is_empty() {
        return Err("Вибір розділів доступний лише для зведеного рапорту.".into());
    }
    if report.people.len() > 5000 || report.parameters.combat_areas.len() > 1000 {
        return Err("Забагато людей або районів у рапорті виплат.".into());
    }
    let p = &report.parameters;
    for text in [
        &report.unit_short_name,
        &report.military_unit,
        &report.signer_position,
        &report.signer_rank,
        &report.signer_full_name,
        &p.unit_full_name_genitive,
        &p.corps_unit_code,
        &p.corps_order_reference,
        &p.unit_order_reference,
        &p.basis_second,
        &p.basis_third,
        &p.section_three_first,
        &p.section_three_second,
        &p.section_three_third,
    ] {
        validate_text(text, &mut total)?;
    }
    for area in &p.combat_areas {
        validate_text(area, &mut total)?;
    }
    let mut ids = HashSet::new();
    for person in &report.people {
        if person.id.is_empty() || person.id.len() > 2048 || !ids.insert(person.id.as_str()) {
            return Err(
                "Повторний або некоректний ідентифікатор військовослужбовця у виплатах.".into(),
            );
        }
        if person.days.len() > 31
            || (report.kind != PaymentReportKind::Summary
                && !matches!(person.discipline.as_str(), "" | "АЛКО" | "СЗЧ"))
        {
            return Err("Некоректні дні або дисциплінарна позначка виплат.".into());
        }
        for text in [
            &person.id,
            &person.full_name,
            &person.rank,
            &person.position,
            &person.tax_id,
            &person.discipline,
        ] {
            validate_text(text, &mut total)?;
        }
        for (date, status) in &person.days {
            ReportDate::parse(date)?;
            if !date.starts_with(&format!("{}-", report.month))
                || !matches!(status.as_str(), "БР" | "БР30" | "30Б" | "30" | "ПУСТО")
            {
                return Err("День або категорія виплати не відповідає обраному місяцю.".into());
            }
            validate_text(date, &mut total)?;
            validate_text(status, &mut total)?;
        }
    }
    Ok(())
}

fn person_month(person: &PaymentPerson, month: &str) -> Result<PersonMonth, String> {
    resolve_person_month(person, month, false)
}

fn resolve_person_month(
    person: &PaymentPerson,
    month: &str,
    summary: bool,
) -> Result<PersonMonth, String> {
    let mut statuses = BTreeMap::new();
    if summary || person.discipline.is_empty() {
        for (date, status) in &person.days {
            let code = match status.as_str() {
                "БР" if summary
                    && matches!(
                        person.category,
                        PaymentPersonCategory::Attached | PaymentPersonCategory::Operational
                    ) =>
                {
                    "III"
                }
                "БР" => "100",
                "БР30" | "30" => "30",
                "30Б" => "30У",
                _ => "",
            };
            statuses.insert(
                ReportDate::parse(date)?,
                DailyReportValue {
                    report_code: code.into(),
                },
            );
        }
    } else {
        // Disciplinary exclusion is an explicit monthly user decision, never
        // inferred from BCS, flight logs, incidents, or missing information.
        let (year, month_number) = validate_month(month)?;
        for day in 1..=days_in_month(year, month_number) {
            statuses.insert(
                ReportDate {
                    year,
                    month: month_number,
                    day,
                },
                DailyReportValue {
                    report_code: "Д".into(),
                },
            );
        }
    }
    Ok(PersonMonth {
        rank: person.rank.clone(),
        full_name: person.full_name.clone(),
        tax_id: person.tax_id.clone(),
        statuses,
    })
}

fn periods_for(person: &PersonMonth, code: &str) -> Vec<(ReportDate, ReportDate)> {
    let has_disciplinary = person
        .statuses
        .values()
        .any(|status| status.report_code == "Д");
    if code != "Д" && code != "500" && has_disciplinary {
        return Vec::new();
    }
    let dates = person
        .statuses
        .iter()
        .filter_map(|(date, status)| (status.report_code == code).then_some(*date))
        .collect::<Vec<_>>();
    contiguous_periods(dates)
}

// Input comes from ordered date maps in both the editor and Summary.
fn contiguous_periods(dates: Vec<ReportDate>) -> Vec<(ReportDate, ReportDate)> {
    let mut periods: Vec<(ReportDate, ReportDate)> = Vec::new();
    for date in dates {
        if let Some((_, end)) = periods.last_mut() {
            if end.succ_opt() == Some(date) {
                *end = date;
                continue;
            }
        }
        periods.push((date, date));
    }
    periods
}

fn report_lines(people: &[PersonMonth], code: &str) -> Vec<ReportLine> {
    people
        .iter()
        .filter_map(|person| {
            let periods = periods_for(person, code);
            (!periods.is_empty()).then(|| ReportLine {
                rank: person.rank.clone(),
                full_name: person.full_name.clone(),
                tax_id: person.tax_id.clone(),
                starts: periods.iter().map(|(start, _)| *start).collect(),
                ends: periods.iter().map(|(_, end)| *end).collect(),
            })
        })
        .collect()
}

fn esc(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn xml_attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let marker = format!("{name}=\"");
    let start = tag.find(&marker)? + marker.len();
    let end = start + tag[start..].find('"')?;
    Some(&tag[start..end])
}

fn replace_xml_attribute(tag: &str, name: &str, value: &str) -> String {
    let marker = format!("{name}=\"");
    if let Some(start) = tag.find(&marker) {
        let value_start = start + marker.len();
        if let Some(relative_end) = tag[value_start..].find('"') {
            let value_end = value_start + relative_end;
            return format!("{}{}{}", &tag[..value_start], value, &tag[value_end..]);
        }
    }
    let insert_at = tag.rfind('>').unwrap_or(tag.len());
    format!(
        "{} {name}=\"{value}\"{}",
        &tag[..insert_at],
        &tag[insert_at..]
    )
}

fn inline_cell(column: &str, row: usize, value: &str, style: usize) -> String {
    format!(
        "<c r=\"{column}{row}\" s=\"{style}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>",
        esc(value)
    )
}

fn column_number(reference: &str) -> Option<u32> {
    let mut result = 0u32;
    let mut found = false;
    for byte in reference.bytes().take_while(u8::is_ascii_alphabetic) {
        found = true;
        result = result
            .checked_mul(26)?
            .checked_add(u32::from(byte.to_ascii_uppercase() - b'A' + 1))?;
    }
    found.then_some(result)
}

fn sheet_rows(sheet: &str, last_row: usize) -> Result<Vec<(usize, String)>, String> {
    let data_start = sheet
        .find("<sheetData")
        .ok_or_else(|| "У шаблоні рапорту відсутні дані аркуша.".to_string())?;
    let content_start = data_start
        + sheet[data_start..]
            .find('>')
            .ok_or_else(|| "Пошкоджено дані аркуша шаблону.".to_string())?
        + 1;
    let content_end = content_start
        + sheet[content_start..]
            .find("</sheetData>")
            .ok_or_else(|| "Пошкоджено дані аркуша шаблону.".to_string())?;
    let content = &sheet[content_start..content_end];
    let mut cursor = 0usize;
    let mut rows = Vec::new();
    while let Some(relative_start) = content[cursor..].find("<row ") {
        let start = cursor + relative_start;
        let opening_end = start
            + content[start..]
                .find('>')
                .ok_or_else(|| "Пошкоджено рядок шаблону.".to_string())?
            + 1;
        let opening = &content[start..opening_end];
        let row_number = xml_attribute(opening, "r")
            .and_then(|value| value.parse::<usize>().ok())
            .ok_or_else(|| "У шаблоні знайдено рядок без номера.".to_string())?;
        let end = if opening.ends_with("/>") {
            opening_end
        } else {
            opening_end
                + content[opening_end..]
                    .find("</row>")
                    .ok_or_else(|| "Пошкоджено рядок шаблону.".to_string())?
                + "</row>".len()
        };
        if row_number <= last_row {
            rows.push((row_number, content[start..end].to_string()));
        }
        cursor = end;
    }
    Ok(rows)
}

fn cleaned_shifted_row(row_xml: &str, new_row: usize) -> Result<String, String> {
    let opening_end = row_xml
        .find('>')
        .ok_or_else(|| "Пошкоджено рядок шаблону.".to_string())?
        + 1;
    let mut result = replace_xml_attribute(&row_xml[..opening_end], "r", &new_row.to_string());
    if result.ends_with("/>") {
        return Ok(result);
    }
    let closing_start = row_xml
        .rfind("</row>")
        .ok_or_else(|| "Пошкоджено рядок шаблону.".to_string())?;
    let body = &row_xml[opening_end..closing_start];
    let mut cursor = 0usize;
    while let Some(relative_start) = body[cursor..].find("<c ") {
        let start = cursor + relative_start;
        let opening_cell_end = start
            + body[start..]
                .find('>')
                .ok_or_else(|| "Пошкоджено клітинку шаблону.".to_string())?
            + 1;
        let opening = &body[start..opening_cell_end];
        let end = if opening.ends_with("/>") {
            opening_cell_end
        } else {
            opening_cell_end
                + body[opening_cell_end..]
                    .find("</c>")
                    .ok_or_else(|| "Пошкоджено клітинку шаблону.".to_string())?
                + "</c>".len()
        };
        if let Some(reference) = xml_attribute(opening, "r") {
            if column_number(reference).is_some_and(|column| column <= 6) {
                let column = reference
                    .chars()
                    .take_while(|value| value.is_ascii_alphabetic())
                    .collect::<String>();
                let cell =
                    replace_xml_attribute(&body[start..end], "r", &format!("{column}{new_row}"));
                result.push_str(&cell);
            }
        }
        cursor = end;
    }
    result.push_str("</row>");
    Ok(result)
}

fn replace_row_cell(row_xml: &str, reference: &str, value: &str) -> Result<String, String> {
    let mut cursor = 0usize;
    while let Some(relative_start) = row_xml[cursor..].find("<c ") {
        let start = cursor + relative_start;
        let opening_end = start
            + row_xml[start..]
                .find('>')
                .ok_or_else(|| "Пошкоджено клітинку шаблону.".to_string())?
            + 1;
        let opening = &row_xml[start..opening_end];
        let end = if opening.ends_with("/>") {
            opening_end
        } else {
            opening_end
                + row_xml[opening_end..]
                    .find("</c>")
                    .ok_or_else(|| "Пошкоджено клітинку шаблону.".to_string())?
                + "</c>".len()
        };
        if xml_attribute(opening, "r") == Some(reference) {
            let style = xml_attribute(opening, "s")
                .and_then(|style| style.parse::<usize>().ok())
                .unwrap_or_default();
            let row = reference
                .chars()
                .skip_while(|value| value.is_ascii_alphabetic())
                .collect::<String>()
                .parse::<usize>()
                .map_err(|_| "Некоректна адреса клітинки шаблону.".to_string())?;
            let column = reference
                .chars()
                .take_while(|value| value.is_ascii_alphabetic())
                .collect::<String>();
            return Ok(format!(
                "{}{}{}",
                &row_xml[..start],
                inline_cell(&column, row, value, style),
                &row_xml[end..]
            ));
        }
        cursor = end;
    }
    Err(format!("У шаблоні відсутня клітинка {reference}."))
}

fn replace_element(xml: &str, name: &str, replacement: &str) -> Result<String, String> {
    let opening = format!("<{name}");
    let closing = format!("</{name}>");
    let start = xml
        .find(&opening)
        .ok_or_else(|| format!("У шаблоні відсутній блок {name}."))?;
    let end = start
        + xml[start..]
            .find(&closing)
            .ok_or_else(|| format!("Пошкоджено блок {name} у шаблоні."))?
        + closing.len();
    Ok(format!("{}{}{}", &xml[..start], replacement, &xml[end..]))
}

fn replace_empty_element_attribute(
    xml: &str,
    element: &str,
    attribute: &str,
    value: &str,
) -> Result<String, String> {
    let marker = format!("<{element}");
    let start = xml
        .find(&marker)
        .ok_or_else(|| format!("У шаблоні відсутній блок {element}."))?;
    let end = start
        + xml[start..]
            .find("/>")
            .ok_or_else(|| format!("Пошкоджено блок {element} у шаблоні."))?
        + 2;
    let tag = replace_xml_attribute(&xml[start..end], attribute, value);
    Ok(format!("{}{}{}", &xml[..start], tag, &xml[end..]))
}

fn replace_sheet_data(sheet: &str, rows: String) -> Result<String, String> {
    replace_element(
        sheet,
        "sheetData",
        &format!("<sheetData>{rows}</sheetData>"),
    )
}

fn merge_cells(ranges: &[String]) -> String {
    format!(
        "<mergeCells count=\"{}\">{}</mergeCells>",
        ranges.len(),
        ranges
            .iter()
            .map(|range| format!("<mergeCell ref=\"{range}\"/>"))
            .collect::<String>()
    )
}

fn shifted_cell_reference(
    reference: &str,
    shift: impl Fn(usize) -> usize,
) -> Result<String, String> {
    let column = reference
        .chars()
        .take_while(|value| value.is_ascii_alphabetic())
        .collect::<String>();
    let row = reference
        .chars()
        .skip_while(|value| value.is_ascii_alphabetic())
        .collect::<String>()
        .parse::<usize>()
        .map_err(|_| "Некоректне об’єднання клітинок у шаблоні.".to_string())?;
    Ok(format!("{column}{}", shift(row)))
}

fn shifted_range(range: &str, shift: impl Copy + Fn(usize) -> usize) -> Result<String, String> {
    let (start, end) = range
        .split_once(':')
        .ok_or_else(|| "Некоректне об’єднання клітинок у шаблоні.".to_string())?;
    Ok(format!(
        "{}:{}",
        shifted_cell_reference(start, shift)?,
        shifted_cell_reference(end, shift)?
    ))
}

fn report_row(
    row: usize,
    sequence: usize,
    line: &ReportLine,
    styles: [usize; 6],
    include_periods: bool,
) -> String {
    let starts = if include_periods {
        line.starts
            .iter()
            .map(|date| date.format("%d.%m.%Y").to_string())
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        String::new()
    };
    let ends = if include_periods {
        line.ends
            .iter()
            .map(|date| date.format("%d.%m.%Y").to_string())
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        String::new()
    };
    let period_count = if include_periods {
        line.starts.len()
    } else {
        0
    };
    let height = 24usize.max(period_count * 20);
    let values = [
        sequence.to_string(),
        line.rank.clone(),
        line.full_name.clone(),
        line.tax_id.clone(),
        starts,
        ends,
    ];
    let mut result = format!("<row r=\"{row}\" ht=\"{height}\" customHeight=\"1\">");
    for (index, value) in values.iter().enumerate() {
        let column = char::from(b'A' + u8::try_from(index).unwrap_or_default()).to_string();
        result.push_str(&inline_cell(&column, row, value, styles[index]));
    }
    result.push_str("</row>");
    result
}

fn attached_row(
    row: usize,
    sequence: usize,
    rank: &str,
    full_name: &str,
    styles: [usize; 6],
) -> String {
    report_row(
        row,
        sequence,
        &ReportLine {
            rank: rank.into(),
            full_name: full_name.into(),
            tax_id: String::new(),
            starts: Vec::new(),
            ends: Vec::new(),
        },
        styles,
        false,
    )
}

fn signer_name(full_name: &str) -> String {
    let parts = full_name.split_whitespace().collect::<Vec<_>>();
    match parts.as_slice() {
        [surname, given, ..] => format!("{} {}", given, surname.to_uppercase()),
        _ => full_name.trim().to_string(),
    }
}

fn ukrainian_month_genitive(month_number: u32) -> Result<&'static str, String> {
    [
        "січня",
        "лютого",
        "березня",
        "квітня",
        "травня",
        "червня",
        "липня",
        "серпня",
        "вересня",
        "жовтня",
        "листопада",
        "грудня",
    ]
    .get(usize::try_from(month_number.saturating_sub(1)).unwrap_or_default())
    .copied()
    .ok_or_else(|| "Некоректний місяць виплат.".to_string())
}

fn duty_text_row_height(old_row: usize, value: &str) -> Option<String> {
    let minimum: f64 = match old_row {
        5 => 153.0,
        9 => 90.0,
        12 => 408.75,
        13 => 60.75,
        16 => 162.0,
        19 => 102.0,
        20 => 76.5,
        21 => 152.25,
        _ => return None,
    };
    let wrapped_lines = value
        .lines()
        .map(|line| line.chars().count().div_ceil(115).max(1))
        .sum::<usize>()
        .max(1);
    Some(format!(
        "{:.2}",
        minimum.max(wrapped_lines as f64 * 15.0 + 6.0)
    ))
}

fn duty_report_text_rows(
    month: &str,
    unit_code: &str,
    parameters: &DutyReportParameters,
    summary: bool,
) -> Result<BTreeMap<usize, String>, String> {
    let (year, month_number) = validate_month(month)?;
    let month_genitive = ukrainian_month_genitive(month_number)?;
    let combat_areas = parameters
        .combat_areas
        .iter()
        .map(String::as_str)
        .filter(|s| !summary || !s.trim().is_empty())
        .collect::<Vec<_>>()
        .join(", ");
    let mut ending = String::new();
    if !summary || !combat_areas.is_empty() {
        ending.push_str(&format!(", а саме: {combat_areas}"));
    }
    if !summary || !parameters.corps_unit_code.trim().is_empty() {
        ending.push_str(&format!(" у складі військової частини {unit_code} військової частини {} Угруповання об’єднаних сил", parameters.corps_unit_code));
    }
    let section_one = format!(
        "I. Доповідаю, що нижчепойменовані військовослужбовці {} військової частини {}, які приймали безпосередню участь у бойових діях або забезпечували здійснення заходів з національної безпеки і оборони, відсічі і стримування збройної агресії, перебували безпосередньо в районах їх ведення (здійснення), зокрема на тимчасово окупованій російською федерацією території України, на території між позиціями сил оборони та позиціями військ держави-агресора, у період здійснення зазначених заходів та виконували бойові (спеціальні) завдання під час ведення бойових (спеціальних) дій на лінії бойового зіткнення з противником на глибину виконання бойових (спеціальних) завдань військовою частиною (підрозділом, у тому числі зведеним) першого ешелону оборони або наступу (контрнаступу, контратаки) до батальйону включно{ending}.",
        parameters.unit_full_name_genitive,
        unit_code,
    );
    let section_three = format!(
        "IІІ. Доповідаю, що нижчепойменовані підпорядковані військовослужбовці командиру {} військової частини {}, які приймали безпосередню участь у бойових діях або забезпечували здійснення заходів з національної безпеки і оборони, відсічі і стримування збройної агресії, перебували безпосередньо в районах їх ведення (здійснення), зокрема на тимчасово окупованій російською федерацією території України, на території між позиціями сил оборони та позиціями військ держави-агресора, у період здійснення зазначених заходів та виконували бойові (спеціальні) завдання під час ведення бойових (спеціальних) дій на лінії бойового зіткнення з противником на глибину виконання бойових (спеціальних) завдань військовою частиною (підрозділом, у тому числі зведеним) першого ешелону оборони або наступу (контрнаступу, контратаки) до батальйону включно{ending}.",
        parameters.unit_full_name_genitive,
        unit_code,
    );
    Ok(BTreeMap::from([
        (5, section_one),
        (
            9,
            format!(
                "ІІ. Доповідаю, що нижчепойменовані військовослужбовці {} військової частини {}, які у вказані нижче періоди {} {} року:",
                parameters.unit_full_name_genitive, unit_code, month_genitive, year
            ),
        ),
        (
            12,
            format!(
                "Підстава:\n1. Бойове розпорядження командира військової частини {} {}, бойовий наказ командира військової частини {} {}\n2. {}\n3. {}",
                parameters.corps_unit_code,
                parameters.corps_order_reference,
                unit_code,
                parameters.unit_order_reference,
                parameters.basis_second,
                parameters.basis_third,
            ),
        ),
        (
            13,
            format!(
                "Разом з тим повідомляю, що до окремих військовослужбовців {} протягом {} {} року були застосовані дисциплінарні стягнення відповідно до вимог Дисциплінарного статуту Збройних Сил України, що впливають на виплату додаткової винагороди:",
                parameters.unit_full_name_genitive, month_genitive, year
            ),
        ),
        (16, section_three),
        (19, parameters.section_three_first.clone()),
        (20, parameters.section_three_second.clone()),
        (21, parameters.section_three_third.clone()),
    ]))
}

fn duty_sheet(
    source: &str,
    people: &[PersonMonth],
    attached: &[(String, String)],
    text_rows: &BTreeMap<usize, String>,
) -> Result<String, String> {
    const MERGES: [&str; 35] = [
        "D1:F1", "A4:F4", "A5:F5", "A6:A7", "B6:B7", "C6:C7", "D6:D7", "E6:F6", "A9:F9", "A10:A11",
        "B10:B11", "C10:C11", "D10:D11", "E10:F10", "A12:F12", "A13:F13", "A16:F16", "A17:A18",
        "B17:B18", "C17:C18", "D17:D18", "E17:F17", "A19:F19", "A20:F20", "A21:F21", "A23:F23",
        "E24:F24", "A25:B25", "E30:F30", "A31:B31", "E38:F38", "A39:B39", "E45:F45", "A46:B46",
        "E52:F52",
    ];
    let lines_100 = report_lines(people, "100");
    let lines_30 = report_lines(people, "30");
    let discipline = report_lines(people, "Д");
    let extra_100 = lines_100.len().saturating_sub(1);
    let count_30 = lines_30.len();
    let count_discipline = discipline.len();
    let count_attached = attached.len();
    let shift = |row: usize| {
        row + usize::from(row >= 9) * extra_100
            + usize::from(row >= 12) * count_30
            + usize::from(row >= 15) * count_discipline
            + usize::from(row >= 19) * count_attached
    };
    let rows = sheet_rows(source, 64)?;
    let mut rendered = String::new();
    for (old_row, raw) in rows {
        if old_row == 9 {
            for (index, line) in lines_100.iter().enumerate().skip(1) {
                rendered.push_str(&report_row(
                    8 + index,
                    index + 1,
                    line,
                    [20, 21, 22, 23, 21, 21],
                    true,
                ));
            }
        }
        if old_row == 12 {
            let start = 12 + extra_100;
            for (index, line) in lines_30.iter().enumerate() {
                rendered.push_str(&report_row(
                    start + index,
                    index + 1,
                    line,
                    [20, 21, 22, 23, 21, 21],
                    true,
                ));
            }
        }
        if old_row == 15 {
            let start = 15 + extra_100 + count_30;
            for (index, line) in discipline.iter().enumerate() {
                rendered.push_str(&report_row(
                    start + index,
                    index + 1,
                    line,
                    [20, 21, 22, 23, 21, 21],
                    false,
                ));
            }
        }
        if old_row == 19 {
            let start = 19 + extra_100 + count_30 + count_discipline;
            for (index, (rank, name)) in attached.iter().enumerate() {
                rendered.push_str(&attached_row(
                    start + index,
                    index + 1,
                    rank,
                    name,
                    [20, 21, 22, 23, 21, 21],
                ));
            }
        }
        let new_row = shift(old_row);
        let mut row = cleaned_shifted_row(&raw, new_row)?;
        if let Some(value) = text_rows.get(&old_row) {
            row = replace_row_cell(&row, &format!("A{new_row}"), value)?;
            if let Some(height) = duty_text_row_height(old_row, value) {
                row = replace_xml_attribute(&row, "ht", &height);
            }
        }
        if old_row == 8 {
            let row_height = 24usize.max(
                lines_100
                    .first()
                    .map(|line| line.starts.len() * 20)
                    .unwrap_or_default(),
            );
            row = replace_xml_attribute(&row, "ht", &row_height.to_string());
            let values = if let Some(line) = lines_100.first() {
                let starts = line
                    .starts
                    .iter()
                    .map(|date| date.format("%d.%m.%Y").to_string())
                    .collect::<Vec<_>>()
                    .join("\n");
                let ends = line
                    .ends
                    .iter()
                    .map(|date| date.format("%d.%m.%Y").to_string())
                    .collect::<Vec<_>>()
                    .join("\n");
                [
                    "1".to_string(),
                    line.rank.clone(),
                    line.full_name.clone(),
                    line.tax_id.clone(),
                    starts,
                    ends,
                ]
            } else {
                std::array::from_fn(|_| String::new())
            };
            for (index, value) in values.iter().enumerate() {
                let column = char::from(b'A' + u8::try_from(index).unwrap_or_default());
                row = replace_row_cell(&row, &format!("{column}{new_row}"), value)?;
            }
        }
        rendered.push_str(&row);
    }
    let mut sheet = replace_sheet_data(source, rendered)?;
    let mut ranges = Vec::new();
    for range in MERGES {
        ranges.push(shifted_range(range, shift)?);
    }
    sheet = replace_element(&sheet, "mergeCells", &merge_cells(&ranges))?;
    let last_row = shift(64);
    sheet =
        replace_empty_element_attribute(&sheet, "dimension", "ref", &format!("A1:F{last_row}"))?;
    sheet = replace_element(
        &sheet,
        "rowBreaks",
        &format!(
            "<rowBreaks count=\"2\" manualBreakCount=\"2\"><brk id=\"{}\" man=\"true\" max=\"16383\" min=\"0\"/><brk id=\"{}\" man=\"true\" max=\"16383\" min=\"0\"/></rowBreaks>",
            shift(16),
            shift(24)
        ),
    )?;
    Ok(sheet)
}

fn ten_k_sheet(source: &str, people: &[PersonMonth]) -> Result<String, String> {
    const MERGES: [&str; 12] = [
        "D1:F1", "A3:F3", "A5:F5", "A7:A8", "B7:B8", "C7:C8", "D7:D8", "E7:F7", "A9:F9", "A10:F10",
        "A14:F14", "E15:F15",
    ];
    let lines_10 = report_lines(people, "30У");
    let discipline = report_lines(people, "Д");
    let count_10 = lines_10.len();
    let count_discipline = discipline.len();
    let shift = |row: usize| {
        row + usize::from(row >= 9) * count_10 + usize::from(row >= 12) * count_discipline
    };
    let rows = sheet_rows(source, 19)?;
    let mut rendered = String::new();
    for (old_row, raw) in rows {
        if old_row == 9 {
            for (index, line) in lines_10.iter().enumerate() {
                rendered.push_str(&report_row(
                    9 + index,
                    index + 1,
                    line,
                    [21, 21, 21, 22, 23, 23],
                    true,
                ));
            }
        }
        if old_row == 12 {
            let start = 12 + count_10;
            for (index, line) in discipline.iter().enumerate() {
                rendered.push_str(&report_row(
                    start + index,
                    index + 1,
                    line,
                    [21, 21, 21, 22, 23, 24],
                    false,
                ));
            }
        }
        let new_row = shift(old_row);
        let row = cleaned_shifted_row(&raw, new_row)?;
        rendered.push_str(&row);
    }
    let mut sheet = replace_sheet_data(source, rendered)?;
    let ranges = MERGES
        .into_iter()
        .map(|range| shifted_range(range, shift))
        .collect::<Result<Vec<_>, _>>()?;
    sheet = replace_element(&sheet, "mergeCells", &merge_cells(&ranges))?;
    let last_row = shift(19);
    replace_empty_element_attribute(&sheet, "dimension", "ref", &format!("A1:F{last_row}"))
}

fn ukrainian_month_title(month: &str) -> Result<String, String> {
    let (year, month_number) = validate_month(month)?;
    let month_name = [
        "Січень",
        "Лютий",
        "Березень",
        "Квітень",
        "Травень",
        "Червень",
        "Липень",
        "Серпень",
        "Вересень",
        "Жовтень",
        "Листопад",
        "Грудень",
    ]
    .get(usize::try_from(month_number - 1).unwrap_or_default())
    .ok_or_else(|| "Некоректний місяць виплат.".to_string())?;
    Ok(format!("{month_name} {year}"))
}

fn workbook_xml(source: &str, title: &str, last_row: usize) -> Result<String, String> {
    let sheet_start = source
        .find("<sheet ")
        .ok_or_else(|| "У шаблоні відсутній аркуш.".to_string())?;
    let sheet_end = sheet_start
        + source[sheet_start..]
            .find("/>")
            .ok_or_else(|| "Пошкоджено опис аркуша шаблону.".to_string())?
        + 2;
    let sheet_tag = replace_xml_attribute(&source[sheet_start..sheet_end], "name", &esc(title));
    let mut result = format!(
        "{}{}{}",
        &source[..sheet_start],
        sheet_tag,
        &source[sheet_end..]
    );
    let print_name = "name=\"_xlnm.Print_Area\"";
    let name_pos = result
        .find(print_name)
        .ok_or_else(|| "У шаблоні не визначено область друку.".to_string())?;
    let value_start = name_pos
        + result[name_pos..]
            .find('>')
            .ok_or_else(|| "Пошкоджено область друку шаблону.".to_string())?
        + 1;
    let value_end = value_start
        + result[value_start..]
            .find("</definedName>")
            .ok_or_else(|| "Пошкоджено область друку шаблону.".to_string())?;
    result.replace_range(
        value_start..value_end,
        &format!("&apos;{}&apos;!$A$1:$F${last_row}", esc(title)),
    );
    Ok(result)
}

fn template_text(template: &[u8], name: &str) -> Result<String, String> {
    let mut source = ZipArchive::new(Cursor::new(template))
        .map_err(|_| "Пошкоджено вбудований шаблон виплат.")?;
    let mut result = String::new();
    source
        .by_name(name)
        .map_err(|_| "У шаблоні виплат відсутня потрібна частина.")?
        .take(MAX_RENDERED_BYTES as u64 + 1)
        .read_to_string(&mut result)
        .map_err(|_| "Не вдалося прочитати шаблон виплат.")?;
    if result.len() > MAX_RENDERED_BYTES {
        return Err("Шаблон виплат завеликий.".into());
    }
    Ok(result)
}

fn replace_shared_placeholders(source: &str, report: &PaymentReport) -> String {
    let name = signer_name(&report.signer_full_name);
    let values = [
        (
            "{{номер військової частини}}",
            report.military_unit.as_str(),
        ),
        (
            "{{основний підписант повна посада}}",
            report.signer_position.as_str(),
        ),
        (
            "{{основний підписант повне звання}}",
            report.signer_rank.as_str(),
        ),
        ("{{основний підписант Імʼя ПРІЗВИЩЕ}}", name.as_str()),
    ];
    // Plan against the immutable template. User text containing another marker
    // remains literal and cannot trigger a second replacement pass.
    let mut cursor = 0;
    let mut result = String::new();
    while let Some((start, marker, value)) = values
        .iter()
        .filter_map(|(marker, value)| {
            source[cursor..]
                .find(marker)
                .map(|offset| (cursor + offset, *marker, *value))
        })
        .min_by_key(|(start, _, _)| *start)
    {
        result.push_str(&source[cursor..start]);
        result.push_str(&esc(value));
        cursor = start + marker.len();
    }
    result.push_str(&source[cursor..]);
    result
}

pub fn render_report(report: PaymentReport) -> Result<Vec<u8>, String> {
    validate_report(&report)?;
    let mut people = Vec::new();
    let mut attached = Vec::new();
    for person in report
        .people
        .iter()
        .filter(|person| person.included_in_report)
    {
        // The summary has its own dated sanctions. Never expand them to a month.
        if report.kind == PaymentReportKind::Summary {
            people.push(resolve_person_month(person, &report.month, true)?);
        } else if report.kind == PaymentReportKind::Duty
            && matches!(
                person.category,
                PaymentPersonCategory::Attached | PaymentPersonCategory::Operational
            )
        {
            // The original section III lists these personnel even without
            // payout days, with only rank/name and deliberately blank periods.
            attached.push((person.rank.clone(), person.full_name.clone()));
        } else {
            people.push(person_month(person, &report.month)?);
        }
    }
    let template = match report.kind {
        PaymentReportKind::Summary if summary::ten_only(&report) => TEN_K_REPORT_TEMPLATE,
        PaymentReportKind::Duty | PaymentReportKind::Summary => DUTY_REPORT_TEMPLATE,
        PaymentReportKind::TenK => TEN_K_REPORT_TEMPLATE,
    };
    let source_sheet = template_text(template, "xl/worksheets/sheet1.xml")?;
    let (sheet, last_row) = match report.kind {
        PaymentReportKind::Summary => summary::sheet(&source_sheet, &report, &people)?,
        PaymentReportKind::Duty => {
            let text_rows = duty_report_text_rows(
                &report.month,
                &report.military_unit,
                &report.parameters,
                false,
            )?;
            let sheet = duty_sheet(&source_sheet, &people, &attached, &text_rows)?;
            let last = 64
                + report_lines(&people, "100").len().saturating_sub(1)
                + report_lines(&people, "30").len()
                + report_lines(&people, "Д").len()
                + attached.len();
            (sheet, last)
        }
        PaymentReportKind::TenK => {
            let sheet = ten_k_sheet(&source_sheet, &people)?;
            let last = 19 + report_lines(&people, "30У").len() + report_lines(&people, "Д").len();
            (sheet, last)
        }
    };
    if sheet.len() > MAX_RENDERED_BYTES {
        return Err("Сформований рапорт виплат завеликий.".into());
    }
    let workbook = workbook_xml(
        &template_text(template, "xl/workbook.xml")?,
        &ukrainian_month_title(&report.month)?,
        last_row,
    )?;
    let mut source = ZipArchive::new(Cursor::new(template))
        .map_err(|_| "Пошкоджено вбудований шаблон виплат.")?;
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..source.len() {
        let mut entry = source
            .by_index(index)
            .map_err(|_| "Не вдалося прочитати частину шаблону виплат.")?;
        let name = entry.name().to_string();
        let options = SimpleFileOptions::default().compression_method(entry.compression());
        if entry.is_dir() {
            writer
                .add_directory(name, options)
                .map_err(|_| "Не вдалося сформувати рапорт виплат.")?;
            continue;
        }
        let mut bytes = Vec::new();
        entry
            .read_to_end(&mut bytes)
            .map_err(|_| "Не вдалося прочитати частину шаблону виплат.")?;
        let rendered = match name.as_str() {
            "xl/worksheets/sheet1.xml" => sheet.as_bytes().to_vec(),
            "xl/workbook.xml" => workbook.as_bytes().to_vec(),
            _ if report.kind == PaymentReportKind::Summary => {
                summary::clean_part(&name).map_or(bytes, |part| part.as_bytes().to_vec())
            }
            "xl/sharedStrings.xml" => replace_shared_placeholders(
                &String::from_utf8(bytes).map_err(|_| "Пошкоджено тексти шаблону виплат.")?,
                &report,
            )
            .into_bytes(),
            _ => bytes,
        };
        writer
            .start_file(name, options)
            .map_err(|_| "Не вдалося сформувати рапорт виплат.")?;
        writer
            .write_all(&rendered)
            .map_err(|_| "Не вдалося записати частину рапорту виплат.")?;
    }
    writer
        .finish()
        .map(|file| file.into_inner())
        .map_err(|_| "Не вдалося завершити рапорт виплат.".into())
}

fn validate_output(path: &Path) -> Result<(), String> {
    if path.as_os_str().len() > 4096
        || path
            .extension()
            .and_then(|s| s.to_str())
            .is_none_or(|s| !s.eq_ignore_ascii_case("xlsx"))
        || path.file_name().is_none()
    {
        return Err("Рапорт виплат потрібно зберегти у форматі XLSX.".into());
    }
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_file() {
                return Err("Оберіть звичайний XLSX-файл, не посилання чи папку.".into());
            }
            for template in [DUTY_REPORT_TEMPLATE, TEN_K_REPORT_TEMPLATE] {
                if metadata.len() == template.len() as u64 {
                    let mut bytes = Vec::new();
                    File::open(path)
                        .map_err(|_| "Не вдалося перевірити обраний файл.")?
                        .take(template.len() as u64 + 1)
                        .read_to_end(&mut bytes)
                        .map_err(|_| "Не вдалося перевірити обраний файл.")?;
                    if bytes == template {
                        return Err("Не можна перезаписати вихідний шаблон виплат.".into());
                    }
                }
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Не вдалося перевірити шлях збереження виплат.".into()),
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

pub fn export_report(report: PaymentReport, output_path: String) -> Result<String, String> {
    let output = PathBuf::from(&output_path);
    validate_output(&output)?;
    let bytes = render_report(report)?;
    let parent = output
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut random = [0u8; 16];
    getrandom::getrandom(&mut random).map_err(|_| "Не вдалося підготувати збереження рапорту.")?;
    let temporary = parent.join(format!(
        ".payments-export-{:x}.tmp",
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
        .map_err(|_| "Не вдалося створити рапорт у вибраній папці.")?;
    let mut staging = StagingFile {
        path: temporary,
        file: Some(file),
    };
    let file = staging
        .file
        .as_mut()
        .ok_or("Не вдалося підготувати файл рапорту.")?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "Не вдалося завершити запис рапорту.")?;
    staging.file.take();
    validate_output(&output)?;
    fs::rename(&staging.path, &output).map_err(|_| {
        "Не вдалося зберегти рапорт. Перевірте, чи файл не відкритий в іншій програмі."
    })?;
    Ok(output_path)
}

#[cfg(test)]
#[path = "payments_tests.rs"]
mod tests;
