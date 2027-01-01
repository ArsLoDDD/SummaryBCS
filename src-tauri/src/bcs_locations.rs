//! A shared, self-contained worksheet for both editor and consolidated БЧС.
//! Its visible names are the only assignment source. Status always comes from БЧС.
use crate::{
    bcs_rules::assignment_key,
    xlsx::{self, SheetRow},
};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
};
use zip::ZipArchive;

const LIMIT: usize = 1_000;
const PAGE_HEIGHT: usize = 680;
const TOTAL: &str = "Загалом";
const HERE: &str = "На місці";
const TITLE: &str = "ЛОКАЦІЇ";
const LABEL: &str = "Локація";
const EMPTY: &str = "Немає закріплених людей";
const NO_GROUPS: &str = "Локацій ще немає";
const INVALID: &str = "Пошкоджено структуру аркуша «Локації». Повторно експортуйте БЧС.";

fn normalized(value: &str) -> String {
    value
        .split(|c: char| c.is_whitespace() || c == '\u{feff}')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

pub(crate) fn name(value: &str) -> Result<String, String> {
    if value
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{fffe}' | '\u{ffff}'))
    {
        return Err("Вкажіть назву локації одним рядком без службових символів.".into());
    }
    let value = normalized(value);
    if value.is_empty() || value.chars().count() > 100 {
        return Err("Назва локації має містити від 1 до 100 символів.".into());
    }
    Ok(value)
}

struct Person<'a> {
    name: &'a str,
    away: &'a str,
}

impl Person<'_> {
    fn height(&self) -> usize {
        let lines = self
            .name
            .chars()
            .count()
            .div_ceil(42)
            .max(self.away.chars().count().div_ceil(16));
        (lines * 15 + 7).clamp(22, 400)
    }
}

#[derive(Default)]
struct Block<'a> {
    name: String,
    people: Vec<Person<'a>>,
    here: usize,
}

// Add formats at the end. The two parent workbooks have different style
// counts and their existing style indices are used for roster reimport.
fn append(styles: &mut String, tag: &str, entries: &[String]) -> Result<usize, String> {
    let prefix = format!("<{tag} count=\"");
    let count: usize = styles
        .split_once(&prefix)
        .and_then(|(_, tail)| tail.split_once('"'))
        .and_then(|(value, _)| value.parse().ok())
        .ok_or("Не знайдено стилі шаблону БЧС.")?;
    *styles = styles.replacen(
        &format!("{prefix}{count}\""),
        &format!("{prefix}{}\"", count + entries.len()),
        1,
    );
    let index = styles
        .find(&format!("</{tag}>"))
        .ok_or("Неповні стилі шаблону БЧС.")?;
    styles.insert_str(index, &entries.concat());
    Ok(count)
}

const HEADING: usize = 0;
const BLUE: usize = 1;
const GREEN: usize = 2;
const NORMAL: usize = 3;
const LEFT: usize = 4;
const AWAY: usize = 5;

fn extend_styles(styles: &mut String) -> Result<usize, String> {
    let font = append(styles, "fonts", &[
        ("FFFFFF", 12, "<b/>"), ("183653", 11, "<b/>"), ("176451", 11, "<b/>"),
        ("182A40", 11, ""), ("904012", 10, "<b/>"),
    ].map(|(color, size, weight)| format!(r#"<font>{weight}<sz val="{size}"/><color rgb="FF{color}"/><name val="Calibri"/></font>"#)))?;
    let fill = append(styles, "fills", &["204469","E4EDF7","DFF2EC","FFFFFF","FFF0DD"].map(|color| format!(r#"<fill><patternFill patternType="solid"><fgColor rgb="FF{color}"/><bgColor rgb="FF{color}"/></patternFill></fill>"#)))?;
    let sides = ["left", "right", "top", "bottom"]
        .map(|side| format!(r#"<{side} style="thin"><color rgb="FFB9C9D8"/></{side}>"#))
        .concat();
    let border = append(
        styles,
        "borders",
        &[format!("<border>{sides}<diagonal/></border>")],
    )?;
    append(styles, "cellXfs", &[
        (0, "center"), (1, "center"), (2, "center"), (3, "center"), (3, "left"), (4, "center"),
    ].map(|(index, align)| {
        let font = font + index;
        let fill = fill + index;
        format!(r#"<xf numFmtId="0" fontId="{font}" fillId="{fill}" borderId="{border}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="{align}" vertical="center" wrapText="1"/></xf>"#)
    }))
}

struct Sheet {
    xml: String,
    merges: Vec<String>,
    breaks: Vec<usize>,
    row: usize,
    used: usize,
    base: usize,
}

impl Sheet {
    fn begin(&mut self, height: usize) {
        self.row += 1;
        self.used += height;
        self.xml.push_str(&format!(
            r#"<row r="{}" ht="{height}" customHeight="1">"#,
            self.row
        ));
    }

    fn end(&mut self) {
        self.xml.push_str("</row>");
    }

    fn reference(&self, col: usize) -> String {
        format!("{}{}", (b'A' + col as u8) as char, self.row)
    }

    fn text(&mut self, col: usize, value: &str, style: usize) {
        let value = quick_xml::escape::escape(value);
        self.xml.push_str(&format!(
            r#"<c r="{}" s="{}" t="inlineStr"><is><t xml:space="preserve">{value}</t></is></c>"#,
            self.reference(col),
            self.base + style
        ));
    }

    fn wide(&mut self, start: usize, end: usize, value: &str, style: usize) {
        self.text(start, value, style);
        self.merges.push(format!(
            r#"<mergeCell ref="{}:{}"/>"#,
            self.reference(start),
            self.reference(end)
        ));
    }

    fn number(&mut self, col: usize, n: usize, style: usize) {
        self.xml.push_str(&format!(
            r#"<c r="{}" s="{}"><v>{n}</v></c>"#,
            self.reference(col),
            self.base + style
        ));
    }

    fn counts(&mut self, col: usize, total: usize, here: usize) {
        self.text(col, TOTAL, BLUE);
        self.number(col + 1, total, BLUE);
        self.text(col + 2, HERE, GREEN);
        self.number(col + 3, here, GREEN);
    }

    fn page_break(&mut self) {
        self.breaks.push(self.row);
        self.used = 0;
    }

    fn heading(&mut self, pair: &[Block<'_>], offset: usize, height: usize) {
        let active = || {
            pair.iter()
                .enumerate()
                .filter(|(_, block)| offset == 0 || offset < block.people.len())
                .map(|(i, block)| (i * 5, block))
        };
        self.begin(height);
        for (col, block) in active() {
            self.text(col, LABEL, HEADING);
            self.wide(col + 1, col + 3, &block.name, HEADING);
        }
        self.end();
        self.begin(24);
        for (col, block) in active() {
            self.counts(col, block.people.len(), block.here);
        }
        self.end();
        self.begin(22);
        for (col, block) in active() {
            if block.people.is_empty() {
                self.wide(col, col + 3, EMPTY, NORMAL);
            } else {
                self.text(col, "№", BLUE);
                self.wide(col + 1, col + 2, "ПІБ", BLUE);
                self.text(col + 3, "Статус", BLUE);
            }
        }
        self.end();
    }

    fn pair(&mut self, pair: &[Block<'_>]) -> Result<(), String> {
        let title_height = if pair.iter().any(|g| g.name.chars().count() > 50) {
            52
        } else {
            29
        };
        let count = pair.iter().map(|g| g.people.len()).max().unwrap_or(0);
        let heights = (0..count)
            .map(|i| {
                pair.iter()
                    .filter_map(|g| g.people.get(i))
                    .map(Person::height)
                    .max()
                    .unwrap_or(22)
            })
            .collect::<Vec<_>>();
        let height = title_height + 46 + heights.iter().sum::<usize>();
        // Keep small blocks intact. Larger ones repeat their name and totals
        // on each subsequent page without duplicating any personnel.
        let reserve = if self.row > 1 && height <= PAGE_HEIGHT {
            height
        } else {
            // Never leave the report heading alone on the first page.
            title_height + 46 + heights.first().copied().unwrap_or(0)
        };
        if self.used + 10 + reserve > PAGE_HEIGHT {
            self.page_break();
        } else {
            self.begin(10);
            self.end();
        }
        self.heading(pair, 0, title_height);
        for (index, height) in heights.into_iter().enumerate() {
            if self.used + height > PAGE_HEIGHT {
                self.page_break();
                self.heading(pair, index, title_height);
            }
            self.begin(height);
            for (side, block) in pair.iter().enumerate() {
                let Some(person) = block.people.get(index) else {
                    continue;
                };
                let col = side * 5;
                self.number(col, index + 1, NORMAL);
                self.wide(col + 1, col + 2, person.name, LEFT);
                if person.away.is_empty() {
                    self.text(col + 3, HERE, NORMAL);
                } else {
                    self.text(col + 3, person.away, AWAY);
                }
            }
            self.end();
            xlsx::validate_export_sheet_size(&self.xml)?;
        }
        Ok(())
    }

    fn finish(mut self) -> Result<String, String> {
        self.xml.push_str(&format!(r#"</sheetData><mergeCells count="{}">{}</mergeCells><pageMargins left="0.24" right="0.24" top="0.30" bottom="0.30" header="0" footer="0"/><pageSetup paperSize="9" orientation="landscape" scale="70"/>"#, self.merges.len(), self.merges.concat()));
        if !self.breaks.is_empty() {
            let n = self.breaks.len();
            self.xml.push_str(&format!(
                r#"<rowBreaks count="{n}" manualBreakCount="{n}">"#
            ));
            for id in self.breaks {
                self.xml
                    .push_str(&format!(r#"<brk id="{id}" min="0" max="16383" man="1"/>"#));
            }
            self.xml.push_str("</rowBreaks>");
        }
        self.xml.push_str("</worksheet>");
        xlsx::validate_export_sheet_size(&self.xml)?;
        Ok(self.xml)
    }
}

pub(crate) fn render<'a>(
    names: &[String],
    people: impl IntoIterator<Item = (&'a str, &'a str, &'a str)>,
    report_date: &str,
    styles: &mut String,
) -> Result<String, String> {
    let statuses: HashMap<String, String> =
        serde_json::from_str(include_str!("../../src/shared/bcs-location-statuses.json"))
            .expect("valid built-in location labels");
    let statuses: HashMap<_, _> = statuses
        .into_iter()
        .map(|(code, label)| (normalized(&code).to_uppercase(), label))
        .collect();
    let mut groups = Vec::<Block>::new();
    let mut indices = HashMap::new();
    let mut register = |value: &str, groups: &mut Vec<Block<'_>>| -> Result<usize, String> {
        let label = name(value)?;
        let key = label.to_uppercase();
        if let Some(&index) = indices.get(&key) {
            return Ok(index);
        }
        if groups.len() >= LIMIT {
            return Err(format!("Дозволено не більше {LIMIT} локацій."));
        }
        let index = groups.len();
        groups.push(Block {
            name: label,
            ..Block::default()
        });
        indices.insert(key, index);
        Ok(index)
    };
    for label in names {
        register(label, &mut groups)?;
    }
    let mut assigned = HashSet::new();
    for (location, full_name, status) in people {
        let key = assignment_key(full_name);
        if location.trim().is_empty() || key.is_empty() {
            continue;
        }
        if !assigned.insert(key) {
            return Err("Одну людину закріплено за локаціями кілька разів.".into());
        }
        let index = register(location, &mut groups)?;
        let block = &mut groups[index];
        let away = statuses
            .get(&normalized(status).to_uppercase())
            .map_or("", String::as_str);
        block.here += usize::from(away.is_empty());
        block.people.push(Person {
            name: full_name,
            away,
        });
    }

    let mut xml = String::from(
        r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView showGridLines="0" zoomScale="85" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>"#,
    );
    for (i, width) in [12, 19, 41, 21, 3, 12, 19, 41, 21].into_iter().enumerate() {
        let col = i + 1;
        xml.push_str(&format!(
            r#"<col min="{col}" max="{col}" width="{width}" customWidth="1"/>"#
        ));
    }
    xml.push_str("</cols><sheetData>");
    let mut sheet = Sheet {
        xml,
        merges: vec![],
        breaks: vec![],
        row: 0,
        used: 0,
        base: extend_styles(styles)?,
    };
    sheet.begin(32);
    sheet.wide(0, 3, &format!("{TITLE}    ·    {report_date}"), HEADING);
    sheet.counts(5, assigned.len(), groups.iter().map(|g| g.here).sum());
    sheet.end();
    if groups.is_empty() {
        sheet.begin(32);
        sheet.wide(0, 8, NO_GROUPS, NORMAL);
        sheet.end();
    }
    for pair in groups.chunks(2) {
        sheet.pair(pair)?;
    }
    sheet.finish()
}

pub(crate) type Membership = (Vec<String>, HashMap<String, String>);

pub(crate) fn read_from_archive(
    archive: &mut ZipArchive<File>,
) -> Result<Option<Membership>, String> {
    match xlsx::read_sheet_bounded(archive, "Локації", 150_000, 9) {
        Ok(rows) => parse(&rows).map(Some),
        Err(error) if error == "Відсутній аркуш «Локації»." => Ok(None),
        Err(error) => Err(error),
    }
}

fn direct(row: &SheetRow, column: usize) -> Result<&str, String> {
    match row.cells.get(column) {
        Some(cell) if cell.has_formula => Err(format!(
            "Аркуш «Локації», рядок {}. Замість формули потрібне значення.",
            row.number
        )),
        Some(cell) => Ok(&cell.value),
        None => Ok(""),
    }
}

// Counts are consistency checks only. Never import availability, ranks or
// personnel from this sheet. The caller joins assignments to the main roster.
#[derive(Default)]
struct Section {
    label: String,
    expected: Option<usize>,
    seen: usize,
    name_column: Option<usize>,
}

impl Section {
    fn complete(&self) -> bool {
        self.label.is_empty() || self.expected == Some(self.seen)
    }
}

pub(crate) fn parse(rows: &[SheetRow]) -> Result<Membership, String> {
    let (title, rows) = rows.split_first().ok_or(INVALID)?;
    if !direct(title, 0)?.starts_with(TITLE) || direct(title, 5)? != TOTAL {
        return Err(INVALID.into());
    }
    let total = direct(title, 6)?.parse::<usize>().map_err(|_| INVALID)?;
    let mut names = Vec::new();
    let mut unique = HashSet::new();
    let mut assignments = HashMap::new();
    let mut sides = [Section::default(), Section::default()];
    for row in rows {
        for (side, section) in sides.iter_mut().enumerate() {
            let col = side * 5;
            match direct(row, col)? {
                "" | EMPTY | NO_GROUPS => continue,
                "№" => {
                    // Older sheets have a separate rank column before the name.
                    section.name_column =
                        Some(match (direct(row, col + 1)?, direct(row, col + 2)?) {
                            ("ПІБ", "") => col + 1,
                            ("Звання", "ПІБ") => col + 2,
                            _ => return Err(INVALID.into()),
                        });
                }
                LABEL => {
                    let label = name(direct(row, col + 1)?)?;
                    if section.complete() {
                        if names.len() >= LIMIT || !unique.insert(label.to_uppercase()) {
                            return Err(INVALID.into());
                        }
                        names.push(label.clone());
                        *section = Section {
                            label,
                            ..Section::default()
                        };
                    } else if section.label != label || section.expected.is_none() {
                        return Err(INVALID.into());
                    }
                }
                TOTAL => {
                    let n = direct(row, col + 1)?
                        .parse::<usize>()
                        .map_err(|_| INVALID)?;
                    if section.label.is_empty()
                        || section.expected.is_some_and(|v| v != n)
                        || n > total
                    {
                        return Err(INVALID.into());
                    }
                    section.expected = Some(n);
                }
                number => {
                    if section.expected.is_none_or(|n| section.seen >= n)
                        || number.parse::<usize>().ok() != Some(section.seen + 1)
                    {
                        return Err(INVALID.into());
                    }
                    let key = assignment_key(direct(row, section.name_column.ok_or(INVALID)?)?);
                    if key.is_empty() {
                        return Err(INVALID.into());
                    }
                    if assignments.insert(key, section.label.clone()).is_some() {
                        return Err(format!(
                            "Аркуш «Локації», рядок {}. Одну людину вказано двічі.",
                            row.number
                        ));
                    }
                    section.seen += 1;
                }
            }
        }
    }
    if assignments.len() != total || !sides.iter().all(Section::complete) {
        return Err("Аркуш «Локації». Кількість людей не збігається зі списками.".into());
    }
    Ok((names, assignments))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn styles() -> String {
        include_str!("../resources/bcs-reference-styles.xml").into()
    }

    fn rows(xml: &str) -> Vec<SheetRow> {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("locations.xlsx");
        let mut template = styles();
        extend_styles(&mut template).unwrap();
        xlsx::write_styled_workbook(
            &path,
            "Локації",
            xml,
            &template,
            include_str!("../resources/bcs-reference-theme.xml"),
        )
        .unwrap();
        let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
        xlsx::read_sheet_bounded(&mut archive, "Локації", 150_000, 9).unwrap()
    }

    #[test]
    fn blocks_share_a_name_and_count_only_assigned_people_on_site() {
        let names = [
            "Тест & <1>".into(),
            " Порожня ".into(),
            "ТЕСТ   & <1>".into(),
        ];
        let people = [
            ("тест & <1>", "А", "ПУ"),
            ("Тест & <1>", "Б", "ВІДП"),
            ("Тест & <1>", "В", "ЛІК"),
            ("Тест & <1>", "Г", "відр"),
            ("Тест & <1>", "Д", " на   ПОЗИЦІЇ "),
            ("Тест & <1>", "Е", ""),
            ("Тест & <1>", "", "ПУ"),
            ("", "НЕЗАКРІПЛЕНИЙ", "ПУ"),
        ];
        let xml = render(&names, people, "29.12.2026", &mut styles()).unwrap();
        assert!(!xml.contains("НЕЗАКРІПЛЕНИЙ"));
        assert!(xml.contains(EMPTY));
        let rows = rows(&xml);
        let counters = &rows.iter().find(|r| r.number == 4).unwrap().cells;
        assert_eq!(
            [1, 3, 6, 8].map(|i| counters[i].value.as_str()),
            ["6", "1", "0", "0"]
        );
        let labels = rows
            .iter()
            .filter(|r| r.number >= 6)
            .map(|r| r.cells[3].value.as_str())
            .collect::<Vec<_>>();
        assert_eq!(
            labels,
            [
                HERE,
                "Відпустка",
                "Лікування",
                "Відрядження",
                "На позиції",
                "Не вказано"
            ]
        );
        let (locations, members) = parse(&rows).unwrap();
        assert_eq!(locations, ["Тест & <1>", "Порожня"]);
        assert_eq!(members.len(), 6);
        assert_eq!(members["А"], "Тест & <1>");
    }

    #[test]
    fn repeated_print_headers_are_not_extra_groups_or_members() {
        let people: Vec<_> = (0..135).map(|n| format!("ПРИКЛАД-{n} Тест")).collect();
        let xml = render(
            &["Ліва".into(), "Права".into()],
            people
                .iter()
                .enumerate()
                .map(|(i, p)| (if i < 5 { "Ліва" } else { "Права" }, p.as_str(), "ПУ")),
            "29.12.2026",
            &mut styles(),
        )
        .unwrap();
        assert!(xml.contains("<rowBreaks "));
        let (names, members) = parse(&rows(&xml)).unwrap();
        assert_eq!(names, ["Ліва", "Права"]);
        assert_eq!(members.len(), 135);
        assert_eq!(members[&assignment_key(&people[134])], "Права");
    }

    #[test]
    fn imports_legacy_names_after_ranks_and_current_names_in_the_wide_column() {
        let xml = render(
            &[],
            [("Ліва", "ТЕСТ А", "ПУ"), ("Права", "ТЕСТ Б", "ЛІК")],
            "",
            &mut styles(),
        )
        .unwrap();
        assert!(!xml.contains("Звання"));
        for range in ["B5:C5", "G5:H5", "B6:C6", "G6:H6"] {
            assert!(xml.contains(range));
        }
        let mut data = rows(&xml);
        let expected = parse(&data).unwrap();
        for row in &mut data {
            if !matches!(row.number, 5 | 6) {
                continue;
            }
            for col in [1, 6] {
                row.cells.swap(col, col + 1);
                row.cells[col].value = if row.number == 5 {
                    "Звання"
                } else {
                    "солдат"
                }
                .into();
            }
        }
        assert_eq!(parse(&data).unwrap(), expected);
    }

    #[test]
    fn reject_duplicate_members_formula_names_and_incomplete_lists() {
        let members = [("А", "ТЕСТ А", "ПУ"), ("Б", "ТЕСТ Б", "ПУ")];
        let xml = render(&[], members, "", &mut styles()).unwrap();
        let mut data = rows(&xml);
        let i = data.iter().position(|row| row.number == 6).unwrap();
        data[i].cells[6].has_formula = true;
        assert!(parse(&data).is_err());
        data[i].cells[6].has_formula = false;
        data[i].cells[6].value = "тест   А".into();
        assert!(parse(&data).is_err());
        data.truncate(i);
        assert!(parse(&data).is_err());
        assert!(render(&[], [members[0], ("Б", "тест а", "")], "", &mut styles()).is_err());
    }

    #[test]
    fn empty_roster_and_location_validation() {
        let empty = render(&[], [], "", &mut styles()).unwrap();
        assert_eq!(parse(&rows(&empty)).unwrap(), Membership::default());
        for invalid in [" ", "a\nB", "\u{fffe}", "\u{ffff}", "\u{2028}"] {
            assert!(render(&[invalid.into()], [], "", &mut styles()).is_err());
        }
        assert!(render(&["Ї".repeat(100)], [], "", &mut styles()).is_ok());
        assert!(render(&["Ї".repeat(101)], [], "", &mut styles()).is_err());
        let many = (0..=LIMIT).map(|i| i.to_string()).collect::<Vec<_>>();
        assert!(render(&many, [], "", &mut styles()).is_err());
    }
}
